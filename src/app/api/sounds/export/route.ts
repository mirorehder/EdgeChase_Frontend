import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";

export const dynamic = "force-dynamic";

/**
 * Die Sound-Bibliothek als Lesezugriff für andere Generatoren (z. B. die
 * Action-Sparte im Overground-Generator, der eine eigene Datenbank hat).
 *
 * Geschützt mit einem EIGENEN Schlüssel (SOUND_EXPORT_KEY), nicht mit dem
 * Zeitplan-Schlüssel: wer ihn hat, kann die Liste lesen und sonst nichts.
 * Fehlt die Variable, ist der Zugang zu.
 *
 * Geliefert werden nur Sounds, die verwendbar sind: aktiv, nicht von Hand auf
 * "schlecht" gestellt, nicht als untauglich bewertet. Alles andere fehlt in der
 * Liste - der Empfänger legt Sounds, die nicht mehr auftauchen, still.
 */
function schluesselGueltig(request: NextRequest): boolean {
  const soll = process.env.SOUND_EXPORT_KEY;
  if (!soll || soll.length < 24) return false;
  const bearer = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  const key = request.headers.get("x-api-key") ?? bearer;
  return key === soll;
}

export async function GET(request: NextRequest) {
  if (!schluesselGueltig(request)) {
    return NextResponse.json({ error: "Nicht berechtigt." }, { status: 401 });
  }
  const zeilen = await prisma.soundBibliothek.findMany({
    where: {
      status: "aktiv",
      // Ausdruecklich mit null: "not" laesst Zeilen ohne Wert in SQL sonst weg.
      AND: [
        { OR: [{ urteil: null }, { urteil: { not: "schlecht" } }] },
        { OR: [{ tauglich: null }, { tauglich: true }] },
      ],
    },
    orderBy: [{ druck: { sort: "desc", nulls: "last" } }],
  });
  return NextResponse.json({
    erzeugtAm: new Date().toISOString(),
    anzahl: zeilen.length,
    sounds: zeilen.map((r) => ({
      audioId: r.audioId,
      titel: r.titel,
      kuenstler: r.kuenstler,
      dauerMs: r.dauerMs,
      alterTage: r.alterTage,
      druck: r.druck,
      startStaerke: r.startStaerke,
      saisonal: r.saisonal,
      tauglich: r.tauglich,
      vibeTags: r.vibeTags,
      vibeBeschreibung: r.vibeBeschreibung,
      bewertet: r.bewertetAt != null,
      trendRang: r.trendRang,
      urteil: r.urteil,
      viralLied: r.viralLied,
    })),
  });
}
