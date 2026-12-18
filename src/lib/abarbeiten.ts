import { prisma } from "./db";
import { logActivity } from "./activity";
import { processJob } from "./pipeline";
import { posteFertigesVideo } from "./postAuto";
import { RENDER_LEBT_MS, WIEDERBELEBUNG_BIS_MS } from "./dispatch";
import { erlaubteTrackKeys, type Track } from "./trackClient";

/**
 * So viel Zeit braucht ein Auftrag mindestens bis zum Ende: Zusammenstellung
 * ist schon geschehen, Render 1 bis 2 Minuten, Hochladen und Posten bis zu
 * einer weiteren. Bleibt weniger, wird gar nicht erst begonnen - ein
 * abgeschnittener Render waere verlorene Arbeit.
 */
const MIN_ZEIT_JE_AUFTRAG_MS = 170_000;

/**
 * Bearbeitet wartende Auftraege direkt in dieser Ausfuehrung - ohne HTTP-Kette.
 *
 * Warum nicht mehr per Selbstaufruf: Vercel verfolgt, durch wie viele
 * Ausfuehrungen eine Anfrage schon gereicht wurde, und lehnt sie ab einer
 * Tiefe von etwa fuenf mit 508 INFINITE_LOOP_DETECTED ab. Die alte Kette
 * (Zeitplan -> Auftrag 1 -> Auftrag 2 -> ... -> Posten -> Gutschein-Anmeldung)
 * riss dadurch nach wenigen Auftraegen, die uebrigen blieben auf "wartet", bis
 * jemand das Dashboard oeffnete. Hier beginnt jede Anfrage bei Tiefe 1: der
 * Cron ruft diese Funktion auf, rendert selbst und postet selbst.
 *
 * Es gilt dieselbe Absicherung wie sonst: nur Sparten dieser App, ein laufender
 * Render wird nicht gestoert, ein aufgegebener (zwei Stunden alt) nicht mehr
 * angefasst.
 */
export async function arbeiteWartendeAb(endeMs: number): Promise<string[]> {
  const erledigt: string[] = [];
  const eigene = { in: erlaubteTrackKeys() };
  let verpasst = 0;

  while (endeMs - Date.now() >= MIN_ZEIT_JE_AUFTRAG_MS) {
    const jetzt = Date.now();

    const laeuft = await prisma.promoVideo.findFirst({
      where: { track: eigene, status: "rendering", claimedAt: { gt: new Date(jetzt - RENDER_LEBT_MS) } },
      select: { id: true },
    });
    if (laeuft) break;

    // Aufgegebene Renders: erneut versuchen, solange sie nicht zu alt sind.
    const haengend = await prisma.promoVideo.findFirst({
      where: {
        track: eigene,
        status: "rendering",
        OR: [{ claimedAt: null }, { claimedAt: { lt: new Date(jetzt - RENDER_LEBT_MS) } }],
        createdAt: { gt: new Date(jetzt - WIEDERBELEBUNG_BIS_MS) },
      },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    const wartend = haengend
      ? null
      : await prisma.promoVideo.findFirst({
          where: { track: eigene, status: "queued" },
          orderBy: { createdAt: "asc" },
          select: { id: true },
        });
    const id = haengend?.id ?? wartend?.id;
    if (!id) break;

    // Atomar uebernehmen: ein gleichzeitiger Anstoss aus dem Dashboard soll
    // denselben Auftrag nicht ein zweites Mal rendern.
    const claim = await prisma.promoVideo.updateMany({
      where: haengend
        ? { id, status: "rendering", OR: [{ claimedAt: null }, { claimedAt: { lt: new Date(jetzt - RENDER_LEBT_MS) } }] }
        : { id, status: "queued" },
      data: { status: "rendering", claimedAt: new Date() },
    });
    if (claim.count !== 1) {
      if (++verpasst > 5) break;
      continue;
    }

    const vorher = await prisma.promoVideo.findUnique({ where: { id }, select: { track: true } });
    const track = (vorher?.track as Track | undefined) ?? undefined;
    try {
      await processJob(id);
      const danach = await prisma.promoVideo.findUnique({ where: { id } });
      if (danach?.status === "done" && danach.autoPost && !danach.altbestand && !danach.postedAt) {
        await posteFertigesVideo(id);
      }
      erledigt.push(id);
    } catch (err) {
      await logActivity(
        `Abarbeiten: Auftrag ${id} abgebrochen: ${err instanceof Error ? err.message : String(err)}`,
        { level: "error", videoId: id, track },
      );
    }
  }

  return erledigt;
}
