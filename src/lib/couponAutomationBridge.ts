import { basisSparte, type Track } from "./trackClient";
import { logActivity } from "./activity";

/**
 * Meldet ein frisch gepostetes Interaktions-Reel beim Gutschein-Automaten
 * (Nachbar-App), damit der den Ablauf "Video per DM schicken -> Folgen pruefen
 * -> Rabattcode" fuer genau dieses Reel kennt.
 *
 * Bewusst NICHT /api/promo-media: das ist der Weg der Promo-Reels
 * ("kommentiere deinen Namen"). Ein Interaktions-Reel dort anzumelden hiesse,
 * dass der Automat jeden Kommentar darunter mit einem Namens-Gutschein
 * beantwortet - der falsche Ablauf. Deshalb ein eigener Pfad.
 *
 * Aus, solange COUPON_INTERAKTION_AKTIV nicht auf "1" steht: der Automat muss
 * die Route /api/interaktion-media erst kennen. Ohne Anbindung wird still
 * uebersprungen; jeder Fehler wird nur protokolliert und nie weitergereicht -
 * ein Post darf daran nie scheitern.
 *
 * Vereinbarung (Koerper): { mediaId, kampagne: "interaktion", rabattProzent: 25,
 * gueltigStunden: 24 }. Zugriff mit COUPON_AUTOMATION_SECRET im Kopf x-api-key.
 */
const TIMEOUT_MS = 8_000;
export const INTERAKTION_RABATT_PROZENT = 25;
export const INTERAKTION_GUELTIG_STUNDEN = 24;

/** So oft wird eine Anmeldung versucht, bevor sie als fehlgeschlagen gilt. */
const VERSUCHE = 3;
const PAUSEN_MS = [0, 1_500, 4_000];

type PostErgebnis = { ok: true } | { ok: false; grund: string };

/**
 * Schickt die Anmeldung mit Wiederholungen. Sie ist jetzt der EINZIGE Weg, auf
 * dem der Gutschein-Automat ein Reel als Kampagne kennenlernt (er sucht nicht
 * mehr in Bildunterschrift oder Video), ein einmaliger Netzfehler darf sie
 * also nicht verlieren. Wiederholt wird bei Netzfehlern und 5xx/429; ein 4xx
 * (falsches Geheimnis, falsche ID) wuerde sich nicht aendern und bricht sofort ab.
 */
async function meldeMitWiederholung(
  url: string,
  secret: string,
  pfad: string,
  body: unknown,
): Promise<PostErgebnis> {
  let letzterGrund = "unbekannt";
  for (let versuch = 0; versuch < VERSUCHE; versuch++) {
    if (PAUSEN_MS[versuch]) await new Promise((r) => setTimeout(r, PAUSEN_MS[versuch]));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(`${url}${pfad}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": secret },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (res.ok) return { ok: true };
      const text = await res.text().catch(() => "");
      letzterGrund = `HTTP ${res.status}. ${text.slice(0, 200)}`;
      if (res.status < 500 && res.status !== 429) return { ok: false, grund: letzterGrund };
    } catch (fehler) {
      letzterGrund = fehler instanceof Error ? fehler.message : String(fehler);
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, grund: `${letzterGrund} (nach ${VERSUCHE} Versuchen)` };
}

export async function meldeInteraktionsReel(
  track: Track,
  mediaId: string,
  videoId: string,
): Promise<void> {
  if (basisSparte(track) !== "interaktion") return;
  if (process.env.COUPON_INTERAKTION_AKTIV !== "1") return;

  const url = process.env.COUPON_AUTOMATION_URL?.trim().replace(/\/+$/, "");
  const secret = process.env.COUPON_AUTOMATION_SECRET?.trim();
  if (!url || !secret) return;

  const ergebnis = await meldeMitWiederholung(url, secret, "/api/interaktion-media", {
    mediaId,
    kampagne: "interaktion",
    rabattProzent: INTERAKTION_RABATT_PROZENT,
    gueltigStunden: INTERAKTION_GUELTIG_STUNDEN,
  });
  if (!ergebnis.ok) {
    await logActivity(
      `Gutschein-Automat: Anmeldung von ${mediaId} als Interaktions-Reel fehlgeschlagen - ` +
        `ohne Anmeldung antwortet der Automat nicht auf geteilte Videos. ${ergebnis.grund}`,
      { level: "error", track, videoId },
    );
    return;
  }
  await logActivity(`Gutschein-Automat: Media-ID ${mediaId} als Interaktions-Reel angemeldet.`, {
    track,
    videoId,
  });
}

/**
 * Meldet ein frisch gepostetes PROMO-Reel ("kommentiere deinen Namen") beim
 * Gutschein-Automaten (Nachbar-App), der die Media-ID als Promo-Reel eintraegt.
 * Das ist der einzige Weg der Erkennung: der Automat sucht nicht mehr in
 * Bildunterschrift oder Video nach Stichworten.
 *
 * Nur fuer die Promo-Sparte. Sind COUPON_AUTOMATION_URL oder
 * COUPON_AUTOMATION_SECRET nicht gesetzt, wird still uebersprungen; jeder
 * Fehler wird (sichtbar im Aktivitaetsprotokoll) gemeldet und nie weitergereicht -
 * ein Post darf daran nie scheitern. Im Dashboard des Automaten laesst sich ein
 * nicht angemeldetes Reel von Hand umschalten.
 */
export async function meldeAlsPromoReel(
  track: Track,
  mediaId: string,
  videoId: string,
): Promise<void> {
  if (basisSparte(track) !== "promo") return;

  const url = process.env.COUPON_AUTOMATION_URL?.trim().replace(/\/+$/, "");
  const secret = process.env.COUPON_AUTOMATION_SECRET?.trim();
  if (!url || !secret) return;

  const ergebnis = await meldeMitWiederholung(url, secret, "/api/promo-media", { mediaId });
  if (!ergebnis.ok) {
    await logActivity(
      `Gutschein-Automat: Anmeldung von ${mediaId} als Promo-Reel fehlgeschlagen - ` +
        `ohne Anmeldung antwortet der Automat nicht auf Kommentare. ${ergebnis.grund}`,
      { level: "error", track, videoId },
    );
    return;
  }
  await logActivity(`Gutschein-Automat: Media-ID ${mediaId} als Promo-Reel angemeldet.`, {
    track,
    videoId,
  });
}
