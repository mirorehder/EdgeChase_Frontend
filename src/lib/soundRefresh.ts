import { igZugang } from "./instagram";
import { erlaubteTrackKeys } from "./trackClient";
import { logActivity } from "./activity";
import { bibliotheksStand, nimmSoundsAuf, raeumeFalscheTreffer } from "./soundBibliothek";
import { holeTrendSounds, sucheOriginalSounds } from "./soundQuelle";
import { FESTE_LIEDER } from "./soundListe";

/**
 * Taegliche Auffuellung der Sound-Bibliothek: holt die trendenden Sounds von
 * Instagram und nimmt sie auf, danach zu jedem Lied der festen Liste die
 * passenden Original-Sounds.
 *
 * Jede App holt mit dem Konto ihrer Sparten - EdgeChase und Doc Meiro haben je
 * eine eigene Bibliothek.
 *
 * Ausgelagert aus der Route, damit sie der Tageslauf, das Sicherheitsnetz und
 * der Knopf im Dashboard auf demselben Weg ausfuehren.
 */
export async function fuelleSoundBibliothek(): Promise<{ status: number; body: Record<string, unknown> }> {
  // Ein Konto genuegt: die erste Sparte dieser App mit Zugangsdaten.
  const track = erlaubteTrackKeys().find((t) => igZugang(t));
  if (!track) {
    return { status: 400, body: { error: "Kein Instagram-Zugang in dieser App." } };
  }

  const { sounds, fehler } = await holeTrendSounds(track);
  if (fehler || sounds.length === 0) {
    const grund = fehler ?? "leere Liste";
    await logActivity(`Sound-Zufluss fehlgeschlagen: ${grund}`, { level: "error", track });
    return { status: 502, body: { error: grund } };
  }

  const ergebnis = await nimmSoundsAuf(sounds, "trend", 10);

  // Zweiter Zufluss: zu jedem Lied der festen Liste die passenden Original-Sounds.
  // Scheitert er, bleibt der Trend-Zufluss trotzdem erhalten.
  let viral: { lieder: number; gefunden: number; neu: number; bewertet: number; hinweis?: string } | null = null;
  try {
    const treffer = [];
    for (const lied of FESTE_LIEDER) {
      treffer.push(...(await sucheOriginalSounds(track, lied)));
    }
    await raeumeFalscheTreffer(FESTE_LIEDER).catch(() => 0);
    const v = await nimmSoundsAuf(treffer, "viral", 12);
    viral = { lieder: FESTE_LIEDER.length, gefunden: treffer.length, neu: v.neu, bewertet: v.bewertet };
  } catch (err) {
    const grund = err instanceof Error ? err.message : String(err);
    viral = { lieder: FESTE_LIEDER.length, gefunden: 0, neu: 0, bewertet: 0, hinweis: grund };
    await logActivity(`Sound-Zufluss ueber die feste Liste fehlgeschlagen: ${grund}`, { level: "error", track });
  }

  return { status: 200, body: { ...ergebnis, viral, stand: await bibliotheksStand() } };
}
