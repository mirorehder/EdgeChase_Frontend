/**
 * Die Sparten des Werkzeugs - als reine Beschreibung, ohne Abhängigkeiten.
 *
 * Eigene Datei, weil die Oberfläche sie ebenfalls braucht: drive.ts zieht die
 * gesamte googleapis-Bibliothek nach sich und darf deshalb nicht in einer
 * Client-Komponente landen.
 *
 * Zum Schlüssel "viral": die Sparte heisst inzwischen "Doc Meiro Reels", der
 * Schlüssel in der Datenbank ist aber der alte geblieben. Ihn umzubenennen
 * hiesse, in fünf Tabellen Zeilen umzuschreiben - Clips, Videos, Konzepte,
 * Protokoll, Quellordner - für einen Namen, den ausser dem Code niemand sieht.
 * Das Verhältnis aus Nutzen und Risiko stimmt nicht. Was der Nutzer liest,
 * steht in TRACKS[].label.
 */
export type Track =
  | "promo"
  | "viral"
  | "sports"
  | "clothing"
  | "coaching"
  | "serie"
  | "backflip"
  | "interaktion"
  | "promo_de"
  | "interaktion_de";

/**
 * Wonach die Clips einer Sparte bewertet und ausgewählt werden.
 *
 * "kleidung" - wie gut die Kleidung zu sehen ist, und der beste Ausschnitt
 *              daraus. Für alles, was die Ware zeigen soll.
 * "krassheit" - wie spektakulär der Trick ist, geschnitten auf den Moment
 *              zwischen Absprung und Landung. Für die Reels.
 */
export type Bewertungsart = "kleidung" | "krassheit";

export interface TrackBeschreibung {
  key: Track;
  /**
   * Gesetzt bei einer Sprachvariante: die Sparte, deren deutsche Fassung das
   * hier ist ("promo_de" gehoert zu "promo"). Die Variante hat alles Eigene
   * (Einstellungen, Konzepte, Zeitplan, Posts), teilt aber Clips und Logik mit
   * ihrer Basis und erscheint in der Oberflaeche nicht als eigener Reiter,
   * sondern als Umschalter "English / Deutsch" innerhalb der Basis.
   */
  basis?: Track;
  /** Wie die Sparte in der Oberfläche heisst. */
  label: string;
  /**
   * Derselbe Name für die untere Leiste am Telefon. Dort steht je Sparte ein
   * Viertel der Bildschirmbreite zur Verfügung - "EdgeChase Clothing Reels"
   * bricht darin auf drei Zeilen um.
   */
  kurz: string;
  /** Eine Zeile darunter, damit die Reiter sich unterscheiden lassen. */
  untertitel: string;
  bewertung: Bewertungsart;
  /**
   * Baut die Sparte ihre Videos nach Konzepten (Referenzvideo hochladen,
   * Text daraus) oder nach den festen Vorgaben des Tageslaufs?
   */
  nachKonzept: boolean;
  /**
   * Lassen sich Konzepte aus einem Referenzvideo ableiten? Aus: die Konzepte
   * werden ausschliesslich von Hand geschrieben (Text und Regie selbst).
   */
  referenzUpload: boolean;
  /**
   * Schreibt der Nutzer die Instagram-Caption je Konzept selbst? Dann kommt sie
   * nie von der KI: fehlt sie, gilt der Hook-Text.
   */
  eigeneCaption: boolean;
  /**
   * Serien mit Tageszähler: das Konzept trägt einen Platzhalter {n} in Text und
   * Caption, der bei jedem Video um 1 hochgezählt wird.
   */
  zaehler: boolean;
  /**
   * Postet die Sparte ihre Videos immer direkt nach dem Rendern, ohne Schalter
   * "Direkt posten"? Alle anderen Sparten posten direkt, wenn dieser Schalter im
   * Täglichen Lauf an ist (siehe postenAktiv).
   */
  sofortPosten: boolean;
}

export const TRACK_LISTE: readonly TrackBeschreibung[] = [
  {
    key: "promo",
    kurz: "Promo",
    label: "Promo-Video-Generator",
    untertitel: "Werbevideos aus dem Shooting-Material",
    bewertung: "kleidung",
    nachKonzept: false,
    referenzUpload: true,
    eigeneCaption: false,
    zaehler: false,
    sofortPosten: false,
  },
  {
    key: "promo_de",
    basis: "promo",
    kurz: "Promo DE",
    label: "Promo-Video-Generator Deutsch",
    untertitel: "Werbevideos auf Deutsch (Ortstag Basel)",
    bewertung: "kleidung",
    nachKonzept: false,
    referenzUpload: true,
    eigeneCaption: false,
    zaehler: false,
    sofortPosten: false,
  },
  {
    key: "viral",
    kurz: "Doc Meiro",
    label: "Doc Meiro Reels",
    untertitel: "Parkour-Höhepunkte nach Konzept",
    bewertung: "krassheit",
    nachKonzept: true,
    referenzUpload: true,
    eigeneCaption: false,
    zaehler: false,
    sofortPosten: false,
  },
  {
    key: "sports",
    kurz: "Sports",
    label: "EdgeChase Sports Reels",
    untertitel: "Sport-Höhepunkte nach Konzept",
    bewertung: "krassheit",
    nachKonzept: true,
    referenzUpload: true,
    eigeneCaption: false,
    zaehler: false,
    sofortPosten: false,
  },
  {
    key: "clothing",
    kurz: "Clothing",
    label: "EdgeChase Clothing Reels",
    untertitel: "Die Kleidung in Bewegung, nach Konzept",
    bewertung: "kleidung",
    nachKonzept: true,
    referenzUpload: true,
    eigeneCaption: false,
    zaehler: false,
    sofortPosten: false,
  },
  {
    key: "coaching",
    kurz: "Coaching",
    label: "Coaching Videos",
    untertitel: "Videos, die Coaching-Anfragen bringen",
    bewertung: "krassheit",
    nachKonzept: true,
    referenzUpload: false,
    eigeneCaption: true,
    zaehler: false,
    sofortPosten: false,
  },
  {
    // Videos, die zur Backflip-Warteliste aufrufen: "Kommentiere Backflip, und
    // wir schicken dir die Warteliste". Den Ablauf dahinter (Kommentar erkennen,
    // Link per DM schicken) betreibt der Gutschein-Automat - er reagiert auf das
    // Wort "Backflip" unter jedem Video, ein Reel muss dort nicht angemeldet
    // werden. Eigene Clip-Bibliothek ("Backflip Footage" in Drive), Texte und
    // Regie schreibt der Nutzer als Konzept.
    key: "backflip",
    kurz: "Backflip",
    label: "Backflip Warteliste",
    untertitel: "Videos, die zur Backflip-Warteliste aufrufen",
    bewertung: "krassheit",
    nachKonzept: true,
    referenzUpload: false,
    eigeneCaption: true,
    zaehler: false,
    sofortPosten: false,
  },
  {
    key: "serie",
    kurz: "Serien",
    label: "Daily Serien",
    untertitel: "Täglicher Zähler-Trend, sofort gepostet",
    bewertung: "krassheit",
    nachKonzept: true,
    referenzUpload: false,
    eigeneCaption: true,
    zaehler: true,
    sofortPosten: true,
  },
  {
    // Aufruf zum Mitmachen: folgen, zwei Leute markieren, das Video schicken -
    // dafuer gibt es einen Rabattcode (den Ablauf dahinter betreibt der
    // Gutschein-Automat). Ein Mix aus Clothing (Kleidung zeigen) und Promo
    // (Rabatt-Aufruf); der Aufruf steht als Hook-Text und in der Caption.
    key: "interaktion",
    kurz: "Interaktion",
    label: "EdgeChase Interaktions-Reels",
    untertitel: "Folgen, markieren, Video schicken - Rabattcode",
    bewertung: "kleidung",
    nachKonzept: true,
    referenzUpload: true,
    eigeneCaption: true,
    zaehler: false,
    sofortPosten: false,
  },
  {
    key: "interaktion_de",
    basis: "interaktion",
    kurz: "Interaktion DE",
    label: "EdgeChase Interaktions-Reels Deutsch",
    untertitel: "Folgen, markieren, Video schicken - auf Deutsch (Ortstag Basel)",
    bewertung: "kleidung",
    nachKonzept: true,
    referenzUpload: true,
    eigeneCaption: true,
    zaehler: false,
    sofortPosten: false,
  },
] as const;

export const TRACKS: Track[] = TRACK_LISTE.map((t) => t.key);

/**
 * Auf welcher Sprache die Sparte postet. Nur die deutschen Fassungen (promo_de,
 * interaktion_de) formulieren auf Deutsch - Zielmarkt DACH; alle anderen
 * Sparten, auch die englischen Fassungen von Promo und Interaktion, auf Englisch.
 */
export function postetAufDeutsch(track: Track): boolean {
  return istDeutsch(track);
}

/** Ob die Sparte die deutsche Fassung einer anderen ist (promo_de, interaktion_de). */
export function istDeutsch(track: Track): boolean {
  return trackBeschreibung(track).basis !== undefined;
}

/**
 * Die Grundsparte: fuer eine Sprachvariante die Sparte, zu der sie gehoert,
 * sonst die Sparte selbst. Damit laesst sich die gemeinsame Logik pruefen
 * ("ist das ein Promo-Video?"), ohne die Sprache mitzudenken.
 */
export function basisSparte(track: Track): Track {
  return trackBeschreibung(track).basis ?? track;
}

/** Die deutsche Fassung einer Sparte, falls es eine gibt. */
export function deutscheFassung(track: Track): Track | null {
  return TRACK_LISTE.find((t) => t.basis === track)?.key ?? null;
}

/**
 * Aus welcher Clip-Bibliothek eine Sparte ihr Material nimmt.
 *
 * Die Interaktions-Reels teilen sich die Clips der Promo-Sparte: dasselbe
 * Shooting-Material, schon analysiert und aus denselben Quellordnern - so muss
 * nichts doppelt abgeglichen oder von Gemini ausgewertet werden. Alle anderen
 * Sparten haben ihre eigene Bibliothek.
 */
export function clipSparte(track: Track): Track {
  const basis = basisSparte(track);
  return basis === "interaktion" ? "promo" : basis;
}

export function trackBeschreibung(track: Track): TrackBeschreibung {
  const gefunden = TRACK_LISTE.find((t) => t.key === track);
  if (!gefunden) throw new Error(`Unbekannte Sparte: ${track}`);
  return gefunden;
}

/** Wie die Sparten in der Oberfläche heissen. */
export const TRACK_TITLE: Record<Track, string> = Object.fromEntries(
  TRACK_LISTE.map((t) => [t.key, t.label]),
) as Record<Track, string>;

/** Wonach die Sparte ihre Clips bewertet. */
export function bewertungsart(track: Track): Bewertungsart {
  return trackBeschreibung(track).bewertung;
}

export function isTrack(value: unknown): value is Track {
  return typeof value === "string" && TRACKS.includes(value as Track);
}

/**
 * Welche Sparten dieses Deployment bedient.
 *
 * Gesteuert über die Umgebungsvariable GENERATOR_TRACKS (z.B. "promo,sports,clothing"
 * für die EdgeChase-App, "viral" für die Doc-Meiro-App). So lässt sich dieselbe
 * Code-Basis als mehrere getrennte Vercel-Projekte betreiben - jedes zeigt und
 * verarbeitet nur seine Sparten, globale Code-Änderungen gelten aber überall.
 *
 * Leer/ungesetzt = alle Sparten (unveränderte Voreinstellung). Nur serverseitig
 * aufrufen: GENERATOR_TRACKS ist keine NEXT_PUBLIC-Variable und im Browser leer.
 */
export function erlaubteTrackKeys(): Track[] {
  const roh = (process.env.GENERATOR_TRACKS ?? "").trim();
  if (!roh) return [...TRACKS];
  const gewuenscht = roh.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean);
  // Eine Sprachvariante gehoert immer dazu, wenn ihre Basis dazugehoert - sie
  // muss nicht eigens in GENERATOR_TRACKS stehen.
  const erlaubt = TRACKS.filter((t) => gewuenscht.includes(basisSparte(t)));
  // Fällt die Angabe unbrauchbar aus, lieber alle zeigen als eine leere App.
  return erlaubt.length ? erlaubt : [...TRACKS];
}

/** Die Sparten-Beschreibungen dieses Deployments, in TRACK_LISTE-Reihenfolge. */
export function erlaubteTrackListe(): TrackBeschreibung[] {
  const erlaubt = new Set(erlaubteTrackKeys());
  return TRACK_LISTE.filter((t) => erlaubt.has(t.key));
}

/** Ob dieses Deployment die Sparte bedient. */
export function istErlaubterTrack(track: Track): boolean {
  return erlaubteTrackKeys().includes(track);
}
