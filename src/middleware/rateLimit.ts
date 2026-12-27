import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { rateLimitBuckets } from '../db/schema.ts';
import { getEnvConfig } from '../config/env.ts';
import { logStructured, type CorrelatedRequest } from '../lib/logger.ts';
import { getHomologFirestoreDriver } from '../database/providers/firestore/client.ts';
import { consumeFirestoreRateLimit } from '../database/providers/firestore/repositories.ts';

export interface RateLimitPolicy {
  bucket: string;
  maxHits: number;
  windowSeconds: number;
  blockSeconds?: number;
  keyExtractor?: (req: Request) => string | undefined;
  message?: string;
}

interface MemoryBucket {
  hits: number;
  resetAtMs: number;
  blockedUntilMs: number | null;
}

const memoryBuckets = new Map<string, MemoryBucket>();

export function clearMemoryRateLimits(): void {
  memoryBuckets.clear();
}

export function extractClientIp(req: Request): string {
  const xff = req.headers['x-forwarded-for'];
  const raw = Array.isArray(xff)
    ? xff[0]
    : typeof xff === 'string'
      ? xff.split(',')[0]
      : req.ip || req.socket?.remoteAddress || 'unknown';
  return String(raw || 'unknown').trim().slice(0, 64);
}

function buildCompositeBucketKey(policy: RateLimitPolicy, req: Request): string {
  const ip = extractClientIp(req);
  const ipHash = crypto.createHash('sha256').update(ip).digest('hex').slice(0, 20);
  const rawAccount = policy.keyExtractor?.(req)?.trim().toLowerCase() || '';
  const accountPart = rawAccount
    ? `:${crypto.createHash('sha256').update(rawAccount).digest('hex').slice(0, 16)}`
    : '';
  return `rl:${policy.bucket}:${ipHash}${accountPart}`;
}

export interface RateLimitOutcome {
  allowed: boolean;
  hits: number;
  remaining: number;
  retryAfterSeconds: number;
}

function consumeMemoryRateLimit(
  bucketKey: string,
  maxHits: number,
  windowSeconds: number,
  blockSeconds: number,
): RateLimitOutcome {
  const now = Date.now();
  const existing = memoryBuckets.get(bucketKey);

  if (existing?.blockedUntilMs && existing.blockedUntilMs > now) {
    return {
      allowed: false,
      hits: existing.hits,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((existing.blockedUntilMs - now) / 1000)),
    };
  }

  if (!existing || existing.resetAtMs <= now) {
    memoryBuckets.set(bucketKey, {
      hits: 1,
      resetAtMs: now + windowSeconds * 1000,
      blockedUntilMs: null,
    });
    return {
      allowed: true,
      hits: 1,
      remaining: Math.max(0, maxHits - 1),
      retryAfterSeconds: 0,
    };
  }

  const nextHits = existing.hits + 1;
  const exceeded = nextHits > maxHits;
  const blockedUntilMs = exceeded ? now + blockSeconds * 1000 : existing.blockedUntilMs;
  memoryBuckets.set(bucketKey, {
    hits: nextHits,
    resetAtMs: existing.resetAtMs,
    blockedUntilMs,
  });

  if (exceeded) {
    return {
      allowed: false,
      hits: nextHits,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil(((blockedUntilMs ?? existing.resetAtMs) - now) / 1000)),
    };
  }

  return {
    allowed: true,
    hits: nextHits,
    remaining: Math.max(0, maxHits - nextHits),
    retryAfterSeconds: 0,
  };
}

async function consumePostgresRateLimit(
  bucketKey: string,
  maxHits: number,
  windowSeconds: number,
  blockSeconds: number,
): Promise<RateLimitOutcome> {
  const now = new Date();
  const nextResetAt = new Date(now.getTime() + windowSeconds * 1000);
  const nextBlockedAt = new Date(now.getTime() + blockSeconds * 1000);

  const result = await db.execute<{
    hits: number;
    reset_at: Date;
    blocked_until: Date | null;
  }>(sql`
    INSERT INTO ${rateLimitBuckets} (bucket_key, hits, reset_at, blocked_until, updated_at)
    VALUES (${bucketKey}, 1, ${nextResetAt}, NULL, ${now})
    ON CONFLICT (bucket_key) DO UPDATE SET
      hits = CASE
        WHEN ${rateLimitBuckets.blockedUntil} IS NOT NULL AND ${rateLimitBuckets.blockedUntil} > ${now}
          THEN ${rateLimitBuckets.hits} + 1
        WHEN ${rateLimitBuckets.resetAt} <= ${now}
          THEN 1
        ELSE ${rateLimitBuckets.hits} + 1
      END,
      reset_at = CASE
        WHEN ${rateLimitBuckets.resetAt} <= ${now} AND (${rateLimitBuckets.blockedUntil} IS NULL OR ${rateLimitBuckets.blockedUntil} <= ${now})
          THEN ${nextResetAt}
        ELSE ${rateLimitBuckets.resetAt}
      END,
      blocked_until = CASE
        WHEN ${rateLimitBuckets.blockedUntil} IS NOT NULL AND ${rateLimitBuckets.blockedUntil} > ${now}
          THEN ${rateLimitBuckets.blockedUntil}
        WHEN (${rateLimitBuckets.resetAt} > ${now}) AND (${rateLimitBuckets.hits} + 1 > ${maxHits})
          THEN ${nextBlockedAt}
        WHEN ${rateLimitBuckets.resetAt} <= ${now}
          THEN NULL
        ELSE NULL
      END,
      updated_at = ${now}
    RETURNING hits, reset_at, blocked_until
  `);

  const row = result.rows[0];
  if (!row) {
    return { allowed: true, hits: 1, remaining: Math.max(0, maxHits - 1), retryAfterSeconds: 0 };
  }

  const blockedUntilMs = row.blocked_until ? new Date(row.blocked_until).getTime() : null;
  const resetAtMs = new Date(row.reset_at).getTime();
  const nowMs = now.getTime();

  if (blockedUntilMs && blockedUntilMs > nowMs) {
    return {
      allowed: false,
      hits: Number(row.hits),
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((blockedUntilMs - nowMs) / 1000)),
    };
  }

  if (Number(row.hits) > maxHits) {
    return {
      allowed: false,
      hits: Number(row.hits),
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000)),
    };
  }

  return {
    allowed: true,
    hits: Number(row.hits),
    remaining: Math.max(0, maxHits - Number(row.hits)),
    retryAfterSeconds: 0,
  };
}

export async function checkRateLimit(
  policy: RateLimitPolicy,
  req: Request,
): Promise<RateLimitOutcome> {
  const cfg = getEnvConfig();
  const bucketKey = buildCompositeBucketKey(policy, req);
  const blockSeconds = policy.blockSeconds ?? policy.windowSeconds;

  if (cfg.databaseProvider === 'firestore' && !cfg.isProduction && cfg.rateLimitStore !== 'memory') {
    try {
      const driver = getHomologFirestoreDriver();
      return await consumeFirestoreRateLimit(
        driver,
        bucketKey,
        policy.maxHits,
        policy.windowSeconds,
        blockSeconds,
      );
    } catch (err) {
      console.warn(
        `[rateLimit] Firestore rate-limit fallback para memória (${bucketKey}): ${err instanceof Error ? err.message : 'erro'}`,
      );
      return consumeMemoryRateLimit(bucketKey, policy.maxHits, policy.windowSeconds, blockSeconds);
    }
  }

  const useMemory =
    cfg.rateLimitStore === 'memory' || (cfg.rateLimitStore === 'auto' && !cfg.sql.host);

  if (useMemory) {
    return consumeMemoryRateLimit(bucketKey, policy.maxHits, policy.windowSeconds, blockSeconds);
  }

  try {
    return await consumePostgresRateLimit(
      bucketKey,
      policy.maxHits,
      policy.windowSeconds,
      blockSeconds,
    );
  } catch {
    // Graceful fallback if DB is temporarily unreachable or table not yet created
    return consumeMemoryRateLimit(bucketKey, policy.maxHits, policy.windowSeconds, blockSeconds);
  }
}

export function createRateLimitMiddleware(policy: RateLimitPolicy) {
  return async (req: CorrelatedRequest, res: Response, next: NextFunction): Promise<void> => {
    const outcome = await checkRateLimit(policy, req);
    res.setHeader('X-RateLimit-Limit', String(policy.maxHits));
    res.setHeader('X-RateLimit-Remaining', String(outcome.remaining));

    if (!outcome.allowed) {
      res.setHeader('Retry-After', String(outcome.retryAfterSeconds));
      logStructured({
        level: 'warn',
        category: 'rate_limit',
        correlationId: req.correlationId,
        route: req.originalUrl?.split('?')[0] || req.path,
        method: req.method,
        statusCode: 429,
        message: `Rate limit excedido no bucket ${policy.bucket}`,
        details: {
          bucket: policy.bucket,
          hits: outcome.hits,
          retryAfterSeconds: outcome.retryAfterSeconds,
        },
        persist: true,
      });
      res.status(429).json({
        code: 'RATE_LIMITED',
        retryAfterSeconds: outcome.retryAfterSeconds,
        error:
          policy.message ||
          `Muitas tentativas em sequência. Aguarde ${outcome.retryAfterSeconds} segundos e tente novamente.`,
      });
      return;
    }

    next();
  };
}

export const RATE_LIMIT_POLICIES = {
  login: {
    bucket: 'auth_login',
    maxHits: 10,
    windowSeconds: 300,
    blockSeconds: 300,
    keyExtractor: (req: Request) => String((req.body as { email?: string })?.email || ''),
    message: 'Muitas tentativas de login. Aguarde alguns minutos antes de tentar novamente.',
  },
  register: {
    bucket: 'auth_register',
    maxHits: 6,
    windowSeconds: 600,
    blockSeconds: 600,
    message: 'Limite de cadastros temporariamente atingido. Tente novamente em instantes.',
  },
  forgotPassword: {
    bucket: 'auth_forgot_password',
    maxHits: 5,
    windowSeconds: 600,
    blockSeconds: 600,
    keyExtractor: (req: Request) => String((req.body as { email?: string })?.email || ''),
    message: 'Muitas solicitações de recuperação de senha. Aguarde antes de tentar novamente.',
  },
  verifyEmail: {
    bucket: 'auth_verify_email',
    maxHits: 8,
    windowSeconds: 300,
    blockSeconds: 300,
    keyExtractor: (req: Request) => String((req.body as { email?: string })?.email || ''),
    message: 'Muitas solicitações de verificação. Aguarde alguns minutos.',
  },
  superadminAuth: {
    bucket: 'superadmin_auth',
    maxHits: 6,
    windowSeconds: 600,
    blockSeconds: 900,
    keyExtractor: (req: Request) => String((req.body as { email?: string })?.email || 'console'),
    message: 'Acesso administrativo temporariamente bloqueado por excesso de tentativas.',
  },
  publicBooking: {
    bucket: 'public_booking',
    maxHits: 12,
    windowSeconds: 300,
    blockSeconds: 300,
    keyExtractor: (req: Request) =>
      `${req.params['slug'] || ''}:${String((req.body as { clientWhatsapp?: string })?.clientWhatsapp || '')}`,
    message: 'Muitos agendamentos enviados em sequência. Aguarde alguns minutos.',
  },
  checkout: {
    bucket: 'subscription_checkout',
    maxHits: 10,
    windowSeconds: 300,
    blockSeconds: 300,
    message: 'Muitas tentativas de checkout. Aguarde alguns minutos.',
  },
} satisfies Record<string, RateLimitPolicy>;
