/**
 * Prüft die Spracherkennung der Reels (Caption -> "de" | "en") ohne Datenbank.
 * Aufruf (im Ordner coupon-automation): npx tsx scripts/verify-sprache.ts
 *
 * Die Sprache bestimmt alles, was der Automat zu einem Reel schreibt: deutscher
 * Hook-Text und deutsche Caption -> deutsche Antworten und DMs, englisch -> englisch.
 */
import { spracheAusCaption, spracheDesReels } from "../src/lib/instagram/namen";

let fehler = 0;
function pruefe(frage: string, ist: unknown, soll: unknown) {
  const ok = JSON.stringify(ist) === JSON.stringify(soll);
  if (!ok) fehler++;
  console.log(`${ok ? "OK  " : "FEHL"}  ${frage}: ${JSON.stringify(ist)}${ok ? "" : ` (erwartet ${JSON.stringify(soll)})`}`);
}

const englisch = [
  "Drop your name for custom discount 🤑\n\n#Streetwear #OOTD #Fashion #ActionSport #EdgeChase",
  "Comment your name if you want some discount 😁",
  "How to save money\n\n30% off until Sunday.\n\n#madness #blackweek",
  "Follow us, tag two friends and send this video to us – get your code",
];
const deutsch = [
  "Kleine Marke: die ersten 30, die ihren Namen kommentieren, bekommen einen Rabattcode mit ihrem Namen",
  "Schreib deinen Namen für einen persönlichen Rabatt 🤑\n\n#Streetwear #Basel #Schweiz",
  "Wir schicken dir deinen Rabattcode!\n#kleidermarke #baselstadt #lokalebrand #streetwear",
  "Wo sollen wir als nächstes hin? 🤫\n\nHerbst-Kollektion ist online. Link in der Bio.",
  "Folge uns, markiere zwei Freunde und schick das Video an uns – dafür gibt's einen Code",
  "Kommentiere deinen Namen 🔥 #basel",
];

for (const caption of englisch) pruefe(`englisch: ${caption.split("\n")[0].slice(0, 50)}`, spracheAusCaption(caption), "en");
for (const caption of deutsch) pruefe(`deutsch: ${caption.split("\n")[0].slice(0, 50)}`, spracheAusCaption(caption), "de");

pruefe("reine Emoji-Caption: im Zweifel englisch", spracheAusCaption("🔥🔥🔥 #Streetwear #OOTD"), "en");
pruefe("leere Caption: im Zweifel englisch", spracheAusCaption(""), "en");

pruefe("Datensatz: Caption schlägt gespeicherten Wert (englisch)", spracheDesReels({ caption: englisch[0], sprache: "de" }), "en");
pruefe("Datensatz: Caption schlägt gespeicherten Wert (deutsch)", spracheDesReels({ caption: deutsch[1], sprache: "en" }), "de");
pruefe("Datensatz ohne Caption: gespeicherter Wert", spracheDesReels({ caption: "", sprache: "de" }), "de");
pruefe("kein Datensatz: englisch", spracheDesReels(null), "en");

console.log(fehler ? `\n${fehler} Prüfung(en) fehlgeschlagen.` : "\nAlles in Ordnung.");
process.exit(fehler ? 1 : 0);
