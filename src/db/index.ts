import { AsyncLocalStorage } from 'node:async_hooks';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

export class PostgresAccessBlockedError extends Error {
  readonly status = 500;
  readonly code = 'POSTGRES_BLOCKED_IN_FIRESTORE_MODE';

  constructor(operation = 'PostgreSQL query') {
    super(
      `Acesso ao PostgreSQL bloqueado (${operation}) enquanto DATABASE_PROVIDER=firestore fora de rotina explícita de migração/reconciliação.`,
    );
    this.name = 'PostgresAccessBlockedError';
  }
}

const pgMigrationAccessStorage = new AsyncLocalStorage<boolean>();

export function isPostgresMigrationContext(): boolean {
  return pgMigrationAccessStorage.getStore() === true;
}

export function isPostgresAccessBlocked(): boolean {
  const provider = (process.env['DATABASE_PROVIDER'] || 'postgres').trim().toLowerCase();
  if (provider !== 'firestore') return false;
  return !isPostgresMigrationContext();
}

export function assertPostgresAllowed(operation = 'PostgreSQL query'): void {
  if (isPostgresAccessBlocked()) {
    throw new PostgresAccessBlockedError(operation);
  }
}

export async function runWithPostgresMigrationAccess<T>(fn: () => Promise<T>): Promise<T> {
  return pgMigrationAccessStorage.run(true, fn);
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

const rawPool = createPool();
const rawDb = drizzle(rawPool, { schema });

export const pool = new Proxy(rawPool, {
  get(target, prop, receiver) {
    if (prop === 'query' || prop === 'connect') {
      assertPostgresAllowed(`pool.${String(prop)}`);
    }
    const val = Reflect.get(target, prop, receiver);
    return typeof val === 'function' ? val.bind(target) : val;
  },
});

const PG_MUTATION_OR_QUERY_METHODS = new Set([
  'select',
  'selectDistinct',
  'selectDistinctOn',
  'insert',
  'update',
  'delete',
  'execute',
  'transaction',
  'query',
]);

export const db = new Proxy(rawDb, {
  get(target, prop, receiver) {
    if (typeof prop === 'string' && PG_MUTATION_OR_QUERY_METHODS.has(prop)) {
      assertPostgresAllowed(`db.${prop}`);
    }
    const val = Reflect.get(target, prop, receiver);
    return typeof val === 'function' ? val.bind(target) : val;
  },
});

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
      await rawPool.query('SELECT 1');
      const tablesRes = await rawPool.query<{ table_name: string }>(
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
