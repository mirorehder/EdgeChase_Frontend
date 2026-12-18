import { ziehe } from "./clipRotation";

/**
 * Die Regeln der Sound-Wahl - reine Funktionen ohne Datenbank und ohne Netz,
 * damit sich jede Regel einzeln prüfen lässt.
 *
 * Das Ziel: Sounds, die aggressiv und pushend sind, zum Video passen, frisch
 * wirken und nicht ständig wiederkehren.
 */

export interface SoundKandidat {
  audioId: string;
  titel: string;
  kuenstler: string | null;
  dauerMs: number;
  alterTage: number | null;
  druck: number | null;
  startStaerke: number | null;
  saisonal: boolean;
  tauglich: boolean | null;
  vibeTags: string[];
  vibeBeschreibung: string | null;
  bewertet: boolean;
  /** Platz in der Trend-Liste (1 = vorne); null = nicht aus der Trend-Liste. */
  trendRang: number | null;
  /** Dein Urteil: "gut", "schlecht" oder null. */
  urteil: string | null;
  /** Gehoert zu einem aktuell viralen Lied ("Titel - Kuenstler"). */
  viralLied: string | null;
}

/** Ein Sound länger als das hier ist für Reels unhandlich. */
export const MAX_SOUND_MS = 75_000;

/** Mindesthaerte: darunter ist ein Sound zu weich fuer die Reels dieser Generatoren. */
export const MIN_DRUCK = 0.5;
export const MIN_START = 0.5;

/** Wie viele der letzten Posts einer Sparte ihren Sound nicht wiederholen dürfen. */
export const WARTE_POSTS = 10;
/** ... und mindestens so viele Tage. Es gilt das Strengere von beiden. */
export const WARTE_TAGE = 21;

/**
 * Das Alter aus der Katalog-Adresse (download_url). Instagram trägt es base64-
 * kodiert im Parameter "efg" ein ("asset_age_days"). Fehlt es: null.
 */
export function alterAusDownloadUrl(url: string | null | undefined): number | null {
  if (!url) return null;
  try {
    const efg = new URL(url).searchParams.get("efg");
    if (!efg) return null;
    const json = JSON.parse(Buffer.from(efg, "base64").toString("utf8")) as {
      asset_age_days?: unknown;
    };
    const tage = Number(json.asset_age_days);
    return Number.isFinite(tage) && tage >= 0 ? Math.round(tage) : null;
  } catch {
    return null;
  }
}

/** Je frischer, desto höher. Unbekanntes Alter zählt als mittel. */
export function frischeWert(alterTage: number | null): number {
  if (alterTage == null) return 0.5;
  if (alterTage <= 240) return 1;
  if (alterTage <= 400) return 0.65;
  if (alterTage <= 700) return 0.35;
  return 0.15;
}

/**
 * Darf der Sound grundsätzlich an dieses Video?
 *
 * Die Dauer muss das Video abdecken - ein kürzerer Sound endet mitten im Reel
 * und der Rest läuft stumm.
 */
export function istGeeignet(k: SoundKandidat, videoMs: number): boolean {
  if (k.urteil === "schlecht") return false;
  if (k.tauglich === false) return false;
  if (k.saisonal) return false;
  if (k.dauerMs > MAX_SOUND_MS) return false;
  if (k.dauerMs < videoMs) return false;
  return true;
}

/**
 * Wie bekannt ein Sound wirkt: vorne in der Trend-Liste = bekannt; gehoert er
 * zu einem aktuell viralen Lied, gilt er ebenfalls als bekannt. Alles andere
 * (z. B. blosse Stichwortsuche) gilt als kaum bekannt.
 */
export function bekanntWert(trendRang: number | null, viralLied: string | null = null): number {
  const ausTrend = trendRang == null ? 0.15 : Math.max(0.2, 1 - (trendRang - 1) / 30);
  return viralLied ? Math.max(ausTrend, 0.85) : ausTrend;
}

/** Vereinheitlicht einen Titel zum Vergleichen: Kleinbuchstaben, nur Buchstaben und Ziffern. */
export function normalisiereTitel(t: string): string {
  return t
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Gehoert ein Katalog-Sound zu diesem Lied?
 *
 *  - Der Liedtitel muss (wortweise) im Titel des Sounds vorkommen, mindestens 4 Zeichen.
 *  - Steht er am ANFANG des Sound-Titels ("Without a Warning - The Weeknd"), genuegt
 *    ein Titel ab 10 Zeichen.
 *  - Steht er irgendwo mittendrin ("Abonne toi pour d'hallucinations"), muss der
 *    Titel mindestens 18 Zeichen lang sein.
 *  - Kuerzere Titel brauchen zusaetzlich den Kuenstler (ein Wort davon) im Sound-
 *    Titel oder im Creator-Namen. Sonst gaebe es zu viele Zufallstreffer
 *    ("Aces", "Divine", "On Your Own").
 */
export function passtZumLied(
  soundTitel: string,
  liedTitel: string,
  kuenstler?: string,
  creator?: string,
): boolean {
  const lied = normalisiereTitel(liedTitel);
  if (lied.length < 4) return false;
  const titel = normalisiereTitel(soundTitel);
  if (!` ${titel} `.includes(` ${lied} `)) return false;

  const amAnfang = titel === lied || titel.startsWith(`${lied} `);
  if (amAnfang ? lied.length >= 10 : lied.length >= 18) return true;

  const woerter = normalisiereTitel(kuenstler ?? "")
    .split(" ")
    .filter((w) => w.length >= 3);
  if (woerter.length === 0) return false;
  const feld = ` ${titel} ${normalisiereTitel(creator ?? "")} `;
  return woerter.some((w) => feld.includes(w));
}

// ---------------------------------------------------------------------------
// Dasselbe Lied in anderer Fassung
//
// Die Sperrfrist galt je Sound-ID. Von einem Lied gibt es aber mehrere Fassungen
// ("Raging Wolf", "Raging Wolf (Slowed)", "Raging Wolf-Instrumental"), und jede
// ist eine eigene ID - so kam dasselbe Lied nach wenigen Tagen unter anderem
// Namen zurueck. Hier wird erkannt, was dasselbe Lied ist.
// ---------------------------------------------------------------------------

/** Zusaetze, die nur eine Fassung kennzeichnen und nicht das Lied selbst. */
const FASSUNG_WOERTER = new Set([
  "slowed", "instrumental", "sped", "up", "remix", "mix", "edit", "version", "reverb",
  "reverbed", "extended", "radio", "official", "audio", "lyrics", "clean", "explicit",
  "remastered", "bass", "boosted", "nightcore", "prod", "feat", "ft", "x",
]);

/** Die Woerter, die das Lied ausmachen: ohne Klammern, ohne Fassungs-Zusaetze. */
export function liedWoerter(titel: string): string[] {
  const ohneKlammern = titel.replace(/[(\[][^)\]]*[)\]]/g, " ");
  return normalisiereTitel(ohneKlammern)
    .split(" ")
    .filter((w) => w && !FASSUNG_WOERTER.has(w));
}

/**
 * Ob zwei Sounds dasselbe Lied sind - nur eine andere Fassung.
 *
 * Gleich ist es, wenn dieselbe virale Vorlage dahintersteht, wenn die
 * Titelwoerter des einen im anderen vollstaendig enthalten sind ("IGOR'S THEME"
 * in "Tyler the Creator // IGOR'S THEME"), oder wenn beide mit denselben zwei
 * Woertern beginnen ("Lala Miyagi - ..." in mehreren Mixen). "Original-Audio"
 * zaehlt nie als dasselbe Lied: dahinter stecken verschiedene Ersteller.
 */
export function gleichesLied(
  a: Pick<SoundKandidat, "audioId" | "titel" | "viralLied">,
  b: Pick<SoundKandidat, "audioId" | "titel" | "viralLied">,
): boolean {
  if (a.audioId === b.audioId) return true;
  if (a.viralLied && b.viralLied && a.viralLied === b.viralLied) return true;
  if (/^original/i.test(a.titel.trim()) || /^original/i.test(b.titel.trim())) return false;

  const wa = liedWoerter(a.titel);
  const wb = liedWoerter(b.titel);
  if (wa.length < 2 || wb.length < 2) return false;

  const enthalten = (klein: string[], gross: string[]) => klein.every((w) => gross.includes(w));
  if (enthalten(wa, wb) || enthalten(wb, wa)) return true;
  return wa[0] === wb[0] && wa[1] === wb[1];
}

/**
 * Grundwert eines Kandidaten (0..1) ohne Rücksicht auf das einzelne Video:
 * treibend, stark am Anfang, bekannt, frisch - und dein "gut" zählt extra.
 * Der Zufall verhindert, dass immer derselbe Sound oben steht.
 */
export function grundWert(k: SoundKandidat, zufall: number): number {
  const druck = k.druck ?? 0.35;
  const start = k.startStaerke ?? 0.35;
  const wert =
    druck * 0.35 +
    start * 0.15 +
    bekanntWert(k.trendRang, k.viralLied) * 0.2 +
    frischeWert(k.alterTage) * 0.15 +
    zufall * 0.1;
  return k.urteil === "gut" ? wert + 0.3 : wert;
}

/**
 * Ordnet die Kandidaten fuer ein Video - ausgelost, nicht sortiert.
 *
 * Vorher stand ganz oben, wer den hoechsten Grundwert hatte (der Zufall zaehlte
 * 10 %), und das Modell suchte aus den besten sechs. Es waren deshalb Tag fuer
 * Tag dieselben sechs, ein Pool von 26 Sounds wirkte wie sechs. Jetzt wird
 * gewichtet gezogen: ein hoher Grundwert (druckvoll, bekannt, frisch, dein
 * "gut") erhoeht die Chance, garantiert aber nichts. Die Reihenfolge der
 * Rueckgabe ist die Ziehungsreihenfolge - die ersten sechs sind die Auswahl, der
 * Rest dient als Ersatz, wenn Instagram einen Sound ablehnt.
 *
 * Gesperrt ist, was in der Wartezeit liegt - und jede andere Fassung desselben
 * Liedes (gleichesLied). Ist danach nichts uebrig, werden nur die letzten drei
 * gesperrt, zuletzt nur der allerletzte: lieber ein frueherer Sound als keiner.
 *
 * verwendetMeta: Titel und Vorlage der gesperrten Sounds, damit andere Fassungen
 * erkannt werden - auch von Sounds, die selbst nicht mehr aktiv sind.
 */
export function rangliste(
  kandidaten: SoundKandidat[],
  videoMs: number,
  zuletztVerwendet: string[], // neueste zuerst
  zufall: () => number = Math.random,
  verwendetMeta: Pick<SoundKandidat, "audioId" | "titel" | "viralLied">[] = [],
): SoundKandidat[] {
  const geeignet = kandidaten.filter((k) => istGeeignet(k, videoMs));
  // Unbewertete Sounds nur, wenn es keine bewerteten gibt: ohne Bewertung
  // wissen wir nicht, ob sie aggressiv genug sind oder überhaupt etwas taugen.
  const bewertet = geeignet.filter((k) => k.bewertet);
  // Nur harte Sounds. Gibt es (noch) keinen, bleibt es bei den bewerteten - aber
  // ein chilliger Sound kommt nie vor einem harten dran, auch nicht wegen der
  // Wartezeit: dann wiederholt sich lieber ein harter.
  const stark = bewertet.filter(
    (k) => (k.druck ?? 0) >= MIN_DRUCK && (k.startStaerke ?? 0) >= MIN_START,
  );
  const basis = stark.length > 0 ? stark : bewertet.length > 0 ? bewertet : geeignet;

  const meta = new Map<string, Pick<SoundKandidat, "audioId" | "titel" | "viralLied">>();
  for (const k of kandidaten) meta.set(k.audioId, k);
  for (const m of verwendetMeta) meta.set(m.audioId, m);

  /** Frei: nicht in dieser Liste und keine andere Fassung eines Liedes daraus. */
  const freiVon = (ids: string[]) => {
    const gesperrt = ids.map((id) => meta.get(id)).filter((m): m is NonNullable<typeof m> => !!m);
    const idSet = new Set(ids);
    return basis.filter((k) => !idSet.has(k.audioId) && !gesperrt.some((m) => gleichesLied(k, m)));
  };

  let frei = freiVon(zuletztVerwendet);
  if (frei.length === 0) frei = freiVon(zuletztVerwendet.slice(0, 3));
  if (frei.length === 0) {
    // Auch das leer: nur den allerletzten Sound auslassen. Ein Wiederholer aus
    // der Bibliothek ist besser als ein schwacher Pool-Sound.
    frei = basis.filter((k) => k.audioId !== zuletztVerwendet[0]);
  }

  return ziehe(
    frei.map((k) => ({ wert: k, gewicht: Math.max(0.1, grundWert(k, 0.5) - 0.3) })),
    frei.length,
    zufall,
  );
}
