import crypto from 'node:crypto';
import type { Express } from 'express';
import QRCode from 'qrcode';
import { z } from 'zod';
import { checkDatabaseHealth } from '../db/index.ts';
import { getEnvConfig, getEnvironmentReadiness } from '../config/env.ts';
import {
  checkFirestoreHealth,
  getHomologFirestoreDriver,
} from '../database/providers/firestore/client.ts';
import { getDatabaseContext } from '../database/repositories/factory.ts';
import { logStructured, maskEmail } from '../lib/logger.ts';
import {
  createPersistedSession,
  hashPassword,
  PRIMARY_ADMIN_EMAIL,
  requireSuperadmin,
  revokeAllAdminSessions,
  revokeSessionByJti,
  verifyPassword,
  type AuthRequest,
} from '../middleware/auth.ts';
import { createRateLimitMiddleware, RATE_LIMIT_POLICIES } from '../middleware/rateLimit.ts';
import { evaluatePasswordStrength } from '../utils/scheduling.ts';
import {
  buildOtpAuthUri,
  decryptMfaSecret,
  encryptMfaSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  hashSensitiveToken,
  verifyTotpCode,
} from '../utils/totp.ts';

const SUPERADMIN_HASH_KEY = 'superadmin_password_hash';

export function registerHealthAndSuperadminRoutes(app: Express) {
  const cfg = getEnvConfig();

  // -------------------------------------------------------------------------
  // PUBLIC HEALTH ENDPOINTS (AUD-02 — Minimal, non-leaking)
  // -------------------------------------------------------------------------
  app.get('/api/health/live', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      app: 'iBarbear Studio',
      version: cfg.appVersion,
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/health/ready', async (_req, res) => {
    const currentCfg = getEnvConfig();
    const readiness = getEnvironmentReadiness(currentCfg);

    if (currentCfg.databaseProvider === 'firestore' && !currentCfg.isProduction) {
      const fsHealth = await checkFirestoreHealth(2500);
      res.status(fsHealth.ok ? 200 : 503).json({
        status: fsHealth.ok ? 'ready' : 'degraded',
        app: 'iBarbear Studio',
        version: currentCfg.appVersion,
        databaseProvider: 'firestore',
        checks: {
          database: fsHealth.ok ? 'ok' : 'unavailable',
          schema: 'ok',
          configuration: readiness.productionReady || !readiness.appEnv.startsWith('prod') ? 'ok' : 'incomplete',
        },
        timestamp: new Date().toISOString(),
      });
      return;
    }

    const dbHealth = await checkDatabaseHealth(2500);
    const ok = dbHealth.ok && dbHealth.schemaOk;
    res.status(ok ? 200 : 503).json({
      status: ok ? 'ready' : 'degraded',
      app: 'iBarbear Studio',
      version: currentCfg.appVersion,
      databaseProvider: currentCfg.databaseProvider,
      checks: {
        database: dbHealth.ok ? 'ok' : 'unavailable',
        schema: dbHealth.schemaOk ? 'ok' : 'pending_migration',
        configuration: readiness.productionReady || !readiness.appEnv.startsWith('prod') ? 'ok' : 'incomplete',
      },
      timestamp: new Date().toISOString(),
    });
  });

  // -------------------------------------------------------------------------
  // SUPERADMIN AUTH & MFA (AUD-16)
  // -------------------------------------------------------------------------
  app.get('/api/superadmin/status', async (_req, res) => {
    try {
      const currentCfg = getEnvConfig();
      const ctx = getDatabaseContext();
      const [accounts, legacyHash] = await Promise.all([
        ctx.superadmin.listAccounts(),
        ctx.platformConfig.getValue(SUPERADMIN_HASH_KEY),
      ]);

      const hasIndividualAdmins = accounts.some((a) => a.isActive);
      const viaEnv = currentCfg.superadmin.passcodeConfigured;
      const configured = hasIndividualAdmins || viaEnv || Boolean(legacyHash);

      res.json({
        configured,
        hasIndividualAdmins,
        viaEnv,
        allowPublicClaim: currentCfg.superadmin.allowPublicClaim && !configured,
        appEnv: currentCfg.appEnv,
      });
    } catch (err) {
      logStructured({
        level: 'error',
        category: 'superadmin',
        message: 'Falha ao consultar status do superadministrador',
        details: { error: err instanceof Error ? err.message : 'unknown' },
      });
      res.status(500).json({ error: 'Erro ao consultar status.' });
    }
  });

  app.post(
    '/api/superadmin/claim',
    createRateLimitMiddleware(RATE_LIMIT_POLICIES.superadminAuth),
    async (req: AuthRequest, res) => {
      try {
        const currentCfg = getEnvConfig();
        if (!currentCfg.superadmin.allowPublicClaim) {
          logStructured({
            level: 'warn',
            category: 'superadmin',
            correlationId: req.correlationId,
            route: '/api/superadmin/claim',
            method: 'POST',
            statusCode: 403,
            message: 'Tentativa bloqueada de claim público do superadmin em ambiente restrito/produção',
            persist: true,
          });
          res.status(403).json({
            code: 'PUBLIC_CLAIM_DISABLED',
            error:
              'Bootstrap público desabilitado neste ambiente. Provisione contas administrativas individuais via CLI seguro.',
          });
          return;
        }

        if (currentCfg.superadmin.passcodeConfigured) {
          res.status(403).json({
            error: 'O acesso administrativo já está configurado por variável de ambiente.',
          });
          return;
        }

        const ctx = getDatabaseContext();
        const [existingAdmins, existingLegacy] = await Promise.all([
          ctx.superadmin.listAccounts(),
          ctx.platformConfig.getValue(SUPERADMIN_HASH_KEY),
        ]);

        if (existingAdmins.length > 0 || existingLegacy) {
          res.status(409).json({
            error: 'Já existe uma conta administrativa configurada.',
          });
          return;
        }

        const schema = z.object({
          name: z.string().trim().min(2).max(120).optional().default('Administrador Principal'),
          email: z.string().trim().email().max(160).optional(),
          password: z.string().min(8).max(128),
        });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success || !evaluatePasswordStrength(parsed.data.password).valid) {
          res.status(400).json({
            error:
              'Defina uma senha forte (mínimo 8 caracteres com maiúscula, minúscula e número).',
          });
          return;
        }

        const email = (parsed.data.email || PRIMARY_ADMIN_EMAIL).toLowerCase();
        const passwordHash = await hashPassword(parsed.data.password);

        const createdAdmin = await ctx.superadmin.createAccount({
          email,
          name: parsed.data.name,
          passwordHash,
          role: 'global_admin',
          mfaEnabled: false,
          mfaSecretEnc: null,
          mfaRecoveryHashesJson: [],
          tokenVersion: 1,
          failedAttempts: 0,
          lockedUntil: null,
          isActive: true,
          lastLoginAt: null,
        });

        const session = await createPersistedSession({
          uid: `superadmin:${createdAdmin.id}`,
          adminAccountId: createdAdmin.id,
          kind: 'superadmin',
          tokenVersion: createdAdmin.tokenVersion,
          ttlSeconds: currentCfg.session.superadminTtlSeconds,
          req,
        });

        await ctx.audit.append({
          barbershopId: null,
          userId: null,
          actorName: createdAdmin.name,
          actorRole: createdAdmin.role,
          module: 'superadmin',
          action: 'superadmin.account_claimed_nonprod',
          entityType: 'admin_account',
          entityId: String(createdAdmin.id),
          reason: null,
          beforeJson: null,
          afterJson: { email: maskEmail(createdAdmin.email), role: createdAdmin.role },
          detailsJson: null,
          ipAddress: null,
          userAgent: null,
          isSandbox: false,
        });

        res.status(201).json({
          token: session.token,
          admin: {
            id: createdAdmin.id,
            email: createdAdmin.email,
            name: createdAdmin.name,
            role: createdAdmin.role,
            mfaEnabled: createdAdmin.mfaEnabled,
          },
        });
      } catch (err) {
        logStructured({
          level: 'error',
          category: 'superadmin',
          correlationId: req.correlationId,
          message: 'Erro ao configurar superadmin inicial',
          details: { error: err instanceof Error ? err.message : 'unknown' },
        });
        res.status(500).json({ error: 'Erro ao configurar acesso administrativo.' });
      }
    },
  );

  app.post(
    '/api/superadmin/login',
    createRateLimitMiddleware(RATE_LIMIT_POLICIES.superadminAuth),
    async (req: AuthRequest, res) => {
      try {
        const currentCfg = getEnvConfig();
        const schema = z.object({
          email: z.string().trim().email().max(160).optional(),
          password: z.string().min(1).max(128),
          totpCode: z.string().trim().max(24).optional(),
        });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Informe as credenciais de acesso administrativo.' });
          return;
        }

        const ctx = getDatabaseContext();
        const submittedEmail = parsed.data.email?.toLowerCase();

        // 1. Individual admin account login (preferred & auditable)
        if (submittedEmail) {
          const adminRow = await ctx.superadmin.findByEmail(submittedEmail);

          if (!adminRow || !adminRow.isActive) {
            logStructured({
              level: 'warn',
              category: 'superadmin',
              correlationId: req.correlationId,
              route: '/api/superadmin/login',
              method: 'POST',
              statusCode: 401,
              message: 'Tentativa de login superadmin com e-mail inexistente ou inativo',
              details: { email: submittedEmail },
              persist: true,
            });
            res.status(401).json({ error: 'Credenciais inválidas.' });
            return;
          }

          if (adminRow.lockedUntil && adminRow.lockedUntil.getTime() > Date.now()) {
            res.status(423).json({
              error: 'Conta administrativa temporariamente bloqueada por excesso de tentativas.',
            });
            return;
          }

          const passOk = await verifyPassword(parsed.data.password, adminRow.passwordHash);
          if (!passOk) {
            const nextAttempts = adminRow.failedAttempts + 1;
            const lockUntil =
              nextAttempts >= 5 ? new Date(Date.now() + 15 * 60 * 1000) : null;
            await ctx.superadmin.updateAccount(adminRow.id, {
              failedAttempts: nextAttempts,
              lockedUntil: lockUntil,
            });

            logStructured({
              level: 'warn',
              category: 'superadmin',
              correlationId: req.correlationId,
              message: `Senha incorreta para superadmin (${maskEmail(adminRow.email)})`,
              details: { attempts: nextAttempts, locked: Boolean(lockUntil) },
              persist: true,
            });
            res.status(401).json({ error: 'Credenciais inválidas.' });
            return;
          }

          // MFA check if enabled on this admin account
          if (adminRow.mfaEnabled) {
            const code = (parsed.data.totpCode || '').trim();
            if (!code) {
              res.status(200).json({
                mfaRequired: true,
                message: 'Informe o código MFA de 6 dígitos do aplicativo autenticador.',
              });
              return;
            }

            let mfaValid = false;
            let usedRecoveryIndex = -1;
            const plainSecret = adminRow.mfaSecretEnc
              ? decryptMfaSecret(adminRow.mfaSecretEnc, currentCfg.session.mfaEncryptionKey)
              : null;

            if (plainSecret && verifyTotpCode(plainSecret, code)) {
              mfaValid = true;
            } else {
              const codeHash = hashSensitiveToken(code.toUpperCase());
              usedRecoveryIndex = adminRow.mfaRecoveryHashesJson.findIndex((h) => h === codeHash);
              if (usedRecoveryIndex >= 0) {
                mfaValid = true;
              }
            }

            if (!mfaValid) {
              logStructured({
                level: 'warn',
                category: 'superadmin',
                correlationId: req.correlationId,
                message: `Código MFA inválido para ${maskEmail(adminRow.email)}`,
                persist: true,
              });
              res.status(401).json({ error: 'Código MFA inválido.' });
              return;
            }

            if (usedRecoveryIndex >= 0) {
              const nextHashes = adminRow.mfaRecoveryHashesJson.filter(
                (_, idx) => idx !== usedRecoveryIndex,
              );
              await ctx.superadmin.updateAccount(adminRow.id, {
                mfaRecoveryHashesJson: nextHashes,
              });
            }
          }

          await ctx.superadmin.updateAccount(adminRow.id, {
            failedAttempts: 0,
            lockedUntil: null,
            lastLoginAt: new Date(),
          });

          const session = await createPersistedSession({
            uid: `superadmin:${adminRow.id}`,
            adminAccountId: adminRow.id,
            kind: 'superadmin',
            tokenVersion: adminRow.tokenVersion,
            ttlSeconds: currentCfg.session.superadminTtlSeconds,
            req,
          });

          await ctx.audit.append({
            barbershopId: null,
            userId: null,
            actorName: adminRow.name,
            actorRole: adminRow.role,
            module: 'superadmin',
            action: 'superadmin.login_succeeded',
            entityType: 'admin_account',
            entityId: String(adminRow.id),
            reason: null,
            beforeJson: null,
            afterJson: { mfaUsed: adminRow.mfaEnabled },
            detailsJson: null,
            ipAddress: null,
            userAgent: null,
            isSandbox: false,
          });

          res.json({
            token: session.token,
            admin: {
              id: adminRow.id,
              email: adminRow.email,
              name: adminRow.name,
              role: adminRow.role,
              mfaEnabled: adminRow.mfaEnabled,
            },
          });
          return;
        }

        // 2. Env passcode or legacy hash fallback (tracked with persisted session + audit)
        const envPass = currentCfg.superadmin.passcode;
        let valid = false;
        if (envPass) {
          const a = Buffer.from(envPass);
          const b = Buffer.from(parsed.data.password);
          valid = a.length === b.length && crypto.timingSafeEqual(a, b);
        } else {
          const legacyHash = await ctx.platformConfig.getValue(SUPERADMIN_HASH_KEY);
          if (legacyHash) {
            valid = await verifyPassword(parsed.data.password, legacyHash);
          }
        }

        if (!valid) {
          logStructured({
            level: 'warn',
            category: 'superadmin',
            correlationId: req.correlationId,
            message: 'Falha de autenticação no console superadmin (chave mestra)',
            persist: true,
          });
          res.status(401).json({ error: 'Credenciais inválidas.' });
          return;
        }

        const session = await createPersistedSession({
          uid: 'superadmin:console',
          kind: 'superadmin',
          ttlSeconds: currentCfg.session.superadminTtlSeconds,
          req,
        });

        await ctx.audit.append({
          barbershopId: null,
          userId: null,
          actorName: 'Console Break-Glass',
          actorRole: 'superadmin',
          module: 'superadmin',
          action: 'superadmin.passcode_login',
          entityType: 'session',
          entityId: session.jti,
          reason: null,
          beforeJson: null,
          afterJson: null,
          detailsJson: null,
          ipAddress: null,
          userAgent: null,
          isSandbox: false,
        });

        res.json({ token: session.token });
      } catch (err) {
        logStructured({
          level: 'error',
          category: 'superadmin',
          correlationId: req.correlationId,
          message: 'Erro interno no login do superadmin',
          details: { error: err instanceof Error ? err.message : 'unknown' },
        });
        res.status(500).json({ error: 'Erro ao autenticar.' });
      }
    },
  );

  app.post('/api/superadmin/logout', requireSuperadmin, async (req: AuthRequest, res) => {
    try {
      if (req.sessionJti) {
        await revokeSessionByJti(req.sessionJti, 'superadmin_logout');
      }
      res.json({ ok: true });
    } catch {
      res.json({ ok: true });
    }
  });

  app.post(
    '/api/superadmin/sessions/revoke-all',
    requireSuperadmin,
    async (req: AuthRequest, res) => {
      try {
        if (!req.authAdmin) {
          if (req.sessionJti) await revokeSessionByJti(req.sessionJti, 'superadmin_revoke_all');
          res.json({ ok: true, revokedCount: 1 });
          return;
        }
        const ctx = getDatabaseContext();
        const revokedCount = await revokeAllAdminSessions(
          req.authAdmin.id,
          'superadmin_revoke_all',
        );
        await ctx.audit.append({
          barbershopId: null,
          userId: null,
          actorName: req.authAdmin.name,
          actorRole: req.authAdmin.role,
          module: 'superadmin',
          action: 'superadmin.sessions_revoked_all',
          entityType: 'admin_account',
          entityId: String(req.authAdmin.id),
          reason: null,
          beforeJson: null,
          afterJson: { revokedCount },
          detailsJson: null,
          ipAddress: null,
          userAgent: null,
          isSandbox: false,
        });
        res.json({ ok: true, revokedCount });
      } catch (err) {
        logStructured({
          level: 'error',
          category: 'superadmin',
          correlationId: req.correlationId,
          message: 'Erro ao revogar sessões administrativas',
          details: { error: err instanceof Error ? err.message : 'unknown' },
        });
        res.status(500).json({ error: 'Erro ao revogar sessões.' });
      }
    },
  );

  app.get('/api/superadmin/accounts', requireSuperadmin, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const list = await ctx.superadmin.listAccounts();

      res.json({
        currentAdmin: req.authAdmin ?? null,
        accounts: list.map((a) => ({
          id: a.id,
          email: a.email,
          name: a.name,
          role: a.role,
          mfaEnabled: a.mfaEnabled,
          isActive: a.isActive,
          lastLoginAt: a.lastLoginAt ? a.lastLoginAt.toISOString() : null,
          createdAt: a.createdAt.toISOString(),
        })),
      });
    } catch {
      res.status(500).json({ error: 'Erro ao listar contas administrativas.' });
    }
  });

  app.post('/api/superadmin/accounts', requireSuperadmin, async (req: AuthRequest, res) => {
    try {
      if (req.authAdmin && req.authAdmin.role !== 'global_admin') {
        res.status(403).json({ error: 'Apenas administradores globais podem criar contas.' });
        return;
      }
      const schema = z.object({
        name: z.string().trim().min(2).max(120),
        email: z.string().trim().email().max(160),
        password: z.string().min(8).max(128),
        role: z.enum(['global_admin', 'support_ops']).default('support_ops'),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success || !evaluatePasswordStrength(parsed.data.password).valid) {
        res.status(400).json({
          error: 'Dados inválidos ou senha abaixo dos requisitos mínimos de segurança.',
        });
        return;
      }

      const ctx = getDatabaseContext();
      const email = parsed.data.email.toLowerCase();
      const existing = await ctx.superadmin.findByEmail(email);
      if (existing) {
        res.status(409).json({ error: 'Já existe um administrador com este e-mail.' });
        return;
      }

      const passwordHash = await hashPassword(parsed.data.password);
      const created = await ctx.superadmin.createAccount({
        name: parsed.data.name,
        email,
        passwordHash,
        role: parsed.data.role,
        mfaEnabled: false,
        mfaSecretEnc: null,
        mfaRecoveryHashesJson: [],
        tokenVersion: 1,
        failedAttempts: 0,
        lockedUntil: null,
        isActive: true,
        lastLoginAt: null,
      });

      await ctx.audit.append({
        barbershopId: null,
        userId: null,
        actorName: req.authUser?.name || 'Superadmin',
        actorRole: req.authAdmin?.role || 'superadmin',
        module: 'superadmin',
        action: 'superadmin.account_created',
        entityType: 'admin_account',
        entityId: String(created.id),
        reason: null,
        beforeJson: null,
        afterJson: { email: maskEmail(created.email), role: created.role },
        detailsJson: null,
        ipAddress: null,
        userAgent: null,
        isSandbox: false,
      });

      res.status(201).json({
        account: {
          id: created.id,
          name: created.name,
          email: created.email,
          role: created.role,
          mfaEnabled: created.mfaEnabled,
          isActive: created.isActive,
          createdAt: created.createdAt.toISOString(),
        },
      });
    } catch {
      res.status(500).json({ error: 'Erro ao criar conta administrativa.' });
    }
  });

  app.post('/api/superadmin/mfa/setup', requireSuperadmin, async (req: AuthRequest, res) => {
    try {
      if (!req.authAdmin) {
        res.status(400).json({
          error: 'Entre com uma conta administrativa individual para ativar o MFA TOTP.',
        });
        return;
      }
      const ctx = getDatabaseContext();
      const currentCfg = getEnvConfig();
      const secret = generateTotpSecret();
      const encrypted = encryptMfaSecret(secret, currentCfg.session.mfaEncryptionKey);
      const otpauthUri = buildOtpAuthUri('IBarbear Admin', req.authAdmin.email, secret);
      const qrDataUrl = await QRCode.toDataURL(otpauthUri);

      await ctx.superadmin.updateAccount(req.authAdmin.id, {
        mfaSecretEnc: encrypted,
        mfaEnabled: false,
      });

      res.json({
        otpauthUri,
        qrDataUrl,
        manualSecret: secret,
      });
    } catch {
      res.status(500).json({ error: 'Erro ao iniciar configuração de MFA.' });
    }
  });

  app.post('/api/superadmin/mfa/verify', requireSuperadmin, async (req: AuthRequest, res) => {
    try {
      if (!req.authAdmin) {
        res.status(400).json({ error: 'Conta administrativa individual obrigatória.' });
        return;
      }
      const schema = z.object({ code: z.string().trim().regex(/^\d{6}$/) });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Informe o código de 6 dígitos.' });
        return;
      }

      const ctx = getDatabaseContext();
      const adminRow = await ctx.superadmin.findById(req.authAdmin.id);
      if (!adminRow?.mfaSecretEnc) {
        res.status(400).json({ error: 'Inicie a configuração do MFA antes de confirmar.' });
        return;
      }
      const currentCfg = getEnvConfig();
      const secret = decryptMfaSecret(adminRow.mfaSecretEnc, currentCfg.session.mfaEncryptionKey);
      if (!secret || !verifyTotpCode(secret, parsed.data.code)) {
        res.status(400).json({ error: 'Código TOTP incorreto ou expirado.' });
        return;
      }

      const recoveryCodes = generateRecoveryCodes(6);
      const recoveryHashes = recoveryCodes.map((c) => hashSensitiveToken(c));

      await ctx.superadmin.updateAccount(adminRow.id, {
        mfaEnabled: true,
        mfaRecoveryHashesJson: recoveryHashes,
      });

      await ctx.audit.append({
        barbershopId: null,
        userId: null,
        actorName: adminRow.name,
        actorRole: adminRow.role,
        module: 'superadmin',
        action: 'superadmin.mfa_enabled',
        entityType: 'admin_account',
        entityId: String(adminRow.id),
        reason: null,
        beforeJson: null,
        afterJson: null,
        detailsJson: null,
        ipAddress: null,
        userAgent: null,
        isSandbox: false,
      });

      res.json({ ok: true, mfaEnabled: true, recoveryCodes });
    } catch {
      res.status(500).json({ error: 'Erro ao confirmar MFA.' });
    }
  });

  // -------------------------------------------------------------------------
  // SUPERADMIN OBSERVABILITY & SYSTEM HEALTH (AUD-02 & LOGS)
  // -------------------------------------------------------------------------
  app.get('/api/superadmin/system-health', requireSuperadmin, async (_req, res) => {
    try {
      const currentCfg = getEnvConfig();
      const ctx = getDatabaseContext();
      const readiness = getEnvironmentReadiness(currentCfg);

      const firestoreHealth =
        !currentCfg.isProduction ? await checkFirestoreHealth(1500).catch(() => null) : null;

      const dbHealth =
        currentCfg.databaseProvider === 'firestore'
          ? {
              ok: Boolean(firestoreHealth?.ok),
              latencyMs: firestoreHealth?.latencyMs ?? 0,
              schemaOk: true,
              missingTables: [] as string[],
            }
          : await checkDatabaseHealth(3000);

      const metrics = await ctx.telemetry.getHealthMetrics24h();

      res.json({
        appVersion: currentCfg.appDisplayVersion,
        appEnv: currentCfg.appEnv,
        databaseProvider: currentCfg.databaseProvider,
        checkedAt: new Date().toISOString(),
        uptimeSeconds: Math.round(process.uptime()),
        database: {
          provider: currentCfg.databaseProvider,
          status: dbHealth.ok ? 'online' : 'offline',
          latencyMs: dbHealth.latencyMs,
          schemaOk: dbHealth.schemaOk,
          missingTables: dbHealth.missingTables,
        },
        firestore: firestoreHealth
          ? {
              mode: firestoreHealth.mode,
              ok: firestoreHealth.ok,
              latencyMs: firestoreHealth.latencyMs,
              quota: firestoreHealth.quota,
            }
          : null,
        integrations: {
          emailMode: readiness.features.transactionalEmailMode,
          smtpConfigured: currentCfg.email.smtpConfigured,
          mercadoPagoCheckout: readiness.features.mercadoPagoCheckout,
          mercadoPagoWebhookSecret: currentCfg.mercadoPago.webhookSecretConfigured,
          mercadoPagoCollectorCheck: currentCfg.mercadoPago.collectorIdConfigured,
          sessionSecretConfigured: currentCfg.session.secretConfigured,
          publicClaimBlocked: readiness.features.publicSuperadminClaimBlocked,
        },
        readiness,
        metrics: {
          errors24h: metrics.systemErrors24h + metrics.clientErrors24h,
          systemErrors24h: metrics.systemErrors24h,
          clientErrors24h: metrics.clientErrors24h,
          criticalLastHour: metrics.criticalLastHour,
          activeSessions: metrics.activeSessions,
          totalBarbershops: metrics.totalBarbershops,
        },
      });
    } catch {
      res.status(500).json({ error: 'Erro ao coletar diagnóstico do sistema.' });
    }
  });

  app.get('/api/superadmin/system-logs', requireSuperadmin, async (req, res) => {
    try {
      const level = typeof req.query['level'] === 'string' ? req.query['level'].trim() : '';
      const category =
        typeof req.query['category'] === 'string' ? req.query['category'].trim() : '';
      const search = typeof req.query['search'] === 'string' ? req.query['search'].trim() : '';
      const page = Math.max(1, Number(req.query['page'] || 1));
      const pageSize = Math.min(50, Math.max(10, Number(req.query['pageSize'] || 20)));

      const ctx = getDatabaseContext();
      const [logsResult, clientLogs, recentCritical] = await Promise.all([
        ctx.telemetry.listSystemLogs({
          level: level && level !== 'all' ? level : undefined,
          category: category && category !== 'all' ? category : undefined,
          search: search || undefined,
          page,
          pageSize,
        }),
        ctx.telemetry.listClientErrors(20),
        ctx.telemetry.listRecentAlerts(new Date(Date.now() - 24 * 60 * 60 * 1000), 8),
      ]);

      res.json({
        page,
        pageSize,
        total: logsResult.total,
        logs: logsResult.items.map((l) => ({
          ...l,
          createdAt: l.createdAt.toISOString(),
        })),
        clientErrors: clientLogs.map((c) => ({
          ...c,
          createdAt: c.createdAt.toISOString(),
        })),
        alerts: recentCritical.map((a) => ({
          id: a.id,
          level: a.level,
          category: a.category,
          message: a.message,
          route: a.route,
          createdAt: a.createdAt.toISOString(),
        })),
      });
    } catch {
      res.status(500).json({ error: 'Erro ao consultar logs do sistema.' });
    }
  });

  // -------------------------------------------------------------------------
  // FIRESTORE SPARK QUOTA TELEMETRY & PROJECTIONS (FASE 2 HOMOLOGAÇÃO)
  // -------------------------------------------------------------------------
  app.get('/api/superadmin/firestore/quota', requireSuperadmin, async (_req, res) => {
    try {
      const {
        detectFirebasePlanModel,
        OFFICIAL_FIREBASE_PROJECT_ID,
        OFFICIAL_FIRESTORE_DATABASE_ID,
        OFFICIAL_FIRESTORE_MODE,
        OFFICIAL_FIRESTORE_REGION,
      } = await import('../database/providers/firestore/connection.ts');
      const currentCfg = getEnvConfig();
      const driver = getHomologFirestoreDriver();
      const quota = driver.quota.getReport();
      const projections = driver.quota.projectSparkUsage([1, 5, 10, 15, 20, 25, 30, 50, 100]);
      const detected = detectFirebasePlanModel();
      const effectiveProjectId = currentCfg.firebase.projectId || OFFICIAL_FIREBASE_PROJECT_ID;
      const effectiveDatabaseId = currentCfg.firebase.databaseId || OFFICIAL_FIRESTORE_DATABASE_ID;
      const effectiveRegion =
        currentCfg.firebase.region ||
        (effectiveProjectId === OFFICIAL_FIREBASE_PROJECT_ID
          ? OFFICIAL_FIRESTORE_REGION
          : 'southamerica-east1');

      res.json({
        provider: currentCfg.databaseProvider,
        mode: driver.mode,
        firebaseProjectId: effectiveProjectId,
        databaseId: effectiveDatabaseId,
        region: effectiveRegion,
        edition: detected.edition,
        databaseMode: OFFICIAL_FIRESTORE_MODE,
        quotaModel: detected.quotaLabel,
        detectedPlan: detected.detectedPlan,
        usesEmulator: currentCfg.firebase.usesEmulator,
        quota,
        projections,
      });
    } catch {
      res.status(500).json({ error: 'Erro ao coletar métricas de cota Firestore.' });
    }
  });

  app.post('/api/superadmin/firestore/quota/reset', requireSuperadmin, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const driver = getHomologFirestoreDriver();
      driver.quota.reset();
      await ctx.audit.append({
        barbershopId: null,
        userId: null,
        actorName: req.authUser?.name || 'Superadmin',
        actorRole: req.authAdmin?.role || 'superadmin',
        module: 'superadmin',
        action: 'superadmin.firestore_quota_reset',
        entityType: 'system',
        entityId: 'firestore_quota',
        reason: null,
        beforeJson: null,
        afterJson: { resetAt: new Date().toISOString() },
        detailsJson: null,
        ipAddress: null,
        userAgent: null,
        isSandbox: false,
      });
      res.json({ ok: true, quota: driver.quota.getReport() });
    } catch {
      res.status(500).json({ error: 'Erro ao zerar contadores de cota Firestore.' });
    }
  });
}
