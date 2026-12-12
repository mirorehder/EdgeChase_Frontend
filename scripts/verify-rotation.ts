/**
 * Rechnet nach, ob die Clip-Rotation wirklich rotiert - ohne Datenbank.
 *
 * Aus dem Betrieb: ein Clip steckte in 18 von 20 Videos und eroeffnete jedes
 * zweite. Die alte Auswahl war eine feste Rangliste; die neue loest den
 * Kandidatenkreis aus (siehe src/lib/clipRotation.ts).
 *
 * Simuliert werden 300 aufeinanderfolgende Videos mit einer Bibliothek, wie sie
 * wirklich aussieht (viele Clips dicht beieinander bewertet). Gemini wird
 * durch zwei Extreme ersetzt: beliebige Wahl und "immer die 6 staerksten des
 * Kreises" (der schlechteste Fall).
 *
 * Aufruf: npx tsx scripts/verify-rotation.ts
 */
import {
  EROEFFNUNG_SPERRE_VIDEOS,
  GUTE_BEWERTUNG,
  clipGewicht,
  eroeffnungenDerVideos,
  ersteSzeneWechseln,
  waehlbareClips,
  ziehe,
} from "../src/lib/clipRotation";

const BEWERTUNGEN = [
  0.92, 0.88, 0.85, 0.83, 0.81, 0.8, 0.8, 0.8, 0.78, 0.76, 0.74, 0.72, 0.7, 0.7, 0.7, 0.7, 0.68,
  0.66, 0.64, 0.62, 0.6, 0.6, 0.6, 0.72, 0.75, 0.7, 0.7, 0.7, 0.7, 0.66, 0.64, 0.61, 0.58, 0.5,
  0.4, 0.3,
];
const clips = BEWERTUNGEN.map((s, i) => ({ id: `c${i}`, stunt: s, rang0: i === 0 }));

let fehler = 0;
function pruefe(frage: string, ok: boolean, wert: string) {
  if (!ok) fehler++;
  console.log(`${ok ? "OK  " : "FEHL"}  ${frage}: ${wert}`);
}

function lauf(greedy: boolean, n = 300) {
  let verlauf: string[][] = [];
  const zuletzt = new Map<string, number>(clips.map((c) => [c.id, -1]));
  const haeufig = new Map<string, number>();
  const eroeffnung = new Map<string, number>();
  let tag = 0;

  for (let v = 0; v < n; v++) {
    const stufe = waehlbareClips(clips, (c) => c.stunt, verlauf, {
      gute: GUTE_BEWERTUNG,
      basis: 0.25,
      noetig: 15,
    });
    const zeiten = [...new Set(clips.map((c) => zuletzt.get(c.id)!))].sort((a, b) => a - b);
    const frische = (id: string) =>
      zeiten.length < 2 ? 0.5 : 1 - zeiten.indexOf(zuletzt.get(id)!) / (zeiten.length - 1);

    const kreis = ziehe(
      stufe.liste.map((c) => ({
        wert: c,
        gewicht: clipGewicht({
          bewertung: c.stunt,
          schwelle: GUTE_BEWERTUNG,
          frische: frische(c.id),
          gunst: c.rang0 ? 0.8 : 0.5,
          neu: zuletzt.get(c.id)! < 0,
        }),
      })),
      15,
    );
    const pick = greedy
      ? [...kreis].sort((a, b) => b.stunt - a.stunt).slice(0, 6)
      : ziehe(kreis.map((c) => ({ wert: c, gewicht: 1 })), 6);

    const szenen = ersteSzeneWechseln(
      pick.map((c) => ({ clipId: c.id })),
      eroeffnungenDerVideos(verlauf, EROEFFNUNG_SPERRE_VIDEOS),
    );
    const ids = szenen.map((s) => s.clipId);
    ids.forEach((id) => haeufig.set(id, (haeufig.get(id) ?? 0) + 1));
    eroeffnung.set(ids[0], (eroeffnung.get(ids[0]) ?? 0) + 1);
    tag++;
    ids.forEach((id) => zuletzt.set(id, tag));
    verlauf = [ids, ...verlauf].slice(0, EROEFFNUNG_SPERRE_VIDEOS);
  }

  const spitze = Math.max(...haeufig.values()) / n;
  const spitzeEroeffnung = Math.max(...eroeffnung.values()) / n;
  const art = greedy ? "schlechtester Fall" : "beliebige Wahl";
  // Der schlechteste Fall (Gemini nimmt stets die staerksten) darf schlechter
  // sein - vorher lag der haeufigste Clip bei 90 %.
  const grenze = greedy ? 0.4 : 0.3;
  const mindest = greedy ? 20 : 30;
  pruefe(`${art}: haeufigster Clip in hoechstens ${grenze * 100} % der Videos`, spitze <= grenze, `${(spitze * 100).toFixed(0)} %`);
  pruefe(`${art}: haeufigste Eroeffnung hoechstens 12 %`, spitzeEroeffnung <= 0.12, `${(spitzeEroeffnung * 100).toFixed(0)} %`);
  pruefe(`${art}: mindestens ${mindest} verschiedene Clips`, haeufig.size >= mindest, `${haeufig.size}`);
}

lauf(false);
lauf(true);

// Die Sperre lockert sich, statt den Kreis leerzuraeumen.
const eng = waehlbareClips(clips.slice(0, 20), (c) => c.stunt, [clips.slice(0, 10).map((c) => c.id)], {
  gute: GUTE_BEWERTUNG,
  basis: 0.25,
  noetig: 15,
});
pruefe("kleine Bibliothek: Sperre lockert sich", eng.sperre === 0 && eng.liste.length >= 15, `Sperre ${eng.sperre}, ${eng.liste.length} Clips`);

console.log(fehler ? `\n${fehler} Pruefung(en) fehlgeschlagen.` : "\nAlles in Ordnung.");
process.exit(fehler ? 1 : 0);
