import { NextRequest, NextResponse } from "next/server";
import { env } from "@/lib/env";
import { planDailyJob, planViralRun } from "@/lib/pipeline";
import { baseUrlFromRequest, dispatchSoundRefresh, starteWartende, weckeWartende } from "@/lib/dispatch";
import { logActivity } from "@/lib/activity";
import { ZEITPLAN_SPARTEN } from "@/lib/viralSchedule";
import { erlaubteTrackKeys } from "@/lib/trackClient";
import { holeRueckstandNach } from "@/lib/postAuto";
import { bibliotheksStand } from "@/lib/soundBibliothek";

// Abgleich, Analyse und Zusammenstellung brauchen mehr als den Vercel-
// Standardwert von 10 Sekunden. Gerendert wird hier nicht mehr.
export const maxDuration = 300;

/**
 * Der einzige Zeitplan-Aufruf des Tages: erstellt das Video jeder Sparte, und
 * gepostet wird direkt nach dem Render (kein zweiter Zeitplan, kein Pinger).
 *
 * Der Tarif erlaubt nur einen, deshalb hängen alle Sparten daran. Diese Route
 * plant nur: sie gleicht die Bibliothek ab, stellt die Videos zusammen und
 * legt die Aufträge an. Gerendert wird danach in eigenen Ausführungen, eine je
 * Video - jede mit ihren eigenen 300 Sekunden.
 *
 * Warum das so getrennt ist: solange das Werbevideo hier noch selbst gerendert
 * wurde, war die Zeitgrenze oft schon erreicht, bevor die viralen Edits
 * angestossen werden konnten. Sie blieben dann bis zum Folgetag auf "wartet"
 * stehen. Jetzt wird der erste Auftrag angestossen, sobald es einen gibt, und
 * jeder fertige Auftrag holt den nächsten nach.
 */
export async function GET(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  if (authHeader !== `Bearer ${env.cronSecret}`) {
    return NextResponse.json({ error: "Nicht autorisiert." }, { status: 401 });
  }

  const baseUrl = baseUrlFromRequest(request);

  // Ein liegengebliebener Auftrag vom Vortag geht als Erstes wieder los.
  await weckeWartende(baseUrl).catch(() => null);

  // Nur die Sparten dieses Deployments (GENERATOR_TRACKS): so planen zwei
  // getrennte Apps (z.B. EdgeChase und Doc Meiro) nicht beide dieselben
  // Sparten und erzeugen nichts doppelt.
  const erlaubt = new Set(erlaubteTrackKeys());

  // Erstellen und Posten sind ein Ablauf: ein Video geht direkt nach dem Render
  // raus. Was dabei gestern oder vorgestern gescheitert ist, wird zuerst
  // nachgeholt. Der Normalfall postet längst sofort; das hier ist nur das Netz
  // darunter, und es fasst weder Altbestand noch Videos an, deren drei
  // Versuche aufgebraucht sind.
  await holeRueckstandNach().catch((err) =>
    logActivity(
      `Rückstand beim Posten konnte nicht nachgeholt werden: ${err instanceof Error ? err.message : String(err)}`,
      { level: "error" },
    ),
  );

  // Der Waechter: bleibt der Zufluss aus, steht es im Protokoll, bevor die
  // Posts wieder bei den immer gleichen Sounds landen.
  await bibliotheksStand()
    .then(async (stand) => {
      const tageAlt = stand.letzteAufnahme
        ? (Date.now() - stand.letzteAufnahme.getTime()) / 86_400_000
        : Infinity;
      if (stand.brauchbar < 5 || tageAlt > 3) {
        await logActivity(
          `Sound-Bibliothek schwach: ${stand.brauchbar} brauchbare Sounds, letzter Zufluss ` +
            `${Number.isFinite(tageAlt) ? `vor ${Math.round(tageAlt)} Tagen` : "noch nie"}.`,
          { level: "error" },
        );
      }
    })
    .catch(() => null);

  // Die Sound-Bibliothek wird taeglich aufgefuellt: die frischen Trend-Sounds
  // werden in einer eigenen Ausfuehrung geholt und bewertet (eigene 300 s).
  await dispatchSoundRefresh(baseUrl).catch(() => null);

  let jobId: string | null = null;
  let promoFehler: string | null = null;

  // Die beiden Sparten dürfen sich nicht gegenseitig aufhalten: scheitert das
  // Promo-Video, sollen die Edits trotzdem entstehen. Nur wenn diese App die
  // Promo-Sparte überhaupt bedient.
  if (erlaubt.has("promo")) {
    try {
      jobId = await planDailyJob();
    } catch (err) {
      promoFehler = err instanceof Error ? err.message : String(err);
      await logActivity(`Tageslauf fehlgeschlagen: ${promoFehler}`, { level: "error" });
    }
  }

  // Die deutsche Fassung des Promo-Videos: eigene Vorgaben, eigener Schalter
  // (standardmaessig aus). Scheitert sie, laufen die anderen weiter.
  if (erlaubt.has("promo_de")) {
    try {
      await planDailyJob(undefined, "promo_de");
    } catch (err) {
      await logActivity(
        `Tageslauf (Deutsch) fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`,
        { level: "error", track: "promo_de" },
      );
    }
  }

  // Sofort anstossen, nicht erst am Ende: die Planung der Reels-Sparten ruft
  // für jedes Konzept Gemini auf und kann selbst Minuten dauern.
  const zuerst = await starteWartende(baseUrl).catch(() => null);

  // Jede Sparte mit Zeitplan wird einzeln geplant. Eine abgeschaltete meldet
  // das nur und kostet nichts; scheitert eine, laufen die anderen weiter -
  // sonst risse ein Konzeptfehler in einer Sparte den ganzen Tag mit.
  const viral = { jobIds: [] as string[], hinweis: undefined as string | undefined };
  for (const sparte of ZEITPLAN_SPARTEN.filter((s) => erlaubt.has(s))) {
    const ergebnis = await planViralRun(sparte).catch((err) => ({
      jobIds: [] as string[],
      hinweis: err instanceof Error ? err.message : String(err),
    }));
    viral.jobIds.push(...ergebnis.jobIds);
    if (!viral.hinweis && ergebnis.hinweis) viral.hinweis = ergebnis.hinweis;
  }

  // Falls der Render des Werbevideos schneller fertig war als diese Planung,
  // ist die Kette ins Leere gelaufen - dann geht es hier weiter.
  const danach = await starteWartende(baseUrl).catch(() => null);

  return NextResponse.json({
    jobId,
    promoFehler,
    reelAuftraege: viral.jobIds.length,
    hinweis: viral.hinweis,
    gestartet: zuerst ?? danach ?? null,
  });
}
