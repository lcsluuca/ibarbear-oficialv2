import crypto from 'node:crypto';
import type { Express, RequestHandler, Response } from 'express';
import { and, desc, eq, gte, ilike, lte, or } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import {
  appointments,
  auditLogs,
  barbershops,
  cashMovements,
  cashRegisters,
  clients,
  commissionPayouts,
  commissionRules,
  DEFAULT_WEEKLY_SCHEDULE,
  expenseCategories,
  financialEntries,
  financialGoals,
  giftCards,
  integrityReports,
  orderItems,
  orderPayments,
  orders,
  products,
  professionals,
  services,
  stockMovements,
} from '../db/schema.ts';
import {
  createPersistedSession,
  setSessionCookie,
  type AuthRequest,
} from '../middleware/auth.ts';
import { runAll40IntegrityChecks } from '../utils/integrityChecks.ts';
import {
  comparePeriodMetrics,
  computeUnifiedKpis,
  currentMonthRange,
  resolveFinanceConfig,
  validateCashTender,
  validateDiscountRule,
  classifyProductStockAlert,
} from '../utils/erpFinance.ts';
import { computeVerifiableInsights } from '../utils/verifiableIntelligence.ts';
import { addDays, DEFAULT_TIMEZONE, getTodayKeyInZone, slugify } from '../utils/scheduling.ts';
import { resolveCallerRoleAndPerms, ensureDefaultExpenseCategories, type FinanceRouteDeps } from './financeRoutes.ts';
import type {
  Appointment as AppointmentType,
  CashRegister,
  FinancialEntry,
  IntegrityCheckResult,
  OrderRecord,
  PaymentMethod,
} from '../types/index.ts';

type ShopRow = typeof barbershops.$inferSelect;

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
  resolveTenant: (req: AuthRequest, res: Response, enforceActive?: boolean) => Promise<ShopRow | null>;
}

function makeCode(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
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
      const action = typeof req.query['action'] === 'string' ? req.query['action'].trim() : '';
      const search = typeof req.query['search'] === 'string' ? req.query['search'].trim() : '';
      const userIdFilter = req.query['userId'] ? Number(req.query['userId']) : null;
      const limit = Math.min(200, Math.max(10, Number(req.query['limit'] || 80)));

      const conditions = [eq(auditLogs.barbershopId, shop.id)];
      if (/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
        conditions.push(gte(auditLogs.createdAt, new Date(`${startDate}T00:00:00.000Z`)));
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
        conditions.push(lte(auditLogs.createdAt, new Date(`${endDate}T23:59:59.999Z`)));
      }
      if (moduleFilter) conditions.push(eq(auditLogs.module, moduleFilter));
      if (entityType) conditions.push(eq(auditLogs.entityType, entityType));
      if (action) conditions.push(ilike(auditLogs.action, `%${action}%`));
      if (userIdFilter && Number.isFinite(userIdFilter)) conditions.push(eq(auditLogs.userId, userIdFilter));
      if (search) {
        const pattern = `%${search}%`;
        const orCond = or(
          ilike(auditLogs.action, pattern),
          ilike(auditLogs.entityType, pattern),
          ilike(auditLogs.entityId, pattern),
          ilike(auditLogs.actorName, pattern),
          ilike(auditLogs.reason, pattern),
        );
        if (orCond) conditions.push(orCond);
      }

      const rows = await db
        .select()
        .from(auditLogs)
        .where(and(...conditions))
        .orderBy(desc(auditLogs.createdAt))
        .limit(limit);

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
          beforeJson: (l.beforeJson as Record<string, unknown> | null) ?? null,
          afterJson: (l.afterJson as Record<string, unknown> | null) ?? null,
          detailsJson: (l.detailsJson as Record<string, unknown> | null) ?? null,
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

      const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE);
      const monthDef = currentMonthRange(todayKey);
      const [
        regRows,
        movRows,
        ordRows,
        itemRows,
        payRows,
        prodRows,
        stockMovRows,
        entryRows,
        payoutRows,
        apptRows,
        clientRows,
        auditRows,
      ] = await Promise.all([
        db.select().from(cashRegisters).where(eq(cashRegisters.barbershopId, shop.id)),
        db.select().from(cashMovements).where(eq(cashMovements.barbershopId, shop.id)),
        db.select().from(orders).where(eq(orders.barbershopId, shop.id)),
        db.select().from(orderItems).where(eq(orderItems.barbershopId, shop.id)),
        db.select().from(orderPayments).where(eq(orderPayments.barbershopId, shop.id)),
        db.select().from(products).where(eq(products.barbershopId, shop.id)),
        db.select().from(stockMovements).where(eq(stockMovements.barbershopId, shop.id)),
        db.select().from(financialEntries).where(eq(financialEntries.barbershopId, shop.id)),
        db.select().from(commissionPayouts).where(eq(commissionPayouts.barbershopId, shop.id)),
        db.select().from(appointments).where(eq(appointments.barbershopId, shop.id)),
        db.select().from(clients).where(eq(clients.barbershopId, shop.id)),
        db
          .select({
            id: auditLogs.id,
            barbershopId: auditLogs.barbershopId,
            action: auditLogs.action,
            entityType: auditLogs.entityType,
            entityId: auditLogs.entityId,
          })
          .from(auditLogs)
          .where(eq(auditLogs.barbershopId, shop.id)),
      ]);

      const itemsByOrd = new Map<number, typeof itemRows>();
      for (const it of itemRows) {
        const arr = itemsByOrd.get(it.orderId) || [];
        arr.push(it);
        itemsByOrd.set(it.orderId, arr);
      }
      const paysByOrd = new Map<number, typeof payRows>();
      for (const p of payRows) {
        const arr = paysByOrd.get(p.orderId) || [];
        arr.push(p);
        paysByOrd.set(p.orderId, arr);
      }

      const fullOrdersForKpi: OrderRecord[] = ordRows.map((o) => ({
        id: o.id,
        barbershopId: o.barbershopId,
        code: o.code,
        type: o.type === 'pos' ? 'pos' : 'tab',
        status: o.status as OrderRecord['status'],
        clientId: o.clientId,
        clientName: o.clientName,
        appointmentId: o.appointmentId,
        professionalId: o.professionalId,
        professionalName: null,
        subtotalCents: o.subtotalCents,
        discountCents: o.discountCents,
        discountReason: o.discountReason,
        surchargeCents: o.surchargeCents,
        tipCents: o.tipCents,
        taxCents: o.taxCents,
        totalCents: o.totalCents,
        paidCents: o.paidCents,
        refundedCents: o.refundedCents,
        balanceCents: o.balanceCents,
        notes: o.notes,
        cancelReason: o.cancelReason,
        effectiveDate: o.effectiveDate,
        paidAt: o.paidAt ? o.paidAt.toISOString() : null,
        createdAt: o.createdAt.toISOString(),
        updatedAt: o.updatedAt.toISOString(),
        items: (itemsByOrd.get(o.id) || []).map((it) => ({
          id: it.id,
          orderId: it.orderId,
          itemType: it.itemType === 'product' ? 'product' : 'service',
          serviceId: it.serviceId,
          productId: it.productId,
          professionalId: it.professionalId,
          descriptionSnapshot: it.descriptionSnapshot,
          quantity: it.quantity,
          unitPriceCents: it.unitPriceCents,
          costCentsSnapshot: it.costCentsSnapshot,
          discountCents: it.discountCents,
          totalCents: it.totalCents,
          commissionRateSnapshot: it.commissionRateSnapshot,
          commissionFixedCents: it.commissionFixedCents,
          commissionCents: it.commissionCents,
          commissionRuleSource: it.commissionRuleSource,
          returnedQuantity: it.returnedQuantity,
          restockedQuantity: it.restockedQuantity,
        })),
        payments: (paysByOrd.get(o.id) || []).map((p) => ({
          id: p.id,
          orderId: p.orderId,
          cashRegisterId: p.cashRegisterId,
          method: p.method as PaymentMethod,
          amountCents: p.amountCents,
          appliedPaymentCents: p.appliedPaymentCents,
          tenderedCents: p.tenderedCents,
          changeCents: p.changeCents,
          refundedCents: p.refundedCents,
          cardBrand: p.cardBrand,
          cardAcquirer: p.cardAcquirer,
          installments: p.installments,
          feeRateBps: p.feeRateBps,
          anticipationFeeBps: p.anticipationFeeBps,
          feeCents: p.feeCents,
          netAmountCents: p.netAmountCents,
          settlementDays: p.settlementDays,
          expectedSettlementDate: p.expectedSettlementDate,
          settlementStatus: p.settlementStatus === 'pending' ? 'pending' : 'settled',
          origin: p.origin === 'provider' ? 'provider' : 'manual',
          status: p.status === 'refunded' ? 'refunded' : 'active',
          refundReason: p.refundReason,
          paidAt: p.paidAt.toISOString(),
        })),
      }));

      const unifiedKpis = computeUnifiedKpis({
        orders: fullOrdersForKpi,
        appointments: apptRows.map((a) => ({
          ...a,
          paymentMethod: a.paymentMethod as PaymentMethod,
          paymentStatus: a.paymentStatus as AppointmentType['paymentStatus'],
          status: a.status as AppointmentType['status'],
          source: a.source === 'admin' ? 'admin' : 'public',
          effectiveCompletedAt: a.effectiveCompletedAt ? a.effectiveCompletedAt.toISOString() : null,
          createdAt: a.createdAt.toISOString(),
        })),
        entries: entryRows.map((e) => ({
          id: e.id,
          barbershopId: e.barbershopId,
          kind: e.kind === 'receivable' ? 'receivable' : 'payable',
          categoryId: e.categoryId,
          description: e.description,
          counterparty: e.counterparty,
          amountCents: e.amountCents,
          paidAmountCents: e.paidAmountCents,
          interestCents: e.interestCents,
          fineCents: e.fineCents,
          discountCents: e.discountCents,
          competenceDate: e.competenceDate,
          dueDate: e.dueDate,
          paidDate: e.paidDate,
          paymentMethod: (e.paymentMethod as PaymentMethod | null) ?? null,
          recurrence: e.recurrence as FinancialEntry['recurrence'],
          recurrenceGroupId: e.recurrenceGroupId,
          recurrenceSeq: e.recurrenceSeq,
          status: e.status as FinancialEntry['status'],
          orderId: e.orderId,
          appointmentId: e.appointmentId,
          cashRegisterId: e.cashRegisterId,
          receiptUrl: e.receiptUrl,
          notes: e.notes,
          isSystemGenerated: e.isSystemGenerated,
          createdAt: e.createdAt.toISOString(),
        })),
        startDate: monthDef.start,
        endDate: monthDef.end,
      });

      const report = runAll40IntegrityChecks({
        barbershopId: shop.id,
        todayKey,
        config,
        kpisCheck:
          unifiedKpis.completedSalesCount > 0 || unifiedKpis.completedAppointmentsCount > 0
            ? {
                dashboardAvgTicketCents: unifiedKpis.avgSaleTicketCents,
                financeAvgTicketCents: unifiedKpis.avgSaleTicketCents,
                dashboardGrossCents: unifiedKpis.grossRevenueCents,
                financeGrossCents: unifiedKpis.grossRevenueCents,
              }
            : null,
        cashRegisters: regRows,
        cashMovements: movRows,
        orders: ordRows,
        orderItems: itemRows,
        orderPayments: payRows,
        products: prodRows,
        stockMovements: stockMovRows,
        financialEntries: entryRows,
        commissionPayouts: payoutRows.map((p) => ({
          ...p,
          itemIdsJson: Array.isArray(p.itemIdsJson) ? (p.itemIdsJson as string[]) : [],
        })),
        appointments: apptRows,
        clients: clientRows,
        auditLogs: auditRows,
      });

      const persist = req.query['persist'] !== 'false';
      let savedId: number | null = null;
      let createdAt = new Date().toISOString();
      if (persist) {
        const [saved] = await db
          .insert(integrityReports)
          .values({
            barbershopId: shop.id,
            runByUserId: req.authUser?.id && req.authUser.id > 0 ? req.authUser.id : null,
            runByName: req.authUser?.name ?? 'Operador',
            overallStatus: report.overallStatus,
            okCount: report.okCount,
            warningCount: report.warningCount,
            criticalCount: report.criticalCount,
            checksJson: report.checks,
          })
          .returning();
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

      const rows = await db
        .select()
        .from(integrityReports)
        .where(eq(integrityReports.barbershopId, shop.id))
        .orderBy(desc(integrityReports.createdAt))
        .limit(20);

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

      const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE);
      const [ordRows, entryRows, apptRows, prodRows, regRows] = await Promise.all([
        db.select().from(orders).where(eq(orders.barbershopId, shop.id)),
        db.select().from(financialEntries).where(eq(financialEntries.barbershopId, shop.id)),
        db.select().from(appointments).where(eq(appointments.barbershopId, shop.id)),
        db.select().from(products).where(eq(products.barbershopId, shop.id)),
        db.select().from(cashRegisters).where(eq(cashRegisters.barbershopId, shop.id)),
      ]);

      const result = computeVerifiableInsights({
        todayKey,
        orders: ordRows.map((o) => ({
          id: o.id,
          barbershopId: o.barbershopId,
          code: o.code,
          type: o.type === 'pos' ? 'pos' : 'tab',
          status: o.status as OrderRecord['status'],
          clientId: o.clientId,
          clientName: o.clientName,
          appointmentId: o.appointmentId,
          professionalId: o.professionalId,
          professionalName: null,
          subtotalCents: o.subtotalCents,
          discountCents: o.discountCents,
          discountReason: o.discountReason,
          tipCents: o.tipCents,
          taxCents: o.taxCents,
          totalCents: o.totalCents,
          paidCents: o.paidCents,
          balanceCents: o.balanceCents,
          notes: o.notes,
          cancelReason: o.cancelReason,
          effectiveDate: o.effectiveDate,
          paidAt: o.paidAt ? o.paidAt.toISOString() : null,
          createdAt: o.createdAt.toISOString(),
          updatedAt: o.updatedAt.toISOString(),
          items: [],
          payments: [],
        })),
        entries: entryRows.map((e) => ({
          id: e.id,
          barbershopId: e.barbershopId,
          kind: e.kind === 'receivable' ? 'receivable' : 'payable',
          categoryId: e.categoryId,
          description: e.description,
          counterparty: e.counterparty,
          amountCents: e.amountCents,
          paidAmountCents: e.paidAmountCents,
          interestCents: e.interestCents,
          fineCents: e.fineCents,
          discountCents: e.discountCents,
          competenceDate: e.competenceDate,
          dueDate: e.dueDate,
          paidDate: e.paidDate,
          paymentMethod: (e.paymentMethod as PaymentMethod | null) ?? null,
          recurrence: e.recurrence as FinancialEntry['recurrence'],
          recurrenceGroupId: e.recurrenceGroupId,
          recurrenceSeq: e.recurrenceSeq,
          status: e.status as FinancialEntry['status'],
          orderId: e.orderId,
          appointmentId: e.appointmentId,
          cashRegisterId: e.cashRegisterId,
          receiptUrl: e.receiptUrl,
          notes: e.notes,
          isSystemGenerated: e.isSystemGenerated,
          createdAt: e.createdAt.toISOString(),
        })),
        appointments: apptRows.map((a) => ({
          ...a,
          paymentMethod: a.paymentMethod as PaymentMethod,
          paymentStatus: a.paymentStatus as AppointmentType['paymentStatus'],
          status: a.status as AppointmentType['status'],
          source: a.source === 'admin' ? 'admin' : 'public',
          effectiveCompletedAt: a.effectiveCompletedAt ? a.effectiveCompletedAt.toISOString() : null,
          createdAt: a.createdAt.toISOString(),
        })),
        products: prodRows.map((p) => ({ ...p, createdAt: p.createdAt.toISOString() })),
        cashRegisters: regRows.map((r) => ({
          id: r.id,
          barbershopId: r.barbershopId,
          code: r.code,
          status: r.status === 'closed' ? 'closed' : 'open',
          openedByUserId: r.openedByUserId,
          openedByName: r.openedByName,
          openedAt: r.openedAt.toISOString(),
          openingBalanceCents: r.openingBalanceCents,
          openingNotes: r.openingNotes,
          closedByUserId: r.closedByUserId,
          closedByName: r.closedByName,
          closedAt: r.closedAt ? r.closedAt.toISOString() : null,
          expectedCashCents: r.expectedCashCents,
          countedCashCents: r.countedCashCents,
          divergenceCents: r.divergenceCents,
          divergenceReason: r.divergenceReason,
          summaryJson: (r.summaryJson as Record<string, unknown> | null) ?? null,
        })) as CashRegister[],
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

      const parentShopId = shop.isSandbox ? shop.sandboxParentShopId ?? null : shop.id;
      const [sandboxShop] = shop.isSandbox
        ? [shop]
        : await db
            .select()
            .from(barbershops)
            .where(
              and(
                eq(barbershops.ownerId, req.authUser!.id),
                eq(barbershops.isSandbox, true),
                eq(barbershops.sandboxParentShopId, shop.id),
              ),
            )
            .limit(1);

      let counts: Record<string, number> | undefined;
      if (sandboxShop) {
        const [profs, svcs, prods, cls, appts, ords, regs, ents] = await Promise.all([
          db.select({ id: professionals.id }).from(professionals).where(eq(professionals.barbershopId, sandboxShop.id)),
          db.select({ id: services.id }).from(services).where(eq(services.barbershopId, sandboxShop.id)),
          db.select({ id: products.id }).from(products).where(eq(products.barbershopId, sandboxShop.id)),
          db.select({ id: clients.id }).from(clients).where(eq(clients.barbershopId, sandboxShop.id)),
          db.select({ id: appointments.id }).from(appointments).where(eq(appointments.barbershopId, sandboxShop.id)),
          db.select({ id: orders.id }).from(orders).where(eq(orders.barbershopId, sandboxShop.id)),
          db.select({ id: cashRegisters.id }).from(cashRegisters).where(eq(cashRegisters.barbershopId, sandboxShop.id)),
          db.select({ id: financialEntries.id }).from(financialEntries).where(eq(financialEntries.barbershopId, sandboxShop.id)),
        ]);
        counts = {
          professionals: profs.length,
          services: svcs.length,
          products: prods.length,
          clients: cls.length,
          appointments: appts.length,
          orders: ords.length,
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

      const prodShopId = currentShop.isSandbox ? currentShop.sandboxParentShopId || currentShop.id : currentShop.id;
      let [sandboxShop] = await db
        .select()
        .from(barbershops)
        .where(
          and(
            eq(barbershops.ownerId, user.id),
            eq(barbershops.isSandbox, true),
            eq(barbershops.sandboxParentShopId, prodShopId),
          ),
        )
        .limit(1);

      if (!sandboxShop) {
        const slugBase = slugify(`sandbox-${currentShop.slug}-${crypto.randomBytes(2).toString('hex')}`);
        const [created] = await db
          .insert(barbershops)
          .values({
            ownerId: user.id,
            name: `${currentShop.name} (Sandbox)`,
            slug: slugBase,
            description: 'Ambiente isolado para homologação e testes — sem cobranças reais.',
            email: currentShop.email,
            businessHoursJson: currentShop.businessHoursJson || DEFAULT_WEEKLY_SCHEDULE,
            financeConfigJson: currentShop.financeConfigJson,
            crmConfigJson: currentShop.crmConfigJson,
            plan: currentShop.plan,
            subscriptionStatus: 'active',
            subscriptionExpiresAt: new Date(Date.now() + 365 * 86400000),
            onboardingStep: 5,
            onboardingCompleted: true,
            isDemo: true,
            isSandbox: true,
            sandboxParentShopId: prodShopId,
            isPublished: false,
          })
          .returning();
        sandboxShop = created;
        await ensureDefaultExpenseCategories(sandboxShop.id);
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
      const [prodShop] = await db
        .select()
        .from(barbershops)
        .where(and(eq(barbershops.ownerId, user.id), eq(barbershops.isSandbox, false)))
        .orderBy(barbershops.id)
        .limit(1);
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
          ])
          .optional()
          .default('full'),
      });
      const parsed = schema.safeParse(req.body || {});
      const preset = parsed.success ? parsed.data.preset : 'full';
      const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE);

      await ensureDefaultExpenseCategories(shop.id);

      const seededSummary = await db.transaction(async (tx) => {
        const [catOp] = await tx
          .select()
          .from(expenseCategories)
          .where(and(eq(expenseCategories.barbershopId, shop.id), eq(expenseCategories.type, 'operational')))
          .limit(1);

        // Professionals
        const profSeedList = [
          { barbershopId: shop.id, name: 'Lucas Mendes', displayName: 'Lucas (SB)', specialty: 'Fade e barba', commissionRate: 50, workHoursJson: DEFAULT_WEEKLY_SCHEDULE, isActive: true },
          { barbershopId: shop.id, name: 'Rafael Costa', displayName: 'Rafael (SB)', specialty: 'Clássico e pigmentação', commissionRate: 45, workHoursJson: DEFAULT_WEEKLY_SCHEDULE, isActive: true },
        ];
        if (preset === 'multi_pro') {
          profSeedList.push(
            { barbershopId: shop.id, name: 'Diego Martins', displayName: 'Diego (SB)', specialty: 'Navalhado e visagismo', commissionRate: 48, workHoursJson: DEFAULT_WEEKLY_SCHEDULE, isActive: true },
            { barbershopId: shop.id, name: 'Thiago Nogueira', displayName: 'Thiago (SB)', specialty: 'Barboterapia', commissionRate: 42, workHoursJson: DEFAULT_WEEKLY_SCHEDULE, isActive: true },
          );
        }
        const profs = await tx.insert(professionals).values(profSeedList).returning();

        // Services
        const svcs = await tx
          .insert(services)
          .values([
            { barbershopId: shop.id, name: 'Corte Masculino', category: 'Cabelo', priceCents: 6000, durationMinutes: 40, isActive: true },
            { barbershopId: shop.id, name: 'Barba Completa', category: 'Barba', priceCents: 4500, durationMinutes: 30, isActive: true },
            { barbershopId: shop.id, name: 'Combo Corte + Barba', category: 'Combos', priceCents: 9500, durationMinutes: 60, isActive: true },
          ])
          .returning();

        // Products (includes hidden & storefront critical scenarios when critical_stock is selected)
        const prodSeeds =
          preset === 'critical_stock'
            ? [
                { barbershopId: shop.id, name: 'Pomada Esgotada Vitrine', category: 'Finalização', costCents: 2200, priceCents: 5500, stockQuantity: 0, minStock: 3, isActive: true, showOnPublic: true },
                { barbershopId: shop.id, name: 'Lâmina Interna Oculta', category: 'Insumos', costCents: 1200, priceCents: 3500, stockQuantity: 0, minStock: 5, isActive: true, showOnPublic: false },
                { barbershopId: shop.id, name: 'Óleo para Barba Crítico', category: 'Barba', costCents: 1800, priceCents: 4800, stockQuantity: 1, minStock: 4, isActive: true, showOnPublic: true },
              ]
            : [
                { barbershopId: shop.id, name: 'Pomada Matte 150g', category: 'Finalização', costCents: 2200, priceCents: 5500, stockQuantity: 12, minStock: 3, isActive: true, showOnPublic: true },
                { barbershopId: shop.id, name: 'Óleo para Barba 30ml', category: 'Barba', costCents: 1800, priceCents: 4800, stockQuantity: 2, minStock: 4, isActive: true, showOnPublic: true },
                { barbershopId: shop.id, name: 'Talco Uso Interno', category: 'Insumos', costCents: 900, priceCents: 2900, stockQuantity: 0, minStock: 2, isActive: true, showOnPublic: false },
              ];
        const prods = await tx.insert(products).values(prodSeeds).returning();

        // Clients
        const cls = await tx
          .insert(clients)
          .values([
            { barbershopId: shop.id, name: 'Gabriel Oliveira', whatsapp: '11999991101', normalizedPhone: '11999991101', promoConsent: true, promoConsentAt: new Date(), photoConsent: true, photoConsentAt: new Date(), creditBalanceCents: 2000 },
            { barbershopId: shop.id, name: 'Matheus Souza', whatsapp: '11999991102', normalizedPhone: '11999991102', promoConsent: false, photoConsent: false, creditBalanceCents: 0 },
            { barbershopId: shop.id, name: 'Henrique Lima', whatsapp: '11999991103', normalizedPhone: '11999991103', promoConsent: true, promoConsentAt: new Date(), photoConsent: false, creditBalanceCents: 0 },
          ])
          .returning();

        // Cash register (closed yesterday + open today)
        let [openReg] = await tx
          .select()
          .from(cashRegisters)
          .where(and(eq(cashRegisters.barbershopId, shop.id), eq(cashRegisters.status, 'open')))
          .limit(1);

        if (!openReg) {
          const [createdReg] = await tx
            .insert(cashRegisters)
            .values({
              barbershopId: shop.id,
              code: makeCode('CX-SB'),
              status: 'open',
              openedByUserId: req.authUser?.id ?? null,
              openedByName: req.authUser?.name ?? 'Sandbox',
              openingBalanceCents: 20000,
              expectedCashCents: 26000,
            })
            .returning();
          openReg = createdReg;
          await tx.insert(cashMovements).values([
            {
              barbershopId: shop.id,
              cashRegisterId: openReg.id,
              type: 'opening',
              method: 'cash',
              amountCents: 20000,
              netAmountCents: 20000,
              feeCents: 0,
              settled: true,
              reason: 'Abertura Sandbox',
              createdByUserId: req.authUser?.id ?? null,
              createdByName: req.authUser?.name ?? 'Sandbox',
            },
          ]);
        }

        // Appointments (past, today, future)
        const apptSeeds = [
          { date: addDays(todayKey, -5), startMinutes: 600, status: 'completed', client: cls[0], svc: svcs[0], prof: profs[0] },
          { date: addDays(todayKey, -4), startMinutes: 660, status: 'completed', client: cls[1], svc: svcs[2], prof: profs[0] },
          { date: addDays(todayKey, -3), startMinutes: 600, status: 'completed', client: cls[2], svc: svcs[1], prof: profs[1] },
          { date: addDays(todayKey, -2), startMinutes: 720, status: 'no_show', client: cls[1], svc: svcs[0], prof: profs[1] },
          { date: todayKey, startMinutes: 600, status: 'confirmed', client: cls[0], svc: svcs[2], prof: profs[0] },
          { date: addDays(todayKey, 3), startMinutes: 600, status: 'pending', client: cls[2], svc: svcs[0], prof: profs[1] },
        ];
        const insertedAppts = await tx
          .insert(appointments)
          .values(
            apptSeeds.map((s) => ({
              code: makeCode('AG-SB'),
              barbershopId: shop.id,
              professionalId: s.prof.id,
              serviceId: s.svc.id,
              clientId: s.client.id,
              serviceNameSnapshot: s.svc.name,
              priceCentsSnapshot: s.svc.priceCents,
              durationMinutesSnapshot: s.svc.durationMinutes,
              commissionRateSnapshot: s.prof.commissionRate,
              paymentMethod: 'pix',
              paymentStatus: s.status === 'completed' ? 'paid' : 'unpaid',
              clientName: s.client.name,
              clientWhatsapp: s.client.whatsapp,
              date: s.date,
              startMinutes: s.startMinutes,
              endMinutes: s.startMinutes + s.svc.durationMinutes,
              status: s.status,
              source: 'admin',
            })),
          )
          .returning();

        // Orders across scenarios
        const paidDays =
          preset === 'low_demand'
            ? []
            : preset === 'high_demand'
              ? [-6, -5, -4, -3, -2, -1, 0, 0]
              : preset === 'history_90d'
                ? [-82, -67, -51, -36, -24, -14, -7, -3, -1]
                : preset === 'full' || preset === 'multi_pro'
                  ? [-5, -4, -3, -2, -1]
                  : [-3, -2, -1];
        for (let idx = 0; idx < paidDays.length; idx++) {
          const effDate = addDays(todayKey, paidDays[idx]);
          const svc = svcs[idx % svcs.length];
          const prod = prods[0];
          const prof = profs[idx % profs.length];
          const subtotal = svc.priceCents + (idx % 2 === 0 ? prod.priceCents : 0);
          const [ord] = await tx
            .insert(orders)
            .values({
              barbershopId: shop.id,
              code: makeCode('CMD-SB'),
              type: 'tab',
              status: 'paid',
              clientId: cls[idx % cls.length].id,
              clientName: cls[idx % cls.length].name,
              professionalId: prof.id,
              subtotalCents: subtotal,
              discountCents: 0,
              tipCents: 0,
              taxCents: 0,
              totalCents: subtotal,
              paidCents: subtotal,
              balanceCents: 0,
              effectiveDate: effDate,
              paidAt: new Date(),
            })
            .returning();
          await tx.insert(orderItems).values({
            barbershopId: shop.id,
            orderId: ord.id,
            itemType: 'service',
            serviceId: svc.id,
            professionalId: prof.id,
            descriptionSnapshot: svc.name,
            quantity: 1,
            unitPriceCents: svc.priceCents,
            costCentsSnapshot: 0,
            discountCents: 0,
            totalCents: svc.priceCents,
            commissionRateSnapshot: prof.commissionRate,
            commissionFixedCents: 0,
            commissionCents: Math.round((svc.priceCents * prof.commissionRate) / 100),
            commissionRuleSource: 'sandbox',
          });
          if (idx % 2 === 0) {
            await tx.insert(orderItems).values({
              barbershopId: shop.id,
              orderId: ord.id,
              itemType: 'product',
              productId: prod.id,
              professionalId: prof.id,
              descriptionSnapshot: prod.name,
              quantity: 1,
              unitPriceCents: prod.priceCents,
              costCentsSnapshot: prod.costCents,
              discountCents: 0,
              totalCents: prod.priceCents,
              commissionRateSnapshot: 15,
              commissionFixedCents: 0,
              commissionCents: Math.round((prod.priceCents * 15) / 100),
              commissionRuleSource: 'sandbox',
            });
          }
          const isCash = idx === 0;
          const isCard = idx === 1;
          const feeCents = isCard ? Math.round((subtotal * 299) / 10000) : 0;
          const [savedPay] = await tx
            .insert(orderPayments)
            .values({
              barbershopId: shop.id,
              orderId: ord.id,
              cashRegisterId: openReg.id,
              method: isCash ? 'cash' : isCard ? 'credit' : 'pix',
              amountCents: subtotal,
              appliedPaymentCents: subtotal,
              tenderedCents: isCash ? subtotal : 0,
              changeCents: 0,
              refundedCents: 0,
              feeRateBps: isCard ? 299 : 0,
              anticipationFeeBps: 0,
              feeCents,
              netAmountCents: subtotal - feeCents,
              settlementDays: isCard ? 30 : 0,
              expectedSettlementDate: isCard ? addDays(effDate, 30) : effDate,
              settlementStatus: isCard ? 'pending' : 'settled',
              origin: 'manual',
              status: 'active',
            })
            .returning();
          if (openReg) {
            await tx.insert(cashMovements).values({
              barbershopId: shop.id,
              cashRegisterId: openReg.id,
              type: 'sale_in',
              method: isCash ? 'cash' : isCard ? 'credit' : 'pix',
              amountCents: subtotal,
              netAmountCents: subtotal - feeCents,
              feeCents,
              settled: !isCard,
              reason: `Venda Sandbox ${ord.code}`,
              originOrDest: cls[idx % cls.length].name,
              referenceType: 'order_payment',
              referenceId: String(savedPay.id),
              createdByUserId: req.authUser?.id ?? null,
              createdByName: req.authUser?.name ?? 'Sandbox',
            });
          }
          if (isCash && openReg) {
            await tx
              .update(cashRegisters)
              .set({ expectedCashCents: 20000 + subtotal })
              .where(eq(cashRegisters.id, openReg.id));
          }
        }

        // Open order for cash closing alert demo
        const [openOrd] = await tx
          .insert(orders)
          .values({
            barbershopId: shop.id,
            code: makeCode('CMD-AB'),
            type: 'tab',
            status: 'open',
            clientId: cls[0].id,
            clientName: cls[0].name,
            professionalId: profs[0].id,
            subtotalCents: svcs[0].priceCents,
            discountCents: 0,
            tipCents: 0,
            taxCents: 0,
            totalCents: svcs[0].priceCents,
            paidCents: 0,
            balanceCents: svcs[0].priceCents,
            effectiveDate: todayKey,
          })
          .returning();
        await tx.insert(orderItems).values({
          barbershopId: shop.id,
          orderId: openOrd.id,
          itemType: 'service',
          serviceId: svcs[0].id,
          professionalId: profs[0].id,
          descriptionSnapshot: svcs[0].name,
          quantity: 1,
          unitPriceCents: svcs[0].priceCents,
          costCentsSnapshot: 0,
          discountCents: 0,
          totalCents: svcs[0].priceCents,
          commissionRateSnapshot: 50,
          commissionFixedCents: 0,
          commissionCents: Math.round(svcs[0].priceCents * 0.5),
          commissionRuleSource: 'sandbox',
        });

        // Payables + optional delinquency receivables
        const entrySeeds: Array<typeof financialEntries.$inferInsert> = [
          {
            barbershopId: shop.id,
            kind: 'payable',
            categoryId: catOp?.id ?? null,
            description: 'Internet fibra (Homologação)',
            counterparty: 'Operadora Demo',
            amountCents: 14990,
            paidAmountCents: 0,
            competenceDate: addDays(todayKey, -10),
            dueDate: addDays(todayKey, -3),
            status: 'overdue',
            recurrence: 'monthly',
            isSystemGenerated: false,
            createdByUserId: req.authUser?.id ?? null,
          },
          {
            barbershopId: shop.id,
            kind: 'payable',
            categoryId: catOp?.id ?? null,
            description: 'Aluguel unidade (Homologação)',
            counterparty: 'Imobiliária Demo',
            amountCents: 280000,
            paidAmountCents: 0,
            competenceDate: todayKey,
            dueDate: addDays(todayKey, 10),
            status: 'pending',
            recurrence: 'monthly',
            isSystemGenerated: false,
            createdByUserId: req.authUser?.id ?? null,
          },
        ];
        if (preset === 'delinquency') {
          entrySeeds.push(
            {
              barbershopId: shop.id,
              kind: 'receivable',
              categoryId: null,
              description: 'Pacote mensal vencido · Gabriel (Homologação)',
              counterparty: cls[0].name,
              amountCents: 18000,
              paidAmountCents: 0,
              competenceDate: addDays(todayKey, -15),
              dueDate: addDays(todayKey, -5),
              status: 'overdue',
              recurrence: 'once',
              isSystemGenerated: false,
              createdByUserId: req.authUser?.id ?? null,
            },
            {
              barbershopId: shop.id,
              kind: 'receivable',
              categoryId: null,
              description: 'Saldo pendente venda parcial · Matheus (Homologação)',
              counterparty: cls[1].name,
              amountCents: 8600,
              paidAmountCents: 0,
              competenceDate: addDays(todayKey, -8),
              dueDate: addDays(todayKey, -1),
              status: 'overdue',
              recurrence: 'once',
              isSystemGenerated: false,
              createdByUserId: req.authUser?.id ?? null,
            },
          );
        }
        await tx.insert(financialEntries).values(entrySeeds);

        // Goal
        await tx.insert(financialGoals).values({
          barbershopId: shop.id,
          scope: 'shop',
          metric: 'revenue',
          periodType: 'monthly',
          periodKey: todayKey.slice(0, 7),
          targetValue: 1500000,
          isActive: true,
        });

        return {
          professionals: profs.length,
          services: svcs.length,
          products: prods.length,
          clients: cls.length,
          appointments: insertedAppts.length,
          orders: paidDays.length + 1,
          financialEntries: 2,
          goals: 1,
        };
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

      await db.transaction(async (tx) => {
        await tx.delete(commissionPayouts).where(eq(commissionPayouts.barbershopId, shop.id));
        await tx.delete(commissionRules).where(eq(commissionRules.barbershopId, shop.id));
        await tx.delete(orderPayments).where(eq(orderPayments.barbershopId, shop.id));
        await tx.delete(orderItems).where(eq(orderItems.barbershopId, shop.id));
        await tx.delete(financialEntries).where(eq(financialEntries.barbershopId, shop.id));
        await tx.delete(orders).where(eq(orders.barbershopId, shop.id));
        await tx.delete(cashMovements).where(eq(cashMovements.barbershopId, shop.id));
        await tx.delete(cashRegisters).where(eq(cashRegisters.barbershopId, shop.id));
        await tx.delete(stockMovements).where(eq(stockMovements.barbershopId, shop.id));
        await tx.delete(appointments).where(eq(appointments.barbershopId, shop.id));
        await tx.delete(giftCards).where(eq(giftCards.barbershopId, shop.id));
        await tx.delete(financialGoals).where(eq(financialGoals.barbershopId, shop.id));
        await tx.delete(clients).where(eq(clients.barbershopId, shop.id));
        await tx.delete(products).where(eq(products.barbershopId, shop.id));
        await tx.delete(services).where(eq(services.barbershopId, shop.id));
        await tx.delete(professionals).where(eq(professionals.barbershopId, shop.id));
        await tx.delete(integrityReports).where(eq(integrityReports.barbershopId, shop.id));
        await tx
          .update(barbershops)
          .set({ sandboxLastResetAt: new Date(), updatedAt: new Date() })
          .where(eq(barbershops.id, shop.id));
      });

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
