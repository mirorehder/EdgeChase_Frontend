import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { planDailyJob, planViralRun } from "@/lib/pipeline";
import { baseUrlFromRequest, starteWartende, weckeWartende } from "@/lib/dispatch";
import { logActivity } from "@/lib/activity";
import { ZEITPLAN_SPARTEN } from "@/lib/viralSchedule";
import { erlaubteTrackKeys, type Track } from "@/lib/trackClient";
import { holeRueckstandNach } from "@/lib/postAuto";
import { bibliotheksStand } from "@/lib/soundBibliothek";
import { fuelleSoundBibliothek } from "@/lib/soundRefresh";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

/** Ein Plan von heute frueh gilt noch fuer ~20 Stunden - gestern frueh nicht mehr. */
const HEUTE_FENSTER_MS = 20 * 60 * 60 * 1000;
/** So alt darf der letzte Sound-Zufluss sein, bevor nachgeholt wird. */
const SOUNDS_ALT_MS = 30 * 60 * 60 * 1000;

async function heuteGeplant(track: Track): Promise<boolean> {
  const n = await prisma.promoVideo.count({
    where: {
      track,
      origin: "scheduled",
      createdAt: { gte: new Date(Date.now() - HEUTE_FENSTER_MS) },
    },
  });
  return n > 0;
}

/**
 * Das Sicherheitsnetz unter dem Tageslauf (laeuft eine Stunde nach /api/cron).
 *
 * Der Tageslauf kann an vielen Stellen steckenbleiben: die Zeitgrenze reisst,
 * ein Gemini-Aufruf haengt, ein Anstoss geht verloren. Fruehere Tage zeigten
 * es: kein Video geplant, ein Auftrag blieb tagelang auf "wartet", die Sounds
 * wurden nicht mehr aufgefuellt - und erst das Oeffnen des Dashboards oder ein
 * externer Pinger brachte es wieder in Gang. Dieser Lauf macht genau das, ohne
 * dass jemand etwas tun muss, und ist harmlos, wenn alles schon lief:
 *
 *  1. Liegengebliebene Auftraege wecken und anstossen.
 *  2. Jede Sparte, die heute noch keinen Auftrag hat, noch einmal planen.
 *  3. Was fertig gerendert, aber nicht gepostet ist, nachposten.
 *  4. Sounds auffuellen, wenn der letzte Zufluss zu lange her ist.
 *
 * Er legt nie etwas doppelt an: geplant wird nur, wo heute noch nichts steht.
 */
export async function GET(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  if (authHeader !== `Bearer ${env.cronSecret}`) {
    return NextResponse.json({ error: "Nicht autorisiert." }, { status: 401 });
  }

  const baseUrl = baseUrlFromRequest(request);
  const getan: string[] = [];

  // 1. Liegengebliebenes zuerst.
  const geweckt = await weckeWartende(baseUrl).catch(() => null);
  if (geweckt) getan.push("liegengebliebenen Auftrag angestossen");

  // 2. Nachplanen, wo heute nichts entstanden ist.
  const erlaubt = new Set(erlaubteTrackKeys());

  if (erlaubt.has("promo") && !(await heuteGeplant("promo").catch(() => true))) {
    try {
      const jobId = await planDailyJob();
      if (jobId) getan.push("Promo-Video nachgeplant");
    } catch (err) {
      await logActivity(
        `Nachhol-Lauf: Tageslauf fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`,
        { level: "error" },
      );
    }
  }

  for (const sparte of ZEITPLAN_SPARTEN.filter((s) => erlaubt.has(s))) {
    if (await heuteGeplant(sparte).catch(() => true)) continue;
    const ergebnis = await planViralRun(sparte).catch((err) => ({
      jobIds: [] as string[],
      hinweis: err instanceof Error ? err.message : String(err),
    }));
    if (ergebnis.jobIds.length) getan.push(`${sparte}: ${ergebnis.jobIds.length} Auftrag/Auftraege nachgeplant`);
  }

  const gestartet = await starteWartende(baseUrl).catch(() => null);
  if (gestartet) getan.push("wartenden Auftrag gestartet");

  // 3. Fertig, aber nicht gepostet.
  await holeRueckstandNach().catch((err) =>
    logActivity(
      `Nachhol-Lauf: Rueckstand beim Posten nicht nachgeholt: ${err instanceof Error ? err.message : String(err)}`,
      { level: "error" },
    ),
  );

  // 4. Sounds - zuletzt, das dauert am laengsten.
  const stand = await bibliotheksStand().catch(() => null);
  const alt = stand
    ? !stand.letzteAufnahme || Date.now() - stand.letzteAufnahme.getTime() > SOUNDS_ALT_MS
    : false;
  if (alt) {
    try {
      const r = await fuelleSoundBibliothek();
      getan.push(r.status === 200 ? "Sounds aufgefuellt" : `Sound-Zufluss fehlgeschlagen (${r.status})`);
    } catch (err) {
      await logActivity(
        `Nachhol-Lauf: Sound-Zufluss abgebrochen: ${err instanceof Error ? err.message : String(err)}`,
        { level: "error" },
      );
    }
  }

  if (getan.length) {
    await logActivity(`Nachhol-Lauf: ${getan.join("; ")}.`);
  }

  return NextResponse.json({ getan });
}
