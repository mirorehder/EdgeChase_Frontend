/**
 * Die Rechenregeln der Clip-Rotation - ohne Datenbank, damit sie sich
 * nachrechnen lassen.
 *
 * Vorher bildete die Auswahl eine feste Rangliste (Bewertung + Bonus fuer die
 * Handreihenfolge + Frische) und schnitt oben ab. Weil die Bewertungen eng
 * beieinander liegen (Median 0,7, kaum etwas ueber 0,8), gewannen dieselben
 * Clips mit Handrang jedes Mal: in 18 von 20 Videos derselbe Clip.
 *
 * Jetzt gilt:
 *  - Eine Qualitaetsschwelle sagt, was "gut genug" ist. Darueber sind Clips
 *    gleichberechtigt, die Bewertung zaehlt nur noch als sanftes Gewicht.
 *  - Der Kandidatenkreis wird aus allen guten Clips AUSGELOST - bessere und
 *    laenger nicht benutzte haben hoehere Chancen, garantiert ist keiner.
 *  - Clips aus den letzten Videos sind gesperrt (die Sperre lockert sich von
 *    selbst, wenn sonst zu wenig uebrig bliebe).
 */

/** Ab dieser Krassheits-Bewertung gilt ein Clip als "gut genug". */
export const GUTE_BEWERTUNG = 0.6;

/** So viele der letzten Videos sperren ihre Clips fuer das naechste. */
export const SPERRE_VIDEOS = 4;

/** So viele der letzten Videos sperren ihre ERSTE Szene als Eroeffnung. */
export const EROEFFNUNG_SPERRE_VIDEOS = 10;

/** Ein noch nie verwendeter Clip kommt schneller in die Videos. */
const NEU_FAKTOR = 1.5;

export interface GewichtsEingabe {
  /** Bewertung des Clips (0 bis 1), je nach Sparte Krassheit oder Kleidung. */
  bewertung: number;
  /** Ab hier gilt der Clip als gut - darunter bekommt er kein Qualitaetsplus. */
  schwelle: number;
  /** 1 = am laengsten nicht verwendet, 0 = zuletzt verwendet, 0,5 = neutral. */
  frische: number;
  /** Die Gunst aus der Handreihenfolge: 1 ganz oben, 0 ganz unten, 0,5 unsortiert. */
  gunst: number;
  /** Noch nie in einem Video verwendet. */
  neu: boolean;
}

/**
 * Wie wahrscheinlich ein Clip ausgelost wird.
 *
 * Absichtlich flach: der staerkste Clip hat hoechstens etwa das Vierfache der
 * Chance des schwaechsten, der noch zugelassen ist. Eine steilere Kurve brachte
 * die alte Rangliste durch die Hintertuer zurueck.
 *
 *   Qualitaet     1,0 bis 2,5
 *   Frische       0,7 bis 1,3
 *   Handreihenfolge 0,85 bis 1,15  (vorher bis +0,15 auf der Bewertung, dauerhaft)
 *   Neu           x 1,5
 */
export function clipGewicht(e: GewichtsEingabe): number {
  const spanne = Math.max(0.05, 1 - e.schwelle);
  const anteil = Math.min(1, Math.max(0, (e.bewertung - e.schwelle) / spanne));
  const qualitaet = 1 + 1.5 * anteil;
  const frisch = 0.7 + 0.6 * Math.min(1, Math.max(0, e.frische));
  const favorit = 1 + 0.3 * (Math.min(1, Math.max(0, e.gunst)) - 0.5);
  return qualitaet * frisch * favorit * (e.neu ? NEU_FAKTOR : 1);
}

/**
 * Zieht `anzahl` Eintraege ohne Zuruecklegen, jeden mit seinem Gewicht als
 * Chance (Efraimidis/Spirakis: Schluessel u^(1/Gewicht), die groessten
 * gewinnen). Die Reihenfolge der Rueckgabe ist die Ziehungsreihenfolge.
 */
export function ziehe<T>(
  eintraege: { wert: T; gewicht: number }[],
  anzahl: number,
  zufall: () => number = Math.random,
): T[] {
  return eintraege
    .map((e) => ({
      wert: e.wert,
      schluessel: Math.pow(Math.max(zufall(), 1e-12), 1 / Math.max(e.gewicht, 1e-6)),
    }))
    .sort((a, b) => b.schluessel - a.schluessel)
    .slice(0, Math.max(0, anzahl))
    .map((e) => e.wert);
}

/** Die Clip-IDs der ersten `anzahl` Videos (neueste zuerst) als Menge. */
export function clipsDerVideos(verlauf: string[][], anzahl: number): Set<string> {
  return new Set(verlauf.slice(0, Math.max(0, anzahl)).flat());
}

/** Die ersten Szenen der ersten `anzahl` Videos - die Eroeffnungen. */
export function eroeffnungenDerVideos(verlauf: string[][], anzahl: number): Set<string> {
  return new Set(
    verlauf
      .slice(0, Math.max(0, anzahl))
      .map((clips) => clips[0])
      .filter((id): id is string => !!id),
  );
}

/**
 * Tauscht die erste Szene gegen die naechste, die keine frische Eroeffnung
 * war. Bleibt die Liste gleich, wenn die erste ohnehin passt oder es keine
 * Alternative gibt.
 */
export function ersteSzeneWechseln<T extends { clipId: string }>(
  szenen: T[],
  gesperrt: Set<string>,
): T[] {
  if (!szenen.length || !gesperrt.has(szenen[0].clipId)) return szenen;
  const i = szenen.findIndex((s) => !gesperrt.has(s.clipId));
  if (i <= 0) return szenen;
  const kopie = [...szenen];
  [kopie[0], kopie[i]] = [kopie[i], kopie[0]];
  return kopie;
}

export interface WaehlbarStufe<T> {
  liste: T[];
  /** Wie viele Videos die Sperre am Ende noch umfasst. */
  sperre: number;
  /** Mit welcher Schwelle gefiltert wurde. */
  schwelle: number;
}

/**
 * Sucht die strengste Einstellung, bei der noch genug Clips uebrig bleiben:
 * erst die Sperre von 4 Videos nach und nach auf 0 lockern, dann erst die
 * Qualitaetsschwelle senken. Bleibt auch dann zu wenig, gilt der Rest.
 */
export function waehlbareClips<T extends { id: string }>(
  alle: T[],
  bewertung: (c: T) => number,
  verlauf: string[][],
  optionen: { gute: number; basis: number; noetig: number; sperreVideos?: number },
): WaehlbarStufe<T> {
  const start = optionen.sperreVideos ?? SPERRE_VIDEOS;
  const stufen: { sperre: number; schwelle: number }[] = [];
  for (let n = start; n >= 0; n--) stufen.push({ sperre: n, schwelle: optionen.gute });
  if (optionen.basis < optionen.gute) stufen.push({ sperre: 0, schwelle: optionen.basis });

  let letzte: WaehlbarStufe<T> = { liste: [], sperre: 0, schwelle: optionen.gute };
  for (const stufe of stufen) {
    const gesperrt = clipsDerVideos(verlauf, stufe.sperre);
    const liste = alle.filter((c) => bewertung(c) >= stufe.schwelle && !gesperrt.has(c.id));
    letzte = { liste, sperre: stufe.sperre, schwelle: stufe.schwelle };
    if (liste.length >= optionen.noetig) break;
  }
  return letzte;
}
