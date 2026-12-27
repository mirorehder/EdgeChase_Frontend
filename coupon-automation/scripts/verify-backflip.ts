/**
 * Prüft die Erkennung des Backflip-Kommentars und den DM-Text ohne Datenbank.
 * Aufruf (im Ordner coupon-automation):
 *   DATABASE_URL=postgresql://x GEMINI_API_KEY=x IG_ACCESS_TOKEN=x IG_USER_ID=1 \
 *   IG_APP_SECRET=x IG_WEBHOOK_VERIFY_TOKEN=x CRON_SECRET=x WIX_API_KEY=x WIX_SITE_ID=x \
 *   npx tsx scripts/verify-backflip.ts
 */
import { BACKFLIP_LINK, formuliereBackflipDm, istBackflipKommentar, istTestkonto } from "../src/lib/instagram/backflip";

let fehler = 0;
function pruefe(frage: string, ist: unknown, soll: unknown) {
  const ok = JSON.stringify(ist) === JSON.stringify(soll);
  if (!ok) fehler++;
  console.log(`${ok ? "OK  " : "FEHL"}  ${frage}: ${JSON.stringify(ist)}${ok ? "" : ` (erwartet ${JSON.stringify(soll)})`}`);
}

for (const text of ["Backflip", "backflip", "BACKFLIP", "BackFlip 🔥", "Backflip please", "back flip", "back-flip", "Backflips!", "#backflip", "Ich will Backflip lernen"]) {
  pruefe(`trifft: ${text}`, istBackflipKommentar(text), true);
}
for (const text of ["Miro", "Flip", "back", "backflipper", "Frontflip", "Sofia", "🔥🔥", "", null, undefined]) {
  pruefe(`trifft nicht: ${String(text)}`, istBackflipKommentar(text), false);
}

pruefe(
  "DM mit Namen",
  formuliereBackflipDm("Miro"),
  `Hey Miro! 👋 Danke fürs Kommentieren. Hier ist der Link, um dich in die Backflip-Warteliste einzutragen: ${BACKFLIP_LINK}`,
);
pruefe("DM ohne Namen beginnt mit Hey!", formuliereBackflipDm(null).startsWith("Hey! 👋"), true);
pruefe("Link", BACKFLIP_LINK, "https://tally.so/r/2jKkqA");

pruefe("Testkonto docmeiro", istTestkonto("docmeiro"), true);
pruefe("Testkonto @DocMeiro (Schreibweise egal)", istTestkonto("@DocMeiro"), true);
pruefe("fremdes Konto ist kein Testkonto", istTestkonto("bryan.gainzz"), false);
pruefe("ohne Handle kein Testkonto", istTestkonto(null), false);

console.log(fehler ? `\n${fehler} Prüfung(en) fehlgeschlagen.` : "\nAlles in Ordnung.");
process.exit(fehler ? 1 : 0);
