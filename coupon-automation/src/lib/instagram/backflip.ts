import { prisma } from "../db";
import { sendePush } from "../push";
import { antworteAufKommentar, ladeNutzerProfil, sendePrivateAntwort } from "./graph";
import { formuliereBackflipAntwort, formuliereBackflipDmVariiert } from "./backflip_antwort";
import { leseNameAusHandle, leseNameAusText } from "./namen";
import { istEchterName } from "./namenspruefung";

/**
 * Backflip-Warteliste.
 *
 * Wer "Backflip" unter ein Video kommentiert, bekommt den Link zur Warteliste
 * als private Antwort auf den Kommentar - kurz, auf Deutsch, mit Vornamen. Mehr
 * muss die Person nicht tun. Zusätzlich antworten wir öffentlich unter dem
 * Kommentar ("schau in deine DMs"), damit die Nachricht nicht in den
 * Nachrichtenanfragen untergeht. Beide Texte sind persönlich und wechseln
 * (backflip_antwort.ts).
 *
 * Läuft in der normalen Kommentar-Verarbeitung (verarbeitung.ts), also mit
 * denselben Garantien wie der Namens-Automat: der Kommentar wird zuerst
 * festgehalten und dann abgearbeitet, ein verlorener Anstoss heilt sich beim
 * nächsten Lauf.
 */

/** Die Warteliste (Tally-Formular). */
export const BACKFLIP_LINK = "https://tally.so/r/2jKkqA";

/**
 * Steht "Backflip" im Kommentar? Groß- und Kleinschreibung egal; auch
 * "back flip", "back-flip", "Backflips" und "#backflip" zählen.
 */
export function istBackflipKommentar(text: string | null | undefined): boolean {
  return /\bback[\s-]?flips?\b/i.test(text ?? "");
}

/**
 * Die feste Grundform der DM. Verschickt wird sie nur noch als Rückfall; im
 * Normalfall formuliert backflip_antwort.ts jede Nachricht neu.
 */
export function formuliereBackflipDm(name: string | null, link: string = BACKFLIP_LINK): string {
  const anrede = name ? `Hey ${name}!` : "Hey!";
  return `${anrede} 👋 Danke fürs Kommentieren. Hier ist der Link, um dich in die Backflip-Warteliste einzutragen: ${link}`;
}

/** Ist der Backflip-Ablauf eingeschaltet? Fehlt die Zeile, gilt er als eingeschaltet. */
export async function istBackflipEingeschaltet(): Promise<boolean> {
  const cfg = await prisma.backflipConfig.findUnique({ where: { id: "default" } });
  return cfg?.enabled ?? true;
}

/** Was die Kommentar-Verarbeitung vom Backflip-Ablauf zurückbekommt. */
export type BackflipAbschluss = {
  status: "verarbeitet" | "uebersprungen";
  hinweis?: string;
  name?: string;
  dmGesendet?: boolean;
  antwortGesendet?: boolean;
  antwortText?: string;
};

/** So viele frühere Antworten bekommt das Modell als Negativbeispiel. */
const NEGATIVBEISPIELE = 8;

/**
 * Der Vorname für die Anrede: aus dem Profil, sonst aus dem Handle - und der
 * Handle nur, wenn die Ki-Prüfung ihn als Vornamen gelten lässt ("miro.b" ja,
 * "xx_gains_99" nein). Im Zweifel kein Name: "Hey!" ist besser als ein falscher.
 */
async function ermittleName(
  authorId: string,
  authorUsername: string | null,
): Promise<string | null> {
  let handle = authorUsername ?? undefined;
  try {
    const profil = await ladeNutzerProfil(authorId);
    const ausProfil = profil.name ? leseNameAusText(profil.name) : null;
    if (ausProfil) return ausProfil;
    handle = profil.username ?? handle;
  } catch {
    // Profil von Kommentierenden ist nicht immer abrufbar - der Handle bleibt.
  }

  const ausHandle = leseNameAusHandle(handle);
  if (ausHandle && (await istEchterName(ausHandle)) === true) return ausHandle;
  return null;
}

/**
 * Verarbeitet einen Kommentar mit "Backflip": schickt der Person den Link zur
 * Warteliste. Aufgerufen von der Kommentar-Verarbeitung, die schon geprüft hat,
 * dass der Kommentar nicht vom eigenen Konto stammt und keine Thread-Antwort ist.
 *
 * Die Person bekommt den Link genau einmal, egal unter wie vielen Videos sie
 * "Backflip" schreibt. Nur nach einem fehlgeschlagenen Versand wird beim
 * nächsten Backflip-Kommentar erneut versucht.
 */
export async function verarbeiteBackflipKommentar(zeile: {
  id: string;
  mediaId: string;
  text: string;
  authorId: string | null;
  authorUsername: string | null;
}): Promise<BackflipAbschluss> {
  if (!(await istBackflipEingeschaltet())) {
    return { status: "uebersprungen", hinweis: "Backflip-Warteliste ist ausgeschaltet." };
  }
  if (!zeile.authorId) {
    return { status: "uebersprungen", hinweis: "Backflip: Absender nicht erkennbar." };
  }

  const bereitsVersorgt = await prisma.backflipTeilnahme.findFirst({
    where: { igScopedId: zeile.authorId, status: "link_gesendet" },
    select: { id: true },
  });
  if (bereitsVersorgt) {
    return { status: "uebersprungen", hinweis: "Backflip: Person hat den Link schon bekommen." };
  }

  const name = await ermittleName(zeile.authorId, zeile.authorUsername);

  // Ein früherer Fehlversuch unter demselben Video wird wiederverwendet, damit
  // die Person nicht doppelt in der Liste steht.
  const frueher = await prisma.backflipTeilnahme.findUnique({
    where: { igScopedId_mediaId: { igScopedId: zeile.authorId, mediaId: zeile.mediaId } },
  });
  const daten = {
    kommentarId: zeile.id,
    name,
    kommentar: zeile.text.slice(0, 300),
    status: "neu",
    hinweis: null,
  };
  const teilnahme = frueher
    ? await prisma.backflipTeilnahme.update({ where: { id: frueher.id }, data: daten })
    : await prisma.backflipTeilnahme.create({
        data: { igScopedId: zeile.authorId, mediaId: zeile.mediaId, ...daten },
      });

  let dmGesendet = false;
  let dmFehler: string | undefined;
  try {
    await sendePrivateAntwort(zeile.id, await formuliereBackflipDmVariiert(name, BACKFLIP_LINK));
    dmGesendet = true;
  } catch (fehler) {
    dmFehler = fehler instanceof Error ? fehler.message : String(fehler);
  }

  if (dmFehler !== undefined) {
    await prisma.backflipTeilnahme.update({
      where: { id: teilnahme.id },
      data: { status: "fehler", hinweis: `DM fehlgeschlagen: ${dmFehler}`.slice(0, 500) },
    });
  } else {
    await prisma.backflipTeilnahme.update({
      where: { id: teilnahme.id },
      data: { status: "link_gesendet", linkGesendetAm: new Date() },
    });
  }

  // Öffentliche Antwort unter dem Kommentar. Ging die DM nicht raus, steht der
  // Link selbst in der Antwort - sonst bliebe die Person ohne ihn, denn einen
  // zweiten Versuch gibt es erst, wenn sie nochmal kommentiert.
  const frühere = await prisma.instagramComment.findMany({
    where: { antwortText: { not: null }, text: { contains: "flip", mode: "insensitive" } },
    orderBy: { createdAt: "desc" },
    take: NEGATIVBEISPIELE,
    select: { antwortText: true },
  });
  const antwortText = await formuliereBackflipAntwort({
    name,
    link: BACKFLIP_LINK,
    zuletzt: frühere.map((z) => z.antwortText!).filter(Boolean),
    dmGelungen: dmGesendet,
  });

  let antwortGesendet = false;
  let antwortFehler: string | undefined;
  try {
    await antworteAufKommentar(zeile.id, antwortText);
    antwortGesendet = true;
  } catch (fehler) {
    antwortFehler = fehler instanceof Error ? fehler.message : String(fehler);
  }

  if (dmGesendet) {
    await sendePush({
      titel: "Backflip-Warteliste",
      rumpf: `${name ?? "Jemand"} hat den Link zur Warteliste bekommen.`,
      url: "/",
    }).catch(() => {});
  }

  const hinweise = [
    dmFehler ? `Backflip: DM fehlgeschlagen: ${dmFehler}` : null,
    antwortFehler ? `Antwort fehlgeschlagen: ${antwortFehler}` : null,
  ].filter(Boolean);

  return {
    status: "verarbeitet",
    name: name ?? undefined,
    dmGesendet,
    antwortGesendet,
    antwortText: antwortGesendet ? antwortText : undefined,
    hinweis: hinweise.length ? hinweise.join(" | ").slice(0, 500) : undefined,
  };
}
