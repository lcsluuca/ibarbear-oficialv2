/**
 * Comprehensive security & functional verification tests for the temporary
 * Pre-Launch & Private Homologation Gate (APP_ENV=homologation).
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, afterEach, describe, it } from 'node:test';
import express from 'express';
import { assertStartupEnvironment, loadEnvironmentConfig } from '../src/config/env.ts';
import {
  clearHomologationRateLimitsForTest,
  clearRevokedHomologationTokensForTest,
  createHomologationGateMiddleware,
  createHomologationToken,
  deriveHomologationSigningKey,
  HOMOLOGATION_COOKIE_NAME,
  HOMOLOGATION_SESSION_TTL_SECONDS,
  verifyHomologationToken,
} from '../src/middleware/homologationGate.ts';
import { signSessionToken } from '../src/middleware/auth.ts';
import { createApp } from '../server.ts';

const STRONG_HOMOLOG_PASSWORD = 'hml-gate-super-secret-password-at-least-32-chars!!';
const SESSION_SECRET = 'test-session-signing-secret-min-32-characters-01';
const MFA_KEY = 'test-admin-mfa-encryption-key-min-32-characters-02';

const SAVED_ENV_KEYS = [
  'NODE_ENV',
  'APP_ENV',
  'PORT',
  'SERVE_STATIC',
  'DATABASE_PROVIDER',
  'ALLOW_PRODUCTION_FIRESTORE',
  'ALLOW_IN_MEMORY_FIRESTORE_TEST',
  'RATE_LIMIT_STORE',
  'FIREBASE_PROJECT_ID',
  'FIRESTORE_DATABASE_ID',
  'FIREBASE_CLIENT_EMAIL',
  'FIREBASE_PRIVATE_KEY',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'FIRESTORE_EMULATOR_HOST',
  'FIREBASE_AUTH_EMULATOR_HOST',
  'APP_URL',
  'ALLOWED_ORIGINS',
  'SESSION_SIGNING_SECRET',
  'ADMIN_MFA_ENCRYPTION_KEY',
  'HOMOLOGATION_ACCESS_PASSWORD',
  'PRELAUNCH_ENABLED',
  'STRICT_ENV_VALIDATION',
  'REQUIRE_EMULATOR',
];

const ORIGINAL_ENV = new Map<string, string | undefined>(
  SAVED_ENV_KEYS.map((k) => [k, process.env[k]]),
);

function setTestEnv(overrides: Record<string, string | undefined>) {
  for (const k of SAVED_ENV_KEYS) {
    delete process.env[k];
  }
  for (const [k, v] of Object.entries(overrides)) {
    if (v !== undefined) process.env[k] = v;
  }
}

function restoreEnv() {
  for (const [k, v] of ORIGINAL_ENV.entries()) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

function extractCookieHeader(res: Response, cookieName: string): { pair: string; full: string } {
  const list =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : res.headers.get('set-cookie')
        ? [res.headers.get('set-cookie') as string]
        : [];
  for (const raw of list) {
    if (!raw) continue;
    const first = raw.split(';')[0]?.trim() || '';
    if (first.startsWith(`${cookieName}=`)) {
      return { pair: first, full: raw };
    }
  }
  return { pair: '', full: '' };
}

async function listenExpress(app: express.Express): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  let closed = false;
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => {
      if (closed) return Promise.resolve();
      closed = true;
      return new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
        server.closeAllConnections?.();
      });
    },
  };
}

const serversToClose: Array<() => Promise<void>> = [];

afterEach(() => {
  clearHomologationRateLimitsForTest();
  clearRevokedHomologationTokensForTest();
  restoreEnv();
});

after(async () => {
  while (serversToClose.length > 0) {
    const close = serversToClose.pop();
    if (close) await close();
  }
  restoreEnv();
});

describe('Pre-Launch & Private Homologation Gate (4.0.0-beta.9)', () => {
  it('1-2. Unauthenticated visitor sees compliant pre-launch page, allowed assets, no-index, and minimal health/live', async () => {
    const hasDist = fs.existsSync(path.resolve(process.cwd(), 'dist', 'index.html'));
    setTestEnv({
      NODE_ENV: 'production',
      APP_ENV: 'homologation',
      SERVE_STATIC: hasDist ? 'true' : 'false',
      DATABASE_PROVIDER: 'firestore',
      FIREBASE_PROJECT_ID: 'ibarbear',
      FIRESTORE_DATABASE_ID: '(default)',
      SESSION_SIGNING_SECRET: SESSION_SECRET,
      ADMIN_MFA_ENCRYPTION_KEY: MFA_KEY,
      HOMOLOGATION_ACCESS_PASSWORD: STRONG_HOMOLOG_PASSWORD,
    });

    const app = await createApp({ attachVite: hasDist, listen: false });
    const srv = await listenExpress(app);
    serversToClose.push(srv.close);

    // Root returns 200 Pre-Launch page
    const rootRes = await fetch(`${srv.baseUrl}/`);
    assert.equal(rootRes.status, 200);
    assert.equal(rootRes.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
    assert.match(rootRes.headers.get('cache-control') || '', /no-store/i);

    const html = await rootRes.text();
    assert.match(html, /IBarbear/);
    assert.match(html, /Estamos preparando uma nova[\s\S]*experiência\./);
    assert.match(html, /Uma nova forma de administrar sua barbearia está chegando\./);
    assert.match(html, /Em breve/);
    assert.match(html, /Acesso restrito/);
    assert.match(html, /\/prelaunch\/barbershop-hero\.jpg/);
    assert.match(html, /<meta name="robots" content="noindex, nofollow, noarchive" \/>/);
    // Must not reference password or app JS bundles
    assert.ok(!html.includes(STRONG_HOMOLOG_PASSWORD));
    assert.ok(!html.includes('/assets/index-'));

    // Strictly allowed pre-launch resources
    const heroRes = await fetch(`${srv.baseUrl}/prelaunch/barbershop-hero.jpg`);
    assert.equal(heroRes.status, 200);
    assert.match(heroRes.headers.get('content-type') || '', /image\/jpeg/);

    const iconRes = await fetch(`${srv.baseUrl}/icon.svg`);
    assert.equal(iconRes.status, 200);
    assert.match(iconRes.headers.get('content-type') || '', /image\/svg\+xml/);

    const robotsRes = await fetch(`${srv.baseUrl}/robots.txt`);
    assert.equal(robotsRes.status, 200);
    assert.match(await robotsRes.text(), /Disallow:\s*\//);

    // Service Worker cleanup script instead of precache SW
    const swRes = await fetch(`${srv.baseUrl}/sw.js`);
    assert.equal(swRes.status, 200);
    const swBody = await swRes.text();
    assert.match(swBody, /unregister/);
    assert.match(swBody, /caches\.delete/);

    // Minimal liveness endpoint (zero sensitive info)
    const liveRes = await fetch(`${srv.baseUrl}/api/health/live`);
    assert.equal(liveRes.status, 200);
    const liveJson = (await liveRes.json()) as Record<string, unknown>;
    assert.equal(liveJson.status, 'ok');
    assert.equal(liveJson.version, '4.0.0-beta.9');
    assert.equal(liveJson.password, undefined);
    assert.equal(liveJson.databaseProvider, undefined);

    // Status endpoint reports locked state
    const statusRes = await fetch(`${srv.baseUrl}/api/homologation/status`);
    assert.equal(statusRes.status, 200);
    const statusJson = (await statusRes.json()) as Record<string, unknown>;
    assert.deepEqual(statusJson, {
      enabled: true,
      authenticated: false,
      passwordConfigured: true,
    });

    await srv.close();
  });

  it('3-4. Protected routes, APIs, static bundles, PWA manifest, and query-param bypasses return 403', async () => {
    setTestEnv({
      NODE_ENV: 'production',
      APP_ENV: 'homologation',
      SERVE_STATIC: 'false',
      DATABASE_PROVIDER: 'firestore',
      FIREBASE_PROJECT_ID: 'ibarbear',
      FIRESTORE_DATABASE_ID: '(default)',
      SESSION_SIGNING_SECRET: SESSION_SECRET,
      ADMIN_MFA_ENCRYPTION_KEY: MFA_KEY,
      HOMOLOGATION_ACCESS_PASSWORD: STRONG_HOMOLOG_PASSWORD,
    });

    const app = await createApp({ attachVite: false, listen: false });
    const srv = await listenExpress(app);
    serversToClose.push(srv.close);

    const protectedHtmlRoutes = [
      '/app',
      '/admin',
      '/superadmin',
      '/auth',
      '/b/barbearia-exemplo',
      '/agendar',
      '/admin?bypass=true',
      '/app?homolog=1',
    ];
    for (const route of protectedHtmlRoutes) {
      const res = await fetch(`${srv.baseUrl}${route}`);
      assert.equal(res.status, 403, `Expected 403 on ${route}, got ${res.status}`);
      const body = await res.text();
      assert.match(body, /Estamos preparando uma nova/);
    }

    const protectedApiAndAssetRoutes = [
      { method: 'GET', url: '/api/health/ready' },
      { method: 'GET', url: '/api/workspace' },
      { method: 'GET', url: '/api/clients' },
      { method: 'GET', url: `/api/clients?password=${encodeURIComponent(STRONG_HOMOLOG_PASSWORD)}` },
      { method: 'POST', url: '/api/auth/demo' },
      { method: 'POST', url: '/api/auth/login' },
      { method: 'GET', url: '/api/public/shop/demo' },
      { method: 'GET', url: '/api/storage/private/1' },
      { method: 'GET', url: '/api/superadmin/status' },
      { method: 'GET', url: '/manifest.webmanifest' },
      { method: 'GET', url: '/workbox-12345.js' },
      { method: 'GET', url: '/assets/index-abc.js' },
      { method: 'GET', url: '/reports/financeiro.pdf' },
      { method: 'GET', url: '/backups/dump.json' },
    ];
    for (const item of protectedApiAndAssetRoutes) {
      const res = await fetch(`${srv.baseUrl}${item.url}`, { method: item.method });
      assert.equal(res.status, 403, `Expected 403 on ${item.method} ${item.url}, got ${res.status}`);
      const json = (await res.json()) as { code?: string };
      assert.equal(json.code, 'HOMOLOGATION_ACCESS_REQUIRED');
    }

    await srv.close();
  });

  it('5. Missing or short (< 32 chars) HOMOLOGATION_ACCESS_PASSWORD keeps environment completely locked', async () => {
    for (const badPassword of ['', 'short-password-12345', '31-chars-only-almost-32-chars!!']) {
      setTestEnv({
        NODE_ENV: 'production',
        APP_ENV: 'homologation',
        SERVE_STATIC: 'false',
        DATABASE_PROVIDER: 'firestore',
        FIREBASE_PROJECT_ID: 'ibarbear',
        FIRESTORE_DATABASE_ID: '(default)',
        SESSION_SIGNING_SECRET: SESSION_SECRET,
        ADMIN_MFA_ENCRYPTION_KEY: MFA_KEY,
        HOMOLOGATION_ACCESS_PASSWORD: badPassword,
      });

      const cfg = assertStartupEnvironment();
      assert.equal(cfg.homologationGate.enabled, true);
      assert.equal(cfg.homologationGate.passwordConfigured, false);

      const app = await createApp({ attachVite: false, listen: false });
      const srv = await listenExpress(app);
      serversToClose.push(srv.close);

      const loginRes = await fetch(`${srv.baseUrl}/api/homologation/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: badPassword || 'anything' }),
      });
      assert.equal(loginRes.status, 403);
      const json = (await loginRes.json()) as { code?: string };
      assert.equal(json.code, 'HOMOLOGATION_LOCKED');

      const readyRes = await fetch(`${srv.baseUrl}/api/health/ready`);
      assert.equal(readyRes.status, 403);

      await srv.close();
      clearHomologationRateLimitsForTest();
    }
  });

  it('6. Wrong password returns 401 and brute-force attempts trigger 429 rate limiting', async () => {
    setTestEnv({
      NODE_ENV: 'production',
      APP_ENV: 'homologation',
      SERVE_STATIC: 'false',
      DATABASE_PROVIDER: 'firestore',
      FIREBASE_PROJECT_ID: 'ibarbear',
      FIRESTORE_DATABASE_ID: '(default)',
      SESSION_SIGNING_SECRET: SESSION_SECRET,
      ADMIN_MFA_ENCRYPTION_KEY: MFA_KEY,
      HOMOLOGATION_ACCESS_PASSWORD: STRONG_HOMOLOG_PASSWORD,
    });

    const app = await createApp({ attachVite: false, listen: false });
    const srv = await listenExpress(app);
    serversToClose.push(srv.close);

    for (let i = 0; i < 8; i++) {
      const res = await fetch(`${srv.baseUrl}/api/homologation/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: `wrong-password-${i}` }),
      });
      assert.equal(res.status, 401);
      assert.equal(extractCookieHeader(res, HOMOLOGATION_COOKIE_NAME).pair, '');
    }

    const blockedRes = await fetch(`${srv.baseUrl}/api/homologation/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: STRONG_HOMOLOG_PASSWORD }),
    });
    assert.equal(blockedRes.status, 429);
    const body = (await blockedRes.json()) as { code?: string };
    assert.equal(body.code, 'RATE_LIMITED');

    await srv.close();
  });

  it('7-8. Tampered, fake simple, cross-purpose, and expired cookies/tokens are rejected', async () => {
    setTestEnv({
      NODE_ENV: 'production',
      APP_ENV: 'homologation',
      SERVE_STATIC: 'false',
      DATABASE_PROVIDER: 'firestore',
      FIREBASE_PROJECT_ID: 'ibarbear',
      FIRESTORE_DATABASE_ID: '(default)',
      SESSION_SIGNING_SECRET: SESSION_SECRET,
      ADMIN_MFA_ENCRYPTION_KEY: MFA_KEY,
      HOMOLOGATION_ACCESS_PASSWORD: STRONG_HOMOLOG_PASSWORD,
    });

    const cfg = loadEnvironmentConfig();
    const derivedKey = deriveHomologationSigningKey(cfg);
    assert.notEqual(derivedKey.toString('hex'), Buffer.from(SESSION_SECRET).toString('hex'));

    // Expired token rejected
    const pastNow = Date.now() - 1000 * 60 * 60 * 24;
    const { token: expiredToken } = createHomologationToken(cfg, pastNow, 60);
    assert.equal(verifyHomologationToken(expiredToken, cfg), null);

    // Valid token then tampered signature or payload rejected
    const { token: validToken } = createHomologationToken(cfg);
    assert.ok(verifyHomologationToken(validToken, cfg));
    const parts = validToken.split('.');
    const tamperedSig = `${parts[0]}.${parts[1]}.${crypto.randomBytes(32).toString('base64url')}`;
    assert.equal(verifyHomologationToken(tamperedSig, cfg), null);

    const forgedAppToken = signSessionToken(1, 'local:user', 'user', 3600);

    const app = await createApp({ attachVite: false, listen: false });
    const srv = await listenExpress(app);
    serversToClose.push(srv.close);

    const invalidCookies = [
      `${HOMOLOGATION_COOKIE_NAME}=1`,
      `${HOMOLOGATION_COOKIE_NAME}=true`,
      `${HOMOLOGATION_COOKIE_NAME}=${encodeURIComponent(tamperedSig)}`,
      `${HOMOLOGATION_COOKIE_NAME}=${encodeURIComponent(expiredToken)}`,
      `${HOMOLOGATION_COOKIE_NAME}=${encodeURIComponent(forgedAppToken)}`,
      `korte_session=${encodeURIComponent(forgedAppToken)}`,
    ];

    for (const cookieHeader of invalidCookies) {
      const res = await fetch(`${srv.baseUrl}/api/clients`, {
        headers: { cookie: cookieHeader },
      });
      assert.equal(res.status, 403, `Expected 403 for forged/expired cookie: ${cookieHeader}`);
    }

    await srv.close();
  });

  it('9-11. Valid password grants isolated cookie, preserves Bearer/normal auth, unlocks app, and logout revokes session', async () => {
    const hasDist = fs.existsSync(path.resolve(process.cwd(), 'dist', 'index.html'));
    setTestEnv({
      NODE_ENV: 'production',
      APP_ENV: 'homologation',
      SERVE_STATIC: hasDist ? 'true' : 'false',
      DATABASE_PROVIDER: 'firestore',
      FIREBASE_PROJECT_ID: 'ibarbear',
      FIRESTORE_DATABASE_ID: '(default)',
      SESSION_SIGNING_SECRET: SESSION_SECRET,
      ADMIN_MFA_ENCRYPTION_KEY: MFA_KEY,
      HOMOLOGATION_ACCESS_PASSWORD: STRONG_HOMOLOG_PASSWORD,
    });

    const app = await createApp({ attachVite: hasDist, listen: false });
    const srv = await listenExpress(app);
    serversToClose.push(srv.close);

    // Login via HTTPS proxy header checks Secure attribute as well
    const loginRes = await fetch(`${srv.baseUrl}/api/homologation/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-proto': 'https',
        'x-requested-with': 'KorteSPA',
      },
      body: JSON.stringify({ password: STRONG_HOMOLOG_PASSWORD }),
    });
    assert.equal(loginRes.status, 200);
    const { pair, full } = extractCookieHeader(loginRes, HOMOLOGATION_COOKIE_NAME);
    assert.ok(pair.startsWith(`${HOMOLOGATION_COOKIE_NAME}=`));
    assert.match(full, /HttpOnly/i);
    assert.match(full, /SameSite=Lax/i);
    assert.match(full, /Path=\//i);
    assert.match(full, new RegExp(`Max-Age=${HOMOLOGATION_SESSION_TTL_SECONDS}`));
    assert.match(full, /Secure/i);

    // Status now reports authenticated
    const statusRes = await fetch(`${srv.baseUrl}/api/homologation/status`, {
      headers: { cookie: pair },
    });
    assert.deepEqual(await statusRes.json(), {
      enabled: true,
      authenticated: true,
      passwordConfigured: true,
    });

    // If dist/ is built, root now serves the real Landing Page instead of Pre-Launch,
    // and real built assets become accessible (while remaining blocked when unauthenticated)
    if (hasDist) {
      const distAssetsDir = path.resolve(process.cwd(), 'dist', 'assets');
      const jsBundle = fs.readdirSync(distAssetsDir).find((f) => f.endsWith('.js'));
      if (jsBundle) {
        const unauthAsset = await fetch(`${srv.baseUrl}/assets/${jsBundle}`);
        assert.equal(unauthAsset.status, 403);
        const authAsset = await fetch(`${srv.baseUrl}/assets/${jsBundle}`, {
          headers: { cookie: pair },
        });
        assert.equal(authAsset.status, 200);
      }

      const workboxFile = fs
        .readdirSync(path.resolve(process.cwd(), 'dist'))
        .find((f) => f.startsWith('workbox-') && f.endsWith('.js'));
      if (workboxFile) {
        const unauthWb = await fetch(`${srv.baseUrl}/${workboxFile}`);
        assert.equal(unauthWb.status, 403);
      }

      const landingRes = await fetch(`${srv.baseUrl}/`, { headers: { cookie: pair } });
      assert.equal(landingRes.status, 200);
      assert.equal(landingRes.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
      const landingHtml = await landingRes.text();
      assert.ok(!landingHtml.includes('Estamos preparando uma nova'));
      assert.match(landingHtml, /<div id="root"><\/div>/);
    }

    // Homologation cookie alone NEVER grants normal app auth or superadmin auth!
    const workspaceWithoutBearer = await fetch(`${srv.baseUrl}/api/workspace`, {
      headers: { cookie: pair },
    });
    assert.equal(workspaceWithoutBearer.status, 401);

    // Protected route passes homologation gate (returns route status, NOT 403 gate block)
    const readyRes = await fetch(`${srv.baseUrl}/api/health/ready`, {
      headers: { cookie: pair },
    });
    assert.notEqual(readyRes.status, 403);

    // Logout revokes session server-side and clears cookie
    const logoutRes = await fetch(`${srv.baseUrl}/api/homologation/logout`, {
      method: 'POST',
      headers: { cookie: pair },
    });
    assert.equal(logoutRes.status, 200);
    const cleared = extractCookieHeader(logoutRes, HOMOLOGATION_COOKIE_NAME);
    assert.match(cleared.full, /Max-Age=0/);

    // Replaying revoked cookie must immediately return 403 and show pre-launch page
    const afterLogoutApi = await fetch(`${srv.baseUrl}/api/health/ready`, {
      headers: { cookie: pair },
    });
    assert.equal(afterLogoutApi.status, 403);

    const afterLogoutRoot = await fetch(`${srv.baseUrl}/`, {
      headers: { cookie: pair },
    });
    assert.equal(afterLogoutRoot.status, 200);
    assert.match(await afterLogoutRoot.text(), /Estamos preparando uma nova/);

    await srv.close();
  });

  it('12. APP_ENV=production automatically removes pre-launch gate while preserving production release gate', async () => {
    // Unauthorized production must still fail startup
    setTestEnv({
      NODE_ENV: 'production',
      APP_ENV: 'production',
      DATABASE_PROVIDER: 'firestore',
      ALLOW_PRODUCTION_FIRESTORE: 'false',
      SESSION_SIGNING_SECRET: SESSION_SECRET,
      ADMIN_MFA_ENCRYPTION_KEY: MFA_KEY,
    });
    assert.throws(() => assertStartupEnvironment(), /ALLOW_PRODUCTION_FIRESTORE=true/);

    // Authorized production disables homologation gate automatically
    setTestEnv({
      NODE_ENV: 'production',
      APP_ENV: 'production',
      DATABASE_PROVIDER: 'firestore',
      ALLOW_PRODUCTION_FIRESTORE: 'true',
      FIREBASE_PROJECT_ID: 'ibarbear',
      FIRESTORE_DATABASE_ID: '(default)',
      FIREBASE_CLIENT_EMAIL: 'svc@ibarbear.iam.gserviceaccount.com',
      FIREBASE_PRIVATE_KEY: 'placeholder-test-key-not-real',
      APP_URL: 'https://ibarbear.com',
      SESSION_SIGNING_SECRET: SESSION_SECRET,
      ADMIN_MFA_ENCRYPTION_KEY: MFA_KEY,
      SMTP_HOST: 'smtp.example.com',
      SMTP_FROM_EMAIL: 'no-reply@ibarbear.com',
      HOMOLOGATION_ACCESS_PASSWORD: STRONG_HOMOLOG_PASSWORD,
      STRICT_ENV_VALIDATION: 'false',
    });

    const prodCfg = assertStartupEnvironment();
    assert.equal(prodCfg.isProduction, true);
    assert.equal(prodCfg.homologationGate.enabled, false);

    const app = express();
    app.use(express.json());
    app.use(createHomologationGateMiddleware());
    app.get('/', (_req, res) => res.status(200).send('LANDING_OK'));
    app.get('/api/clients', (_req, res) => res.status(401).json({ error: 'auth required' }));

    const srv = await listenExpress(app);
    serversToClose.push(srv.close);

    const rootRes = await fetch(`${srv.baseUrl}/`);
    assert.equal(rootRes.status, 200);
    assert.equal(await rootRes.text(), 'LANDING_OK');
    assert.equal(rootRes.headers.get('x-robots-tag'), null);

    const statusRes = await fetch(`${srv.baseUrl}/api/homologation/status`);
    assert.equal(statusRes.status, 200);
    assert.deepEqual(await statusRes.json(), {
      enabled: false,
      prelaunchEnabled: true,
      authenticated: false,
    });

    const loginRes = await fetch(`${srv.baseUrl}/api/homologation/login`, { method: 'POST' });
    assert.equal(loginRes.status, 404);

    await srv.close();
  });

  it('13. PRELAUNCH_ENABLED absent or true in APP_ENV=homologation keeps pre-launch gate active', async () => {
    for (const prelaunchValue of [undefined, 'true'] as const) {
      setTestEnv({
        NODE_ENV: 'production',
        APP_ENV: 'homologation',
        SERVE_STATIC: 'false',
        DATABASE_PROVIDER: 'firestore',
        ALLOW_PRODUCTION_FIRESTORE: 'false',
        FIREBASE_PROJECT_ID: 'ibarbear',
        FIRESTORE_DATABASE_ID: '(default)',
        SESSION_SIGNING_SECRET: SESSION_SECRET,
        ADMIN_MFA_ENCRYPTION_KEY: MFA_KEY,
        HOMOLOGATION_ACCESS_PASSWORD: STRONG_HOMOLOG_PASSWORD,
        PRELAUNCH_ENABLED: prelaunchValue,
      });

      const cfg = assertStartupEnvironment();
      assert.equal(cfg.isHomologation, true);
      assert.equal(cfg.homologationGate.prelaunchEnabled, true);
      assert.equal(cfg.homologationGate.enabled, true);

      const app = await createApp({ attachVite: false, listen: false });
      const srv = await listenExpress(app);
      serversToClose.push(srv.close);

      const rootRes = await fetch(`${srv.baseUrl}/`);
      assert.equal(rootRes.status, 200);
      assert.match(await rootRes.text(), /Estamos preparando uma nova/);

      const clientsRes = await fetch(`${srv.baseUrl}/api/clients`);
      assert.equal(clientsRes.status, 403);
      assert.equal(((await clientsRes.json()) as { code?: string }).code, 'HOMOLOGATION_ACCESS_REQUIRED');

      const liveRes = await fetch(`${srv.baseUrl}/api/health/live`);
      assert.equal(liveRes.status, 200);

      await srv.close();
    }
  });

  it('14. PRELAUNCH_ENABLED=false in APP_ENV=homologation disables only pre-launch while preserving auth, tenant isolation & diagnostics protection', async () => {
    const hasDist = fs.existsSync(path.resolve(process.cwd(), 'dist', 'index.html'));
    setTestEnv({
      NODE_ENV: 'production',
      APP_ENV: 'homologation',
      SERVE_STATIC: hasDist ? 'true' : 'false',
      DATABASE_PROVIDER: 'firestore',
      ALLOW_PRODUCTION_FIRESTORE: 'false',
      FIREBASE_PROJECT_ID: 'ibarbear',
      FIRESTORE_DATABASE_ID: '(default)',
      SESSION_SIGNING_SECRET: SESSION_SECRET,
      ADMIN_MFA_ENCRYPTION_KEY: MFA_KEY,
      PRELAUNCH_ENABLED: 'false',
    });

    const cfg = assertStartupEnvironment();
    assert.equal(cfg.isHomologation, true);
    assert.equal(cfg.isProduction, false);
    assert.equal(cfg.homologationGate.prelaunchEnabled, false);
    assert.equal(cfg.homologationGate.enabled, false);
    assert.equal(cfg.allowProductionFirestore, false);

    const app = await createApp({ attachVite: hasDist, listen: false });
    const srv = await listenExpress(app);
    serversToClose.push(srv.close);

    // Commercial landing & public SPA routes bypass pre-launch while preserving non-indexable header
    if (hasDist) {
      for (const publicPage of ['/', '/auth', '/b/barbearia-exemplo', '/agendar']) {
        const pageRes = await fetch(`${srv.baseUrl}${publicPage}`);
        assert.equal(pageRes.status, 200, `Expected 200 on ${publicPage}`);
        assert.equal(pageRes.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
        const html = await pageRes.text();
        assert.ok(!html.includes('Estamos preparando uma nova'), `Pre-launch leaked on ${publicPage}`);
        assert.match(html, /<div id="root"><\/div>/);
      }
    }

    // Homologation endpoints reflect disabled gate and refuse login/logout
    const statusRes = await fetch(`${srv.baseUrl}/api/homologation/status`);
    assert.equal(statusRes.status, 200);
    assert.deepEqual(await statusRes.json(), {
      enabled: false,
      prelaunchEnabled: false,
      authenticated: false,
    });

    const hmlLogin = await fetch(`${srv.baseUrl}/api/homologation/login`, { method: 'POST' });
    assert.equal(hmlLogin.status, 404);

    // Public liveness stays available
    const liveRes = await fetch(`${srv.baseUrl}/api/health/live`);
    assert.equal(liveRes.status, 200);

    // Normal auth endpoints pass pre-launch gate (never blocked by 403 HOMOLOGATION_ACCESS_REQUIRED)
    const confirmChangeRes = await fetch(`${srv.baseUrl}/api/auth/confirm-email-change`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(confirmChangeRes.status, 400);

    for (const authEndpoint of [
      { url: '/api/auth/login', body: {} },
      { url: '/api/auth/register', body: {} },
      { url: '/api/auth/forgot-password', body: {} },
    ]) {
      const authRes = await fetch(`${srv.baseUrl}${authEndpoint.url}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(authEndpoint.body),
      });
      assert.notEqual(authRes.status, 403, `Pre-launch gate must NOT block ${authEndpoint.url}`);
      const bodyText = await authRes.text();
      assert.ok(!bodyText.includes('HOMOLOGATION_ACCESS_REQUIRED'));
    }

    // Public shop route passes pre-launch gate (never returns HOMOLOGATION_ACCESS_REQUIRED)
    const pubShopRes = await fetch(`${srv.baseUrl}/api/public/shop/inexistente`);
    assert.notEqual(pubShopRes.status, 403);

    // Private APIs, internal readiness, sandbox inspector & superadmin endpoints stay locked (401)
    for (const protectedPath of [
      '/api/workspace',
      '/api/clients',
      '/api/finance/overview',
      '/api/health/ready',
      '/api/sandbox/email-outbox',
      '/api/superadmin/overview',
      '/api/superadmin/system-health',
      '/api/superadmin/system-logs',
      '/api/superadmin/firestore/quota',
    ]) {
      const res = await fetch(`${srv.baseUrl}${protectedPath}`);
      assert.equal(res.status, 401, `Expected 401 on ${protectedPath} for anonymous caller`);
    }

    await srv.close();
  });
});
