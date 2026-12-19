import { NextRequest, NextResponse } from "next/server";
import { env } from "@/lib/env";
import { pruefeEinloesungen } from "@/lib/instagram/einloesungen";

/**
 * Tägliche Einlösungs-Prüfung: fragt bei Wix nach, welche Instagram-Codes
 * benutzt wurden, und vermerkt es für das Dashboard. Verschickt KEINE
 * Nachrichten.
 *
 * Gleiche Berechtigungsprüfung wie /api/process. Aufgerufen einmal am Tag
 * durch den Vercel-Zeitplan in vercel.json.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const maxDuration = 300;

function istBerechtigt(request: NextRequest): boolean {
  const secret = env.cronSecret;
  return (
    request.headers.get("x-api-key") === secret ||
    request.headers.get("authorization") === `Bearer ${secret}`
  );
}

async function lauf(request: NextRequest) {
  if (!istBerechtigt(request)) {
    return NextResponse.json({ error: "Nicht autorisiert." }, { status: 401 });
  }

  return NextResponse.json(await pruefeEinloesungen());
}

export async function POST(request: NextRequest) {
  return lauf(request);
}

/** Damit der Vercel-Zeitplan die Route aufrufen kann. */
export async function GET(request: NextRequest) {
  return lauf(request);
}
