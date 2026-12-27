import { prisma } from "../db";
import { sendePush } from "../push";
import { erstelleGutscheinMitAblauf } from "../wix/coupons";
import {
  type EingehendeInteraktionNachricht,
  type EingehendeNachricht,
  ladeMedia,
  ladeNutzerProfil,
  sendeDirektNachricht,
} from "./graph";
import {
  formuliereInteraktionCode,
  formuliereInteraktionFallback,
  formuliereInteraktionFolge,
  formuliereInteraktionKommentar,
} from "./interaktion_antwort";
import { leseNameAusHandle, leseNameAusText, spracheAusCaption, spracheDesReels } from "./namen";

/** Wix-Tag für Interaktions-Codes. */
const GUTSCHEIN_TAG = "Instagram-Interaktion";

/** Standard-Vorgaben, falls die Config-Zeile fehlt. */
const RABATT_VORGABE = 25;
const STUNDEN_VORGABE = 24;

/**
 * Sprache aller DMs zu einem Interaktions-Reel: die Sprache des Videos.
 *
 * Der Generator postet die deutsche und die englische Fassung getrennt, jede mit
 * Caption in ihrer Sprache - deutscher Hook-Text, deutsche DMs; englischer
 * Hook-Text, englische DMs. Maßgeblich ist die Caption: aus dem gespeicherten
 * Datensatz, sonst frisch von Instagram (ein nicht angemeldetes Reel hat noch
 * keinen Datensatz). Nur wenn beides fehlt, gilt der gespeicherte Wert, zuletzt
 * Englisch.
 */
async function spracheFuerReel(
  mediaId: string,
  datensatz?: { caption?: string | null; sprache?: string | null } | null,
): Promise<"de" | "en"> {
  const gespeichert =
    datensatz ??
    (await prisma.instagramMedia.findUnique({
      where: { id: mediaId },
      select: { caption: true, sprache: true },
    }));
  if (gespeichert?.caption?.trim()) return spracheDesReels(gespeichert);

  try {
    const { caption } = await ladeMedia(mediaId);
    if (caption?.trim()) return spracheAusCaption(caption);
  } catch (fehler) {
    console.warn("Interaktion: Caption des Reels nicht abrufbar", { mediaId, fehler });
  }
  return spracheDesReels(gespeichert);
}

/** Ist die Interaktions-Kampagne eingeschaltet? */
export async function istInteraktionEingeschaltet(): Promise<boolean> {
  const cfg = await prisma.interaktionConfig.findUnique({ where: { id: "default" } });
  return cfg?.enabled ?? true;
}

async function holeConfig(): Promise<{ rabattProzent: number; gueltigStunden: number }> {
  const cfg = await prisma.interaktionConfig.findUnique({ where: { id: "default" } });
  return {
    rabattProzent: cfg?.rabattProzent ?? RABATT_VORGABE,
    gueltigStunden: cfg?.gueltigStunden ?? STUNDEN_VORGABE,
  };
}

/**
 * Code im Format NAME-ABC: Vorname in Grossbuchstaben (ohne Akzente und
 * Sonderzeichen, höchstens 12 Zeichen) plus drei Buchstaben. Ohne verwertbaren
 * Namen lautet der Anfang "EC". Ist der Code bei Wix vergeben, wandelt
 * freierCode() ihn ab.
 */
export function baueInteraktionsCode(name: string | null): string {
  const basis =
    (name ?? "")
      .trim()
      .split(/\s+/)[0]
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^A-Za-z0-9]/g, "")
      .slice(0, 12)
      .toUpperCase() || "EC";

  const buchstaben = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  let suffix = "";
  for (let i = 0; i < 3; i++) {
    suffix += buchstaben[Math.floor(Math.random() * buchstaben.length)];
  }
  return `${basis}-${suffix}`;
}

/**
 * Verarbeitet ein geteiltes Reel als DM.
 *
 * Ablauf:
 *   1. Doppelsperre (messageId + igScopedId/mediaId)
 *   2. Reel als Interaktions-Kampagne erkannt?
 *   3. Nutzerprofil laden (Name + Follow-Status)
 *   4. Follow-Prüfung:
 *      - Following     → direkt Code senden (Schritt 5)
 *      - Not following → Folge-DM, Status "wartet_auf_folge"
 *      - Unknown       → Fallback-DM, Status "wartet_auf_folge_fallback"
 *   5. Gutschein bei Wix anlegen, Code-DM senden
 */
export async function verarbeiteInteraktionDm(
  nachricht: EingehendeInteraktionNachricht,
): Promise<void> {
  // Kampagne eingeschaltet?
  if (!(await istInteraktionEingeschaltet())) {
    console.log("Interaktion übersprungen: Kampagne ausgeschaltet");
    return;
  }

  // Optionaler Reel-Datensatz für reel-spezifische Einstellungen (Rabatt, Sprache).
  // Nicht registrierte Reels werden nicht blockiert — der Kommentar-Check ist
  // der eigentliche Filter. Explizit als andere Kampagne markierte Reels werden
  // jedoch übersprungen.
  const media = await prisma.instagramMedia.findUnique({
    where: { id: nachricht.reelMediaId },
    select: {
      id: true,
      kampagne: true,
      caption: true,
      sprache: true,
      interaktionRabatt: true,
      interaktionGueltigStunden: true,
    },
  });
  if (media?.kampagne && media.kampagne !== "interaktion") {
    console.log("Interaktion übersprungen: Reel gehört zu anderer Kampagne", {
      mediaId: nachricht.reelMediaId,
      kampagne: media.kampagne,
    });
    return;
  }

  const mediaId = nachricht.reelMediaId;

  // Doppelsperre 1: Message-ID (Meta-Wiederzustellung)
  const bestehendeNachricht = await prisma.interaktionTeilnahme.findUnique({
    where: { messageId: nachricht.messageId },
  });
  if (bestehendeNachricht) {
    console.log("Interaktion übersprungen: Nachricht schon verarbeitet (Wiederzustellung)");
    return;
  }

  // Doppelsperre 2: Person hat für dieses Reel schon einen Eintrag
  const bestehend = await prisma.interaktionTeilnahme.findUnique({
    where: { igScopedId_mediaId: { igScopedId: nachricht.senderId, mediaId } },
  });
  if (bestehend) {
    console.log("Interaktion übersprungen: Person hat für dieses Reel schon einen Eintrag", {
      mediaId,
      status: bestehend.status,
    });
    // Stilles Ignorieren: Eintrag existiert bereits. Trotzdem messageId-Sperre
    // anlegen, damit Wiederzustellungen keinen zweiten Insert versuchen.
    await prisma.interaktionTeilnahme.create({
      data: {
        igScopedId: `${nachricht.senderId}_dup`,
        mediaId,
        messageId: nachricht.messageId,
        status: "uebersprungen",
        hinweis: "Duplikat: Person hat schon einen Eintrag für dieses Reel.",
      },
    }).catch(() => {}); // Kann scheitern, wenn sogar die dup-ID existiert
    return;
  }

  const globalCfg = await holeConfig();
  const rabatt = media?.interaktionRabatt ?? globalCfg.rabattProzent;
  const stunden = media?.interaktionGueltigStunden ?? globalCfg.gueltigStunden;
  const sprache = await spracheFuerReel(mediaId, media);

  // Nutzerprofil: Name + Follow-Status
  let nameRaw: string | null = null;
  let isFollowing: boolean | null = null;
  try {
    const profil = await ladeNutzerProfil(nachricht.senderId);
    isFollowing = profil.isFollowing ?? null;
    nameRaw =
      (profil.name ? leseNameAusText(profil.name) : null) ??
      leseNameAusHandle(profil.username);
  } catch {
    // Profil nicht abrufbar — weiter ohne Name und mit unbekanntem Follow-Status
  }

  // Kommentar-Prüfung: Workflow nur auslösen, wenn die Person unter diesem Reel
  // kommentiert hat. So werden Reels aus einem anderen Grund geschickten DMs
  // von der Kampagne ausgeschlossen.
  const hatKommentiert = await prisma.instagramComment.findFirst({
    where: { mediaId, authorId: nachricht.senderId },
  });
  if (!hatKommentiert) {
    console.log("Interaktion: kein Kommentar gefunden, Aufforderung zu kommentieren", { mediaId });
    const teilnahme = await prisma.interaktionTeilnahme.create({
      data: {
        igScopedId: nachricht.senderId,
        mediaId,
        messageId: nachricht.messageId,
        status: "wartet_auf_kommentar",
        name: nameRaw,
      },
    });
    const kommentarDm = formuliereInteraktionKommentar(nameRaw, sprache);
    await sendeDirektNachricht(nachricht.senderId, kommentarDm).catch(async (err) => {
      await prisma.interaktionTeilnahme.update({
        where: { id: teilnahme.id },
        data: {
          status: "fehler",
          hinweis: `Kommentar-DM fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`,
        },
      });
    });
    return;
  }

  // Kommentar bestätigt → Zeile anlegen (nicht-unique messageId ist hier ok,
  // weil obige Prüfung schon sichergestellt hat, dass keine Zeile existiert)
  const teilnahme = await prisma.interaktionTeilnahme.create({
    data: {
      igScopedId: nachricht.senderId,
      mediaId,
      messageId: nachricht.messageId,
      status: "neu",
      name: nameRaw,
      folgeStatus:
        isFollowing === true
          ? "following"
          : isFollowing === false
            ? "not_following"
            : "unknown",
    },
  });

  console.log("Interaktion: Teilnahme angelegt", { mediaId, isFollowing });

  // Follow-Prüfung → Pfad entscheiden
  if (isFollowing === false) {
    const dm = formuliereInteraktionFolge(nameRaw, rabatt, sprache);
    try {
      await sendeDirektNachricht(nachricht.senderId, dm);
      await prisma.interaktionTeilnahme.update({
        where: { id: teilnahme.id },
        data: { status: "wartet_auf_folge" },
      });
    } catch (err) {
      await prisma.interaktionTeilnahme.update({
        where: { id: teilnahme.id },
        data: {
          status: "fehler",
          hinweis: `Folge-DM fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`,
        },
      });
    }
    return;
  }

  if (isFollowing === null) {
    const dm = formuliereInteraktionFallback(nameRaw, rabatt, sprache);
    try {
      await sendeDirektNachricht(nachricht.senderId, dm);
      await prisma.interaktionTeilnahme.update({
        where: { id: teilnahme.id },
        data: { status: "wartet_auf_folge_fallback" },
      });
    } catch (err) {
      await prisma.interaktionTeilnahme.update({
        where: { id: teilnahme.id },
        data: {
          status: "fehler",
          hinweis: `Fallback-DM fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`,
        },
      });
    }
    return;
  }

  // isFollowing === true → Code senden
  await sendeInteraktionsCode(teilnahme.id, nachricht.senderId, nameRaw, rabatt, stunden, sprache);

  // Push ans Dashboard
  await sendePush({
    titel: "Neue Interaktion",
    rumpf: `${nameRaw ?? nachricht.senderId} hat am Interaktions-Gewinnspiel teilgenommen.`,
    url: "/",
  }).catch(() => {});
}

/**
 * Erstellt den Wix-Coupon und sendet die Code-DM.
 * Wird sowohl beim Erst-DM (follow bestätigt) als auch beim Follow-up genutzt.
 */
export async function sendeInteraktionsCode(
  teilnahmeId: string,
  igScopedId: string,
  name: string | null,
  rabatt: number,
  stunden: number,
  sprache: "de" | "en",
): Promise<void> {
  const gueltigBis = new Date(Date.now() + stunden * 60 * 60 * 1000);
  const codeVorschlag = baueInteraktionsCode(name);

  let gutschein: { id: string; code: string };
  try {
    gutschein = await erstelleGutscheinMitAblauf({
      code: codeVorschlag,
      prozent: rabatt,
      ablaufZeitpunkt: gueltigBis,
      tag: GUTSCHEIN_TAG,
    });
  } catch (err) {
    await prisma.interaktionTeilnahme.update({
      where: { id: teilnahmeId },
      data: {
        status: "fehler",
        hinweis: `Gutschein konnte nicht erstellt werden: ${err instanceof Error ? err.message : String(err)}`,
      },
    });
    return;
  }

  const dm = formuliereInteraktionCode(name, gutschein.code, rabatt, gueltigBis, sprache);

  let dmFehler: string | undefined;
  try {
    await sendeDirektNachricht(igScopedId, dm);
  } catch (err) {
    dmFehler = err instanceof Error ? err.message : String(err);
  }

  await prisma.interaktionTeilnahme.update({
    where: { id: teilnahmeId },
    data: {
      status: dmFehler ? "fehler" : "code_gesendet",
      code: gutschein.code,
      codeId: gutschein.id,
      codeGueltigBis: gueltigBis,
      codeGesendetAm: dmFehler ? null : new Date(),
      hinweis: dmFehler ? `Code erstellt (${gutschein.code}), DM fehlgeschlagen: ${dmFehler}` : null,
    },
  });
}

/**
 * Verarbeitet eine Folge-Antwort (Textnachricht nach Folge-DM oder Fallback).
 *
 * Schaut, ob die Person einen offenen Interaktions-Eintrag hat und ob die
 * Antwort wie "done", "ja", "yes" o. Ä. aussieht.
 */
export async function verarbeiteInteraktionAntwort(
  nachricht: EingehendeNachricht,
): Promise<boolean> {
  if (!(await istInteraktionEingeschaltet())) return false;

  // Ist es eine Bestätigungs-Antwort?
  const bestaetigt =
    /\b(done|ja|yes|yeah|yep|sure|ok|okay|folge\w*|follow\w*|gefolgt|erledigt|fertig|gemacht|klar|jep|jup|japp|jawohl|si|oui)\b/i.test(
      nachricht.text.trim(),
    );
  if (!bestaetigt) return false;

  // Offene Teilnahme suchen
  const offen = await prisma.interaktionTeilnahme.findFirst({
    where: {
      igScopedId: nachricht.senderId,
      status: { in: ["wartet_auf_kommentar", "wartet_auf_folge", "wartet_auf_folge_fallback"] },
    },
    orderBy: { createdAt: "desc" },
  });
  if (!offen) return false;

  const media = await prisma.instagramMedia.findUnique({
    where: { id: offen.mediaId },
    select: {
      caption: true,
      sprache: true,
      interaktionRabatt: true,
      interaktionGueltigStunden: true,
    },
  });

  const globalCfg = await holeConfig();
  const rabatt = media?.interaktionRabatt ?? globalCfg.rabattProzent;
  const stunden = media?.interaktionGueltigStunden ?? globalCfg.gueltigStunden;
  const sprache = await spracheFuerReel(offen.mediaId, media);

  // Bei Kommentar-Status: erneut prüfen, ob die Person inzwischen kommentiert hat
  if (offen.status === "wartet_auf_kommentar") {
    const hatKommentiert = await prisma.instagramComment.findFirst({
      where: { mediaId: offen.mediaId, authorId: nachricht.senderId },
    });
    if (!hatKommentiert) {
      const kommentarDm = formuliereInteraktionKommentar(offen.name, sprache);
      await sendeDirektNachricht(nachricht.senderId, kommentarDm).catch(() => {});
      return true;
    }

    // Kommentar vorhanden → Follow-Check durchführen
    let isFollowing: boolean | null = null;
    try {
      const profil = await ladeNutzerProfil(nachricht.senderId);
      isFollowing = profil.isFollowing ?? null;
    } catch {}

    if (isFollowing === false) {
      const dm = formuliereInteraktionFolge(offen.name, rabatt, sprache);
      await sendeDirektNachricht(nachricht.senderId, dm).catch(() => {});
      await prisma.interaktionTeilnahme.update({
        where: { id: offen.id },
        data: { status: "wartet_auf_folge", folgeStatus: "not_following" },
      });
      return true;
    }

    if (isFollowing === null) {
      const dm = formuliereInteraktionFallback(offen.name, rabatt, sprache);
      await sendeDirektNachricht(nachricht.senderId, dm).catch(() => {});
      await prisma.interaktionTeilnahme.update({
        where: { id: offen.id },
        data: { status: "wartet_auf_folge_fallback", folgeStatus: "unknown" },
      });
      return true;
    }

    // isFollowing === true → Code senden
    await sendeInteraktionsCode(offen.id, nachricht.senderId, offen.name, rabatt, stunden, sprache);
    await sendePush({
      titel: "Interaktion: Code gesendet",
      rumpf: `${offen.name ?? nachricht.senderId} hat bestätigt, Code wurde verschickt.`,
      url: "/",
    }).catch(() => {});
    return true;
  }

  // Der Code gibt es nur für Follower: vor dem Versand den Follow-Status erneut
  // prüfen, auch wenn die Person nur "Done" geantwortet hat.
  if (offen.status === "wartet_auf_folge" || offen.status === "wartet_auf_folge_fallback") {
    let isFollowing: boolean | null = null;
    try {
      const profil = await ladeNutzerProfil(nachricht.senderId);
      isFollowing = profil.isFollowing ?? null;
    } catch {
      // Weiter, wenn Profil nicht abrufbar
    }

    if (isFollowing === false) {
      // Immer noch kein Follow — erneut freundlich darauf hinweisen
      const dm = formuliereInteraktionFolge(offen.name, rabatt, sprache);
      await sendeDirektNachricht(nachricht.senderId, dm).catch(() => {});
      await prisma.interaktionTeilnahme.update({
        where: { id: offen.id },
        data: { status: "wartet_auf_folge", folgeStatus: "not_following" },
      });
      return true;
    }
  }

  await sendeInteraktionsCode(
    offen.id,
    nachricht.senderId,
    offen.name,
    rabatt,
    stunden,
    sprache,
  );

  // Push ans Dashboard
  await sendePush({
    titel: "Interaktion: Code gesendet",
    rumpf: `${offen.name ?? nachricht.senderId} hat bestätigt, Code wurde verschickt.`,
    url: "/",
  }).catch(() => {});

  return true;
}
