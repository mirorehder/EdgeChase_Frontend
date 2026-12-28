import { istVerbunden, lese } from "./db";

/** Alle Sparten in der Reihenfolge der Anzeige. */
export const SPARTEN = [
  { key: "promo", name: "Promo", generator: "EdgeChase" },
  { key: "promo_de", name: "Promo Deutsch", generator: "EdgeChase" },
  { key: "sports", name: "Sports", generator: "EdgeChase" },
  { key: "clothing", name: "Clothing", generator: "EdgeChase" },
  { key: "interaktion", name: "Interaktion", generator: "EdgeChase" },
  { key: "backflip", name: "Backflip Warteliste", generator: "EdgeChase" },
  { key: "viral", name: "Viral", generator: "Doc Meiro" },
  { key: "coaching", name: "Coaching", generator: "Doc Meiro" },
  { key: "serie", name: "Serie", generator: "Doc Meiro" },
] as const;

export type Ampel = "gruen" | "gelb" | "rot" | "grau";

export type Spartenzeile = {
  key: string;
  name: string;
  generator: string;
  /** Läuft der Tageslauf für diese Sparte? */
  tageslauf: boolean | null;
  /** Geht das Video direkt nach dem Erstellen raus? */
  direktPosten: boolean | null;
  heute: number;
  tage7: number;
  tage30: number;
  letzter: Date | null;
  fehler3: number;
  haengt: number;
  ampel: Ampel;
  hinweis: string;
};

export type Post = {
  track: string;
  titel: string;
  postedAt: Date;
  sound: string | null;
  mediaId: string | null;
  origin: string;
};

export type Fehler = {
  at: Date;
  track: string;
  quelle: string;
  text: string;
};

export type Tagesmatrix = {
  tage: string[];
  zeilen: { key: string; name: string; werte: number[] }[];
};

export type PostMitId = { track: string; mediaId: string; postedAt: Date; titel: string };

export type Uebersicht = {
  verbunden: boolean;
  /** Alle Posts der letzten 30 Tage mit Instagram-ID (für die Kennzahlen). */
  posts30: PostMitId[];
  fehlermeldung: string | null;
  sparten: Spartenzeile[];
  posts: Post[];
  fehler: Fehler[];
  matrix: Tagesmatrix;
};

type ZaehlRow = {
  track: string;
  heute: string;
  tage7: string;
  tage30: string;
  letzter: Date | null;
  fehler3: string;
  haengt: string;
};

const STUNDEN_OHNE_POST = 36;

function ampelFuer(z: {
  tageslauf: boolean | null;
  direktPosten: boolean | null;
  letzter: Date | null;
  fehler3: number;
  haengt: number;
}): { ampel: Ampel; hinweis: string } {
  if (z.fehler3 > 0 || z.haengt > 0) {
    const teile: string[] = [];
    if (z.fehler3 > 0) teile.push(`${z.fehler3} fehlgeschlagen (3 Tage)`);
    if (z.haengt > 0) teile.push(`${z.haengt} hängt in der Warteschlange`);
    return { ampel: "rot", hinweis: teile.join(", ") };
  }
  if (!z.tageslauf) return { ampel: "grau", hinweis: "Tageslauf aus" };
  if (z.direktPosten === false) {
    return { ampel: "gelb", hinweis: "Tageslauf an, aber „Direkt posten“ ist aus" };
  }
  const stunden = z.letzter ? (Date.now() - z.letzter.getTime()) / 3_600_000 : Infinity;
  if (stunden > STUNDEN_OHNE_POST) {
    return {
      ampel: "gelb",
      hinweis: z.letzter
        ? `Seit ${Math.round(stunden)} Stunden nichts gepostet`
        : "Noch nie gepostet",
    };
  }
  return { ampel: "gruen", hinweis: "läuft" };
}

export async function ladeUebersicht(): Promise<Uebersicht> {
  const leer: Uebersicht = {
    verbunden: istVerbunden("content"),
    posts30: [],
    fehlermeldung: null,
    sparten: [],
    posts: [],
    fehler: [],
    matrix: { tage: [], zeilen: [] },
  };
  if (!leer.verbunden) return leer;

  try {
    const [zaehl, plan, direkt, daily, posts, activity, kaputt, matrixRows, mit30] = await Promise.all([
      lese<ZaehlRow>(
        "content",
        `SELECT track,
           count(*) FILTER (WHERE "postedAt" >= now() - interval '1 day') AS heute,
           count(*) FILTER (WHERE "postedAt" >= now() - interval '7 days') AS tage7,
           count(*) FILTER (WHERE "postedAt" >= now() - interval '30 days') AS tage30,
           max("postedAt") AS letzter,
           count(*) FILTER (WHERE status = 'failed' AND "createdAt" >= now() - interval '3 days') AS fehler3,
           count(*) FILTER (WHERE status IN ('queued','rendering')
                              AND "createdAt" < now() - interval '2 hours'
                              AND "createdAt" >= now() - interval '3 days') AS haengt
         FROM "PromoVideo" GROUP BY track`,
      ),
      lese<{ id: string; enabled: boolean }>("content", `SELECT id, enabled FROM "TrackSchedule"`),
      lese<{ id: string; enabled: boolean }>("content", `SELECT id, enabled FROM "PostZeitplan"`),
      lese<{ id: string; enabled: boolean }>("content", `SELECT id, enabled FROM "DailyConfig"`),
      lese<{
        track: string;
        hookText: string;
        fileTitle: string | null;
        postedAt: Date;
        postSoundTitle: string | null;
        soundTitle: string | null;
        postedMediaId: string | null;
        origin: string;
      }>(
        "content",
        `SELECT track, "hookText", "fileTitle", "postedAt", "postSoundTitle", "soundTitle",
                "postedMediaId", origin
         FROM "PromoVideo" WHERE "postedAt" IS NOT NULL
         ORDER BY "postedAt" DESC LIMIT 40`,
      ),
      lese<{ at: Date; track: string; message: string }>(
        "content",
        `SELECT at, track, message FROM "ActivityLog"
         WHERE level = 'error' AND at >= now() - interval '7 days'
         ORDER BY at DESC LIMIT 60`,
      ),
      lese<{
        createdAt: Date;
        track: string;
        status: string;
        lastError: string | null;
        postError: string | null;
        hookText: string;
      }>(
        "content",
        `SELECT "createdAt", track, status, "lastError", "postError", "hookText"
         FROM "PromoVideo"
         WHERE "createdAt" >= now() - interval '3 days'
           AND (status = 'failed' OR "postError" IS NOT NULL)
         ORDER BY "createdAt" DESC LIMIT 40`,
      ),
      lese<{ tag: string; track: string; n: string }>(
        "content",
        `SELECT to_char("postedAt" AT TIME ZONE 'Europe/Zurich', 'YYYY-MM-DD') AS tag, track, count(*) AS n
         FROM "PromoVideo"
         WHERE "postedAt" >= now() - interval '14 days'
         GROUP BY 1, 2`,
      ),
      lese<{ track: string; id: string; postedAt: Date; hookText: string; fileTitle: string | null }>(
        "content",
        `SELECT track, "postedMediaId" AS id, "postedAt", "hookText", "fileTitle"
         FROM "PromoVideo"
         WHERE "postedAt" >= now() - interval '30 days' AND "postedMediaId" IS NOT NULL
         ORDER BY "postedAt" DESC`,
      ),
    ]);

    leer.posts30 = mit30.map((p) => ({
      track: p.track,
      mediaId: p.id,
      postedAt: p.postedAt,
      titel: (p.fileTitle || p.hookText || "").slice(0, 100),
    }));

    const zaehlNach = new Map(zaehl.map((r) => [r.track, r]));
    const planNach = new Map(plan.map((r) => [r.id, r.enabled]));
    const direktNach = new Map(direkt.map((r) => [r.id, r.enabled]));
    // Der Promo-Tageslauf hängt an "DailyConfig" (Zeile "default" = Promo).
    const dailyNach = new Map(daily.map((r) => [r.id === "default" ? "promo" : r.id, r.enabled]));

    const bekannt = new Set<string>(SPARTEN.map((s) => s.key));
    const zusatz = [...zaehlNach.keys()]
      .filter((k) => !bekannt.has(k))
      .map((k) => ({ key: k, name: k, generator: "?" }));

    leer.sparten = [...SPARTEN, ...zusatz].map((s) => {
      const z = zaehlNach.get(s.key);
      const tageslauf =
        s.key === "promo" || s.key === "promo_de"
          ? (dailyNach.get(s.key) ?? null)
          : (planNach.get(s.key) ?? null);
      const zeile = {
        tageslauf,
        direktPosten: direktNach.get(s.key) ?? null,
        letzter: z?.letzter ?? null,
        fehler3: Number(z?.fehler3 ?? 0),
        haengt: Number(z?.haengt ?? 0),
      };
      const { ampel, hinweis } = ampelFuer(zeile);
      return {
        key: s.key,
        name: s.name,
        generator: s.generator,
        ...zeile,
        heute: Number(z?.heute ?? 0),
        tage7: Number(z?.tage7 ?? 0),
        tage30: Number(z?.tage30 ?? 0),
        ampel,
        hinweis,
      };
    });

    leer.posts = posts.map((p) => ({
      track: p.track,
      titel: (p.fileTitle || p.hookText || "").slice(0, 120),
      postedAt: p.postedAt,
      sound: p.postSoundTitle || p.soundTitle,
      mediaId: p.postedMediaId,
      origin: p.origin,
    }));

    leer.fehler = [
      ...activity.map((a) => ({ at: a.at, track: a.track, quelle: "Protokoll", text: a.message })),
      ...kaputt.map((k) => ({
        at: k.createdAt,
        track: k.track,
        quelle: k.postError && k.status !== "failed" ? "Posten" : "Video",
        text: `${k.hookText.slice(0, 60)} — ${k.lastError || k.postError || "fehlgeschlagen"}`,
      })),
    ]
      .sort((a, b) => b.at.getTime() - a.at.getTime())
      .slice(0, 80);

    // Tagesmatrix: die letzten 14 Tage, neueste zuerst.
    const tage: string[] = [];
    for (let i = 0; i < 14; i++) {
      const d = new Date(Date.now() - i * 86_400_000);
      tage.push(
        new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Zurich" }).format(d), // YYYY-MM-DD
      );
    }
    const wert = new Map(matrixRows.map((r) => [`${r.tag}|${r.track}`, Number(r.n)]));
    leer.matrix = {
      tage,
      zeilen: leer.sparten.map((s) => ({
        key: s.key,
        name: s.name,
        werte: tage.map((t) => wert.get(`${t}|${s.key}`) ?? 0),
      })),
    };
  } catch (fehler) {
    leer.fehlermeldung = fehler instanceof Error ? fehler.message : String(fehler);
  }

  return leer;
}
