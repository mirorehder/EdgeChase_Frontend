import { prisma } from "../db";
import { pruefeGutschein } from "../wix/coupons";
import { holeAktiveGueltigTage } from "./verarbeitung";

/**
 * Zählt täglich, welche Codes im Shop eingelöst wurden - und schreibt sonst
 * nichts.
 *
 * Früher hat an dieser Stelle eine Nachfass-DM und eine Ablauf-Erinnerung
 * gestanden. Beide sind weg: Instagram erlaubt pro Kommentar genau eine
 * private Antwort (die mit dem Code), jede weitere scheitert. Die Meldungen
 * "Nachgefasst" im Dashboard waren deshalb zum grössten Teil abgewiesene
 * Versuche. Geblieben ist das, was wirklich gebraucht wird: die Einlösung
 * erkennen, damit das Dashboard zeigt, ob die Codes Verkäufe bringen.
 *
 * Es geht hier nie eine Nachricht an eine Person.
 */

/** Wie viele Tage nach Ablauf ein Code noch geprüft wird (Sicherheitspuffer). */
const PUFFER_TAGE = 3;

/** So viele Wix-Abfragen laufen gleichzeitig - schnell genug, ohne Wix zu fluten. */
const GLEICHZEITIG = 8;

export type EinloesungenErgebnis = {
  geprueft: number;
  neuEingeloest: number;
  fehler: number;
};

export async function pruefeEinloesungen(hoechstens = 400): Promise<EinloesungenErgebnis> {
  const gueltigTage = await holeAktiveGueltigTage();
  const seit = new Date(Date.now() - (gueltigTage + PUFFER_TAGE) * 24 * 60 * 60 * 1000);

  // Nur Codes, die noch nicht als eingelöst vermerkt sind und deren Frist
  // noch nicht lange vorbei ist. Ältere Codes können nicht mehr eingelöst
  // werden - sie jeden Tag erneut bei Wix abzufragen wäre Verschwendung.
  const kandidaten = await prisma.instagramComment.findMany({
    where: {
      status: "verarbeitet",
      couponId: { not: null },
      codeEingeloestAm: null,
      createdAt: { gte: seit },
    },
    orderBy: { createdAt: "desc" },
    take: hoechstens,
    select: { id: true, couponId: true },
  });

  const ergebnis: EinloesungenErgebnis = { geprueft: 0, neuEingeloest: 0, fehler: 0 };

  for (let i = 0; i < kandidaten.length; i += GLEICHZEITIG) {
    const gruppe = kandidaten.slice(i, i + GLEICHZEITIG);
    await Promise.all(
      gruppe.map(async (zeile) => {
        try {
          const stand = await pruefeGutschein(zeile.couponId!);
          ergebnis.geprueft += 1;
          if (stand.nutzungen > 0) {
            await prisma.instagramComment.update({
              where: { id: zeile.id },
              data: { codeEingeloestAm: new Date() },
            });
            ergebnis.neuEingeloest += 1;
          }
        } catch (fehler) {
          ergebnis.fehler += 1;
          console.error("Einlösungs-Prüfung fehlgeschlagen", zeile.id, fehler);
        }
      }),
    );
  }

  return ergebnis;
}
