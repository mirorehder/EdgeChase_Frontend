/**
 * Kennzahlen (Aufrufe, Likes, Kommentare) der gepostenen Reels, direkt von
 * Instagram. Nur Lesezugriff. Die Zugangsdaten kommen aus der Umgebung des
 * Dashboard-Projekts:
 *
 *   IG_TOKEN_EDGECHASE  - Token des EdgeChase-Kontos
 *   IG_TOKEN_DOCMEIRO   - Token des Doc-Meiro-Kontos
 *
 * Abgerufen wird per Batch-Aufruf (bis 50 Teilabfragen je Anfrage), die
 * Ergebnisse bleiben 30 Minuten im Speicher.
 */

const GRAPH = process.env.INSTAGRAM_GRAPH_URL?.trim() || "https://graph.facebook.com/v23.0";
const BATCH = 25; // je Medium zwei Teilabfragen -> 50 je Anfrage
const FRISCH_MS = 30 * 60 * 1000;

export type Konto = "edgechase" | "docmeiro";

export const KONTO_NAME: Record<Konto, string> = {
  edgechase: "EdgeChase",
  docmeiro: "Doc Meiro",
};

export function kontoFuerSparte(track: string): Konto {
  return track === "viral" || track === "coaching" || track === "serie" ? "docmeiro" : "edgechase";
}

function tokenFuer(konto: Konto): string | null {
  const wert =
    konto === "edgechase" ? process.env.IG_TOKEN_EDGECHASE : process.env.IG_TOKEN_DOCMEIRO;
  return wert?.trim() || null;
}

export type Kennzahl = {
  views: number | null;
  reach: number | null;
  likes: number | null;
  kommentare: number | null;
  permalink: string | null;
};

export type KontoErgebnis = {
  konto: Konto;
  tokenVorhanden: boolean;
  fehler: string | null;
  /** Meldung von Instagram, falls die Aufrufe (Insights) nicht lesbar sind - Likes und Kommentare gehen dann trotzdem. */
  insightsFehler: string | null;
  werte: Map<string, Kennzahl>;
};

const speicher = new Map<string, { zeit: number; wert: Kennzahl }>();

type BatchAntwort = { code: number; body: string } | null;

async function batchAbfrage(
  token: string,
  ids: string[],
): Promise<{ werte: Map<string, Kennzahl>; insightsFehler: string | null }> {
  const batch = ids.flatMap((id) => [
    { method: "GET", relative_url: `${id}?fields=like_count,comments_count,permalink` },
    { method: "GET", relative_url: `${id}/insights?metric=views,reach` },
  ]);
  const antwort = await fetch(GRAPH, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ access_token: token, batch: JSON.stringify(batch) }),
    cache: "no-store",
  });
  const roh = await antwort.text();
  if (!antwort.ok) {
    let text = roh.slice(0, 200);
    try {
      text = (JSON.parse(roh) as { error?: { message?: string } }).error?.message ?? text;
    } catch {
      // Rohtext genügt
    }
    throw new Error(text);
  }
  const teile = JSON.parse(roh) as BatchAntwort[];
  const ergebnis = new Map<string, Kennzahl>();
  let insightsFehler: string | null = null;

  ids.forEach((id, i) => {
    const felder = teile[i * 2];
    const insights = teile[i * 2 + 1];
    const k: Kennzahl = { views: null, reach: null, likes: null, kommentare: null, permalink: null };
    if (felder && felder.code === 200) {
      const j = JSON.parse(felder.body) as {
        like_count?: number;
        comments_count?: number;
        permalink?: string;
      };
      k.likes = j.like_count ?? null;
      k.kommentare = j.comments_count ?? null;
      k.permalink = j.permalink ?? null;
    }
    if (insights && insights.code !== 200 && !insightsFehler) {
      try {
        insightsFehler =
          (JSON.parse(insights.body) as { error?: { message?: string } }).error?.message ??
          `Fehlercode ${insights.code}`;
      } catch {
        insightsFehler = `Fehlercode ${insights.code}`;
      }
    }
    if (insights && insights.code === 200) {
      const j = JSON.parse(insights.body) as {
        data?: { name: string; values?: { value: number }[]; total_value?: { value: number } }[];
      };
      for (const m of j.data ?? []) {
        const v = m.total_value?.value ?? m.values?.[0]?.value ?? null;
        if (m.name === "views") k.views = v;
        if (m.name === "reach") k.reach = v;
      }
    }
    ergebnis.set(id, k);
  });
  return { werte: ergebnis, insightsFehler };
}

export async function ladeKennzahlen(konto: Konto, ids: string[]): Promise<KontoErgebnis> {
  const token = tokenFuer(konto);
  const ergebnis: KontoErgebnis = {
    konto,
    tokenVorhanden: !!token,
    fehler: null,
    insightsFehler: null,
    werte: new Map(),
  };
  if (!token) return ergebnis;

  const jetzt = Date.now();
  const offen: string[] = [];
  for (const id of new Set(ids)) {
    const treffer = speicher.get(`${konto}:${id}`);
    if (treffer && jetzt - treffer.zeit < FRISCH_MS) ergebnis.werte.set(id, treffer.wert);
    else offen.push(id);
  }

  try {
    for (let i = 0; i < offen.length; i += BATCH) {
      const teil = offen.slice(i, i + BATCH);
      const { werte, insightsFehler } = await batchAbfrage(token, teil);
      if (insightsFehler && !ergebnis.insightsFehler) ergebnis.insightsFehler = insightsFehler;
      for (const [id, wert] of werte) {
        // Nur Treffer merken, bei denen wirklich etwas ankam.
        if (wert.views !== null || wert.likes !== null) {
          speicher.set(`${konto}:${id}`, { zeit: Date.now(), wert });
        }
        ergebnis.werte.set(id, wert);
      }
    }
  } catch (fehler) {
    ergebnis.fehler = fehler instanceof Error ? fehler.message : String(fehler);
  }
  return ergebnis;
}
