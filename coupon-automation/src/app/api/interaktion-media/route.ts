import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { ladeMedia } from "@/lib/instagram/graph";
import { spracheAusCaption } from "@/lib/instagram/namen";

/**
 * Registriert ein Reel als Interaktions-Kampagne.
 *
 * Wird vom Content-Generator aufgerufen, wenn ein neues Interaktions-Reel
 * veröffentlicht wird. Speichert die Medien-ID mit kampagne="interaktion"
 * in InstagramMedia, damit der Webhook-Handler das Reel erkennt.
 *
 * Authentifizierung: identisch zu /api/promo-media (x-api-key mit
 * CRON_SECRET oder PROMO_MEDIA_SECRET).
 */

function istBerechtigt(request: NextRequest): boolean {
  const key = request.headers.get("x-api-key") ?? "";
  const promo = env.promoMediaSecret;
  return key === env.cronSecret || (promo !== null && key === promo);
}

export async function POST(request: NextRequest) {
  if (!istBerechtigt(request)) {
    return NextResponse.json({ error: "Nicht berechtigt." }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Ungültiger JSON-Body." }, { status: 400 });
  }

  const { mediaId, kampagne, rabattProzent, gueltigStunden } = body as {
    mediaId?: string;
    kampagne?: string;
    rabattProzent?: number;
    gueltigStunden?: number;
  };

  if (!mediaId || typeof mediaId !== "string") {
    return NextResponse.json({ error: "mediaId fehlt." }, { status: 400 });
  }

  if (kampagne !== "interaktion") {
    return NextResponse.json(
      { error: "kampagne muss 'interaktion' sein." },
      { status: 400 },
    );
  }

  // Caption holen: sie legt die Sprache der DMs fest (deutsches Video -> deutsche
  // DMs, englisches -> englische). Klappt der Abruf nicht, wird beim ersten
  // geteilten Reel erneut abgerufen - die Anmeldung scheitert daran nicht.
  let caption = "";
  let permalink: string | null = null;
  try {
    const daten = await ladeMedia(mediaId);
    caption = daten.caption ?? "";
    permalink = daten.permalink ?? null;
  } catch (fehler) {
    console.warn("interaktion-media: Caption nicht abrufbar", { mediaId, fehler });
  }
  const sprache = caption ? spracheAusCaption(caption) : "en";

  const media = await prisma.instagramMedia.upsert({
    where: { id: mediaId },
    create: {
      id: mediaId,
      caption,
      permalink,
      istAktion: false,
      sprache,
      kampagne: "interaktion",
      interaktionRabatt: typeof rabattProzent === "number" ? rabattProzent : null,
      interaktionGueltigStunden: typeof gueltigStunden === "number" ? gueltigStunden : null,
    },
    update: {
      ...(caption ? { caption, permalink, sprache } : {}),
      kampagne: "interaktion",
      interaktionRabatt: typeof rabattProzent === "number" ? rabattProzent : undefined,
      interaktionGueltigStunden:
        typeof gueltigStunden === "number" ? gueltigStunden : undefined,
    },
  });

  console.log("interaktion-media: angemeldet", { mediaId: media.id, sprache: media.sprache });
  return NextResponse.json({
    ok: true,
    mediaId: media.id,
    kampagne: media.kampagne,
    sprache: media.sprache,
  });
}
