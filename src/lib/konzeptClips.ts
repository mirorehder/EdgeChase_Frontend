/**
 * Ordnerauswahl und Clip-Aufbau je Konzept - reine Funktionen, ohne Datenbank.
 *
 * Ein Konzept darf nicht nur Text und Regie festlegen, sondern auch, WOHER die
 * Clips kommen:
 *  - ordnerIds: aus welchen der abgeglichenen Ordner des Generators ueberhaupt
 *    Clips genommen werden (leer = alle).
 *  - clipPlan: der Aufbau der Reihe nach, z. B. "3 Clips aus Ordner A, dann 4
 *    aus Ordner B". Ein Abschnitt ohne eigene Ordner nimmt die des Konzepts.
 */

export interface ClipAbschnitt {
  /** Wie viele Clips dieser Abschnitt hat. */
  anzahl: number;
  /** Aus welchen Ordnern (driveFolderId). Leer = die Ordner des Konzepts. */
  ordnerIds: string[];
  /** Wie lange jeder Clip zu sehen ist; ohne Angabe 2 Sekunden. */
  sekunden?: number;
  /** Nur zur Anzeige ("Action", "Kleidershots"). */
  label?: string;
}

export const MAX_ABSCHNITTE = 8;
export const MAX_CLIPS_IM_PLAN = 20;
export const STANDARD_SEKUNDEN = 2;

function zahl(wert: unknown): number | null {
  const n = typeof wert === "number" ? wert : Number(String(wert ?? "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

function textListe(wert: unknown): string[] {
  if (!Array.isArray(wert)) return [];
  return [...new Set(wert.map((x) => String(x).trim()).filter(Boolean))];
}

/** Ordnerliste aus der Datenbank bzw. dem Formular: nur nicht-leere, eindeutige IDs. */
export function bereinigeOrdner(roh: unknown): string[] {
  return textListe(roh);
}

/**
 * Macht aus dem, was der Editor oder die Datenbank liefert, einen gueltigen
 * Plan - oder null, wenn keiner da ist. Ungueltiges wird verworfen oder
 * zurechtgerueckt, nie weitergereicht.
 */
export function bereinigePlan(roh: unknown): ClipAbschnitt[] | null {
  if (!Array.isArray(roh)) return null;
  const plan: ClipAbschnitt[] = [];
  let summe = 0;

  for (const eintrag of roh.slice(0, MAX_ABSCHNITTE)) {
    if (!eintrag || typeof eintrag !== "object") continue;
    const e = eintrag as Record<string, unknown>;
    const anzahl = Math.round(zahl(e.anzahl) ?? 0);
    if (anzahl < 1) continue;
    const frei = Math.max(0, MAX_CLIPS_IM_PLAN - summe);
    if (frei === 0) break;
    const sek = zahl(e.sekunden);
    plan.push({
      anzahl: Math.min(anzahl, frei),
      ordnerIds: bereinigeOrdner(e.ordnerIds),
      ...(sek !== null && sek > 0 ? { sekunden: Math.min(6, Math.max(0.7, sek)) } : {}),
      ...(typeof e.label === "string" && e.label.trim() ? { label: e.label.trim().slice(0, 40) } : {}),
    });
    summe += plan[plan.length - 1].anzahl;
  }
  return plan.length ? plan : null;
}

/** Gesamtlaenge des Plans in Sekunden, wenn jeder Clip seine volle Zeit bekommt. */
export function planSekunden(plan: ClipAbschnitt[]): number {
  return plan.reduce((a, p) => a + p.anzahl * (p.sekunden ?? STANDARD_SEKUNDEN), 0);
}

/**
 * Die Ordner, die fuer einen Abschnitt gelten: seine eigenen, sonst die des
 * Konzepts, sonst - null - alle. Zusammen mit den Ordnern, die die Sparte
 * ueberhaupt verwenden darf (verwendbar), nur die Schnittmenge.
 */
export function geltendeOrdner(
  verwendbar: string[] | null,
  konzeptOrdner: string[],
  abschnittOrdner: string[] = [],
): string[] | null {
  const gewaehlt = abschnittOrdner.length ? abschnittOrdner : konzeptOrdner;
  if (!gewaehlt.length) return verwendbar;
  if (verwendbar === null) return gewaehlt;
  const erlaubt = new Set(verwendbar);
  return gewaehlt.filter((id) => erlaubt.has(id));
}

/**
 * Verteilt die Sekunden je Clip: jeder bekommt sein Ziel, hoechstens aber so
 * viel, wie der Ausschnitt hergibt. Bleibt die Summe unter dem Mindestwert,
 * wird der Rest auf die Clips mit Luft verteilt (wie computeSceneSeconds).
 */
export function verteileSekunden(kapazitaeten: number[], ziele: number[], mindestGesamt: number): number[] {
  const sek = kapazitaeten.map((k, i) => Math.max(0.5, Math.min(k, ziele[i])));
  let rest = mindestGesamt - sek.reduce((a, b) => a + b, 0);
  while (rest > 0.001) {
    const luft = sek.map((s, i) => ({ i, luft: kapazitaeten[i] - s })).filter((x) => x.luft > 0.001);
    if (!luft.length) break;
    const anteil = rest / luft.length;
    for (const { i, luft: l } of luft) {
      const add = Math.min(anteil, l);
      sek[i] += add;
      rest -= add;
    }
  }
  return sek;
}
