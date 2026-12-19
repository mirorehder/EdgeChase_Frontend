/**
 * Prueft Ordnerauswahl und Clip-Aufbau der Konzepte ohne Datenbank.
 * Aufruf: npx tsx scripts/verify-konzept-plan.ts
 */
import { bereinigePlan, geltendeOrdner, planSekunden, verteileSekunden } from "../src/lib/konzeptClips";

let fehler = 0;
function pruefe(frage: string, ist: unknown, soll: unknown) {
  const ok = JSON.stringify(ist) === JSON.stringify(soll);
  if (!ok) fehler++;
  console.log(`${ok ? "OK  " : "FEHL"}  ${frage}: ${JSON.stringify(ist)}${ok ? "" : ` (erwartet ${JSON.stringify(soll)})`}`);
}

// --- Plan bereinigen
pruefe("kein Plan", bereinigePlan(null), null);
pruefe("leere Liste", bereinigePlan([]), null);
pruefe("Anzahl 0 faellt weg", bereinigePlan([{ anzahl: 0, ordnerIds: [] }]), null);
pruefe("Beispielplan", bereinigePlan([
  { label: "Action", anzahl: 3, sekunden: 2, ordnerIds: [] },
  { label: "Kleidershots", anzahl: "4", sekunden: "2,5", ordnerIds: ["a", "b", "a", ""] },
]), [
  { anzahl: 3, ordnerIds: [], sekunden: 2, label: "Action" },
  { anzahl: 4, ordnerIds: ["a", "b"], sekunden: 2.5, label: "Kleidershots" },
]);
pruefe("hoechstens 20 Clips", planSekunden(bereinigePlan([{ anzahl: 15 }, { anzahl: 15 }])!), 20 * 2);
pruefe("Sekunden werden begrenzt", bereinigePlan([{ anzahl: 1, sekunden: 99 }])![0].sekunden, 6);
pruefe("Plansekunden Beispiel", planSekunden(bereinigePlan([{ anzahl: 3, sekunden: 2 }, { anzahl: 4, sekunden: 2 }])!), 14);

// --- Ordner: Schnittmenge mit den verwendbaren
pruefe("keine Wahl = alle verwendbaren", geltendeOrdner(["a", "b"], []), ["a", "b"]);
pruefe("keine Wahl, keine Ordner eingetragen = alle", geltendeOrdner(null, []), null);
pruefe("Konzept waehlt b", geltendeOrdner(["a", "b"], ["b"]), ["b"]);
pruefe("Abschnitt geht vor Konzept", geltendeOrdner(["a", "b", "c"], ["a"], ["c"]), ["c"]);
pruefe("nicht verwendbarer Ordner faellt weg", geltendeOrdner(["a"], ["a", "x"]), ["a"]);
pruefe("ohne eingetragene Ordner gilt die Wahl", geltendeOrdner(null, ["z"]), ["z"]);

// --- Sekunden verteilen
pruefe("Ziel, wenn der Ausschnitt reicht", verteileSekunden([5, 5], [2, 2], 3), [2, 2]);
pruefe("Ausschnitt kuerzer als Ziel", verteileSekunden([1.2, 5], [2, 2], 3), [1.2, 2]);
const streck = verteileSekunden([5, 5, 5], [2, 2, 2], 10);
pruefe("unter dem Mindestwert wird gestreckt", Math.round(streck.reduce((a, b) => a + b, 0) * 10) / 10, 10);

console.log(fehler ? `\n${fehler} Pruefung(en) fehlgeschlagen.` : "\nAlles in Ordnung.");
process.exit(fehler ? 1 : 0);
