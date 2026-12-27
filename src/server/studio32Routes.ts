import crypto from 'node:crypto';
import type { Express, RequestHandler, Response } from 'express';
import { z } from 'zod';
import { DEFAULT_WEEKLY_SCHEDULE } from '../database/shared/constants.ts';
import {
  createPersistedSession,
  setSessionCookie,
  type AuthRequest,
} from '../middleware/auth.ts';
import { getDatabaseContext } from '../database/repositories/factory.ts';
import type { BarbershopEntity } from '../database/interfaces/repositories.ts';
import {
  ensureDefaultExpenseCategoriesOp,
  fetchEntriesWithCategoriesOp,
  fetchFullOrdersOp,
  gatherIntegrityInputsOp,
  listCashRegistersOp,
  resetSandboxOp,
  seedSandboxOp,
  type SandboxPreset,
} from '../database/services/erpOperations.ts';
import { runAll40IntegrityChecks } from '../utils/integrityChecks.ts';
import {
  classifyProductStockAlert,
  comparePeriodMetrics,
  computeUnifiedKpis,
  currentMonthRange,
  resolveFinanceConfig,
  validateCashTender,
  validateDiscountRule,
} from '../utils/erpFinance.ts';
import { computeVerifiableInsights } from '../utils/verifiableIntelligence.ts';
import { addDays, DEFAULT_TIMEZONE, getTodayKeyInZone, slugify } from '../utils/scheduling.ts';
import { resolveCallerRoleAndPerms, type FinanceRouteDeps } from './financeRoutes.ts';
import type {
  Appointment as AppointmentType,
  IntegrityCheckResult,
  PaymentMethod,
} from '../types/index.ts';

export interface Studio32RouteDeps extends FinanceRouteDeps {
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
  requireAuth: RequestHandler;
  resolveTenant: (req: AuthRequest, res: Response, enforceActive?: boolean) => Promise<BarbershopEntity | null>;
}

export function registerStudio32Routes(app: Express, deps: Studio32RouteDeps) {
  const { requireAuth, resolveTenant, recordAudit, loadWorkspace } = deps;

  // -------------------------------------------------------------------------
  // CENTRAL DE AUDITORIA (IMUTÁVEL — SEM ROTAS DELETE/PATCH)
  // -------------------------------------------------------------------------
  app.get('/api/audit-center', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const { permissions } = await resolveCallerRoleAndPerms(req, shop);
      if (!permissions.viewAuditCenter) {
        res.status(403).json({ error: 'Sem permissão para acessar a Central de Auditoria.' });
        return;
      }

      const startDate = typeof req.query['startDate'] === 'string' ? req.query['startDate'].trim() : '';
      const endDate = typeof req.query['endDate'] === 'string' ? req.query['endDate'].trim() : '';
      const moduleFilter = typeof req.query['module'] === 'string' ? req.query['module'].trim() : '';
      const entityType = typeof req.query['entityType'] === 'string' ? req.query['entityType'].trim() : '';
      const action = typeof req.query['action'] === 'string' ? req.query['action'].trim().toLowerCase() : '';
      const search = typeof req.query['search'] === 'string' ? req.query['search'].trim().toLowerCase() : '';
      const userIdFilter = req.query['userId'] ? Number(req.query['userId']) : null;
      const limit = Math.min(200, Math.max(10, Number(req.query['limit'] || 80)));

      const ctx = getDatabaseContext();
      const rawRows = await ctx.audit.listByShop(shop.id, {
        module: moduleFilter || undefined,
        entityType: entityType || undefined,
        startDate: /^\d{4}-\d{2}-\d{2}$/.test(startDate) ? startDate : undefined,
        endDate: /^\d{4}-\d{2}-\d{2}$/.test(endDate) ? endDate : undefined,
        limit: Math.max(limit * 3, 250),
      });

      const rows = rawRows
        .filter((l) => {
          if (action && !l.action.toLowerCase().includes(action)) return false;
          if (userIdFilter && Number.isFinite(userIdFilter) && l.userId !== userIdFilter) return false;
          if (search) {
            const haystack = [l.action, l.entityType, l.entityId ?? '', l.actorName, l.reason ?? '']
              .join(' ')
              .toLowerCase();
            if (!haystack.includes(search)) return false;
          }
          return true;
        })
        .slice(0, limit);

      res.json({
        logs: rows.map((l) => ({
          id: l.id,
          barbershopId: l.barbershopId,
          userId: l.userId,
          actorName: l.actorName,
          actorRole: l.actorRole,
          module: l.module,
          action: l.action,
          entityType: l.entityType,
          entityId: l.entityId,
          reason: l.reason,
          beforeJson: l.beforeJson ?? null,
          afterJson: l.afterJson ?? null,
          detailsJson: l.detailsJson ?? null,
          ipAddress: l.ipAddress,
          userAgent: l.userAgent,
          isSandbox: l.isSandbox,
          createdAt: l.createdAt.toISOString(),
        })),
        immutable: true,
        isSandbox: Boolean(shop.isSandbox),
      });
    } catch (err) {
      console.error('Audit center query failed:', err);
      res.status(500).json({ error: 'Erro ao consultar Central de Auditoria.' });
    }
  });

  // -------------------------------------------------------------------------
  // CENTRAL DE INTEGRIDADE FINANCEIRA (40 VERIFICAÇÕES REAIS)
  // -------------------------------------------------------------------------
  app.get('/api/finance/integrity', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const { permissions, role, config } = await resolveCallerRoleAndPerms(req, shop);
      if (!permissions.runIntegrityChecks) {
        res.status(403).json({ error: 'Sem permissão para executar verificações de integridade.' });
        return;
      }

      const ctx = getDatabaseContext();
      const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE);
      const monthDef = currentMonthRange(todayKey);

      const { dataset, fullOrders, entries, appointments: serializedAppts } = await gatherIntegrityInputsOp(
        ctx,
        shop.id,
        todayKey,
        config,
      );

      const unifiedKpis = computeUnifiedKpis({
        orders: fullOrders,
        appointments: serializedAppts.map((a) => ({
          ...a,
          clientEmail: a.clientEmail ?? null,
          paymentMethod: a.paymentMethod as AppointmentType['paymentMethod'],
          paymentStatus: (a.paymentStatus || 'unpaid') as AppointmentType['paymentStatus'],
          status: a.status as AppointmentType['status'],
        })),
        entries,
        startDate: monthDef.start,
        endDate: monthDef.end,
      });

      const report = runAll40IntegrityChecks({
        ...dataset,
        kpisCheck:
          unifiedKpis.completedSalesCount > 0 || unifiedKpis.completedAppointmentsCount > 0
            ? {
                dashboardAvgTicketCents: unifiedKpis.avgSaleTicketCents,
                financeAvgTicketCents: unifiedKpis.avgSaleTicketCents,
                dashboardGrossCents: unifiedKpis.grossRevenueCents,
                financeGrossCents: unifiedKpis.grossRevenueCents,
              }
            : null,
      });

      const persist = req.query['persist'] !== 'false';
      let savedId: number | null = null;
      let createdAt = new Date().toISOString();
      if (persist) {
        const saved = await ctx.integrity.saveReport({
          barbershopId: shop.id,
          runByUserId: req.authUser?.id && req.authUser.id > 0 ? req.authUser.id : null,
          runByName: req.authUser?.name ?? 'Operador',
          overallStatus:
            report.overallStatus === 'critical'
              ? 'critical'
              : report.overallStatus === 'ok'
                ? 'ok'
                : 'warning',
          okCount: report.okCount,
          warningCount: report.warningCount,
          criticalCount: report.criticalCount,
          checksJson: report.checks,
        });
        savedId = saved.id;
        createdAt = saved.createdAt.toISOString();

        await recordAudit({
          barbershopId: shop.id,
          userId: req.authUser?.id,
          actorName: req.authUser?.name,
          actorRole: role,
          module: 'integridade',
          action: 'finance.integrity_checked',
          entityType: 'integrity_report',
          entityId: saved.id,
          afterJson: {
            overallStatus: report.overallStatus,
            okCount: report.okCount,
            warningCount: report.warningCount,
            criticalCount: report.criticalCount,
            unverifiableCount: report.unverifiableCount,
          },
          isSandbox: Boolean(shop.isSandbox),
        });
      }

      res.json({
        id: savedId,
        barbershopId: shop.id,
        runByName: req.authUser?.name ?? 'Operador',
        overallStatus: report.overallStatus,
        okCount: report.okCount,
        warningCount: report.warningCount,
        criticalCount: report.criticalCount,
        unverifiableCount: report.unverifiableCount,
        checks: report.checks,
        totalChecks: report.checks.length,
        createdAt,
      });
    } catch (err) {
      console.error('Integrity checks failed:', err);
      res.status(500).json({ error: 'Erro ao executar verificações de integridade.' });
    }
  });

  app.get('/api/finance/integrity/history', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const { permissions } = await resolveCallerRoleAndPerms(req, shop);
      if (!permissions.runIntegrityChecks) {
        res.status(403).json({ error: 'Sem permissão para consultar histórico de integridade.' });
        return;
      }

      const ctx = getDatabaseContext();
      const rows = await ctx.integrity.listReports(shop.id, 20);

      res.json({
        reports: rows.map((r) => {
          const checks = (r.checksJson as IntegrityCheckResult[]) ?? [];
          return {
            id: r.id,
            barbershopId: r.barbershopId,
            runByUserId: r.runByUserId,
            runByName: r.runByName,
            overallStatus: r.overallStatus,
            okCount: r.okCount,
            warningCount: r.warningCount,
            criticalCount: r.criticalCount,
            unverifiableCount: checks.filter((c) => c.severity === 'unverifiable').length,
            checks,
            createdAt: r.createdAt.toISOString(),
          };
        }),
      });
    } catch (err) {
      console.error('Integrity history failed:', err);
      res.status(500).json({ error: 'Erro ao carregar histórico de integridade.' });
    }
  });

  // -------------------------------------------------------------------------
  // INTELIGÊNCIA ARTIFICIAL BASEADA EM DADOS VERIFICÁVEIS
  // -------------------------------------------------------------------------
  app.get('/api/finance/intelligence', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const { permissions } = await resolveCallerRoleAndPerms(req, shop);
      if (!permissions.viewVerifiableAi) {
        res.status(403).json({ error: 'Sem permissão para acessar Inteligência Verificável.' });
        return;
      }

      const ctx = getDatabaseContext();
      const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE);
      const [ordersList, entriesList, apptPage, prodList, regList] = await Promise.all([
        fetchFullOrdersOp(ctx, shop.id),
        fetchEntriesWithCategoriesOp(ctx, shop.id),
        ctx.appointments.listByShop(shop.id, { limit: 1000 }),
        ctx.products.listByShop(shop.id),
        listCashRegistersOp(ctx, shop.id),
      ]);

      const result = computeVerifiableInsights({
        todayKey,
        orders: ordersList,
        entries: entriesList,
        appointments: apptPage.items.map((a) => ({
          ...a,
          paymentMethod: a.paymentMethod as PaymentMethod,
          paymentStatus: a.paymentStatus as AppointmentType['paymentStatus'],
          status: a.status as AppointmentType['status'],
          source: (a.source === 'admin' ? 'admin' : 'public') as 'admin' | 'public',
          effectiveCompletedAt: a.effectiveCompletedAt ? a.effectiveCompletedAt.toISOString() : null,
          createdAt: a.createdAt.toISOString(),
        })),
        products: prodList.map((p) => ({ ...p, createdAt: p.createdAt.toISOString() })),
        cashRegisters: regList,
      });

      res.json(result);
    } catch (err) {
      console.error('Verifiable intelligence failed:', err);
      res.status(500).json({ error: 'Erro ao calcular inteligência verificável.' });
    }
  });

  // -------------------------------------------------------------------------
  // AMBIENTE SANDBOX ISOLADO + GERADOR DE DADOS DE HOMOLOGAÇÃO
  // -------------------------------------------------------------------------
  app.get('/api/sandbox/status', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;

      const ctx = getDatabaseContext();
      const parentShopId = shop.isSandbox ? shop.sandboxParentShopId ?? null : shop.id;
      const sandboxShop = shop.isSandbox
        ? shop
        : await ctx.barbershops.findSandboxByParent(req.authUser!.id, shop.id);

      let counts: Record<string, number> | undefined;
      if (sandboxShop) {
        const [profs, svcs, prods, clsPage, apptsPage, ordsPage, regs, ents] = await Promise.all([
          ctx.professionals.listByShop(sandboxShop.id),
          ctx.services.listByShop(sandboxShop.id),
          ctx.products.listByShop(sandboxShop.id),
          ctx.clients.listByShop(sandboxShop.id, { limit: 1000 }),
          ctx.appointments.listByShop(sandboxShop.id, { limit: 1000 }),
          ctx.orders.listByShop(sandboxShop.id, { limit: 1000 }),
          listCashRegistersOp(ctx, sandboxShop.id),
          ctx.financial.listEntries(sandboxShop.id),
        ]);
        counts = {
          professionals: profs.length,
          services: svcs.length,
          products: prods.length,
          clients: clsPage.items.length,
          appointments: apptsPage.items.length,
          orders: ordsPage.items.length,
          cashRegisters: regs.length,
          financialEntries: ents.length,
        };
      }

      res.json({
        isSandbox: Boolean(shop.isSandbox),
        parentShopId,
        hasSandboxShop: Boolean(sandboxShop),
        sandboxShopId: sandboxShop?.id ?? null,
        sandboxSlug: sandboxShop?.slug ?? null,
        sandboxLastResetAt: sandboxShop?.sandboxLastResetAt ? sandboxShop.sandboxLastResetAt.toISOString() : null,
        counts,
      });
    } catch (err) {
      console.error('Sandbox status failed:', err);
      res.status(500).json({ error: 'Erro ao consultar status do Sandbox.' });
    }
  });

  app.post('/api/sandbox/enter', requireAuth, async (req: AuthRequest, res) => {
    try {
      const user = req.authUser!;
      if (user.id <= 0) {
        res.status(400).json({ error: 'Superadmin não possui Sandbox operacional.' });
        return;
      }
      const currentShop = await resolveTenant(req, res, false);
      if (!currentShop) return;
      const { permissions } = await resolveCallerRoleAndPerms(req, currentShop);
      if (!permissions.manageSandbox) {
        res.status(403).json({ error: 'Sem permissão para acessar o ambiente Sandbox.' });
        return;
      }

      const ctx = getDatabaseContext();
      const prodShopId = currentShop.isSandbox ? currentShop.sandboxParentShopId || currentShop.id : currentShop.id;
      let sandboxShop = await ctx.barbershops.findSandboxByParent(user.id, prodShopId);

      if (!sandboxShop) {
        const slugBase = slugify(`sandbox-${currentShop.slug}-${crypto.randomBytes(2).toString('hex')}`);
        sandboxShop = await ctx.barbershops.create({
          ownerId: user.id,
          name: `${currentShop.name} (Sandbox)`,
          slug: slugBase,
          description: 'Ambiente isolado para homologação e testes — sem cobranças reais.',
          email: currentShop.email,
          phone: currentShop.phone ?? '',
          address: currentShop.address ?? '',
          city: currentShop.city ?? '',
          state: currentShop.state ?? '',
          instagram: currentShop.instagram ?? '',
          logoUrl: currentShop.logoUrl ?? null,
          coverUrl: currentShop.coverUrl ?? null,
          galleryJson: currentShop.galleryJson ?? [],
          accentColor: currentShop.accentColor ?? '#D4AF37',
          themeStyle: currentShop.themeStyle ?? 'minimal',
          whatsapp: currentShop.whatsapp ?? '',
          showProducts: currentShop.showProducts ?? true,
          timezone: currentShop.timezone ?? DEFAULT_TIMEZONE,
          businessHoursJson: currentShop.businessHoursJson || DEFAULT_WEEKLY_SCHEDULE,
          financeConfigJson: currentShop.financeConfigJson ?? null,
          crmConfigJson: currentShop.crmConfigJson ?? null,
          plan: currentShop.plan,
          subscriptionStatus: 'active',
          subscriptionExpiresAt: new Date(Date.now() + 365 * 86400000),
          mpPreapprovalId: null,
          onboardingStep: 5,
          onboardingCompleted: true,
          isDemo: true,
          isSandbox: true,
          sandboxParentShopId: prodShopId,
          sandboxLastResetAt: null,
          isPublished: false,
        });
        await ensureDefaultExpenseCategoriesOp(ctx, sandboxShop.id);
      }

      const session = await createPersistedSession({
        userId: user.id,
        uid: user.uid,
        kind: 'user',
        tokenVersion: user.tokenVersion ?? 1,
        activeShopId: sandboxShop.id,
        req,
      });
      setSessionCookie(req, res, session.token);
      const workspace = await loadWorkspace(user, sandboxShop.id);

      await recordAudit({
        barbershopId: sandboxShop.id,
        userId: user.id,
        actorName: user.name,
        actorRole: 'owner',
        module: 'sandbox',
        action: 'sandbox.entered',
        entityType: 'barbershop',
        entityId: sandboxShop.id,
        isSandbox: true,
        afterJson: { parentShopId: prodShopId },
      });

      res.json({ token: session.token, workspace, sandboxShopId: sandboxShop.id });
    } catch (err) {
      console.error('Enter sandbox failed:', err);
      res.status(500).json({ error: 'Erro ao iniciar ambiente Sandbox.' });
    }
  });

  app.post('/api/sandbox/exit', requireAuth, async (req: AuthRequest, res) => {
    try {
      const user = req.authUser!;
      const ctx = getDatabaseContext();
      const userShops = await ctx.barbershops.findByOwner(user.id);
      const prodShop = userShops.filter((s) => !s.isSandbox).sort((a, b) => a.id - b.id)[0];
      if (!prodShop) {
        res.status(404).json({ error: 'Loja de produção não encontrada.' });
        return;
      }
      const session = await createPersistedSession({
        userId: user.id,
        uid: user.uid,
        kind: 'user',
        tokenVersion: user.tokenVersion ?? 1,
        activeShopId: prodShop.id,
        req,
      });
      setSessionCookie(req, res, session.token);
      const workspace = await loadWorkspace(user, prodShop.id);
      res.json({ token: session.token, workspace, productionShopId: prodShop.id });
    } catch (err) {
      console.error('Exit sandbox failed:', err);
      res.status(500).json({ error: 'Erro ao retornar à produção.' });
    }
  });

  app.post('/api/sandbox/seed', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      // CRITICAL GUARD: NEVER allow seeding into a non-sandbox production barbershop
      if (!shop.isSandbox) {
        res.status(403).json({
          error: 'Ação bloqueada: o gerador de dados de homologação só é permitido no ambiente Sandbox isolado.',
        });
        return;
      }
      const { permissions } = await resolveCallerRoleAndPerms(req, shop);
      if (!permissions.manageSandbox) {
        res.status(403).json({ error: 'Sem permissão para gerar dados no Sandbox.' });
        return;
      }

      const schema = z.object({
        preset: z
          .enum([
            'compact',
            'full',
            'normal',
            'critical_stock',
            'high_demand',
            'low_demand',
            'delinquency',
            'multi_pro',
            'history_90d',
            'standard',
            'divergence',
            'full_homologation',
          ])
          .optional()
          .default('full'),
      });
      const parsed = schema.safeParse(req.body || {});
      const preset: SandboxPreset = parsed.success ? parsed.data.preset : 'full';
      const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE);
      const ctx = getDatabaseContext();

      const seededSummary = await seedSandboxOp(ctx, {
        shop,
        userId: req.authUser?.id ?? null,
        userName: req.authUser?.name ?? 'Sandbox',
        preset,
        days: preset === 'history_90d' ? 90 : 15,
        todayKey,
      });

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        actorName: req.authUser?.name,
        actorRole: 'owner',
        module: 'sandbox',
        action: 'sandbox.seeded',
        entityType: 'barbershop',
        entityId: shop.id,
        afterJson: { preset, ...seededSummary },
        isSandbox: true,
      });

      res.status(201).json({ ok: true, preset, created: seededSummary });
    } catch (err) {
      console.error('Sandbox seed failed:', err);
      res.status(500).json({ error: 'Erro ao gerar dados de homologação no Sandbox.' });
    }
  });

  app.post('/api/sandbox/reset', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      // CRITICAL GUARD: NEVER allow resetting a non-sandbox production barbershop
      if (!shop.isSandbox) {
        res.status(403).json({
          error: 'Ação bloqueada: reset total só é permitido no ambiente Sandbox isolado.',
        });
        return;
      }
      const { permissions } = await resolveCallerRoleAndPerms(req, shop);
      if (!permissions.manageSandbox) {
        res.status(403).json({ error: 'Sem permissão para resetar o Sandbox.' });
        return;
      }

      const ctx = getDatabaseContext();
      await resetSandboxOp(ctx, shop.id);

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        actorName: req.authUser?.name,
        actorRole: 'owner',
        module: 'sandbox',
        action: 'sandbox.reset',
        entityType: 'barbershop',
        entityId: shop.id,
        isSandbox: true,
      });

      res.json({ ok: true, resetAt: new Date().toISOString() });
    } catch (err) {
      console.error('Sandbox reset failed:', err);
      res.status(500).json({ error: 'Erro ao resetar ambiente Sandbox.' });
    }
  });

  // Controlled regression suite inside isolated Sandbox (strictly blocked outside Sandbox)
  app.post('/api/sandbox/run-regression', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      if (!shop.isSandbox) {
        res.status(403).json({
          error: 'Execução de suíte de regressão controlada permitida exclusivamente no ambiente Sandbox.',
        });
        return;
      }
      const { role, permissions, config } = await resolveCallerRoleAndPerms(req, shop);
      if (!permissions.manageSandbox) {
        res.status(403).json({ error: 'Sem permissão para executar regressões no Sandbox.' });
        return;
      }

      const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE);
      const scenarios: Array<{ code: string; name: string; passed: boolean; evidence: string }> = [];

      // Scenario A: Total 9600 / Received 1000 -> must block
      const scenA = validateCashTender({ totalDueCents: 9600, tenderedCents: 1000, allowPartial: false });
      scenarios.push({
        code: 'DEF-007-A',
        name: 'Bloqueio dinheiro insuficiente (R$ 96,00 / R$ 10,00)',
        passed: !scenA.ok && scenA.remainingBalanceCents === 8600 && (scenA.errorMessage || '').includes('86,00'),
        evidence: scenA.errorMessage || 'OK',
      });

      // Scenario B: Total 9600 / Received 10000 -> change 400
      const scenB = validateCashTender({ totalDueCents: 9600, tenderedCents: 10000 });
      scenarios.push({
        code: 'DEF-007-B',
        name: 'Troco dinheiro superior (R$ 96,00 / R$ 100,00)',
        passed: scenB.ok && scenB.appliedPaymentCents === 9600 && scenB.changeCents === 400,
        evidence: `Aplicado=${scenB.appliedPaymentCents}c, Troco=${scenB.changeCents}c`,
      });

      // Scenario D: Total 9600 / Received 0 -> must block
      const scenD = validateCashTender({ totalDueCents: 9600, tenderedCents: 0 });
      scenarios.push({
        code: 'DEF-007-D',
        name: 'Bloqueio dinheiro zerado (R$ 0,00)',
        passed: !scenD.ok && scenD.errorCode === 'ZERO_TENDERED',
        evidence: scenD.errorMessage || 'OK',
      });

      // Scenario E: Total 9600 / Received 1000 with explicit partial auth
      const scenE = validateCashTender({
        totalDueCents: 9600,
        tenderedCents: 1000,
        allowPartial: true,
        clientId: 1,
        dueDate: addDays(todayKey, 7),
      });
      scenarios.push({
        code: 'DEF-007-E',
        name: 'Pagamento parcial autorizado com cliente + vencimento',
        passed: scenE.ok && scenE.isPartial && scenE.appliedPaymentCents === 1000 && scenE.remainingBalanceCents === 8600,
        evidence: `Aplicado=${scenE.appliedPaymentCents}c, Pendente=${scenE.remainingBalanceCents}c`,
      });

      // DEF-006: Discount 1500 on 5500 (limit 20% = 1100)
      const discBlocked = validateDiscountRule({
        subtotalCents: 5500,
        orderDiscountCents: 1500,
        config: resolveFinanceConfig({ ...config, maxDiscountPercent: 20 }),
        callerRole: 'reception',
      });
      scenarios.push({
        code: 'DEF-006',
        name: 'Bloqueio desconto acima de 20% (R$ 15,00 em R$ 55,00)',
        passed: !discBlocked.ok && discBlocked.maxAllowedCents === 1100 && discBlocked.requiresException,
        evidence: `${discBlocked.helperText} · ${discBlocked.errorMessage}`,
      });

      // DEF-009: Period comparison zero prev
      const cmp = comparePeriodMetrics(32000, 0);
      scenarios.push({
        code: 'DEF-009',
        name: 'Comparativo sem base anterior (não inventar +100%)',
        passed: cmp.status === 'no_base' && cmp.percent === null && cmp.label === 'Sem base percentual de comparação',
        evidence: cmp.label,
      });

      // DEF-010: Hidden product stock alert
      const hiddenAlert = classifyProductStockAlert({
        name: 'Produto Oculto',
        isActive: true,
        showOnPublic: false,
        stockQuantity: 0,
        minStock: 3,
      });
      scenarios.push({
        code: 'DEF-010',
        name: 'Produto oculto com estoque zero não alerta vitrine',
        passed: hiddenAlert.scope === 'internal' && hiddenAlert.title === 'Estoque interno esgotado',
        evidence: `${hiddenAlert.scope}: ${hiddenAlert.title}`,
      });

      const passedCount = scenarios.filter((s) => s.passed).length;

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        actorName: req.authUser?.name,
        actorRole: role,
        module: 'sandbox',
        action: 'sandbox.regression_executed',
        entityType: 'barbershop',
        entityId: shop.id,
        afterJson: {
          passedCount,
          totalCount: scenarios.length,
          status: passedCount === scenarios.length ? 'Aprovado' : 'Divergência detectada',
        },
        isSandbox: true,
      });

      res.json({
        executedAt: new Date().toISOString(),
        passedCount,
        totalCount: scenarios.length,
        scenarios,
      });
    } catch (err) {
      console.error('Sandbox regression failed:', err);
      res.status(500).json({ error: 'Erro ao executar suíte de regressão no Sandbox.' });
    }
  });
}
