import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';

interface JournalEntry {
  idx: number;
  tag: string;
  when: number;
}

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  return undefined;
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

async function main() {
  const dryRun = hasFlag('--dry-run');
  const verifyOnly = hasFlag('--verify-only');
  const targetSchema = (getArg('--schema') || 'public').replace(/[^a-zA-Z0-9_]/g, '');

  const host = process.env['SQL_HOST'];
  const database = process.env['SQL_DB_NAME'];
  const user = process.env['SQL_ADMIN_USER'] || process.env['SQL_USER'];
  const password = process.env['SQL_ADMIN_PASSWORD'] || process.env['SQL_PASSWORD'];
  const port = Number(process.env['SQL_PORT'] || 5432);
  const sslEnabled = ['true', '1', 'require'].includes(
    (process.env['SQL_SSL'] || '').trim().toLowerCase(),
  );
  const rejectUnauthorized =
    (process.env['SQL_SSL_REJECT_UNAUTHORIZED'] || 'true').trim().toLowerCase() !== 'false';

  if (!host || !database || !user || !password) {
    throw new Error(
      'Credenciais do banco ausentes (SQL_HOST, SQL_DB_NAME, SQL_ADMIN_USER/SQL_USER).',
    );
  }

  const journalPath = path.resolve(process.cwd(), 'drizzle', 'meta', '_journal.json');
  const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')) as {
    entries: JournalEntry[];
  };

  const pool = new Pool({
    host,
    port: Number.isFinite(port) && port > 0 ? port : 5432,
    user,
    password,
    database,
    ssl: sslEnabled ? { rejectUnauthorized } : false,
    max: 2,
    connectionTimeoutMillis: 15000,
  });

  const client = await pool.connect();
  const lockId = 322000322;

  try {
    await client.query(`SELECT pg_advisory_lock(${lockId})`);

    if (targetSchema !== 'public') {
      await client.query(`CREATE SCHEMA IF NOT EXISTS "${targetSchema}"`);
    }
    await client.query(`SET search_path TO "${targetSchema}"`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS "__drizzle_migrations" (
        id SERIAL PRIMARY KEY,
        hash TEXT NOT NULL UNIQUE,
        tag TEXT NOT NULL,
        created_at BIGINT NOT NULL
      )
    `);

    const appliedRes = await client.query<{ hash: string; tag: string }>(
      `SELECT hash, tag FROM "__drizzle_migrations" ORDER BY id ASC`,
    );
    const appliedHashes = new Set(appliedRes.rows.map((r) => r.hash));

    console.log(
      `[migrate] Schema alvo="${targetSchema}" | Aplicadas=${appliedRes.rows.length} | Total no journal=${journal.entries.length}`,
    );

    const pending: { entry: JournalEntry; sqlText: string; hash: string }[] = [];

    for (const entry of journal.entries) {
      const filePath = path.resolve(process.cwd(), 'drizzle', `${entry.tag}.sql`);
      const sqlText = fs.readFileSync(filePath, 'utf8');
      const hash = crypto.createHash('sha256').update(sqlText).digest('hex');
      if (!appliedHashes.has(hash)) {
        pending.push({ entry, sqlText, hash });
      }
    }

    if (verifyOnly) {
      console.log(`[migrate:verify] Pendentes: ${pending.map((p) => p.entry.tag).join(', ') || 'nenhuma'}`);
      return;
    }

    if (dryRun) {
      console.log(`[migrate:dry-run] Executaria: ${pending.map((p) => p.entry.tag).join(', ') || 'nenhuma'}`);
      return;
    }

    for (const item of pending) {
      console.log(`[migrate] Aplicando ${item.entry.tag}...`);
      await client.query('BEGIN');
      try {
        await client.query(item.sqlText);
        await client.query(
          `INSERT INTO "__drizzle_migrations" (hash, tag, created_at) VALUES ($1, $2, $3) ON CONFLICT (hash) DO NOTHING`,
          [item.hash, item.entry.tag, Date.now()],
        );
        await client.query('COMMIT');
        console.log(`[migrate] Concluída ${item.entry.tag}.`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }

    console.log('[migrate] Processo finalizado com sucesso.');
  } finally {
    await client.query(`SELECT pg_advisory_unlock(${lockId})`).catch(() => {});
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error('[migrate] Erro:', err instanceof Error ? err.message : err);
  process.exit(1);
});
