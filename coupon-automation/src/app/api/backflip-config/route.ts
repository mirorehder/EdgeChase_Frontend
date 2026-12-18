import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";

/**
 * Ein-Aus-Schalter der Backflip-Warteliste.
 *
 * Wird wie /api/config aus der Übersichtsseite bedient und kennt deshalb keine
 * eigene Anmeldung. Umgelegt wird nur dieser eine Wert - keine Daten, keine
 * Kosten.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const cfg = await prisma.backflipConfig.findUnique({ where: { id: "default" } });
  return NextResponse.json({ enabled: cfg?.enabled ?? true });
}

export async function PUT(request: NextRequest) {
  try {
    const koerper = (await request.json()) as { enabled?: unknown };
    if (typeof koerper.enabled !== "boolean") {
      return NextResponse.json({ error: "enabled muss true oder false sein." }, { status: 400 });
    }
    const cfg = await prisma.backflipConfig.upsert({
      where: { id: "default" },
      create: { id: "default", enabled: koerper.enabled },
      update: { enabled: koerper.enabled },
    });
    return NextResponse.json({ enabled: cfg.enabled });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
