import pg from 'pg';
import { config } from './config.js';
import { SCHEMA } from './schema.js';

// BIGINT / COUNT come back as strings by default; ids comfortably fit in a JS number.
pg.types.setTypeParser(20, (v) => Number(v));

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 20 });

export type Db = pg.Pool | pg.PoolClient;

export async function q<T = any>(text: string, params: unknown[] = [], db: Db = pool): Promise<T[]> {
  const r = await db.query(text, params);
  return r.rows as T[];
}

export async function q1<T = any>(text: string, params: unknown[] = [], db: Db = pool): Promise<T | null> {
  const rows = await q<T>(text, params, db);
  return rows[0] ?? null;
}

export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export async function migrate(): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await pool.query('SELECT 1');
      break;
    } catch (e) {
      if (attempt >= 60) throw e;
      console.log(`[db] waiting for database (${attempt})...`);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  // Serialize concurrent migrations (e.g. several app replicas starting at once).
  await tx(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(424242)');
    await c.query(SCHEMA);
  });
  console.log('[db] schema ready');
}

export function isUniqueViolation(e: unknown): boolean {
  return (e as { code?: string })?.code === '23505';
}
