import crypto from 'node:crypto';
import type { Express } from 'express';
import QRCode from 'qrcode';
import { and, desc, eq, gte, ilike, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { checkDatabaseHealth, db } from '../db/index.ts';
import {
  adminAccounts,
  auditLogs,
  barbershops,
  clientErrorLogs,
  platformConfig,
  systemLogs,
  userSessions,
} from '../db/schema.ts';
import { getEnvConfig, getEnvironmentReadiness } from '../config/env.ts';
import { checkFirestoreHealth } from '../database/providers/firestore/client.ts';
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
      const [adminsCountRow, legacyRow] = await Promise.all([
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(adminAccounts)
          .where(eq(adminAccounts.isActive, true)),
        db
          .select({ id: platformConfig.id })
          .from(platformConfig)
          .where(eq(platformConfig.key, SUPERADMIN_HASH_KEY))
          .limit(1),
      ]);

      const hasIndividualAdmins = (adminsCountRow[0]?.count ?? 0) > 0;
      const viaEnv = currentCfg.superadmin.passcodeConfigured;
      const configured = hasIndividualAdmins || viaEnv || legacyRow.length > 0;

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

        const existingAdmins = await db
          .select({ id: adminAccounts.id })
          .from(adminAccounts)
          .limit(1);
        const existingLegacy = await db
          .select({ id: platformConfig.id })
          .from(platformConfig)
          .where(eq(platformConfig.key, SUPERADMIN_HASH_KEY))
          .limit(1);

        if (existingAdmins.length > 0 || existingLegacy.length > 0) {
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

        const [createdAdmin] = await db
          .insert(adminAccounts)
          .values({
            email,
            name: parsed.data.name,
            passwordHash,
            role: 'global_admin',
            mfaEnabled: false,
            isActive: true,
          })
          .returning();

        const session = await createPersistedSession({
          uid: `superadmin:${createdAdmin.id}`,
          adminAccountId: createdAdmin.id,
          kind: 'superadmin',
          tokenVersion: createdAdmin.tokenVersion,
          ttlSeconds: currentCfg.session.superadminTtlSeconds,
          req,
        });

        await db.insert(auditLogs).values({
          actorName: createdAdmin.name,
          actorRole: createdAdmin.role,
          module: 'superadmin',
          action: 'superadmin.account_claimed_nonprod',
          entityType: 'admin_account',
          entityId: String(createdAdmin.id),
          afterJson: { email: maskEmail(createdAdmin.email), role: createdAdmin.role },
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

        const submittedEmail = parsed.data.email?.toLowerCase();

        // 1. Individual admin account login (preferred & auditable)
        if (submittedEmail) {
          const [adminRow] = await db
            .select()
            .from(adminAccounts)
            .where(eq(adminAccounts.email, submittedEmail))
            .limit(1);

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
            await db
              .update(adminAccounts)
              .set({
                failedAttempts: nextAttempts,
                lockedUntil: lockUntil,
                updatedAt: new Date(),
              })
              .where(eq(adminAccounts.id, adminRow.id));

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
              await db
                .update(adminAccounts)
                .set({ mfaRecoveryHashesJson: nextHashes, updatedAt: new Date() })
                .where(eq(adminAccounts.id, adminRow.id));
            }
          }

          await db
            .update(adminAccounts)
            .set({
              failedAttempts: 0,
              lockedUntil: null,
              lastLoginAt: new Date(),
              updatedAt: new Date(),
            })
            .where(eq(adminAccounts.id, adminRow.id));

          const session = await createPersistedSession({
            uid: `superadmin:${adminRow.id}`,
            adminAccountId: adminRow.id,
            kind: 'superadmin',
            tokenVersion: adminRow.tokenVersion,
            ttlSeconds: currentCfg.session.superadminTtlSeconds,
            req,
          });

          await db.insert(auditLogs).values({
            actorName: adminRow.name,
            actorRole: adminRow.role,
            module: 'superadmin',
            action: 'superadmin.login_succeeded',
            entityType: 'admin_account',
            entityId: String(adminRow.id),
            afterJson: { mfaUsed: adminRow.mfaEnabled },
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
          const [row] = await db
            .select()
            .from(platformConfig)
            .where(eq(platformConfig.key, SUPERADMIN_HASH_KEY))
            .limit(1);
          if (row) {
            valid = await verifyPassword(parsed.data.password, row.value);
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

        await db.insert(auditLogs).values({
          actorName: 'Console Break-Glass',
          actorRole: 'superadmin',
          module: 'superadmin',
          action: 'superadmin.passcode_login',
          entityType: 'session',
          entityId: session.jti,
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
        const revokedCount = await revokeAllAdminSessions(
          req.authAdmin.id,
          'superadmin_revoke_all',
        );
        await db.insert(auditLogs).values({
          actorName: req.authAdmin.name,
          actorRole: req.authAdmin.role,
          module: 'superadmin',
          action: 'superadmin.sessions_revoked_all',
          entityType: 'admin_account',
          entityId: String(req.authAdmin.id),
          afterJson: { revokedCount },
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
      const list = await db
        .select({
          id: adminAccounts.id,
          email: adminAccounts.email,
          name: adminAccounts.name,
          role: adminAccounts.role,
          mfaEnabled: adminAccounts.mfaEnabled,
          isActive: adminAccounts.isActive,
          lastLoginAt: adminAccounts.lastLoginAt,
          createdAt: adminAccounts.createdAt,
        })
        .from(adminAccounts)
        .orderBy(adminAccounts.id);

      res.json({
        currentAdmin: req.authAdmin ?? null,
        accounts: list.map((a) => ({
          ...a,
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

      const email = parsed.data.email.toLowerCase();
      const [existing] = await db
        .select({ id: adminAccounts.id })
        .from(adminAccounts)
        .where(eq(adminAccounts.email, email))
        .limit(1);
      if (existing) {
        res.status(409).json({ error: 'Já existe um administrador com este e-mail.' });
        return;
      }

      const passwordHash = await hashPassword(parsed.data.password);
      const [created] = await db
        .insert(adminAccounts)
        .values({
          name: parsed.data.name,
          email,
          passwordHash,
          role: parsed.data.role,
          mfaEnabled: false,
          isActive: true,
        })
        .returning();

      await db.insert(auditLogs).values({
        actorName: req.authUser?.name || 'Superadmin',
        actorRole: req.authAdmin?.role || 'superadmin',
        module: 'superadmin',
        action: 'superadmin.account_created',
        entityType: 'admin_account',
        entityId: String(created.id),
        afterJson: { email: maskEmail(created.email), role: created.role },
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
      const currentCfg = getEnvConfig();
      const secret = generateTotpSecret();
      const encrypted = encryptMfaSecret(secret, currentCfg.session.mfaEncryptionKey);
      const otpauthUri = buildOtpAuthUri('IBarbear Admin', req.authAdmin.email, secret);
      const qrDataUrl = await QRCode.toDataURL(otpauthUri);

      await db
        .update(adminAccounts)
        .set({ mfaSecretEnc: encrypted, mfaEnabled: false, updatedAt: new Date() })
        .where(eq(adminAccounts.id, req.authAdmin.id));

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

      const [adminRow] = await db
        .select()
        .from(adminAccounts)
        .where(eq(adminAccounts.id, req.authAdmin.id))
        .limit(1);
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

      await db
        .update(adminAccounts)
        .set({
          mfaEnabled: true,
          mfaRecoveryHashesJson: recoveryHashes,
          updatedAt: new Date(),
        })
        .where(eq(adminAccounts.id, adminRow.id));

      await db.insert(auditLogs).values({
        actorName: adminRow.name,
        actorRole: adminRow.role,
        module: 'superadmin',
        action: 'superadmin.mfa_enabled',
        entityType: 'admin_account',
        entityId: String(adminRow.id),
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
      const dbHealth = await checkDatabaseHealth(3000);
      const readiness = getEnvironmentReadiness(currentCfg);
      const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const since1h = new Date(Date.now() - 60 * 60 * 1000);

      const [sysErr24h, clientErr24h, critical1h, activeSessionsRow, shopCountRow] =
        await Promise.all([
          db
            .select({ count: sql<number>`count(*)::int` })
            .from(systemLogs)
            .where(
              and(
                gte(systemLogs.createdAt, since24h),
                or(eq(systemLogs.level, 'error'), eq(systemLogs.level, 'critical')),
              ),
            ),
          db
            .select({ count: sql<number>`count(*)::int` })
            .from(clientErrorLogs)
            .where(gte(clientErrorLogs.createdAt, since24h)),
          db
            .select({ count: sql<number>`count(*)::int` })
            .from(systemLogs)
            .where(and(gte(systemLogs.createdAt, since1h), eq(systemLogs.level, 'critical'))),
          db
            .select({ count: sql<number>`count(*)::int` })
            .from(userSessions)
            .where(and(isNull(userSessions.revokedAt), gte(userSessions.expiresAt, new Date()))),
          db.select({ count: sql<number>`count(*)::int` }).from(barbershops),
        ]);

      const firestoreHealth =
        !currentCfg.isProduction ? await checkFirestoreHealth(1500).catch(() => null) : null;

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
          errors24h: (sysErr24h[0]?.count ?? 0) + (clientErr24h[0]?.count ?? 0),
          systemErrors24h: sysErr24h[0]?.count ?? 0,
          clientErrors24h: clientErr24h[0]?.count ?? 0,
          criticalLastHour: critical1h[0]?.count ?? 0,
          activeSessions: activeSessionsRow[0]?.count ?? 0,
          totalBarbershops: shopCountRow[0]?.count ?? 0,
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
      const offset = (page - 1) * pageSize;

      const conditions = [];
      if (level && level !== 'all') conditions.push(eq(systemLogs.level, level));
      if (category && category !== 'all') conditions.push(eq(systemLogs.category, category));
      if (search) {
        const pattern = `%${search}%`;
        conditions.push(
          or(
            ilike(systemLogs.message, pattern),
            ilike(systemLogs.route, pattern),
            ilike(systemLogs.correlationId, pattern),
          ),
        );
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      const [logs, totalRow, clientLogs, recentCritical] = await Promise.all([
        db
          .select()
          .from(systemLogs)
          .where(whereClause)
          .orderBy(desc(systemLogs.createdAt))
          .limit(pageSize)
          .offset(offset),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(systemLogs)
          .where(whereClause),
        db
          .select()
          .from(clientErrorLogs)
          .orderBy(desc(clientErrorLogs.createdAt))
          .limit(20),
        db
          .select()
          .from(systemLogs)
          .where(
            and(
              gte(systemLogs.createdAt, new Date(Date.now() - 24 * 60 * 60 * 1000)),
              or(eq(systemLogs.level, 'critical'), eq(systemLogs.level, 'error')),
            ),
          )
          .orderBy(desc(systemLogs.createdAt))
          .limit(8),
      ]);

      res.json({
        page,
        pageSize,
        total: totalRow[0]?.count ?? 0,
        logs: logs.map((l) => ({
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
}
