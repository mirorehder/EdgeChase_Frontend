import { prisma } from "./db";
import {
  listSourceClips,
  downloadFileToPath,
  fileSize,
  istTokenFehler,
  pruefeSchreibzugang,
  uploadToOutputFolderWithRetry,
  uploadSidecar,
  type Track,
} from "./drive";
import {
  analyzeClip,
  selectScenesAndHook,
  erfindeVideoTitel,
  selectSetupClip,
  selectViralScenes,
  type ClipAnalysis,
  type ClipCandidate,
  sichereEigenenTeil,
  type ConceptTextPhase,
  type VideoSpec,
  type ViralCandidate,
} from "./gemini";
import { renderPromoVideo } from "./render";

/** Grundsparte zu einem Wert aus der Datenbank, der auch unbekannt sein darf. */
function basisSparteVon(track: string): string {
  return isTrack(track) ? basisSparte(track) : track;
}

/** Die EdgeChase-Sparten setzen den Text klein und dezent; Doc Meiro bleibt wie bisher. */
export function textGroesseFuer(track: string | null | undefined): "normal" | "klein" {
  const basis = track ? basisSparteVon(track) : track;
  return basis === "promo" || basis === "sports" || basis === "clothing" || basis === "interaktion"
    ? "klein"
    : "normal";
}
import {
  bucketFromServeUrl,
  isRenderStorageConfigured,
  mirrorClipFromFile,
  mirrorForPost,
} from "./renderStage";
import { env } from "./env";
import { hookTextToFileName } from "./filename";
import { logActivity } from "./activity";
import { beilageBauen, beilagenName } from "./sound";
import { getDailySettings, merkeRotation, waehleRotierend } from "./dailyConfig";
import {
  MAX_VIDEOS_PER_DAY,
  getViralSchedule,
  viralOutputFolderId,
  viralTextStyle,
} from "./viralSchedule";
import {
  bewertungsart,
  trackBeschreibung,
  erlaubteTrackKeys,
  clipSparte,
  TRACK_LISTE,
  basisSparte,
  isTrack,
  istDeutsch,
} from "./trackClient";
import {
  EROEFFNUNG_SPERRE_VIDEOS,
  GUTE_BEWERTUNG,
  SPERRE_VIDEOS,
  clipGewicht,
  clipsDerVideos,
  eroeffnungenDerVideos,
  ersteSzeneWechseln,
  ziehe,
  waehlbareClips,
} from "./clipRotation";
import {
  bereinigePlan,
  geltendeOrdner,
  verteileSekunden,
  STANDARD_SEKUNDEN,
  type ClipAbschnitt,
} from "./konzeptClips";
import { postenAktiv } from "./postAuto";
import { trackFromValue } from "./trackParam";
import { artAusHerkunft, ausgabeOrdnerId } from "./ausgabeOrdner";
import {
  fillMissingFolderNames,
  folderDescriptions,
  foldersToScan,
  usableFolderIds,
} from "./sourceFolders";

// Hochzählen, wenn sich Analyse-Felder oder der Analyse-Prompt ändern -
// Clips mit älterer Version werten sich dann automatisch neu aus.
export const CURRENT_ANALYSIS_VERSION = 3;

/**
 * Ab welcher Analyse-Version ein Clip WEITER VERWENDET werden darf.
 *
 * Getrennt von CURRENT_ANALYSIS_VERSION, und das ist keine Feinheit: der
 * Kandidatenfilter verlangte bisher die aktuelle Version. Ein Hochzaehlen
 * haette damit schlagartig jeden Clip als unbrauchbar gefuehrt - die
 * Videoerzeugung haette stillgestanden, bis die Neuanalyse durch ist, und die
 * laeuft ueber Tage.
 *
 * Jetzt sagt CURRENT, was neu vermessen werden MUSS, und MIN_USABLE, was
 * verwendet werden DARF. Diese Zahl wird nur dann angehoben, wenn eine alte
 * Analyse wirklich unbrauchbar geworden ist - dann steht der Stillstand
 * bewusst da und nicht als Nebenwirkung.
 */
export const MIN_USABLE_ANALYSIS_VERSION = 1;

// Begrenzt, wie viele Clips ein einzelner Lauf neu analysiert. Pro Clip fallen
// Download aus Drive, Upload zu Gemini, dessen Verarbeitung und die Spiegelung
// nach S3 an - an echten Clips gemessen rund 45 Sekunden. Bei Vercels
// Laufzeitgrenze von 300 s passen damit fünf pro Aufruf, mit etwas Luft für
// Ausreisser. Der Rest wird beim nächsten Lauf fortgesetzt; für einen grossen
// Anfangsbestand den Abgleich im Dashboard mehrfach auslösen.
const ANALYZE_BATCH_LIMIT = 5;

/**
 * Nach so vielen Fehlversuchen wird ein Clip nicht mehr automatisch
 * angefasst. Er bliebe sonst für immer der erste in der Reihe und keiner der
 * folgenden käme je dran.
 */
const MAX_ANALYSIS_FAILURES = 3;

/**
 * Nach dieser Zeit werden keine weiteren Clips mehr begonnen.
 *
 * Vercel räumt die Funktion nach 300 s ab. Wird sie mitten in einem Clip
 * unterbrochen, ist auch die Arbeit der bereits fertigen verloren, weil die
 * Antwort nie ankommt.
 */
const ANALYZE_TIME_BUDGET_MS = 200_000;

/**
 * Grösste Datei, die eine Auswertung hier bewältigt.
 *
 * Begrenzt wird nicht der Arbeitsspeicher - über die Platte bleibt der
 * konstant -, sondern der Platz im temporären Verzeichnis: eine
 * Serverless-Funktion hat davon 512 MB.
 */
const MAX_ANALYSIS_BYTES = Number(process.env.MAX_ANALYSIS_BYTES ?? 440_000_000);

const APPAREL_SCORE_THRESHOLD = 0.5;
const CANDIDATE_POOL_SIZE = 12;
const MIN_TOTAL_DURATION_SECONDS = 10;
const MAX_SCENE_DISPLAY_SECONDS = 2.5;
const MAX_RENDER_ATTEMPTS = 3;

const VIDEO_EXTENSION_MIME: Record<string, string> = {
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mkv: "video/x-matroska",
  avi: "video/x-msvideo",
};

function guessMimeType(fileName: string): string {
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  return VIDEO_EXTENSION_MIME[ext] ?? "video/mp4";
}

export interface SyncResult {
  totalInDrive: number;
  newlyAdded: number;
  /** Clips, die im Quellordner nicht mehr vorkommen und entfernt wurden. */
  removed: number;
}

/**
 * Unterhalb dieser Zahl wird nicht aufgeräumt.
 *
 * Ein leeres oder sehr kurzes Ergebnis aus Drive heisst viel eher, dass die
 * Ordner-ID falsch gesetzt ist oder die Freigabe fehlt, als dass wirklich
 * alles gelöscht wurde. In dem Fall wäre ein Aufräumen die falsche Antwort.
 */
const MIN_LISTING_FOR_PRUNE = 5;

/** Kurzform der Sparte fuer das Protokoll. */
function trackLabel(track: Track): string {
  return trackBeschreibung(track).label;
}

/** Gleicht die Drive-Quellordner der Sparte mit ihrer Clip-Bibliothek ab; neue Clips werden angelegt, bestehende bleiben unangetastet. */
export async function syncClipLibrary(track: Track = "promo"): Promise<SyncResult> {
  // Nur die Ordner, die eingelesen werden sollen. Ist für die Sparte keiner
  // eingetragen, gilt der Ordner aus der Umgebung - so bleibt die Promo-Sparte
  // unverändert.
  await fillMissingFolderNames(track);
  const wurzeln = await foldersToScan(track);

  const driveFiles = await listSourceClips(track, wurzeln);

  // Ordnernamen nachziehen: wird ein Ordner in Drive umbenannt, soll das im
  // Dashboard ankommen, statt dort den alten Namen stehen zu lassen.
  for (const wurzel of wurzeln) {
    const gefunden = driveFiles.find((f) => f.rootFolderId === wurzel.driveFolderId);
    if (gefunden && gefunden.rootFolderName !== wurzel.name) {
      await prisma.sourceFolder
        .update({
          where: { driveFolderId_track: { driveFolderId: wurzel.driveFolderId, track } },
          data: { name: gefunden.rootFolderName },
        })
        .catch(() => {
          // Der Ordner kann zwischenzeitlich gelöscht worden sein.
        });
    }
  }

  // Nur die Clips dieser Sparte: dieselbe Datei kann in einer anderen Sparte
  // als eigener Clip stehen.
  const existing = await prisma.clip.findMany({
    where: { track },
    select: { id: true, driveFileId: true, rootFolderId: true, sourceFolderId: true },
  });
  const existingIds = new Set(existing.map((c) => c.driveFileId));

  // Die Ordner-Zuordnung bestehender Clips nachziehen. Wird ein Ordner erst
  // spaeter eingetragen (oder verschoben), standen seine Clips sonst fuer immer
  // "Ohne Ordner" - und die Auswahl nimmt nur Clips aus eingetragenen Ordnern.
  const dateiNachId = new Map(driveFiles.map((f) => [f.id, f]));
  let neuZugeordnet = 0;
  for (const c of existing) {
    const datei = dateiNachId.get(c.driveFileId);
    if (!datei) continue;
    if (c.rootFolderId === datei.rootFolderId && c.sourceFolderId === datei.folderId) continue;
    await prisma.clip.update({
      where: { id: c.id },
      data: {
        rootFolderId: datei.rootFolderId,
        sourceFolderId: datei.folderId,
        sourceFolderName: datei.folderName,
      },
    });
    neuZugeordnet++;
  }

  // Von Hand vollstaendig geloeschte Clips nicht wieder aufnehmen.
  const geloescht = await prisma.geloeschterClip.findMany({
    where: { track },
    select: { driveFileId: true },
  });
  const geloeschtIds = new Set(geloescht.map((g) => g.driveFileId));

  const newFiles = driveFiles.filter((f) => !existingIds.has(f.id) && !geloeschtIds.has(f.id));

  for (const file of newFiles) {
    await prisma.clip.create({
      data: {
        driveFileId: file.id,
        name: file.name,
        track,
        durationMs: file.durationMs,
        sourceFolderId: file.folderId,
        sourceFolderName: file.folderName,
        rootFolderId: file.rootFolderId,
      },
    });
  }

  // Aufräumen, was nicht mehr im Quellordner liegt.
  //
  // Der Fall tritt vor allem auf, wenn der Quellordner gewechselt wird: die
  // Clips des alten Ordners blieben sonst in der Bibliothek und kämen weiter
  // in Videos vor. Von Hand bearbeitete Clips bleiben stehen - eine Korrektur
  // des Nutzers wird nicht stillschweigend weggeworfen, auch nicht hier.
  const driveIds = new Set(driveFiles.map((f) => f.id));
  let removed = 0;

  if (driveFiles.length >= MIN_LISTING_FOR_PRUNE) {
    // Nur aufräumen, was aus einem tatsächlich durchsuchten Ordner stammt.
    // Ohne diese Einschränkung würde ein auf "nicht analysieren" gestellter
    // Ordner seine gesamte Bibliothek verlieren: seine Clips kommen in der
    // Auflistung nicht vor und sähen deshalb aus wie gelöscht.
    const durchsucht = wurzeln.map((w) => w.driveFolderId);
    const veraltet = await prisma.clip.findMany({
      where: {
        track,
        editedAt: null,
        ...(durchsucht.length ? { rootFolderId: { in: durchsucht } } : {}),
      },
      select: { id: true, driveFileId: true },
    });
    const zuEntfernen = veraltet.filter((c) => !driveIds.has(c.driveFileId));

    if (zuEntfernen.length) {
      await prisma.clip.deleteMany({ where: { id: { in: zuEntfernen.map((c) => c.id) } } });
      removed = zuEntfernen.length;
    }
  }

  await logActivity(
    `${trackLabel(track)}: Ordner abgeglichen, ${driveFiles.length} Clips in Drive, ` +
      `${newFiles.length} neu aufgenommen` +
      (neuZugeordnet ? `, ${neuZugeordnet} einem Ordner neu zugeordnet` : "") +
      (removed ? `, ${removed} nicht mehr im Ordner und entfernt.` : "."),
    { track },
  );
  return { totalInDrive: driveFiles.length, newlyAdded: newFiles.length, removed };
}

/** Wie viele Clips der Sparte noch auf ihre Analyse warten - damit die
 *  Oberfläche zeigen kann, ob ein weiterer Durchlauf nötig ist. */
export async function countUnanalyzedClips(track: Track = "promo"): Promise<number> {
  return prisma.clip.count({
    where: {
      track,
      ...(await analysierbareOrdnerFilter(track)),
      disabled: false,
      editedAt: null,
      analysisFailures: { lt: MAX_ANALYSIS_FAILURES },
      OR: [{ analysisVersion: null }, { analysisVersion: { not: CURRENT_ANALYSIS_VERSION } }],
    },
  });
}

/** Clips, an denen die Analyse endgültig gescheitert ist. Sie zählen nicht mehr
 *  als "offen", dürfen aber auch nicht unbemerkt verschwinden. */
export async function countBlockedClips(track: Track = "promo"): Promise<number> {
  return prisma.clip.count({
    where: { track, analysisFailures: { gte: MAX_ANALYSIS_FAILURES } },
  });
}

/**
 * Wertet einen einzelnen Clip neu aus - auf ausdrückliche Anweisung hin,
 * auch wenn er zuvor von Hand bearbeitet wurde. Die Handkorrektur gilt
 * damit als verworfen.
 */
export async function reanalyzeClip(clipId: string): Promise<AnalyzedClipSummary> {
  const clip = await prisma.clip.findUnique({ where: { id: clipId } });
  if (!clip) throw new Error("Clip nicht gefunden.");

  const track = (clip.track as Track) ?? "promo";
  await logActivity(`Analysiere ${clip.name} erneut ...`, { track });

  const analysis = await analysiereEinenClip(clip, track);

  await prisma.clip.update({
    where: { id: clip.id },
    // Der Zähler wird zurückgesetzt: eine ausdrückliche Anweisung hebt die
    // Sperre auf, die ein Clip sich durch Fehlversuche eingehandelt hat.
    data: { ...analysisFields(analysis), editedAt: null, analysisFailures: 0, analysisError: null },
  });

  await logActivity(`${clip.name} neu bewertet: ${analysisSummary(analysis, track)}`, {
    track,
  });

  return { clipId: clip.id, name: clip.name, ...analysis };
}

export interface AnalyzedClipSummary {
  clipId: string;
  name: string;
  description: string;
  apparelScore: number;
  startMs: number;
  endMs: number;
  stuntScore?: number;
  highlightStartMs?: number;
  highlightEndMs?: number;
}

/** Was aus einer Analyse in die Datenbank wandert - für beide Sparten gleich,
 *  die jeweils fremden Felder bleiben schlicht leer. */
function analysisFields(analysis: ClipAnalysis) {
  return {
    description: analysis.description,
    apparelScore: analysis.apparelScore,
    stuntScore: analysis.stuntScore ?? null,
    momentArt: analysis.momentArt ?? null,
    momentDescription: analysis.momentDescription ?? null,
    highlightStartMs: analysis.highlightStartMs ?? null,
    highlightEndMs: analysis.highlightEndMs ?? null,
    peakMs: analysis.peakMs ?? null,
    startMs: analysis.startMs,
    endMs: analysis.endMs,
    analysisVersion: CURRENT_ANALYSIS_VERSION,
  };
}

/** Einzeiler fürs Protokoll - je Sparte die Kennzahl, auf die es ankommt. */
function analysisSummary(analysis: ClipAnalysis, track: Track): string {
  const cut =
    `Schnitt ${(analysis.startMs / 1000).toFixed(1)}-${(analysis.endMs / 1000).toFixed(1)}s`;

  if (bewertungsart(track) === "krassheit") {
    const hoehepunkt =
      analysis.peakMs !== undefined ? ` (Höhepunkt ${(analysis.peakMs / 1000).toFixed(1)}s)` : "";
    const trick =
      analysis.highlightStartMs !== undefined && analysis.highlightEndMs !== undefined
        ? `Trick ${(analysis.highlightStartMs / 1000).toFixed(1)}-${(analysis.highlightEndMs / 1000).toFixed(1)}s${hoehepunkt}`
        : "Trick unbekannt";
    // Die Beschreibung des Fensters, wenn es sie gibt: im Protokoll steht dann,
    // was wirklich ins Video kommt, und nicht, was sonst noch im Clip liegt.
    return (
      `Stunt ${(analysis.stuntScore ?? 0).toFixed(2)}, ${trick}, ${cut}. ` +
      `${analysis.momentDescription || analysis.description}`
    );
  }
  return `Kleidung ${analysis.apparelScore.toFixed(2)}, ${cut}. ${analysis.description}`;
}

/**
 * Einschränkung auf Ordner, die ausgewertet werden sollen.
 *
 * Leer, wenn für die Sparte gar keine Ordner eingetragen sind - dann gilt der
 * Ordner aus der Umgebung, und die Promo-Sparte verhält sich wie bisher.
 */
async function analysierbareOrdnerFilter(track: Track) {
  const wurzeln = await foldersToScan(track);
  if (!wurzeln.length) return {};
  return { rootFolderId: { in: wurzeln.map((w) => w.driveFolderId) } };
}

/**
 * Die Clips, die als Naechstes neu vermessen werden - in genau der
 * Reihenfolge, in der es geschieht.
 *
 * Als eigene Funktion, weil die Reihenfolge eine Entscheidung ist und keine
 * Nebensache: sie bestimmt, wie lange es dauert, bis eine Aenderung an der
 * Analyse im fertigen Video ankommt. Ohne eigene Funktion liesse sie sich nur
 * pruefen, indem man wirklich analysiert - also mit Gemini und Minuten.
 */
export async function naechsteZuAnalysieren(track: Track, limit: number, nurNeue = false) {
  return prisma.clip.findMany({
    where: {
      track,
      ...(await analysierbareOrdnerFilter(track)),
      // Stillgelegte Clips kommen in keinem Video vor - sie auszuwerten wäre
      // vergeudete Gemini-Zeit.
      disabled: false,
      // Von Hand korrigierte Clips bleiben unangetastet, auch wenn die
      // Analyse-Version hochgezählt wird.
      editedAt: null,
      // Clips, an denen die Analyse mehrfach gescheitert ist, blockieren sonst
      // die Warteschlange - die Reihenfolge ist immer dieselbe.
      analysisFailures: { lt: MAX_ANALYSIS_FAILURES },
      // nurNeue: nur, was noch nie ausgewertet wurde - fuer den taeglichen Lauf,
      // der veraltete Bewertungen nicht ungefragt neu vermessen soll.
      ...(nurNeue
        ? { analysisVersion: null }
        : { OR: [{ analysisVersion: null }, { analysisVersion: { not: CURRENT_ANALYSIS_VERSION } }] }),
    },
    take: limit,
    // Bei den Reels-Sparten die am SCHWAECHSTEN bewerteten zuerst - das sieht
    // verkehrt herum aus und ist Absicht.
    //
    // Wer neu vermessen wird, hat eine veraltete Bewertung. Am meisten aendert
    // sich dort, wo die alte Bewertung den Clip AUSGESCHLOSSEN hat: der
    // fruehere Prompt setzte jeden Fehlversuch auf 0, und der Kandidatenfilter
    // verlangt 0.25. Genau diese Clips zuerst zu vermessen bringt die Fails
    // nach einem einzigen Abgleich zurueck statt nach Tagen.
    //
    // Bei den Kleidungs-Sparten aendert sich nichts an der Bewertung, dort
    // bleibt es beim Aeltesten zuerst.
    orderBy:
      bewertungsart(track) === "krassheit"
        ? [{ stuntScore: { sort: "asc" as const, nulls: "first" as const } }, { createdAt: "asc" as const }]
        : [{ createdAt: "asc" as const }],
  });
}

/** Analysiert alle noch nicht (oder mit alter Prompt-Version) ausgewerteten Clips - siehe Auftrag 5.1. */
export async function analyzeUnanalyzedClips(
  limit = ANALYZE_BATCH_LIMIT,
  track: Track = "promo",
  optionen: { nurNeue?: boolean; zeitMs?: number } = {},
): Promise<AnalyzedClipSummary[]> {
  const pending = await naechsteZuAnalysieren(track, limit, optionen.nurNeue ?? false);
  const zeitbudget = optionen.zeitMs ?? ANALYZE_TIME_BUDGET_MS;

  const results: AnalyzedClipSummary[] = [];
  const gestartet = Date.now();
  const total = pending.length;

  for (const [index, clip] of pending.entries()) {
    // Vor jedem weiteren Clip prüfen, ob die Zeit noch reicht. Wird die
    // Funktion mitten in einem Clip abgeräumt, ist die Arbeit der bereits
    // fertigen verloren - der Aufruf muss von selbst zum Ende kommen.
    if (index > 0 && Date.now() - gestartet > zeitbudget) {
      await logActivity(
        `Zeitfenster ausgeschöpft nach ${index} von ${total} Clips - der Rest folgt beim nächsten Abgleich.`,
        { track },
      );
      break;
    }

    await logActivity(`Analysiere ${clip.name} (${index + 1} von ${total}) ...`, { track });

    try {
      const analysis = await analysiereEinenClip(clip, track);
      await prisma.clip.update({
        where: { id: clip.id },
        data: { ...analysisFields(analysis), analysisFailures: 0, analysisError: null },
      });
      await logActivity(`${clip.name}: ${analysisSummary(analysis, track)}`, { track });
      results.push({ clipId: clip.id, name: clip.name, ...analysis });
    } catch (err) {
      // Ein einzelner Clip darf den Abgleich nicht zu Fall bringen.
      //
      // Vorher lief die Schleife ohne Absicherung: der erste Clip, an dem
      // etwas scheiterte, brach den ganzen Aufruf ab, und weil die
      // Reihenfolge feststeht, kam beim nächsten Abgleich derselbe Clip
      // wieder als erster dran. Die Bibliothek konnte an dieser Stelle nie
      // mehr weiterkommen.
      const message = err instanceof Error ? err.message : String(err);
      const versuche = clip.analysisFailures + 1;

      await prisma.clip.update({
        where: { id: clip.id },
        data: { analysisFailures: versuche, analysisError: message.slice(0, 500) },
      });

      await logActivity(
        `${clip.name} konnte nicht ausgewertet werden (Versuch ${versuche} von ${MAX_ANALYSIS_FAILURES}): ${message}` +
          (versuche >= MAX_ANALYSIS_FAILURES
            ? " - wird künftig übersprungen, bis er von Hand neu ausgewertet wird."
            : ""),
        { level: "error", track },
      );
    }
  }

  return results;
}

/**
 * Holt einen Clip auf die Platte, spiegelt ihn und wertet ihn aus.
 *
 * Der Umweg über eine Datei ist nötig, weil das Rohmaterial bis 4K reicht: an
 * einem echten 388-MB-Clip gemessen belegte der Weg über den Arbeitsspeicher
 * 2,1 GB, weit mehr als eine Serverless-Funktion hat.
 */
async function analysiereEinenClip(
  clip: {
    id: string;
    name: string;
    driveFileId: string;
    durationMs: number | null;
    rootFolderId: string | null;
  },
  track: Track,
): Promise<ClipAnalysis> {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");

  // Erst die Grösse erfragen, dann herunterladen: eine zu grosse Datei würde
  // sonst bei jedem der drei Versuche vergeblich durch die Leitung gehen.
  const vorabGroesse = await fileSize(clip.driveFileId);
  if (vorabGroesse > MAX_ANALYSIS_BYTES) {
    throw new Error(
      `Datei ist ${(vorabGroesse / 1e6).toFixed(0)} MB gross - mehr als die ` +
        `${(MAX_ANALYSIS_BYTES / 1e6).toFixed(0)} MB, die hier verarbeitet werden können. ` +
        `Den Clip kürzer oder in geringerer Auflösung in Drive ablegen.`,
    );
  }

  const verzeichnis = await mkdtemp(join(tmpdir(), "clip-"));
  const pfad = join(verzeichnis, "clip.bin");

  try {
    const groesse = await downloadFileToPath(clip.driveFileId, pfad);

    // Die Datei liegt ohnehin schon da - sie gleich in den Render-Bucket zu
    // spiegeln erspart dem späteren Render den Transfer. Schlägt es fehl
    // (oder ist AWS noch nicht eingerichtet), holt der Render es nach.
    if (isRenderStorageConfigured()) {
      try {
        await mirrorClipFromFile(
          bucketFromServeUrl(env.remotionServeUrl),
          clip.driveFileId,
          pfad,
          groesse,
        );
      } catch {
        // Absichtlich verschluckt: die Analyse soll nicht an AWS hängen.
      }
    }

    // Die Ordner-Beschreibung aus dem Dashboard als Einordnung mitgeben.
    const beschreibungen = await folderDescriptions(clipSparte(track));
    const kontext = clip.rootFolderId ? (beschreibungen.get(clip.rootFolderId) ?? "") : "";

    return await analyzeClip(pfad, guessMimeType(clip.name), clip.durationMs, track, kontext);
  } finally {
    await rm(verzeichnis, { recursive: true, force: true }).catch(() => {});
  }
}

export interface ComposedScene {
  clipId: string;
  driveFileId: string;
  startMs: number;
  endMs: number;
  seconds: number;
  /**
   * Fremdmaterial: die öffentliche Adresse des behaltenen Referenzvideos.
   * Ist sie gesetzt, stammt diese Szene 1:1 aus der Vorlage - startMs/endMs
   * sind dann das Fenster im Referenzvideo, und es wird nichts aus Drive
   * geladen. clipId/driveFileId bleiben dabei leer.
   */
  sourceUrl?: string;
}

/** Eine Textphase auf der Zeitachse des fertigen Videos. */
export interface ComposedTextPhase {
  text: string;
  startMs: number;
  durationMs: number;
}

export interface ComposedVideo {
  hookText: string;
  scenes: ComposedScene[];
  /** Leer bedeutet: hookText steht über der ganzen Länge. */
  textPhases?: ComposedTextPhase[];
  /** Titel für die Datei in Drive - passend zu genau diesem Video. */
  fileTitle?: string;
}

/**
 * Verteilt die Gesamtlänge auf die gewählten Szenen: jede Szene max. 2,5s,
 * aber nie mehr, als der analysierte Ausschnitt hergibt (Lehre 6 - sonst
 * friert das letzte Bild ein). Reicht die Summe nicht auf die geforderten
 * mindestens 10s, wird der Rest auf die Szenen verteilt, die noch
 * ungenutzten Spielraum im analysierten Fenster haben.
 */
function computeSceneSeconds(
  capacitiesSeconds: number[],
  maxPerScene: number = MAX_SCENE_DISPLAY_SECONDS,
): number[] {
  const seconds = capacitiesSeconds.map((cap) => Math.min(maxPerScene, cap));
  let total = seconds.reduce((a, b) => a + b, 0);
  let remaining = MIN_TOTAL_DURATION_SECONDS - total;

  while (remaining > 0.001) {
    const withSlack = seconds
      .map((s, i) => ({ i, slack: capacitiesSeconds[i] - s }))
      .filter((x) => x.slack > 0.001);
    if (!withSlack.length) break; // Kapazität aller Clips ausgeschöpft - bestmöglich, aber unter 10s.

    const share = remaining / withSlack.length;
    for (const { i, slack } of withSlack) {
      const add = Math.min(share, slack);
      seconds[i] += add;
      remaining -= add;
    }
  }

  return seconds;
}

export interface ComposeOptions {
  clipCount?: number;
  maxSecondsPerScene?: number;
  themeHint?: string;
  fixedHookText?: string;
  /** Namen konkret gewünschter Clips. Treffer werden gesetzt, der Rest wird ergänzt. */
  clipNames?: string[];
  /** Aus welchen Ordnern das Konzept Clips nehmen darf; leer = alle verwendbaren. */
  ordnerIds?: string[];
  /** Der Clip-Aufbau des Konzepts ("3 aus Ordner A, dann 4 aus B"); null = freie Auswahl. */
  clipPlan?: ClipAbschnitt[] | null;
}

/**
 * Das Werbevideo nach dem Clip-Aufbau des Konzepts: die Clips kommen je
 * Abschnitt aus den gewaehlten Ordnern, der Text steht fest (oder Gemini
 * formuliert nur ihn). Die Auswahl selbst macht kein Modell.
 */
async function composeVideoNachPlan(
  track: Track,
  options: ComposeOptions,
  plan: ClipAbschnitt[],
): Promise<ComposedVideo> {
  const gewaehlt = await waehleClipsNachPlan(track, plan, [], options.ordnerIds ?? []);
  if (!gewaehlt.length) {
    throw new Error(
      "Der Clip-Aufbau des Konzepts findet keine Clips - Ordner pruefen (analysiert, nicht stillgelegt, als verwendbar markiert?).",
    );
  }

  let hookText = options.fixedHookText?.trim() ?? "";
  if (!hookText) {
    // Kein fester Text: nur den Hook formulieren lassen, die Clips stehen fest.
    const recent = await prisma.promoVideo.findMany({
      where: { track },
      orderBy: { createdAt: "desc" },
      take: 10,
      select: { hookText: true },
    });
    const auswahl = await selectScenesAndHook(
      gewaehlt.map((g) => ({
        id: g.clip.id,
        description: g.clip.description ?? "",
        apparelScore: g.clip.apparelScore ?? 0,
        folderName: g.clip.sourceFolderName ?? "unbekannt",
      })),
      recent.map((v) => v.hookText),
      { desiredCount: gewaehlt.length, themeHint: options.themeHint || undefined, track },
    );
    hookText = auswahl.hookText;
  }

  const kapazitaeten = gewaehlt.map(({ clip }) => {
    const start = clip.startMs ?? 0;
    const ende = clip.endMs ?? start + 3000;
    return Math.max(0.5, (ende - start) / 1000);
  });
  const ziele = gewaehlt.map(({ abschnitt }) => plan[abschnitt].sekunden ?? STANDARD_SEKUNDEN);
  const sekunden = verteileSekunden(kapazitaeten, ziele, MIN_TOTAL_DURATION_SECONDS);

  const scenes: ComposedScene[] = gewaehlt.map(({ clip }, i) => {
    const startMs = clip.startMs ?? 0;
    return {
      clipId: clip.id,
      driveFileId: clip.driveFileId,
      startMs,
      endMs: startMs + Math.round(sekunden[i] * 1000),
      seconds: Math.round(sekunden[i] * 100) / 100,
    };
  });

  await logActivity(
    `${trackLabel(track)}: Clip-Aufbau ${plan.map((p) => `${p.anzahl}${p.label ? ` ${p.label}` : ""}`).join(" + ")} - ` +
      `${scenes.length} Clips, ${scenes.reduce((a, b) => a + b.seconds, 0).toFixed(1)}s. Text: "${hookText.replace(/\n/g, " ").slice(0, 60)}"`,
    { track },
  );

  const fileTitle = await erfindeVideoTitel({
    sceneDescriptions: gewaehlt.map(({ clip }) => clip.description || clip.name),
    texts: [hookText],
    track,
  });

  return { hookText, scenes, fileTitle };
}

/** Wählt Clips aus und formuliert den Hook-Text - siehe Auftrag 5.2. */
export async function composeVideo(
  track: Track,
  options: ComposeOptions = {},
): Promise<ComposedVideo> {
  const wantedCount = options.clipCount ?? 0;

  // Mit Clip-Aufbau legt das Konzept fest, welche Clips woher kommen.
  const clipPlan = bereinigePlan(options.clipPlan);
  if (clipPlan) return composeVideoNachPlan(track, options, clipPlan);

  // Bei einer gewünschten Anzahl muss der Kandidatenkreis mitwachsen, sonst
  // kann die Auswahl sie gar nicht erfüllen.
  const poolSize = Math.max(CANDIDATE_POOL_SIZE, wantedCount * 3);

  // Die Clip-Bibliothek: bei einer Sprachvariante die der Grundsparte.
  const quelle = clipSparte(track);
  // Aus der eigenen Bibliothek, bei gewaehlten Ordnern auch aus dem Sports-Material.
  const quellen = await bibliotheksQuellen(track, options.ordnerIds ?? []);
  const candidates = await prisma.clip.findMany({
    where: {
      disabled: false,
      // Verwendbar, nicht aktuell - siehe MIN_USABLE_ANALYSIS_VERSION.
      analysisVersion: { gte: MIN_USABLE_ANALYSIS_VERSION },
      OR: quellen.map((q) => ({
        track: q.track,
        ...bewertungsFilter(q.track === quelle ? track : q.track),
        ...(q.ordner !== null ? { rootFolderId: { in: q.ordner } } : {}),
      })),
    },
    orderBy: { lastUsedAt: { sort: "asc", nulls: "first" } },
    take: poolSize,
  });

  if (candidates.length < 3) {
    throw new Error(
      `Nicht genug taugliche Clips (apparelScore >= ${APPAREL_SCORE_THRESHOLD}) für ein Video - vorhanden: ${candidates.length}.`,
    );
  }

  const recentVideos = await prisma.promoVideo.findMany({
    where: { track },
    orderBy: { createdAt: "desc" },
    take: 10,
    select: { hookText: true },
  });

  const candidatePayload: ClipCandidate[] = candidates.map((c) => ({
    id: c.id,
    description: c.description ?? "",
    // Bei Clips aus dem Sports-Material zaehlt der Trick statt der Kleidung.
    apparelScore: punkteVon(c, track),
    folderName: c.sourceFolderName ?? "unbekannt",
  }));

  // Namentlich gewünschte Clips zuerst: sie sollen gesetzt sein, unabhängig
  // davon, wie das Modell den Rest wählt.
  const namedClips = options.clipNames?.length
    ? await prisma.clip.findMany({
        where: {
          track: quelle,
          analysisVersion: CURRENT_ANALYSIS_VERSION,
          OR: options.clipNames.map((name) => ({ name: { contains: name } })),
        },
      })
    : [];

  const selection = await selectScenesAndHook(
    candidatePayload,
    recentVideos.map((v) => v.hookText),
    {
      desiredCount: wantedCount || undefined,
      themeHint: options.themeHint || undefined,
      fixedHookText: options.fixedHookText || undefined,
      // Sparte durchreichen, damit der Hook-Text in der Sprache formuliert wird,
      // in der das Reel spaeter auch gepostet wird ("promo" -> Deutsch).
      track,
    },
  );

  const byId = new Map(candidates.map((c) => [c.id, c]));
  for (const clip of namedClips) byId.set(clip.id, clip);

  const orderedIds = [
    ...namedClips.map((c) => c.id),
    ...selection.selectedClipIds.filter((id) => !namedClips.some((c) => c.id === id)),
  ];

  const selectedClips = orderedIds
    .map((id) => byId.get(id))
    .filter((c): c is (typeof candidates)[number] => !!c)
    .slice(0, wantedCount || undefined);

  const capPerScene = options.maxSecondsPerScene ?? MAX_SCENE_DISPLAY_SECONDS;
  const capacities = selectedClips.map((c) => {
    const start = c.startMs ?? 0;
    const end = c.endMs ?? start + capPerScene * 1000;
    return Math.max(0.5, (end - start) / 1000);
  });
  const seconds = computeSceneSeconds(capacities, capPerScene);

  const scenes: ComposedScene[] = selectedClips.map((c, i) => {
    const startMs = c.startMs ?? 0;
    return {
      clipId: c.id,
      driveFileId: c.driveFileId,
      startMs,
      endMs: startMs + Math.round(seconds[i] * 1000),
      seconds: Math.round(seconds[i] * 100) / 100,
    };
  });

  await logActivity(
    `Zusammengestellt: ${scenes.length} Clips, ` +
      `${scenes.reduce((sum, s) => sum + s.seconds, 0).toFixed(1)}s. Hook: "${selection.hookText}"`,
  );

  // Wurden weniger Clips verwendet als verlangt, liegt das fast immer daran,
  // dass zu wenige den Kleidungs-Schwellwert erreichen. Ohne diesen Hinweis
  // ist am fertigen Video nicht zu erkennen, ob die Vorgabe nicht gegriffen
  // hat oder schlicht das Material fehlte.
  if (wantedCount && scenes.length < wantedCount) {
    await logActivity(
      `Nur ${scenes.length} statt ${wantedCount} Clips - es gab ${candidates.length} Kandidaten ` +
        `mit Kleidung >= ${APPAREL_SCORE_THRESHOLD}. Mehr Clips analysieren oder die Bewertung ` +
        `in der Bibliothek von Hand anheben.`,
      { level: "error" },
    );
  }

  const fileTitle = await erfindeVideoTitel({
    sceneDescriptions: selectedClips.map((c) => c.description || c.name),
    texts: [selection.hookText],
    track,
  });

  return { hookText: selection.hookText, scenes, fileTitle };
}

// ---------------------------------------------------------------------------
// Sparte "viral": Höhepunkte aneinanderreihen
// ---------------------------------------------------------------------------

/** Unterhalb davon ist kein Trick zu sehen, den ein Edit zeigen könnte. */
export const STUNT_SCORE_THRESHOLD = 0.25;

/**
 * Die Gunst je Clip: 1 ganz oben im Ordner, 0 ganz unten, 0,5 unsortiert.
 *
 * Innerhalb des Ordners sortiert, aber ordnerübergreifend vergleichbar
 * gemacht: ein Ordner mit 40 Clips und einer mit 5 sollen gleich stark
 * mitreden. Ein Ordner, in dem noch niemand etwas gezogen hat, bleibt mit 0,5
 * neutral - sonst würde er allein dadurch benachteiligt, dass er unangetastet
 * ist.
 */
async function rangGunst(track: Track): Promise<Map<string, number>> {
  const clips = await prisma.clip.findMany({
    where: { track, manualRank: { not: null } },
    select: { id: true, rootFolderId: true, manualRank: true },
  });

  const proOrdner = new Map<string, typeof clips>();
  for (const c of clips) {
    const schluessel = c.rootFolderId ?? "";
    const liste = proOrdner.get(schluessel) ?? [];
    liste.push(c);
    proOrdner.set(schluessel, liste);
  }

  const gunst = new Map<string, number>();
  for (const liste of proOrdner.values()) {
    // Nach dem gespeicherten Rang, nicht nach der Abfragereihenfolge - Lücken
    // in der Nummerierung (ein gelöschter Clip) sollen nichts verschieben.
    const sortiert = [...liste].sort((a, b) => (a.manualRank ?? 0) - (b.manualRank ?? 0));
    const letzter = Math.max(1, sortiert.length - 1);
    sortiert.forEach((c, i) => gunst.set(c.id, 1 - i / letzter));
  }

  return gunst;
}

/**
 * Die Frische je Clip: 1 fuer den am laengsten nicht verwendeten, 0 fuer den
 * zuletzt verwendeten, nie verwendete ganz vorn.
 *
 * Ueber den Rang normiert und nicht ueber den Abstand in Tagen: sonst haengt
 * die Wirkung davon ab, wie lange das Werkzeug schon laeuft. Nach einer
 * Betriebspause waeren sonst ploetzlich alle Clips gleich "frisch" und die
 * Rotation waere wieder wirkungslos.
 */
async function rotationsGunst(track: Track): Promise<Map<string, number>> {
  const clips = await prisma.clip.findMany({
    where: { track },
    select: { id: true, lastUsedAt: true },
  });

  // Nach dem ZEITPUNKT gestaffelt, nicht nach der Position in der Liste.
  //
  // Der Unterschied ist nicht kosmetisch. Über die Position bekämen 25 Clips
  // immer die Werte 1,0 bis 0,0 - auch dann, wenn noch keiner verwendet wurde
  // und alle gleich frisch sind. Die Reihenfolge käme dann aus der
  // Abfragereihenfolge der Datenbank, und der erste Clip hätte grundlos einen
  // Vorsprung von 0,175. An der Prüfung gemessen: derselbe Clip landete
  // dadurch in allen fünf Videos, obwohl die Rotation ihn längst hätte
  // verdrängen müssen.
  //
  // Clips, die im selben Video verwendet wurden, teilen sich denselben
  // Zeitpunkt und damit denselben Wert - so wie es sein soll.
  const zeitpunkte = [...new Set(clips.map((c) => c.lastUsedAt?.getTime() ?? -1))].sort(
    (a, b) => a - b,
  );

  const gunst = new Map<string, number>();

  // Nur ein Zeitpunkt heisst: alle gleich frisch. Dann sagt die Rotation
  // nichts, und 0,5 lässt den Bonus verschwinden statt zu würfeln.
  if (zeitpunkte.length < 2) {
    for (const c of clips) gunst.set(c.id, 0.5);
    return gunst;
  }

  const stufe = new Map(zeitpunkte.map((t, i) => [t, 1 - i / (zeitpunkte.length - 1)]));
  for (const c of clips) {
    gunst.set(c.id, stufe.get(c.lastUsedAt?.getTime() ?? -1) ?? 0.5);
  }
  return gunst;
}

/**
 * Die Bewertung, auf die es in dieser Sparte ankommt.
 *
 * Bei den Reels die Krassheit des Tricks, bei allem, was die Ware zeigen soll,
 * die Erkennbarkeit der Kleidung. Beide laufen von 0 bis 1 und sind deshalb
 * ueberall austauschbar - nur das Feld ist ein anderes.
 */
function bewertungVon(
  clip: { stuntScore: number | null; apparelScore: number | null },
  track: Track,
): number {
  return (bewertungsart(track) === "krassheit" ? clip.stuntScore : clip.apparelScore) ?? 0;
}

/**
 * Die Wertung eines Clips nach der Bibliothek, aus der er stammt: ein Clip aus
 * der Sports-Bibliothek zaehlt nach seinem Trick, einer aus der Promo-Bibliothek
 * nach der Kleidung - egal, in welcher Sparte er gerade verwendet wird.
 */
function punkteVon(
  clip: { track: string; stuntScore: number | null; apparelScore: number | null },
  vorgabe: Track,
): number {
  return bewertungVon(clip, isTrack(clip.track) ? clip.track : vorgabe);
}

/** Mindestbewertung je Bibliothek: ohne Trick bzw. ohne sichtbare Kleidung kommt ein Clip nicht infrage. */
function bewertungsFilter(bibliothek: Track) {
  return bewertungsart(bibliothek) === "krassheit"
    ? { stuntScore: { gte: STUNT_SCORE_THRESHOLD } }
    : { apparelScore: { gte: APPAREL_SCORE_THRESHOLD } };
}

/**
 * Aus welchen weiteren Bibliotheken eine Sparte Clips waehlen darf, wenn ein
 * Konzept ausdruecklich einen Ordner daraus waehlt. Die Promo-Sparte (und alles,
 * was ihre Clips teilt) kann auf das Sports-Material zugreifen: dasselbe
 * Parkour-Material, schon analysiert mit Trickfenster - nichts wird doppelt
 * abgeglichen oder ausgewertet. Nur in Apps, die die Sparte Sports bedienen.
 */
export function zusatzBibliotheken(track: Track): Track[] {
  if (clipSparte(track) !== "promo") return [];
  return (["sports"] as Track[]).filter((t) => erlaubteTrackKeys().includes(t));
}

/** Eine Bibliothek samt den Ordnern, aus denen gewaehlt werden darf (null = alle). */
export interface BibliotheksQuelle {
  track: Track;
  ordner: string[] | null;
}

/**
 * Aus welchen Bibliotheken und Ordnern ein Konzept oder Abschnitt Clips nimmt.
 *
 * Ohne Wahl: nur die eigene Bibliothek, alle verwendbaren Ordner (wie bisher).
 * Mit Wahl: jeder gewaehlte Ordner kommt aus der Bibliothek, in der er steht -
 * der eigenen oder einer Zusatz-Bibliothek. Ein Ordner, der in der eigenen
 * Bibliothek steht, geht vor.
 */
export async function bibliotheksQuellen(track: Track, gewaehlt: string[]): Promise<BibliotheksQuelle[]> {
  const eigene = clipSparte(track);
  const verwendbar = await usableFolderIds(eigene);
  const zusatz = zusatzBibliotheken(track);
  if (!gewaehlt.length || !zusatz.length) {
    return [{ track: eigene, ordner: geltendeOrdner(verwendbar, gewaehlt) }];
  }

  const fremd: BibliotheksQuelle[] = [];
  const fremdeIds = new Set<string>();
  for (const t of zusatz) {
    const zeilen = await prisma.sourceFolder.findMany({
      where: { track: t, useInVideos: true, driveFolderId: { in: gewaehlt } },
      select: { driveFolderId: true },
    });
    const ids = zeilen.map((z) => z.driveFolderId).filter((id) => !(verwendbar ?? []).includes(id));
    if (ids.length) {
      fremd.push({ track: t, ordner: ids });
      ids.forEach((id) => fremdeIds.add(id));
    }
  }

  const eigeneWahl = gewaehlt.filter((id) => !fremdeIds.has(id));
  const quellen: BibliotheksQuelle[] = [];
  if (eigeneWahl.length) quellen.push({ track: eigene, ordner: geltendeOrdner(verwendbar, eigeneWahl) });
  quellen.push(...fremd);
  // Lauter unbekannte Ordner: nichts waehlbar, aber kein Zugriff auf alles.
  return quellen.length ? quellen : [{ track: eigene, ordner: [] }];
}

/**
 * Die Clips der Sparte, die zu ihrer Bibliothek gehoeren - plus ihre
 * Rotations- und Rang-Gunst je Bibliothek, falls mehrere im Spiel sind.
 */
async function gunstKarten(quellen: BibliotheksQuelle[]) {
  const karten = new Map<Track, { gunst: Map<string, number>; frische: Map<string, number> }>();
  for (const q of quellen) {
    if (karten.has(q.track)) continue;
    karten.set(q.track, { gunst: await rangGunst(q.track), frische: await rotationsGunst(q.track) });
  }
  return karten;
}

/**
 * Die Clips der letzten Videos dieser Clip-Bibliothek, neueste zuerst - je
 * Video die Clip-IDs in der Reihenfolge der Szenen (die erste ist also die
 * Eroeffnung, die man zuerst sieht).
 *
 * Gelesen wird aus den gespeicherten Szenen der Auftraege, nicht aus
 * lastUsedAt: nur so laesst sich sagen, WELCHER Clip ein Video eroeffnet hat.
 * Gescheiterte Auftraege zaehlen nicht - gesehen hat sie niemand. Sparten, die
 * sich eine Bibliothek teilen (Promo und Interaktion), teilen sich auch den
 * Verlauf.
 */
export async function juengsterVerlauf(track: Track, anzahl: number): Promise<string[][]> {
  const quelle = clipSparte(track);
  const sparten = TRACK_LISTE.filter((t) => clipSparte(t.key) === quelle).map((t) => t.key);
  const videos = await prisma.promoVideo.findMany({
    where: { track: { in: sparten }, status: { not: "failed" } },
    orderBy: { createdAt: "desc" },
    take: anzahl,
    select: { scenes: true },
  });
  return videos.map((v) =>
    (Array.isArray(v.scenes) ? (v.scenes as unknown as { clipId?: string }[]) : [])
      .map((s) => s?.clipId ?? "")
      .filter(Boolean),
  );
}

/**
 * Der Kandidatenkreis fuer einen viralen Edit.
 *
 * Er wird AUSGELOST und nicht mehr von oben abgeschnitten (Begruendung und
 * Gewichte: siehe clipRotation.ts). Die Qualitaet bleibt gewahrt, weil nur
 * Clips ab der Schwelle "gut genug" ueberhaupt in die Ziehung kommen. Danach
 * waehlt Gemini aus diesem Kreis weiterhin, was zum Text passt - die Passung
 * bleibt, die Abwechslung kommt vom Los.
 *
 * Als eigene Funktion, weil sich hier alles entscheidet, was Ordner, Rangfolge
 * und Rotation bewirken - und weil sich das ohne Gemini pruefen laesst.
 */
export async function viraleKandidaten(
  track: Track,
  wantedCount: number,
  ausgeschlossen: string[],
  zufall: () => number = Math.random,
  /**
   * Mit Regieanweisung: der Kreis ist breit (bis 40 Clips) statt ausgelost auf
   * 15. Verlangt die Anweisung "ein Double Kong" oder "ein Fail zum Schluss",
   * muss ein solcher Clip ueberhaupt zur Wahl stehen - in einem zufaelligen
   * Kreis von 15 ist er es meist nicht, und die Anweisung blieb wirkungslos.
   */
  breit = false,
  /** Aus welchen Ordnern das Konzept Clips nehmen darf; leer = alle verwendbaren. */
  ordnerIds: string[] = [],
) {
  // Die Clip-Bibliothek der Sparte - bei den Interaktions-Reels die der Promo-Sparte.
  const quellen = await bibliotheksQuellen(track, ordnerIds);
  const karten = await gunstKarten(quellen);
  const nachKrassheit = bewertungsart(track) === "krassheit";

  // Mindestbewertung, unter der ein Clip gar nicht erst in Frage kommt: einen
  // Clip ohne Trick bei den Reels, einen ohne sichtbare Kleidung dort, wo die
  // Ware gezeigt werden soll. Darueber liegt die Schwelle "gut genug".
  const basis = nachKrassheit ? STUNT_SCORE_THRESHOLD : APPAREL_SCORE_THRESHOLD;
  const gute = nachKrassheit ? Math.max(basis, GUTE_BEWERTUNG) : basis;

  const alle = await prisma.clip.findMany({
    where: {
      // Nicht CURRENT: siehe MIN_USABLE_ANALYSIS_VERSION. Ein Hochzaehlen der
      // aktuellen Version darf die Videoerzeugung nicht anhalten.
      analysisVersion: { gte: MIN_USABLE_ANALYSIS_VERSION },
      // Von Hand stillgelegte Clips und Ordner kommen in keinem Video vor.
      disabled: false,
      ...(ausgeschlossen.length ? { id: { notIn: ausgeschlossen } } : {}),
      // Je Bibliothek (die eigene, bei gewaehlten Ordnern auch Zusatz-
      // Bibliotheken) mit deren Mindestbewertung und gewaehlten Ordnern.
      OR: quellen.map((q) => ({
        track: q.track,
        ...bewertungsFilter(q.track === clipSparte(track) ? track : q.track),
        ...(q.ordner !== null ? { rootFolderId: { in: q.ordner } } : {}),
      })),
    },
  });

  // So breit wie die Gewuenschten plus Ersatzleute, mindestens aber so, wie
  // viele Clips tatsaechlich rotieren sollen.
  const kreisGroesse = Math.max(wantedCount + VIRAL_POOL_SPARE, ROTIERENDER_KREIS);

  const verlauf = await juengsterVerlauf(track, EROEFFNUNG_SPERRE_VIDEOS);
  const stufe = waehlbareClips(alle, (c) => punkteVon(c, track), verlauf, {
    // Breit: die Anweisung entscheidet, nicht die Qualitaetsschwelle - ein
    // verlangter Fail hat selten 0,6 - und nur die letzten 2 Videos sind gesperrt.
    gute: breit ? basis : gute,
    basis,
    noetig: breit ? Math.min(kreisGroesse, 25) : kreisGroesse,
    ...(breit ? { sperreVideos: 2 } : {}),
  });

  const gezogen = ziehe(
    stufe.liste.map((c) => ({
      wert: c,
      gewicht: clipGewicht({
        bewertung: punkteVon(c, track),
        schwelle: gute,
        frische: karten.get(c.track as Track)?.frische.get(c.id) ?? 0.5,
        gunst: karten.get(c.track as Track)?.gunst.get(c.id) ?? 0.5,
        neu: c.lastUsedAt === null,
      }),
    })),
    breit ? BREITER_KREIS : kreisGroesse,
    zufall,
  );

  if (gezogen.length) {
    await logActivity(
      `${trackLabel(track)}: Kandidatenkreis ${gezogen.length} aus ${stufe.liste.length} Clips ausgelost ` +
        `(Sperre: letzte ${stufe.sperre} Videos, Schwelle ${stufe.schwelle.toFixed(2)}).`,
      { track },
    );
  }

  // Beste zuerst - so sieht Gemini die Kandidaten wie bisher.
  return gezogen.sort((a, b) => punkteVon(b, track) - punkteVon(a, track));
}

export interface PlanClip {
  clip: Awaited<ReturnType<typeof prisma.clip.findMany>>[number];
  /** Zu welchem Abschnitt des Plans der Clip gehoert. */
  abschnitt: number;
}

/**
 * Waehlt die Clips nach dem Clip-Aufbau des Konzepts: je Abschnitt aus dessen
 * Ordnern (sonst den Ordnern des Konzepts), der Reihe nach, ohne einen Clip
 * zweimal zu nehmen.
 *
 * Gezogen wird wie sonst: gewichtet nach Bewertung, Frische und Handrang, mit
 * der Sperrfrist der letzten Videos (die sich lockert, wenn zu wenig uebrig
 * bleibt). Hat ein Abschnitt eigene Ordner gewaehlt, gilt die Mindestbewertung
 * der Sparte dort nicht mehr (bei den Kleider-Sparten): wer einen Ordner ausdruecklich
 * waehlt, will aus ihm nehmen - auch Action-Clips, auf denen die Kleidung
 * nicht gross im Bild ist.
 *
 * Eine zu kleine Auswahl bricht nicht ab: es kommen weniger Clips, und das steht
 * im Protokoll.
 */
export async function waehleClipsNachPlan(
  track: Track,
  plan: ClipAbschnitt[],
  ausgeschlossen: string[],
  konzeptOrdner: string[],
  zufall: () => number = Math.random,
): Promise<PlanClip[]> {
  const nachKrassheit = bewertungsart(track) === "krassheit";
  const basis = nachKrassheit ? STUNT_SCORE_THRESHOLD : APPAREL_SCORE_THRESHOLD;
  const gute = nachKrassheit ? Math.max(basis, GUTE_BEWERTUNG) : basis;
  const verlauf = await juengsterVerlauf(track, SPERRE_VIDEOS);
  const gesperrt = clipsDerVideos(verlauf, SPERRE_VIDEOS);

  const benutzt = new Set(ausgeschlossen);
  const ergebnis: PlanClip[] = [];

  for (let a = 0; a < plan.length; a++) {
    const abschnitt = plan[a];
    // Die Ordner des Abschnitts, sonst die des Konzepts - jeder aus der
    // Bibliothek, in der er steht (auch dem Sports-Material).
    const gewaehlt = abschnitt.ordnerIds.length ? abschnitt.ordnerIds : konzeptOrdner;
    const quellen = await bibliotheksQuellen(track, gewaehlt);
    const karten = await gunstKarten(quellen);
    const eigeneOrdner = abschnitt.ordnerIds.length > 0;
    // Ausdruecklich gewaehlter Ordner bei den Kleider-Sparten: ohne
    // Mindestbewertung fuer sichtbare Kleidung (Action-Clips). Ein Trick-Clip aus
    // der Sports-Bibliothek braucht dagegen weiter einen erkannten Trick.
    const lockerFuerKleidung = !nachKrassheit && eigeneOrdner;

    const zeilen = await prisma.clip.findMany({
      where: {
        analysisVersion: { gte: MIN_USABLE_ANALYSIS_VERSION },
        disabled: false,
        ...(benutzt.size ? { id: { notIn: [...benutzt] } } : {}),
        OR: quellen.map((q) => ({
          track: q.track,
          ...(q.track === clipSparte(track) && lockerFuerKleidung ? {} : bewertungsFilter(q.track === clipSparte(track) ? track : q.track)),
          ...(q.ordner !== null ? { rootFolderId: { in: q.ordner } } : {}),
        })),
      },
    });
    const brauchbar = zeilen;
    const gut = lockerFuerKleidung
      ? brauchbar
      : brauchbar.filter((c) => punkteVon(c, track) >= gute);

    // Strengste Stufe, die noch genug Clips hergibt.
    let pool = gut.filter((c) => !gesperrt.has(c.id));
    if (pool.length < abschnitt.anzahl) pool = gut;
    if (pool.length < abschnitt.anzahl) pool = brauchbar;

    const gezogen = ziehe(
      pool.map((c) => ({
        wert: c,
        gewicht: clipGewicht({
          bewertung: punkteVon(c, track),
          schwelle: gute,
          frische: karten.get(c.track as Track)?.frische.get(c.id) ?? 0.5,
          gunst: karten.get(c.track as Track)?.gunst.get(c.id) ?? 0.5,
          neu: c.lastUsedAt === null,
        }),
      })),
      abschnitt.anzahl,
      zufall,
    );

    if (gezogen.length < abschnitt.anzahl) {
      await logActivity(
        `${trackLabel(track)}: Clip-Aufbau Abschnitt ${a + 1}` +
          (abschnitt.label ? ` ("${abschnitt.label}")` : "") +
          `: gewuenscht ${abschnitt.anzahl}, verfuegbar ${gezogen.length}` +
          (eigeneOrdner ? " - Ordner pruefen (analysierte, nicht stillgelegte Clips?)." : "."),
        { level: "error", track },
      );
    }
    for (const clip of gezogen) {
      benutzt.add(clip.id);
      ergebnis.push({ clip, abschnitt: a });
    }
  }
  return ergebnis;
}

/** Nach dem Vorbild der Referenz: rund eine Sekunde je Einstellung. */
const VIRAL_TARGET_SECONDS_PER_SCENE = 1.0;

/** Ein Trick, der länger dauert, darf seine Szene entsprechend ausdehnen -
 *  lieber eine etwas längere Einstellung als eine abgeschnittene Landung. */
const VIRAL_MAX_SECONDS_PER_SCENE = 1.8;
const VIRAL_MIN_SECONDS_PER_SCENE = 0.7;

const VIRAL_DEFAULT_TOTAL_SECONDS = 13;

/**
 * So viele Einstellungen braucht ein Edit mindestens - darunter wirkt er wie ein
 * abgebrochener Clip. Wird auch als Untergrenze für die Auswahl genutzt: gibt es
 * genug taugliche Clips, entsteht immer ein Video mit mindestens so vielen
 * Szenen.
 *
 * Der Grund, warum das eine eigene Untergrenze braucht: in den Kleider-Sparten
 * (apparel) haben die Clips keine kurzen Trickfenster, sondern ~1,8s lange
 * Ausschnitte. Bei einer knappen Ziellänge war die Längenbremse (used >=
 * totalSeconds) sonst schon nach zwei Szenen erreicht, und der Edit fiel an
 * dieser Mindestzahl durch - Tag für Tag. Bei den viralen Sparten sind die
 * Szenen kurz genug, dass diese Zahl längst vorher erreicht ist; dort ändert
 * die Untergrenze nichts.
 */
const VIRAL_MIN_SCENES = 3;

/** Ersatzleute über die gewünschte Anzahl hinaus. */
const VIRAL_POOL_SPARE = 6;

/**
 * Wie viele Clips mindestens im Kandidatenkreis stehen sollen.
 *
 * Aus dem Betrieb: die Sparte hat rund 25 brauchbare Clips, und davon sollen
 * etwa die besten 15 rotieren. Ein Kreis, der kleiner ist als diese Zahl, kann
 * gar nicht rotieren - selbst mit dem höchsten Bonus stehen dann immer
 * dieselben zur Wahl.
 *
 * Wächst die Bibliothek, gehört der Wert hoch. Er deckelt nach oben nichts:
 * verlangt ein Konzept mehr Einstellungen, gewinnt wantedCount + Ersatzleute.
 */
const ROTIERENDER_KREIS = Number(process.env.VIRAL_ROTATION_POOL ?? 15);

/** Grösse des Kreises, wenn eine Regieanweisung die Auswahl steuert. */
const BREITER_KREIS = 40;

export interface ViralComposeOptions {
  /** Text des Overlays - stammt aus dem gewählten Konzept. */
  hookText: string;
  /** Wie viele Einstellungen. Ohne Angabe aus der Zielllänge abgeleitet. */
  clipCount?: number;
  totalSeconds?: number;
  /**
   * Clips, die für dieses Video nicht infrage kommen.
   *
   * Gebraucht, wenn ein Tageslauf mehrere Edits erzeugt: die Auswahl nimmt
   * immer die bestbewerteten Tricks, also bekämen alle Videos eines Laufs
   * sonst dieselben Clips und wären kaum zu unterscheiden.
   */
  excludeClipIds?: string[];
  /**
   * Die Textphasen des Konzepts. Bei mehr als einer bekommt die erste eine
   * eigene, längere Eröffnungseinstellung.
   */
  textPhases?: ConceptTextPhase[];
  /**
   * Worum es gehen soll, ohne dass es im Bild steht - aus dem Dialog.
   *
   * Getrennt vom hookText, weil beides auseinanderfallen kann: "5 Clips,
   * möglichst Stürze" sagt, was gesucht wird, der eingeblendete Text sagt
   * etwas ganz anderes. Ohne dieses Feld wäre die Auswahl blind für den
   * eigentlichen Wunsch.
   */
  themeHint?: string;
  /**
   * Das behaltene Referenzvideo (öffentliche Adresse). Nur gesetzt, wenn das
   * Konzept Fremdmaterial hat - dann können einzelne Phasen einen Ausschnitt
   * daraus 1:1 zeigen.
   */
  referenceVideoUrl?: string | null;
  /**
   * Übersteuerung des Fremdmaterials: "auto" folgt der Analyse (Phasen mit
   * useReference), "an" erzwingt es, "aus" verbietet es (rein eigene Clips).
   */
  foreignMode?: string | null;
  /** Aus welchen Ordnern das Konzept Clips nehmen darf; leer = alle verwendbaren. */
  ordnerIds?: string[];
  /** Der Clip-Aufbau des Konzepts ("3 aus Ordner A, dann 4 aus B"); null = freie Auswahl. */
  clipPlan?: ClipAbschnitt[] | null;
}

/** Wie lang die Aufbau-Einstellung höchstens und mindestens sein darf. */
const SETUP_MIN_SECONDS = 2;
const SETUP_MAX_SECONDS = 5;

/**
 * Mindestdauer, damit ein Text lesbar ist.
 *
 * Die Länge stammt sonst aus der Vorlage - ist die dort sehr knapp bemessen
 * oder wurde sie falsch geschätzt, bliebe der Text unlesbar stehen. Lehre aus
 * dem Schwesterprojekt: Lesezeit einplanen.
 */
export function lesezeitSekunden(text: string): number {
  const woerter = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.min(LESEZEIT_DECKEL, 0.6 + woerter * 0.32);
}

/**
 * Obergrenze der eingeplanten Lesezeit.
 *
 * Ohne sie wächst die Eröffnungseinstellung mit jedem Wort weiter: ein Text
 * mit vierzehn Wörtern verlangte fünf Sekunden, und die bekam er auch, weil
 * SETUP_MAX_SECONDS genau dort liegt. Ein Reel, das fünf Sekunden lang ein
 * Standbild mit Text zeigt, ist vorbei, bevor der erste Trick kommt.
 *
 * Der Wert stammt aus dem Vorgängersystem, das dort seit Langem läuft. Er
 * deckelt nur die LESEZEIT: verlangt eine Vorlage ausdrücklich eine längere
 * Eröffnung, gilt weiterhin ihre Angabe.
 */
const LESEZEIT_DECKEL = 3.2;

/**
 * Schneidet eine Szene so zu, dass der Trick darin vollständig vorkommt.
 *
 * Massgeblich ist das analysierte Trickfenster, nicht eine feste Sekundenzahl:
 * ein Backflip dauert eine halbe Sekunde, ein Precision-Sprung über eine
 * Lücke deutlich länger. Wird stur auf 1,0s geschnitten, fehlt beim einen die
 * Landung und beim anderen passiert die halbe Zeit nichts. Die Zielllänge
 * steuert deshalb nur, wie viele Einstellungen ins Video passen.
 */
export function viralSceneWindow(clip: {
  highlightStartMs: number | null;
  highlightEndMs: number | null;
  peakMs?: number | null;
  startMs: number | null;
  endMs: number | null;
  durationMs: number | null;
}): { startMs: number; seconds: number } {
  const limit = clip.durationMs ?? Number.MAX_SAFE_INTEGER;

  // Ohne erkanntes Trickfenster bleibt der analysierte Ausschnitt - besser als
  // nichts, aber es ist der Ausnahmefall.
  const takeoff = clip.highlightStartMs ?? clip.startMs ?? 0;
  const landing = clip.highlightEndMs ?? clip.endMs ?? takeoff + 1000;

  const wanted = (landing - takeoff) / 1000 + 0.55; // Vorlauf plus Nachlauf
  const seconds = Math.min(
    VIRAL_MAX_SECONDS_PER_SCENE,
    Math.max(VIRAL_MIN_SECONDS_PER_SCENE, wanted),
  );

  // Passt der ganze Trick in eine Einstellung, entscheidet der Absprung: er
  // bekommt ein Fünftel der Szene als Vorlauf, der Rest gehört dem Flug und
  // der Landung. Das ist der Normalfall und bleibt unverändert.
  //
  // Ist der Trick dagegen länger als eine Einstellung dauern darf - Anlauf,
  // Klettern, dann der Salto -, führt derselbe Schnitt dazu, dass die Landung
  // hinten herausfällt: gezeigt wird der Anlauf, die Pointe fehlt. Dann
  // entscheidet der Höhepunkt, und der Rest des Trickfensters fällt weg.
  const peak = clip.peakMs;
  const peakBrauchbar =
    peak !== null && peak !== undefined && peak >= takeoff && peak <= landing;

  let startMs =
    wanted > VIRAL_MAX_SECONDS_PER_SCENE && peakBrauchbar
      ? peak - seconds * 1000 * PEAK_VORLAUF_ANTEIL
      : takeoff - seconds * 1000 * 0.2;
  startMs = Math.max(0, Math.min(startMs, limit - seconds * 1000));

  return { startMs: Math.round(Math.max(0, startMs)), seconds: Math.round(seconds * 100) / 100 };
}

/**
 * Wie viel der Einstellung vor dem Höhepunkt liegt, wenn nach ihm geschnitten
 * wird.
 *
 * Weniger als die Hälfte, weil danach mehr passieren muss als davor: der
 * Aufprall, die Landung, das Ausrollen. Davor reicht ein kurzer Anlauf, damit
 * der Moment nicht aus dem Nichts kommt.
 */
const PEAK_VORLAUF_ANTEIL = 0.4;

export interface SzenenKandidat {
  clipId: string;
  driveFileId: string;
  startMs: number;
  seconds: number;
}

/**
 * Füllt die Einstellungen eines Edits nach Reihenfolge und Ziellänge - der
 * Kern, an dem sich der Kleider-Fehler zeigte, deshalb als reine, prüfbare
 * Funktion herausgezogen.
 *
 * Regeln:
 *  - Die Ziellänge ist eine Obergrenze, keine Quote: lieber etwas länger als
 *    eine abgeschnittene letzte Einstellung.
 *  - ABER erst ab `minSzenen` greift diese Bremse. Sonst reichen bei langen
 *    Einstellungen (Kleider-Clips: ~1,8s) schon zwei, um die Ziellänge zu
 *    erreichen, und der Edit fällt an der Mindestzahl durch. Bis `minSzenen`
 *    erreicht ist, wird also weiter gefüllt, solange Kandidaten da sind.
 */
export function fuelleSzenenNachBudget(
  kandidaten: SzenenKandidat[],
  totalSeconds: number,
  minSzenen = VIRAL_MIN_SCENES,
): ComposedScene[] {
  const scenes: ComposedScene[] = [];
  let used = 0;

  for (const k of kandidaten) {
    if (
      scenes.length >= minSzenen &&
      used + k.seconds > totalSeconds + VIRAL_MAX_SECONDS_PER_SCENE
    ) {
      break;
    }

    scenes.push({
      clipId: k.clipId,
      driveFileId: k.driveFileId,
      startMs: k.startMs,
      endMs: k.startMs + Math.round(k.seconds * 1000),
      seconds: k.seconds,
    });
    used += k.seconds;

    if (scenes.length >= minSzenen && used >= totalSeconds) break;
  }

  return scenes;
}

/**
 * Schneidet die Eröffnungseinstellung zu.
 *
 * Anders als bei den Höhepunkten steht hier die Dauer fest - sie kommt aus der
 * Vorlage. Liegt im Clip ein Trick, endet der Ausschnitt kurz danach: in der
 * Vorlage steht der Aufbau-Text über einer Einstellung, die mit dem Absprung
 * endet, und genau dieser Rhythmus soll erhalten bleiben.
 */
function setupSceneWindow(
  clip: { highlightEndMs: number | null; durationMs: number | null },
  seconds: number,
): { startMs: number; seconds: number } {
  const limit = clip.durationMs ?? seconds * 1000;
  const dauerMs = Math.min(seconds * 1000, limit);

  const ende = clip.highlightEndMs ? Math.min(clip.highlightEndMs + 300, limit) : dauerMs;
  const startMs = Math.max(0, Math.min(ende - dauerMs, limit - dauerMs));

  return { startMs: Math.round(startMs), seconds: Math.round((dauerMs / 1000) * 100) / 100 };
}

/** Sucht die Eröffnungseinstellung passend zum Bild der Vorlage. */
async function waehleAufbauSzene(
  track: Track,
  phase: ConceptTextPhase,
  ausgeschlossen: string[],
  ordnerIds: string[] = [],
): Promise<ComposedScene | null> {
  // Bewusst ohne Mindestbewertung: der Aufbau darf ausdrücklich ein ruhiger
  // Clip sein, und genau die sind sonst aussortiert.
  const verwendbar = geltendeOrdner(await usableFolderIds(clipSparte(track)), ordnerIds);
  const alle = await prisma.clip.findMany({
    where: {
      track: clipSparte(track),
      // Verwendbar, nicht aktuell - siehe MIN_USABLE_ANALYSIS_VERSION.
      analysisVersion: { gte: MIN_USABLE_ANALYSIS_VERSION },
      disabled: false,
      ...(verwendbar ? { rootFolderId: { in: verwendbar } } : {}),
      ...(ausgeschlossen.length ? { id: { notIn: ausgeschlossen } } : {}),
    },
  });
  if (!alle.length) return null;

  // Ausgelost statt "die 30 am laengsten nicht verwendeten": die Gemini-Wahl
  // fiel immer wieder auf denselben Clip (IMG_1554 eroeffnete 9 von 20
  // Videos). Gesperrt sind die Eroeffnungen der letzten 10 Videos und alles,
  // was in den letzten 2 vorkam; reicht das nicht, lockert sich zuerst die
  // zweite, dann die erste Sperre.
  const verlauf = await juengsterVerlauf(track, EROEFFNUNG_SPERRE_VIDEOS);
  const alteEroeffnungen = eroeffnungenDerVideos(verlauf, EROEFFNUNG_SPERRE_VIDEOS);
  const juengste = clipsDerVideos(verlauf, 2);
  const MIN_AUSWAHL = 8;
  let pool = alle.filter((c) => !alteEroeffnungen.has(c.id) && !juengste.has(c.id));
  if (pool.length < MIN_AUSWAHL) pool = alle.filter((c) => !alteEroeffnungen.has(c.id));
  if (pool.length < MIN_AUSWAHL) pool = alle;

  const frische = await rotationsGunst(clipSparte(track));
  const kandidaten = ziehe(
    pool.map((c) => ({
      wert: c,
      gewicht: clipGewicht({
        bewertung: punkteVon(c, track),
        schwelle: 0,
        frische: frische.get(c.id) ?? 0.5,
        gunst: 0.5,
        neu: c.lastUsedAt === null,
      }),
    })),
    10,
  );

  const beschreibungen = await folderDescriptions(clipSparte(track));
  const gewaehlt = await selectSetupClip(
    kandidaten.map((c) => ({
      id: c.id,
      description: c.description ?? "",
      stuntScore: c.stuntScore ?? 0,
      seconds: (c.durationMs ?? 0) / 1000,
      folderContext: c.rootFolderId ? beschreibungen.get(c.rootFolderId) : undefined,
    })),
    phase.sceneHint,
    phase.text,
  );

  const clip = kandidaten.find((c) => c.id === gewaehlt) ?? kandidaten[0];

  // Die Vorlage gibt die Dauer vor; die Lesezeit ist die Untergrenze, damit
  // ein langer Aufbau-Text nicht unlesbar vorbeihuscht.
  const gewuenscht = Math.min(
    SETUP_MAX_SECONDS,
    Math.max(SETUP_MIN_SECONDS, phase.seconds, lesezeitSekunden(phase.text)),
  );
  const fenster = setupSceneWindow(clip, gewuenscht);

  await logActivity(
    `Eröffnung gewählt: ${clip.name} (Trick-Bewertung ${(clip.stuntScore ?? 0).toFixed(2)}) ` +
      `über ${fenster.seconds.toFixed(1)}s. Gesucht war: ${phase.sceneHint || "(kein Hinweis)"}`,
    { track },
  );

  return {
    clipId: clip.id,
    driveFileId: clip.driveFileId,
    startMs: fenster.startMs,
    endMs: fenster.startMs + Math.round(fenster.seconds * 1000),
    seconds: fenster.seconds,
  };
}

/**
 * Ob eine Phase ihren Bildinhalt 1:1 aus der Vorlage übernimmt.
 *
 * Nur mit brauchbarem Fenster (Ende nach Anfang) - ohne das gäbe es nichts
 * abzuspielen, und die Phase gilt als eigene Aufnahme.
 */
function istFremdPhase(p: ConceptTextPhase): boolean {
  return (
    p.useReference === true &&
    typeof p.refStartMs === "number" &&
    typeof p.refEndMs === "number" &&
    p.refEndMs > p.refStartMs
  );
}

/**
 * Entscheidet, ob für dieses Video Fremdmaterial verwendet wird.
 *
 * Voraussetzung ist immer ein behaltenes Referenzvideo und mindestens eine
 * Phase mit erkanntem Ausschnitt. "aus" schaltet es ab (rein eigene Clips),
 * "auto" und "an" folgen den erkannten Phasen - "an" ist die ausdrückliche
 * Bestätigung des Nutzers, falls die Analyse unsicher war.
 */
function fremdmaterialAktiv(
  foreignMode: string | null | undefined,
  referenceVideoUrl: string | null | undefined,
  phasen: ConceptTextPhase[],
): boolean {
  if (!referenceVideoUrl) return false;
  if (foreignMode === "aus") return false;
  return phasen.some(istFremdPhase);
}

/**
 * Stellt einen Edit zusammen, bei dem einzelne Phasen einen Ausschnitt der
 * Vorlage 1:1 zeigen (Meme, Filmszene, die im Text genannte Aufnahme).
 *
 * Anders als der Montage-Weg geht das Phase für Phase in der Reihenfolge des
 * Konzepts vor: eine Fremdphase wird zu genau einer Szene aus dem
 * Referenzvideo (Fenster refStartMs..refEndMs), eine eigene Phase wird aus den
 * stärksten eigenen Clips gefüllt, bis ihre Dauer erreicht ist. Der Text jeder
 * Phase liegt über genau diesem Abschnitt - beim "One Ball / Two Ball"-Beispiel
 * steht also "One Ball" über den übernommenen Ballsport-Aufnahmen und erst
 * danach kommen die eigenen Clips.
 */
async function composeViralVideoMitFremdmaterial(
  track: Track,
  options: ViralComposeOptions,
  referenceVideoUrl: string,
  phasen: ConceptTextPhase[],
): Promise<ComposedVideo> {
  const eigenePhasen = phasen.filter((p) => !istFremdPhase(p));
  const eigeneSekunden = eigenePhasen.reduce((a, p) => a + Math.max(1, p.seconds), 0);

  // Genug eigene Clips für alle eigenen Phasen sammeln - grob ein Clip je
  // Sekunde, mindestens einer je Phase.
  let orderedClips: Awaited<ReturnType<typeof viraleKandidaten>> = [];
  if (eigenePhasen.length) {
    const gewuenschteClips = Math.max(
      eigenePhasen.length,
      Math.round(eigeneSekunden / VIRAL_TARGET_SECONDS_PER_SCENE),
    );
    const konzeptOrdnerFremd = options.ordnerIds ?? [];
    let candidates = await viraleKandidaten(
      track,
      gewuenschteClips,
      options.excludeClipIds ?? [],
      Math.random,
      false,
      konzeptOrdnerFremd,
    );
    if (candidates.length < eigenePhasen.length && (options.excludeClipIds ?? []).length) {
      candidates = await viraleKandidaten(track, gewuenschteClips, [], Math.random, false, konzeptOrdnerFremd);
    }
    if (!candidates.length) {
      throw new Error(
        "Für den eigenen Teil dieses Edits stehen keine verwertbaren Höhepunkte bereit - erst die Clips analysieren.",
      );
    }

    const beschreibungen = await folderDescriptions(clipSparte(track));
    const payload: ViralCandidate[] = candidates.map((c) => ({
      id: c.id,
      description: c.description ?? "",
      momentDescription: c.momentDescription ?? undefined,
      stuntScore: punkteVon(c, track),
      trickMs: (c.highlightEndMs ?? 0) - (c.highlightStartMs ?? 0),
      folderContext: c.rootFolderId ? beschreibungen.get(c.rootFolderId) : undefined,
      momentArt: c.momentArt ?? undefined,
    }));
    const orderedIds = await selectViralScenes(
      payload,
      candidates.length,
      options.hookText,
      options.themeHint ?? "",
    );
    const byId = new Map(candidates.map((c) => [c.id, c]));
    orderedClips = orderedIds
      .map((id) => byId.get(id))
      .filter((c): c is NonNullable<typeof c> => !!c);
  }

  const alleSzenen: ComposedScene[] = [];
  const textPhases: ComposedTextPhase[] = [];
  let cursorMs = 0;
  let clipPtr = 0;

  for (const phase of phasen) {
    const phasenStartMs = cursorMs;

    if (istFremdPhase(phase)) {
      const dauerMs = phase.refEndMs! - phase.refStartMs!;
      alleSzenen.push({
        clipId: "",
        driveFileId: "",
        startMs: phase.refStartMs!,
        endMs: phase.refEndMs!,
        seconds: Math.round((dauerMs / 1000) * 100) / 100,
        sourceUrl: referenceVideoUrl,
      });
      cursorMs += dauerMs;
    } else {
      // Eigene Clips füllen, bis die Dauer der Phase erreicht ist - aber
      // mindestens einen, sonst bliebe die Phase textlos ohne Bild.
      const zielSekunden = Math.max(1, phase.seconds);
      let genutzt = 0;
      let gesetzt = 0;
      while (clipPtr < orderedClips.length) {
        const clip = orderedClips[clipPtr];
        const { startMs, seconds } = viralSceneWindow(clip);
        alleSzenen.push({
          clipId: clip.id,
          driveFileId: clip.driveFileId,
          startMs,
          endMs: startMs + Math.round(seconds * 1000),
          seconds,
        });
        cursorMs += Math.round(seconds * 1000);
        genutzt += seconds;
        gesetzt++;
        clipPtr++;
        if (gesetzt >= 1 && genutzt >= zielSekunden) break;
      }
    }

    const dauerMs = cursorMs - phasenStartMs;
    // Fremdphasen bekommen KEINE eigene Texteinblendung: der übernommene
    // Ausschnitt trägt den Text der Vorlage schon in sich (er ist ja 1:1
    // übernommen), ein zweites Overlay würde ihn doppeln. Nur eigene Phasen
    // legen ihren Text über die Montage.
    // Phasen ohne Bild (die Clips gingen aus) tragen wir gar nicht ein.
    if (dauerMs > 0 && !istFremdPhase(phase)) {
      textPhases.push({ text: phase.text, startMs: phasenStartMs, durationMs: dauerMs });
    }
  }

  if (alleSzenen.length < 1) {
    throw new Error("Zu wenige verwertbare Szenen für einen Edit mit Fremdmaterial.");
  }

  const fremdAnzahl = alleSzenen.filter((s) => s.sourceUrl).length;
  const gesamt = alleSzenen.reduce((a, s) => a + s.seconds, 0);
  await logActivity(
    `${trackLabel(track)}: Edit mit Fremdmaterial zusammengestellt - ` +
      `${alleSzenen.length} Szenen (${fremdAnzahl} aus der Vorlage), ${gesamt.toFixed(1)}s.`,
    { track },
  );

  const fileTitle = await erfindeVideoTitel({
    sceneDescriptions: await beschreibungenFuer(alleSzenen),
    texts: phasen.map((p) => p.text),
    track,
  });

  return { hookText: phasen[0].text, scenes: alleSzenen, textPhases, fileTitle };
}

/** Stellt einen viralen Edit aus den stärksten Höhepunkten zusammen. */
export async function composeViralVideo(
  track: Track,
  options: ViralComposeOptions,
): Promise<ComposedVideo> {
  const gesamtSoll = options.totalSeconds ?? VIRAL_DEFAULT_TOTAL_SECONDS;
  let phasen: ConceptTextPhase[] = options.textPhases?.length
    ? options.textPhases
    : [{ text: options.hookText, seconds: gesamtSoll, role: "plain", sceneHint: "" }];

  // Konzepte mit Fremdmaterial gehen einen eigenen Weg: dort muss ein
  // Ausschnitt der Vorlage 1:1 an genau der Phase erscheinen, die ihn braucht.
  // Der bewährte Montage-Weg unten bleibt für alle anderen Konzepte
  // unangetastet.
  if (fremdmaterialAktiv(options.foreignMode, options.referenceVideoUrl, phasen)) {
    // Schutz für Konzepte, bei denen ALLE Phasen als Vorlage markiert sind:
    // ohne eigenen Teil entstünde eine reine Kopie des Referenzvideos.
    const gesichert = sichereEigenenTeil(phasen);
    if (gesichert.korrigiert) {
      await logActivity(
        `${trackLabel(track)}: Alle Textphasen des Konzepts waren als Vorlage markiert - ` +
          "übernommen wird nur die erste, der Rest sind eigene Clips. Konzept bitte prüfen.",
        { track, level: "error" },
      );
    }
    phasen = gesichert.phasen;
    if (fremdmaterialAktiv(options.foreignMode, options.referenceVideoUrl, phasen)) {
      return composeViralVideoMitFremdmaterial(track, options, options.referenceVideoUrl!, phasen);
    }
  }

  // Bei mehreren Textphasen bekommt der Aufbau eine eigene, längere
  // Eröffnungseinstellung. Die Montage teilt sich den Rest.
  // Mit Clip-Aufbau legt das Konzept selbst fest, welche Clips woher kommen -
  // dann gibt es keine eigene Eroeffnungsszene.
  const clipPlan = bereinigePlan(options.clipPlan);
  const konzeptOrdner = options.ordnerIds ?? [];
  const aufbau =
    phasen.length > 1 && !clipPlan
      ? await waehleAufbauSzene(track, phasen[0], options.excludeClipIds ?? [], konzeptOrdner)
      : null;

  const totalSeconds = Math.max(3, gesamtSoll - (aufbau?.seconds ?? 0));
  const wantedCount = Math.max(
    2,
    (options.clipCount ?? Math.round(gesamtSoll / VIRAL_TARGET_SECONDS_PER_SCENE)) -
      (aufbau ? 1 : 0),
  );

  // Hier zählt die Bewertung, nicht die Rotation.
  //
  // In der Promo-Sparte ist es andersherum: dort werden die am längsten nicht
  // verwendeten Clips bevorzugt, damit die täglichen Videos sich abwechseln.
  // Ein viraler Edit hat aber genau eine Aufgabe - beeindrucken -, und ein
  // mittelmässiger Trick nur deshalb, weil er lange nicht dran war, macht das
  // Video schwächer. Die Rotation entscheidet deshalb nur noch zwischen Clips
  // mit gleicher Bewertung.
  //
  // Der Kandidatenkreis bleibt bewusst eng (die Gewünschten plus ein paar
  // Ersatzleute): bei einem grossen Kreis könnte die Auswahl einen der
  // stärksten Tricks zugunsten von Abwechslung übergehen.
  // Der Aufbau-Clip ist verbraucht und darf in der Montage nicht noch einmal
  // auftauchen.
  const ausgeschlossen = [
    ...(options.excludeClipIds ?? []),
    ...(aufbau ? [aufbau.clipId] : []),
  ];
  const mitRegie = !!options.themeHint?.trim();
  const planWahl = clipPlan
    ? await waehleClipsNachPlan(track, clipPlan, ausgeschlossen, konzeptOrdner)
    : null;
  let candidates = planWahl
    ? planWahl.map((p) => p.clip)
    : await viraleKandidaten(track, wantedCount, ausgeschlossen, Math.random, mitRegie, konzeptOrdner);

  // Reichen die übrigen Clips nicht für ein Video, ist ein zweites Video mit
  // wiederverwendeten Clips immer noch besser als gar keines - aber es soll im
  // Protokoll stehen.
  if (!planWahl && candidates.length < 3 && ausgeschlossen.length) {
    await logActivity(
      `Zu wenige unverbrauchte Clips (${candidates.length}) - für dieses Video werden Clips erneut verwendet.`,
      { level: "error", track },
    );
    candidates = await viraleKandidaten(track, wantedCount, [], Math.random, mitRegie, konzeptOrdner);
  }

  if (candidates.length < (planWahl ? 1 : 3)) {
    throw new Error(
      `Nicht genug Höhepunkte (stuntScore >= ${STUNT_SCORE_THRESHOLD}) für einen Edit - vorhanden: ${candidates.length}. Erst die Clips der viralen Sparte analysieren.`,
    );
  }

  const beschreibungen = await folderDescriptions(clipSparte(track));
  const payload: ViralCandidate[] = candidates.map((c) => ({
    id: c.id,
    description: c.description ?? "",
    // Was von diesem Clip wirklich im Video landet. Solange ein Clip noch
    // nicht neu analysiert ist, bleibt das leer und die lange Beschreibung
    // gilt weiter - die Umstellung braucht also keinen Stichtag.
    momentDescription: c.momentDescription ?? undefined,
    stuntScore: punkteVon(c, track),
    trickMs: (c.highlightEndMs ?? 0) - (c.highlightStartMs ?? 0),
    folderContext: c.rootFolderId ? beschreibungen.get(c.rootFolderId) : undefined,
    // Damit die Auswahl einen Sturz als solchen erkennt: verlangt das Konzept
    // an einer Stelle einen Fehlversuch, muss sie wissen, welche Clips einer
    // sind. Aus der Beschreibung allein geht das nicht verlaesslich hervor.
    momentArt: c.momentArt ?? undefined,
  }));

  // Mindestens VIRAL_MIN_SCENES anpeilen, sofern es so viele Kandidaten gibt -
  // sonst könnte ein Konzept mit kleiner Clipzahl gar nicht genug Szenen liefern
  // und der Edit fiele unten an der Mindestzahl durch. Ein Konzept, das mehr
  // will, bekommt weiterhin mehr (wantedCount).
  const zielAnzahl = Math.min(candidates.length, Math.max(wantedCount, VIRAL_MIN_SCENES));

  // Der Text des Konzepts geht mit: ohne ihn waehlt die Auswahl nach Spektakel
  // und kann inhaltlich danebenliegen, ohne dass ein Fehler vorliegt.
  // Mit Clip-Aufbau steht die Auswahl und ihre Reihenfolge fest - Gemini wird
  // nicht gefragt.
  const orderedIds = planWahl
    ? candidates.map((c) => c.id)
    : await selectViralScenes(
        payload,
        zielAnzahl,
        options.hookText,
        options.themeHint ?? "",
        (hinweis) =>
          logActivity(`${trackLabel(track)}: Regieanweisung nicht voll erfuellbar - ${hinweis}`, {
            level: "error",
            track,
          }),
      );
  if (mitRegie && !planWahl) {
    await logActivity(
      `${trackLabel(track)}: Regieanweisung "${(options.themeHint ?? "").replace(/\n/g, " ").slice(0, 120)}" - ` +
        `${candidates.length} Clips zur Wahl, ${orderedIds.length} gewaehlt.`,
      { track },
    );
  }
  const byId = new Map(candidates.map((c) => [c.id, c]));

  let szenenKandidaten = orderedIds
    .map((id) => byId.get(id))
    .filter((c): c is NonNullable<typeof c> => !!c)
    .map((clip) => {
      // Mit Clip-Aufbau bestimmt der Abschnitt, wie lange der Clip zu sehen ist.
      const sek = planWahl?.find((p) => p.clip.id === clip.id);
      const sekunden = sek ? clipPlan?.[sek.abschnitt]?.sekunden : undefined;
      const { startMs, seconds } = sekunden
        ? setupSceneWindow(clip, sekunden)
        : viralSceneWindow(clip);
      return { clipId: clip.id, driveFileId: clip.driveFileId, startMs, seconds };
    });

  // Ohne eigene Eroeffnungsszene eroeffnet, was die Auswahl an die Spitze
  // stellt - und das war oft derselbe Clip. Hat ihn eines der letzten Videos
  // schon eroeffnet, rueckt die erste Alternative nach vorn.
  // Nicht bei einer Regieanweisung: sie kann die erste Szene ausdruecklich
  // vorgeben ("als erster Clip ein Double Kong"), das darf nicht umgestellt werden.
  if (!aufbau && !mitRegie && !planWahl) {
    const verlauf = await juengsterVerlauf(track, EROEFFNUNG_SPERRE_VIDEOS);
    szenenKandidaten = ersteSzeneWechseln(
      szenenKandidaten,
      eroeffnungenDerVideos(verlauf, EROEFFNUNG_SPERRE_VIDEOS),
    );
  }

  // Mit Clip-Aufbau zaehlen alle gewaehlten Clips - das Zeitbudget schneidet
  // nichts ab, die Laenge ergibt sich aus dem Plan.
  const scenes = planWahl
    ? szenenKandidaten.map((k) => ({
        clipId: k.clipId,
        driveFileId: k.driveFileId,
        startMs: k.startMs,
        endMs: k.startMs + Math.round(k.seconds * 1000),
        seconds: k.seconds,
      }))
    : fuelleSzenenNachBudget(szenenKandidaten, totalSeconds);

  if (scenes.length < (planWahl ? 1 : VIRAL_MIN_SCENES)) {
    throw new Error("Zu wenige verwertbare Höhepunkte für einen Edit.");
  }

  const used = scenes.reduce((summe, s) => summe + s.seconds, 0);

  // Die Bewertungen mitschreiben: nur so lässt sich nachsehen, ob wirklich die
  // stärksten Tricks im Video gelandet sind, statt es dem Video ansehen zu
  // müssen.
  const bewertungen = scenes
    .map((s) => (byId.get(s.clipId)?.stuntScore ?? 0).toFixed(2))
    .join(", ");

  const alleSzenen = aufbau ? [aufbau, ...scenes] : scenes;
  const textPhases = verteilePhasen(phasen, aufbau?.seconds ?? 0, used);

  await logActivity(
    `${trackLabel(track)}: ${scenes.length} Einstellungen zusammengestellt, ` +
      `${(used + (aufbau?.seconds ?? 0)).toFixed(1)}s. ` +
      `Bewertungen: ${bewertungen} (von ${candidates.length} Kandidaten).`,
    { track },
  );

  if (textPhases.length > 1) {
    await logActivity(
      `Textphasen: ` +
        textPhases
          .map(
            (p) =>
              `"${p.text.replace(/\n/g, " ").slice(0, 40)}" ` +
              `${(p.startMs / 1000).toFixed(1)}-${((p.startMs + p.durationMs) / 1000).toFixed(1)}s`,
          )
          .join(" | "),
      { track },
    );
  }

  // Frisch nachschlagen statt aus dem Kandidatenkreis: die Eröffnung stammt
  // aus einer eigenen Abfrage und stünde dort nicht drin.
  const fileTitle = await erfindeVideoTitel({
    sceneDescriptions: await beschreibungenFuer(alleSzenen),
    texts: phasen.map((p) => p.text),
    track,
  });

  return { hookText: phasen[0].text, scenes: alleSzenen, textPhases, fileTitle };
}

/** Die Clip-Beschreibungen in der Reihenfolge der Szenen. */
async function beschreibungenFuer(szenen: ComposedScene[]): Promise<string[]> {
  const clips = await prisma.clip.findMany({
    where: { id: { in: szenen.map((s) => s.clipId) } },
    select: { id: true, name: true, description: true, momentDescription: true },
  });
  const byId = new Map(clips.map((c) => [c.id, c]));
  // Der Titel soll benennen, was im Video passiert - also die Beschreibung des
  // gezeigten Fensters, wo sie vorliegt.
  return szenen.map((s) => {
    const c = byId.get(s.clipId);
    return c?.momentDescription || c?.description || c?.name || "Clip";
  });
}

/**
 * Legt die Textphasen auf die Zeitachse des fertigen Videos.
 *
 * Die erste Phase deckt genau die Eröffnungseinstellung ab - der Textwechsel
 * fällt damit auf einen Schnitt, nicht mitten in eine Einstellung. Die
 * restlichen Phasen teilen sich die Montage im Verhältnis ihrer Dauer in der
 * Vorlage.
 */
function verteilePhasen(
  phasen: ConceptTextPhase[],
  aufbauSekunden: number,
  montageSekunden: number,
): ComposedTextPhase[] {
  if (phasen.length === 1) {
    return [
      {
        text: phasen[0].text,
        startMs: 0,
        durationMs: Math.round((aufbauSekunden + montageSekunden) * 1000),
      },
    ];
  }

  const ergebnis: ComposedTextPhase[] = [
    { text: phasen[0].text, startMs: 0, durationMs: Math.round(aufbauSekunden * 1000) },
  ];

  const rest = phasen.slice(1);
  const summe = rest.reduce((a, p) => a + Math.max(0.1, p.seconds), 0);
  let laufend = aufbauSekunden * 1000;

  for (const [i, phase] of rest.entries()) {
    // Die letzte Phase bekommt den Rest, damit durch das Runden am Ende keine
    // textlose Lücke bleibt.
    const dauerMs =
      i === rest.length - 1
        ? Math.round((aufbauSekunden + montageSekunden) * 1000) - laufend
        : Math.round((Math.max(0.1, phase.seconds) / summe) * montageSekunden * 1000);

    ergebnis.push({ text: phase.text, startMs: Math.round(laufend), durationMs: dauerMs });
    laufend += dauerMs;
  }

  return ergebnis;
}

/**
 * Erkennt, dass AWS den Render nur wegen seines Kontingents abgewiesen hat.
 *
 * Der Unterschied ist wichtig: an einem solchen Fehler ist nichts kaputt, er
 * geht von selbst weg, sobald die laufenden Lambdas fertig sind. Sofort
 * dreimal hintereinander nachzusetzen - so lief es vorher - läuft dagegen
 * dreimal in dieselbe Wand und verbrennt den Auftrag.
 */
export function istKontingentFehler(message: string): boolean {
  return /concurrency limit|rate exceeded|toomanyrequests|throttl/i.test(message);
}

/** Wartezeit vor dem nächsten Versuch, wenn das Kontingent voll war. */
const KONTINGENT_WARTE_MS = [30_000, 60_000];

/**
 * So lange wird ein Auftrag am Kontingent noch weiter versucht.
 *
 * Danach ist es kein Gedränge mehr, sondern ein Zustand - und ein Auftrag, der
 * für immer im Kreis läuft, ist schlechter als eine ehrliche Fehlermeldung.
 */
const KONTINGENT_GEDULD_MS = 2 * 60 * 60 * 1000;

export interface KontingentEntscheidung {
  /** Wie lange vor dem nächsten Versuch gewartet wird - null heisst: Schluss. */
  warteMs: number | null;
  /** Der Status, den der Auftrag danach trägt. */
  status: "queued" | "failed";
}

/**
 * Was mit einem Auftrag geschieht, den AWS wegen seines Kontingents abgewiesen
 * hat.
 *
 * Als eigene Funktion, weil sich hier alles entscheidet und die Render-
 * Schleife drumherum ohne echte AWS-Zugangsdaten nicht durchlaufen kann.
 */
export function kontingentEntscheidung(
  versuch: number,
  angelegtAm: Date,
  jetzt = Date.now(),
): KontingentEntscheidung {
  if (versuch < MAX_RENDER_ATTEMPTS) {
    return { warteMs: KONTINGENT_WARTE_MS[versuch - 1] ?? 60_000, status: "queued" };
  }

  // Alle Versuche verbraucht: zurück in die Warteschlange statt aufgeben - der
  // Wächter nimmt den Auftrag Minuten später wieder auf, und bis dahin ist das
  // Gedränge meist vorbei. Nur wer seit Stunden nicht durchkommt, gilt als
  // gescheitert.
  const nochGeduld = jetzt - angelegtAm.getTime() < KONTINGENT_GEDULD_MS;
  return { warteMs: null, status: nochGeduld ? "queued" : "failed" };
}

/** Rendert, lädt hoch und aktualisiert den Job - mit bis zu 3 Versuchen (Auftrag 5.5). */
export async function processJob(jobId: string): Promise<void> {
  for (let attempt = 1; attempt <= MAX_RENDER_ATTEMPTS; attempt++) {
    const job = await prisma.promoVideo.update({
      where: { id: jobId },
      data: { status: "rendering", attempts: attempt, claimedAt: new Date() },
    });

    const track = (job.track as Track) ?? "promo";

    try {
      const scenes = job.scenes as unknown as ComposedScene[];

      // Erst den Drive-Zugang prüfen, dann rendern. Andersherum läuft ein
      // voller Lambda-Render durch - anderthalb Minuten Rechenzeit, die Geld
      // kosten -, und der Auftrag scheitert danach am Hochladen an etwas, das
      // schon vorher feststand.
      await pruefeSchreibzugang();

      await logActivity(
        `Render gestartet (Versuch ${attempt} von ${MAX_RENDER_ATTEMPTS}) ...`,
        { videoId: jobId, track },
      );
      const renderStartedAt = Date.now();
      const buffer = await renderPromoVideo(
        job.hookText,
        scenes.map((s) => ({
          clipId: s.clipId,
          driveFileId: s.driveFileId,
          startMs: s.startMs,
          endMs: s.endMs,
          // Fremdmaterial: direkt aus dem Referenzvideo, ohne Drive-Spiegelung.
          sourceUrl: s.sourceUrl,
        })),
        (job.textStyle as "banner" | "reference" | null) ?? undefined,
        job.videoVolume,
        (job.textPhases as unknown as ComposedTextPhase[] | null) ?? undefined,
        // EdgeChase-Sparten (Promo, Sports, Clothing): kleiner, dezenter Text.
        textGroesseFuer(job.track),
      );

      await logActivity(
        `Render fertig: ${(buffer.length / 1_000_000).toFixed(1)} MB in ` +
          `${((Date.now() - renderStartedAt) / 1000).toFixed(0)}s. Lade nach Drive hoch ...`,
        { videoId: jobId, track },
      );

      // Jede Sparte hat ihren eigenen Zielordner in Drive - Werbevideos und
      // Parkour-Edits sollen auch dort nicht durcheinandergeraten.
      // Ohne Titel und ohne Text (Videos ganz ohne Text): ein eindeutiger Name aus der Auftrags-ID.
      const fileName = hookTextToFileName(job.fileTitle || job.hookText || `video-${job.id.slice(0, 8)}`);
      await logActivity(`Dateiname: ${fileName}`, { videoId: jobId, track });
      const upload = await uploadToOutputFolderWithRetry(
        fileName,
        buffer,
        track,
        job.driveFolderId,
        job.createdAt,
      );

      // Der Sound als Beilage. Bewusst NACH dem Video und in einem eigenen
      // try: scheitert sie, ist das Video trotzdem da und der Auftrag fertig.
      // Ein Reel ohne die Beilage bekommt beim Posten den Trend-Sound - ein
      // Auftrag, der wegen einer 300-Byte-Datei als gescheitert gilt, wäre
      // der weit grössere Schaden.
      if (job.soundAudioId) {
        const beilage = beilagenName(fileName);
        try {
          await uploadSidecar(
            beilage,
            beilageBauen(
              fileName,
              job.soundAudioId,
              job.soundTitle,
              job.requestedVia?.replace(/^Konzept:\s*/, "") ?? null,
              job.soundStatus,
              // Kennung und Adresse gehen mit: nur so kann die Routine
              // zurueckmelden, dass Instagram diese ID nicht kennt.
              job.conceptId,
              env.oeffentlicheBasisUrl,
            ),
            track,
            job.driveFolderId,
          );
          await logActivity(`Sound-Beilage ${beilage} abgelegt (${job.soundTitle ?? job.soundAudioId}).`, {
            videoId: jobId,
            track,
          });
        } catch (err) {
          await logActivity(
            `Sound-Beilage konnte nicht abgelegt werden: ${err instanceof Error ? err.message : String(err)}. ` +
              "Das Video ist hochgeladen; beim Posten gilt der Trend-Sound.",
            { level: "error", videoId: jobId, track },
          );
        }
      }

      // Öffentliche Kopie für das spätere Posten. In einem eigenen try: sie ist
      // nur nötig, wenn die Sparte automatisch postet, und darf den fertigen
      // Auftrag nie kippen. Instagram lädt das Reel von dieser Adresse - die
      // Drive-Ansicht taugt dafür nicht.
      let publicUrl: string | null = null;
      if (isRenderStorageConfigured()) {
        try {
          publicUrl = await mirrorForPost(bucketFromServeUrl(env.remotionServeUrl), jobId, buffer);
        } catch (err) {
          await logActivity(
            `Öffentliche Kopie fürs Posten nicht angelegt: ${err instanceof Error ? err.message : String(err)}.`,
            { level: "error", videoId: jobId, track },
          );
        }
      }

      await prisma.promoVideo.update({
        where: { id: jobId },
        data: {
          status: "done",
          driveUrl: upload.webViewLink,
          driveFileName: fileName,
          publicUrl,
        },
      });

      await prisma.clip.updateMany({
        // Fremdmaterial-Szenen (sourceUrl, ohne eigenen Clip) fallen raus.
        where: { id: { in: scenes.map((s) => s.clipId).filter(Boolean) } },
        data: { lastUsedAt: new Date() },
      });

      await logActivity(`Fertig: ${fileName} liegt in Drive.`, { videoId: jobId, track });
      return;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const isLastAttempt = attempt === MAX_RENDER_ATTEMPTS;

      // Am Kontingent gescheitert: nicht sofort nachsetzen, sondern den
      // laufenden Lambdas Zeit geben, fertig zu werden.
      // Ein toter Zugang wird durch Wiederholen nicht besser. Sofort
      // aufgeben, statt zwei weitere Renders zu verbrennen - und zwar mit
      // dem Satz, der sagt, was zu tun ist.
      if (istTokenFehler(message)) {
        await logActivity(message, { level: "error", videoId: jobId, track });
        await prisma.promoVideo.update({
          where: { id: jobId },
          data: { lastError: message, status: "failed" },
        });
        return;
      }

      if (istKontingentFehler(message)) {
        const entscheidung = kontingentEntscheidung(attempt, job.createdAt);

        await logActivity(
          entscheidung.warteMs !== null
            ? `AWS hat den Render abgewiesen, weil zu viele Lambdas gleichzeitig ` +
                `laufen. Neuer Versuch in ${Math.round(entscheidung.warteMs / 1000)}s.`
            : entscheidung.status === "queued"
              ? `AWS-Kontingent weiterhin voll. Der Auftrag wartet und wird später ` +
                `erneut angestossen.`
              : `AWS-Kontingent seit zwei Stunden voll - aufgegeben. Das Kontingent ` +
                `an gleichzeitigen Lambda-Ausführungen muss erhöht werden.`,
          { level: "error", videoId: jobId, track },
        );

        await prisma.promoVideo.update({
          where: { id: jobId },
          data: { lastError: message, status: entscheidung.status },
        });

        const warte = entscheidung.warteMs;
        if (warte === null) return;
        await new Promise((r) => setTimeout(r, warte));
        continue;
      }

      await logActivity(
        isLastAttempt
          ? `Endgültig fehlgeschlagen: ${message}`
          : `Versuch ${attempt} fehlgeschlagen, wird wiederholt: ${message}`,
        { level: "error", videoId: jobId, track },
      );

      await prisma.promoVideo.update({
        where: { id: jobId },
        data: {
          lastError: message,
          status: isLastAttempt ? "failed" : "queued",
        },
      });

      if (isLastAttempt) return;
    }
  }
}

/**
 * Soll ein Video gleich nach dem Render gepostet werden?
 *
 * Eine ausdrückliche Wahl gilt immer (Handversuch: "direkt posten" oder "nur
 * erstellen"). Ohne Wahl folgt der Tageslauf dem Schalter "Direkt posten" der
 * Sparte, ein Handversuch postet nicht.
 */
async function autoPostFuer(
  track: Track,
  origin: "manual" | "scheduled" | undefined,
  posten: boolean | undefined,
): Promise<boolean> {
  if (posten !== undefined) return posten;
  return origin === "scheduled" ? postenAktiv(track) : false;
}

/**
 * Legt einen Auftrag aus einer im Dialog erarbeiteten Videobeschreibung an.
 * Gerendert wird er nicht hier - das übernimmt processJob in einem eigenen
 * Aufruf, damit die Antwort an den Nutzer nicht minutenlang aussteht.
 */
export async function createJobFromSpec(
  track: Track,
  spec: VideoSpec,
  requestedVia: string,
  /** Handversuch: direkt nach dem Render posten (true) oder nur erstellen (false). */
  posten = false,
  /** Aus einem Konzept: Ordner, Clip-Aufbau, eigene Caption, Zugehoerigkeit. */
  konzept: {
    conceptId?: string;
    ordnerIds?: string[];
    clipPlan?: ClipAbschnitt[] | null;
    postCaption?: string | null;
  } = {},
): Promise<string> {
  const composed = await composeVideo(track, {
    clipCount: spec.clipCount,
    maxSecondsPerScene: spec.maxSecondsPerScene,
    themeHint: spec.themeHint,
    fixedHookText: spec.hookText,
    clipNames: spec.clipNames,
    ordnerIds: konzept.ordnerIds,
    clipPlan: konzept.clipPlan,
  });

  const job = await prisma.promoVideo.create({
    data: {
      track,
      hookText: composed.hookText,
      scenes: composed.scenes as unknown as object,
      status: "queued",
      origin: "manual",
      textStyle: spec.textStyle,
      fileTitle: composed.fileTitle || null,
      ...(konzept.postCaption ? { postCaption: konzept.postCaption } : {}),
      ...(konzept.conceptId ? { conceptId: konzept.conceptId } : {}),
      requestedVia,
      // Festgehalten, damit sie in ein Konzept übernommen werden kann. Aus
      // requestedVia liesse sie sich nur wieder herausraten.
      themeHint: spec.themeHint?.trim() || null,
      // Der im Dashboard gewählte Ausgabeordner für Handversuche; null lässt
      // den bisherigen Standard gelten.
      driveFolderId: await ausgabeOrdnerId(track, "manual"),
      autoPost: posten,
    },
  });

  await logActivity(
    `Auftrag aus Anweisung angelegt: "${requestedVia}"` + (posten ? " - wird nach dem Render gepostet" : ""),
    { videoId: job.id },
  );
  return job.id;
}

/**
 * Macht aus einem fertigen Video ein wiederverwendbares Konzept.
 *
 * Der Weg zurück: ein Video entsteht im Dialog, es sitzt - und ohne diesen
 * Schritt wäre das ein Einzelfall, den niemand wiederholen kann. Die
 * Anweisung von damals steht nur als Fliesstext am Auftrag, der Zeitplan
 * kennt sie nicht, und beim nächsten Mal tippt man sie neu und bekommt etwas
 * anderes.
 *
 * Übernommen wird, was das Video AUSMACHT - Text, Textphasen mit ihren
 * Standzeiten, Anzahl und Länge der Einstellungen, die Textgestaltung, der
 * Sound. Ausdrücklich NICHT übernommen werden die verwendeten Clips: ein
 * Konzept ist eine Vorlage, keine Konserve. Jeder Lauf danach sucht sich
 * seine eigenen Höhepunkte, sonst käme jedes Mal dasselbe Video heraus.
 */
export async function konzeptAusAuftrag(
  jobId: string,
  angaben: { title?: string; theme?: string; notes?: string } = {},
) {
  const job = await prisma.promoVideo.findUnique({ where: { id: jobId } });
  if (!job) throw new Error("Video nicht gefunden.");

  const scenes = (job.scenes as unknown as ComposedScene[] | null) ?? [];
  if (!scenes.length) {
    throw new Error("Dieses Video hat keine Einstellungen - daraus lässt sich kein Konzept ableiten.");
  }

  const track = trackFromValue(job.track);
  const totalSeconds = Math.round(scenes.reduce((a, s) => a + s.seconds, 0) * 10) / 10;
  const clipCount = scenes.length;

  const phasen = konzeptPhasenAus(job, totalSeconds);

  // Die Reihenfolge ist Absicht: was der Nutzer eingibt, gilt; sonst der
  // Dateiname, den das Modell für genau dieses Video erfunden hat; sonst der
  // Text im Bild. Ein Konzept ohne Titel waere in der Liste nicht zu finden.
  const titel =
    angaben.title?.trim() ||
    job.fileTitle?.trim() ||
    job.hookText.split("\n")[0].trim().slice(0, 70) ||
    "Ohne Titel";

  const datum = job.createdAt.toLocaleDateString("de-DE", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
  const herkunft = job.requestedVia?.trim();
  const notizen =
    angaben.notes?.trim() ||
    `Aus dem Video vom ${datum} übernommen.` +
      (herkunft ? ` Anweisung damals: „${herkunft}"` : "");

  const concept = await prisma.concept.create({
    data: {
      title: titel,
      track,
      hookText: job.hookText,
      textPhases: phasen as unknown as object,
      textStyle: job.textStyle || (bewertungsart(track) === "krassheit" ? viralTextStyle() : "reference"),
      clipCount,
      totalSeconds,
      secondsPerScene: Math.round((totalSeconds / clipCount) * 100) / 100,
      // Die Regieanweisung wandert mit: sie hat die Clipauswahl dieses Videos
      // ueberhaupt erst getroffen. Ohne sie waehlte der naechste Lauf nach
      // diesem Konzept wieder beliebige Hoehepunkte, und der Grund, warum das
      // Video gefiel, ginge verloren.
      theme: angaben.theme?.trim() || job.themeHint?.trim() || null,
      notes: notizen,
      // Der Sound zieht mit um: gefallen hat das Video MIT ihm. soundKind
      // bleibt leer - was fuer ein Eintrag dahintersteckt, weiss diese
      // Anwendung nicht, und zu raten waere schlimmer als nichts zu wissen.
      soundAudioId: job.soundAudioId,
      soundTitle: job.soundTitle,
      soundStatus: job.soundAudioId ? (job.soundStatus ?? "offen") : "ohne",
      // Es gibt bereits ein Video nach diesem Konzept - eben das, aus dem es
      // stammt. Ohne diesen Zeitpunkt stuende das frische Konzept in der
      // Rotation ganz vorn und wuerde morgen gleich wiederholt.
      lastUsedAt: job.createdAt,
    },
  });

  await logActivity(
    `Konzept aus Video abgeleitet: "${concept.title}" - ${clipCount} Einstellungen, ` +
      `${totalSeconds}s, ${phasen.length} Textphase(n)` +
      (concept.soundAudioId ? `, Sound übernommen` : "") +
      ".",
    { track, videoId: job.id },
  );

  return concept;
}

/**
 * Die Textphasen eines Auftrags in die Form eines Konzepts bringen.
 *
 * Am Auftrag stehen sie auf der Zeitachse (ab wann, wie lange), im Konzept als
 * Abfolge mit Standzeiten - dieselbe Sache, zwei Blickwinkel. Fehlen sie ganz,
 * stand der Text über der vollen Länge; das ist eine einzelne Phase.
 */
function konzeptPhasenAus(
  job: { hookText: string; textPhases: unknown },
  totalSeconds: number,
): ConceptTextPhase[] {
  const roh = (job.textPhases as unknown as ComposedTextPhase[] | null) ?? [];
  if (!roh.length) {
    return [{ text: job.hookText, seconds: totalSeconds, role: "plain", sceneHint: "" }];
  }

  return roh.map((p, i) => ({
    text: p.text,
    seconds: Math.round((p.durationMs / 1000) * 10) / 10,
    // Bei einer einzelnen Phase steht der Text durchgehend. Bei mehreren baut
    // die erste auf und die uebrigen loesen ein - genau so liest sie die
    // Zusammenstellung wieder.
    role: roh.length === 1 ? "plain" : i === 0 ? "setup" : "payoff",
    // Was im Bild war, als dieser Text stand, waere hier die Beschreibung
    // UNSERER eigenen Clips. Der Hinweis ist aber dafuer da, beim naechsten
    // Mal etwas Passendes zu SUCHEN - die Clips von damals einzutragen hiesse,
    // das Konzept auf sie festzunageln.
    sceneHint: "",
  }));
}

/**
 * Legt einen Reels-Edit aus einer frei formulierten Anweisung an.
 *
 * Das Gegenstück zu createJobFromSpec für die Sparten, die nach Krassheit
 * auswählen. Bewusst ohne Konzept: dieser Edit gehört zu keinem, und ihn
 * einem unterzuschieben hiesse, dessen Rotation zu verfälschen. Wer das
 * Ergebnis behalten will, macht hinterher aus dem fertigen Video ein Konzept.
 *
 * Die Textgestaltung kommt nicht aus der Anweisung: sie ist für alle Reels
 * dieselbe Entscheidung, genau wie beim Weg über ein Konzept.
 */
export async function createViralJobFromSpec(
  track: Track,
  spec: { hookText: string; clipCount: number; totalSeconds: number; themeHint?: string },
  requestedVia: string,
  /** Handversuch: direkt nach dem Render posten (true) oder nur erstellen (false). */
  posten = false,
): Promise<string> {
  const composed = await composeViralVideo(track, {
    hookText: spec.hookText,
    clipCount: spec.clipCount,
    totalSeconds: spec.totalSeconds,
    themeHint: spec.themeHint,
  });

  const job = await prisma.promoVideo.create({
    data: {
      track,
      hookText: composed.hookText,
      scenes: composed.scenes as unknown as object,
      status: "queued",
      origin: "manual",
      textPhases: (composed.textPhases as unknown as object) ?? undefined,
      textStyle: viralTextStyle(),
      fileTitle: composed.fileTitle || null,
      requestedVia,
      themeHint: spec.themeHint?.trim() || null,
      // Der im Dashboard gewählte Ausgabeordner für Handversuche.
      //
      // Ohne Einstellung bleibt es bei null: dann geht der Edit in den
      // gewöhnlichen Ausgabeordner der Sparte, nicht in die Liste "noch zu
      // posten". Ein Edit auf Zuruf ist ein Versuch - er soll nicht am
      // nächsten Tag automatisch veröffentlicht werden, bevor jemand ihn
      // beurteilt hat. Wer das anders will, trägt hier bewusst einen anderen
      // Ordner ein.
      driveFolderId: await ausgabeOrdnerId(track, "manual"),
      autoPost: posten,
    },
  });

  await logActivity(
    `Edit aus Anweisung angelegt: "${requestedVia}"` +
      (spec.themeHint ? ` (gesucht: ${spec.themeHint})` : "") +
      (posten ? " - wird nach dem Render gepostet" : ""),
    { videoId: job.id, track },
  );
  return job.id;
}

// ---------------------------------------------------------------------------
// Täglicher Lauf der viralen Sparte
//
// Anders als bei den Promo-Videos wird hier nicht sofort gerendert. Ein Render
// dauert ein bis zweieinhalb Minuten, und Vercel bricht jede Funktion nach 300
// Sekunden ab - mehrere Edits plus das Promo-Video passen da niemals hinein.
// Der Lauf legt deshalb nur die Aufträge an; gerendert wird jeder in einer
// eigenen Ausführung, und jeder fertige Auftrag stösst den nächsten an.
// ---------------------------------------------------------------------------

/**
 * Wählt die Konzepte für einen Lauf aus.
 *
 * In beiden Betriebsarten entscheidet, wann ein Konzept zuletzt an der Reihe
 * war - "rotierend" bezieht das auf alle Konzepte der Sparte, "feste Auswahl"
 * nur auf die gewählten. Ein eigener Zähler wäre störanfällig: er müsste beim
 * Hinzufügen und Löschen von Konzepten mitgeführt werden.
 */
async function konzepteFuerLauf(
  track: Track,
  anzahl: number,
): Promise<{ id: string; title: string }[]> {
  const plan = await getViralSchedule(track);

  const auswahl = await prisma.concept.findMany({
    // Archivierte Konzepte kommen nie an die Reihe.
    where:
      plan.conceptMode === "fixed"
        ? { track, archived: false, id: { in: plan.conceptIds } }
        : { track, archived: false },
    orderBy: [{ lastUsedAt: { sort: "asc", nulls: "first" } }, { createdAt: "asc" }],
    select: { id: true, title: true },
  });

  if (!auswahl.length) return [];

  // Sind weniger Konzepte vorhanden als Videos gewünscht, wird von vorne
  // begonnen - lieber zwei Videos nach demselben Konzept als nur eines.
  return Array.from({ length: anzahl }, (_, i) => auswahl[i % auswahl.length]);
}

export interface ViralRunResult {
  jobIds: string[];
  /** Warum nichts entstanden ist - leer, wenn alles lief. */
  hinweis?: string;
}

/**
 * Plant den Tageslauf einer nach Konzepten arbeitenden Sparte: legt die
 * Auftraege an, rendert aber noch nichts.
 */
export async function planViralRun(
  track: Track,
  force = false,
  /** Handversuch: ausdrückliche Wahl, ob gepostet wird. Ohne Angabe gilt der Schalter der Sparte. */
  posten?: boolean,
): Promise<ViralRunResult> {
  // Serien mit Tageszähler haben eine eigene Planung: ein Video je laufender
  // Serie und Tag, mit hochgezählter Zahl.
  if (trackBeschreibung(track).zaehler) return planSerieRun(track, force, posten);

  const plan = await getViralSchedule(track);

  if (!plan.enabled && !force) {
    return { jobIds: [], hinweis: "Zeitplan ist abgeschaltet." };
  }

  const konzepte = await konzepteFuerLauf(track, Math.min(plan.videosPerDay, MAX_VIDEOS_PER_DAY));
  if (!konzepte.length) {
    const hinweis =
      plan.conceptMode === "fixed"
        ? "Keines der ausgewählten Konzepte ist aktiv (gelöscht oder archiviert)."
        : `Kein aktives Konzept in der Sparte "${trackLabel(track)}" - ohne Konzept gibt es keinen Text. (Archivierte zählen nicht.)`;
    await logActivity(`Zeitplan übersprungen: ${hinweis}`, { level: "error", track });
    return { jobIds: [], hinweis };
  }

  await logActivity(
    `Zeitplan gestartet: ${konzepte.length} Edit(s), Konzepte ` +
      konzepte.map((k) => `"${k.title}"`).join(", ") +
      ".",
    { track },
  );

  const jobIds: string[] = [];
  const verbrauchteClips: string[] = [];
  let letzterFehler: string | null = null;

  for (const konzept of konzepte) {
    try {
      const jobId = await createViralJobFromConcept(konzept.id, {
        excludeClipIds: verbrauchteClips,
        // Der im Dashboard gewählte Ordner für den Tageslauf; ohne Einstellung
        // die bisherige Liste "noch zu posten".
        driveFolderId: (await ausgabeOrdnerId(track, "scheduled")) ?? viralOutputFolderId(track),
        origin: "scheduled",
        autoPost: posten,
      });
      jobIds.push(jobId);

      const job = await prisma.promoVideo.findUnique({ where: { id: jobId } });
      for (const scene of (job?.scenes as unknown as ComposedScene[]) ?? []) {
        verbrauchteClips.push(scene.clipId);
      }
    } catch (err) {
      letzterFehler = err instanceof Error ? err.message : String(err);
      await logActivity(
        `Edit nach "${konzept.title}" konnte nicht angelegt werden: ${letzterFehler}`,
        { level: "error", track },
      );
    }
  }

  // Ohne diesen Hinweis meldet die Oberfläche "0 Aufträge angelegt" und
  // verschweigt, woran es lag.
  return { jobIds, hinweis: jobIds.length === 0 && letzterFehler ? letzterFehler : undefined };
}

// ---------------------------------------------------------------------------
// Serien mit Tageszähler ("Day {n} of posting until ...")
// ---------------------------------------------------------------------------

/** Ersetzt den Platzhalter {n} durch die Zahl. Ohne Zahl bleibt der Text, wie er ist. */
export function setzeZaehlerEin(text: string, zahl: number | undefined): string {
  return zahl === undefined ? text : text.replace(/\{n\}/gi, String(zahl));
}

/** Der heutige Tag in der Schweiz als "YYYY-MM-DD" - der Tag, an dem der Zähler hochgeht. */
export function serienTag(jetzt = new Date()): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Zurich" }).format(jetzt);
}

export class SerieHeuteSchonErzeugt extends Error {
  constructor(titel: string) {
    super(`Die Serie "${titel}" hat heute schon ihr Video.`);
  }
}

/**
 * Erzeugt das heutige Video einer Serie: vergibt die nächste Zahl, legt den
 * Auftrag an und zählt hoch.
 *
 * Höchstens ein Video je Serie und Tag. Der Tag wird atomar belegt (eine
 * Update-Anweisung mit Bedingung), damit Zeitplan und Handauslösung nicht
 * gleichzeitig beide zählen. Scheitert das Anlegen, wird der Zähler
 * zurückgesetzt - eine übersprungene Zahl wäre im Video sichtbar.
 */
export async function erzeugeSerienVideo(
  conceptId: string,
  options: {
    excludeClipIds?: string[];
    origin?: "manual" | "scheduled";
    /** Ausdrückliche Wahl, ob gepostet wird; ohne Angabe gilt der Schalter der Sparte. */
    posten?: boolean;
  } = {},
): Promise<{ jobId: string; zahl: number }> {
  const concept = await prisma.concept.findUnique({ where: { id: conceptId } });
  if (!concept || concept.counterNext === null) {
    throw new Error("Das ist kein Serien-Konzept.");
  }
  if (!concept.serieAktiv && options.origin === "scheduled") {
    throw new Error(`Die Serie "${concept.title}" ist pausiert.`);
  }

  const heute = serienTag();
  const track = (concept.track as Track) ?? "serie";
  const zahl = concept.counterNext;

  const belegt = await prisma.concept.updateMany({
    where: {
      id: conceptId,
      counterNext: zahl,
      OR: [{ serieLastDay: null }, { serieLastDay: { not: heute } }],
    },
    data: { serieLastDay: heute, counterNext: zahl + 1 },
  });
  if (belegt.count === 0) throw new SerieHeuteSchonErzeugt(concept.title);

  try {
    const jobId = await createViralJobFromConcept(conceptId, {
      excludeClipIds: options.excludeClipIds,
      driveFolderId: (await ausgabeOrdnerId(track, "scheduled")) ?? viralOutputFolderId(track),
      origin: options.origin ?? "manual",
      zaehler: zahl,
      autoPost: options.posten,
    });
    await logActivity(`Serie "${concept.title}": Tag ${zahl} angelegt.`, { track, videoId: jobId });
    return { jobId, zahl };
  } catch (err) {
    await prisma.concept.updateMany({
      where: { id: conceptId, counterNext: zahl + 1 },
      data: { counterNext: zahl, serieLastDay: concept.serieLastDay },
    });
    throw err;
  }
}

/** Der Tageslauf einer Serien-Sparte: ein Video je laufender Serie. */
export async function planSerieRun(
  track: Track,
  force = false,
  posten?: boolean,
): Promise<ViralRunResult> {
  const plan = await getViralSchedule(track);
  if (!plan.enabled && !force) {
    return { jobIds: [], hinweis: "Zeitplan ist abgeschaltet." };
  }

  const serien = await prisma.concept.findMany({
    where: { track, counterNext: { not: null }, serieAktiv: true, archived: false },
    orderBy: { createdAt: "asc" },
    select: { id: true, title: true },
  });
  if (!serien.length) {
    const hinweis = `Noch keine laufende Serie in "${trackLabel(track)}" - lege ein Konzept an.`;
    await logActivity(`Zeitplan übersprungen: ${hinweis}`, { level: "error", track });
    return { jobIds: [], hinweis };
  }

  await logActivity(
    `Tageslauf gestartet: ${serien.length} Serie(n) - ` + serien.map((k) => `"${k.title}"`).join(", ") + ".",
    { track },
  );

  const jobIds: string[] = [];
  const verbrauchteClips: string[] = [];
  const hinweise: string[] = [];

  for (const serie of serien) {
    try {
      const { jobId } = await erzeugeSerienVideo(serie.id, {
        excludeClipIds: verbrauchteClips,
        origin: "scheduled",
        posten,
      });
      jobIds.push(jobId);
      const job = await prisma.promoVideo.findUnique({ where: { id: jobId } });
      for (const scene of (job?.scenes as unknown as ComposedScene[]) ?? []) {
        verbrauchteClips.push(scene.clipId);
      }
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      hinweise.push(text);
      if (!(err instanceof SerieHeuteSchonErzeugt)) {
        await logActivity(`Serie "${serie.title}": ${text}`, { level: "error", track });
      }
    }
  }

  return { jobIds, hinweis: jobIds.length === 0 ? hinweise.join(" ") : undefined };
}

/**
 * Der nächste Auftrag, der noch auf seinen Render wartet - der älteste zuerst.
 *
 * Ohne Sparte gilt die Frage für beide zusammen. Das ist der Normalfall: die
 * Kette rendert einen Auftrag nach dem anderen, und sie darf dabei nicht an
 * der Spartengrenze abreissen. Sonst bleibt ein wartender Parkour-Edit liegen,
 * nur weil zuletzt ein Werbevideo fertig geworden ist.
 */
export async function nextQueuedJobId(track?: Track): Promise<string | null> {
  const job = await prisma.promoVideo.findFirst({
    // Ohne Angabe nur die Sparten DIESER App: EdgeChase und Doc Meiro teilen sich
    // eine Datenbank, jede App darf nur ihre eigenen Auftraege anstossen.
    where: { status: "queued", track: track ?? { in: erlaubteTrackKeys() } },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  return job?.id ?? null;
}

/**
 * Legt einen Edit nach einem gespeicherten Konzept an.
 *
 * Aus dem Konzept kommen Text und Textgestaltung; Länge und Anzahl der
 * Einstellungen dienen als Richtwert, den die Höhepunkte selbst noch
 * verschieben dürfen. Die Sparte kommt aus dem Konzept - ein Konzept gehört
 * immer genau einer.
 */
export async function createViralJobFromConcept(
  conceptId: string,
  options: {
    excludeClipIds?: string[];
    driveFolderId?: string | null;
    origin?: "manual" | "scheduled";
    /** Nur Serien: die Zahl, die für {n} eingesetzt wird. */
    zaehler?: number;
    /** Ausdrückliche Wahl, ob gepostet wird; ohne Angabe: Tageslauf nach Schalter, Handversuch nein. */
    autoPost?: boolean;
  } = {},
): Promise<string> {
  const concept = await prisma.concept.findUnique({ where: { id: conceptId } });
  if (!concept) throw new Error("Konzept nicht gefunden.");

  const track = (concept.track as Track) ?? "viral";

  // Serien-Konzepte tragen den Platzhalter {n}. Ohne Zahl würde er unersetzt
  // im Video stehen - deshalb nur über erzeugeSerienVideo, das die Zahl vergibt.
  if (concept.counterNext !== null && options.zaehler === undefined) {
    throw new Error("Serien-Konzept: das Video muss über den Tageszähler erzeugt werden.");
  }
  const einsetzen = (text: string) => setzeZaehlerEin(text, options.zaehler);
  const textPhasen = ((concept.textPhases as unknown as ConceptTextPhase[]) ?? []).map((p) => ({
    ...p,
    text: einsetzen(p.text),
  }));

  const composed = await composeViralVideo(track, {
    hookText: einsetzen(concept.hookText),
    clipCount: concept.clipCount || undefined,
    totalSeconds: concept.totalSeconds || undefined,
    excludeClipIds: options.excludeClipIds,
    textPhases: textPhasen,
    // Die Regieanweisung des Konzepts steuert die Clipauswahl - genau wie im
    // Dialog. Ohne sie waehlte jeder Lauf beliebige Hoehepunkte, und die
    // Vorgabe "moeglichst Fails" oder "hohe Spruenge" bliebe wirkungslos.
    themeHint: concept.theme ?? undefined,
    // Ordnerauswahl und Clip-Aufbau des Konzepts.
    ordnerIds: concept.ordnerIds,
    clipPlan: bereinigePlan(concept.clipPlan),
    // Fremdmaterial: falls dieses Konzept einen Ausschnitt der Vorlage 1:1
    // übernimmt, geht das behaltene Referenzvideo samt Übersteuerung mit.
    referenceVideoUrl: concept.referenceVideoUrl,
    foreignMode: concept.foreignMode,
  });

  // Eine ID, die Instagram nicht auflösen konnte, wird nicht weitergereicht -
  // der Edit bekommt dann den Trend-Sound, so wie ein Konzept ohne Sound. Im
  // Protokoll steht, warum, damit es nicht wie ein Versehen aussieht.
  const soundTot = !!concept.soundAudioId && concept.soundStatus === "unauffindbar";
  if (soundTot) {
    await logActivity(
      `Konzept "${concept.title}": der hinterlegte Sound ist als unauffindbar vermerkt und ` +
        "wird nicht angehängt. Beim Posten gilt der Trend-Sound - im Dashboard einen anderen " +
        "Link einfügen.",
      { level: "error", track },
    );
  }
  const soundFuerAuftrag = soundTot
    ? { soundAudioId: null, soundTitle: null, soundStatus: null }
    : {
        soundAudioId: concept.soundAudioId,
        soundTitle: concept.soundTitle,
        soundStatus: concept.soundAudioId ? concept.soundStatus : null,
      };

  const job = await prisma.promoVideo.create({
    data: {
      track,
      hookText: composed.hookText,
      scenes: composed.scenes as unknown as object,
      status: "queued",
      textPhases: (composed.textPhases as unknown as object) ?? undefined,
      fileTitle: composed.fileTitle || null,
      // Die selbst geschriebene Caption des Konzepts (leer = Rückfall in postAuto).
      postCaption: concept.postCaption?.trim() ? einsetzen(concept.postCaption.trim()) : null,
      origin: options.origin ?? "manual",
      // Nicht concept.textStyle: die Gestaltung ist unsere Entscheidung und
      // für alle Reels dieselbe.
      textStyle: viralTextStyle(),
      requestedVia:
        `Konzept: ${concept.title}` +
        (options.zaehler !== undefined ? ` (Tag ${options.zaehler})` : ""),
      conceptId: concept.id,
      autoPost: await autoPostFuer(track, options.origin, options.autoPost),
      // Der Sound wird weitergereicht, nicht bewertet. Ob er brauchbar ist,
      // kann diese Anwendung nicht entscheiden - sie hat keinen
      // Instagram-Zugang und weiss deshalb nicht einmal, ob hinter der ID ein
      // Zuschnitt oder ein vollstaendiger Song steckt. Sie gibt den Stand mit,
      // und wer Instagram erreicht, entscheidet.
      //
      // Die eine Ausnahme: eine ID, die Instagram beim letzten Posten nicht
      // aufloesen konnte. Die noch einmal mitzugeben hiesse, denselben
      // Fehlschlag noch einmal zu bestellen.
      ...soundFuerAuftrag,
      // Der Ordner wird beim Anlegen festgehalten, damit ein Auftrag auch dann
      // dort landet, wenn die Einstellung sich zwischen Anlegen und Render
      // ändert. Der Tageslauf reicht seinen Ordner schon aufgelöst herein; für
      // den Knopf im Dashboard (Herkunft "manual") gilt der eingestellte
      // Handversuch-Ordner, sonst wie bisher die Liste "noch zu posten".
      driveFolderId:
        options.driveFolderId ??
        (await ausgabeOrdnerId(track, artAusHerkunft(options.origin))) ??
        viralOutputFolderId(track),
    },
  });

  // Der Zeitpunkt steuert die Rotation - er wird beim Anlegen gesetzt, nicht
  // erst nach dem Render: sonst käme bei mehreren Edits eines Laufs jedes Mal
  // dasselbe Konzept an die Reihe.
  await prisma.concept.update({
    where: { id: concept.id },
    data: { lastUsedAt: new Date() },
  });

  await logActivity(`Edit nach Konzept "${concept.title}" angelegt.`, {
    videoId: job.id,
    track,
  });
  return job.id;
}

// Der Tageslauf muss samt Render in Vercels 300-Sekunden-Fenster passen.
// Ein Render dauert ein bis zweieinhalb Minuten, eine Clip-Analyse rund 45
// Sekunden - deshalb wird im Zeitplan nur eine Handvoll neuer Clips
// mitgenommen. Ein grösserer Rückstand wird über den Abgleich im Dashboard
// abgearbeitet, wo kein Render hinterherkommt.
const DAILY_ANALYZE_LIMIT = 2;

/**
 * Tageslauf bis zum fertigen Auftrag: abgleichen, analysieren, zusammenstellen,
 * Auftrag anlegen - aber noch nicht rendern.
 *
 * Der Render bleibt bewusst draussen. Er dauert ein bis zweieinhalb Minuten
 * und würde im Zeitplan das ganze Zeitfenster verbrauchen, bevor die virale
 * Sparte überhaupt an die Reihe kommt.
 */
export async function planDailyJob(
  /** Handversuch (Knopf): ausdrückliche Wahl, ob gepostet wird. Ohne Angabe gilt der Schalter der Sparte. */
  posten?: boolean,
  /** "promo" oder die deutsche Fassung "promo_de" - jede mit eigenen Vorgaben und eigenem Zeitplan. */
  track: Track = "promo",
): Promise<string | null> {
  const settings = await getDailySettings(track);

  if (!settings.enabled) {
    await logActivity("Tageslauf übersprungen - im Dashboard abgeschaltet.", { track });
    return null;
  }

  // Overlay-Text (Video) und Bildunterschrift (Instagram) getrennt bestimmen:
  // je "ki" (die KI formuliert) oder "eigene" (reihum aus der Liste).
  let fixedHookText: string | undefined;
  let neuerHookIndex = settings.hookIndex;
  if (settings.hookMode === "eigene" && settings.hookTexts.length > 0) {
    const w = waehleRotierend(settings.hookTexts, settings.hookIndex);
    fixedHookText = w.wert;
    neuerHookIndex = w.naechsterIndex;
  }

  let postCaption: string | null = null;
  let neuerCaptionIndex = settings.captionIndex;
  if (settings.captionMode === "eigene" && settings.captions.length > 0) {
    const w = waehleRotierend(settings.captions, settings.captionIndex);
    postCaption = w.wert;
    neuerCaptionIndex = w.naechsterIndex;
  }

  // Die geltenden Vorgaben mitschreiben. Ohne sie lässt sich hinterher nicht
  // unterscheiden, ob eine Einstellung nicht gespeichert wurde oder ob die
  // Zusammenstellung sie nicht erfüllen konnte.
  await logActivity(
    `Tageslauf gestartet. Vorgaben: ${settings.clipCount} Clips à ${settings.maxSecondsPerScene}s, ` +
      `Stil "${settings.textStyle}", Ton ${settings.videoVolume}, ` +
      `Video-Text ${settings.hookMode === "eigene" ? "eigener (rotierend)" : "per KI"}, ` +
      `Caption ${settings.captionMode === "eigene" ? "eigene (rotierend)" : "per KI"}` +
      (settings.themeHint ? `, Thema "${settings.themeHint}"` : "") +
      ".",
    { track },
  );
  // Die Clips gehoeren der Grundsparte: die deutsche Fassung gleicht sie nicht
  // noch einmal ab und wertet sie nicht noch einmal aus.
  if (!istDeutsch(track)) {
    await syncClipLibrary();
    await analyzeUnanalyzedClips(DAILY_ANALYZE_LIMIT);

    const offen = await countUnanalyzedClips();
    if (offen > 0) {
      await logActivity(
        `Noch ${offen} Clips ohne Analyse - sie werden an den Folgetagen nachgezogen.`,
        { track },
      );
    }
  }

  const composed = await composeVideo(track, {
    clipCount: settings.clipCount,
    maxSecondsPerScene: settings.maxSecondsPerScene,
    themeHint: settings.themeHint || undefined,
    fixedHookText,
  });

  const job = await prisma.promoVideo.create({
    data: {
      track,
      hookText: composed.hookText,
      scenes: composed.scenes as unknown as object,
      status: "queued",
      origin: "scheduled",
      textStyle: settings.textStyle,
      fileTitle: composed.fileTitle || null,
      // Eigene, rotierende Bildunterschrift (falls gewählt); sonst null -> beim
      // Posten gilt wie bisher der KI-Titel.
      postCaption,
      videoVolume: settings.videoVolume,
      // Der im Dashboard gewählte Ordner für den Tageslauf; null lässt den
      // bisherigen Standard gelten.
      driveFolderId: await ausgabeOrdnerId(track, "scheduled"),
      autoPost: await autoPostFuer(track, "scheduled", posten),
    },
  });

  // Die Rotationszeiger fortschreiben, damit beim nächsten Lauf der jeweils
  // nächste eigene Text/Caption an die Reihe kommt.
  if (neuerHookIndex !== settings.hookIndex || neuerCaptionIndex !== settings.captionIndex) {
    await merkeRotation(neuerHookIndex, neuerCaptionIndex, track);
  }

  return job.id;
}

/**
 * Wie planDailyJob, rendert aber gleich mit.
 *
 * Das ist der Weg für den Knopf im Dashboard: dort wartet jemand auf das
 * Ergebnis und soll es am Ende derselben Anfrage sehen.
 */
export async function runDailyJob(posten?: boolean, track: Track = "promo"): Promise<string | null> {
  const jobId = await planDailyJob(posten, track);
  if (jobId) await processJob(jobId);
  return jobId;
}
