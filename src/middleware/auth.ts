import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { adminAuth } from '../lib/firebase-admin.ts';
import { getEnvConfig } from '../config/env.ts';
import { extractClientIp } from './rateLimit.ts';
import { hashSensitiveToken } from '../utils/totp.ts';
import { logStructured, type CorrelatedRequest } from '../lib/logger.ts';
import { getDatabaseContext } from '../database/repositories/factory.ts';
import type { AuthTokenEntity } from '../database/interfaces/repositories.ts';

export const SESSION_COOKIE_NAME = 'korte_session';
export const PRIMARY_ADMIN_EMAIL = (
  process.env['PRIMARY_ADMIN_EMAIL'] || 'lchonesty0@gmail.com'
).toLowerCase();

export interface AuthenticatedUser {
  id: number;
  uid: string;
  email: string;
  name: string;
  role: 'owner' | 'superadmin';
  emailVerified: boolean;
  avatarUrl: string | null;
  tokenVersion?: number;
  createdAt: Date;
}

export interface AuthenticatedAdmin {
  id: number;
  email: string;
  name: string;
  role: 'global_admin' | 'support_ops';
  mfaEnabled: boolean;
}

export interface AuthRequest extends CorrelatedRequest {
  authUser?: AuthenticatedUser;
  authAdmin?: AuthenticatedAdmin;
  isSuperadminSession?: boolean;
  activeShopId?: number;
  sessionJti?: string;
}

export interface SignedPayload {
  sub: number;
  uid: string;
  kind: 'user' | 'superadmin';
  exp: number;
  jti?: string;
  ver?: number;
  adminId?: number;
  activeShopId?: number;
}

function getSigningSecretOrThrow(): string {
  const cfg = getEnvConfig();
  if (cfg.isProduction && !cfg.session.secretConfigured) {
    throw new Error('SESSION_SIGNING_SECRET obrigatório não configurado em produção.');
  }
  return cfg.session.secret;
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlDecode(input: string): string {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(padded, 'base64').toString('utf8');
}

export function signSessionToken(
  userId: number,
  uid: string,
  kind: 'user' | 'superadmin' = 'user',
  ttlSeconds?: number,
  activeShopId?: number,
  extra?: { jti?: string; ver?: number; adminId?: number },
): string {
  const cfg = getEnvConfig();
  const effectiveTtl =
    ttlSeconds ??
    (kind === 'superadmin' ? cfg.session.superadminTtlSeconds : cfg.session.userTtlSeconds);
  const secret = getSigningSecretOrThrow();

  const payload: SignedPayload = {
    sub: userId,
    uid,
    kind,
    exp: Math.floor(Date.now() / 1000) + effectiveTtl,
    ...(extra?.jti ? { jti: extra.jti } : {}),
    ...(typeof extra?.ver === 'number' ? { ver: extra.ver } : {}),
    ...(typeof extra?.adminId === 'number' && extra.adminId > 0 ? { adminId: extra.adminId } : {}),
    ...(typeof activeShopId === 'number' && activeShopId > 0 ? { activeShopId } : {}),
  };

  const encoded = base64UrlEncode(JSON.stringify(payload));
  const sig = base64UrlEncode(crypto.createHmac('sha256', secret).update(encoded).digest());
  return `kt.${encoded}.${sig}`;
}

export function verifySessionToken(token: string): SignedPayload | null {
  if (!token.startsWith('kt.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  let secret: string;
  try {
    secret = getSigningSecretOrThrow();
  } catch {
    return null;
  }

  const [, encoded, sig] = parts;
  const expected = base64UrlEncode(crypto.createHmac('sha256', secret).update(encoded).digest());
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(base64UrlDecode(encoded)) as SignedPayload;
    if (typeof parsed.exp !== 'number' || parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function createPersistedSession(params: {
  userId?: number | null;
  uid: string;
  adminAccountId?: number | null;
  kind: 'user' | 'superadmin';
  tokenVersion?: number;
  ttlSeconds?: number;
  activeShopId?: number;
  req?: Request;
}): Promise<{ token: string; jti: string; expiresAt: Date }> {
  const cfg = getEnvConfig();
  const effectiveTtl =
    params.ttlSeconds ??
    (params.kind === 'superadmin'
      ? cfg.session.superadminTtlSeconds
      : cfg.session.userTtlSeconds);
  const jti = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + effectiveTtl * 1000);
  const tokenVersion = params.tokenVersion ?? 1;

  const userAgent = params.req ? String(params.req.headers['user-agent'] || '').slice(0, 240) : '';
  const ipAddress = params.req ? extractClientIp(params.req) : '';

  const ctx = getDatabaseContext();
  await ctx.sessions.create({
    jti,
    userId: params.userId && params.userId > 0 ? params.userId : null,
    adminAccountId: params.adminAccountId && params.adminAccountId > 0 ? params.adminAccountId : null,
    kind: params.kind,
    tokenVersion,
    userAgent,
    ipAddress,
    expiresAt,
    revokedAt: null,
    revokeReason: null,
  });

  const token = signSessionToken(
    params.userId ?? 0,
    params.uid,
    params.kind,
    effectiveTtl,
    params.activeShopId,
    {
      jti,
      ver: tokenVersion,
      adminId: params.adminAccountId ?? undefined,
    },
  );

  return { token, jti, expiresAt };
}

export async function revokeSessionByJti(jti: string, reason = 'logout'): Promise<void> {
  if (!jti) return;
  const ctx = getDatabaseContext();
  await ctx.sessions.revokeByJti(jti, reason.slice(0, 80));
}

export async function revokeAllUserSessions(
  userId: number,
  reason = 'security_revocation',
  exceptJti?: string,
): Promise<number> {
  const ctx = getDatabaseContext();
  await ctx.users.incrementTokenVersion(userId);
  return ctx.sessions.revokeAllForUser(userId, reason.slice(0, 80), exceptJti);
}

export async function revokeAllAdminSessions(
  adminAccountId: number,
  reason = 'admin_revocation',
): Promise<number> {
  const ctx = getDatabaseContext();
  await ctx.superadmin.incrementTokenVersion(adminAccountId);
  return ctx.sessions.revokeAllForAdmin(adminAccountId, reason.slice(0, 80));
}

export async function issueHashedAuthToken(params: {
  userId?: number | null;
  email: string;
  purpose: 'verify_email' | 'reset_password' | 'change_email' | 'staff_invite';
  rawToken: string;
  ttlMinutes?: number;
  maxAttempts?: number;
  metadata?: Record<string, unknown> | null;
}): Promise<void> {
  const ctx = getDatabaseContext();
  const tokenHash = hashSensitiveToken(params.rawToken);
  await ctx.authTokens.issue({
    userId: params.userId ?? null,
    email: params.email.toLowerCase(),
    purpose: params.purpose,
    tokenHash,
    ttlMinutes: params.ttlMinutes ?? 30,
    maxAttempts: params.maxAttempts ?? 5,
    metadataJson: params.metadata ?? null,
  });
}

export async function verifyAndConsumeHashedAuthToken(params: {
  email?: string;
  purpose: 'verify_email' | 'reset_password' | 'change_email' | 'staff_invite';
  rawToken: string;
}): Promise<{
  valid: boolean;
  reason?: 'not_found' | 'expired' | 'already_used' | 'max_attempts';
  record?: AuthTokenEntity;
}> {
  const ctx = getDatabaseContext();
  const tokenHash = hashSensitiveToken(params.rawToken);
  return ctx.authTokens.verifyAndConsume({
    email: params.email,
    purpose: params.purpose,
    tokenHash,
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, buf) => (err ? reject(err) : resolve(buf)));
  });
  return `${salt}:${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt, keyHex] = stored.split(':');
  if (!salt || !keyHex) return false;
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, buf) => (err ? reject(err) : resolve(buf)));
  });
  const storedBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    out[key] = decodeURIComponent(val);
  }
  return out;
}

function resolveCookieAttributes(isHttps: boolean): string[] {
  const mode = getEnvConfig().cookieSameSite;
  if (!isHttps) return ['SameSite=Lax'];
  if (mode === 'lax') return ['Secure', 'SameSite=Lax'];
  if (mode === 'strict') return ['Secure', 'SameSite=Strict'];
  // 'auto' or 'none': compatible with HTTPS cross-site embeds (AI Studio preview)
  return ['Secure', 'SameSite=None', 'Partitioned'];
}

export function setSessionCookie(
  req: Request,
  res: Response,
  token: string,
  ttlSeconds = 60 * 60 * 24 * 7,
) {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${ttlSeconds}`,
    ...resolveCookieAttributes(isHttps),
  ];
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response) {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
    ...resolveCookieAttributes(isHttps),
  ];
  res.setHeader('Set-Cookie', parts.join('; '));
}

function checkCsrfForCookieMutation(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  if (req.headers['x-requested-with'] === 'KorteSPA') return true;
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] as string | undefined) || req.headers.host;
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      return originHost === host;
    } catch {
      return false;
    }
  }
  return false;
}

async function touchSessionIfActive(jti: string | undefined): Promise<{ ok: boolean }> {
  if (!jti) return { ok: true };
  const ctx = getDatabaseContext();
  const sess = await ctx.sessions.findByJti(jti);
  if (!sess || sess.revokedAt || sess.expiresAt.getTime() < Date.now()) {
    return { ok: false };
  }
  if (Date.now() - sess.lastSeenAt.getTime() > 60_000) {
    void ctx.sessions.touchLastSeen(jti).catch(() => {});
  }
  return { ok: true };
}

async function resolveUserFromToken(token: string): Promise<{
  user: AuthenticatedUser;
  admin?: AuthenticatedAdmin;
  isSuperadminToken: boolean;
  activeShopId?: number;
  sessionJti?: string;
} | null> {
  const ctx = getDatabaseContext();
  if (token.startsWith('kt.')) {
    const payload = verifySessionToken(token);
    if (!payload) return null;

    if (payload.jti) {
      const sessionCheck = await touchSessionIfActive(payload.jti);
      if (!sessionCheck.ok) return null;
    }

    if (payload.kind === 'superadmin') {
      if (payload.adminId && payload.adminId > 0) {
        const adminRow = await ctx.superadmin.findById(payload.adminId);
        if (!adminRow || !adminRow.isActive) return null;
        if (adminRow.lockedUntil && adminRow.lockedUntil.getTime() > Date.now()) return null;
        if ((payload.ver ?? 1) !== adminRow.tokenVersion) return null;

        return {
          user: {
            id: 0,
            uid: `superadmin:${adminRow.id}`,
            email: adminRow.email,
            name: adminRow.name,
            role: 'superadmin',
            emailVerified: true,
            avatarUrl: null,
            tokenVersion: adminRow.tokenVersion,
            createdAt: adminRow.createdAt,
          },
          admin: {
            id: adminRow.id,
            email: adminRow.email,
            name: adminRow.name,
            role: adminRow.role === 'support_ops' ? 'support_ops' : 'global_admin',
            mfaEnabled: adminRow.mfaEnabled,
          },
          isSuperadminToken: true,
          sessionJti: payload.jti,
        };
      }

      return {
        user: {
          id: 0,
          uid: 'superadmin:console',
          email: PRIMARY_ADMIN_EMAIL,
          name: 'Administrador IBarbear',
          role: 'superadmin',
          emailVerified: true,
          avatarUrl: null,
          createdAt: new Date(),
        },
        isSuperadminToken: true,
        sessionJti: payload.jti,
      };
    }

    const row = await ctx.users.findById(payload.sub);
    if (!row) return null;
    if (row.lockedUntil && row.lockedUntil.getTime() > Date.now()) return null;
    if ((payload.ver ?? 1) !== row.tokenVersion) return null;

    return {
      user: {
        id: row.id,
        uid: row.uid,
        email: row.email,
        name: row.name,
        role: row.role === 'superadmin' ? 'superadmin' : 'owner',
        emailVerified: row.emailVerified,
        avatarUrl: row.avatarUrl,
        tokenVersion: row.tokenVersion,
        createdAt: row.createdAt,
      },
      isSuperadminToken: row.role === 'superadmin',
      activeShopId: typeof payload.activeShopId === 'number' ? payload.activeShopId : undefined,
      sessionJti: payload.jti,
    };
  }

  // Firebase ID token verification (preserving Google Sign-In compatibility)
  try {
    const decoded = await adminAuth.verifyIdToken(token, true);
    const email = (decoded.email ?? `${decoded.uid}@users.korte.local`).toLowerCase();
    const displayName = decoded.name || email.split('@')[0] || 'Proprietário';
    const isAdmin = email === PRIMARY_ADMIN_EMAIL && decoded.email_verified !== false;

    const row = await ctx.users.upsertFromFirebase({
      uid: decoded.uid,
      email,
      name: displayName,
      emailVerified: Boolean(decoded.email_verified),
      avatarUrl: decoded.picture ?? null,
      isAdmin,
    });
    if (!row) return null;

    return {
      user: {
        id: row.id,
        uid: row.uid,
        email: row.email,
        name: row.name,
        role: row.role === 'superadmin' ? 'superadmin' : 'owner',
        emailVerified: row.emailVerified,
        avatarUrl: row.avatarUrl,
        tokenVersion: row.tokenVersion,
        createdAt: row.createdAt,
      },
      isSuperadminToken: row.role === 'superadmin',
    };
  } catch {
    return null;
  }
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const authHeader = req.headers.authorization;
  let token: string | null = null;
  let fromCookie = false;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.slice('Bearer '.length).trim();
  } else {
    const cookies = parseCookieHeader(req.headers.cookie);
    if (cookies[SESSION_COOKIE_NAME]) {
      token = cookies[SESSION_COOKIE_NAME];
      fromCookie = true;
    }
  }

  if (!token) {
    res.status(401).json({ error: 'Sessão não autenticada. Faça login para continuar.' });
    return;
  }

  if (fromCookie && !checkCsrfForCookieMutation(req)) {
    res.status(403).json({ error: 'Requisição bloqueada por validação de origem.' });
    return;
  }

  try {
    const resolved = await resolveUserFromToken(token);
    if (!resolved) {
      res.status(401).json({ error: 'Sessão expirada, revogada ou inválida. Entre novamente.' });
      return;
    }
    req.authUser = resolved.user;
    req.authAdmin = resolved.admin;
    req.isSuperadminSession = resolved.isSuperadminToken;
    req.activeShopId = resolved.activeShopId;
    req.sessionJti = resolved.sessionJti;
    next();
  } catch (err) {
    logStructured({
      level: 'error',
      category: 'auth',
      correlationId: req.correlationId,
      route: req.originalUrl?.split('?')[0] || req.path,
      method: req.method,
      message: `Erro ao validar autenticação: ${err instanceof Error ? err.message : 'erro interno'}`,
      persist: true,
    });
    res.status(500).json({ error: 'Erro interno ao validar autenticação.' });
  }
};

export const requireSuperadmin = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  await requireAuth(req, res, () => {
    if (!req.isSuperadminSession && req.authUser?.role !== 'superadmin') {
      res.status(403).json({ error: 'Acesso restrito ao superadministrador.' });
      return;
    }
    next();
  });
};

export async function isCallerSuperadmin(req: Request): Promise<boolean> {
  const authHeader = req.headers.authorization;
  let token: string | null = null;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.slice('Bearer '.length).trim();
  } else {
    const cookies = parseCookieHeader(req.headers.cookie);
    if (cookies[SESSION_COOKIE_NAME]) {
      token = cookies[SESSION_COOKIE_NAME];
    }
  }
  if (!token) return false;
  try {
    const resolved = await resolveUserFromToken(token);
    if (!resolved) return false;
    return Boolean(resolved.isSuperadminToken || resolved.user.role === 'superadmin');
  } catch {
    return false;
  }
}
