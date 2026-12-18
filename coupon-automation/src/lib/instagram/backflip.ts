import { prisma } from "../db";
import { sendePush } from "../push";
import { type EingehendeInteraktionNachricht, ladeNutzerProfil, sendeDirektNachricht } from "./graph";
import { leseNameAusHandle, leseNameAusText } from "./namen";

/**
 * Backflip-Warteliste.
 *
 * Wer "Backflip" unter ein Video kommentiert hat und uns genau dieses Video per
 * DM schickt, bekommt den Link zur Warteliste - kurz, auf Deutsch, mit Vornamen.
 * Der Ablauf prüft selbst, dass wirklich "Backflip" kommentiert wurde.
 */

/** Die Warteliste (Tally-Formular). */
export const BACKFLIP_LINK = "https://tally.so/r/2jKkqA";

/** Hinweis an Kommentaren, die der Namens-Automat deshalb nicht anfasst. */
export const BACKFLIP_HINWEIS = "Backflip-Kommentar: läuft über die Warteliste.";

/**
 * Steht "Backflip" im Kommentar? Groß- und Kleinschreibung egal; auch
 * "back flip", "back-flip", "Backflips" und "#backflip" zählen.
 */
export function istBackflipKommentar(text: string | null | undefined): boolean {
  return /\bback[\s-]?flips?\b/i.test(text ?? "");
}

/** Die DM: kurz und knapp. */
export function formuliereBackflipDm(name: string | null, link: string = BACKFLIP_LINK): string {
  const anrede = name ? `Hey ${name}!` : "Hey!";
  return `${anrede} 👋 Danke fürs Kommentieren. Hier ist der Link, um dich in die Backflip-Warteliste einzutragen: ${link}`;
}

/** Ist der Backflip-Ablauf eingeschaltet? Fehlt die Zeile, gilt er als eingeschaltet. */
export async function istBackflipEingeschaltet(): Promise<boolean> {
  const cfg = await prisma.backflipConfig.findUnique({ where: { id: "default" } });
  return cfg?.enabled ?? true;
}

/** Der erste Kommentar der Person unter diesem Video, in dem "Backflip" steht. */
async function findeBackflipKommentar(mediaId: string, igScopedId: string): Promise<string | null> {
  const kommentare = await prisma.instagramComment.findMany({
    where: { mediaId, authorId: igScopedId },
    orderBy: { createdAt: "asc" },
    select: { text: true },
  });
  return kommentare.find((k) => istBackflipKommentar(k.text))?.text ?? null;
}

/**
 * Verarbeitet ein geteiltes Video für die Backflip-Warteliste.
 *
 * Gibt true zurück, wenn der Backflip-Ablauf das Video übernommen hat (Link
 * verschickt, schon verschickt oder Versand fehlgeschlagen) - dann läuft die
 * Interaktions-Kampagne für dieses Video nicht zusätzlich. Gibt false zurück,
 * wenn nichts zutrifft (ausgeschaltet oder kein Backflip-Kommentar).
 */
export async function verarbeiteBackflipDm(
  nachricht: EingehendeInteraktionNachricht,
): Promise<boolean> {
  if (!(await istBackflipEingeschaltet())) return false;

  const mediaId = nachricht.reelMediaId;
  const kommentar = await findeBackflipKommentar(mediaId, nachricht.senderId);
  if (!kommentar) return false;

  // Doppelsperre: dieselbe Nachricht nie zweimal (Meta-Wiederzustellung), und
  // pro Person und Video genau ein Link. Nur ein fehlgeschlagener Versand darf
  // beim nächsten Schicken erneut versucht werden.
  const gleicheNachricht = await prisma.backflipTeilnahme.findUnique({
    where: { messageId: nachricht.messageId },
    select: { id: true },
  });
  if (gleicheNachricht) {
    console.log("Backflip übersprungen: Nachricht schon verarbeitet");
    return true;
  }
  const bestehend = await prisma.backflipTeilnahme.findUnique({
    where: { igScopedId_mediaId: { igScopedId: nachricht.senderId, mediaId } },
  });
  if (bestehend && bestehend.status !== "fehler") {
    console.log("Backflip übersprungen: Person hat den Link für dieses Video schon", { mediaId });
    return true;
  }

  let name: string | null = null;
  try {
    const profil = await ladeNutzerProfil(nachricht.senderId);
    name =
      (profil.name ? leseNameAusText(profil.name) : null) ?? leseNameAusHandle(profil.username);
  } catch {
    // Profil nicht abrufbar - die DM geht dann ohne Namen raus.
  }

  let teilnahmeId: string;
  try {
    const teilnahme = bestehend
      ? await prisma.backflipTeilnahme.update({
          where: { id: bestehend.id },
          data: { messageId: nachricht.messageId, name, kommentar, status: "neu", hinweis: null },
        })
      : await prisma.backflipTeilnahme.create({
          data: {
            igScopedId: nachricht.senderId,
            mediaId,
            messageId: nachricht.messageId,
            name,
            kommentar,
          },
        });
    teilnahmeId = teilnahme.id;
  } catch (fehler) {
    // Ein gleichzeitiger zweiter Aufruf war schneller: er verschickt den Link.
    console.log("Backflip übersprungen: Eintrag existiert schon", { fehler });
    return true;
  }

  console.log("Backflip: Link wird gesendet", { mediaId });
  try {
    await sendeDirektNachricht(nachricht.senderId, formuliereBackflipDm(name));
    await prisma.backflipTeilnahme.update({
      where: { id: teilnahmeId },
      data: { status: "link_gesendet", linkGesendetAm: new Date() },
    });
  } catch (fehler) {
    await prisma.backflipTeilnahme.update({
      where: { id: teilnahmeId },
      data: {
        status: "fehler",
        hinweis: `DM fehlgeschlagen: ${fehler instanceof Error ? fehler.message : String(fehler)}`.slice(0, 500),
      },
    });
    return true;
  }

  await sendePush({
    titel: "Backflip-Warteliste",
    rumpf: `${name ?? "Jemand"} hat den Link zur Warteliste bekommen.`,
    url: "/",
  }).catch(() => {});

  return true;
}
