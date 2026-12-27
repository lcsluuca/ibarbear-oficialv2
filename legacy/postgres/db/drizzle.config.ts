import { defineConfig } from 'drizzle-kit';
import * as dotenv from 'dotenv';

dotenv.config();

const sqlHost = process.env['SQL_HOST'];
const sqlDbName = process.env['SQL_DB_NAME'];
const user = process.env['SQL_ADMIN_USER'] || process.env['SQL_USER'];
const password = process.env['SQL_ADMIN_PASSWORD'] || process.env['SQL_PASSWORD'];
const port = Number(process.env['SQL_PORT'] || 5432);
const sslRaw = (process.env['SQL_SSL'] || 'false').trim().toLowerCase();
const sslEnabled = sslRaw === 'true' || sslRaw === '1' || sslRaw === 'require';
const rejectUnauthorized =
  (process.env['SQL_SSL_REJECT_UNAUTHORIZED'] || 'true').trim().toLowerCase() !== 'false';

if (!sqlHost) throw new Error('SQL_HOST must be set in environment variables.');
if (!sqlDbName) throw new Error('SQL_DB_NAME must be set in environment variables.');
if (!user) throw new Error('SQL_ADMIN_USER (ou SQL_USER em ambiente local) deve estar definido.');
if (!password) throw new Error('SQL_ADMIN_PASSWORD (ou SQL_PASSWORD em ambiente local) deve estar definido.');

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  schemaFilter: ['public'],
  dbCredentials: {
    host: sqlHost,
    port: Number.isFinite(port) && port > 0 ? port : 5432,
    user,
    password,
    database: sqlDbName,
    ssl: sslEnabled ? { rejectUnauthorized } : false,
  },
  migrations: {
    table: '__drizzle_migrations',
    schema: 'public',
  },
  verbose: true,
  strict: true,
});
