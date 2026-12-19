"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  basisSparte,
  bewertungsart,
  clipSparte,
  trackBeschreibung,
  type Track,
} from "@/lib/trackClient";
import { soundBeschriftung, soundEingabePruefen, istVerwendbar } from "@/lib/sound";
import { PostWahl } from "./PostWahl";

interface TextPhase {
  text: string;
  seconds: number;
  role: string;
  sceneHint: string;
  // Fremdmaterial: übernimmt diese Phase einen Ausschnitt der Vorlage 1:1?
  // Nur Anzeige/Weitergabe - im Editor unangetastet mitgeführt, damit ein
  // Bearbeiten von Text oder Länge das Fenster nicht verliert.
  useReference?: boolean;
  refStartMs?: number;
  refEndMs?: number;
}

/** Ein Ordner der Clip-Bibliothek, wie ihn /api/folders liefert. */
interface OrdnerInfo {
  driveFolderId: string;
  name: string;
  clipCount: number;
  useInVideos: boolean;
  /** Gesetzt bei Ordnern aus einer Zusatz-Bibliothek (z. B. dem Sports-Material). */
  bibliothek?: string;
}

/** Ein Abschnitt des Clip-Aufbaus im Editor ("3 Clips aus Ordner A"). */
interface PlanZeile {
  anzahl: string;
  ordnerIds: string[];
  sekunden: string;
  label: string;
}

interface Concept {
  id: string;
  title: string;
  sourceUrl: string | null;
  hookText: string;
  textPhases: TextPhase[];
  textStyle: string;
  clipCount: number;
  totalSeconds: number;
  secondsPerScene: number;
  theme: string | null;
  postCaption: string | null;
  // Nur Serien: nächste Zahl, läuft die Serie, Tag der letzten Erzeugung.
  counterNext: number | null;
  serieAktiv: boolean;
  serieLastDay: string | null;
  notes: string | null;
  // Behaltenes Referenzvideo (nur bei Fremdmaterial) und die Übersteuerung.
  referenceVideoUrl: string | null;
  foreignMode: string;
  soundUrl: string | null;
  soundAudioId: string | null;
  soundKind: string | null;
  soundTitle: string | null;
  soundArtist: string | null;
  soundStatus: string;
  soundNote: string | null;
  // Archiviert: bleibt erhalten, wird aber nirgends mehr verwendet.
  archived: boolean;
  // Aus welchen Ordnern das Konzept Clips nimmt (leer = alle) und der
  // Clip-Aufbau ("3 aus A, dann 4 aus B"; null = freie Auswahl).
  ordnerIds?: string[];
  clipPlan?: { anzahl: number; ordnerIds: string[]; sekunden?: number; label?: string }[] | null;
  createdAt: string;
}

/**
 * Wählt Ordner per Knopf - keiner gewählt heisst "alle" (bzw. die des
 * Konzepts). Eigene Komponente, weil sie sowohl für das Konzept als auch für
 * jeden Abschnitt des Clip-Aufbaus gebraucht wird.
 */
function OrdnerWahl({
  ordner,
  gewaehlt,
  onChange,
  leerText,
}: {
  ordner: OrdnerInfo[];
  gewaehlt: string[];
  onChange: (ids: string[]) => void;
  leerText: string;
}) {
  if (!ordner.length) return <span className="clip-meta">Noch keine Ordner abgeglichen.</span>;
  return (
    <span className="ordner-wahl">
      {ordner.map((o) => {
        const an = gewaehlt.includes(o.driveFolderId);
        return (
          <button
            key={o.driveFolderId}
            type="button"
            className={`secondary klein${an ? " aktiv" : ""}`}
            aria-pressed={an}
            onClick={() =>
              onChange(an ? gewaehlt.filter((id) => id !== o.driveFolderId) : [...gewaehlt, o.driveFolderId])
            }
            title={`${o.clipCount} Clips`}
          >
            {an ? "✓ " : ""}
            {o.name || "(ohne Namen)"}
          </button>
        );
      })}
      {gewaehlt.length === 0 && <span className="clip-meta"> {leerText}</span>}
    </span>
  );
}

/** Unter Vercels Grenze von 4,5 MB pro Anfrage, mit Sicherheitsabstand. */
const PART_BYTES = 3_500_000;
const MAX_PARTS = 80;

export function ConceptLibrary({ track }: { track: Track }) {
  const router = useRouter();
  const nachKrassheit = bewertungsart(track) === "krassheit";
  // Coaching-Konzepte schreibt man selbst: kein Referenzvideo-Upload.
  const mitReferenz = trackBeschreibung(track).referenzUpload;
  // Coaching: die Instagram-Caption schreibt man pro Konzept selbst, nie die KI.
  const eigeneCaption = trackBeschreibung(track).eigeneCaption;
  // Serien mit Tageszähler: {n} im Text, Zahl steigt mit jedem Video.
  const serie = trackBeschreibung(track).zaehler;
  const [concepts, setConcepts] = useState<Concept[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [fehler, setFehler] = useState(false);
  const [auf, setAuf] = useState(false);
  // Das Fenster "Archivierte Konzepte" ist standardmaessig zugeklappt.
  const [archivAuf, setArchivAuf] = useState(false);
  // Handversuch: nach dem Erstellen gleich posten? Serien posten sonst immer, dort
  // ist "ja" die Voreinstellung.
  const [posten, setPosten] = useState(trackBeschreibung(track).sofortPosten);
  const [offenId, setOffenId] = useState<string | null>(null);
  const [entwurf, setEntwurf] = useState<{
    title: string;
    phases: TextPhase[];
    theme: string;
    postCaption: string;
    counterNext: string;
    ordnerIds: string[];
    plan: PlanZeile[];
  } | null>(null);
  // Die Ordner der Clip-Bibliothek, aus denen ein Konzept auswaehlen kann.
  const [ordnerListe, setOrdnerListe] = useState<OrdnerInfo[]>([]);
  const [soundId, setSoundId] = useState<string | null>(null);
  const [soundEntwurf, setSoundEntwurf] = useState("");
  const [soundFehler, setSoundFehler] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // Vor der Videoauswahl: Sound-Link und die Angabe, ob der erste Teil des
  // Videos 1:1 übernommen wird. Beides wird beim Upload mitgeschickt.
  const [uploadOffen, setUploadOffen] = useState(false);
  const [uploadSound, setUploadSound] = useState("");
  const [uploadUebernahme, setUploadUebernahme] = useState(false);
  // Neues Konzept von Hand (ohne Video).
  const [neuOffen, setNeuOffen] = useState(false);
  const [neuTitel, setNeuTitel] = useState("");
  const [neuHook, setNeuHook] = useState("");
  const [neuBeschreibung, setNeuBeschreibung] = useState("");
  const [neuCaption, setNeuCaption] = useState("");
  const [neuStart, setNeuStart] = useState("1");

  async function load() {
    const res = await fetch(`/api/concepts?track=${track}`, { cache: "no-store" });
    const data = await res.json();
    setConcepts(data.concepts ?? []);
  }

  useEffect(() => {
    load();
    // Die Ordner liegen bei der Bibliothek der Sparte (bei einer deutschen
    // Fassung bei der Grundsparte).
    fetch(`/api/folders?track=${clipSparte(track)}&mit=zusatz`, { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => setOrdnerListe(d.folders ?? []))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [track]);

  function soundOeffnen(concept: Concept) {
    const gleich = soundId === concept.id;
    setSoundId(gleich ? null : concept.id);
    setSoundEntwurf(gleich ? "" : concept.soundUrl ?? "");
    setSoundFehler(null);
  }

  async function soundSpeichern(concept: Concept) {
    // Dieselbe Pruefung wie auf dem Server - ein Beitragslink statt eines
    // Soundlinks soll hier auffallen und nicht erst beim Posten.
    const gelesen = soundEingabePruefen(soundEntwurf);
    if (gelesen.fehler) {
      setSoundFehler(gelesen.fehler);
      return;
    }
    setBusy(`sound-${concept.id}`);
    setSoundFehler(null);
    try {
      const res = await fetch(`/api/concepts/${concept.id}/sound`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: soundEntwurf }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Sound konnte nicht gespeichert werden.");
      setSoundId(null);
      await load();
    } catch (err) {
      setSoundFehler(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function neuesKonzept() {
    const hookText = neuHook.trim();
    // Ohne Text ist erlaubt (Videos ganz ohne eingeblendeten Text); nur Serien
    // brauchen ihn wegen des Zaehlers {n}.
    if (!hookText && serie) {
      setFehler(true);
      setNote("Eine Serie braucht einen Text mit dem Platzhalter {n}.");
      return;
    }
    setBusy("neu");
    setFehler(false);
    setNote("Konzept wird angelegt …");
    try {
      const res = await fetch("/api/concepts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          manual: true,
          track,
          title: neuTitel,
          hookText,
          description: neuBeschreibung,
          ...(eigeneCaption ? { caption: neuCaption } : {}),
          ...(serie ? { counterStart: Number(neuStart) || 1 } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setNote(`Konzept „${data.title}" erstellt.`);
      setNeuTitel("");
      setNeuHook("");
      setNeuBeschreibung("");
      setNeuCaption("");
      setNeuStart("1");
      setNeuOffen(false);
      await load();
    } catch (err) {
      setFehler(true);
      setNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function upload(file: File) {
    setBusy("upload");
    setFehler(false);
    setNote("Upload wird vorbereitet …");
    try {
      // Die Datei wandert in Stücken durch die eigene Anwendung, nicht direkt
      // in den Speicher: Vercel nimmt pro Anfrage nur 4,5 MB an, und der
      // S3-Bucket hat keine CORS-Freigabe, über die der Browser ihn direkt
      // ansprechen dürfte. Gleiche Herkunft heisst: keine Freigabe nötig.
      if (file.size > MAX_PARTS * PART_BYTES) {
        throw new Error("Das Video ist zu gross (über 250 MB).");
      }

      const uploadId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const parts = Math.ceil(file.size / PART_BYTES);

      for (let i = 0; i < parts; i++) {
        setNote(`Lade hoch … Teil ${i + 1} von ${parts}`);
        const chunk = file.slice(i * PART_BYTES, (i + 1) * PART_BYTES);
        const res = await fetch(`/api/concepts/upload-part?id=${uploadId}&index=${i}`, {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          body: chunk,
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error ?? `Upload abgebrochen bei Teil ${i + 1} (${res.status}).`);
        }
      }

      setNote("Wird ausgewertet, das dauert etwa eine Minute …");
      const res = await fetch("/api/concepts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          uploadId,
          parts,
          mimeType: file.type,
          track,
          // Vor der Auswahl eingegeben:
          soundUrl: uploadSound.trim() || undefined,
          takeoverFirst: uploadUebernahme,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      setNote(
        data.referenceVideoUrl
          ? `Konzept „${data.title}" gespeichert - erster Teil wird aus der Vorlage übernommen.`
          : `Konzept „${data.title}" gespeichert.`,
      );
      // Panel zurücksetzen, damit die Angaben nicht beim nächsten Upload
      // versehentlich wieder gelten.
      setUploadOffen(false);
      setUploadSound("");
      setUploadUebernahme(false);
      await load();
    } catch (err) {
      setFehler(true);
      setNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function verwenden(concept: Concept) {
    setBusy(concept.id);
    setFehler(false);
    setNote(serie ? `Tagesvideo „${concept.title}" wird angelegt …` : `Erzeuge Video nach „${concept.title}" …`);
    try {
      const res = await fetch(`/api/concepts/${concept.id}/use${posten ? "?posten=1" : ""}`, {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      router.refresh();
      setNote("Auftrag angelegt, wird gerendert …");

      const render = await fetch(`/api/jobs/${data.jobId}/process`, { method: "POST" });
      const renderData = await render.json();
      setNote(
        renderData.status === "done"
          ? serie
            ? `Tag ${data.zahl} fertig` +
              (posten
                ? " - das Video wird jetzt gepostet. Das Ergebnis steht unter „Automatisch gepostet“."
                : " - es wurde nur erstellt.")
            : posten
              ? "Fertig - das Video wird jetzt gepostet. Das Ergebnis steht unter „Automatisch gepostet“."
              : "Fertig - das Video steht unten in der Liste."
          : `Render fehlgeschlagen: ${renderData.lastError ?? renderData.error}`,
      );
      router.refresh();
    } catch (err) {
      setFehler(true);
      setNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  /** Serie pausieren/fortsetzen - der Zähler bleibt stehen. */
  async function serieUmschalten(concept: Concept) {
    setBusy(concept.id);
    try {
      await fetch(`/api/concepts/${concept.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ serieAktiv: !concept.serieAktiv }),
      });
      await load();
    } finally {
      setBusy(null);
    }
  }

  /**
   * Archivieren (Deaktivieren) oder Reaktivieren. Ein archiviertes Konzept bleibt
   * erhalten, wird aber nirgends mehr verwendet - weder im Tageslauf noch in der
   * Auswahl.
   */
  async function archivierenUmschalten(concept: Concept, ziel: boolean) {
    setBusy(`arch-${concept.id}`);
    setFehler(false);
    setNote(null);
    try {
      const res = await fetch(`/api/concepts/${concept.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ archived: ziel }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      await load();
    } catch (err) {
      setFehler(true);
      setNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function loeschen(id: string) {
    await fetch(`/api/concepts/${id}`, { method: "DELETE" });
    await load();
  }

  /**
   * Setzt die Fremdmaterial-Übersteuerung eines Konzepts. Der Knopf ist da,
   * falls die Analyse unsicher war: "auto" folgt ihr, "an" bestätigt das
   * Übernehmen, "aus" verbietet es (dann nur eigene Clips).
   */
  async function fremdmaterialSetzen(concept: Concept, modus: string) {
    setBusy(`fremd-${concept.id}`);
    setFehler(false);
    try {
      const res = await fetch(`/api/concepts/${concept.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ foreignMode: modus }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      await load();
    } catch (err) {
      setFehler(true);
      setNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  function oeffnen(concept: Concept) {
    if (offenId === concept.id) {
      setOffenId(null);
      setEntwurf(null);
      return;
    }
    setOffenId(concept.id);
    setEntwurf({
      title: concept.title,
      phases: concept.textPhases?.length
        ? concept.textPhases.map((p) => ({ ...p }))
        : [{ text: concept.hookText, seconds: concept.totalSeconds, role: "plain", sceneHint: "" }],
      theme: concept.theme ?? "",
      postCaption: concept.postCaption ?? "",
      counterNext: String(concept.counterNext ?? 1),
      ordnerIds: concept.ordnerIds ?? [],
      plan: (concept.clipPlan ?? []).map((a) => ({
        anzahl: String(a.anzahl),
        ordnerIds: a.ordnerIds ?? [],
        sekunden: a.sekunden ? String(a.sekunden) : "",
        label: a.label ?? "",
      })),
    });
  }

  function phaseAendern(i: number, feld: keyof TextPhase, wert: string) {
    if (!entwurf) return;
    const phases = entwurf.phases.map((p, j) =>
      j === i ? { ...p, [feld]: feld === "seconds" ? Number(wert) : wert } : p,
    );
    setEntwurf({ ...entwurf, phases });
  }

  async function speichern(id: string) {
    if (!entwurf) return;
    setBusy(id);
    setFehler(false);
    try {
      const res = await fetch(`/api/concepts/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: entwurf.title,
          textPhases: entwurf.phases,
          theme: entwurf.theme,
          ordnerIds: entwurf.ordnerIds,
          clipPlan: entwurf.plan
            .map((z) => ({
              anzahl: Number(z.anzahl) || 0,
              ordnerIds: z.ordnerIds,
              ...(Number(z.sekunden.replace(",", ".")) > 0
                ? { sekunden: Number(z.sekunden.replace(",", ".")) }
                : {}),
              ...(z.label.trim() ? { label: z.label.trim() } : {}),
            }))
            .filter((z) => z.anzahl > 0),
          ...(eigeneCaption ? { postCaption: entwurf.postCaption } : {}),
          ...(serie ? { counterNext: Number(entwurf.counterNext) || 1 } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setNote("Konzept gespeichert.");
      setOffenId(null);
      setEntwurf(null);
      await load();
    } catch (err) {
      setFehler(true);
      setNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  const aktive = concepts.filter((c) => !c.archived);
  const archivierte = concepts.filter((c) => c.archived);

  return (
    <>
    <section className="library">
      <div className="live-head">
        {/* Der ganze Bereich klappt zu. Am Handy nimmt die Konzeptliste sonst
            den halben Bildschirm ein, bevor die Clips überhaupt kommen. */}
        <h2>
          <button className="abschnitt-titel" onClick={() => setAuf(!auf)} aria-expanded={auf}>
            <span className="video-pfeil">{auf ? "▾" : "▸"}</span>
            {trackBeschreibung(track).nachKonzept ? "Konzepte (Vorlage für Edits)" : "Konzepte"}
            <span className="ordner-zahl">{aktive.length}</span>
          </button>
        </h2>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button
            className="secondary"
            onClick={() => {
              setNeuOffen(!neuOffen);
              setNote(null);
              setFehler(false);
            }}
            disabled={busy !== null}
          >
            {neuOffen ? "Abbrechen" : "Neues Konzept"}
          </button>
          {mitReferenz && <button
            className="secondary"
            onClick={() => {
              setUploadOffen(!uploadOffen);
              setNote(null);
              setFehler(false);
            }}
            disabled={busy !== null}
          >
            {busy === "upload"
              ? "Wird verarbeitet …"
              : uploadOffen
                ? "Abbrechen"
                : "Referenzvideo hochladen"}
          </button>}
        </div>
      </div>

      {mitReferenz && uploadOffen && (
        <div className="clip-editor">
          <label>
            Instagram-Sound (Link, optional)
            <input
              value={uploadSound}
              placeholder="https://www.instagram.com/reels/audio/2243706922800068/"
              onChange={(e) => setUploadSound(e.target.value)}
            />
            <span className="clip-meta">
              Gleich hier eingeben, dann hängt der Sound schon am Konzept. Kann man später über den
              Sound-Knopf ändern.
            </span>
          </label>

          {basisSparte(track) !== "promo" && (
            <label className="schalter" style={{ alignItems: "flex-start" }}>
              <input
                type="checkbox"
                checked={uploadUebernahme}
                onChange={(e) => setUploadUebernahme(e.target.checked)}
                style={{ marginTop: 3 }}
              />
              <span style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                Der erste Teil des Videos wird 1:1 aus der Vorlage übernommen (Fremdmaterial)
                <span className="clip-meta">
                  Für Memes/Vorlagen-Ausschnitte, die genau so im Video erscheinen sollen. Das Tool
                  bestimmt selbst, bis wohin dieser erste Teil geht, und ab dort kommen deine eigenen
                  Clips. Das kurze Referenzvideo wird dafür behalten.
                </span>
              </span>
            </label>
          )}

          <div className="actions" style={{ marginBottom: 0 }}>
            <button onClick={() => fileRef.current?.click()} disabled={busy !== null}>
              {busy === "upload" ? "Wird verarbeitet …" : "Video auswählen"}
            </button>
          </div>
        </div>
      )}

      {neuOffen && (
        <div className="clip-editor">
          <label>
            Bezeichnung (optional)
            <input
              value={neuTitel}
              placeholder="z.B. Rabatt-Aufruf Herbst"
              onChange={(e) => setNeuTitel(e.target.value)}
            />
          </label>
          <label>
            {serie
              ? "Hook-Text mit Platzhalter {n} - dort steht jeden Tag die nächste Zahl"
              : "Hook-Text - der Text, der im Video steht (leer lassen, wenn im Video gar kein Text steht)"}
            <textarea
              rows={4}
              value={neuHook}
              placeholder={serie ? "Day {n} of posting until Red Bull contacts me" : "Zeilenumbrüche werden ins Video übernommen"}
              onChange={(e) => setNeuHook(e.target.value)}
            />
          </label>
          <label>
            Kurze Beschreibung (Regie - worauf es bei der Clipauswahl ankommt)
            <textarea
              rows={2}
              value={neuBeschreibung}
              placeholder={
                nachKrassheit
                  ? "z.B. möglichst Fails, hohe Sprünge"
                  : "z.B. Oberteile gut sichtbar, Bewegung, Nahaufnahmen"
              }
              onChange={(e) => setNeuBeschreibung(e.target.value)}
            />
            <span className="clip-meta">
              Steuert die Clipwahl, steht nicht im Bild. Länge und Anzahl bekommen Vorgaben, die du
              danach am Konzept ändern kannst.
              {nachKrassheit &&
                " Gewählt wird immer aus deinem eigenen Material (Parkour, Saltos, Stunts, Fails): " +
                  "steht hier eine andere Sportart, werden daraus automatisch Parkour-Clips."}
            </span>
          </label>
          {serie && (
            <label>
              Startzahl
              <input
                type="number"
                min={1}
                value={neuStart}
                onChange={(e) => setNeuStart(e.target.value)}
              />
              <span className="clip-meta">
                Das erste Video bekommt diese Zahl, jedes weitere am Folgetag eine mehr. Jedes
                Konzept ist eine eigene Serie mit eigenem Zähler.
              </span>
            </label>
          )}

          {eigeneCaption && (
            <label>
              Caption (Instagram-Bildunterschrift)
              <textarea
                rows={3}
                value={neuCaption}
                placeholder={serie ? "z.B. Day {n} - bleibt dran! (auch {n} möglich)" : "z.B. Willst du das lernen? Schick mir eine DM!"}
                onChange={(e) => setNeuCaption(e.target.value)}
              />
              <span className="clip-meta">
                Wird genau so gepostet (plus Hashtags der Sparte), nichts davon schreibt die KI.
                Leer = der Hook-Text wird als Caption genommen.
              </span>
            </label>
          )}
          <div className="actions" style={{ marginBottom: 0 }}>
            <button onClick={neuesKonzept} disabled={busy !== null || !neuHook.trim()}>
              {busy === "neu" ? "Legt an …" : "Konzept erstellen"}
            </button>
          </div>
        </div>
      )}

      {auf && !mitReferenz && (
        <p className="chat-hint">
          Konzepte schreibst du selbst: der Text, der im Video steht, und eine kurze Regie, welche
          Art Clips gewählt werden soll.
        </p>
      )}

      {auf && mitReferenz && (
        <p className="chat-hint">
          {trackBeschreibung(track).nachKonzept
            ? "Ein Referenz-Reel hochladen — daraus werden Text, Textgestaltung, Anzahl Einstellungen und Länge übernommen. Der Text des Konzepts ist der Text des Edits. Das hochgeladene Video selbst wird nach der Auswertung wieder gelöscht."
            : "Ein fremdes Video hochladen — Hook-Text, Textgestaltung, Anzahl Einstellungen und Länge werden daraus abgeleitet und als Vorlage gespeichert. Das Video selbst wird nach der Auswertung wieder gelöscht."}
        </p>
      )}

      {/* Nicht per display:none versteckt: Safari auf dem iPhone öffnet die
          Auswahl bei so einem Feld nicht zuverlässig, wenn der Klick aus dem
          Skript kommt. Aus dem Blickfeld geschoben verhält es sich normal. */}
      <input
        ref={fileRef}
        type="file"
        accept="video/*"
        style={{ position: "absolute", width: 1, height: 1, opacity: 0, pointerEvents: "none" }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) upload(file);
        }}
      />

      {/* Die Meldung bleibt auch im zugeklappten Zustand stehen: sie sagt, wie
          es dem gerade laufenden Hochladen geht. */}
      {note && <p className={fehler ? "action-message error" : "action-message"}>{note}</p>}

      {!auf ? null : aktive.length === 0 ? (
        <p className="empty-state">
          {archivierte.length > 0
            ? `Kein aktives Konzept - alle ${archivierte.length} sind archiviert. Ohne aktives Konzept entsteht kein Tagesvideo. Unter „Archivierte Konzepte“ lassen sie sich reaktivieren.`
            : !mitReferenz
            ? "Noch kein Konzept. Ohne Konzept gibt es keinen Text für das Video - lege mit „Neues Konzept“ eines an."
            : trackBeschreibung(track).nachKonzept
            ? "Noch kein Konzept. Ohne Konzept gibt es keinen Text für den Edit - lade ein Referenz-Reel hoch."
            : "Noch keine Konzepte. Lade ein Video hoch oder schick eins per Kurzbefehl vom Handy."}
        </p>
      ) : (
        <ul className="clips">
          {aktive.map((concept) => (
            <li key={concept.id} className="clip">
              <div className="clip-row" style={{ cursor: "default" }}>
                <span className="clip-name">
                  {concept.title}
                  <span className="tag">{concept.textStyle}</span>
                </span>
                <span className="clip-meta">
                  {concept.clipCount} Einstellungen · {concept.totalSeconds}s gesamt ·{" "}
                  {concept.secondsPerScene}s je Szene
                </span>
                {concept.theme && (
                  <span className="clip-meta">Regie: {concept.theme}</span>
                )}
                {!!concept.ordnerIds?.length && (
                  <span className="clip-meta">
                    Ordner:{" "}
                    {concept.ordnerIds
                      .map((id) => ordnerListe.find((o) => o.driveFolderId === id)?.name ?? "?")
                      .join(", ")}
                  </span>
                )}
                {!!concept.clipPlan?.length && (
                  <span className="clip-meta">
                    Clip-Aufbau:{" "}
                    {concept.clipPlan
                      .map(
                        (a) =>
                          `${a.anzahl}${a.label ? ` ${a.label}` : ""}` +
                          (a.ordnerIds?.length
                            ? ` aus ${a.ordnerIds
                                .map((id) => ordnerListe.find((o) => o.driveFolderId === id)?.name ?? "?")
                                .join(" + ")}`
                            : ""),
                      )
                      .join(" → ")}
                  </span>
                )}
                {eigeneCaption && (
                  <span className="clip-meta">
                    Caption: {concept.postCaption || "(leer - der Hook-Text wird verwendet)"}
                  </span>
                )}
                {serie && concept.counterNext !== null && (
                  <span
                    className="clip-meta"
                    style={{ color: concept.serieAktiv ? "var(--ok)" : undefined }}
                  >
                    {concept.serieAktiv ? "Läuft" : "Pausiert"} · nächste Zahl:{" "}
                    <strong>{concept.counterNext}</strong>
                    {concept.serieLastDay ? ` · letztes Video am ${concept.serieLastDay}` : ""}
                  </span>
                )}
                {/* Mehrere Textphasen nacheinander: erst der Aufbau, dann die
                    Pointe. Erst die Abfolge ergibt bei solchen Videos den
                    Sinn, deshalb stehen sie einzeln da und nicht als ein
                    Block. */}
                {(concept.textPhases?.length ?? 0) > 1 ? (
                  <div className="phasen">
                    {concept.textPhases.map((phase, i) => (
                      <div key={i} className="phase">
                        <span className="tag">
                          {phase.role === "setup"
                            ? "Aufbau"
                            : phase.role === "payoff"
                              ? "Pointe"
                              : `Text ${i + 1}`}
                          {" · "}
                          {phase.seconds}s
                          {phase.useReference && " · aus Vorlage"}
                        </span>
                        <span className="clip-desc" style={{ whiteSpace: "pre-wrap" }}>
                          {phase.text}
                        </span>
                        {phase.sceneHint && (
                          <span className="clip-meta">Bild dazu: {phase.sceneHint}</span>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <span className="clip-desc" style={{ whiteSpace: "pre-wrap" }}>
                    {concept.hookText || "(kein Text im Video)"}
                  </span>
                )}
                {concept.notes && <span className="clip-meta">{concept.notes}</span>}

                {/* Fremdmaterial: nur wenn beim Hochladen ein Übernahme-
                    Ausschnitt erkannt und das Referenzvideo behalten wurde.
                    Der Schalter ist für den Fall, dass die Analyse unsicher
                    war - man kann das Übernehmen bestätigen oder verbieten. */}
                {concept.referenceVideoUrl && (
                  <div className="fremdmaterial">
                    <span className="clip-meta">
                      Übernimmt einen Ausschnitt der Vorlage 1:1. Fremdmaterial:
                    </span>
                    <div className="tag-chips" style={{ marginTop: 4 }}>
                      {[
                        { wert: "auto", text: "Automatisch" },
                        { wert: "an", text: "An" },
                        { wert: "aus", text: "Aus" },
                      ].map((opt) => {
                        const aktiv = (concept.foreignMode || "auto") === opt.wert;
                        return (
                          <button
                            key={opt.wert}
                            type="button"
                            className={aktiv ? "tag-chip wahl an" : "tag-chip wahl"}
                            aria-pressed={aktiv}
                            onClick={() => fremdmaterialSetzen(concept, opt.wert)}
                            disabled={busy !== null || aktiv}
                          >
                            {opt.text}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Der Sound steht auch zugeklappt da: ob ein Edit seinen
                    eigenen Sound bekommt oder den Trend-Sound, ist beim
                    Ueberfliegen der Liste die wichtigere Information als der
                    Link selbst. */}
                <span
                  className="clip-meta"
                  style={{
                    // Rot nur fuer den einen Fall, der etwas verlangt: die
                    // hinterlegte ID kennt Instagram nicht mehr. Alles andere
                    // ist ein Zustand, kein Fehler.
                    color: concept.soundStatus === "unauffindbar"
                      ? "var(--err)"
                      : istVerwendbar(concept)
                        ? "var(--ok)"
                        : undefined,
                  }}
                >
                  Sound: {soundBeschriftung(concept)}
                </span>

                <div className="actions" style={{ marginTop: 8, marginBottom: 0 }}>
                  <PostWahl wert={posten} setzen={setPosten} disabled={busy !== null} />
                  <button onClick={() => verwenden(concept)} disabled={busy !== null}>
                    {serie
                      ? "Heutiges Video jetzt erzeugen"
                      : trackBeschreibung(track).nachKonzept
                        ? "Edit nach diesem Konzept"
                        : "Video nach diesem Konzept"}
                  </button>
                  {serie && (
                    <button
                      className="secondary"
                      onClick={() => serieUmschalten(concept)}
                      disabled={busy !== null}
                    >
                      {concept.serieAktiv ? "Serie pausieren" : "Serie fortsetzen"}
                    </button>
                  )}
                  <button
                    className="secondary"
                    onClick={() => oeffnen(concept)}
                    disabled={busy !== null}
                  >
                    {offenId === concept.id ? "Zuklappen" : "Texte bearbeiten"}
                  </button>
                  <button
                    className="secondary"
                    onClick={() => soundOeffnen(concept)}
                    disabled={busy !== null}
                  >
                    {soundId === concept.id ? "Zuklappen" : "Sound"}
                  </button>
                  {concept.sourceUrl && (
                    <a
                      className="drive-link"
                      href={concept.sourceUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Original ansehen
                    </a>
                  )}
                  <button
                    className="secondary"
                    onClick={() => archivierenUmschalten(concept, true)}
                    disabled={busy !== null}
                    title="Das Konzept bleibt erhalten, wird aber nicht mehr verwendet."
                  >
                    {busy === `arch-${concept.id}` ? "…" : "Deaktivieren"}
                  </button>
                  <button
                    className="secondary"
                    onClick={() => loeschen(concept.id)}
                    disabled={busy !== null}
                  >
                    Löschen
                  </button>
                </div>

                {soundId === concept.id && (
                  <div className="clip-editor">
                    <label>
                      Instagram-Sound (Link auf die Sound-Seite)
                      <input
                        value={soundEntwurf}
                        onChange={(e) => setSoundEntwurf(e.target.value)}
                        placeholder="https://www.instagram.com/reels/audio/2243706922800068/"
                      />
                    </label>
                    <span className="clip-meta">
                      Im Reel unten auf den Soundnamen tippen, dort teilen. Ein Zuschnitt eines
                      Creators wird direkt verwendet. Ein vollständiger Song nicht: Instagram
                      startet jeden Sound bei 0:00, das Reel liefe im Intro. Dafür wird einmalig
                      ein passender Zuschnitt gesucht und bestätigt.
                    </span>
                    {concept.soundNote && (
                      <span className="clip-meta">Notiz: {concept.soundNote}</span>
                    )}
                    {soundFehler && (
                      <span className="clip-meta" style={{ color: "var(--err)" }}>
                        {soundFehler}
                      </span>
                    )}
                    <div className="actions" style={{ marginTop: 8, marginBottom: 0 }}>
                      <button
                        onClick={() => soundSpeichern(concept)}
                        disabled={busy !== null}
                      >
                        {busy === `sound-${concept.id}` ? "Speichert …" : "Sound speichern"}
                      </button>
                      {concept.soundAudioId && (
                        <a
                          className="drive-link"
                          href={`https://www.instagram.com/reels/audio/${concept.soundAudioId}/`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Sound anhören
                        </a>
                      )}
                      {concept.soundUrl && (
                        <button
                          className="secondary"
                          onClick={() => {
                            setSoundEntwurf("");
                            setSoundFehler(null);
                          }}
                          disabled={busy !== null}
                        >
                          Feld leeren (entfernt den Sound beim Speichern)
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {offenId === concept.id && entwurf && (
                  <div className="clip-editor">
                    <label>
                      Bezeichnung
                      <input
                        value={entwurf.title}
                        onChange={(e) => setEntwurf({ ...entwurf, title: e.target.value })}
                      />
                    </label>

                    <label>
                      Regieanweisung - worauf es bei der Clipauswahl ankommt
                      <textarea
                        rows={2}
                        value={entwurf.theme}
                        placeholder={
                          nachKrassheit
                            ? "z.B. möglichst Fails, hohe Sprünge, viel Risiko"
                            : "z.B. Oberteile gut sichtbar, Bewegung, Nahaufnahmen"
                        }
                        onChange={(e) => setEntwurf({ ...entwurf, theme: e.target.value })}
                      />
                      <span className="clip-meta">
                        Steuert, welche Clips gewählt werden - steht nicht im Bild. Leer lassen,
                        wenn egal. Leeren und speichern entfernt die Anweisung.
                      </span>
                    </label>

                    <div className="phase-editor">
                      <strong>Ordner für dieses Konzept</strong>
                      <OrdnerWahl
                        ordner={ordnerListe}
                        gewaehlt={entwurf.ordnerIds}
                        onChange={(ids) => setEntwurf({ ...entwurf, ordnerIds: ids })}
                        leerText="Keiner gewählt = Clips aus allen Ordnern der Sparte."
                      />
                      <span className="clip-meta">
                        Die Ordner gleichst du weiter an der Clip-Bibliothek ab - hier wählt das
                        Konzept nur aus, welche davon es benutzt.
                      </span>

                      <strong>Clip-Aufbau (optional)</strong>
                      <span className="clip-meta">
                        Der Reihe nach: z. B. 3 Clips aus „Action“, danach 4 aus „Kleidershots“.
                        Ohne Aufbau wählt die Auswahl frei aus den Ordnern oben.
                      </span>
                      {entwurf.plan.map((z, i) => (
                        <div key={i} className="field-row">
                          <label>
                            Anzahl
                            <input
                              type="number"
                              min={1}
                              max={12}
                              value={z.anzahl}
                              onChange={(e) =>
                                setEntwurf({
                                  ...entwurf,
                                  plan: entwurf.plan.map((p, j) =>
                                    j === i ? { ...p, anzahl: e.target.value } : p,
                                  ),
                                })
                              }
                            />
                          </label>
                          <label>
                            Sekunden je Clip
                            <input
                              value={z.sekunden}
                              placeholder="2"
                              onChange={(e) =>
                                setEntwurf({
                                  ...entwurf,
                                  plan: entwurf.plan.map((p, j) =>
                                    j === i ? { ...p, sekunden: e.target.value } : p,
                                  ),
                                })
                              }
                            />
                          </label>
                          <label>
                            Bezeichnung
                            <input
                              value={z.label}
                              placeholder="z.B. Action"
                              onChange={(e) =>
                                setEntwurf({
                                  ...entwurf,
                                  plan: entwurf.plan.map((p, j) =>
                                    j === i ? { ...p, label: e.target.value } : p,
                                  ),
                                })
                              }
                            />
                          </label>
                          <div>
                            <span className="clip-meta">Aus diesen Ordnern</span>
                            <OrdnerWahl
                              ordner={ordnerListe}
                              gewaehlt={z.ordnerIds}
                              onChange={(ids) =>
                                setEntwurf({
                                  ...entwurf,
                                  plan: entwurf.plan.map((p, j) => (j === i ? { ...p, ordnerIds: ids } : p)),
                                })
                              }
                              leerText="Keiner gewählt = die Ordner des Konzepts."
                            />
                          </div>
                          <button
                            type="button"
                            className="secondary klein"
                            onClick={() =>
                              setEntwurf({ ...entwurf, plan: entwurf.plan.filter((_, j) => j !== i) })
                            }
                          >
                            Abschnitt entfernen
                          </button>
                        </div>
                      ))}
                      <button
                        type="button"
                        className="secondary klein"
                        onClick={() =>
                          setEntwurf({
                            ...entwurf,
                            plan: [...entwurf.plan, { anzahl: "3", ordnerIds: [], sekunden: "2", label: "" }],
                          })
                        }
                      >
                        + Abschnitt
                      </button>
                      {entwurf.plan.length > 0 && (
                        <span className="clip-meta">
                          Zusammen{" "}
                          {entwurf.plan.reduce((a, z) => a + (Number(z.anzahl) || 0), 0)} Clips,
                          etwa{" "}
                          {entwurf.plan
                            .reduce(
                              (a, z) =>
                                a + (Number(z.anzahl) || 0) * (Number(z.sekunden.replace(",", ".")) || 2),
                              0,
                            )
                            .toFixed(1)}{" "}
                          Sekunden.
                        </span>
                      )}
                    </div>

                    {serie && (
                      <label>
                        Nächste Zahl
                        <input
                          type="number"
                          min={1}
                          value={entwurf.counterNext}
                          onChange={(e) => setEntwurf({ ...entwurf, counterNext: e.target.value })}
                        />
                        <span className="clip-meta">
                          Die Zahl, die das nächste Video bekommt. Hier korrigierst du den Zähler,
                          falls etwas dazwischenkam. Der Text braucht den Platzhalter {"{n}"}.
                        </span>
                      </label>
                    )}

                    {eigeneCaption && (
                      <label>
                        Caption (Instagram-Bildunterschrift)
                        <textarea
                          rows={3}
                          value={entwurf.postCaption}
                          placeholder="z.B. Willst du das lernen? Schick mir eine DM!"
                          onChange={(e) => setEntwurf({ ...entwurf, postCaption: e.target.value })}
                        />
                        <span className="clip-meta">
                          Wird genau so gepostet (plus Hashtags der Sparte), nichts davon schreibt
                          die KI. Leer = der Hook-Text wird als Caption genommen.
                        </span>
                      </label>
                    )}

                    {entwurf.phases.map((phase, i) => (
                      <div key={i} className="phase-editor">
                        <label>
                          <span>
                            {entwurf.phases.length === 1
                              ? "Text"
                              : i === 0
                                ? "Aufbau - der Text, der die Erwartung setzt"
                                : i === entwurf.phases.length - 1
                                  ? "Pointe - die Antwort, die die Montage beweist"
                                  : `Text ${i + 1}`}
                          </span>
                          <textarea
                            rows={3}
                            value={phase.text}
                            onChange={(e) => phaseAendern(i, "text", e.target.value)}
                          />
                        </label>
                        <div className="field-row">
                          <label>
                            Dauer (s)
                            <input
                              type="number"
                              min={1}
                              step={0.5}
                              value={phase.seconds}
                              onChange={(e) => phaseAendern(i, "seconds", e.target.value)}
                            />
                          </label>
                          <label>
                            Bild dazu (steuert die Clipwahl)
                            <input
                              value={phase.sceneHint}
                              placeholder="z.B. ruhig dastehend, kein Trick"
                              onChange={(e) => phaseAendern(i, "sceneHint", e.target.value)}
                            />
                          </label>
                          <button
                            className="secondary"
                            onClick={() =>
                              setEntwurf({
                                ...entwurf,
                                phases: entwurf.phases.filter((_, j) => j !== i),
                              })
                            }
                            disabled={entwurf.phases.length < 2}
                          >
                            Phase entfernen
                          </button>
                        </div>
                      </div>
                    ))}

                    <div className="actions">
                      <button
                        className="secondary"
                        onClick={() =>
                          setEntwurf({
                            ...entwurf,
                            phases: [
                              ...entwurf.phases,
                              { text: "", seconds: 3, role: "payoff", sceneHint: "" },
                            ],
                          })
                        }
                      >
                        Phase hinzufügen
                      </button>
                      <button onClick={() => speichern(concept.id)} disabled={busy !== null}>
                        {busy === concept.id ? "Speichert …" : "Speichern"}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>

    {/* Archivierte Konzepte: nicht geloescht, aber nirgends mehr im Einsatz.
        Von hier aus wieder aktivierbar. */}
    <section className="library">
      <div className="live-head">
        <h2>
          <button
            className="abschnitt-titel"
            onClick={() => setArchivAuf(!archivAuf)}
            aria-expanded={archivAuf}
          >
            <span className="video-pfeil">{archivAuf ? "▾" : "▸"}</span>
            Archivierte Konzepte
            <span className="ordner-zahl">{archivierte.length}</span>
          </button>
        </h2>
      </div>

      {archivAuf &&
        (archivierte.length === 0 ? (
          <p className="empty-state">
            Nichts archiviert. Mit „Deaktivieren“ an einem Konzept landet es hier und wird nicht
            mehr verwendet.
          </p>
        ) : (
          <ul className="clips">
            {archivierte.map((concept) => (
              <li key={concept.id} className="clip">
                <div className="clip-row" style={{ cursor: "default" }}>
                  <span className="clip-name">
                    {concept.title}
                    <span className="tag">{concept.textStyle}</span>
                  </span>
                  <span className="clip-meta">
                    {concept.clipCount} Einstellungen · {concept.totalSeconds}s gesamt
                  </span>
                  <span className="clip-meta">Text: {concept.hookText.replace(/\n/g, " ")}</span>
                  <div className="actions" style={{ marginTop: 8, marginBottom: 0 }}>
                    <button
                      onClick={() => archivierenUmschalten(concept, false)}
                      disabled={busy !== null}
                    >
                      {busy === `arch-${concept.id}` ? "…" : "Reaktivieren"}
                    </button>
                    <button
                      className="secondary"
                      onClick={() => {
                        if (window.confirm(`„${concept.title}“ endgültig löschen?`)) {
                          loeschen(concept.id);
                        }
                      }}
                      disabled={busy !== null}
                    >
                      Löschen
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        ))}
    </section>
    </>
  );
}
