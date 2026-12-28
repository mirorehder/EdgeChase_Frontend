import type { PostMitId } from "./daten";
import { kontoFuerSparte, ladeKennzahlen, type Kennzahl, type Konto, type KontoErgebnis } from "./instagram";

export type SpartenKennzahl = {
  track: string;
  videos30: number;
  views7: number;
  views30: number;
  likes30: number;
  kommentare30: number;
  /** Videos mit auslesbaren Zahlen (Likes/Kommentare). */
  ausgelesen: number;
  /** Videos mit auslesbaren Aufrufen. */
  mitAufrufen: number;
  top: { titel: string; views: number; permalink: string | null; postedAt: Date }[];
};

export type Kennzahlen = {
  konten: KontoErgebnis[];
  proSparte: Map<string, SpartenKennzahl>;
  proPost: Map<string, Kennzahl>;
};

export async function berechneKennzahlen(posts: PostMitId[]): Promise<Kennzahlen> {
  const nachKonto = new Map<Konto, string[]>();
  for (const p of posts) {
    const k = kontoFuerSparte(p.track);
    nachKonto.set(k, [...(nachKonto.get(k) ?? []), p.mediaId]);
  }
  // Beide Konten gelten als abgefragt, auch ohne Posts - so erscheint ein fehlender Token als Hinweis.
  const konten = await Promise.all(
    (["edgechase", "docmeiro"] as Konto[]).map((k) => ladeKennzahlen(k, nachKonto.get(k) ?? [])),
  );

  const proPost = new Map<string, Kennzahl>();
  for (const k of konten) for (const [id, w] of k.werte) proPost.set(id, w);

  const grenze7 = Date.now() - 7 * 86_400_000;
  const proSparte = new Map<string, SpartenKennzahl>();
  for (const p of posts) {
    const z =
      proSparte.get(p.track) ??
      ({
        track: p.track,
        videos30: 0,
        views7: 0,
        views30: 0,
        likes30: 0,
        kommentare30: 0,
        ausgelesen: 0,
        mitAufrufen: 0,
        top: [],
      } satisfies SpartenKennzahl);
    z.videos30++;
    const w = proPost.get(p.mediaId);
    if (w && (w.views !== null || w.likes !== null)) {
      z.ausgelesen++;
      z.likes30 += w.likes ?? 0;
      z.kommentare30 += w.kommentare ?? 0;
      if (w.views !== null) {
        z.mitAufrufen++;
        z.views30 += w.views;
        if (p.postedAt.getTime() >= grenze7) z.views7 += w.views;
        z.top.push({ titel: p.titel, views: w.views, permalink: w.permalink, postedAt: p.postedAt });
      }
    }
    proSparte.set(p.track, z);
  }
  for (const z of proSparte.values()) {
    z.top.sort((a, b) => b.views - a.views);
    z.top = z.top.slice(0, 3);
  }
  return { konten, proSparte, proPost };
}
