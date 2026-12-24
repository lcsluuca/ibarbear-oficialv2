import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import { barbershops, DEFAULT_WEEKLY_SCHEDULE, userSessions, users } from '../db/schema.ts';
import { getEnvConfig } from '../config/env.ts';
import { logStructured, maskEmail } from '../lib/logger.ts';
import {
  clearSessionCookie,
  createPersistedSession,
  hashPassword,
  issueHashedAuthToken,
  parseCookieHeader,
  requireAuth,
  revokeAllUserSessions,
  revokeSessionByJti,
  SESSION_COOKIE_NAME,
  setSessionCookie,
  verifyAndConsumeHashedAuthToken,
  verifyPassword,
  verifySessionToken,
  type AuthRequest,
} from '../middleware/auth.ts';
import { createRateLimitMiddleware, RATE_LIMIT_POLICIES } from '../middleware/rateLimit.ts';
import {
  getSandboxEmailOutbox,
  sendEmailChangeNotification,
  sendPasswordChangedConfirmationEmail,
  sendPasswordResetEmail,
  sendSecurityAlertEmail,
  sendVerificationEmail,
} from '../services/emailService.ts';
import { evaluatePasswordStrength } from '../utils/scheduling.ts';

export interface AuthSecurityRouteDeps {
  generateUniqueSlug: (baseName: string) => Promise<string>;
  ensureDemoTenant: () => Promise<{ userId: number; barbershopId: number }>;
  loadWorkspace: (
    user: {
      id: number;
      uid: string;
      email: string;
      name: string;
      role: string;
      emailVerified: boolean;
      avatarUrl: string | null;
      createdAt: Date;
    },
    activeShopId?: number,
  ) => Promise<unknown>;
  recordAudit: (entry: {
    barbershopId?: number | null;
    userId?: number | null;
    actorName?: string;
    actorRole?: string;
    module?: string;
    action: string;
    entityType: string;
    entityId?: string | number | null;
    isSandbox?: boolean;
    details?: Record<string, unknown>;
  }) => Promise<void>;
}

function resolvePublicAppUrl(req: Request): string {
  const cfg = getEnvConfig();
  if (cfg.appUrl) return cfg.appUrl;
  const proto = req.secure || req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000');
  return `${proto}://${host}`;
}

function maskIpAddress(ip: string): string {
  if (!ip) return 'Desconhecido';
  if (ip.includes('.')) {
    const parts = ip.split('.');
    if (parts.length === 4) return `${parts[0]}.${parts[1]}.*.*`;
  }
  if (ip.includes(':')) {
    return `${ip.split(':').slice(0, 3).join(':')}:*`;
  }
  return ip.slice(0, 12);
}

export function registerAuthSecurityRoutes(app: Express, deps: AuthSecurityRouteDeps) {
  const { generateUniqueSlug, ensureDemoTenant, loadWorkspace, recordAudit } = deps;

  app.post(
    '/api/auth/register',
    createRateLimitMiddleware(RATE_LIMIT_POLICIES.register),
    async (req: AuthRequest, res: Response) => {
      try {
        const schema = z.object({
          name: z.string().trim().min(2, 'Informe seu nome completo.').max(120),
          email: z.string().trim().email('Informe um e-mail válido.').max(160),
          password: z.string().min(8).max(128),
          barbershopName: z.string().trim().min(2).max(120).optional(),
        });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
          return;
        }

        const { name, password, barbershopName } = parsed.data;
        const email = parsed.data.email.toLowerCase();
        if (!evaluatePasswordStrength(password).valid) {
          res.status(400).json({
            error:
              'A senha precisa ter ao menos 8 caracteres, letra maiúscula, minúscula e número.',
          });
          return;
        }

        const [existing] = await db
          .select({ id: users.id })
          .from(users)
          .where(eq(users.email, email))
          .limit(1);
        if (existing) {
          res.status(409).json({ error: 'Já existe uma conta cadastrada com este e-mail.' });
          return;
        }

        const passwordHash = await hashPassword(password);
        const verificationCode = crypto.randomBytes(3).toString('hex').toUpperCase();
        const uid = `local:${crypto.randomUUID()}`;

        const [createdUser] = await db
          .insert(users)
          .values({
            uid,
            email,
            name,
            passwordHash,
            emailVerified: false,
            verificationToken: null,
            role: 'owner',
            tokenVersion: 1,
          })
          .returning();

        const shopName = barbershopName?.trim() || `Barbearia ${name.split(' ')[0]}`;
        const slug = await generateUniqueSlug(shopName);
        await db.insert(barbershops).values({
          ownerId: createdUser.id,
          name: shopName,
          slug,
          email,
          businessHoursJson: DEFAULT_WEEKLY_SCHEDULE,
          plan: 'trial',
          subscriptionStatus: 'trialing',
          subscriptionExpiresAt: new Date(Date.now() + 14 * 86400000),
          onboardingStep: 1,
          onboardingCompleted: false,
          isDemo: false,
          isPublished: false,
        });

        await issueHashedAuthToken({
          userId: createdUser.id,
          email,
          purpose: 'verify_email',
          rawToken: verificationCode,
          ttlMinutes: 30,
          maxAttempts: 5,
        });

        const cfg = getEnvConfig();
        const session = await createPersistedSession({
          userId: createdUser.id,
          uid: createdUser.uid,
          kind: 'user',
          tokenVersion: createdUser.tokenVersion,
          ttlSeconds: cfg.session.userTtlSeconds,
          req,
        });
        setSessionCookie(req, res, session.token, cfg.session.userTtlSeconds);

        await sendVerificationEmail({
          to: email,
          name: createdUser.name,
          code: verificationCode,
          correlationId: req.correlationId,
        });

        const workspace = await loadWorkspace(createdUser);
        await recordAudit({
          barbershopId: (workspace as { barbershop: { id: number } }).barbershop.id,
          userId: createdUser.id,
          actorName: createdUser.name,
          actorRole: 'owner',
          module: 'auth',
          action: 'owner_registered',
          entityType: 'user',
          entityId: createdUser.id,
        });

        // SECURITY: Never return verificationCode in public API response!
        res.status(201).json({
          token: session.token,
          workspace,
          verificationSent: true,
        });
      } catch (err) {
        logStructured({
          level: 'error',
          category: 'auth',
          correlationId: req.correlationId,
          route: '/api/auth/register',
          method: 'POST',
          message: `Falha no cadastro: ${err instanceof Error ? err.message : 'erro desconhecido'}`,
          persist: true,
        });
        res.status(500).json({ error: 'Não foi possível criar sua conta agora.' });
      }
    },
  );

  app.post(
    '/api/auth/login',
    createRateLimitMiddleware(RATE_LIMIT_POLICIES.login),
    async (req: AuthRequest, res: Response) => {
      try {
        const schema = z.object({
          email: z.string().trim().email(),
          password: z.string().min(1),
        });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Informe e-mail e senha válidos.' });
          return;
        }

        const email = parsed.data.email.toLowerCase();
        const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
        if (!user || !user.passwordHash) {
          res.status(401).json({ error: 'E-mail ou senha incorretos.' });
          return;
        }

        if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
          res.status(423).json({
            error:
              'Conta temporariamente bloqueada após múltiplas tentativas inválidas. Aguarde alguns minutos ou redefina sua senha.',
          });
          return;
        }

        const ok = await verifyPassword(parsed.data.password, user.passwordHash);
        if (!ok) {
          const nextAttempts = (user.failedLoginAttempts ?? 0) + 1;
          const lockUntil =
            nextAttempts >= 5 ? new Date(Date.now() + 15 * 60 * 1000) : null;

          await db
            .update(users)
            .set({
              failedLoginAttempts: nextAttempts,
              lockedUntil: lockUntil,
            })
            .where(eq(users.id, user.id));

          logStructured({
            level: 'warn',
            category: 'auth',
            correlationId: req.correlationId,
            route: '/api/auth/login',
            method: 'POST',
            statusCode: 401,
            message: `Tentativa de login inválida (${maskEmail(email)})`,
            details: { attempts: nextAttempts, locked: Boolean(lockUntil) },
            userId: user.id,
            persist: true,
          });

          if (lockUntil) {
            void sendSecurityAlertEmail({
              to: user.email,
              name: user.name,
              reason:
                'Detectamos 5 tentativas consecutivas de senha incorreta. Por proteção, sua conta recebeu um bloqueio temporário de 15 minutos.',
              correlationId: req.correlationId,
            });
          }

          res.status(401).json({ error: 'E-mail ou senha incorretos.' });
          return;
        }

        if ((user.failedLoginAttempts ?? 0) > 0 || user.lockedUntil) {
          await db
            .update(users)
            .set({ failedLoginAttempts: 0, lockedUntil: null })
            .where(eq(users.id, user.id));
        }

        const cfg = getEnvConfig();
        const session = await createPersistedSession({
          userId: user.id,
          uid: user.uid,
          kind: 'user',
          tokenVersion: user.tokenVersion,
          ttlSeconds: cfg.session.userTtlSeconds,
          req,
        });
        setSessionCookie(req, res, session.token, cfg.session.userTtlSeconds);
        const workspace = await loadWorkspace(user);
        res.json({ token: session.token, workspace });
      } catch (err) {
        logStructured({
          level: 'error',
          category: 'auth',
          correlationId: req.correlationId,
          route: '/api/auth/login',
          method: 'POST',
          message: `Erro no login: ${err instanceof Error ? err.message : 'erro desconhecido'}`,
          persist: true,
        });
        res.status(500).json({ error: 'Não foi possível entrar agora.' });
      }
    },
  );

  app.post('/api/auth/firebase-sync', requireAuth, async (req: AuthRequest, res) => {
    try {
      const workspace = await loadWorkspace(req.authUser!);
      res.json({ workspace });
    } catch (err) {
      logStructured({
        level: 'error',
        category: 'auth',
        correlationId: req.correlationId,
        message: 'Falha no sync Firebase',
        details: { error: err instanceof Error ? err.message : 'unknown' },
      });
      res.status(500).json({ error: 'Não foi possível carregar seu espaço.' });
    }
  });

  app.post('/api/auth/demo', async (req: AuthRequest, res) => {
    try {
      const { userId } = await ensureDemoTenant();
      const [demoUser] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
      if (!demoUser) {
        res.status(500).json({ error: 'Ambiente de demonstração indisponível.' });
        return;
      }
      const ttl = 60 * 60 * 12;
      const session = await createPersistedSession({
        userId: demoUser.id,
        uid: demoUser.uid,
        kind: 'user',
        tokenVersion: demoUser.tokenVersion,
        ttlSeconds: ttl,
        req,
      });
      setSessionCookie(req, res, session.token, ttl);
      const workspace = await loadWorkspace(demoUser);
      res.json({ token: session.token, workspace });
    } catch {
      res.status(500).json({ error: 'Não foi possível abrir a demonstração.' });
    }
  });

  app.post('/api/auth/logout', async (req: AuthRequest, res) => {
    try {
      let token: string | null = null;
      const authHeader = req.headers.authorization;
      if (authHeader?.startsWith('Bearer ')) {
        token = authHeader.slice('Bearer '.length).trim();
      } else {
        const cookies = parseCookieHeader(req.headers.cookie);
        if (cookies[SESSION_COOKIE_NAME]) token = cookies[SESSION_COOKIE_NAME];
      }
      if (token && token.startsWith('kt.')) {
        const payload = verifySessionToken(token);
        if (payload?.jti) {
          await revokeSessionByJti(payload.jti, 'user_logout');
        }
      }
    } catch {
      // Clear cookie even if session lookup fails
    }
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  app.get('/api/auth/sessions', requireAuth, async (req: AuthRequest, res) => {
    try {
      const list = await db
        .select()
        .from(userSessions)
        .where(eq(userSessions.userId, req.authUser!.id))
        .orderBy(desc(userSessions.lastSeenAt))
        .limit(20);

      const nowMs = Date.now();
      res.json({
        currentJti: req.sessionJti ?? null,
        sessions: list.map((s) => ({
          jti: s.jti,
          kind: s.kind,
          userAgent: s.userAgent || 'Navegador não identificado',
          ipMasked: maskIpAddress(s.ipAddress),
          isCurrent: Boolean(req.sessionJti && s.jti === req.sessionJti),
          isActive: !s.revokedAt && s.expiresAt.getTime() > nowMs,
          revokedAt: s.revokedAt ? s.revokedAt.toISOString() : null,
          revokeReason: s.revokeReason,
          lastSeenAt: s.lastSeenAt.toISOString(),
          expiresAt: s.expiresAt.toISOString(),
          createdAt: s.createdAt.toISOString(),
        })),
      });
    } catch {
      res.status(500).json({ error: 'Erro ao listar sessões ativas.' });
    }
  });

  app.delete('/api/auth/sessions/:jti', requireAuth, async (req: AuthRequest, res) => {
    try {
      const jti = String(req.params['jti'] || '').trim();
      if (!jti) {
        res.status(400).json({ error: 'Sessão inválida.' });
        return;
      }
      const [sess] = await db
        .select()
        .from(userSessions)
        .where(and(eq(userSessions.jti, jti), eq(userSessions.userId, req.authUser!.id)))
        .limit(1);
      if (!sess) {
        res.status(404).json({ error: 'Sessão não encontrada.' });
        return;
      }
      await revokeSessionByJti(jti, 'user_revoked_device');
      if (req.sessionJti && req.sessionJti === jti) {
        clearSessionCookie(req, res);
      }
      res.json({ ok: true, revokedCurrent: req.sessionJti === jti });
    } catch {
      res.status(500).json({ error: 'Erro ao revogar sessão.' });
    }
  });

  app.post('/api/auth/sessions/revoke-all', requireAuth, async (req: AuthRequest, res) => {
    try {
      const schema = z.object({ keepCurrent: z.boolean().optional().default(false) });
      const parsed = schema.safeParse(req.body ?? {});
      const keepCurrent = parsed.success ? parsed.data.keepCurrent : false;

      const revokedCount = await revokeAllUserSessions(
        req.authUser!.id,
        'user_revoke_all_sessions',
        keepCurrent ? req.sessionJti : undefined,
      );

      let nextToken: string | undefined;
      if (keepCurrent) {
        const [fresh] = await db
          .select()
          .from(users)
          .where(eq(users.id, req.authUser!.id))
          .limit(1);
        if (fresh) {
          const cfg = getEnvConfig();
          const newSession = await createPersistedSession({
            userId: fresh.id,
            uid: fresh.uid,
            kind: 'user',
            tokenVersion: fresh.tokenVersion,
            ttlSeconds: cfg.session.userTtlSeconds,
            activeShopId: req.activeShopId,
            req,
          });
          nextToken = newSession.token;
          setSessionCookie(req, res, nextToken, cfg.session.userTtlSeconds);
        }
      } else {
        clearSessionCookie(req, res);
      }

      res.json({
        ok: true,
        revokedCount,
        loggedOutCurrent: !keepCurrent,
        ...(nextToken ? { token: nextToken } : {}),
      });
    } catch {
      res.status(500).json({ error: 'Erro ao encerrar todas as sessões.' });
    }
  });

  app.post(
    '/api/auth/verify-email',
    requireAuth,
    createRateLimitMiddleware(RATE_LIMIT_POLICIES.verifyEmail),
    async (req: AuthRequest, res) => {
      try {
        const schema = z.object({ code: z.string().trim().min(4).max(32) });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Informe o código de verificação.' });
          return;
        }
        const [u] = await db
          .select()
          .from(users)
          .where(eq(users.id, req.authUser!.id))
          .limit(1);
        if (!u) {
          res.status(404).json({ error: 'Conta não encontrada.' });
          return;
        }
        if (u.emailVerified) {
          res.json({ ok: true, emailVerified: true });
          return;
        }

        const normalizedCode = parsed.data.code.trim().toUpperCase();
        const tokenResult = await verifyAndConsumeHashedAuthToken({
          email: u.email,
          purpose: 'verify_email',
          rawToken: normalizedCode,
        });

        const legacyMatched =
          !tokenResult.valid &&
          Boolean(u.verificationToken) &&
          u.verificationToken === normalizedCode;

        if (!tokenResult.valid && !legacyMatched) {
          res.status(400).json({
            error:
              tokenResult.reason === 'max_attempts'
                ? 'Limite de tentativas excedido. Solicite um novo código.'
                : tokenResult.reason === 'expired'
                  ? 'Código expirado. Solicite um novo código.'
                  : 'Código de verificação inválido.',
          });
          return;
        }

        await db
          .update(users)
          .set({ emailVerified: true, verificationToken: null })
          .where(eq(users.id, u.id));
        res.json({ ok: true, emailVerified: true });
      } catch {
        res.status(500).json({ error: 'Erro ao verificar e-mail.' });
      }
    },
  );

  app.post(
    '/api/auth/resend-verification',
    requireAuth,
    createRateLimitMiddleware(RATE_LIMIT_POLICIES.verifyEmail),
    async (req: AuthRequest, res) => {
      try {
        const [u] = await db
          .select()
          .from(users)
          .where(eq(users.id, req.authUser!.id))
          .limit(1);
        if (!u) {
          res.status(404).json({ error: 'Conta não encontrada.' });
          return;
        }
        const code = crypto.randomBytes(3).toString('hex').toUpperCase();
        await issueHashedAuthToken({
          userId: u.id,
          email: u.email,
          purpose: 'verify_email',
          rawToken: code,
          ttlMinutes: 30,
          maxAttempts: 5,
        });

        await sendVerificationEmail({
          to: u.email,
          name: u.name,
          code,
          correlationId: req.correlationId,
        });

        // SECURITY: Never return verification code in public API responses
        res.json({
          ok: true,
          message: 'Se sua conta estiver ativa, enviamos um novo código para seu e-mail.',
        });
      } catch {
        res.status(500).json({ error: 'Erro ao reenviar código de verificação.' });
      }
    },
  );

  app.post(
    '/api/auth/forgot-password',
    createRateLimitMiddleware(RATE_LIMIT_POLICIES.forgotPassword),
    async (req: AuthRequest, res) => {
      try {
        const schema = z.object({ email: z.string().trim().email() });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Informe um e-mail válido.' });
          return;
        }
        const email = parsed.data.email.toLowerCase();
        const [u] = await db.select().from(users).where(eq(users.email, email)).limit(1);

        if (u && u.passwordHash) {
          const rawToken = crypto.randomBytes(24).toString('hex');
          await issueHashedAuthToken({
            userId: u.id,
            email: u.email,
            purpose: 'reset_password',
            rawToken,
            ttlMinutes: 30,
            maxAttempts: 3,
          });
          const appUrl = resolvePublicAppUrl(req);
          const resetUrl = `${appUrl}/auth?mode=reset&token=${rawToken}`;
          await sendPasswordResetEmail({
            to: u.email,
            name: u.name,
            resetUrl,
            correlationId: req.correlationId,
          });
        }

        // Uniform response to prevent account enumeration
        res.json({
          ok: true,
          message:
            'Se existir uma conta com este e-mail, enviaremos as instruções de recuperação.',
        });
      } catch {
        res.status(500).json({ error: 'Erro ao solicitar recuperação de senha.' });
      }
    },
  );

  app.post(
    '/api/auth/reset-password',
    createRateLimitMiddleware(RATE_LIMIT_POLICIES.forgotPassword),
    async (req: AuthRequest, res) => {
      try {
        const schema = z.object({
          token: z.string().trim().min(10).max(128),
          password: z.string().min(8).max(128),
        });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success || !evaluatePasswordStrength(parsed.data.password).valid) {
          res
            .status(400)
            .json({ error: 'Token inválido ou senha fora dos requisitos mínimos.' });
          return;
        }

        const consumed = await verifyAndConsumeHashedAuthToken({
          purpose: 'reset_password',
          rawToken: parsed.data.token,
        });

        let targetUser: typeof users.$inferSelect | undefined;
        if (consumed.valid && consumed.record?.userId) {
          const [u] = await db
            .select()
            .from(users)
            .where(eq(users.id, consumed.record.userId))
            .limit(1);
          targetUser = u;
        }

        if (!targetUser) {
          res.status(400).json({ error: 'Link de recuperação inválido, expirado ou já utilizado.' });
          return;
        }

        const passwordHash = await hashPassword(parsed.data.password);
        await db
          .update(users)
          .set({
            passwordHash,
            resetToken: null,
            resetTokenExpiresAt: null,
            failedLoginAttempts: 0,
            lockedUntil: null,
            passwordChangedAt: new Date(),
          })
          .where(eq(users.id, targetUser.id));

        await revokeAllUserSessions(targetUser.id, 'password_reset');

        await sendPasswordChangedConfirmationEmail({
          to: targetUser.email,
          name: targetUser.name,
          correlationId: req.correlationId,
        });

        res.json({ ok: true });
      } catch {
        res.status(500).json({ error: 'Erro ao redefinir senha.' });
      }
    },
  );

  app.post('/api/auth/change-password', requireAuth, async (req: AuthRequest, res) => {
    try {
      const schema = z.object({
        currentPassword: z.string().min(1),
        newPassword: z.string().min(8).max(128),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success || !evaluatePasswordStrength(parsed.data.newPassword).valid) {
        res.status(400).json({
          error: 'Nova senha deve ter ao menos 8 caracteres, maiúscula, minúscula e número.',
        });
        return;
      }

      const [u] = await db.select().from(users).where(eq(users.id, req.authUser!.id)).limit(1);
      if (!u || !u.passwordHash) {
        res.status(400).json({
          error: 'Esta conta utiliza autenticação externa (Google) e não possui senha local.',
        });
        return;
      }

      const ok = await verifyPassword(parsed.data.currentPassword, u.passwordHash);
      if (!ok) {
        res.status(401).json({ error: 'Senha atual incorreta.' });
        return;
      }

      const passwordHash = await hashPassword(parsed.data.newPassword);
      await db
        .update(users)
        .set({ passwordHash, passwordChangedAt: new Date() })
        .where(eq(users.id, u.id));

      await revokeAllUserSessions(u.id, 'password_changed', req.sessionJti);

      const [freshUser] = await db.select().from(users).where(eq(users.id, u.id)).limit(1);
      const cfg = getEnvConfig();
      const newSession = await createPersistedSession({
        userId: u.id,
        uid: u.uid,
        kind: 'user',
        tokenVersion: freshUser?.tokenVersion ?? u.tokenVersion + 1,
        ttlSeconds: cfg.session.userTtlSeconds,
        activeShopId: req.activeShopId,
        req,
      });
      if (req.sessionJti) {
        await revokeSessionByJti(req.sessionJti, 'rotated_after_password_change');
      }
      setSessionCookie(req, res, newSession.token, cfg.session.userTtlSeconds);

      await sendPasswordChangedConfirmationEmail({
        to: u.email,
        name: u.name,
        correlationId: req.correlationId,
      });

      res.json({
        ok: true,
        token: newSession.token,
        message: 'Senha alterada e demais sessões encerradas com segurança.',
      });
    } catch {
      res.status(500).json({ error: 'Erro ao alterar senha.' });
    }
  });

  app.post('/api/auth/request-email-change', requireAuth, async (req: AuthRequest, res) => {
    try {
      const schema = z.object({ newEmail: z.string().trim().email().max(160) });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Informe um novo e-mail válido.' });
        return;
      }
      const nextEmail = parsed.data.newEmail.toLowerCase();
      const [u] = await db.select().from(users).where(eq(users.id, req.authUser!.id)).limit(1);
      if (!u || nextEmail === u.email.toLowerCase()) {
        res.status(400).json({ error: 'Informe um endereço diferente do e-mail atual.' });
        return;
      }
      const [dup] = await db.select({ id: users.id }).from(users).where(eq(users.email, nextEmail)).limit(1);
      if (dup) {
        res.status(409).json({ error: 'Este e-mail já está vinculado a outra conta.' });
        return;
      }

      const rawToken = crypto.randomBytes(16).toString('hex');
      await issueHashedAuthToken({
        userId: u.id,
        email: nextEmail,
        purpose: 'change_email',
        rawToken,
        ttlMinutes: 30,
        maxAttempts: 5,
        metadata: { oldEmail: u.email, newEmail: nextEmail },
      });

      const appUrl = resolvePublicAppUrl(req);
      const confirmUrl = `${appUrl}/auth?mode=confirm-email&token=${rawToken}`;
      await Promise.all([
        sendEmailChangeNotification({
          to: u.email,
          name: u.name,
          newEmail: nextEmail,
          correlationId: req.correlationId,
        }),
        sendEmailChangeNotification({
          to: nextEmail,
          name: u.name,
          newEmail: nextEmail,
          confirmUrl,
          correlationId: req.correlationId,
        }),
      ]);

      res.json({
        ok: true,
        message: 'Enviamos a confirmação para o novo e-mail e um aviso para o endereço atual.',
      });
    } catch {
      res.status(500).json({ error: 'Erro ao solicitar alteração de e-mail.' });
    }
  });

  app.post('/api/auth/confirm-email-change', async (req: AuthRequest, res) => {
    try {
      const schema = z.object({ token: z.string().trim().min(10).max(128) });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Token inválido.' });
        return;
      }
      const consumed = await verifyAndConsumeHashedAuthToken({
        purpose: 'change_email',
        rawToken: parsed.data.token,
      });
      if (!consumed.valid || !consumed.record?.userId) {
        res.status(400).json({ error: 'Link de alteração inválido ou expirado.' });
        return;
      }
      const nextEmail = consumed.record.email.toLowerCase();
      await db
        .update(users)
        .set({ email: nextEmail, emailVerified: true })
        .where(eq(users.id, consumed.record.userId));
      await revokeAllUserSessions(consumed.record.userId, 'email_changed');
      res.json({ ok: true, email: nextEmail });
    } catch {
      res.status(500).json({ error: 'Erro ao confirmar alteração de e-mail.' });
    }
  });

  // Authenticated Sandbox-only simulated email inspector (NEVER exposed in production)
  app.get('/api/sandbox/email-outbox', requireAuth, async (req: AuthRequest, res) => {
    const cfg = getEnvConfig();
    if (cfg.isProduction) {
      res.status(403).json({ error: 'Caixa simulada indisponível em produção.' });
      return;
    }
    const messages = getSandboxEmailOutbox(req.authUser!.email);
    res.json({ messages });
  });
}
