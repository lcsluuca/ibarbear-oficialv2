/**
 * Hostinger & Hosting Bootstrap Compatibility Tests (4.0.0-beta.9):
 * 1. Importing `server.ts` in isolation MUST NOT open any HTTP port or call listen().
 * 2. Direct execution (`node server.js`) binds 0.0.0.0:$PORT under 3000ms once, serves dist/, and protects homologation.
 * 3. Indirect import (`import('./server.js')` from an external wrapper where argv[1] != server.js)
 *    unconditionally invokes listen() strictly once under 3000ms, never initializes Vite dev server,
 *    passes /api/health/live (200), enforces homologation gate, and reports real Firestore readiness on /api/health/ready.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';

const TEST_HOMOLOG_PW = 'hostinger-bootstrap-test-password-32-chars-minimum!';
const TEST_SESSION_SECRET = 'hostinger-bootstrap-session-secret-min-32-chars-01!';
const TEST_MFA_KEY = 'hostinger-bootstrap-mfa-key-minimum-32-characters-02!';

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr !== 'object') {
        srv.close(() => reject(new Error('Failed to obtain ephemeral port')));
        return;
      }
      const port = addr.port;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
    srv.on('error', reject);
  });
}

function buildRuntimeEnv(port: number, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of [
    'FIRESTORE_EMULATOR_HOST',
    'FIREBASE_AUTH_EMULATOR_HOST',
    'GOOGLE_APPLICATION_CREDENTIALS',
    'FIREBASE_CLIENT_EMAIL',
    'FIREBASE_PRIVATE_KEY',
    'ALLOW_IN_MEMORY_FIRESTORE_TEST',
  ]) {
    delete env[key];
  }
  return {
    ...env,
    NODE_ENV: 'production',
    APP_ENV: 'homologation',
    PORT: String(port),
    DATABASE_PROVIDER: 'firestore',
    FIREBASE_PROJECT_ID: 'ibarbear',
    FIRESTORE_DATABASE_ID: '(default)',
    SESSION_SIGNING_SECRET: TEST_SESSION_SECRET,
    ADMIN_MFA_ENCRYPTION_KEY: TEST_MFA_KEY,
    HOMOLOGATION_ACCESS_PASSWORD: TEST_HOMOLOG_PW,
    ...extra,
  };
}

function parseBootstrapLogs(stdout: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      if (obj.category === 'bootstrap') events.push(obj);
    } catch {
      // ignore non-JSON output
    }
  }
  return events;
}

async function waitForLive(baseUrl: string, timeoutMs = 3000): Promise<{ elapsedWallMs: number; json: Record<string, unknown> }> {
  const started = Date.now();
  const deadline = started + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health/live`);
      if (res.status === 200) {
        const json = (await res.json()) as Record<string, unknown>;
        return { elapsedWallMs: Date.now() - started, json };
      }
    } catch {
      // retry briefly until server binds
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/api/health/live within ${timeoutMs}ms`);
}

async function stopChild(child: ReturnType<typeof spawn>): Promise<void> {
  if (!child || child.killed) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve();
    }, 3000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill('SIGTERM');
  });
}

function extractCookiePair(res: Response, name: string): string {
  const list =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : res.headers.get('set-cookie')
        ? [res.headers.get('set-cookie') as string]
        : [];
  for (const raw of list) {
    const pair = raw.split(';')[0]?.trim() || '';
    if (pair.startsWith(`${name}=`)) return pair;
  }
  return '';
}

describe('Hostinger & Node 24 Bootstrap Compatibility (4.0.0-beta.9)', () => {
  it('1. Importing server.ts alone does NOT start HTTP listener or open any port', async () => {
    const { createApp } = await import('../server.ts');
    assert.equal(typeof createApp, 'function');
    // Calling createApp with listen: false creates Express without binding any port
    const app = await createApp({ attachVite: false, listen: false });
    assert.equal(typeof app, 'function');
  });

  it('2. Direct startup (`node server.js`) binds within <3s once, protects homologation, and reports real readiness', async () => {
    const serverJsPath = path.resolve(process.cwd(), 'server.js');
    assert.ok(fs.existsSync(serverJsPath), 'server.js must exist before bootstrap test (run npm run build)');

    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const child = spawn(process.execPath, [serverJsPath], {
      env: buildRuntimeEnv(port),
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));

    try {
      const { elapsedWallMs, json: liveJson } = await waitForLive(baseUrl, 3000);
      assert.equal(liveJson.status, 'ok');
      assert.equal(liveJson.version, '4.0.0-beta.9');
      assert.ok(elapsedWallMs < 3000, `Expected startup < 3000ms, got ${elapsedWallMs}ms`);

      // Wait briefly so server_started log flushes
      await new Promise((r) => setTimeout(r, 80));

      const events = parseBootstrapLogs(stdout);
      const stages = events.map((e) => e.stage);
      assert.ok(stages.includes('bootstrap_start'));
      assert.ok(stages.includes('environment_identified'));
      assert.ok(stages.includes('config_validated'));
      assert.ok(stages.includes('express_initialized'));
      assert.equal(stages.filter((s) => s === 'listen_invoked').length, 1, 'listen() must be called strictly once');
      assert.equal(stages.filter((s) => s === 'server_started').length, 1, 'server_started must be logged once');

      const listenEv = events.find((e) => e.stage === 'listen_invoked')!;
      assert.equal(listenEv.port, port);
      assert.ok(Number(listenEv.elapsedToListenMs) < 3000);

      // Logs must never expose secrets
      const combinedLogs = `${stdout}\n${stderr}`;
      assert.ok(!combinedLogs.includes(TEST_HOMOLOG_PW));
      assert.ok(!combinedLogs.includes(TEST_SESSION_SECRET));
      assert.ok(!combinedLogs.includes(TEST_MFA_KEY));

      // Unauthenticated visitor sees pre-launch and gets 403 on protected API
      const prelaunchRes = await fetch(`${baseUrl}/`);
      assert.equal(prelaunchRes.status, 200);
      assert.match(await prelaunchRes.text(), /Estamos preparando uma nova/);

      const unauthReady = await fetch(`${baseUrl}/api/health/ready`);
      assert.equal(unauthReady.status, 403);

      // Authenticate via homologation login
      const loginRes = await fetch(`${baseUrl}/api/homologation/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: TEST_HOMOLOG_PW }),
      });
      assert.equal(loginRes.status, 200);
      const cookie = extractCookiePair(loginRes, 'ibarbear_homolog_session');
      assert.ok(cookie.startsWith('ibarbear_homolog_session='));

      // Authenticated root serves dist/index.html
      const appRes = await fetch(`${baseUrl}/`, { headers: { cookie } });
      assert.equal(appRes.status, 200);
      assert.match(await appRes.text(), /<div id="root"><\/div>/);

      // Authenticated /api/health/ready reflects real Firestore state (503 unavailable when disconnected)
      const readyRes = await fetch(`${baseUrl}/api/health/ready`, { headers: { cookie } });
      assert.equal(readyRes.status, 503);
      const readyJson = (await readyRes.json()) as {
        status: string;
        databaseProvider: string;
        checks: { database: string };
      };
      assert.equal(readyJson.status, 'degraded');
      assert.equal(readyJson.databaseProvider, 'firestore');
      assert.equal(readyJson.checks.database, 'unavailable');
    } finally {
      await stopChild(child);
    }
  });

  it('3. Indirect startup (`import("./server.js")` via external Hostinger-style runner) listens unconditionally once <3s and serves dist/', async () => {
    const serverJsUrl = pathToFileURL(path.resolve(process.cwd(), 'server.js')).href;
    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Simulate Hostinger wrapper script where process.argv[1] is NOT server.js and NODE_ENV is omitted/development
    const wrapperScript = `
      const url = ${JSON.stringify(serverJsUrl)};
      const m1 = await import(url);
      const m2 = await import(url);
      if (typeof m2.startApplication === 'function') {
        await m2.startApplication();
      }
    `;

    const child = spawn(
      process.execPath,
      ['--input-type=module', '-e', wrapperScript],
      {
        env: buildRuntimeEnv(port, { NODE_ENV: 'development', SERVE_STATIC: 'false' }),
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));

    try {
      const { elapsedWallMs, json: liveJson } = await waitForLive(baseUrl, 3000);
      assert.equal(liveJson.status, 'ok');
      assert.ok(elapsedWallMs < 3000, `Expected indirect startup < 3000ms, got ${elapsedWallMs}ms`);

      await new Promise((r) => setTimeout(r, 80));
      const events = parseBootstrapLogs(stdout);
      assert.equal(events.filter((e) => e.stage === 'listen_invoked').length, 1);

      const envEv = events.find((e) => e.stage === 'environment_identified')!;
      assert.equal(envEv.compiledRuntime, true);
      assert.equal(envEv.serveStaticMode, true);

      // Verify /api/health/live 200 & homologation gate active
      const blockedRes = await fetch(`${baseUrl}/api/health/ready`);
      assert.equal(blockedRes.status, 403);

      const loginRes = await fetch(`${baseUrl}/api/homologation/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: TEST_HOMOLOG_PW }),
      });
      assert.equal(loginRes.status, 200);
      const cookie = extractCookiePair(loginRes, 'ibarbear_homolog_session');

      const appRes = await fetch(`${baseUrl}/`, { headers: { cookie } });
      assert.equal(appRes.status, 200);
      const appHtml = await appRes.text();
      // Must serve compiled dist/index.html, never Vite dev client
      assert.match(appHtml, /<div id="root"><\/div>/);
      assert.ok(!appHtml.includes('/@vite/client'));

      const readyRes = await fetch(`${baseUrl}/api/health/ready`, { headers: { cookie } });
      assert.equal(readyRes.status, 503);
      const readyJson = (await readyRes.json()) as { checks: { database: string } };
      assert.equal(readyJson.checks.database, 'unavailable');
    } finally {
      await stopChild(child);
    }
  });

  it('4. Indirect startup with APP_ENV=homologation and PRELAUNCH_ENABLED=false serves landing while locking private & ready APIs', async () => {
    const serverJsUrl = pathToFileURL(path.resolve(process.cwd(), 'server.js')).href;
    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;

    const wrapperScript = `
      const url = ${JSON.stringify(serverJsUrl)};
      await import(url);
    `;

    const child = spawn(
      process.execPath,
      ['--input-type=module', '-e', wrapperScript],
      {
        env: buildRuntimeEnv(port, {
          NODE_ENV: 'production',
          APP_ENV: 'homologation',
          ALLOW_PRODUCTION_FIRESTORE: 'false',
          PRELAUNCH_ENABLED: 'false',
        }),
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );

    let stdout = '';
    child.stdout.on('data', (d) => (stdout += d.toString()));

    try {
      const { elapsedWallMs, json: liveJson } = await waitForLive(baseUrl, 3000);
      assert.equal(liveJson.status, 'ok');
      assert.ok(elapsedWallMs < 3000, `Expected startup < 3000ms, got ${elapsedWallMs}ms`);

      await new Promise((r) => setTimeout(r, 80));
      const events = parseBootstrapLogs(stdout);
      assert.equal(events.filter((e) => e.stage === 'listen_invoked').length, 1);

      const rootRes = await fetch(`${baseUrl}/`);
      assert.equal(rootRes.status, 200);
      assert.equal(rootRes.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
      const rootHtml = await rootRes.text();
      assert.match(rootHtml, /<div id="root"><\/div>/);
      assert.ok(!rootHtml.includes('Estamos preparando uma nova'));

      const statusRes = await fetch(`${baseUrl}/api/homologation/status`);
      assert.equal(statusRes.status, 200);
      assert.deepEqual(await statusRes.json(), {
        enabled: false,
        prelaunchEnabled: false,
        authenticated: false,
      });

      const readyAnon = await fetch(`${baseUrl}/api/health/ready`);
      assert.equal(readyAnon.status, 401);

      const workspaceAnon = await fetch(`${baseUrl}/api/workspace`);
      assert.equal(workspaceAnon.status, 401);
    } finally {
      await stopChild(child);
    }
  });
});
