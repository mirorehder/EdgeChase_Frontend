"use client";

import { useState } from "react";

export function BackflipSchalter({ start }: { start: boolean }) {
  const [an, setAn] = useState(start);
  const [busy, setBusy] = useState(false);
  const [fehler, setFehler] = useState<string | null>(null);

  async function umlegen() {
    const neu = !an;
    setBusy(true);
    setFehler(null);
    try {
      const res = await fetch("/api/backflip-config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: neu }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Fehlgeschlagen.");
      setAn(neu);
    } catch (err) {
      setFehler(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ig-schalter-block">
      <div className="ig-schalter-zeile">
        <span>Backflip-Warteliste</span>
        <button
          className={`ig-toggle ${an ? "ig-toggle-an" : "ig-toggle-aus"}`}
          onClick={umlegen}
          disabled={busy}
          aria-pressed={an}
        >
          {busy ? "…" : an ? "An" : "Aus"}
        </button>
        {fehler && <span className="ig-schwach">{fehler}</span>}
      </div>
    </div>
  );
}
