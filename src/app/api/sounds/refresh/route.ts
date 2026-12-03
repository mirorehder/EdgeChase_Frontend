import { NextRequest, NextResponse } from "next/server";
import { istBerechtigt } from "@/lib/ingestAuth";
import { fuelleSoundBibliothek } from "@/lib/soundRefresh";

// Herunterladen und Hoeren (Gemini) der neuen Sounds.
export const maxDuration = 300;
export const dynamic = "force-dynamic";

/**
 * Taegliche Auffuellung der Sound-Bibliothek. Wird vom Tageslauf (Cron)
 * angestossen; von Hand geht es auch (mit dem Zugangsschluessel). Die Arbeit
 * selbst steht in lib/soundRefresh.
 */
async function auffuellen(request: NextRequest) {
  if (!istBerechtigt(request)) {
    return NextResponse.json({ error: "Nicht berechtigt." }, { status: 401 });
  }
  const { status, body } = await fuelleSoundBibliothek();
  return NextResponse.json(body, { status });
}

export const GET = auffuellen;
export const POST = auffuellen;
