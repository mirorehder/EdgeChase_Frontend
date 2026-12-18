"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { trackBeschreibung, type Track } from "@/lib/trackClient";
import { PostWahl } from "./PostWahl";

interface Settings {
  enabled: boolean;
  videosPerDay: number;
  conceptMode: "rotation" | "fixed";
  conceptIds: string[];
  zeitpunkt: string;
  /** Null heisst: die Anwendung legt sich beim ersten Video selbst einen an. */
  zielordnerId: string | null;
}

interface Konzept {
  id: string;
  title: string;
  clipCount: number;
  totalSeconds: number;
}

export function ViralSchedule({
  track,
  postEinstellungen,
}: {
  track: Track;
  /** Die Posting-Einstellungen der Sparte - ein Teil dieses Abschnitts. */
  postEinstellungen?: ReactNode;
}) {
  const router = useRouter();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [konzepte, setKonzepte] = useState<Konzept[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);
  // Handversuch "Lauf jetzt ausführen": gleich posten oder nur erstellen?
  const [posten, setPosten] = useState(trackBeschreibung(track).sofortPosten);

  useEffect(() => {
    fetch(`/api/viral-schedule?track=${track}`, { cache: "no-store" })
      .then((r) => r.json())
      .then(setSettings)
      .catch(() => {});
    fetch(`/api/concepts?track=${track}`, { cache: "no-store" })
      .then((r) => r.json())
      // Archivierte Konzepte stehen nicht zur Auswahl.
      .then((d) => setKonzepte((d.concepts ?? []).filter((k: { archived?: boolean }) => !k.archived)))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [track]);

  async function save() {
    if (!settings) return;
    setBusy("save");
    setNote(null);
    try {
      const res = await fetch(`/api/viral-schedule?track=${track}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(settings),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setSettings(data);
      setNote({ text: "Gespeichert.", error: false });
    } catch (err) {
      setNote({ text: err instanceof Error ? err.message : String(err), error: true });
    } finally {
      setBusy(null);
    }
  }

  async function ausloesen(nurWartende: boolean) {
    setBusy(nurWartende ? "wartende" : "jetzt");
    setNote(null);
    try {
      const res = await fetch(
        `/api/viral/run?track=${track}${nurWartende ? "&nurWartende=1" : posten ? "&posten=1" : ""}`,
        { method: "POST" },
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      setNote({
        text: data.hinweis
          ? data.hinweis
          : data.gestartet
            ? `${data.angelegt} Auftrag/Aufträge angelegt, der erste rendert jetzt. Die weiteren folgen automatisch - der Fortschritt steht unten im Protokoll.`
            : "Nichts zu tun - es wartet kein Auftrag.",
        error: false,
      });
      router.refresh();
    } catch (err) {
      setNote({ text: err instanceof Error ? err.message : String(err), error: true });
    } finally {
      setBusy(null);
    }
  }

  if (!settings) return null;

  const gewaehlt = new Set(settings.conceptIds);
  // Serien: ein Video je laufender Serie und Tag - Anzahl und Auswahl entfallen.
  const serie = trackBeschreibung(track).zaehler;

  function umschalten(id: string) {
    if (!settings) return;
    const naechste = new Set(settings.conceptIds);
    if (naechste.has(id)) naechste.delete(id);
    else naechste.add(id);
    setSettings({ ...settings, conceptIds: [...naechste] });
  }

  const aktiveKonzepte =
    settings.conceptMode === "fixed"
      ? konzepte.filter((k) => gewaehlt.has(k.id)).length
      : konzepte.length;

  const zusammenfassung = settings.enabled
    ? serie
      ? `täglich ${settings.zeitpunkt} · eine Zahl je Serie`
      : `${settings.zeitpunkt} · 1 Video/Tag · ${aktiveKonzepte} Konzept(e)`
    : "aus";

  return (
    <section className="daily">
      <button className="abschnitt-titel" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="video-pfeil">{open ? "▾" : "▸"}</span>
        Zeitplan
        <span className="ordner-zahl" style={{ color: settings.enabled ? "var(--ok)" : undefined }}>
          {zusammenfassung}
        </span>
      </button>

      {open && (
        <>
          <p className="chat-hint">
            {serie
              ? settings.enabled
                ? `Täglich um ${settings.zeitpunkt}: für jede laufende Serie ein neues Video mit der nächsten Zahl - es wird gerendert und sofort gepostet.`
                : "Abgeschaltet - es entstehen keine Tagesvideos von selbst. Jede Serie lässt sich unten auch einzeln pausieren."
              : settings.enabled
              ? `Täglich um ${settings.zeitpunkt}: 1 Edit, ` +
                (settings.conceptMode === "fixed"
                  ? `feste Auswahl aus ${aktiveKonzepte} Konzept(en), der Reihe nach.`
                  : `reihum aus allen ${aktiveKonzepte} Konzepten.`)
              : "Abgeschaltet - es entstehen keine Edits von selbst."}
          </p>
        <div className="clip-editor daily-editor">
          <label className="checkbox">
            <input
              type="checkbox"
              checked={settings.enabled}
              onChange={(e) => setSettings({ ...settings, enabled: e.target.checked })}
            />
            <span>{serie ? "Täglich automatisch Serien-Videos erzeugen und posten" : "Täglich automatisch Edits erzeugen"}</span>
          </label>

          {!serie && (
          <div className="field-row">
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <span className="video-label">Videos pro Tag</span>
              <span className="clip-meta">1 - jede Sparte erstellt täglich ein Video</span>
            </div>
            <label>
              Konzeptauswahl
              <select
                value={settings.conceptMode}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    conceptMode: e.target.value as Settings["conceptMode"],
                  })
                }
              >
                <option value="rotation">Reihum aus allen Konzepten</option>
                <option value="fixed">Feste Auswahl</option>
              </select>
            </label>
          </div>
          )}

          {!serie && settings.conceptMode === "fixed" && (
            <div>
              <p className="chat-hint" style={{ marginBottom: 6 }}>
                Nur diese Konzepte kommen zum Zug - auch hier der Reihe nach, damit nicht
                jeden Tag dasselbe entsteht.
              </p>
              {konzepte.length === 0 ? (
                <p className="empty-state">
                  Noch keine Konzepte. Lade unten ein Referenz-Reel hoch.
                </p>
              ) : (
                <ul className="clips">
                  {konzepte.map((k) => (
                    <li key={k.id} className="clip">
                      <label className="checkbox" style={{ padding: "8px 12px" }}>
                        <input
                          type="checkbox"
                          checked={gewaehlt.has(k.id)}
                          onChange={() => umschalten(k.id)}
                        />
                        <span>
                          {k.title}
                          <span className="clip-meta">
                            {" "}
                            · {k.clipCount} Einstellungen · {k.totalSeconds}s
                          </span>
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <p className="chat-hint">
            {settings.zielordnerId ? (
              <>
                Die fertigen Edits landen im Drive-Ordner{" "}
                <a
                  className="drive-link"
                  href={`https://drive.google.com/drive/folders/${settings.zielordnerId}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  „Not posted yet"
                </a>
              </>
            ) : (
              <>
                Die fertigen Edits landen in einem Drive-Ordner, den die Anwendung beim ersten
                Video selbst anlegt - benannt nach dieser Sparte. Verschieben und umbenennen
                kannst du ihn danach beliebig
              </>
            )}
            - und zwar alle: der Zeitplan wie auch das, was du unten von Hand nach einem
            Konzept erzeugst.
          </p>

          <div className="actions">
            <button onClick={save} disabled={busy !== null}>
              {busy === "save" ? "Speichert …" : "Speichern"}
            </button>
            <PostWahl wert={posten} setzen={setPosten} disabled={busy !== null} />
            <button
              className="secondary"
              onClick={() => ausloesen(false)}
              disabled={busy !== null}
            >
              {busy === "jetzt" ? "Wird geplant …" : "Lauf jetzt ausführen"}
            </button>
            <button
              className="secondary"
              onClick={() => ausloesen(true)}
              disabled={busy !== null}
            >
              {busy === "wartende" ? "Wird angestossen …" : "Wartende Aufträge fortsetzen"}
            </button>
          </div>
        </div>
          {note && (
            <p className={note.error ? "action-message error" : "action-message"}>{note.text}</p>
          )}
          {postEinstellungen}
        </>
      )}
    </section>
  );
}
