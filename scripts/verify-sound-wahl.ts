/**
 * Prueft die neue Sound-Wahl ohne Datenbank: Fassungen desselben Liedes,
 * Sperre je Lied, Auslosung statt Top 6.
 * Aufruf: npx tsx scripts/verify-sound-wahl.ts
 */
import { gleichesLied, rangliste, MIN_DRUCK, type SoundKandidat } from "../src/lib/soundRegeln";

let fehler = 0;
function pruefe(frage: string, ok: boolean, wert: unknown = "") {
  if (!ok) fehler++;
  console.log(`${ok ? "OK  " : "FEHL"}  ${frage}${wert !== "" ? `: ${JSON.stringify(wert)}` : ""}`);
}

function s(id: string, titel: string, druck = 0.85, extra: Partial<SoundKandidat> = {}): SoundKandidat {
  return {
    audioId: id, titel, kuenstler: null, dauerMs: 30_000, alterTage: 100, druck, startStaerke: 0.8,
    saisonal: false, tauglich: true, vibeTags: [], vibeBeschreibung: null, bewertet: true,
    trendRang: null, urteil: null, viralLied: null, ...extra,
  };
}
const k = (id: string, titel: string) => ({ audioId: id, titel, viralLied: null });

// --- dasselbe Lied
pruefe("Raging Wolf = Raging Wolf (Slowed)", gleichesLied(k("1", "Raging Wolf"), k("2", "Raging Wolf (Slowed)")));
pruefe("Raging Wolf = Raging Wolf-Instrumental", gleichesLied(k("1", "Raging Wolf"), k("3", "Raging Wolf-Instrumental")));
pruefe("IGOR'S THEME = Tyler the Creator // IGOR'S THEME", gleichesLied(k("1", "IGOR’S THEME"), k("2", "Tyler the Creator // IGOR’S THEME")));
pruefe("Lala Miyagi Mixe sind dasselbe Lied", gleichesLied(k("1", "Lala Miyagi - Chief Keef x M.IA mix"), k("2", "Lala Miyagi - Afrohouse mix")));
pruefe("Lala Miyagi - ICYTWAT x Sadboi", gleichesLied(k("1", "Lala Miyagi - Afrohouse mix"), k("2", "Lala Miyagi - ICYTWAT x Sadboi")));
pruefe("Raging Wolf != Make A Move", !gleichesLied(k("1", "Raging Wolf"), k("2", "REAPER - MAKE A MOVE (RIOT REMIX)")));
pruefe("Original-Audio verschiedener IDs", !gleichesLied(k("1", "Original-Audio"), k("2", "Original-Audio")));
pruefe("Stayin alive - N trance = Stayin alive (Remix)", gleichesLied(k("1", "Stayin alive - N trance"), k("2", "Stayin alive (Remix)")));
pruefe("Make A Move = REAPER - MAKE A MOVE (RIOT REMIX)", gleichesLied(k("1", "Make A Move"), k("2", "REAPER - MAKE A MOVE (RIOT REMIX)")));

// --- Pool und Schwelle
pruefe("Mindestdruck 0,5", MIN_DRUCK === 0.5);

// --- Auslosung: ein Pool von 26 Sounds, 300 Ziehungen, je die ersten sechs
const pool: SoundKandidat[] = [];
for (let i = 0; i < 26; i++) pool.push(s(`p${i}`, `Lied Nummer ${i} Version`, 0.6 + (i % 5) * 0.07, { trendRang: i < 10 ? i + 1 : null }));
const gesehen = new Map<string, number>();
for (let n = 0; n < 300; n++) {
  for (const k2 of rangliste(pool, 12_000, []).slice(0, 6)) gesehen.set(k2.audioId, (gesehen.get(k2.audioId) ?? 0) + 1);
}
pruefe("Top 6 aus 26: in 300 Ziehungen kommen mindestens 20 verschiedene vor", gesehen.size >= 20, gesehen.size);
pruefe("kein Sound in mehr als 45 % der Auswahlen", Math.max(...gesehen.values()) / 300 <= 0.45, Math.round((Math.max(...gesehen.values()) / 300) * 100) + " %");

// --- Sperre je Lied
const mitFassungen = [
  s("a1", "Raging Wolf"), s("a2", "Raging Wolf (Slowed)"), s("a3", "Raging Wolf-Instrumental"),
  s("b1", "Anderes Lied Eins"), s("b2", "Noch ein Lied Zwei"), s("b3", "Drittes Lied Drei"),
];
const frei = rangliste(mitFassungen, 12_000, ["a1"]).map((x) => x.audioId);
pruefe("nach Raging Wolf sind auch die Fassungen gesperrt", !frei.includes("a1") && !frei.includes("a2") && !frei.includes("a3"), frei);

// --- Sperre lockert sich, wenn sonst nichts bliebe
const nurFassungen = [s("a1", "Raging Wolf"), s("a2", "Raging Wolf (Slowed)")];
pruefe("nur Fassungen uebrig: es wird trotzdem gewaehlt", rangliste(nurFassungen, 12_000, ["a1"]).length > 0);

// --- Sperre aus Titeln inaktiver Sounds
const ohneA = [s("b1", "Anderes Lied Eins"), s("a2", "Raging Wolf (Slowed)"), s("b2", "Noch ein Lied Zwei")];
const frei2 = rangliste(ohneA, 12_000, ["a1"], Math.random, [k("a1", "Raging Wolf")]).map((x) => x.audioId);
pruefe("Fassung eines inaktiven, zuletzt verwendeten Sounds gesperrt", !frei2.includes("a2"), frei2);

console.log(fehler ? `\n${fehler} Pruefung(en) fehlgeschlagen.` : "\nAlles in Ordnung.");
process.exit(fehler ? 1 : 0);
