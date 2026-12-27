import { FileState, GoogleGenAI, Type, type File as GenAIFile } from "@google/genai";
import { env } from "./env";
import { basisSparte, bewertungsart, postetAufDeutsch, type Track } from "./trackClient";

export const MODEL = "gemini-3.1-flash-lite";

// Lehre aus dem Schwesterprojekt: Bei der Standard-Abtastrate (1 Bild/s)
// werden schnelle Bewegungen unsichtbar und das Modell erfindet dazu
// passende Handlungen. 8-10 Bilder/s beheben das.
const ANALYSIS_FPS = 9;

// Der gespeicherte Ausschnitt darf höchstens so lang sein - länger würde die
// Analyse Dinge beschreiben, die später (Szenendauer max. 2,5s) gar nicht
// gezeigt werden.
const MAX_EXCERPT_MS = 4000;

// Wartezeit, bis ein hochgeladenes Video serverseitig verarbeitet ist.
//
// Frueher 3 Minuten. Haengt eine Datei bei Gemini in PROCESSING, blockierte
// jeder Versuch den Nachhol-Lauf drei Minuten lang - stuendlich, tagelang - und
// fuer das Rendern der wartenden Videos blieb keine Zeit mehr. Was nach 100
// Sekunden nicht verarbeitet ist, wird es in der Regel auch nicht mehr.
const FILE_PROCESSING_TIMEOUT_MS = 100 * 1000;
const FILE_POLL_INTERVAL_MS = 2000;

/**
 * Zeitlimit je Gemini-Anfrage. Ohne Limit kann ein haengender Aufruf den
 * ganzen Tageslauf bis zu Vercels 300-Sekunden-Grenze blockieren - der Lauf
 * wird dann ohne jeden Eintrag im Protokoll abgebrochen. Genau so sahen die
 * Laeufe vom 1. und 2. Dezember aus (Ursache nicht belegt, die Logs waren
 * schon weg). Mit Limit scheitert nur der eine Aufruf, mit einer lesbaren
 * Fehlermeldung, und der Rest laeuft weiter.
 */
const GEMINI_ANFRAGE_LIMIT_MS = 110_000;

export function client() {
  return new GoogleGenAI({
    apiKey: env.geminiApiKey,
    httpOptions: { timeout: GEMINI_ANFRAGE_LIMIT_MS },
  });
}

/**
 * Lädt einen Clip über die Files-API hoch statt ihn in die Anfrage
 * einzubetten.
 *
 * Direkt eingebettete Daten sind auf rund 20 MB Gesamtanfrage begrenzt, und
 * die dafür nötige Base64-Kodierung bläht die Daten nochmals um ein Drittel
 * auf. Das Rohmaterial hier liegt bei 100-200 MB pro Clip - eingebettet
 * würde jede Analyse scheitern.
 */
async function uploadForAnalysis(
  ai: GoogleGenAI,
  quelle: Buffer | string,
  mimeType: string,
): Promise<GenAIFile> {
  // Ein Pfad wird durchgereicht - die Bibliothek liest die Datei dann selbst
  // stueckweise. Ein Buffer muss dagegen noch einmal kopiert werden, was bei
  // grossen Clips genau das Speicherproblem waere, das der Pfad vermeidet.
  let file = await ai.files.upload({
    file:
      typeof quelle === "string"
        ? quelle
        : new Blob([new Uint8Array(quelle)], { type: mimeType }),
    config: { mimeType },
  });

  // Videos sind nach dem Upload zunächst PROCESSING und können erst danach
  // referenziert werden.
  const deadline = Date.now() + FILE_PROCESSING_TIMEOUT_MS;
  while (file.state === FileState.PROCESSING && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, FILE_POLL_INTERVAL_MS));
    file = await ai.files.get({ name: file.name! });
  }

  if (file.state !== FileState.ACTIVE) {
    throw new Error(
      `Gemini konnte den Clip nicht verarbeiten (Status: ${file.state ?? "unbekannt"}).`,
    );
  }
  return file;
}

export interface ClipAnalysis {
  description: string;
  apparelScore: number;
  startMs: number;
  endMs: number;
  /** Nur Sparte "viral": wie spektakulär der Trick ist (0-1). */
  stuntScore?: number;
  /** Nur Sparte "viral": Absprung und Landung in Millisekunden. */
  highlightStartMs?: number;
  highlightEndMs?: number;
  /**
   * Was fuer ein Moment das ist: "trick" (gelungen), "fail" (Sturz,
   * Fehlversuch, Abbruch) oder "kein_moment".
   *
   * Getrennt von stuntScore, weil beides verschiedene Fragen sind: WIE STARK
   * wirkt der Moment, und WAS FUER EINER ist es. Vorher gab es nur die
   * Bewertung, und ein Fail bekam darin eine 0 - er war damit nicht selten,
   * sondern unwaehlbar.
   */
  momentArt?: "trick" | "fail" | "kein_moment";
  /**
   * Was NUR im gezeigten Fenster zu sehen ist (Absprung bis Landung).
   *
   * Getrennt von description, weil die den ganzen Clip beschreibt - und der
   * dauert oft eine halbe Minute, wovon eine Sekunde ins Video kommt. Wird auf
   * die lange Beschreibung ausgewaehlt, kann ein Clip wegen etwas gewaehlt
   * werden, das im fertigen Video gar nicht vorkommt.
   */
  momentDescription?: string;
  /**
   * Der entscheidende Augenblick innerhalb des Fensters, in Millisekunden ab
   * Clipbeginn.
   *
   * Gebraucht, wenn der Trick laenger dauert als eine Einstellung zeigen darf:
   * ohne diesen Punkt wird ab dem Absprung geschnitten, und bei einem langen
   * Trick (Anlauf, Klettern, dann Salto) faellt die Landung hinten raus.
   */
  peakMs?: number;
}

/**
 * Analysiert einen einzelnen Rohclip. Die Frage unterscheidet sich je Sparte:
 *
 * - "promo": wie gut ist die Kleidung erkennbar, welches ist der beste
 *   ~4-Sekunden-Ausschnitt.
 * - "viral": wo genau findet der Trick statt (Absprung bis Landung) und wie
 *   spektakulär ist er. Für den Schnitt zählt allein der Höhepunkt.
 *
 * durationMs kommt aus Drives videoMediaMetadata (zuverlässiger als eine
 * Modellschätzung) und wird für die Korrektur in Schritt 2 gebraucht.
 */
export async function analyzeClip(
  quelle: Buffer | string,
  mimeType: string,
  durationMs: number | null,
  track: Track = "promo",
  /** Was im Dashboard ueber den Quellordner steht - hilft dem Modell
   *  einzuordnen, was es sieht. Leer, wenn nichts hinterlegt ist. */
  folderContext = "",
): Promise<ClipAnalysis> {
  // Nicht an der Sparte selbst festgemacht, sondern an ihrer Bewertungsart:
  // die Reels-Sparten wollen den Trick, die Kleidungs-Sparten die Ware.
  if (bewertungsart(track) === "krassheit") {
    return analyzeViralClip(quelle, mimeType, durationMs, folderContext);
  }

  const ai = client();

  const durationHint = durationMs
    ? `Der Clip ist ${(durationMs / 1000).toFixed(1)} Sekunden lang.`
    : "Die genaue Länge des Clips ist unbekannt.";

  // Bewusst neutral formuliert (Lehre 3): nicht nach "dem Trick" fragen,
  // sonst erfindet das Modell einen. Ausdrücklich erlauben zu sagen, dass
  // nichts Besonderes passiert.
  // Antwortsprache festnageln: ohne diese Vorgabe antwortet das Modell mal
  // auf Deutsch, mal auf Englisch (an echten Clips beobachtet). Die
  // Beschreibungen fliessen später in die englischsprachige Auswahl ein und
  // müssen dafür einheitlich sein.
  const prompt = `Du bewertest einen kurzen Rohclip für eine Streetwear-/Sport-Marke (Parkour, Street, Action). ${durationHint}

Antworte ausschliesslich auf Englisch.

Beschreibe wörtlich und neutral, was zu sehen ist - Ort, Bewegung, welche Kleidungsstücke getragen werden. Erfinde nichts. Wenn nichts Besonderes passiert (z.B. nur Gehen oder Vorbereitung), schreibe das genau so.

Bewerte apparelScore (0-1): wie gut und wie lange ist die getragene Kleidung klar erkennbar (Bildausschnitt, Schärfe, Beleuchtung, Verdeckung)? 0 = Kleidung nicht erkennbar, 1 = durchgehend gut sichtbar.

Wähle den besten zusammenhängenden Ausschnitt von höchstens 4 Sekunden (startMs/endMs, Millisekunden ab Clipbeginn) - die Stelle, an der die Kleidung am besten zu sehen ist und am meisten passiert. Rohmaterial beginnt fast immer mit Vorbereitung: vermeide die ersten Sekunden, außer der Clip ist insgesamt sehr kurz. Bevorzuge eine Stelle aus der Mitte oder zweiten Hälfte.`;

  const uploaded = await uploadForAnalysis(ai, quelle, mimeType);

  try {
    const response = await ai.models.generateContent({
      model: MODEL,
      contents: [
        {
          role: "user",
          parts: [
            {
              fileData: { fileUri: uploaded.uri!, mimeType: uploaded.mimeType ?? mimeType },
              videoMetadata: { fps: ANALYSIS_FPS },
            },
            { text: prompt },
          ],
        },
      ],
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            description: { type: Type.STRING },
            apparelScore: { type: Type.NUMBER },
            startMs: { type: Type.INTEGER },
            endMs: { type: Type.INTEGER },
          },
          required: ["description", "apparelScore", "startMs", "endMs"],
        },
      },
    });

    const raw = JSON.parse(response.text ?? "{}") as Partial<ClipAnalysis>;
    return correctAnalysis(raw, durationMs);
  } finally {
    // Gemini löscht hochgeladene Dateien zwar nach 48 Stunden selbst, aber das
    // Kontingent gilt pro Projekt - bei einem Rückstand vieler Clips würde es
    // sonst volllaufen.
    await ai.files.delete({ name: uploaded.name! }).catch(() => {});
  }
}

/**
 * Deterministische Nachkorrektur statt sich auf Prompt-Befolgung zu
 * verlassen (Lehre 4): liegt der erkannte Ausschnitt im ersten Zwölftel
 * eines längeren Clips, auf die Clipmitte verschieben.
 */
function correctAnalysis(
  raw: Partial<ClipAnalysis>,
  durationMs: number | null,
): ClipAnalysis {
  const description = raw.description?.trim() || "Keine Beschreibung verfügbar.";
  const apparelScore = clamp(raw.apparelScore ?? 0, 0, 1);

  let startMs = Math.max(0, raw.startMs ?? 0);
  let endMs = Math.max(startMs + 500, raw.endMs ?? startMs + MAX_EXCERPT_MS);

  if (durationMs) {
    startMs = Math.min(startMs, Math.max(0, durationMs - 500));
    endMs = Math.min(endMs, durationMs);
  }
  if (endMs - startMs > MAX_EXCERPT_MS) {
    endMs = startMs + MAX_EXCERPT_MS;
  }

  const excerptLen = endMs - startMs;

  // "Ein längerer Clip" heißt: es gibt überhaupt einen nennenswerten
  // Bereich vor der Ausschnittslänge, in dem "erstes Zwölftel" etwas
  // anderes als "quasi der ganze Clip" bedeutet.
  const isLongerClip = !!durationMs && durationMs > excerptLen * 3;
  const firstTwelfth = durationMs ? durationMs / 12 : 0;

  if (isLongerClip && durationMs && startMs < firstTwelfth) {
    const middle = durationMs / 2 - excerptLen / 2;
    startMs = clamp(middle, 0, Math.max(0, durationMs - excerptLen));
    endMs = startMs + excerptLen;
  }

  return { description, apparelScore, startMs: Math.round(startMs), endMs: Math.round(endMs) };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

// ---------------------------------------------------------------------------
// Sparte "viral": der Höhepunkt zählt
//
// Ein Parkour-Clip besteht fast immer aus viel Anlauf, Zögern und Wiederholung
// und aus einer knappen Sekunde, in der der Trick tatsächlich passiert. Wird
// irgendein Ausschnitt genommen, zeigt der Edit Aufwärmen statt Sprung. Das
// Modell muss deshalb nicht "den besten Ausschnitt" liefern, sondern zwei
// konkrete Zeitpunkte: wann die Füsse den Boden verlassen und wann sie wieder
// aufkommen.
// ---------------------------------------------------------------------------

/** Kürzer kann ein Trick nicht sein - darunter hat das Modell sich vertan. */
const MIN_TRICK_MS = 250;

/** Länger als das ist kein einzelner Trick mehr, sondern eine ganze Sequenz. */
const MAX_TRICK_MS = 4000;

interface ViralRaw {
  description: string;
  stuntScore: number;
  takeoffMs: number;
  landingMs: number;
  peakMs: number;
  momentArt: "trick" | "fail" | "kein_moment";
  momentDescription: string;
}

async function analyzeViralClip(
  quelle: Buffer | string,
  mimeType: string,
  durationMs: number | null,
  folderContext = "",
): Promise<ClipAnalysis> {
  const ai = client();

  const durationHint = durationMs
    ? `Der Clip ist ${(durationMs / 1000).toFixed(1)} Sekunden lang.`
    : "Die genaue Länge des Clips ist unbekannt.";

  // Der Ordner sagt, was fuer Material das ist. Bewusst als Einordnung
  // formuliert und nicht als Erwartung: sonst beschreibt das Modell, was laut
  // Ordner dort liegen sollte, statt was wirklich im Clip zu sehen ist.
  const ordnerHinweis = folderContext
    ? `\n\nZur Einordnung - der Ordner, aus dem der Clip stammt, ist so beschrieben: "${folderContext}". Das ist Hintergrundwissen, keine Vorgabe: beschreibe und bewerte ausschliesslich, was tatsaechlich im Clip zu sehen ist.`
    : "";

  // Bewusst ergebnisoffen formuliert: nicht "wann ist der Sprung", sondern "ob
  // überhaupt einer vorkommt". Sonst legt das Modell auch in einem Clip ohne
  // Trick zwei Zeitpunkte fest, und der Edit zeigt nichts.
  const prompt = `Du wertest einen Parkour-Rohclip für einen schnell geschnittenen Edit aus. ${durationHint}

Antworte ausschliesslich auf Englisch.

Beschreibe wörtlich und neutral, was zu sehen ist: Ort, Hindernis, welche Bewegung ausgeführt wird. Erfinde nichts.

Bestimme zuerst momentArt - was für ein Moment das ist:
- "trick": der Versuch gelingt, die Person kommt kontrolliert auf.
- "fail": der Versuch misslingt - Sturz, Abrutschen, harter Aufprall, Abbruch mitten in der Bewegung.
- "kein_moment": es passiert nichts Nennenswertes - nur Gehen, Warten, Aufwärmen, Zuschauen, Kamera richten.

Bewerte dann stuntScore (0-1): wie stark wirkt dieser Moment auf jemanden, der das Video sieht?

WICHTIG: Ein Fail ist KEIN Grund für eine niedrige Bewertung. Ein harter Sturz aus grosser Höhe wirkt stärker als ein sauberer kleiner Sprung und gehört entsprechend hoch bewertet. Bewertet wird die Wucht des Moments, nicht die Sauberkeit der Ausführung. Nur "kein_moment" gehört nahe 0.
- 0 bedeutet: es passiert wirklich nichts - momentArt ist "kein_moment".
- 0.3 bedeutet: eine einfache Bewegung, etwa ein kleiner Sprung oder ein Vault, oder ein harmloses Verstolpern.
- 0.7 bedeutet: ein klarer Trick mit Höhe, Weite oder Rotation - oder ein deutlicher Sturz, bei dem man zusammenzuckt.
- 1 bedeutet: aussergewöhnlich - grosse Höhe, grosse Distanz, mehrfache Rotation, sichtbares Risiko, oder ein Sturz, der wehtut.
Sei streng bei der Wucht, aber nicht streng gegen Fails.

Bestimme dann die drei entscheidenden Zeitpunkte in Millisekunden ab Clipbeginn:
- takeoffMs: der Moment, in dem der Körper den Boden oder das Hindernis verlässt und der Trick beginnt.
- landingMs: der Moment, in dem er wieder aufkommt und der Trick vorbei ist.
- peakMs: der eine Augenblick dazwischen, auf den es ankommt - der höchste Punkt, die Rotation, der Aufprall. Wenn jemand nur ein einziges Standbild dieses Clips sehen dürfte, wäre es dieses.

Diese Zeitpunkte sind das Wichtigste an dieser Aufgabe. Aus ihnen wird geschnitten - liegen sie falsch, zeigt das fertige Video den Anlauf statt den Sprung. Der Anlauf davor gehört NICHT dazu, das Weglaufen danach auch nicht.

Sie gelten auch für einen Fail: takeoffMs, wenn die Bewegung beginnt, landingMs, wenn der Sturz vorbei ist, peakMs im Moment des Aufpralls - der gehört unbedingt dazu, er ist der Höhepunkt.

Beschreibe schliesslich in momentDescription in EINEM Satz, was zwischen takeoffMs und landingMs zu sehen ist - und nur das. Genau dieser Ausschnitt kommt ins fertige Video, alles davor und danach nicht. Nenne die Bewegung, das Hindernis und wie es ausgeht. Ist momentArt "fail", muss das in diesem Satz stehen.

Ist momentArt "kein_moment", setze stuntScore auf 0 und alle Zeitpunkte auf die auffälligste Bewegung im Clip.${ordnerHinweis}`;

  const uploaded = await uploadForAnalysis(ai, quelle, mimeType);

  try {
    const response = await ai.models.generateContent({
      model: MODEL,
      contents: [
        {
          role: "user",
          parts: [
            {
              fileData: { fileUri: uploaded.uri!, mimeType: uploaded.mimeType ?? mimeType },
              videoMetadata: { fps: ANALYSIS_FPS },
            },
            { text: prompt },
          ],
        },
      ],
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            description: { type: Type.STRING },
            stuntScore: { type: Type.NUMBER },
            takeoffMs: { type: Type.INTEGER },
            landingMs: { type: Type.INTEGER },
            peakMs: { type: Type.INTEGER },
            // Als Aufzaehlung und nicht als freier Text: sonst kommen
            // Varianten wie "Fail", "misslungen" oder "trick (fail)" zurueck,
            // und der Vergleich im Code geht still ins Leere.
            momentArt: { type: Type.STRING, enum: ["trick", "fail", "kein_moment"] },
            // Steht bewusst hinter den Zeitpunkten: das Modell soll erst
            // festlegen, welches Fenster gezeigt wird, und dann beschreiben,
            // was darin passiert - nicht umgekehrt.
            momentDescription: { type: Type.STRING },
          },
          required: [
            "description",
            "stuntScore",
            "takeoffMs",
            "landingMs",
            "peakMs",
            "momentArt",
            "momentDescription",
          ],
        },
      },
    });

    return correctViralAnalysis(JSON.parse(response.text ?? "{}") as Partial<ViralRaw>, durationMs);
  } finally {
    await ai.files.delete({ name: uploaded.name! }).catch(() => {});
  }
}

/**
 * Deterministische Nachkorrektur (Lehre 4 und 9): auf die tatsächliche
 * Cliplänge begrenzen, Reihenfolge erzwingen, unplausible Fenster stutzen.
 *
 * startMs/endMs bekommen etwas Vorlauf und Nachlauf um den Trick herum - ein
 * Sprung, der exakt am Absprung anfängt, wirkt abgehackt, und die Landung ist
 * die Pointe. Der eigentliche Schnitt entsteht später aus diesen Werten.
 */
function correctViralAnalysis(
  raw: Partial<ViralRaw>,
  durationMs: number | null,
): ClipAnalysis {
  const description = raw.description?.trim() || "Keine Beschreibung verfügbar.";
  const stuntScore = clamp(raw.stuntScore ?? 0, 0, 1);
  const limit = durationMs ?? Number.MAX_SAFE_INTEGER;

  // Unbekannte Werte gelten als "trick" und nicht als "kein_moment": ein
  // falsch als bedeutungslos gefuehrter Clip verschwindet aus jeder Auswahl,
  // ein falsch als Trick gefuehrter faellt nur bei der Sichtung auf.
  const momentArt: ClipAnalysis["momentArt"] =
    raw.momentArt === "fail" || raw.momentArt === "kein_moment" ? raw.momentArt : "trick";

  let takeoff = clamp(raw.takeoffMs ?? 0, 0, limit);
  let landing = clamp(raw.landingMs ?? takeoff + 800, 0, limit);

  // Vertauscht gelieferte Zeitpunkte kommen vor und wären sonst ein leeres
  // Fenster.
  if (landing < takeoff) [takeoff, landing] = [landing, takeoff];

  if (landing - takeoff < MIN_TRICK_MS) landing = Math.min(takeoff + 800, limit);
  if (landing - takeoff > MAX_TRICK_MS) landing = takeoff + MAX_TRICK_MS;

  // Deckt das "Fenster" praktisch den ganzen Clip ab, hat das Modell keinen
  // Trick gefunden, sondern den Clip beschrieben. Dann lieber die Mitte.
  if (durationMs && landing - takeoff > durationMs * 0.9) {
    takeoff = durationMs / 2 - 400;
    landing = takeoff + 800;
  }

  // Der Höhepunkt muss innerhalb des Fensters liegen - ausserhalb wäre er
  // keiner. Fehlt er, gilt die Mitte: das ist genau das Verhalten von vorher,
  // als es das Feld noch nicht gab.
  const peak = clamp(raw.peakMs ?? (takeoff + landing) / 2, takeoff, landing);

  const startMs = Math.round(Math.max(0, takeoff - PRE_TAKEOFF_MS));
  const endMs = Math.round(Math.min(limit, landing + POST_LANDING_MS));

  return {
    description,
    // Für die virale Sparte ohne Bedeutung, das Feld gehört der anderen.
    apparelScore: 0,
    stuntScore,
    momentArt,
    // Leer statt einer Notlösung: die Auswahl greift dann auf die lange
    // Beschreibung zurück, und das ist ehrlicher als ein erfundener Satz.
    momentDescription: raw.momentDescription?.trim() || undefined,
    highlightStartMs: Math.round(takeoff),
    highlightEndMs: Math.round(landing),
    peakMs: Math.round(peak),
    startMs,
    endMs,
  };
}

/** Etwas Anlauf, damit der Absprung nicht aus dem Nichts kommt. */
const PRE_TAKEOFF_MS = 200;

/** Die Landung ist die Pointe - sie braucht einen Moment zum Wirken. */
const POST_LANDING_MS = 350;

export interface ClipCandidate {
  id: string;
  description: string;
  apparelScore: number;
  /** Herkunftsordner - grobes Themensignal ("Parkour-Bangers",
   *  "Trainings-Clips", ...), das die Auswahl mitberücksichtigt. */
  folderName: string;
}

export interface SceneSelection {
  selectedClipIds: string[];
  hookText: string;
}

// Kern der Aussage, der in jeder Formulierung erhalten bleiben muss - siehe
// Auftrag Abschnitt 1. Die Beispiele geben dem Modell den Rahmen für Ton und
// Länge vor, ohne dass es sie wörtlich übernehmen soll (dafür sorgt der
// recentHookTexts-Abgleich).
//
// Zwei Sätze pro Sprache: die Sparte "promo" wird auf Deutsch gepostet (der
// DACH-Anteil im Publikum ist unser Zielmarkt), die anderen Sparten posten
// wie bisher auf Englisch. Welcher Satz greift, bestimmt der Track-Parameter.
const HOOK_EXAMPLES_DE = [
  "Die ersten 30, die ihren Namen kommentieren, bekommen einen persönlichen Code",
  "Namen droppen - die ersten 30 bekommen einen eigenen Rabattcode",
  "Kommentiere deinen Namen. Die ersten 30 kriegen einen Code für sich.",
  "30 personalisierte Codes. Kommentiere deinen Namen, um dir einen zu holen.",
];
const HOOK_EXAMPLES_EN = [
  "First 30 people to comment their name get a custom discount code",
  "Drop your name below - first 30 get a personal code",
  "Comment your name. First 30 get a code made just for you.",
  "30 custom discount codes. Comment your name to claim one.",
];

// Das Overlay bricht auf höchstens drei Zeilen um und darf nur 84 % der
// Bildbreite einnehmen. Längere Sätze werden entweder unlesbar klein oder
// laufen aus dem Bild. An echten Durchläufen beobachtet: ohne Vorgabe liefert
// das Modell bis zu 137 Zeichen, also mehr als das Doppelte der Beispiele.
const MAX_HOOK_CHARS = 80;

/**
 * Wählt 3-4 abwechslungsreiche Clips aus den besten Kandidaten und
 * formuliert eine neue Variante des Hook-Textes.
 */
export interface SelectionOptions {
  /** Wie viele Clips das Video enthalten soll. */
  desiredCount?: number;
  /** Freitext-Wunsch zum Thema, z.B. "Parkour" oder "Shooting". */
  themeHint?: string;
  /** Vorgegebener Hook-Text. Ist er gesetzt, formuliert das Modell keinen eigenen. */
  fixedHookText?: string;
  /**
   * Sparte, für die dieses Video entsteht. Bestimmt die Sprache des Hook-
   * Textes: "promo" auf Deutsch (Ziel-Markt DACH), alle anderen Sparten
   * bleiben Englisch. Ohne Angabe fällt der Aufruf auf Englisch zurück.
   */
  track?: Track;
}

export async function selectScenesAndHook(
  candidates: ClipCandidate[],
  recentHookTexts: string[],
  options: SelectionOptions = {},
): Promise<SceneSelection> {
  const desiredCount = Math.min(8, Math.max(2, options.desiredCount ?? 0)) || null;
  const ai = client();

  const candidateList = candidates
    .map(
      (c) =>
        `- id: ${c.id} | Ordner: ${c.folderName} | apparelScore: ${c.apparelScore.toFixed(2)} | ${c.description}`,
    )
    .join("\n");

  const recentList = recentHookTexts.length
    ? recentHookTexts.map((t) => `- ${t}`).join("\n")
    : "(noch keine)";

  const aufDeutsch = options.track ? postetAufDeutsch(options.track) : false;
  const spracheAdjektiv = aufDeutsch ? "deutschen" : "englischen";
  const beispielListe = (aufDeutsch ? HOOK_EXAMPLES_DE : HOOK_EXAMPLES_EN)
    .map((e) => `- ${e}`)
    .join("\n");

  const prompt = `Du stellst ein 10-20 Sekunden langes Werbevideo für eine Streetwear-/Sport-Marke (EdgeChase) aus vorhandenen Clips zusammen.

Kandidaten (bereits nach "Kleidung gut erkennbar" vorgefiltert):
${candidateList}

Wähle ${desiredCount ? `genau ${desiredCount}` : "3 oder 4"} Clip-IDs aus dieser Liste, die zusammen abwechslungsreich wirken: unterschiedliche Orte, unterschiedliche Bewegungen, unterschiedliche Kleidungsstücke. Gib nur IDs aus der Liste zurück.

Die Clips stammen aus verschiedenen Ordnern, deren Namen das jeweilige Thema angeben (z.B. Parkour, Rooftop, Training). Nutze das als Kontext: die Clips eines Videos sollen thematisch zueinander passen und einen erkennbaren roten Faden haben - vermeide es, thematisch unpassende Clips zu mischen. Innerhalb dieses Themas dann für Abwechslung sorgen.

Formuliere außerdem einen kurzen ${spracheAdjektiv} Hook-Text für das Video. Die Kernaussage muss immer dieselbe bleiben: die ersten 30 Personen, die ihren Namen kommentieren, bekommen einen persönlichen Rabattcode.

HARTE VORGABE: höchstens ${MAX_HOOK_CHARS} Zeichen. Der Text steht als Overlay im Video und muss in drei kurze Zeilen passen - längere Sätze werden unlesbar klein. Ein einziger knapper Satz, keine Einleitungsfrage davor.

Beispiele für Ton und Länge (nicht wörtlich übernehmen):
${beispielListe}

Diese Formulierungen wurden zuletzt schon verwendet - der neue Text darf keiner davon wörtlich oder nahezu wörtlich gleichen:
${recentList}${
    options.themeHint
      ? `\n\nDer Nutzer wünscht thematisch: ${options.themeHint}. Richte die Clipauswahl danach aus.`
      : ""
  }${
    options.fixedHookText
      ? `\n\nDer Hook-Text ist bereits vorgegeben und darf NICHT verändert werden. Gib ihn unverändert zurück:\n${options.fixedHookText}`
      : ""
  }`;

  async function ask(extraInstruction: string): Promise<Partial<SceneSelection>> {
    const response = await ai.models.generateContent({
      model: MODEL,
      contents: [{ role: "user", parts: [{ text: prompt + extraInstruction }] }],
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            selectedClipIds: { type: Type.ARRAY, items: { type: Type.STRING } },
            hookText: { type: Type.STRING },
          },
          required: ["selectedClipIds", "hookText"],
        },
      },
    });
    return JSON.parse(response.text ?? "{}") as Partial<SceneSelection>;
  }

  let raw = await ask("");

  if (options.fixedHookText) {
    // Vom Nutzer vorgegebener Text: unverändert übernehmen, auch wenn er
    // länger ist als die selbst erzeugten. Er hat ihn so gewollt.
    return {
      ...validateSelection({ ...raw, hookText: options.fixedHookText }, candidates),
      hookText: options.fixedHookText,
    };
  }

  // Die Längenvorgabe im Prompt wird nicht zuverlässig befolgt. Ein zweiter
  // Versuch mit deutlicherer Ansage ist billiger als ein unlesbares Video.
  if ((raw.hookText?.trim().length ?? 0) > MAX_HOOK_CHARS) {
    raw = await ask(
      `\n\nDein vorheriger Vorschlag war zu lang. Formuliere den Hook-Text neu, diesmal zwingend unter ${MAX_HOOK_CHARS} Zeichen.`,
    );
  }

  return validateSelection(raw, candidates, desiredCount, aufDeutsch);
}

function validateSelection(
  raw: Partial<SceneSelection>,
  candidates: ClipCandidate[],
  desiredCount: number | null = null,
  aufDeutsch = false,
): SceneSelection {
  const cap = desiredCount ?? 4;
  const candidateIds = new Set(candidates.map((c) => c.id));
  const selected = (raw.selectedClipIds ?? []).filter((id) => candidateIds.has(id));
  const deduped = Array.from(new Set(selected)).slice(0, cap);

  // Liefert das Modell zu wenige gültige IDs, mit den ältesten Kandidaten
  // auffüllen statt den Auftrag scheitern zu lassen.
  const filled = [...deduped];
  for (const candidate of candidates) {
    if (filled.length >= (desiredCount ?? 3)) break;
    if (!filled.includes(candidate.id)) filled.push(candidate.id);
  }
  const selectedClipIds = filled.slice(0, cap);

  // Zeilenumbrüche vereinheitlichen: das Modell liefert den Hook gelegentlich
  // als mehrzeiligen Block. Den Umbruch bestimmt aber das Overlay anhand der
  // tatsächlichen Textbreite - eigene Umbrüche im Text führen dort zu
  // unsauberen Zeilen.
  const proposed = raw.hookText?.replace(/\s+/g, " ").trim();
  // Bei leerem oder zu langem Vorschlag greift ein Rueckfall auf einen der
  // eingebauten Beispieltexte - in derselben Sprache wie der Prompt, damit
  // ein Promo-Video nicht ploetzlich einen englischen Hook zeigt, wenn Gemini
  // aussetzt.
  const rueckfall = (aufDeutsch ? HOOK_EXAMPLES_DE : HOOK_EXAMPLES_EN)[0];
  const hookText =
    proposed && proposed.length <= MAX_HOOK_CHARS ? proposed : rueckfall;

  return { selectedClipIds, hookText };
}

// ---------------------------------------------------------------------------
// Reihenfolge der Höhepunkte im viralen Edit
// ---------------------------------------------------------------------------

export interface ViralCandidate {
  id: string;
  description: string;
  /**
   * Was im fertigen Video davon zu sehen ist. Leer, solange der Clip nicht
   * neu analysiert wurde - dann muss die lange Beschreibung herhalten.
   */
  momentDescription?: string;
  stuntScore: number;
  /** Wie lang der Trick dauert - kurze Tricks schneiden sich knackiger. */
  trickMs: number;
  /** Was im Dashboard ueber den Quellordner steht: was fuer Clips dort liegen
   *  und wofuer sie gedacht sind. Leer, wenn nichts hinterlegt ist. */
  folderContext?: string;
  /** "trick", "fail" oder "kein_moment" - leer, solange nicht neu analysiert. */
  momentArt?: string;
}

/**
 * Das eigene Material gehoert immer dem Nutzer als Parkour-Athleten: Spruenge,
 * Saltos, Flips, Stunts, Fails, verrueckte Aktionen - sonst nichts. Eine
 * Regieanweisung oder Vorlage nennt aber gern etwas anderes (z. B. "krasse
 * Kajak-Clips" in einem Referenzvideo). Diese Regel uebersetzt das immer in das
 * Parkour-Gegenstueck, statt nach einer Sportart zu suchen, die es im eigenen
 * Material gar nicht gibt.
 */
export const EIGENES_MATERIAL_REGEL =
  "WICHTIG ZUM EIGENEN MATERIAL: Das gesamte eigene Bildmaterial zeigt ausschliesslich den Nutzer als Parkour-Athleten - " +
  "Spruenge, Saltos, Flips, Stunts, Fails und verrueckte Aktionen. Es gibt KEIN Material zu anderen Sportarten " +
  "(kein Kajak, Skateboard, Ski, Fussball oder aehnliches). Nennt die Regieanweisung, das Thema oder ein Szenenhinweis eine andere " +
  "Sportart oder Taetigkeit, ist damit IMMER das Parkour-Gegenstueck gemeint: starke Spruenge, Saltos, Stunts oder Fails mit derselben " +
  "Wucht und Stimmung. Nenne selbst nie eine andere Sportart.";

/**
 * Wählt und ordnet die Höhepunkte für einen viralen Edit.
 *
 * Anders als in der Promo-Sparte wird hier kein Text formuliert - der kommt
 * aus dem gewählten Konzept. Es geht allein um Auswahl und Reihenfolge: ein
 * Edit lebt davon, dass er stark anfängt und stärker aufhört.
 */
export async function selectViralScenes(
  candidates: ViralCandidate[],
  desiredCount: number,
  /**
   * Der eingeblendete Text des Videos - die Aussage, zu der die Clips passen
   * muessen.
   *
   * Fehlte hier lange, und die Auswahl arbeitete deshalb blind: sie sah nur
   * Bewertung und Beschreibung und waehlte nach Spektakel. Im Schwesterprojekt
   * fuehrte genau das dazu, dass unter "Blick vom Hochhaus bei Nacht" ein
   * Feuerwerk lief - "nachts" war die einzige Information, die die Auswahl
   * hatte.
   */
  hookText = "",
  /**
   * Worum es gehen soll, ohne dass es im Bild steht.
   *
   * Aus dem Dialog: "5 Clips, moeglichst Stuerze". Der eingeblendete Text
   * sagt so etwas oft gerade nicht - dann waere die Auswahl ohne diesen
   * Hinweis blind fuer den eigentlichen Wunsch.
   */
  themenHinweis = "",
  /** Bekommt, was die Regieanweisung verlangt und die Bibliothek nicht hergibt. */
  beiHinweis?: (hinweis: string) => void | Promise<void>,
): Promise<string[]> {
  try {
    const { ids, hinweis } = await selectViralScenesMitModell(
      candidates,
      desiredCount,
      hookText,
      themenHinweis,
    );
    if (hinweis && beiHinweis) await beiHinweis(hinweis);
    return ids;
  } catch (err) {
    // Das Modell ordnet hier nur - die Auswahl selbst steht schon fest, weil
    // die Kandidatenliste nach Bewertung sortiert hereinkommt. Faellt Gemini
    // aus, waere es falsch, deswegen den ganzen Tageslauf ausfallen zu lassen:
    // eine feste, vernuenftige Reihenfolge ist allemal besser als kein Video.
    console.warn("Reihenfolge ohne Modell:", err instanceof Error ? err.message : err);
    return ersatzReihenfolge(candidates, desiredCount);
  }
}

/**
 * Reihenfolge ohne Modell: der zweitstaerkste Trick eroeffnet, der staerkste
 * schliesst ab, der Rest liegt dazwischen.
 */
function ersatzReihenfolge(candidates: ViralCandidate[], desiredCount: number): string[] {
  const sortiert = [...candidates]
    .sort((a, b) => b.stuntScore - a.stuntScore)
    .slice(0, desiredCount);
  if (sortiert.length < 3) return sortiert.map((c) => c.id);

  const [staerkster, zweiter, ...rest] = sortiert;
  return [zweiter, ...rest, staerkster].map((c) => c.id);
}

/**
 * Wie ein Kandidat in der Liste steht, die das Modell zu sehen bekommt.
 *
 * Ausgelagert und ausgefuehrt, damit sich nachpruefen laesst, WAS die Auswahl
 * eigentlich liest - ohne dafuer Gemini aufrufen zu muessen.
 */
export function kandidatenZeile(c: ViralCandidate): string {
  return (
    `- id: ${c.id} | Wucht: ${c.stuntScore.toFixed(2)} | Dauer: ${(c.trickMs / 1000).toFixed(1)}s` +
    (c.momentArt === "fail" ? " | FAIL (Sturz/Fehlversuch)" : "") +
    (c.folderContext ? ` | Ordner: ${c.folderContext}` : "") +
    // Wenn vorhanden, die Beschreibung des gezeigten Fensters - nicht die des
    // ganzen Clips. Der dauert oft eine halbe Minute, davon kommt eine Sekunde
    // ins Video: nach der langen Beschreibung auszuwaehlen heisst, einen Clip
    // wegen etwas zu nehmen, das nie zu sehen ist.
    ` | ${c.momentDescription?.trim() || c.description}`
  );
}

async function selectViralScenesMitModell(
  candidates: ViralCandidate[],
  desiredCount: number,
  hookText: string,
  themenHinweis = "",
): Promise<{ ids: string[]; hinweis: string }> {
  const ai = client();
  const mitRegie = themenHinweis.trim().length > 0;
  /** Mit Regieanweisung darf sie die Anzahl bestimmen - sonst gilt die Vorgabe. */
  const hoechstens = mitRegie ? Math.max(desiredCount, 10) : desiredCount;

  const candidateList = candidates.map(kandidatenZeile).join("\n");

  // Der Themenblock steht ganz oben und nicht als Nebensatz weiter unten: was
  // am Anfang der Anweisung steht, wird zuverlaessiger befolgt.
  // Die ausdrueckliche Vorgabe steht VOR dem eingeblendeten Text: sie ist der
  // Wunsch in eigenen Worten, der Text nur das, was am Ende im Bild steht.
  const wunschZeile = themenHinweis.trim()
    ? `Ausdrücklich gewünscht ist: ${themenHinweis.replace(/\n/g, " ").trim()}. Das wiegt am schwersten.\n`
    : "";

  const themenBlock =
    hookText.trim() || wunschZeile
      ? `WORUM ES IN DIESEM VIDEO GEHT
${wunschZeile}${hookText.trim() ? `Der eingeblendete Text lautet: „${hookText.replace(/\n/g, " ").trim()}"\n` : ""}
Jeder gewählte Clip muss dazu passen. Das steht über allem anderen - auch über der Bewertung. Geht es um Risiko, gehören die riskantesten Clips hinein; geht es um einen misslungenen Versuch, gehört ein Fail hinein, kein sauberer Trick.

`
      : "";

  const prompt = `${themenBlock}${EIGENES_MATERIAL_REGEL}

Du stellst einen schnell geschnittenen Parkour-Edit zusammen. Jede Einstellung zeigt etwa eine Sekunde: genau den Trick, nichts davor, nichts danach.

Verfügbare Clips - der Text hinter jedem Eintrag beschreibt genau diese eine Sekunde, nicht den ganzen Clip:
${candidateList}

${
    mitRegie
      ? `Wähle ${desiredCount} IDs aus dieser Liste - oder so viele, wie die Regieanweisung verlangt (höchstens 10) - und bringe sie in die Reihenfolge, in der sie im Video erscheinen sollen.

DIE REGIEANWEISUNG IST VERBINDLICH. Sie bestimmt Anzahl, Position („als erster Clip“, „zum Schluss“) und Art der Clips (z. B. ein Fail, ein bestimmter Trick). Sie schlägt die Reihenfolgeregeln weiter unten („der erste Clip muss beeindrucken“, „ein starker Trick ans Ende“): verlangt sie einen Fail zum Schluss, steht ein Fail am Ende, auch wenn ein anderer Clip stärker wäre. Verlangt sie eine Anzahl, gilt diese statt ${desiredCount}.
Die Liste enthält ALLE in Frage kommenden Clips der Bibliothek. Such gezielt nach dem, was verlangt wird, und lies die Beschreibungen dafür genau - „FAIL“ in der Zeile bedeutet Sturz oder Fehlversuch. Gibt es für etwas Verlangtes keinen passenden Clip, nimm den nächstbesten und schreibe in „nichtErfuellt“ in einem Satz, was gefehlt hat. Sonst lass „nichtErfuellt“ leer.
`
      : `Wähle genau ${desiredCount} IDs aus dieser Liste und bringe sie in die Reihenfolge, in der sie im Video erscheinen sollen.

Die Liste ist eine Auswahl aus der Bibliothek, bereits nach Bewertung sortiert. Nimm nicht stur die obersten: die Plätze verteilen sich über die ganze Liste, damit nicht Tag für Tag dieselben Clips herauskommen.
`
  }
Regeln für die Auswahl:
- Passung zur Aussage vor Krassheit. Ein etwas schwächerer Clip, der die Aussage trägt, ist besser als ein starker, der daneben liegt.
- Ort, Umgebung, Tageszeit, Untergrund und Bildähnlichkeit zählen ausdrücklich NICHT. Es geht nicht darum, ein Original nachzustellen, sondern dieselbe Sache zu erzählen. Ein Backflip von einer Mauer erfüllt dieselbe Aufgabe wie einer vom Sprungbrett.
- Nimm ruhig aus der ganzen Liste, nicht nur von oben.

Regeln für die Reihenfolge:
- Der erste Clip entscheidet, ob jemand weiterschaut: er muss sofort beeindrucken.
- Ein besonders starker Trick gehört ans Ende.
- Zwei sehr ähnliche Einstellungen nicht direkt hintereinander.

Gib ausschliesslich IDs aus der Liste zurück.`;

  const response = await ai.models.generateContent({
    model: MODEL,
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          selectedClipIds: { type: Type.ARRAY, items: { type: Type.STRING } },
          nichtErfuellt: { type: Type.STRING },
        },
        required: ["selectedClipIds"],
      },
    },
  });

  const raw = JSON.parse(response.text ?? "{}") as {
    selectedClipIds?: string[];
    nichtErfuellt?: string;
  };
  const known = new Set(candidates.map((c) => c.id));
  const picked = Array.from(new Set((raw.selectedClipIds ?? []).filter((id) => known.has(id))));

  // Liefert das Modell zu wenige gültige IDs, mit den spektakulärsten
  // Kandidaten auffüllen statt den Auftrag scheitern zu lassen.
  for (const candidate of [...candidates].sort((a, b) => b.stuntScore - a.stuntScore)) {
    if (picked.length >= desiredCount) break;
    if (!picked.includes(candidate.id)) picked.push(candidate.id);
  }

  return { ids: picked.slice(0, hoechstens), hinweis: (raw.nichtErfuellt ?? "").trim() };
}

// ---------------------------------------------------------------------------
// Der Aufbau-Clip: passend zum Bild der Vorlage, nicht zur Bewertung
// ---------------------------------------------------------------------------

export interface SetupCandidate {
  id: string;
  description: string;
  stuntScore: number;
  seconds: number;
  /** Beschreibung des Quellordners aus dem Dashboard. */
  folderContext?: string;
}

/**
 * Sucht den Clip, der am ehesten zu dem passt, was in der Vorlage unter dem
 * Aufbau-Text zu sehen war.
 *
 * Bewusst nicht nach Bewertung: stand in der Vorlage jemand ruhig am Wasser,
 * waere der spektakulaerste Trick die falsche Wahl - die Pointe lebt vom
 * Kontrast. Deshalb duerfen hier auch Clips ohne Trick antreten.
 */
export async function selectSetupClip(
  candidates: SetupCandidate[],
  sceneHint: string,
  setupText: string,
): Promise<string | null> {
  if (!candidates.length) return null;

  try {
    const ai = client();
    const liste = candidates
      .map(
        (c) =>
          `- id: ${c.id} | Trick-Bewertung: ${c.stuntScore.toFixed(2)} | Laenge: ${c.seconds.toFixed(1)}s` +
          (c.folderContext ? ` | Ordner: ${c.folderContext}` : "") +
          ` | ${c.description}`,
      )
      .join("\n");

    const response = await ai.models.generateContent({
      model: MODEL,
      contents: [
        {
          role: "user",
          parts: [
            {
              text: `Du suchst die Eroeffnungseinstellung fuer einen Parkour-Edit.

${EIGENES_MATERIAL_REGEL}

Ueber dieser Einstellung steht der Text: "${setupText.replace(/\n/g, " ")}"

In der Vorlage war dabei zu sehen: ${sceneHint || "(nicht ueberliefert)"}

Verfuegbare Clips:
${liste}

Waehle die eine ID, deren Inhalt dem am naechsten kommt, was in der Vorlage zu sehen war. Es geht NICHT darum, den spektakulaersten Trick zu finden - es geht um die passende Stimmung und Situation. War in der Vorlage jemand ruhig zu sehen, nimm etwas Ruhiges. Sprach ein Gesicht in die Kamera, nimm einen Clip mit sichtbarer Person. War es Action, dann Action.

Gib genau eine ID aus der Liste zurueck.`,
            },
          ],
        },
      ],
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: { clipId: { type: Type.STRING }, begruendung: { type: Type.STRING } },
          required: ["clipId"],
        },
      },
    });

    const raw = JSON.parse(response.text ?? "{}") as { clipId?: string };
    const treffer = candidates.find((c) => c.id === raw.clipId);
    if (treffer) return treffer.id;
  } catch (err) {
    console.warn("Aufbau-Clip ohne Modell:", err instanceof Error ? err.message : err);
  }

  return ersatzAufbauClip(candidates, sceneHint);
}

/**
 * Ohne Modell: die Beschreibung mit der groessten Wortueberschneidung zum
 * Hinweis gewinnt. Gibt es keine Ueberschneidung, der ruhigste Clip - ein
 * Aufbau lebt eher von Ruhe als von Action.
 */
function ersatzAufbauClip(candidates: SetupCandidate[], sceneHint: string): string {
  const woerter = new Set(
    sceneHint
      .toLowerCase()
      .split(/[^a-zäöüß]+/)
      .filter((w) => w.length > 3),
  );

  if (woerter.size) {
    const bewertet = candidates
      .map((c) => {
        const beschreibung = c.description.toLowerCase();
        let treffer = 0;
        for (const w of woerter) if (beschreibung.includes(w)) treffer++;
        return { id: c.id, treffer };
      })
      .sort((a, b) => b.treffer - a.treffer);

    if (bewertet[0].treffer > 0) return bewertet[0].id;
  }

  return [...candidates].sort((a, b) => a.stuntScore - b.stuntScore)[0].id;
}

// ---------------------------------------------------------------------------
// Der Dateiname: ein Titel zu genau diesem Video
// ---------------------------------------------------------------------------

/**
 * Laenger wird kein Dateiname mehr ueberflogen, und Drive zeigt in der
 * Listenansicht ohnehin nicht mehr an.
 */
const MAX_TITLE_CHARS = 60;

export interface TitleInput {
  /** Was in den Einstellungen zu sehen ist, in ihrer Reihenfolge. */
  sceneDescriptions: string[];
  /** Die eingeblendeten Texte in ihrer Reihenfolge. */
  texts: string[];
  track: Track;
}

/**
 * Erfindet einen kurzen, treffenden Titel fuer das fertige Video.
 *
 * Bisher hiess jede Datei wie ihr Hook-Text. Bei den viralen Edits fuehrt das
 * dazu, dass jedes Video nach demselben Konzept gleich heisst - in einem
 * Ordner, aus dem gepostet werden soll, ist das unbrauchbar. Der Titel richtet
 * sich deshalb nach dem, was tatsaechlich im Video passiert.
 */
export async function erfindeVideoTitel(input: TitleInput): Promise<string> {
  const szenen = input.sceneDescriptions
    .map((d, i) => `${i + 1}. ${d}`)
    .join("\n");
  const texte = input.texts.filter(Boolean).map((t) => `- "${t.replace(/\n/g, " ")}"`).join("\n");

  const worum =
    input.track === "viral" || input.track === "coaching" || input.track === "serie" || input.track === "backflip"
      ? "ein schnell geschnittener Parkour-Edit fuer Instagram"
      : "ein kurzes Werbevideo einer Streetwear-Marke";

  // Sparte "promo" wird auf Deutsch gepostet - der Dateititel dient bei
  // fehlender eigener Caption auch als Instagram-Bildunterschrift und muss
  // deshalb dieselbe Sprache haben wie der Hook. Alle anderen Sparten bleiben
  // Englisch (bisheriges Verhalten).
  const titelSprache = input.track && postetAufDeutsch(input.track) ? "Deutsch" : "Englisch";

  try {
    const ai = client();
    const response = await ai.models.generateContent({
      model: MODEL,
      contents: [
        {
          role: "user",
          parts: [
            {
              text: `Du gibst einem fertigen Video einen Titel. Es ist ${worum}.

Das ist in den Einstellungen zu sehen, in dieser Reihenfolge:
${szenen}

${texte ? `Eingeblendet steht im Video:\n${texte}` : "Im Video steht kein Text."}

Finde einen Titel auf ${titelSprache}. Anforderungen:
- Er muss zu genau DIESEM Video passen - greif auf, was oben tatsaechlich zu sehen ist, nicht auf Parkour im Allgemeinen.
- Witzig und cool, wie eine Bildunterschrift, die jemand wirklich posten wuerde. Kein Behoerdendeutsch, keine Aufzaehlung, keine Erklaerung.
- Hoechstens ${MAX_TITLE_CHARS} Zeichen.
- Nur Buchstaben, Ziffern und Leerzeichen. Keine Emojis, keine Anfuehrungszeichen, keine Satzzeichen, keine Hashtags.
- Wiederhole nicht einfach den eingeblendeten Text.

Gib nur den Titel zurueck.`,
            },
          ],
        },
      ],
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: { title: { type: Type.STRING } },
          required: ["title"],
        },
      },
    });

    const raw = (JSON.parse(response.text ?? "{}") as { title?: string }).title ?? "";
    const sauber = raw
      .replace(/[^a-zA-Z0-9 ]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, MAX_TITLE_CHARS)
      .trim();

    if (sauber.length >= 3) return sauber;
  } catch (err) {
    console.warn("Titel ohne Modell:", err instanceof Error ? err.message : err);
  }

  // Ohne Modell bleibt der bisherige Weg: der eingeblendete Text.
  return input.texts.find((t) => t.trim())?.replace(/\n/g, " ").trim() ?? "";
}

// ---------------------------------------------------------------------------
// Dialog: aus einer frei formulierten Anweisung eine Videobeschreibung machen
// ---------------------------------------------------------------------------

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface VideoSpec {
  /** Wortlaut des Overlays. Zeilenumbrüche werden übernommen. */
  hookText: string;
  textStyle: "banner" | "reference";
  clipCount: number;
  maxSecondsPerScene: number;
  /** Thematischer Wunsch für die Clipauswahl, leer wenn egal. */
  themeHint: string;
  /** Namen konkret gewünschter Clips; leer bedeutet automatische Auswahl. */
  clipNames: string[];
}

export interface ChatResult {
  status: "question" | "ready";
  /** Antwort an den Nutzer, auf Deutsch. */
  reply: string;
  spec?: VideoSpec;
}

export interface ChatClipSummary {
  name: string;
  folderName: string;
  apparelScore: number;
  description: string;
}

/**
 * Wertet den bisherigen Dialog aus: entweder fehlt etwas Wesentliches, dann
 * kommt genau eine Rückfrage zurück - oder die Vorgaben reichen, dann eine
 * vollständige Videobeschreibung.
 *
 * Bewusst zurückhaltend beim Nachfragen: Für fast alles gibt es sinnvolle
 * Voreinstellungen, und wer "mach ein Video" schreibt, will nicht durch einen
 * Fragebogen. Gefragt wird nur, wenn eine Angabe mehrdeutig ist oder der
 * Nutzer erkennbar selbst bestimmen möchte.
 */
export async function interpretChatRequest(
  turns: ChatTurn[],
  clips: ChatClipSummary[],
  recentHookTexts: string[],
  track: Track = "promo",
): Promise<ChatResult> {
  const ai = client();

  const clipList = clips
    .map(
      (c) =>
        `- ${c.name} | Ordner: ${c.folderName} | Kleidung: ${c.apparelScore.toFixed(2)} | ${c.description}`,
    )
    .join("\n");

  const dialog = turns
    .map((t) => `${t.role === "user" ? "NUTZER" : "SYSTEM"}: ${t.content}`)
    .join("\n");

  // Sparte "promo" spricht das DACH-Publikum an, deshalb wird der Hook auf
  // Deutsch formuliert; die anderen Kleidungs-Sparten (Sports, Clothing)
  // bleiben Englisch, weil sie eher international angesetzt sind.
  const hookSprachRegel =
    postetAufDeutsch(track)
      ? "IMMER auf Deutsch, unabhängig von der Sprache des Nutzers."
      : "IMMER auf Englisch, auch wenn der Nutzer deutsch schreibt.";

  const prompt = `Du hilfst dabei, ein Werbevideo für die Streetwear-/Sport-Marke EdgeChase zusammenzustellen. Der Nutzer beschreibt auf Deutsch, was er möchte. Deine Aufgabe ist es, daraus die Einstellungen abzuleiten - oder gezielt nachzufragen.

EINSTELLBAR SIND:
- hookText: der Text, der im Video steht. ${hookSprachRegel} Zeilenumbrüche mit \\n sind erlaubt und werden als gesetzte Umbrüche übernommen.
- textStyle: "banner" für kurze, grosse Schrift im oberen Bilddrittel (bis ca. 80 Zeichen). "reference" für längeren Fliesstext über mehrere Zeilen in abgerundeter Schrift mit kräftiger Kontur (bis ca. 200 Zeichen).
- clipCount: 2 bis 8 Clips.
- maxSecondsPerScene: 1.5 bis 4.0 Sekunden je Clip. Voreinstellung 2.5.
- themeHint: thematischer Wunsch für die Auswahl, z.B. "Parkour", "Shooting", "Wasser". Leer lassen, wenn egal.
- clipNames: Namen konkret gewünschter Clips aus der Liste unten. Leer lassen für automatische Auswahl.

VERFÜGBARE CLIPS:
${clipList}

ZULETZT VERWENDETE HOOK-TEXTE (nicht wiederholen, falls du selbst einen formulierst):
${recentHookTexts.length ? recentHookTexts.map((t) => `- ${t}`).join("\n") : "(noch keine)"}

BISHERIGER DIALOG:
${dialog}

REGELN:
- Frage nur nach, wenn eine Angabe des Nutzers mehrdeutig ist, wenn er etwas verlangt, das die Clips nicht hergeben, oder wenn er erkennbar selbst bestimmen will, es aber noch nicht getan hat. Stelle dann GENAU EINE Frage.
- Frage nicht nach Dingen, für die es eine sinnvolle Voreinstellung gibt, solange der Nutzer nichts Gegenteiliges andeutet.
- Wenn der Nutzer gar keinen Text vorgibt, formuliere selbst einen. Kernaussage bleibt immer: die ersten 30 Personen, die ihren Namen kommentieren, bekommen einen persönlichen Rabattcode.
- Wählt der Nutzer viel Text, nimm textStyle "reference"; bei einem knappen Satz "banner".
- Beziehe dich in der Antwort konkret auf die Clips, die du gewählt hast.
- reply ist immer auf Deutsch, kurz und sachlich.

Antworte mit status "question" und einer Frage in reply, ODER mit status "ready", einer kurzen Zusammenfassung in reply und der vollständigen spec.`;

  const response = await ai.models.generateContent({
    model: MODEL,
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          status: { type: Type.STRING },
          reply: { type: Type.STRING },
          spec: {
            type: Type.OBJECT,
            properties: {
              hookText: { type: Type.STRING },
              textStyle: { type: Type.STRING },
              clipCount: { type: Type.INTEGER },
              maxSecondsPerScene: { type: Type.NUMBER },
              themeHint: { type: Type.STRING },
              clipNames: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: ["hookText", "textStyle", "clipCount", "maxSecondsPerScene", "themeHint", "clipNames"],
          },
        },
        required: ["status", "reply"],
      },
    },
  });

  const raw = JSON.parse(response.text ?? "{}") as Partial<ChatResult>;

  if (raw.status !== "ready" || !raw.spec) {
    return { status: "question", reply: raw.reply?.trim() || "Was genau soll im Video zu sehen sein?" };
  }

  const spec = raw.spec;
  return {
    status: "ready",
    reply: raw.reply?.trim() || "Alles klar, ich erzeuge das Video.",
    spec: {
      // Eigene Zeilenumbrüche bleiben erhalten, überflüssiger Leerraum nicht.
      hookText: spec.hookText.replace(/[ \t]+/g, " ").replace(/ ?\n ?/g, "\n").trim(),
      textStyle: spec.textStyle === "reference" ? "reference" : "banner",
      clipCount: Math.min(8, Math.max(2, Math.round(spec.clipCount || 4))),
      maxSecondsPerScene: Math.min(4, Math.max(1.5, spec.maxSecondsPerScene || 2.5)),
      themeHint: (spec.themeHint ?? "").trim(),
      clipNames: (spec.clipNames ?? []).filter(Boolean),
    },
  };
}

// ---------------------------------------------------------------------------
// Dialog in den Reels-Sparten
//
// Getrennt vom Dialog der Kleider-Sparten, und das ist kein Doppel: dort wählt
// der Dialog die Clips selbst aus einer Liste und braucht deshalb deren
// Kleidungsbewertung. Hier wählt er GAR KEINE Clips - das macht später
// composeViralVideo anhand von Bewertung, Rotation und dem eingeblendeten
// Text. Der Dialog legt nur fest, was im Video stehen soll, wie lang es wird
// und worum es geht.
//
// Deshalb sieht er auch nur die Ordner und nicht jeden einzelnen Clip: eine
// Liste von vierzig Trickbeschreibungen würde ihn zu Aussagen verleiten, die
// er nicht halten kann ("ich nehme den Backflip von der Mauer") - die Auswahl
// trifft er ja nicht.
// ---------------------------------------------------------------------------

export interface ReelsSpec {
  /** Der Text, der im Video steht. */
  hookText: string;
  /** Wie viele Einstellungen. */
  clipCount: number;
  /** Gesamtlänge in Sekunden. */
  totalSeconds: number;
  /** Worum es gehen soll - geht in die Clipauswahl ein, steht aber nicht im
   *  Bild. Leer, wenn der Nutzer nichts vorgegeben hat. */
  themeHint: string;
}

export interface ReelsChatResult {
  status: "question" | "ready";
  reply: string;
  spec?: ReelsSpec;
}

/** Ein Quellordner, wie ihn der Dialog zu sehen bekommt. */
export interface ChatOrdnerSummary {
  name: string;
  beschreibung: string;
  /** Wie viele verwendbare Clips darin liegen. */
  anzahl: number;
}

export async function interpretReelsRequest(
  turns: ChatTurn[],
  ordner: ChatOrdnerSummary[],
  recentHookTexts: string[],
  spartenName: string,
  track?: Track,
): Promise<ReelsChatResult> {
  const aufDeutsch = track ? postetAufDeutsch(track) : false;
  const ai = client();

  const ordnerListe = ordner.length
    ? ordner
        .map(
          (o) =>
            `- ${o.name} (${o.anzahl} verwendbare Clips)${o.beschreibung ? `: ${o.beschreibung}` : ""}`,
        )
        .join("\n")
    : "(keine Ordner eingetragen)";

  const dialog = turns
    .map((t) => `${t.role === "user" ? "NUTZER" : "SYSTEM"}: ${t.content}`)
    .join("\n");

  const prompt = `Du hilfst dabei, ein schnell geschnittenes Reel für "${spartenName}" zusammenzustellen. Der Nutzer beschreibt auf Deutsch, was er möchte. Deine Aufgabe ist es, daraus die Einstellungen abzuleiten - oder gezielt nachzufragen.

WAS SO EIN REEL IST: eine Folge kurzer Höhepunkte, hart geschnitten, jede Einstellung ungefähr eine Sekunde. Darüber steht ein Text, der die ganze Zeit stehen bleibt.

EINSTELLBAR SIND:
- hookText: der Text, der im Video steht. ${aufDeutsch ? "IMMER auf Deutsch (Schweizer Publikum, kein ß), auch wenn der Nutzer englisch schreibt." : "IMMER auf Englisch, auch wenn der Nutzer deutsch schreibt."} Zeilenumbrüche mit \\n werden als gesetzte Umbrüche übernommen. Kurz und gesprochen, wie in einem Reel - kein Werbesatz.
- clipCount: 3 bis 10 Einstellungen. Voreinstellung 7.
- totalSeconds: 6 bis 25 Sekunden Gesamtlänge. Voreinstellung 13.
- themeHint: worum es gehen soll, in Stichworten - z.B. "Stürze", "grosse Höhe", "Rooftop". Das steuert die Auswahl der Clips, steht aber NICHT im Bild. Leer lassen, wenn der Nutzer nichts dazu sagt.

WELCHE CLIPS ES GIBT (nur zur Einordnung - du wählst sie NICHT aus, das geschieht später automatisch):
${ordnerListe}

ZULETZT VERWENDETE TEXTE (nicht wiederholen, falls du selbst einen formulierst):
${recentHookTexts.length ? recentHookTexts.map((t) => `- ${t}`).join("\n") : "(noch keine)"}

BISHERIGER DIALOG:
${dialog}

REGELN:
- Frage nur nach, wenn eine Angabe des Nutzers mehrdeutig ist oder wenn er erkennbar selbst bestimmen will, es aber noch nicht getan hat. Stelle dann GENAU EINE Frage.
- Frage nicht nach Dingen, für die es eine Voreinstellung gibt.
- Gibt der Nutzer keinen Text vor, formuliere selbst einen, der zum gewünschten Thema passt.
- Verspreche keine bestimmten Clips. Du wählst sie nicht aus - sage höchstens, wonach gesucht wird.
- Passen Wunsch und Bestand nicht zusammen (etwa Stürze, aber es gibt keinen Ordner dafür), sag das offen, statt es zuzusagen.
- reply ist immer auf Deutsch, kurz und sachlich.

Antworte mit status "question" und einer Frage in reply, ODER mit status "ready", einer kurzen Zusammenfassung in reply und der vollständigen spec.`;

  const response = await ai.models.generateContent({
    model: MODEL,
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          status: { type: Type.STRING },
          reply: { type: Type.STRING },
          spec: {
            type: Type.OBJECT,
            properties: {
              hookText: { type: Type.STRING },
              clipCount: { type: Type.INTEGER },
              totalSeconds: { type: Type.NUMBER },
              themeHint: { type: Type.STRING },
            },
            required: ["hookText", "clipCount", "totalSeconds", "themeHint"],
          },
        },
        required: ["status", "reply"],
      },
    },
  });

  const raw = JSON.parse(response.text ?? "{}") as Partial<ReelsChatResult>;

  if (raw.status !== "ready" || !raw.spec) {
    return {
      status: "question",
      reply: raw.reply?.trim() || "Worum soll es in dem Reel gehen?",
    };
  }

  return { status: "ready", reply: raw.reply?.trim() || "Alles klar, ich schneide das.", spec: reelsSpecKorrigieren(raw.spec) };
}

/**
 * Die Grenzen deterministisch nachziehen.
 *
 * Ausgelagert und ausgeführt, damit sich nachprüfen lässt, dass eine
 * unsinnige Antwort des Modells nichts kaputt macht - ohne dafür Gemini
 * aufrufen zu müssen.
 */
export function reelsSpecKorrigieren(spec: Partial<ReelsSpec>): ReelsSpec {
  return {
    // Eigene Zeilenumbrüche bleiben erhalten, überflüssiger Leerraum nicht.
    hookText: (spec.hookText ?? "").replace(/[ \t]+/g, " ").replace(/ ?\n ?/g, "\n").trim(),
    clipCount: Math.min(10, Math.max(3, Math.round(spec.clipCount || 7))),
    totalSeconds: Math.min(25, Math.max(6, spec.totalSeconds || 13)),
    themeHint: (spec.themeHint ?? "").trim(),
  };
}

// ---------------------------------------------------------------------------
// Konzept: Merkmale eines fremden Videos ableiten
// ---------------------------------------------------------------------------

/**
 * Eine Textphase des Videos.
 *
 * Manche Videos brauchen mehrere Texte nacheinander, damit sie ueberhaupt Sinn
 * ergeben: erst ein unterstellter Vorwurf, dann die Antwort, die die folgende
 * Montage beweist. Ein einziger durchgehender Text kann das nicht leisten.
 */
export interface ConceptTextPhase {
  /** Wortlaut im Original, mit Zeilenumbruechen. */
  text: string;
  /** Wie lange die Phase im Original zu sehen war. */
  seconds: number;
  /** "setup" (Aufbau), "payoff" (Pointe) oder "plain" (durchgehender Text). */
  role: "setup" | "payoff" | "plain";
  /**
   * Was im Original waehrend dieses Textes im Bild war.
   *
   * Danach wird spaeter der eigene Clip gesucht: stand jemand ruhig da,
   * soll auch bei uns etwas Ruhiges kommen; sprach ein Gesicht in die
   * Kamera, moeglichst ein Gesicht.
   */
  sceneHint: string;
  /**
   * Muss der Bildinhalt dieser Phase 1:1 aus dem Referenzvideo uebernommen
   * werden? Wahr nur bei Ausschnitten, die den Sinn tragen und sich nicht
   * durch eigenes Material ersetzen lassen (ein Meme, eine Filmszene, genau
   * die im Text genannten Aufnahmen). Bei false kommen eigene Clips.
   */
  useReference?: boolean;
  /**
   * Anfang und Ende des zu uebernehmenden Ausschnitts im Referenzvideo, in
   * Millisekunden ab Videobeginn. Nur gesetzt, wenn useReference wahr ist -
   * genau dieses Fenster spielt der Render aus dem behaltenen Referenzvideo.
   */
  refStartMs?: number;
  refEndMs?: number;
}

/** Kürzer kann keine Phase sein - darunter ist nichts zu lesen. */
const MIN_PHASE_SECONDS = 1;

/**
 * Bringt die gelieferten Phasen in Form.
 *
 * Deterministisch statt auf Prompt-Befolgung vertrauend: leere Texte fliegen
 * raus, die Rollen werden auf die drei erlaubten Werte gezwungen, und wenn nur
 * eine Phase übrig bleibt, heisst sie "plain" - "setup" ohne folgende Pointe
 * ergibt keinen Sinn.
 */
function korrigierePhasen(
  raw: Partial<ConceptTextPhase>[] | undefined,
  hookText: string | undefined,
  totalSeconds: number,
): ConceptTextPhase[] {
  const saeubern = (t: string) =>
    t.replace(/[ \t]+/g, " ").replace(/ ?\n ?/g, "\n").trim();

  let phasen = (raw ?? [])
    .map((p) => {
      // Fremdmaterial nur uebernehmen, wenn ein sinnvolles Fenster mitkommt:
      // Ende nach Anfang. Sonst gilt die Phase als eigene Aufnahme.
      const start = Math.max(0, Math.round(p.refStartMs ?? 0));
      const ende = Math.round(p.refEndMs ?? 0);
      const fremd = p.useReference === true && ende > start;
      return {
        text: saeubern(p.text ?? ""),
        seconds: Math.max(MIN_PHASE_SECONDS, p.seconds ?? 0),
        role:
          p.role === "setup" || p.role === "payoff" || p.role === "plain"
            ? p.role
            : ("plain" as const),
        sceneHint: (p.sceneHint ?? "").trim(),
        useReference: fremd,
        ...(fremd ? { refStartMs: start, refEndMs: ende } : {}),
      };
    })
    // Eine Phase ohne Text bleibt erhalten, wenn sie etwas anderes traegt: einen
    // uebernommenen Ausschnitt oder einen Szenenhinweis. Videos ganz ohne Text
    // sind erlaubt - dort besteht das Konzept nur aus solchen Phasen.
    .filter((p) => p.text.length > 0 || p.useReference || p.sceneHint.length > 0);

  // Kam gar keine Liste, aber ein Text: als einzige Phase behandeln. So
  // verhalten sich ältere Antworten wie bisher.
  if (!phasen.length && hookText?.trim()) {
    phasen = [
      { text: saeubern(hookText), seconds: totalSeconds, role: "plain", sceneHint: "", useReference: false },
    ];
  }

  // Gar nichts (kein Text, keine Phasen): trotzdem ein gueltiges Konzept - eine
  // textlose Phase ueber die ganze Laenge, die Clips kommen aus der Regieanweisung.
  if (!phasen.length) {
    phasen = [{ text: "", seconds: totalSeconds, role: "plain", sceneHint: "", useReference: false }];
  }

  if (phasen.length === 1) phasen[0].role = "plain";
  else {
    // Bei mehreren Phasen ist die erste der Aufbau und die letzte die Pointe,
    // egal wie das Modell sie benannt hat.
    phasen[0].role = "setup";
    phasen[phasen.length - 1].role = "payoff";
  }

  return phasen;
}

/** Rollen aus der Reihenfolge: erste Phase Aufbau, letzte Pointe. */
function rollenSetzen(phasen: ConceptTextPhase[]): void {
  if (phasen.length === 1) phasen[0].role = "plain";
  else if (phasen.length > 1) {
    phasen[0].role = "setup";
    phasen[phasen.length - 1].role = "payoff";
    for (let i = 1; i < phasen.length - 1; i++) phasen[i].role = "plain";
  }
}

function alsEigene(p: ConceptTextPhase): ConceptTextPhase {
  const { refStartMs: _a, refEndMs: _b, ...rest } = p;
  return { ...rest, useReference: false };
}

/**
 * Stellt sicher, dass nach dem übernommenen Teil noch eigenes Material folgt.
 *
 * Ein Konzept mit Fremdmaterial bedeutet "Anfang aus der Vorlage, danach
 * eigene Clips". Sind ALLE Phasen als Vorlage markiert, würde der Edit eine
 * 1:1-Kopie des Referenzvideos - genau das ist einmal passiert. Dann bleibt nur
 * die erste Phase Fremdmaterial, die übrigen werden eigene. Mit nur einer
 * Phase gibt es nichts zu retten: sie wird eigene Aufnahme.
 */
export function sichereEigenenTeil(phasen: ConceptTextPhase[]): {
  phasen: ConceptTextPhase[];
  korrigiert: boolean;
} {
  const fremd = (p: ConceptTextPhase) =>
    p.useReference === true &&
    typeof p.refStartMs === "number" &&
    typeof p.refEndMs === "number" &&
    p.refEndMs > p.refStartMs;
  if (!phasen.length || !phasen.every(fremd)) return { phasen, korrigiert: false };

  const neu =
    phasen.length === 1
      ? [alsEigene(phasen[0])]
      : phasen.map((p, i) => (i === 0 ? p : alsEigene(p)));
  rollenSetzen(neu);
  return { phasen: neu, korrigiert: true };
}

const MIN_EIGENER_TEIL_MS = 1500;

/**
 * Begrenzt den übernommenen Teil auf einen Umschlagpunkt und garantiert einen
 * eigenen Teil danach.
 *
 * Deterministisch statt auf das Modell zu vertrauen: bei bestätigter Übernahme
 * stand früher als Rückfall "erste Phase = Fremdmaterial" - bei einem Video
 * mit EINEM durchgehenden Text ist die erste Phase aber das ganze Video, und
 * der Edit bestand nur noch aus der Vorlage. Jetzt gilt der vom Modell
 * genannte Umschlagpunkt; fehlt er, das Ende der ersten Phase, und bei nur
 * einer Phase die Hälfte des Videos (als Schätzung vermerkt).
 */
export function uebernahmeBegrenzen(
  phasen: ConceptTextPhase[],
  totalSeconds: number,
  umschlagMs: number | undefined,
  bestaetigt: boolean,
): { phasen: ConceptTextPhase[]; hinweis: string | null } {
  const gesamtMs = Math.round(totalSeconds * 1000);
  const hatFremd = phasen.some((p) => p.useReference);
  if (!phasen.length || (!bestaetigt && !hatFremd)) return { phasen, hinweis: null };

  // Ohne Bestätigung gilt die Einschätzung des Modells; nur der Fall "alles
  // Vorlage" wird abgefangen.
  if (!bestaetigt) {
    const r = sichereEigenenTeil(phasen);
    return {
      phasen: r.phasen,
      hinweis: r.korrigiert
        ? "Die Analyse hielt das ganze Video für Fremdmaterial - übernommen wird nur der erste Teil, der Rest sind eigene Clips."
        : null,
    };
  }

  const erste = Math.round(phasen[0].seconds * 1000);
  const dauer = phasen.map((p) => Math.round(p.seconds * 1000));
  const summeMs = dauer.reduce((a, b) => a + b, 0);

  let grenze: number | null = null;
  let geschaetzt = false;
  if (
    typeof umschlagMs === "number" &&
    umschlagMs >= 1000 &&
    umschlagMs <= gesamtMs - MIN_EIGENER_TEIL_MS
  ) {
    grenze = Math.round(umschlagMs);
  } else if (phasen.length > 1) {
    // Ohne genannten Umschlagpunkt: Ende der letzten markierten Phase, sofern
    // danach noch eine eigene folgt; sonst Ende der ersten Phase.
    let letzteMarkiert = -1;
    phasen.forEach((p, i) => {
      if (p.useReference) letzteMarkiert = i;
    });
    const bis =
      letzteMarkiert >= 0 && letzteMarkiert < phasen.length - 1 ? letzteMarkiert : 0;
    grenze = dauer.slice(0, bis + 1).reduce((a, b) => a + b, 0) || erste;
  } else {
    grenze = Math.round(gesamtMs / 2);
    geschaetzt = true;
  }
  // Unbrauchbar nah am Ende oder am Anfang: auf die Hälfte zurück.
  if (grenze < 1000 || grenze > gesamtMs - MIN_EIGENER_TEIL_MS) {
    grenze = Math.round(gesamtMs / 2);
    geschaetzt = true;
  }

  const ergebnis: ConceptTextPhase[] = [];
  let t = 0;
  for (let i = 0; i < phasen.length; i++) {
    const p = phasen[i];
    const start = t;
    const ende = t + dauer[i];
    t = ende;
    if (ende <= grenze + 300) {
      ergebnis.push({
        ...p,
        useReference: true,
        refStartMs: start,
        refEndMs: Math.min(ende, grenze),
      });
    } else if (start >= grenze - 300) {
      ergebnis.push(alsEigene(p));
    } else {
      // Die Phase überspannt den Umschlagpunkt: vorn Vorlage, hinten eigen.
      ergebnis.push({
        ...p,
        seconds: Math.max(MIN_PHASE_SECONDS, (grenze - start) / 1000),
        useReference: true,
        refStartMs: start,
        refEndMs: grenze,
      });
      ergebnis.push(
        alsEigene({
          ...p,
          seconds: Math.max(MIN_PHASE_SECONDS, (ende - grenze) / 1000),
        }),
      );
    }
  }

  if (!ergebnis.some((p) => !p.useReference)) {
    const letzte = ergebnis[ergebnis.length - 1];
    ergebnis.push(
      alsEigene({
        ...letzte,
        seconds: Math.max(MIN_PHASE_SECONDS, (Math.max(gesamtMs, summeMs) - grenze) / 1000),
      }),
    );
  }

  rollenSetzen(ergebnis);
  const sek = (grenze / 1000).toFixed(1);
  return {
    phasen: ergebnis,
    hinweis:
      `Übernommen wird der Anfang bis ${sek}s, danach folgen eigene Clips` +
      (geschaetzt
        ? " - der Umschlagpunkt ist GESCHÄTZT, bitte im Bearbeiten-Formular prüfen."
        : "."),
  };
}

export interface ConceptAnalysis {
  title: string;
  hookText: string;
  textPhases: ConceptTextPhase[];
  textStyle: "banner" | "reference";
  clipCount: number;
  totalSeconds: number;
  secondsPerScene: number;
  theme: string;
  notes: string;
}

/**
 * Wertet ein fremdes Video als Gestaltungsvorlage aus: welcher Text steht
 * darin, wie ist er gesetzt, aus wie vielen Einstellungen besteht es.
 *
 * Die erhoehte Abtastrate ist auch hier noetig - bei schnellen Schnittfolgen
 * werden sonst Einstellungen uebersehen und die Anzahl faellt zu niedrig aus.
 */
export async function analyzeConcept(
  buffer: Buffer,
  mimeType: string,
  track: Track = "promo",
  // Der Nutzer hat beim Hochladen bestätigt, dass der ERSTE Teil des Videos 1:1
  // aus der Vorlage übernommen werden soll. Dann muss die Analyse nicht mehr
  // entscheiden OB, sondern nur noch WO dieser erste Teil endet.
  takeoverFirst = false,
): Promise<ConceptAnalysis> {
  const ai = client();
  const uploaded = await uploadForAnalysis(ai, buffer, mimeType);

  // Bei Promo-Konzepten wird der Hook-Text sinngemaess ins Deutsche uebersetzt,
  // damit spaeter erzeugte Videos auf Deutsch posten koennen. Bei allen anderen
  // Sparten bleibt der Text wortwoertlich im Original - dort ist die Vorlage
  // an sich das Interessante, nicht die Sprache.
  const textRegel =
    postetAufDeutsch(track)
      ? `Antworte auf Deutsch. Beim hookText und den textPhases: nimm sinngemaess ins Deutsche - Kernaussage, Ton und Rhythmus des Originals sollen erhalten bleiben, aber der Wortlaut soll Deutsch sein. Zeilenumbrueche des Originals mit \\n uebernehmen.`
      : `Antworte auf Deutsch, ausser bei hookText - der bleibt wortwoertlich im Original.`;

  // Wenn der Nutzer die Übernahme bestätigt hat, geht es nicht mehr um das OB,
  // sondern nur noch um das WO: bis zu welchem Zeitpunkt reicht der übernommene
  // erste Teil. Das steht bewusst ganz oben und sehr bestimmt, damit das Modell
  // die Phase(n) dieses ersten Teils zuverlässig mit useReference markiert.
  const uebernahmeRegel = takeoverFirst
    ? `\n\nWICHTIG - FREMDMATERIAL: Der Nutzer hat bestätigt, dass der ERSTE Teil dieses Videos ein Ausschnitt ist, der 1:1 aus der Vorlage übernommen wird (z.B. ein Meme oder eine bestimmte Aufnahme, die der Text beschreibt). Deine Aufgabe ist NICHT zu entscheiden, ob übernommen wird - das steht fest -, sondern nur, WO dieser erste Teil endet: der Umschlagpunkt, ab dem eigenes Bildmaterial sinnvoll wird (meist der erste Text-/Szenenwechsel). Markiere ALLE Phasen von Videobeginn bis zu diesem Umschlagpunkt mit useReference=true und setze refStartMs (meist 0) und refEndMs auf Anfang und Ende dieses ersten Ausschnitts in Millisekunden. Die Phasen NACH dem Umschlagpunkt bleiben useReference=false (dort kommen eigene Clips). Nenne den Umschlagpunkt zusätzlich im Feld uebernahmeEndeMs (Millisekunden ab Videobeginn). ACHTUNG: Das Video besteht NIE komplett aus Fremdmaterial - nach dem Umschlagpunkt folgt immer ein Teil mit eigenem Material, uebernahmeEndeMs liegt also klar VOR dem Videoende. Bei Vergleichen (z.B. zwei Lebenswege nebeneinander) ist der übernommene Teil nur der einleitende Vergleich, nicht das gesamte Video. Hat das Video nur EINEN durchgehenden Text, teile ihn trotzdem in zwei Phasen: die erste bis zum Umschlagpunkt, die zweite danach.`
    : "";

  // Reels-Sparten (alle ausser Promo und Clothing): theme und sceneHint
  // beschreiben das EIGENE Material - und das ist immer Parkour.
  const grundSparte = basisSparte(track);
  const eigenesMaterial = grundSparte !== "promo" && grundSparte !== "clothing" && grundSparte !== "interaktion";
  const materialRegel = eigenesMaterial
    ? `\n\n${EIGENES_MATERIAL_REGEL} Fuer dich heisst das: Zeigt die Vorlage etwas anderes (z. B. Kajak-Clips), dann beschreibe in theme und in jedem sceneHint, was NACH der Vorlage aus UNSEREM Material kommen soll - zum Beispiel "krasse Parkour-Spruenge" oder "fette Saltos und Stunts" - und schreibe dort nie die fremde Sportart. Bei einer Phase mit useReference=true schreibe als sceneHint nur "Ausschnitt der Vorlage".`
    : "";

  // Ein Video ganz ohne eingeblendeten Text ist voellig in Ordnung.
  const ohneTextRegel =
    "\n\nKEIN TEXT IM VIDEO IST ERLAUBT: Viele Vorlagen haben gar keinen eingeblendeten Text, zum Beispiel erst ein Clip, danach andere Aufnahmen. Dann lege trotzdem Phasen an - mit leerem text (\"\") und sinnvollen Abschnitten (z. B. erst der Clip der Vorlage, danach der Rest), mit sceneHint, seconds und useReference. Erfinde niemals einen Text, und lass die Liste nicht leer.";

  try {
    const response = await ai.models.generateContent({
      model: MODEL,
      contents: [
        {
          role: "user",
          parts: [
            {
              fileData: { fileUri: uploaded.uri!, mimeType: uploaded.mimeType ?? mimeType },
              videoMetadata: { fps: ANALYSIS_FPS },
            },
            {
              text: `Du wertest ein fremdes Werbevideo als Gestaltungsvorlage aus. ${textRegel}${uebernahmeRegel}${materialRegel}${ohneTextRegel}

title: eine kurze Bezeichnung, an der man das Konzept wiedererkennt (3-6 Woerter).

textPhases: die eingeblendeten Texte in ihrer Reihenfolge. WICHTIG: viele dieser Videos zeigen nacheinander MEHRERE verschiedene Texte, und erst die Abfolge ergibt den Sinn - etwa erst ein unterstellter Vorwurf in Anfuehrungszeichen, dann die Antwort darauf. Schau das ganze Video an und lege fuer JEDEN Textwechsel eine eigene Phase an. Wechselt der Text nie, ist es genau eine Phase. Fuer jede Phase:
  - text: ${postetAufDeutsch(track) ? "der Wortlaut sinngemaess ins Deutsche uebersetzt (Ton, Rhythmus und Punchline erhalten), mit Zeilenumbruechen des Originals als \\n." : "der Wortlaut wortwoertlich, mit den Zeilenumbruechen des Originals als \\n. Aendere nichts daran, auch keine Tippfehler und keine Anfuehrungszeichen."}
  - seconds: wie lange dieser Text zu sehen ist.
  - role: "setup" fuer den Aufbau (die Behauptung, die Frage, der Vorwurf), "payoff" fuer die Antwort oder Pointe, "plain" wenn es nur einen durchgehenden Text gibt.
  - sceneHint: was waehrend dieses Textes im Bild zu sehen ist, in wenigen Worten und auf Deutsch - zum Beispiel "ruhig am Wasser stehend, kein Trick" oder "Gesicht spricht in die Kamera" oder "schnelle Montage von Backflips". Das ist wichtig: danach wird spaeter das eigene Bildmaterial ausgesucht.
  - useReference: true NUR, wenn der Bildinhalt dieser Phase zwingend 1:1 aus dem Original uebernommen werden muss, weil der Witz oder Sinn genau an diesen konkreten Aufnahmen haengt und sich nicht durch eigenes Material ersetzen laesst - ein Meme, ein bekannter Filmausschnitt, oder genau die Aufnahme, die der Text beschreibt (etwa "One Ball" ueber Aufnahmen einer bestimmten Ballsportart, waehrend erst danach eigene Clips folgen). Im Normalfall false: eine Phase, deren Aussage sich mit eigenem Material nachstellen laesst, braucht KEIN Fremdmaterial. Sei zurueckhaltend, setze true nur im klaren Fall.
  - refStartMs, refEndMs: nur wenn useReference true ist - Anfang und Ende genau dieses zu uebernehmenden Ausschnitts im Video, in Millisekunden ab Videobeginn. Sonst 0.
Zeitabschnitte am Ende ohne Text (Abspann, Logo, Handle) gehoeren NICHT in die Liste - es sei denn, das Video hat insgesamt gar keinen Text (siehe oben).

hookText: der text-Wert der ersten Phase (unveraendert uebernommen).

textStyle: "banner", wenn es ein kurzer Satz in grosser Schrift ist (bis etwa 80 Zeichen, hoechstens drei Zeilen). "reference", wenn es laengerer Fliesstext ueber mehrere Zeilen ist.

clipCount: aus wie vielen verschiedenen Einstellungen besteht das Video? Zaehle die harten Schnitte, nicht Kamerabewegungen innerhalb einer Einstellung.

totalSeconds: Gesamtlaenge in Sekunden.

secondsPerScene: durchschnittliche Laenge einer Einstellung in Sekunden.

theme: worum geht es inhaltlich, in wenigen Stichworten (z.B. "Parkour, Stadt, Sprung").

notes: kurze Beobachtungen zur Gestaltung - Schriftart-Eindruck, Farben, Kontur, Position des Textes, Besonderheiten. Zwei bis drei Saetze.`,
            },
          ],
        },
      ],
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            hookText: { type: Type.STRING },
            textPhases: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  text: { type: Type.STRING },
                  seconds: { type: Type.NUMBER },
                  role: { type: Type.STRING },
                  sceneHint: { type: Type.STRING },
                  useReference: { type: Type.BOOLEAN },
                  refStartMs: { type: Type.NUMBER },
                  refEndMs: { type: Type.NUMBER },
                },
                required: ["text", "seconds", "role", "sceneHint"],
              },
            },
            textStyle: { type: Type.STRING },
            uebernahmeEndeMs: { type: Type.NUMBER },
            clipCount: { type: Type.INTEGER },
            totalSeconds: { type: Type.NUMBER },
            secondsPerScene: { type: Type.NUMBER },
            theme: { type: Type.STRING },
            notes: { type: Type.STRING },
          },
          required: ["title", "hookText", "textStyle", "clipCount", "totalSeconds", "secondsPerScene", "theme", "notes"],
        },
      },
    });

    const raw = JSON.parse(response.text ?? "{}") as Partial<ConceptAnalysis>;
    const clipCount = Math.min(12, Math.max(1, Math.round(raw.clipCount ?? 4)));
    const totalSeconds = Math.max(1, raw.totalSeconds ?? 10);

    const roh2 = raw as Partial<ConceptAnalysis> & { uebernahmeEndeMs?: number };
    const korrigiert = korrigierePhasen(raw.textPhases, raw.hookText, totalSeconds);

    // Übernommener Teil: auf den Umschlagpunkt begrenzen und einen eigenen Teil
    // danach garantieren (siehe uebernahmeBegrenzen).
    const begrenzt = uebernahmeBegrenzen(
      korrigiert,
      Math.max(1, raw.totalSeconds ?? 10),
      typeof roh2.uebernahmeEndeMs === "number" ? roh2.uebernahmeEndeMs : undefined,
      takeoverFirst,
    );
    const textPhases = begrenzt.phasen;

    return {
      title: raw.title?.trim() || "Unbenanntes Konzept",
      hookText: textPhases[0]?.text ?? "",
      textPhases,
      textStyle: raw.textStyle === "banner" ? "banner" : "reference",
      clipCount,
      totalSeconds: Math.round(totalSeconds * 10) / 10,
      // Lieber selbst rechnen als der Modellangabe vertrauen - die beiden
      // Werte widersprachen sich in Versuchen gelegentlich.
      secondsPerScene: Math.round((totalSeconds / clipCount) * 10) / 10,
      theme: raw.theme?.trim() || "",
      notes: [raw.notes?.trim(), begrenzt.hinweis].filter(Boolean).join(" "),
    };
  } finally {
    await ai.files.delete({ name: uploaded.name! }).catch(() => {});
  }
}
