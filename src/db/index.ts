import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

function buildSslOption() {
  const raw = (process.env['SQL_SSL'] || '').trim().toLowerCase();
  if (raw === 'true' || raw === '1' || raw === 'require' || raw === 'yes') {
    const rejectUnauthorizedRaw = (process.env['SQL_SSL_REJECT_UNAUTHORIZED'] || 'true')
      .trim()
      .toLowerCase();
    return {
      rejectUnauthorized: rejectUnauthorizedRaw !== 'false' && rejectUnauthorizedRaw !== '0',
    };
  }
  return undefined;
}

export const createPool = () => {
  if (!global._postgresPool) {
    const port = Number(process.env['SQL_PORT'] || 5432);
    global._postgresPool = new Pool({
      host: process.env['SQL_HOST'],
      port: Number.isFinite(port) && port > 0 ? port : 5432,
      user: process.env['SQL_USER'],
      password: process.env['SQL_PASSWORD'],
      database: process.env['SQL_DB_NAME'],
      ssl: buildSslOption(),
      max: 12,
      connectionTimeoutMillis: 15000,
    });

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err.message);
    });
  }
  return global._postgresPool;
};

export const pool = createPool();
export const db = drizzle(pool, { schema });

export const REQUIRED_CORE_TABLES = [
  'users',
  'barbershops',
  'appointments',
  'subscription_payments',
  'user_sessions',
  'auth_tokens',
  'admin_accounts',
  'rate_limit_buckets',
  'system_logs',
] as const;

export async function checkDatabaseHealth(timeoutMs = 2500): Promise<{
  ok: boolean;
  latencyMs: number;
  schemaOk: boolean;
  missingTables: string[];
}> {
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const queryPromise = (async () => {
      await pool.query('SELECT 1');
      const tablesRes = await pool.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
      );
      const present = new Set(tablesRes.rows.map((r) => r.table_name));
      const missingTables = REQUIRED_CORE_TABLES.filter((t) => !present.has(t));
      return {
        ok: true,
        latencyMs: Date.now() - started,
        schemaOk: missingTables.length === 0,
        missingTables,
      };
    })();

    const timeoutPromise = new Promise<{
      ok: boolean;
      latencyMs: number;
      schemaOk: boolean;
      missingTables: string[];
    }>((resolve) => {
      timer = setTimeout(() => {
        resolve({
          ok: false,
          latencyMs: Date.now() - started,
          schemaOk: false,
          missingTables: [],
        });
      }, timeoutMs);
    });

    return await Promise.race([queryPromise, timeoutPromise]);
  } catch {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      schemaOk: false,
      missingTables: [],
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
