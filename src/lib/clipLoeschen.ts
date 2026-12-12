import { prisma } from "./db";
import { env } from "./env";
import { logActivity } from "./activity";
import { trackFromValue } from "./trackParam";
import { bucketFromServeUrl, deleteClipMirror, isRenderStorageConfigured } from "./renderStage";

/**
 * Loescht einen Clip vollstaendig.
 *
 * Anders als das Stilllegen (der Clip bleibt sichtbar, kommt nur in keinem
 * Video vor) verschwindet er hier ganz:
 *  - die Zeile mit Beschreibung, Bewertung und Fenster aus der Datenbank,
 *  - die Kopie im Render-Bucket - ausser ein anderer Clip (etwa in einer
 *    anderen Sparte) nutzt dieselbe Drive-Datei noch,
 *  - und er wird beim Ordnerabgleich nicht wieder aufgenommen. Dafuer bleibt
 *    nur seine Drive-ID samt Sparte in GeloeschterClip stehen, sonst nichts.
 *
 * Die Datei in Drive selbst bleibt unberuehrt - sie gehoert dem Nutzer.
 * Bereits fertige oder wartende Videos sind nicht betroffen: sie tragen die
 * Szenen selbst, und ein fehlender Spiegel wird beim Rendern aus Drive
 * nachgeholt.
 */
export async function loescheClip(clipId: string): Promise<{ name: string; spiegelEntfernt: boolean }> {
  const clip = await prisma.clip.findUnique({ where: { id: clipId } });
  if (!clip) throw new Error("Clip nicht gefunden.");
  const track = trackFromValue(clip.track);

  // Erst merken, dann loeschen: bricht es dazwischen ab, ist der Clip hoechstens
  // noch sichtbar (und laesst sich erneut loeschen) - aber nie zurueckgeholt.
  await prisma.geloeschterClip.upsert({
    where: { driveFileId_track: { driveFileId: clip.driveFileId, track: clip.track } },
    create: { driveFileId: clip.driveFileId, track: clip.track },
    update: {},
  });
  await prisma.clip.delete({ where: { id: clip.id } });

  let spiegelEntfernt = false;
  const nochGenutzt = await prisma.clip.count({ where: { driveFileId: clip.driveFileId } });
  if (!nochGenutzt && isRenderStorageConfigured()) {
    try {
      await deleteClipMirror(bucketFromServeUrl(env.remotionServeUrl), clip.driveFileId);
      spiegelEntfernt = true;
    } catch (err) {
      await logActivity(
        `${clip.name}: Kopie im Speicher konnte nicht entfernt werden: ${err instanceof Error ? err.message : String(err)}`,
        { level: "error", track },
      );
    }
  }

  await logActivity(`${clip.name} vollständig gelöscht.`, { track });
  return { name: clip.name, spiegelEntfernt };
}
