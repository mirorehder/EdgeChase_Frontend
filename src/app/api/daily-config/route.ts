import { NextRequest, NextResponse } from "next/server";
import { getDailySettings, saveDailySettings, type DailySettings } from "@/lib/dailyConfig";
import { logActivity } from "@/lib/activity";
import { trackFromRequest } from "@/lib/trackParam";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  return NextResponse.json(await getDailySettings(trackFromRequest(request)));
}

export async function PUT(request: NextRequest) {
  try {
    const track = trackFromRequest(request);
    const patch = (await request.json()) as Partial<DailySettings>;
    const saved = await saveDailySettings(patch, track);
    await logActivity("Vorgaben für den Tageslauf geändert.", { track });
    return NextResponse.json(saved);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
