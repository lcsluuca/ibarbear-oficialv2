/**
 * Smoke test for compiled Hostinger artifact (node server.js) running exclusively
 * against the official Firebase Auth + Firestore Emulators (demo-ibarbear)
 * with ALL SQL_* environment variables unset.
 *
 * Verifies:
 * 1. Compiled server.js boots with NODE_ENV=production + APP_ENV=homologation + DATABASE_PROVIDER=firestore
 *    and ZERO SQL_* variables.
 * 2. /api/health/live returns 200 (version 4.0.0-beta.9) and /api/health/ready returns 200 (databaseProvider: "firestore").
 * 3. /api/auth/demo creates a tenant/session and POST /api/clients persists a client in the Firestore Emulator.
 * 4. After restarting server.js cleanly, the persisted client and session are still readable via GET /api/clients.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const PORT = Number(process.env.SMOKE_PORT || 3199);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const EXPECTED_VERSION = '4.0.0-beta.9';
const HOMOLOGATION_ACCESS_PASSWORD =
  process.env.HOMOLOGATION_ACCESS_PASSWORD || crypto.randomBytes(24).toString('hex');

function buildFirestoreOnlyEnv() {
  const env = { ...process.env };
  for (const key of [
    'SQL_HOST',
    'SQL_PORT',
    'SQL_DB_NAME',
    'SQL_USER',
    'SQL_PASSWORD',
    'SQL_ADMIN_USER',
    'SQL_ADMIN_PASSWORD',
    'ALLOW_IN_MEMORY_FIRESTORE_TEST',
  ]) {
    delete env[key];
  }
  return {
    ...env,
    NODE_ENV: 'production',
    APP_ENV: 'homologation',
    PORT: String(PORT),
    SERVE_STATIC: 'true',
    DATABASE_PROVIDER: 'firestore',
    RATE_LIMIT_STORE: 'firestore',
    FIREBASE_PROJECT_ID: process.env.FIREBASE_PROJECT_ID || 'demo-ibarbear',
    FIRESTORE_DATABASE_ID: '(default)',
    FIREBASE_PLAN_MODE: 'spark',
    FIREBASE_EDITION: 'standard',
    APP_URL: BASE_URL,
    ALLOWED_ORIGINS: BASE_URL,
    COOKIE_SAMESITE: 'lax',
    SESSION_SIGNING_SECRET:
      process.env.SESSION_SIGNING_SECRET || 'ci-only-ephemeral-signing-secret-min-32-chars!!',
    ADMIN_MFA_ENCRYPTION_KEY:
      process.env.ADMIN_MFA_ENCRYPTION_KEY || 'ci-only-ephemeral-mfa-key-minimum-32-chars!!',
    HOMOLOGATION_ACCESS_PASSWORD,
  };
}

function extractCookiePair(res, cookieName) {
  const list =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : res.headers.get('set-cookie')
        ? [res.headers.get('set-cookie')]
        : [];
  for (const raw of list) {
    if (!raw) continue;
    const firstPart = raw.split(';')[0]?.trim() || '';
    if (firstPart.startsWith(`${cookieName}=`)) {
      return firstPart;
    }
  }
  return '';
}

async function waitForHealth(timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE_URL}/api/health/live`);
      if (res.ok) return;
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${BASE_URL}/api/health/live`);
}

function startServer(label) {
  const child = spawn(process.execPath, ['server.js'], {
    env: buildFirestoreOnlyEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', (chunk) => {
    logs += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    logs += chunk.toString();
  });
  child.on('exit', (code, signal) => {
    if (code !== null && code !== 0 && signal !== 'SIGTERM') {
      console.error(`[${label}] exited unexpectedly (code=${code}, signal=${signal}):\n${logs}`);
    }
  });
  return { child, getLogs: () => logs };
}

async function stopServer(child) {
  if (!child || child.killed) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve();
    }, 4000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill('SIGTERM');
  });
}

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error('FIRESTORE_EMULATOR_HOST must be set (run via firebase emulators:exec).');
  }

  let s1 = startServer('boot-1');
  let token = '';
  let homologCookie = '';
  let createdClientId = 0;
  try {
    await waitForHealth();
    const live = await fetch(`${BASE_URL}/api/health/live`).then((r) => r.json());
    assert.equal(live.status, 'ok');
    assert.equal(live.version, EXPECTED_VERSION);

    // Unauthenticated visitor sees pre-launch page and gets 403 on protected APIs
    const prelaunchRes = await fetch(`${BASE_URL}/`);
    assert.equal(prelaunchRes.status, 200);
    const prelaunchHtml = await prelaunchRes.text();
    assert.match(prelaunchHtml, /Estamos preparando uma nova/);

    const blockedReadyRes = await fetch(`${BASE_URL}/api/health/ready`);
    assert.equal(blockedReadyRes.status, 403);

    const blockedClientsRes = await fetch(`${BASE_URL}/api/clients`);
    assert.equal(blockedClientsRes.status, 403);

    // Legitimate homologation gate authentication
    const gateLoginRes = await fetch(`${BASE_URL}/api/homologation/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-requested-with': 'KorteSPA',
      },
      body: JSON.stringify({ password: HOMOLOGATION_ACCESS_PASSWORD }),
    });
    assert.equal(gateLoginRes.status, 200, 'Expected /api/homologation/login 200');
    homologCookie = extractCookiePair(gateLoginRes, 'ibarbear_homolog_session');
    assert.ok(homologCookie.startsWith('ibarbear_homolog_session='), 'Expected homologation session cookie');

    const readyRes = await fetch(`${BASE_URL}/api/health/ready`, {
      headers: { cookie: homologCookie },
    });
    const ready = await readyRes.json();
    assert.equal(readyRes.status, 200, `Expected 200 from /api/health/ready, got ${readyRes.status}: ${JSON.stringify(ready)}`);
    assert.equal(ready.version, EXPECTED_VERSION);
    assert.equal(ready.databaseProvider, 'firestore');
    assert.equal(ready.checks.database, 'ok');

    const demoRes = await fetch(`${BASE_URL}/api/auth/demo`, {
      method: 'POST',
      headers: { cookie: homologCookie },
    });
    assert.equal(demoRes.status, 200, 'Expected /api/auth/demo 200');
    const demo = await demoRes.json();
    token = demo.token;
    assert.ok(typeof token === 'string' && token.startsWith('kt.'));

    const clientRes = await fetch(`${BASE_URL}/api/clients`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: homologCookie,
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        name: 'Cliente Persistencia Emulador',
        whatsapp: '11988887777',
      }),
    });
    assert.equal(clientRes.status, 201, `Expected POST /api/clients 201, got ${clientRes.status}`);
    const created = await clientRes.json();
    createdClientId = created.id;
    assert.ok(createdClientId > 0);
  } finally {
    await stopServer(s1.child);
  }

  // Restart compiled server.js to prove data persisted in official Firestore Emulator
  let s2 = startServer('boot-2');
  try {
    await waitForHealth();
    const unauthClientsRes = await fetch(`${BASE_URL}/api/clients`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(unauthClientsRes.status, 403, 'Expected /api/clients 403 without homologation session');

    const listRes = await fetch(`${BASE_URL}/api/clients`, {
      headers: {
        cookie: homologCookie,
        authorization: `Bearer ${token}`,
      },
    });
    assert.equal(listRes.status, 200, `Expected GET /api/clients 200 after restart, got ${listRes.status}`);
    const body = await listRes.json();
    const clients = Array.isArray(body) ? body : body.clients || body.items || [];
    const found = clients.find((c) => c.id === createdClientId && c.name === 'Cliente Persistencia Emulador');
    assert.ok(found, 'Persisted client must survive full server.js restart in Firestore Emulator');
    console.log(
      `PASS: node server.js (Firestore-only, zero SQL_*) survived restart with persisted client #${createdClientId}.`,
    );
  } finally {
    await stopServer(s2.child);
  }
}

main().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
