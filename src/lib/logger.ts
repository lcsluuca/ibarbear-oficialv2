import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { getDatabaseContext } from '../database/repositories/factory.ts';

export type LogLevel = 'info' | 'warn' | 'error' | 'critical';
export type LogCategory =
  | 'http'
  | 'auth'
  | 'integration'
  | 'database'
  | 'webhook'
  | 'email'
  | 'rate_limit'
  | 'superadmin';

const SENSITIVE_KEY_PATTERN =
  /pass(word)?|secret|token|authorization|cookie|signature|totp|mfa|recovery|credential|apiKey|privateKey|verificationCode|resetCode|hash/i;

export function maskEmail(email: string): string {
  const clean = email.trim().toLowerCase();
  const at = clean.indexOf('@');
  if (at <= 1) return '***';
  const domain = clean.slice(at + 1);
  return `${clean.slice(0, 2)}***@${domain}`;
}

export function redactStringSecrets(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/kt\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, 'kt.[REDACTED]')
    .replace(/(password|secret|token|apiKey)=([^&\s]+)/gi, '$1=[REDACTED]')
    .slice(0, 1200);
}

export function redactSensitiveData(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[DEPTH_LIMIT]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactStringSecrets(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => redactSensitiveData(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = '[REDACTED]';
      } else if (k.toLowerCase() === 'email' && typeof v === 'string') {
        out[k] = maskEmail(v);
      } else {
        out[k] = redactSensitiveData(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export interface LogEventInput {
  level: LogLevel;
  category: LogCategory;
  message: string;
  correlationId?: string;
  route?: string;
  method?: string;
  statusCode?: number;
  durationMs?: number;
  details?: Record<string, unknown> | null;
  barbershopId?: number | null;
  userId?: number | null;
  persist?: boolean;
}

let activePersists = 0;

export function logStructured(input: LogEventInput): void {
  const redactedDetails = input.details
    ? (redactSensitiveData(input.details) as Record<string, unknown>)
    : null;
  const safeMessage = redactStringSecrets(input.message);
  const payload = {
    ts: new Date().toISOString(),
    level: input.level,
    category: input.category,
    correlationId: input.correlationId || '',
    route: input.route || '',
    method: input.method || '',
    statusCode: input.statusCode ?? undefined,
    durationMs: input.durationMs ?? undefined,
    message: safeMessage,
    ...(redactedDetails ? { details: redactedDetails } : {}),
  };

  if (process.env['NODE_ENV'] !== 'test') {
    const line = JSON.stringify(payload);
    if (input.level === 'error' || input.level === 'critical') {
      console.error(line);
    } else if (input.level === 'warn') {
      console.warn(line);
    } else {
      console.log(line);
    }
  }

  const shouldPersist =
    input.persist ?? (input.level === 'warn' || input.level === 'error' || input.level === 'critical');

  if (shouldPersist && activePersists < 12) {
    activePersists += 1;
    try {
      const ctx = getDatabaseContext();
      void ctx.telemetry
        .recordSystemLog({
          correlationId: (input.correlationId || '').slice(0, 64),
          level: input.level,
          category: input.category,
          route: (input.route || '').slice(0, 200),
          method: (input.method || '').slice(0, 16),
          statusCode: input.statusCode ?? null,
          durationMs: input.durationMs ?? null,
          message: safeMessage.slice(0, 500),
          detailsJson: redactedDetails,
          barbershopId: input.barbershopId ?? null,
          userId: input.userId ?? null,
        })
        .catch(() => {
          // Never fail application flow if telemetry persistence fails
        })
        .finally(() => {
          activePersists = Math.max(0, activePersists - 1);
        });
    } catch {
      activePersists = Math.max(0, activePersists - 1);
    }
  }
}

export interface CorrelatedRequest extends Request {
  correlationId?: string;
}

export function requestCorrelationMiddleware(
  req: CorrelatedRequest,
  res: Response,
  next: NextFunction,
): void {
  const incomingId = typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'].trim() : '';
  const correlationId =
    incomingId && /^[A-Za-z0-9_-]{8,64}$/.test(incomingId) ? incomingId : crypto.randomUUID();
  req.correlationId = correlationId;
  res.setHeader('X-Request-Id', correlationId);

  const startedAt = Date.now();
  res.on('finish', () => {
    const durationMs = Date.now() - startedAt;
    const pathUrl = (req.originalUrl || req.url || '').split('?')[0];
    if (!pathUrl.startsWith('/api/')) return;
    if (pathUrl === '/api/health/live' && res.statusCode < 400) return;

    const status = res.statusCode;
    const level: LogLevel =
      status >= 500 ? 'error' : status === 429 || status === 401 || status === 403 ? 'warn' : 'info';
    const persist = status >= 500 || status === 429 || durationMs > 3500;

    if (level !== 'info' || durationMs > 1500) {
      logStructured({
        level,
        category: status === 429 ? 'rate_limit' : 'http',
        correlationId,
        route: pathUrl,
        method: req.method,
        statusCode: status,
        durationMs,
        message:
          status >= 500
            ? `Erro interno na rota ${req.method} ${pathUrl}`
            : status === 429
              ? `Limite de requisições atingido em ${req.method} ${pathUrl}`
              : `Requisição ${req.method} ${pathUrl} (${status})`,
        persist,
      });
    }
  });

  next();
}
