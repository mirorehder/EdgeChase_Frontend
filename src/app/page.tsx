import { prisma } from "@/lib/db";
import {
  CURRENT_ANALYSIS_VERSION,
  MIN_USABLE_ANALYSIS_VERSION,
  type ComposedScene,
} from "@/lib/pipeline";
import {
  basisSparte,
  bewertungsart,
  clipSparte,
  erlaubteTrackListe,
  type Track,
} from "@/lib/trackClient";
import { TriggerButtons } from "./TriggerButtons";
import { LiveActivity } from "./LiveActivity";
import { VideoChat } from "./VideoChat";
import { ClipLibrary } from "./ClipLibrary";
import { DailySettings } from "./DailySettings";
import { ConceptLibrary } from "./ConceptLibrary";
import { ViralSchedule } from "./ViralSchedule";
import { Sparten } from "./Sparten";
import { VideoGruppen, type VideoZeile } from "./VideoGruppen";
import { ausgabeOrdnerDerSparte, type AusgabeOrdnerStand } from "@/lib/ausgabeOrdner";
import {
  getPostZeitplan,
  postHistorie,
  letzteLaeufe,
  type PostZeitplanStand,
} from "@/lib/postAuto";
import { PostAutomatik } from "./PostAutomatik";
import {
  PostHistorie,
  type PostHistorieEintrag,
  type PostLaufEintrag,
} from "./PostHistorie";
import { SoundBibliothekStatus } from "./SoundBibliothekStatus";
import { SoundBibliothekListe, type SoundZeile } from "./SoundBibliothekListe";
import { bibliotheksStand } from "@/lib/soundBibliothek";
import { chFormatZeitstempel } from "@/lib/zeit";

export const dynamic = "force-dynamic";

interface TrackData {
  zeilen: VideoZeile[];
  fertig: number;
  total: number;
  analyzed: number;
  usable: number;
  ausgabeOrdner: { scheduled: AusgabeOrdnerStand | null; manual: AusgabeOrdnerStand | null };
  postZeitplan: PostZeitplanStand;
  postHistorie: PostHistorieEintrag[];
  postLaeufe: PostLaufEintrag[];
}

/** Alles, was eine Sparte für ihre Ansicht braucht - streng auf sie begrenzt. */
async function ladeSparte(track: Track): Promise<TrackData> {
  // Die Clip-Bibliothek der Sparte - bei den Interaktions-Reels die der Promo-Sparte.
  const clipTrack = clipSparte(track);
  const usableWhere =
    bewertungsart(track) === "krassheit"
      // Verwendbar heisst nicht "auf aktuellem Stand": nach einem Hochzaehlen
      // der Analyse-Version sind alle Clips veraltet, aber weiterhin
      // brauchbar. Die Zahl darunter zeigt den Stand der Neuanalyse.
      ? { track: clipTrack, analysisVersion: { gte: MIN_USABLE_ANALYSIS_VERSION }, stuntScore: { gte: 0.25 } }
      : { track: clipTrack, analysisVersion: { gte: MIN_USABLE_ANALYSIS_VERSION }, apparelScore: { gte: 0.5 } };

  const [jobs, total, analyzed, usable, clips, ausgabeOrdner, postZeitplan, historie, laeufe] =
    await Promise.all([
      prisma.promoVideo.findMany({ where: { track }, orderBy: { createdAt: "desc" }, take: 50 }),
      prisma.clip.count({ where: { track: clipTrack } }),
      prisma.clip.count({ where: { track: clipTrack, analysisVersion: CURRENT_ANALYSIS_VERSION } }),
      prisma.clip.count({ where: usableWhere }),
      prisma.clip.findMany({ where: { track: clipTrack }, select: { id: true, name: true } }),
      ausgabeOrdnerDerSparte(track),
      getPostZeitplan(track),
      postHistorie(track),
      letzteLaeufe(track),
    ]);

  const clipNameById = new Map(clips.map((c) => [c.id, c.name]));

  // Die Liste wird in einer Client-Komponente aufgeklappt, deshalb hier schon
  // auf einfache Werte herunterbrechen - Datumsobjekte und Prisma-Typen lassen
  // sich nicht hinüberreichen.
  const zeilen: VideoZeile[] = jobs.map((job) => ({
    id: job.id,
    createdAt: job.createdAt.toISOString(),
    status: job.status,
    attempts: job.attempts,
    origin: job.origin,
    hookText: job.hookText,
    fileTitle: job.fileTitle,
    requestedVia: job.requestedVia,
    driveUrl: job.driveUrl,
    driveFileName: job.driveFileName,
    lastError: job.lastError,
    // Für den Post-Knopf am Video: ob schon gepostet und ob eine öffentliche
    // Kopie existiert (ohne die kann Instagram das Video nicht laden).
    postedAt: job.postedAt ? job.postedAt.toISOString() : null,
    postedMediaId: job.postedMediaId,
    postError: job.postError,
    hasPublicCopy: !!job.publicUrl,
    autoPost: job.autoPost,
    altbestand: job.altbestand,
    scenes: (job.scenes as unknown as ComposedScene[]).map((s) => ({
      clipName: clipNameById.get(s.clipId) ?? "(gelöscht)",
      seconds: s.seconds,
    })),
  }));

  // Alles auf einfache, serialisierbare Werte herunterbrechen und die Zeiten
  // schon hier in Schweizer Zeit formatieren - die Anzeige ist eine
  // Server-Komponente und bekommt fertige Zeichenketten.
  const postHistorieEintraege: PostHistorieEintrag[] = historie.map((p) => ({
    id: p.id,
    zeit: p.postedAt ? chFormatZeitstempel(p.postedAt) : "",
    titel: p.fileTitle || p.hookText.split("\n")[0] || "(ohne Titel)",
    mediaId: p.postedMediaId,
    sound: p.postSoundTitle || p.postSoundAudioId || p.soundTitle || p.soundAudioId || null,
    herkunft: p.origin,
    driveUrl: p.driveUrl,
  }));

  const postLaufEintraege: PostLaufEintrag[] = laeufe.map((l) => ({
    id: l.id,
    zeit: chFormatZeitstempel(l.at),
    gepostet: l.gepostet,
    grund: l.grund,
    titel: l.videoTitel,
  }));

  return {
    zeilen,
    fertig: jobs.filter((j) => j.status === "done").length,
    total,
    analyzed,
    usable,
    ausgabeOrdner,
    postZeitplan,
    postHistorie: postHistorieEintraege,
    postLaeufe: postLaufEintraege,
  };
}

function Kennzahlen({ data, track }: { data: TrackData; track: Track }) {
  const nachKrassheit = bewertungsart(track) === "krassheit";
  return (
    <div className="stats-row">
      <div className="stat-card">
        <div className="value">{data.total}</div>
        <div className="label">Clips in der Bibliothek</div>
      </div>
      <div className="stat-card">
        <div className="value">{data.analyzed}</div>
        <div className="label">auf aktuellem Analysestand</div>
      </div>
      <div className="stat-card">
        <div className="value">{data.usable}</div>
        <div className="label">
          {nachKrassheit ? "mit erkanntem Trick" : "tauglich (Kleidung ≥ 0,5)"}
        </div>
      </div>
      <div className="stat-card">
        <div className="value">{data.fertig}</div>
        <div className="label">Videos erzeugt</div>
      </div>
    </div>
  );
}

/** Was oben in der Sparte steht - eine Zeile, die ihre Aufgabe beschreibt. */
const HINWEIS: Record<Track, string> = {
  promo:
    "Quelle: der Shooting-Ordner in Drive. Ausgewählt wird nach sichtbarer Kleidung, der Text " +
    "wirbt für die Rabattcode-Aktion. Läuft täglich von selbst.",
  viral:
    "Genommen werden immer die am höchsten bewerteten Tricks, nicht die am längsten nicht " +
    "verwendeten. Jede Einstellung zeigt den Moment von Absprung bis Landung, rund eine Sekunde " +
    "lang. Der Text stammt aus einem Konzept.",
  sports:
    "Wie die Doc Meiro Reels aufgebaut, nur aus eigenen Quellordnern: die krassesten Momente, " +
    "geschnitten von Absprung bis Landung, Text aus einem Konzept.",
  coaching:
    "Videos, die Coaching-Anfragen bringen (z. B. „Willst du das lernen? Schick mir eine DM“). " +
    "Clips und Quellordner kommen von Doc Meiro Reels - schon analysiert, nichts wird doppelt " +
    "ausgewertet. Texte und Regie schreibst du selbst als Konzept. Beim Posten ist der Ort immer Basel.",
  backflip:
    "Videos, die zur Backflip-Warteliste aufrufen („Kommentiere Backflip“). Eigene Clip-Bibliothek: " +
    "der Drive-Ordner „Backflip Footage“. Der Sound kommt aus demselben Pool wie bei Doc Meiro und " +
    "EdgeChase Sports. Texte und Regie schreibst du selbst als Konzept; ohne eigene Caption steht der " +
    "Aufruf unter dem Video. Die DM mit dem Link schickt der Gutschein-Automat. Beim Posten ist der Ort Basel.",
  serie:
    "Tägliche Serien mit Zähler, z. B. „Day {n} of posting until Red Bull contacts me“. Jedes " +
    "Konzept ist eine Serie: der Text trägt {n}, und die Zahl steigt mit jedem Video um 1. Erzeugen " +
    "und Posten ist hier ein einziger Ablauf - sobald das Video fertig gerendert ist, geht es raus.",
  interaktion:
    "Reels mit einem Aufruf zum Mitmachen: folgen, zwei Leute markieren, das Video schicken - dafür " +
    "gibt es einen Rabattcode (25 %, einen Tag gültig). Die Clips kommen aus der Promo-Sparte (gleiches Material), der Text ist der Aufruf. " +
    "Den Ablauf nach dem Posten (Video registrieren, Folgen prüfen, Code per DM) betreibt der Gutschein-Automat.",
  clothing:
    "Hier zählt, wie gut die Kleidung zu sehen ist - nicht der Trick. Geschnitten wird auf den " +
    "besten Ausschnitt jedes Clips, der Text stammt aus einem Konzept oder aus dem Dialog.",
  promo_de:
    "Die deutsche Fassung der Werbevideos (Zielmarkt DACH): eigene Texte auf Deutsch, die du selbst " +
    "schreibst, deutsche Bildunterschrift und Hashtags, Ortstag Basel. Dieselben Clips wie die " +
    "englische Fassung. Eigener Zeitplan - Deutsch und Englisch lassen sich einzeln ein- und ausschalten.",
  interaktion_de:
    "Die deutsche Fassung der Interaktions-Reels: Aufruf zum Mitmachen auf Deutsch (Text und Caption " +
    "schreibst du im Konzept selbst), Ortstag Basel. Dieselben Clips wie die englische Fassung, eigener " +
    "Zeitplan - einzeln ein- und ausschaltbar.",
};

export default async function DashboardPage() {
  // Nur die Sparten dieses Deployments (GENERATOR_TRACKS) - so ist dieselbe
  // Code-Basis z.B. als eigene Doc-Meiro-App betreibbar.
  const spartenListe = erlaubteTrackListe();
  const [sparten, soundStand] = await Promise.all([
    Promise.all(spartenListe.map((s) => ladeSparte(s.key))),
    bibliotheksStand().catch(() => null),
  ]);
  const soundRows = await prisma.soundBibliothek
    .findMany({
      orderBy: [{ status: "asc" }, { urteil: "asc" }, { druck: "desc" }],
      take: 60,
    })
    .catch(() => []);
  const verwendet = await prisma.promoVideo
    .findMany({
      where: { postedAt: { not: null }, postSoundAudioId: { in: soundRows.map((r) => r.audioId) } },
      orderBy: { postedAt: "desc" },
      select: { postSoundAudioId: true, postedAt: true },
    })
    .catch(() => []);
  const zuletzt = new Map<string, string>();
  for (const v of verwendet) {
    if (v.postSoundAudioId && v.postedAt && !zuletzt.has(v.postSoundAudioId)) {
      zuletzt.set(v.postSoundAudioId, chFormatZeitstempel(v.postedAt));
    }
  }
  const soundZeilen: SoundZeile[] = soundRows.map((r) => ({
    audioId: r.audioId,
    titel: r.titel,
    kuenstler: r.kuenstler,
    sekunden: Math.round(r.dauerMs / 1000),
    alterTage: r.alterTage,
    status: r.status,
    druck: r.druck,
    startStaerke: r.startStaerke,
    tauglich: r.tauglich,
    saisonal: r.saisonal,
    tags: r.vibeTags,
    beschreibung: r.vibeBeschreibung,
    zuletztGepostet: zuletzt.get(r.audioId) ?? null,
    trendRang: r.trendRang,
    urteil: r.urteil,
    viralLied: r.viralLied,
  }));
  const daten = Object.fromEntries(
    spartenListe.map((s, i) => [s.key, sparten[i]]),
  ) as Record<Track, TrackData>;

  const inhalte = Object.fromEntries(
    spartenListe.map((sparte) => {
      const track = sparte.key;
      const data = daten[track];
      return [
        track,
        <>
          <Kennzahlen data={data} track={track} />
          <p className="sparte-hinweis">{HINWEIS[track]}</p>

          <TriggerButtons track={track} />
          {/* Erstellen und Posten sind ein Ablauf: die Posting-Einstellungen sind ein
              Teil des Täglichen Laufs und stehen in dessen Abschnitt. */}
          {basisSparte(track) === "promo" ? (
            <DailySettings
              track={track}
              postEinstellungen={
                <PostAutomatik track={track} stand={data.postZeitplan} />
              }
            />
          ) : (
            <ViralSchedule
              track={track}
              postEinstellungen={
                <PostAutomatik track={track} stand={data.postZeitplan} />
              }
            />
          )}
          <PostHistorie
            track={track}
            posts={data.postHistorie}
            laeufe={data.postLaeufe}
          />
          {/* In jeder Sparte, aber dahinter stecken zwei Wege: die
              Kleider-Sparten waehlen die Clips schon im Dialog aus, die
              Reels-Sparten erst beim Zusammenstellen. Was der Nutzer tippt,
              sieht in beiden Faellen gleich aus. */}
          <VideoChat track={track} />
          <LiveActivity track={track} />
          <ConceptLibrary track={track} />
          {clipSparte(track) === track ? (
            <ClipLibrary track={track} />
          ) : (
            <p className="sparte-hinweis">
              Die Clips dieser Sparte kommen aus der Promo-Sparte (dasselbe Material, schon
              abgeglichen und analysiert). Neue Ordner und Clips verwaltest du dort.
            </p>
          )}

          <VideoGruppen zeilen={data.zeilen} track={track} ausgabeOrdner={data.ausgabeOrdner} />
        </>,
      ];
    }),
  ) as Record<Track, React.ReactNode>;

  return (
    <main>
      <h1>EdgeChase Video-Werkstatt</h1>
      <p className="subtitle">
        Getrennte Sparten - Werbevideos aus dem Shooting-Material und mehrere Reihen Reels, jede
        mit eigenem Zeitplan und eigenen Konzepten.
      </p>

      {soundStand && <SoundBibliothekStatus stand={soundStand} />}
      <SoundBibliothekListe sounds={soundZeilen} />

      <Sparten inhalte={inhalte} tracks={spartenListe} />
    </main>
  );
}
