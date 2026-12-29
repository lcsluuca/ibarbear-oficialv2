import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { getEnvConfig, type EnvironmentConfig } from '../config/env.ts';
import { parseCookieHeader } from './auth.ts';
import { checkRateLimit, extractClientIp, type RateLimitPolicy } from './rateLimit.ts';
import { renderPrelaunchHtml } from '../server/prelaunchPage.ts';

export const HOMOLOGATION_COOKIE_NAME = 'ibarbear_homolog_session';
export const HOMOLOGATION_SESSION_TTL_SECONDS = 60 * 60 * 12; // 12 hours

const HKDF_SALT = Buffer.from('ibarbear-homologation-gate-salt-v1', 'utf8');
const HKDF_INFO = Buffer.from('ibarbear:homologation-gate:cookie:v1', 'utf8');

const HOMOLOG_LOGIN_RATE_POLICY: RateLimitPolicy = {
  bucket: 'homologation_gate_login',
  maxHits: 8,
  windowSeconds: 15 * 60,
  blockSeconds: 15 * 60,
  message: 'Muitas tentativas de acesso restrito. Aguarde alguns minutos para tentar novamente.',
};

interface LocalAttemptBucket {
  hits: number;
  resetAtMs: number;
  blockedUntilMs: number | null;
}

const localAttemptBuckets = new Map<string, LocalAttemptBucket>();
const revokedHomologJtis = new Map<string, number>();

export function clearRevokedHomologationTokensForTest(): void {
  revokedHomologJtis.clear();
}

export function clearHomologationRateLimitsForTest(): void {
  localAttemptBuckets.clear();
}

function pruneRevokedJtis(nowMs = Date.now()): void {
  for (const [jti, expMs] of revokedHomologJtis.entries()) {
    if (expMs <= nowMs) revokedHomologJtis.delete(jti);
  }
}

export function deriveHomologationSigningKey(cfg: EnvironmentConfig = getEnvConfig()): Buffer {
  const ikm = Buffer.from(
    `${cfg.session.secret}:${cfg.homologationGate.password}`,
    'utf8',
  );
  return Buffer.from(crypto.hkdfSync('sha256', ikm, HKDF_SALT, HKDF_INFO, 32));
}

export function verifyHomologationPassword(
  providedPassword: string,
  cfg: EnvironmentConfig = getEnvConfig(),
): boolean {
  if (!cfg.homologationGate.passwordConfigured) return false;
  if (typeof providedPassword !== 'string' || !providedPassword || providedPassword.length > 512) {
    return false;
  }
  const providedHash = crypto.createHash('sha256').update(providedPassword, 'utf8').digest();
  const expectedHash = crypto
    .createHash('sha256')
    .update(cfg.homologationGate.password, 'utf8')
    .digest();
  return crypto.timingSafeEqual(providedHash, expectedHash);
}

export interface HomologationTokenPayload {
  typ: 'homologation_gate';
  iat: number;
  exp: number;
  jti: string;
}

export function createHomologationToken(
  cfg: EnvironmentConfig = getEnvConfig(),
  nowMs = Date.now(),
  ttlSeconds = HOMOLOGATION_SESSION_TTL_SECONDS,
): { token: string; payload: HomologationTokenPayload } {
  const payload: HomologationTokenPayload = {
    typ: 'homologation_gate',
    iat: nowMs,
    exp: nowMs + ttlSeconds * 1000,
    jti: crypto.randomBytes(16).toString('hex'),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signingInput = `hg1.${payloadB64}`;
  const sig = crypto
    .createHmac('sha256', deriveHomologationSigningKey(cfg))
    .update(signingInput)
    .digest('base64url');
  return { token: `${signingInput}.${sig}`, payload };
}

export function verifyHomologationToken(
  token: string | undefined | null,
  cfg: EnvironmentConfig = getEnvConfig(),
  nowMs = Date.now(),
): HomologationTokenPayload | null {
  if (!cfg.homologationGate.passwordConfigured) return null;
  if (!token || typeof token !== 'string') return null;

  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'hg1' || !parts[1] || !parts[2]) {
    return null;
  }

  const signingInput = `${parts[0]}.${parts[1]}`;
  const expectedSig = crypto
    .createHmac('sha256', deriveHomologationSigningKey(cfg))
    .update(signingInput)
    .digest();
  let providedSig: Buffer;
  try {
    providedSig = Buffer.from(parts[2], 'base64url');
  } catch {
    return null;
  }
  if (providedSig.length !== expectedSig.length) return null;
  if (!crypto.timingSafeEqual(providedSig, expectedSig)) return null;

  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }

  if (!decoded || typeof decoded !== 'object') return null;
  const p = decoded as Partial<HomologationTokenPayload>;
  if (
    p.typ !== 'homologation_gate' ||
    typeof p.iat !== 'number' ||
    typeof p.exp !== 'number' ||
    typeof p.jti !== 'string' ||
    p.jti.length < 16
  ) {
    return null;
  }
  if (!Number.isFinite(p.iat) || !Number.isFinite(p.exp) || p.exp <= nowMs) {
    return null;
  }

  pruneRevokedJtis(nowMs);
  if (revokedHomologJtis.has(p.jti)) {
    return null;
  }

  return p as HomologationTokenPayload;
}

export function revokeHomologationToken(
  token: string | undefined | null,
  cfg: EnvironmentConfig = getEnvConfig(),
): void {
  const payload = verifyHomologationToken(token, cfg);
  if (!payload) return;
  pruneRevokedJtis();
  revokedHomologJtis.set(payload.jti, payload.exp);
}

export function hasValidHomologationSession(
  req: Request,
  cfg: EnvironmentConfig = getEnvConfig(),
): boolean {
  if (!cfg.homologationGate.enabled) return false;
  const cookies = parseCookieHeader(req.headers.cookie);
  return Boolean(verifyHomologationToken(cookies[HOMOLOGATION_COOKIE_NAME], cfg));
}

function isRequestHttps(req: Request): boolean {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return Boolean(req.secure || forwardedProto === 'https');
}

function resolveCookieDirectives(req: Request, maxAgeSeconds: number, value: string): string {
  const isHttps = isRequestHttps(req);
  const attrs = [
    `${HOMOLOGATION_COOKIE_NAME}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isHttps) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}

function appendSetCookieHeader(res: Response, cookieValue: string): void {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', cookieValue);
    return;
  }
  if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, cookieValue]);
    return;
  }
  res.setHeader('Set-Cookie', [String(existing), cookieValue]);
}

function checkLocalHomologAttemptLimit(req: Request): {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
} {
  const ip = extractClientIp(req);
  const key = crypto.createHash('sha256').update(`hg:${ip}`).digest('hex').slice(0, 24);
  const now = Date.now();
  const windowMs = HOMOLOG_LOGIN_RATE_POLICY.windowSeconds * 1000;
  const blockMs = (HOMOLOG_LOGIN_RATE_POLICY.blockSeconds ?? HOMOLOG_LOGIN_RATE_POLICY.windowSeconds) * 1000;
  const existing = localAttemptBuckets.get(key);

  if (existing?.blockedUntilMs && existing.blockedUntilMs > now) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((existing.blockedUntilMs - now) / 1000)),
    };
  }
  if (!existing || existing.resetAtMs <= now) {
    localAttemptBuckets.set(key, { hits: 1, resetAtMs: now + windowMs, blockedUntilMs: null });
    return {
      allowed: true,
      remaining: HOMOLOG_LOGIN_RATE_POLICY.maxHits - 1,
      retryAfterSeconds: 0,
    };
  }
  const nextHits = existing.hits + 1;
  if (nextHits > HOMOLOG_LOGIN_RATE_POLICY.maxHits) {
    const blockedUntilMs = now + blockMs;
    localAttemptBuckets.set(key, { hits: nextHits, resetAtMs: existing.resetAtMs, blockedUntilMs });
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((blockedUntilMs - now) / 1000)),
    };
  }
  localAttemptBuckets.set(key, {
    hits: nextHits,
    resetAtMs: existing.resetAtMs,
    blockedUntilMs: existing.blockedUntilMs,
  });
  return {
    allowed: true,
    remaining: Math.max(0, HOMOLOG_LOGIN_RATE_POLICY.maxHits - nextHits),
    retryAfterSeconds: 0,
  };
}

async function consumeHomologAttemptLimit(req: Request): Promise<{
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}> {
  try {
    return await Promise.race([
      checkRateLimit(HOMOLOG_LOGIN_RATE_POLICY, req),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Rate limit Firestore timeout')), 1500),
      ),
    ]);
  } catch {
    // When Firestore isn't configured or unreachable in standalone pre-launch preview, enforce strict local rate limiting
    return checkLocalHomologAttemptLimit(req);
  }
}

function safeNormalizePath(rawPath: string): string {
  try {
    return path.posix.normalize(decodeURIComponent(rawPath || '/'));
  } catch {
    return '/';
  }
}

function resolvePrelaunchAssetPath(relativeCandidates: string[]): string | null {
  const rootResolved = path.resolve(process.cwd());
  for (const rel of relativeCandidates) {
    for (const candidate of [
      path.resolve(rootResolved, rel),
      path.resolve(rootResolved, 'dist', rel),
    ]) {
      if (
        (candidate.startsWith(rootResolved + path.sep) || candidate === rootResolved) &&
        fs.existsSync(candidate) &&
        fs.statSync(candidate).isFile()
      ) {
        return candidate;
      }
    }
  }
  return null;
}

const PROTECTED_ASSET_PREFIXES = [
  '/assets/',
  '/src/',
  '/dist/',
  '/storage/',
  '/downloads/',
  '/backups/',
  '/reports/',
];

const PROTECTED_EXACT_ASSETS = new Set([
  '/manifest.webmanifest',
  '/apple-touch-icon.png',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/pwa-maskable-512x512.png',
]);

function isProtectedAssetOrFilePath(normPath: string): boolean {
  if (PROTECTED_EXACT_ASSETS.has(normPath)) return true;
  if (normPath.startsWith('/workbox-') && normPath.endsWith('.js')) return true;
  for (const prefix of PROTECTED_ASSET_PREFIXES) {
    if (normPath.startsWith(prefix)) return true;
  }
  return /\.(?:js|mjs|cjs|ts|tsx|jsx|css|map|json|pdf|xlsx|xls|csv|zip|sql|db|bak)$/i.test(
    normPath,
  );
}

function applyNoIndexAndNoStore(res: Response, includeNoStore = true): void {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  if (includeNoStore) {
    res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }
}

function buildUnregisterSwScript(): string {
  return [
    "self.addEventListener('install', function () { self.skipWaiting(); });",
    "self.addEventListener('activate', function (event) {",
    '  event.waitUntil((async function () {',
    '    try {',
    '      var keys = await caches.keys();',
    '      await Promise.all(keys.map(function (k) { return caches.delete(k); }));',
    '    } catch (_) {}',
    '    try { await self.registration.unregister(); } catch (_) {}',
    '  })());',
    '});',
  ].join('\n');
}

/**
 * Express middleware registered BEFORE all functional routes and static asset handlers.
 *
 * Active ONLY when APP_ENV=homologation:
 * - Unauthenticated visitors receive the Pre-Launch page (200 on /, 403 on sub-routes)
 *   and HTTP 403 JSON on all protected /api/* routes.
 * - Preserves Authorization: Bearer authentication completely (never uses HTTP Basic).
 * - Automatically disabled when APP_ENV=production (or development/test).
 */
export function createHomologationGateMiddleware() {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const cfg = getEnvConfig();
    const normPath = safeNormalizePath(req.path);
    const method = req.method.toUpperCase();

    // When pre-launch gate is disabled (e.g., APP_ENV=production or PRELAUNCH_ENABLED=false),
    // bypass the pre-launch screen and password prompt while keeping homologation non-indexable.
    if (!cfg.homologationGate.enabled) {
      if (cfg.isHomologation) {
        applyNoIndexAndNoStore(res, false);
      }
      if (normPath === '/api/homologation/status' && (method === 'GET' || method === 'HEAD')) {
        res.status(200).json({
          enabled: false,
          prelaunchEnabled: cfg.homologationGate.prelaunchEnabled,
          authenticated: false,
        });
        return;
      }
      if (normPath.startsWith('/api/homologation/')) {
        res.status(404).json({ error: 'Endpoint de API não encontrado.' });
        return;
      }
      next();
      return;
    }

    // Search engines must never index homologation environment (even authenticated)
    applyNoIndexAndNoStore(res, false);

    // Prevent PWA Service Worker from ever caching protected pages/bundles in homologation
    if ((normPath === '/sw.js' || normPath === '/dev-sw.js') && (method === 'GET' || method === 'HEAD')) {
      applyNoIndexAndNoStore(res, true);
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.status(200).send(buildUnregisterSwScript());
      return;
    }

    if (normPath === '/robots.txt' && (method === 'GET' || method === 'HEAD')) {
      applyNoIndexAndNoStore(res, true);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.status(200).send('User-agent: *\nDisallow: /\n');
      return;
    }

    // Minimal availability health check (zero sensitive technical info)
    if (normPath === '/api/health/live' && (method === 'GET' || method === 'HEAD')) {
      applyNoIndexAndNoStore(res, true);
      next();
      return;
    }

    const cookies = parseCookieHeader(req.headers.cookie);
    const rawHomologCookie = cookies[HOMOLOGATION_COOKIE_NAME];
    const verifiedSession = verifyHomologationToken(rawHomologCookie, cfg);
    const isAuthenticated = Boolean(verifiedSession);

    if (normPath === '/api/homologation/status' && (method === 'GET' || method === 'HEAD')) {
      applyNoIndexAndNoStore(res, true);
      res.status(200).json({
        enabled: true,
        authenticated: isAuthenticated,
        passwordConfigured: cfg.homologationGate.passwordConfigured,
      });
      return;
    }

    if (normPath === '/api/homologation/login' && method === 'POST') {
      applyNoIndexAndNoStore(res, true);

      const rate = await consumeHomologAttemptLimit(req);
      res.setHeader('X-RateLimit-Limit', String(HOMOLOG_LOGIN_RATE_POLICY.maxHits));
      res.setHeader('X-RateLimit-Remaining', String(rate.remaining));
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSeconds));
        res.status(429).json({
          code: 'RATE_LIMITED',
          retryAfterSeconds: rate.retryAfterSeconds,
          error: HOMOLOG_LOGIN_RATE_POLICY.message,
        });
        return;
      }

      if (!cfg.homologationGate.passwordConfigured) {
        res.status(403).json({
          code: 'HOMOLOGATION_LOCKED',
          error: 'Acesso restrito indisponível no momento.',
        });
        return;
      }

      const provided = typeof req.body?.password === 'string' ? req.body.password : '';
      if (!verifyHomologationPassword(provided, cfg)) {
        res.status(401).json({
          code: 'INVALID_HOMOLOGATION_PASSWORD',
          error: 'Senha de homologação inválida.',
        });
        return;
      }

      const { token, payload } = createHomologationToken(cfg);
      appendSetCookieHeader(
        res,
        resolveCookieDirectives(req, HOMOLOGATION_SESSION_TTL_SECONDS, token),
      );
      res.status(200).json({
        ok: true,
        expiresAt: new Date(payload.exp).toISOString(),
      });
      return;
    }

    if (normPath === '/api/homologation/logout' && method === 'POST') {
      applyNoIndexAndNoStore(res, true);
      if (rawHomologCookie) {
        revokeHomologationToken(rawHomologCookie, cfg);
      }
      appendSetCookieHeader(res, resolveCookieDirectives(req, 0, ''));
      const isHttps = isRequestHttps(req);
      if (isHttps) {
        res.setHeader('Clear-Site-Data', '"cache"');
      }
      res.status(200).json({ ok: true });
      return;
    }

    // Strict resources required exclusively by the pre-launch page
    if (normPath === '/prelaunch/barbershop-hero.jpg' && (method === 'GET' || method === 'HEAD')) {
      const heroPath = resolvePrelaunchAssetPath([
        'src/assets/images/hero_barber_working_1797889260255.jpg',
      ]);
      if (!heroPath) {
        res.status(404).end();
        return;
      }
      applyNoIndexAndNoStore(res, true);
      res.setHeader('Content-Type', 'image/jpeg');
      res.sendFile(heroPath);
      return;
    }

    if (normPath === '/icon.svg' && (method === 'GET' || method === 'HEAD')) {
      const iconPath = resolvePrelaunchAssetPath(['public/icon.svg', 'icon.svg']);
      if (!iconPath) {
        res.status(404).end();
        return;
      }
      applyNoIndexAndNoStore(res, true);
      res.setHeader('Content-Type', 'image/svg+xml');
      res.sendFile(iconPath);
      return;
    }

    if (isAuthenticated) {
      // Prevent browser caching of protected SPA/HTML/API documents in homologation
      if (!normPath.startsWith('/assets/') && !normPath.startsWith('/src/assets/')) {
        applyNoIndexAndNoStore(res, true);
      }
      next();
      return;
    }

    // UNAUTHORIZED VISITOR IN HOMOLOGATION MODE:
    applyNoIndexAndNoStore(res, true);

    if (normPath.startsWith('/api/') || normPath === '/api') {
      res.status(403).json({
        code: 'HOMOLOGATION_ACCESS_REQUIRED',
        error: 'Acesso restrito ao ambiente de pré-lançamento e homologação.',
      });
      return;
    }

    if (isProtectedAssetOrFilePath(normPath)) {
      res.status(403).json({
        code: 'HOMOLOGATION_ACCESS_REQUIRED',
        error: 'Recurso protegido em ambiente de homologação.',
      });
      return;
    }

    // Serve Pre-Launch page (200 on root '/', 403 on protected app/admin/auth/booking routes)
    const status = normPath === '/' ? 200 : 403;
    res.status(status);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (method === 'HEAD') {
      res.end();
      return;
    }
    res.send(
      renderPrelaunchHtml({
        passwordConfigured: cfg.homologationGate.passwordConfigured,
      }),
    );
  };
}
