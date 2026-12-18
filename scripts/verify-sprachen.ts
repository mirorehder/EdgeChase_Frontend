/**
 * Prueft die Sprachvarianten (promo_de, interaktion_de) ohne Datenbank.
 * Aufruf: npx tsx scripts/verify-sprachen.ts
 */
import {
  basisSparte,
  clipSparte,
  deutscheFassung,
  erlaubteTrackKeys,
  istDeutsch,
  postetAufDeutsch,
  TRACK_LISTE,
} from "../src/lib/trackClient";
import { ortstagFuer } from "../src/lib/postAuto";
import { igZugang } from "../src/lib/instagram";

let fehler = 0;
function pruefe(frage: string, ist: unknown, soll: unknown) {
  const ok = JSON.stringify(ist) === JSON.stringify(soll);
  if (!ok) fehler++;
  console.log(`${ok ? "OK  " : "FEHL"}  ${frage}: ${JSON.stringify(ist)}${ok ? "" : ` (erwartet ${JSON.stringify(soll)})`}`);
}

pruefe("promo_de ist deutsch", istDeutsch("promo_de"), true);
pruefe("promo ist nicht deutsch", istDeutsch("promo"), false);
pruefe("interaktion_de Grundsparte", basisSparte("interaktion_de"), "interaktion");
pruefe("promo_de teilt Clips mit promo", clipSparte("promo_de"), "promo");
pruefe("interaktion_de teilt Clips mit promo", clipSparte("interaktion_de"), "promo");
pruefe("Deutsch-Fassung von promo", deutscheFassung("promo"), "promo_de");
pruefe("Doc Meiro hat keine deutsche Fassung", deutscheFassung("viral"), null);
pruefe("postetAufDeutsch: promo_de", postetAufDeutsch("promo_de"), true);
pruefe("postetAufDeutsch: promo", postetAufDeutsch("promo"), false);
pruefe("nur Grundsparten haben Reiter", TRACK_LISTE.filter((t) => !t.basis).map((t) => t.key).includes("promo_de"), false);

process.env.GENERATOR_TRACKS = "promo,sports,clothing,interaktion";
pruefe("EdgeChase-App bedient die Varianten", erlaubteTrackKeys().filter(istDeutsch), ["promo_de", "interaktion_de"]);
process.env.GENERATOR_TRACKS = "viral,coaching,serie";
pruefe("Doc-Meiro-App bedient keine Variante", erlaubteTrackKeys().filter(istDeutsch), []);

delete process.env.IG_LOCATION_ID_PROMO;
pruefe("Ortstag Basel auch ohne Variable (promo_de)", ortstagFuer("promo_de"), "108671032497097");
pruefe("Ortstag Basel (interaktion_de)", ortstagFuer("interaktion_de"), "108671032497097");
pruefe("englische Interaktion ohne Ortstag", ortstagFuer("interaktion"), null);
process.env.IG_LOCATION_ID_PROMO = "123";
pruefe("Ortstag aus Variable", ortstagFuer("promo_de"), "123");

process.env.GENERATOR_TRACKS = "promo,sports,clothing,interaktion";
process.env.IG_TOKEN = "t-allgemein";
process.env.IG_USER_ID = "u-allgemein";
pruefe("Konto: Rueckfall auf allgemeines Token", igZugang("promo_de")?.token, "t-allgemein");
process.env.IG_TOKEN_PROMO = "t-promo";
process.env.IG_USER_ID_PROMO = "u-promo";
pruefe("Konto: Rueckfall auf Grundsparte", igZugang("promo_de")?.token, "t-promo");
process.env.IG_TOKEN_PROMO_DE = "t-de";
process.env.IG_USER_ID_PROMO_DE = "u-de";
pruefe("Konto: eigenes Konto der Variante", igZugang("promo_de")?.token, "t-de");

console.log(fehler ? `\n${fehler} Pruefung(en) fehlgeschlagen.` : "\nAlles in Ordnung.");
process.exit(fehler ? 1 : 0);
