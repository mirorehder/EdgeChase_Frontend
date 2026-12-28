import { Pool } from "pg";

/**
 * Nur-Lesen-Zugriff auf die Datenbanken.
 *
 * Das Dashboard schreibt nirgends: jede Abfrage läuft in einer Transaktion,
 * die als "READ ONLY" eröffnet wird. Selbst ein Tippfehler im Code könnte also
 * nichts ändern. Zusätzlich sollte in Neon eine Rolle mit reinem Leserecht
 * verwendet werden (siehe README).
 */
const pools = new Map<string, Pool>();

function poolFuer(url: string): Pool {
  let pool = pools.get(url);
  if (!pool) {
    pool = new Pool({ connectionString: url, max: 3, idleTimeoutMillis: 10_000 });
    pools.set(url, pool);
  }
  return pool;
}

export type Quelle = "content";

const ENV: Record<Quelle, string> = {
  content: "CONTENT_DATABASE_URL",
};

export function istVerbunden(quelle: Quelle): boolean {
  return !!process.env[ENV[quelle]]?.trim();
}

export async function lese<T = Record<string, unknown>>(
  quelle: Quelle,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const url = process.env[ENV[quelle]]?.trim();
  if (!url) throw new Error(`${ENV[quelle]} ist nicht gesetzt.`);
  const client = await poolFuer(url).connect();
  try {
    await client.query("BEGIN READ ONLY");
    const ergebnis = await client.query(sql, params);
    return ergebnis.rows as T[];
  } finally {
    await client.query("ROLLBACK").catch(() => null);
    client.release();
  }
}
