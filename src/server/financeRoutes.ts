import crypto from 'node:crypto';
import type { Express, RequestHandler, Response } from 'express';
import { z } from 'zod';
import type { AuthRequest } from '../middleware/auth.ts';
import { getDatabaseContext } from '../database/repositories/factory.ts';
import type { BarbershopEntity } from '../database/interfaces/repositories.ts';
import {
  adjustCashRegisterOp,
  cancelOrderOp,
  closeCashRegisterOp,
  closeCommissionPayoutOp,
  createFinancialEntriesOp,
  createOrderOp,
  diagnoseRefundsOp,
  ensureDefaultExpenseCategoriesOp,
  ErpOperationError,
  fetchEntriesWithCategoriesOp,
  fetchFullOrdersOp,
  getCashRegisterMovementsOp,
  getCurrentCashRegisterOp,
  listCashRegistersOp,
  openCashRegisterOp,
  payFinancialEntryOp,
  recordCashMovementOp,
  recordOrderPaymentsOp,
  refundOrderOp,
  removeOrderItemOp,
  resolveCallerRoleAndPermsOp,
  updateOrderOp,
  addOrderItemOp,
} from '../database/services/erpOperations.ts';
import {
  computeDRE,
  computeFinancialIntelligence,
  computeGoalProgress,
  computeUnifiedKpis,
  countBusinessDaysInRange,
  currentMonthRange,
  resolveFinanceConfig,
  roundCents,
} from '../utils/erpFinance.ts';
import { addDays, DEFAULT_TIMEZONE, getTodayKeyInZone } from '../utils/scheduling.ts';
import type {
  Appointment as AppointmentType,
  CashRegister,
  FinanceConfig,
  PaymentMethod,
  PermissionMatrix,
} from '../types/index.ts';

export interface FinanceRouteDeps {
  requireAuth: RequestHandler;
  resolveTenant: (req: AuthRequest, res: Response, enforceActive?: boolean) => Promise<BarbershopEntity | null>;
  recordAudit: (params: {
    barbershopId?: number | null;
    userId?: number | null;
    actorName?: string;
    actorRole?: string;
    module?: string;
    action: string;
    entityType: string;
    entityId?: string | number | null;
    reason?: string | null;
    beforeJson?: Record<string, unknown> | null;
    afterJson?: Record<string, unknown> | null;
    details?: Record<string, unknown> | null;
    ipAddress?: string | null;
    userAgent?: string | null;
    isSandbox?: boolean;
  }) => Promise<void>;
}

const paymentMethodEnum = z.enum([
  'cash',
  'pix',
  'credit',
  'debit',
  'transfer',
  'voucher',
  'store_credit',
  'pending',
]);

const recurrenceEnum = z.enum([
  'once',
  'weekly',
  'biweekly',
  'monthly',
  'quarterly',
  'semiannual',
  'annual',
]);

function makeCode(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

export async function ensureDefaultExpenseCategories(barbershopId: number): Promise<void> {
  await ensureDefaultExpenseCategoriesOp(getDatabaseContext(), barbershopId);
}

export function serializeCashRegister(r: CashRegister): CashRegister {
  return r;
}

export async function resolveCallerRoleAndPerms(
  req: AuthRequest,
  shop: BarbershopEntity,
): Promise<{
  role: 'owner' | 'manager' | 'financial' | 'auditor' | 'reception' | 'barber';
  permissions: PermissionMatrix;
  config: FinanceConfig;
  professionalId: number | null;
}> {
  return resolveCallerRoleAndPermsOp(getDatabaseContext(), req.authUser?.id, shop);
}

function serializeApptForFinance(a: {
  id: number;
  code: string;
  barbershopId: number;
  professionalId: number;
  serviceId: number;
  clientId: number | null;
  serviceNameSnapshot: string;
  priceCentsSnapshot: number;
  durationMinutesSnapshot: number;
  commissionRateSnapshot: number;
  cardFeeRateSnapshot: number;
  deductCardFeeSnapshot: boolean;
  paymentMethod: PaymentMethod | string;
  paymentStatus?: string;
  clientName: string;
  clientWhatsapp: string;
  clientEmail?: string | null;
  notes: string;
  date: string;
  startMinutes: number;
  endMinutes: number;
  effectiveDate: string | null;
  effectiveStartMinutes: number | null;
  effectiveCompletedAt: Date | null;
  anticipationReason: string | null;
  status: string;
  source: string;
  createdAt: Date;
}): AppointmentType {
  return {
    ...a,
    clientEmail: a.clientEmail ?? null,
    paymentMethod: a.paymentMethod as PaymentMethod,
    paymentStatus: (a.paymentStatus || 'unpaid') as AppointmentType['paymentStatus'],
    status: a.status as AppointmentType['status'],
    source: a.source === 'admin' ? 'admin' : 'public',
    effectiveCompletedAt: a.effectiveCompletedAt ? a.effectiveCompletedAt.toISOString() : null,
    createdAt: a.createdAt.toISOString(),
  };
}

export function registerFinanceRoutes(app: Express, deps: FinanceRouteDeps) {
  const { requireAuth, resolveTenant, recordAudit } = deps;

  // -------------------------------------------------------------------------
  // OVERVIEW, KPIS, CONFIG & AUDIT
  // -------------------------------------------------------------------------
  app.get('/api/finance/overview', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const ctx = getDatabaseContext();
      await ensureDefaultExpenseCategoriesOp(ctx, shop.id);
      const { role, permissions, config } = await resolveCallerRoleAndPerms(req, shop);

      const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE);
      const monthDef = currentMonthRange(todayKey);
      const startDate = String(req.query['startDate'] || monthDef.start);
      const endDate = String(req.query['endDate'] || monthDef.end);
      const regime = req.query['regime'] === 'cash' ? 'cash' : 'accrual';

      const [
        allOrders,
        allEntries,
        apptPage,
        allProds,
        currentCash,
        cats,
        rules,
        payouts,
        goals,
      ] = await Promise.all([
        fetchFullOrdersOp(ctx, shop.id),
        fetchEntriesWithCategoriesOp(ctx, shop.id),
        ctx.appointments.listByShop(shop.id, { limit: 1000 }),
        ctx.products.listByShop(shop.id),
        getCurrentCashRegisterOp(ctx, shop.id),
        ctx.financial.listCategories(shop.id),
        ctx.commissions.listRules(shop.id),
        ctx.commissions.listPayouts(shop.id),
        ctx.financial.listGoals(shop.id),
      ]);

      const serializedAppts = apptPage.items.map(serializeApptForFinance);

      const dre = computeDRE({
        regime,
        startDate,
        endDate,
        orders: allOrders,
        legacyAppointments: serializedAppts,
        entries: allEntries,
        salesTaxRateBps: config.salesTaxRateBps,
      });

      const overduePayables = allEntries.filter(
        (e) => e.kind === 'payable' && e.status === 'overdue',
      );
      const overduePayableCents = overduePayables.reduce(
        (a, e) => a + Math.max(0, e.amountCents + e.interestCents + e.fineCents - e.discountCents - e.paidAmountCents),
        0,
      );
      const next7 = addDays(todayKey, 7);
      const upcoming7dPayableCents = allEntries
        .filter(
          (e) =>
            e.kind === 'payable' &&
            (e.status === 'pending' || e.status === 'partial') &&
            e.dueDate >= todayKey &&
            e.dueDate <= next7,
        )
        .reduce(
          (a, e) => a + Math.max(0, e.amountCents + e.interestCents + e.fineCents - e.discountCents - e.paidAmountCents),
          0,
        );

      const openCashTotals = currentCash.totals;
      const cashBalanceCents = openCashTotals
        ? openCashTotals.expectedPhysicalCashCents + openCashTotals.electronicSettledCents
        : 0;

      const insights = computeFinancialIntelligence({
        dre,
        entries: allEntries,
        orders: allOrders,
        products: allProds.map((p) => ({ ...p, createdAt: p.createdAt.toISOString() })),
        overduePayableCount: overduePayables.length,
        overduePayableCents,
        upcoming7dPayableCents,
        cashBalanceCents,
        todayKey,
      });

      const unifiedKpis = computeUnifiedKpis({
        orders: allOrders,
        appointments: serializedAppts,
        entries: allEntries,
        startDate,
        endDate,
      });

      const sortedCats = [...cats].sort((a, b) => a.name.localeCompare(b.name));
      const sortedRules = [...rules].sort((a, b) => a.priority - b.priority);
      const sortedPayouts = [...payouts].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      const sortedGoals = [...goals].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

      res.json({
        role,
        permissions,
        config,
        todayKey,
        dre,
        unifiedKpis,
        insights,
        openCashRegister: currentCash.register,
        openCashTotals,
        ordersCount: allOrders.length,
        entriesCount: allEntries.length,
        categories: sortedCats,
        commissionRules: sortedRules,
        commissionPayouts: sortedPayouts.map((p) => ({
          ...p,
          paidAt: p.paidAt ? p.paidAt.toISOString() : null,
          createdAt: p.createdAt.toISOString(),
        })),
        goals: sortedGoals.map((g) => ({ ...g, createdAt: g.createdAt.toISOString() })),
        orders: permissions.viewFullFinance || permissions.createSales ? allOrders : [],
        entries: permissions.viewFullFinance || permissions.registerExpenses ? allEntries : [],
      });
    } catch (err) {
      console.error('Finance overview failed:', err);
      res.status(500).json({ error: 'Erro ao carregar visão financeira.' });
    }
  });

  app.get('/api/finance/kpis', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const ctx = getDatabaseContext();
      const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE);
      const monthDef = currentMonthRange(todayKey);
      const startDate = String(req.query['startDate'] || monthDef.start);
      const endDate = String(req.query['endDate'] || monthDef.end);
      const [allOrders, allEntries, apptPage] = await Promise.all([
        fetchFullOrdersOp(ctx, shop.id),
        fetchEntriesWithCategoriesOp(ctx, shop.id),
        ctx.appointments.listByShop(shop.id, { limit: 1000 }),
      ]);
      const kpis = computeUnifiedKpis({
        orders: allOrders,
        appointments: apptPage.items.map(serializeApptForFinance),
        entries: allEntries,
        startDate,
        endDate,
      });
      res.json({ kpis });
    } catch (err) {
      console.error('Finance KPIs failed:', err);
      res.status(500).json({ error: 'Erro ao calcular KPIs padronizados.' });
    }
  });

  app.patch('/api/finance/config', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const { permissions, config } = await resolveCallerRoleAndPerms(req, shop);
      if (!permissions.editFinanceRules) {
        res.status(403).json({ error: 'Sem permissão para alterar regras financeiras.' });
        return;
      }
      const nextRaw = req.body as Partial<FinanceConfig>;
      const merged = resolveFinanceConfig({
        ...config,
        ...nextRaw,
        enabledPaymentMethods: {
          ...config.enabledPaymentMethods,
          ...(nextRaw.enabledPaymentMethods || {}),
        },
        rolePermissions: {
          manager: { ...config.rolePermissions.manager, ...(nextRaw.rolePermissions?.manager || {}) },
          financial: { ...config.rolePermissions.financial, ...(nextRaw.rolePermissions?.financial || {}) },
          auditor: { ...config.rolePermissions.auditor, ...(nextRaw.rolePermissions?.auditor || {}) },
          reception: { ...config.rolePermissions.reception, ...(nextRaw.rolePermissions?.reception || {}) },
          barber: { ...config.rolePermissions.barber, ...(nextRaw.rolePermissions?.barber || {}) },
        },
        paymentRulesConfigured: true,
      });

      const ctx = getDatabaseContext();
      await ctx.barbershops.update(shop.id, { financeConfigJson: merged });

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        action: 'finance.config_updated',
        entityType: 'barbershop',
        entityId: shop.id,
        details: { salesTaxRateBps: merged.salesTaxRateBps, maxDiscountPercent: merged.maxDiscountPercent },
      });

      res.json({ config: merged });
    } catch (err) {
      console.error('Update finance config failed:', err);
      res.status(500).json({ error: 'Erro ao salvar configurações financeiras.' });
    }
  });

  app.post('/api/finance/mark-link-shared', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const config = resolveFinanceConfig(shop.financeConfigJson);
      const merged: FinanceConfig = { ...config, publicLinkSharedAt: new Date().toISOString() };
      const ctx = getDatabaseContext();
      await ctx.barbershops.update(shop.id, { financeConfigJson: merged });
      res.json({ publicLinkSharedAt: merged.publicLinkSharedAt });
    } catch (err) {
      console.error('Mark link shared failed:', err);
      res.status(500).json({ error: 'Erro ao registrar compartilhamento.' });
    }
  });

  app.get('/api/finance/audit', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const { permissions } = await resolveCallerRoleAndPerms(req, shop);
      if (!permissions.viewAuditCenter) {
        res.status(403).json({ error: 'Sem permissão para visualizar auditoria.' });
        return;
      }
      const ctx = getDatabaseContext();
      const logs = await ctx.audit.listByShop(shop.id, { limit: 120 });
      res.json({
        logs: logs.map((l) => ({
          id: l.id,
          barbershopId: l.barbershopId,
          userId: l.userId,
          action: l.action,
          entityType: l.entityType,
          entityId: l.entityId,
          detailsJson: l.detailsJson ?? null,
          createdAt: l.createdAt.toISOString(),
        })),
      });
    } catch (err) {
      console.error('Audit logs failed:', err);
      res.status(500).json({ error: 'Erro ao carregar auditoria.' });
    }
  });

  // -------------------------------------------------------------------------
  // TEAM MEMBERS / RBAC
  // -------------------------------------------------------------------------
  app.get('/api/team-members', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const ctx = getDatabaseContext();
      const rows = await ctx.team.listByShop(shop.id);
      rows.sort((a, b) => a.id - b.id);
      res.json({ members: rows.map((m) => ({ ...m, createdAt: m.createdAt.toISOString() })) });
    } catch (err) {
      console.error('List team members failed:', err);
      res.status(500).json({ error: 'Erro ao carregar equipe e permissões.' });
    }
  });

  app.post('/api/team-members', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const { permissions } = await resolveCallerRoleAndPerms(req, shop);
      if (!permissions.manageTeamPermissions && !permissions.editFinanceRules) {
        res.status(403).json({ error: 'Sem permissão para gerenciar acessos.' });
        return;
      }
      const schema = z.object({
        name: z.string().trim().min(2).max(120),
        email: z.string().trim().email().max(160),
        role: z.enum(['manager', 'financial', 'auditor', 'reception', 'barber']),
        professionalId: z.number().int().positive().nullable().optional(),
        permissionsJson: z.record(z.string(), z.boolean()).nullable().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
        return;
      }
      const ctx = getDatabaseContext();
      const created = await ctx.team.create({
        barbershopId: shop.id,
        userId: null,
        name: parsed.data.name,
        email: parsed.data.email.toLowerCase(),
        role: parsed.data.role,
        professionalId: parsed.data.professionalId ?? null,
        permissionsJson: (parsed.data.permissionsJson as Partial<PermissionMatrix> | null) ?? null,
        isActive: true,
      });
      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        actorName: req.authUser?.name,
        actorRole: 'owner',
        module: 'configuracoes',
        action: 'team_member.created',
        entityType: 'team_member',
        entityId: created.id,
        afterJson: { role: created.role, email: created.email, permissionsJson: created.permissionsJson },
        details: { role: created.role, email: created.email },
        isSandbox: Boolean(shop.isSandbox),
      });
      res.status(201).json({ ...created, createdAt: created.createdAt.toISOString() });
    } catch (err) {
      console.error('Create team member failed:', err);
      res.status(500).json({ error: 'Erro ao adicionar membro.' });
    }
  });

  app.delete('/api/team-members/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const { permissions } = await resolveCallerRoleAndPerms(req, shop);
      if (!permissions.manageTeamPermissions && !permissions.editFinanceRules) {
        res.status(403).json({ error: 'Sem permissão para remover membros.' });
        return;
      }
      const id = Number(req.params['id']);
      const ctx = getDatabaseContext();
      await ctx.team.deactivate(shop.id, id);
      res.json({ ok: true });
    } catch (err) {
      console.error('Delete team member failed:', err);
      res.status(500).json({ error: 'Erro ao remover membro.' });
    }
  });

  // -------------------------------------------------------------------------
  // CASH REGISTERS
  // -------------------------------------------------------------------------
  app.get('/api/cash-registers', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const ctx = getDatabaseContext();
      const regs = await listCashRegistersOp(ctx, shop.id);
      res.json({ registers: regs.slice(0, 50) });
    } catch (err) {
      console.error('List cash registers failed:', err);
      res.status(500).json({ error: 'Erro ao listar caixas.' });
    }
  });

  app.get('/api/cash-registers/current', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const ctx = getDatabaseContext();
      const data = await getCurrentCashRegisterOp(ctx, shop.id);
      res.json(data);
    } catch (err) {
      console.error('Current cash register failed:', err);
      res.status(500).json({ error: 'Erro ao carregar caixa atual.' });
    }
  });

  app.get('/api/cash-registers/:id/movements', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const id = Number(req.params['id']);
      const ctx = getDatabaseContext();
      const data = await getCashRegisterMovementsOp(ctx, shop.id, id);
      if (!data) {
        res.status(404).json({ error: 'Caixa não encontrado.' });
        return;
      }
      res.json(data);
    } catch (err) {
      console.error('Register movements failed:', err);
      res.status(500).json({ error: 'Erro ao carregar movimentações do caixa.' });
    }
  });

  app.post('/api/cash-registers/open', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const { permissions } = await resolveCallerRoleAndPerms(req, shop);
      if (!permissions.openCashRegister) {
        res.status(403).json({ error: 'Sem permissão para abrir o caixa.' });
        return;
      }
      const schema = z.object({
        openingBalanceCents: z.number().int().min(0).max(100000000),
        openingNotes: z.string().max(400).optional().default(''),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Valor de abertura inválido.' });
        return;
      }

      const ctx = getDatabaseContext();
      const reg = await openCashRegisterOp(ctx, {
        barbershopId: shop.id,
        userId: req.authUser?.id ?? null,
        userName: req.authUser?.name ?? 'Operador',
        openingBalanceCents: parsed.data.openingBalanceCents,
        openingNotes: parsed.data.openingNotes,
      });

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        action: 'cash_register.opened',
        entityType: 'cash_register',
        entityId: reg.id,
        details: { code: reg.code, openingBalanceCents: reg.openingBalanceCents },
      });

      res.status(201).json(reg);
    } catch (err: unknown) {
      const e = err as { status?: number; statusCode?: number; code?: string; message?: string };
      if (e.code === '23505') {
        res.status(409).json({ error: 'Já existe um caixa aberto para este estabelecimento.' });
        return;
      }
      const status = e.status ?? e.statusCode;
      if (status) {
        res.status(status).json({ error: e.message });
        return;
      }
      console.error('Open cash register failed:', err);
      res.status(500).json({ error: 'Erro ao abrir caixa.' });
    }
  });

  app.post('/api/cash-registers/:id/movements', requireAuth, async (req: AuthRequest, res) => {
    let resolvedShopForAudit: BarbershopEntity | null = null;
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      resolvedShopForAudit = shop;
      const { permissions } = await resolveCallerRoleAndPerms(req, shop);
      if (!permissions.openCashRegister && !permissions.closeCashRegister) {
        res.status(403).json({ error: 'Sem permissão para movimentar o caixa.' });
        return;
      }
      const id = Number(req.params['id']);
      const schema = z.object({
        type: z.enum(['bleed', 'supply', 'manual_in', 'manual_out']),
        method: paymentMethodEnum.optional().default('cash'),
        amountCents: z.number().int().positive('Informe um valor maior que zero.').max(100000000),
        reason: z.string().trim().min(3, 'Informe uma justificativa com ao menos 3 caracteres.').max(400),
        originOrDest: z.string().max(160).optional().default(''),
        idempotencyKey: z.string().max(120).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
        return;
      }

      const d = parsed.data;
      const ctx = getDatabaseContext();
      const result = await recordCashMovementOp(ctx, {
        barbershopId: shop.id,
        cashRegisterId: id,
        userId: req.authUser?.id ?? null,
        userName: req.authUser?.name ?? 'Operador',
        type: d.type,
        method: d.method,
        amountCents: d.amountCents,
        reason: d.reason,
        originOrDest: d.originOrDest,
        idempotencyKey: d.idempotencyKey,
      });

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        action: `cash_register.${d.type}`,
        entityType: 'cash_movement',
        entityId: result.id,
        details: { amountCents: d.amountCents, reason: d.reason },
      });

      res.status(201).json(result);
    } catch (err: unknown) {
      const e = err as { status?: number; statusCode?: number; message?: string };
      const status = e.status ?? e.statusCode;
      if (status === 409) {
        await recordAudit({
          barbershopId: resolvedShopForAudit?.id ?? null,
          userId: req.authUser?.id,
          actorName: req.authUser?.name,
          module: 'caixa',
          action: 'cash_register.closed_edit_rejected',
          entityType: 'cash_register',
          entityId: req.params['id'],
          reason: e.message || 'Tentativa de movimentar caixa fechado',
          afterJson: { status: 'Recusado', payload: req.body },
          isSandbox: Boolean(resolvedShopForAudit?.isSandbox),
        });
      }
      if (status) {
        res.status(status).json({ error: e.message });
        return;
      }
      console.error('Cash movement failed:', err);
      res.status(500).json({ error: 'Erro ao registrar movimentação.' });
    }
  });

  app.post('/api/cash-registers/:id/close', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const { permissions, role } = await resolveCallerRoleAndPerms(req, shop);
      if (!permissions.closeCashRegister) {
        res.status(403).json({ error: 'Sem permissão para fechar o caixa.' });
        return;
      }
      const id = Number(req.params['id']);
      const schema = z.object({
        countedCashCents: z.number().int().min(0).max(100000000),
        divergenceReason: z.string().max(500).optional().default(''),
        blindMode: z.boolean().optional().default(false),
        denominationsJson: z.record(z.string(), z.number().int().min(0).max(100000)).nullable().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Valor contado inválido.' });
        return;
      }

      const ctx = getDatabaseContext();
      const closed = await closeCashRegisterOp(ctx, {
        barbershopId: shop.id,
        cashRegisterId: id,
        userId: req.authUser?.id ?? null,
        userName: req.authUser?.name ?? 'Operador',
        canApproveDivergence: Boolean(permissions.approveCashDivergence),
        countedCashCents: parsed.data.countedCashCents,
        divergenceReason: parsed.data.divergenceReason,
        blindMode: parsed.data.blindMode,
        denominationsJson: parsed.data.denominationsJson ?? null,
      });

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        actorName: req.authUser?.name,
        actorRole: role,
        module: 'caixa',
        action: 'cash_register.closed',
        entityType: 'cash_register',
        entityId: closed.id,
        reason: closed.divergenceReason,
        beforeJson: { status: 'open', expectedCashCents: closed.expectedCashCents },
        afterJson: {
          status: 'closed',
          countedCashCents: closed.countedCashCents,
          divergenceCents: closed.divergenceCents,
          blindMode: closed.blindMode,
          alertsCount: Array.isArray(closed.alertsSnapshotJson) ? closed.alertsSnapshotJson.length : 0,
        },
        details: {
          expectedCashCents: closed.expectedCashCents,
          countedCashCents: closed.countedCashCents,
          divergenceCents: closed.divergenceCents,
          divergenceReason: closed.divergenceReason,
          blindMode: closed.blindMode,
        },
        isSandbox: Boolean(shop.isSandbox),
      });

      res.json(closed);
    } catch (err: unknown) {
      const e = err as { status?: number; statusCode?: number; message?: string };
      const status = e.status ?? e.statusCode;
      if (status) {
        res.status(status).json({ error: e.message });
        return;
      }
      console.error('Close cash register failed:', err);
      res.status(500).json({ error: 'Erro ao fechar caixa.' });
    }
  });

  app.post('/api/cash-registers/:id/adjust', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const { permissions } = await resolveCallerRoleAndPerms(req, shop);
      if (!permissions.authorizeRefunds && !permissions.editFinanceRules) {
        res.status(403).json({ error: 'Sem permissão para registrar ajuste em caixa fechado.' });
        return;
      }
      const id = Number(req.params['id']);
      const schema = z.object({
        amountCents: z.number().int().refine((v) => v !== 0, { message: 'O valor do ajuste não pode ser zero.' }),
        reason: z.string().trim().min(5, 'Justificativa obrigatória para ajuste pós-fechamento.').max(400),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
        return;
      }

      const ctx = getDatabaseContext();
      const mov = await adjustCashRegisterOp(ctx, {
        barbershopId: shop.id,
        cashRegisterId: id,
        userId: req.authUser?.id ?? null,
        userName: req.authUser?.name ?? 'Gestor',
        amountCents: parsed.data.amountCents,
        reason: parsed.data.reason,
      });

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        action: 'cash_register.adjusted',
        entityType: 'cash_register',
        entityId: id,
        details: { amountCents: parsed.data.amountCents, reason: parsed.data.reason },
      });

      res.status(201).json(mov);
    } catch (err: unknown) {
      const e = err as { status?: number; statusCode?: number; message?: string };
      const status = e.status ?? e.statusCode;
      if (status) {
        res.status(status).json({ error: e.message });
        return;
      }
      console.error('Adjust cash register failed:', err);
      res.status(500).json({ error: 'Erro ao registrar ajuste.' });
    }
  });

  // -------------------------------------------------------------------------
  // ORDERS (COMANDAS) & PDV
  // -------------------------------------------------------------------------
  app.get('/api/orders', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const list = await fetchFullOrdersOp(getDatabaseContext(), shop.id);
      res.json({ orders: list });
    } catch (err) {
      console.error('List orders failed:', err);
      res.status(500).json({ error: 'Erro ao listar comandas e vendas.' });
    }
  });

  app.get('/api/orders/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const id = Number(req.params['id']);
      const list = await fetchFullOrdersOp(getDatabaseContext(), shop.id, id);
      if (!list[0]) {
        res.status(404).json({ error: 'Comanda não encontrada.' });
        return;
      }
      res.json(list[0]);
    } catch (err) {
      console.error('Get order failed:', err);
      res.status(500).json({ error: 'Erro ao carregar comanda.' });
    }
  });

  app.post('/api/orders', requireAuth, async (req: AuthRequest, res) => {
    let auditShop: BarbershopEntity | null = null;
    let auditRole = 'owner';
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      auditShop = shop;
      const { role, permissions, config } = await resolveCallerRoleAndPerms(req, shop);
      auditRole = role;
      if (!permissions.createSales) {
        await recordAudit({
          barbershopId: shop.id,
          userId: req.authUser?.id,
          actorName: req.authUser?.name,
          actorRole: role,
          module: 'pdv',
          action: 'auth.permission_denied',
          entityType: 'order',
          reason: 'Tentativa de criar venda sem permissão createSales',
          afterJson: { status: 'Recusado', payload: req.body },
          isSandbox: Boolean(shop.isSandbox),
        });
        res.status(403).json({ error: 'Sem permissão para criar vendas ou comandas.' });
        return;
      }
      const schema = z.object({
        type: z.enum(['tab', 'pos']).default('tab'),
        clientId: z.number().int().positive().nullable().optional(),
        clientName: z.string().trim().max(120).optional(),
        appointmentId: z.number().int().positive().nullable().optional(),
        professionalId: z.number().int().positive().nullable().optional(),
        discountCents: z.number().int().min(0).max(10000000).optional().default(0),
        discountReason: z.string().max(240).optional().default(''),
        exceptionalDiscountApproved: z.boolean().optional().default(false),
        exceptionalDiscountReason: z.string().max(240).optional().default(''),
        couponDiscountCents: z.number().int().min(0).max(10000000).optional().default(0),
        promotionDiscountCents: z.number().int().min(0).max(10000000).optional().default(0),
        surchargeCents: z.number().int().min(0).max(10000000).optional().default(0),
        tipCents: z.number().int().min(0).max(10000000).optional().default(0),
        notes: z.string().max(500).optional().default(''),
        effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        idempotencyKey: z.string().max(120).optional(),
        correlationId: z.string().max(120).optional(),
        items: z
          .array(
            z.object({
              itemType: z.enum(['service', 'product']),
              serviceId: z.number().int().positive().nullable().optional(),
              productId: z.number().int().positive().nullable().optional(),
              professionalId: z.number().int().positive().nullable().optional(),
              quantity: z.number().int().min(1).max(100).default(1),
              unitPriceCents: z.number().int().min(0).max(10000000).optional(),
              discountCents: z.number().int().min(0).max(10000000).optional().default(0),
            }),
          )
          .optional()
          .default([]),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
        return;
      }

      const { order, discountAudit } = await createOrderOp(getDatabaseContext(), {
        shop,
        userId: req.authUser?.id ?? null,
        userName: req.authUser?.name ?? 'Operador',
        role,
        config,
        input: parsed.data,
      });

      if (discountAudit) {
        await recordAudit({
          barbershopId: shop.id,
          userId: req.authUser?.id,
          actorName: req.authUser?.name,
          actorRole: role,
          module: 'pdv',
          action: 'order.exceptional_discount_approved',
          entityType: 'order',
          entityId: order.id,
          reason: discountAudit.reason,
          afterJson: discountAudit as unknown as Record<string, unknown>,
          isSandbox: Boolean(shop.isSandbox),
        });
      }

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        actorName: req.authUser?.name,
        actorRole: role,
        module: order.type === 'pos' ? 'pdv' : 'comandas',
        action: 'order.created',
        entityType: 'order',
        entityId: order.id,
        afterJson: {
          code: order.code,
          type: order.type,
          clientName: order.clientName,
          totalCents: order.totalCents,
          discountCents: order.discountCents,
          status: order.status,
        },
        isSandbox: Boolean(shop.isSandbox),
      });

      res.status(201).json(order);
    } catch (err: unknown) {
      if (err instanceof ErpOperationError) {
        if (err.rejectedAudit && auditShop) {
          await recordAudit({
            barbershopId: auditShop.id,
            userId: req.authUser?.id,
            actorName: req.authUser?.name,
            actorRole: auditRole,
            module: 'pdv',
            action: err.rejectedAudit.action,
            entityType: 'order',
            reason: err.rejectedAudit.reason,
            afterJson: err.rejectedAudit.afterJson,
            isSandbox: Boolean(auditShop.isSandbox),
          });
        }
        res.status(err.status).json({ error: err.message });
        return;
      }
      const e = err as { status?: number; statusCode?: number; message?: string };
      if (e.status || e.statusCode) {
        res.status((e.status ?? e.statusCode)!).json({ error: e.message });
        return;
      }
      console.error('Create order failed:', err);
      res.status(500).json({ error: 'Erro ao criar comanda ou venda.' });
    }
  });

  app.post('/api/orders/:id/items', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const { role, permissions, config } = await resolveCallerRoleAndPerms(req, shop);
      if (!permissions.createSales) {
        res.status(403).json({ error: 'Sem permissão para alterar itens.' });
        return;
      }
      const orderId = Number(req.params['id']);
      const schema = z.object({
        itemType: z.enum(['service', 'product']),
        serviceId: z.number().int().positive().nullable().optional(),
        productId: z.number().int().positive().nullable().optional(),
        professionalId: z.number().int().positive().nullable().optional(),
        quantity: z.number().int().min(1).max(100).default(1),
        unitPriceCents: z.number().int().min(0).max(10000000).optional(),
        discountCents: z.number().int().min(0).max(10000000).optional().default(0),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Item inválido.' });
        return;
      }
      const updated = await addOrderItemOp(getDatabaseContext(), {
        shop,
        orderId,
        role,
        config,
        item: parsed.data,
      });
      res.status(201).json(updated);
    } catch (err: unknown) {
      if (err instanceof ErpOperationError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      const e = err as { status?: number; statusCode?: number; message?: string };
      if (e.status || e.statusCode) {
        res.status((e.status ?? e.statusCode)!).json({ error: e.message });
        return;
      }
      console.error('Add order item failed:', err);
      res.status(500).json({ error: 'Erro ao adicionar item.' });
    }
  });

  app.delete('/api/orders/:id/items/:itemId', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const { role, permissions, config } = await resolveCallerRoleAndPerms(req, shop);
      if (!permissions.createSales) {
        res.status(403).json({ error: 'Sem permissão para remover itens.' });
        return;
      }
      const orderId = Number(req.params['id']);
      const itemId = Number(req.params['itemId']);
      const updated = await removeOrderItemOp(getDatabaseContext(), {
        shop,
        orderId,
        itemId,
        role,
        config,
      });
      res.json(updated);
    } catch (err: unknown) {
      if (err instanceof ErpOperationError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      const e = err as { status?: number; statusCode?: number; message?: string };
      if (e.status || e.statusCode) {
        res.status((e.status ?? e.statusCode)!).json({ error: e.message });
        return;
      }
      console.error('Remove order item failed:', err);
      res.status(500).json({ error: 'Erro ao remover item.' });
    }
  });

  app.patch('/api/orders/:id', requireAuth, async (req: AuthRequest, res) => {
    let auditShop: BarbershopEntity | null = null;
    let auditRole = 'owner';
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      auditShop = shop;
      const { role, permissions, config } = await resolveCallerRoleAndPerms(req, shop);
      auditRole = role;
      if (!permissions.createSales) {
        res.status(403).json({ error: 'Sem permissão para alterar comanda.' });
        return;
      }
      const orderId = Number(req.params['id']);
      const schema = z.object({
        discountCents: z.number().int().min(0).max(10000000).optional(),
        discountReason: z.string().max(240).optional(),
        exceptionalDiscountApproved: z.boolean().optional().default(false),
        exceptionalDiscountReason: z.string().max(240).optional(),
        surchargeCents: z.number().int().min(0).max(10000000).optional(),
        tipCents: z.number().int().min(0).max(10000000).optional(),
        notes: z.string().max(500).optional(),
        clientId: z.number().int().positive().nullable().optional(),
        clientName: z.string().max(120).optional(),
        status: z.enum(['open', 'in_progress', 'awaiting_payment']).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Dados inválidos.' });
        return;
      }

      const { order, approvalCreated } = await updateOrderOp(getDatabaseContext(), {
        shop,
        orderId,
        userId: req.authUser?.id ?? null,
        userName: req.authUser?.name ?? 'Operador',
        role,
        config,
        patch: parsed.data,
      });

      if (approvalCreated) {
        await recordAudit({
          barbershopId: shop.id,
          userId: req.authUser?.id,
          actorName: req.authUser?.name,
          actorRole: role,
          module: 'pdv',
          action: 'order.exceptional_discount_approved',
          entityType: 'order',
          entityId: orderId,
          reason: approvalCreated.reason,
          afterJson: approvalCreated as unknown as Record<string, unknown>,
          isSandbox: Boolean(shop.isSandbox),
        });
      }

      res.json(order);
    } catch (err: unknown) {
      if (err instanceof ErpOperationError) {
        if (err.rejectedAudit && auditShop) {
          await recordAudit({
            barbershopId: auditShop.id,
            userId: req.authUser?.id,
            actorName: req.authUser?.name,
            actorRole: auditRole,
            module: 'pdv',
            action: err.rejectedAudit.action,
            entityType: 'order',
            entityId: req.params['id'],
            reason: err.rejectedAudit.reason,
            afterJson: err.rejectedAudit.afterJson,
            isSandbox: Boolean(auditShop.isSandbox),
          });
        }
        res.status(err.status).json({ error: err.message });
        return;
      }
      const e = err as { status?: number; statusCode?: number; message?: string };
      if (e.status || e.statusCode) {
        res.status((e.status ?? e.statusCode)!).json({ error: e.message });
        return;
      }
      console.error('Patch order failed:', err);
      res.status(500).json({ error: 'Erro ao atualizar comanda.' });
    }
  });

  app.post('/api/orders/:id/payments', requireAuth, async (req: AuthRequest, res) => {
    let auditShop: BarbershopEntity | null = null;
    let auditRole = 'owner';
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      auditShop = shop;
      const { role, permissions, config } = await resolveCallerRoleAndPerms(req, shop);
      auditRole = role;
      if (!permissions.createSales) {
        await recordAudit({
          barbershopId: shop.id,
          userId: req.authUser?.id,
          actorName: req.authUser?.name,
          actorRole: role,
          module: 'pdv',
          action: 'auth.permission_denied',
          entityType: 'order',
          entityId: req.params['id'],
          reason: 'Tentativa de receber pagamento sem permissão createSales',
          afterJson: { status: 'Recusado' },
          isSandbox: Boolean(shop.isSandbox),
        });
        res.status(403).json({ error: 'Sem permissão para registrar pagamentos.' });
        return;
      }
      const orderId = Number(req.params['id']);
      const schema = z.object({
        payments: z
          .array(
            z.object({
              method: paymentMethodEnum,
              amountCents: z.number().int().positive('Informe um valor positivo.').max(100000000),
              tenderedCents: z.number().int().min(0).max(100000000).optional(),
              installments: z.number().int().min(1).max(12).optional().default(1),
              cardBrand: z.string().max(40).optional().nullable(),
              cardAcquirer: z.string().max(40).optional().nullable(),
              anticipateCard: z.boolean().optional().default(false),
              giftCardCode: z.string().max(40).optional().nullable(),
              idempotencyKey: z.string().max(120).optional(),
            }),
          )
          .min(1, 'Informe ao menos uma forma de pagamento.'),
        allowPartial: z.boolean().optional().default(false),
        partialDueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
        requireFullSettlement: z.boolean().optional(),
        correlationId: z.string().max(120).optional(),
        anticipateFutureAppointment: z.boolean().optional().default(false),
        anticipationReason: z.string().max(400).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Pagamento inválido.' });
        return;
      }

      const outcome = await recordOrderPaymentsOp(getDatabaseContext(), {
        shop,
        orderId,
        userId: req.authUser?.id ?? null,
        userName: req.authUser?.name ?? 'Operador',
        role,
        config,
        input: parsed.data,
      });

      const order = outcome.order;
      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        actorName: req.authUser?.name,
        actorRole: role,
        module: order?.type === 'pos' ? 'pdv' : 'comandas',
        action: 'order.payment_recorded',
        entityType: 'order',
        entityId: orderId,
        afterJson: {
          code: order?.code,
          status: order?.status,
          totalCents: order?.totalCents,
          paidCents: order?.paidCents,
          balanceCents: order?.balanceCents,
          paymentsCount: outcome.createdPayments.length,
        },
        details: {
          paidCents: order?.paidCents,
          paymentsCount: outcome.createdPayments.length,
        },
        isSandbox: Boolean(shop.isSandbox),
      });

      res.status(201).json(order);
    } catch (err: unknown) {
      if (err instanceof ErpOperationError) {
        if (err.rejectedAudit && auditShop) {
          await recordAudit({
            barbershopId: auditShop.id,
            userId: req.authUser?.id,
            actorName: req.authUser?.name,
            actorRole: auditRole,
            module: 'pdv',
            action: err.rejectedAudit.action,
            entityType: 'order',
            entityId: req.params['id'],
            reason: err.rejectedAudit.reason,
            afterJson: err.rejectedAudit.afterJson,
            isSandbox: Boolean(auditShop.isSandbox),
          });
        }
        res.status(err.status).json({ error: err.message });
        return;
      }
      const e = err as { status?: number; statusCode?: number; message?: string };
      if (e.status || e.statusCode) {
        res.status((e.status ?? e.statusCode)!).json({ error: e.message });
        return;
      }
      console.error('Order payment failed:', err);
      res.status(500).json({ error: 'Erro ao registrar pagamento.' });
    }
  });

  app.post('/api/orders/:id/cancel', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const { role } = await resolveCallerRoleAndPerms(req, shop);
      const orderId = Number(req.params['id']);
      const schema = z.object({
        reason: z.string().trim().min(3, 'Informe o motivo do cancelamento.').max(400),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Motivo obrigatório.' });
        return;
      }

      const full = await cancelOrderOp(getDatabaseContext(), {
        barbershopId: shop.id,
        orderId,
        reason: parsed.data.reason,
      });

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        actorName: req.authUser?.name,
        actorRole: role,
        module: 'comandas',
        action: 'order.canceled',
        entityType: 'order',
        entityId: orderId,
        reason: parsed.data.reason,
        afterJson: { code: full?.code, clientName: full?.clientName, status: 'Cancelado' },
        details: { reason: parsed.data.reason },
        isSandbox: Boolean(shop.isSandbox),
      });
      res.json(full);
    } catch (err: unknown) {
      if (err instanceof ErpOperationError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      const e = err as { status?: number; statusCode?: number; message?: string };
      if (e.status || e.statusCode) {
        res.status((e.status ?? e.statusCode)!).json({ error: e.message });
        return;
      }
      console.error('Cancel order failed:', err);
      res.status(500).json({ error: 'Erro ao cancelar comanda.' });
    }
  });

  app.post('/api/orders/:id/refund', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const { role, permissions } = await resolveCallerRoleAndPerms(req, shop);
      if (!permissions.authorizeRefunds) {
        await recordAudit({
          barbershopId: shop.id,
          userId: req.authUser?.id,
          actorName: req.authUser?.name,
          actorRole: role,
          module: 'comandas',
          action: 'auth.permission_denied',
          entityType: 'order',
          entityId: req.params['id'],
          reason: 'Tentativa de estorno sem permissão authorizeRefunds',
          afterJson: { status: 'Recusado' },
          isSandbox: Boolean(shop.isSandbox),
        });
        res.status(403).json({ error: 'Sem permissão para autorizar estornos.' });
        return;
      }
      const orderId = Number(req.params['id']);
      const schema = z.object({
        reason: z.string().trim().min(5, 'Justificativa obrigatória para estorno.').max(400),
        refundType: z.enum(['full_return', 'payment_only', 'partial_return']).optional().default('full_return'),
        resaleCondition: z.boolean().default(false),
        returnToStoreCredit: z.boolean().default(false),
        refundAmountCents: z.number().int().positive().optional(),
        paymentIds: z.array(z.number().int().positive()).optional(),
        itemReturns: z
          .array(z.object({ orderItemId: z.number().int().positive(), quantity: z.number().int().positive() }))
          .optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
        return;
      }

      const { order: full, refundSummary } = await refundOrderOp(getDatabaseContext(), {
        barbershopId: shop.id,
        orderId,
        userId: req.authUser?.id ?? null,
        userName: req.authUser?.name ?? 'Gestor',
        input: parsed.data,
      });

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        actorName: req.authUser?.name,
        actorRole: role,
        module: 'comandas',
        action: 'order.refunded',
        entityType: 'order',
        entityId: orderId,
        reason: parsed.data.reason,
        beforeJson: refundSummary.beforeState,
        afterJson: {
          code: refundSummary.code,
          clientName: refundSummary.clientName,
          refundType: refundSummary.refundType,
          refundedCents: refundSummary.refundedNow,
          totalCents: full?.totalCents,
          differenceCents: full?.balanceCents ?? 0,
          status: full?.status === 'refunded' ? 'Estornado' : full?.status,
        },
        details: {
          reason: parsed.data.reason,
          refundType: refundSummary.refundType,
          refundedNow: refundSummary.refundedNow,
          resaleCondition: parsed.data.resaleCondition,
          returnToStoreCredit: parsed.data.returnToStoreCredit,
        },
        isSandbox: Boolean(shop.isSandbox),
      });

      res.json(full);
    } catch (err: unknown) {
      if (err instanceof ErpOperationError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      const e = err as { status?: number; statusCode?: number; message?: string };
      if (e.status || e.statusCode) {
        res.status((e.status ?? e.statusCode)!).json({ error: e.message });
        return;
      }
      console.error('Refund order failed:', err);
      res.status(500).json({ error: 'Erro ao estornar comanda.' });
    }
  });

  // DEF-012: Safe diagnostic + dry-run simulation + audited repair for historical refunded orders
  app.post('/api/finance/orders/diagnose-refunds', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const { role, permissions } = await resolveCallerRoleAndPerms(req, shop);
      if (!permissions.authorizeRefunds && !permissions.runIntegrityChecks) {
        res.status(403).json({ error: 'Sem permissão para diagnosticar estornos.' });
        return;
      }
      const simulate = req.body?.simulate !== false;
      const impacted = await diagnoseRefundsOp(
        getDatabaseContext(),
        shop.id,
        simulate,
        Boolean(permissions.authorizeRefunds),
      );

      if (!simulate && impacted.length > 0) {
        await recordAudit({
          barbershopId: shop.id,
          userId: req.authUser?.id,
          actorName: req.authUser?.name,
          actorRole: role,
          module: 'integridade',
          action: 'order.refund_state_repaired',
          entityType: 'order_batch',
          reason: 'Correção auditada de estados históricos de estorno (DEF-012)',
          afterJson: { count: impacted.length, impacted },
          isSandbox: Boolean(shop.isSandbox),
        });
      }

      res.json({
        simulate,
        impactedCount: impacted.length,
        impacted,
        repaired: !simulate && impacted.length > 0,
      });
    } catch (err: unknown) {
      if (err instanceof ErpOperationError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Diagnose refunds failed:', err);
      res.status(500).json({ error: 'Erro ao diagnosticar estornos.' });
    }
  });

  // -------------------------------------------------------------------------
  // EXPENSE CATEGORIES & FINANCIAL ENTRIES (AP / AR / RECEITAS / DESPESAS)
  // -------------------------------------------------------------------------
  app.get('/api/finance/categories', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const ctx = getDatabaseContext();
      await ensureDefaultExpenseCategoriesOp(ctx, shop.id);
      const rows = await ctx.financial.listCategories(shop.id);
      rows.sort((a, b) => a.name.localeCompare(b.name));
      res.json({ categories: rows });
    } catch (err) {
      console.error('List categories failed:', err);
      res.status(500).json({ error: 'Erro ao carregar categorias.' });
    }
  });

  app.post('/api/finance/categories', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const schema = z.object({
        name: z.string().trim().min(2).max(80),
        type: z.enum(['operational', 'cost_of_goods', 'tax', 'commission', 'fee', 'other']).default('operational'),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().default('#6842FF'),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Dados inválidos.' });
        return;
      }
      const created = await getDatabaseContext().financial.createCategory(shop.id, {
        ...parsed.data,
        isDefault: false,
      });
      res.status(201).json(created);
    } catch (err) {
      console.error('Create category failed:', err);
      res.status(500).json({ error: 'Erro ao criar categoria.' });
    }
  });

  app.get('/api/finance/entries', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const list = await fetchEntriesWithCategoriesOp(getDatabaseContext(), shop.id);
      const kind = req.query['kind'];
      const filtered = kind === 'payable' || kind === 'receivable' ? list.filter((e) => e.kind === kind) : list;
      res.json({ entries: filtered });
    } catch (err) {
      console.error('List entries failed:', err);
      res.status(500).json({ error: 'Erro ao carregar lançamentos.' });
    }
  });

  app.post('/api/finance/entries', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const { permissions } = await resolveCallerRoleAndPerms(req, shop);
      if (!permissions.registerExpenses) {
        res.status(403).json({ error: 'Sem permissão para criar lançamentos financeiros.' });
        return;
      }
      const schema = z.object({
        kind: z.enum(['payable', 'receivable']),
        categoryId: z.number().int().positive().nullable().optional(),
        description: z.string().trim().min(2).max(180),
        counterparty: z.string().max(120).optional().default(''),
        amountCents: z.number().int().positive().max(100000000),
        competenceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        paymentMethod: paymentMethodEnum.nullable().optional(),
        recurrence: recurrenceEnum.default('once'),
        occurrences: z.number().int().min(1).max(24).optional().default(1),
        paidImmediately: z.boolean().optional().default(false),
        notes: z.string().max(500).optional().default(''),
        idempotencyKey: z.string().max(120).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
        return;
      }
      const d = parsed.data;
      const created = await createFinancialEntriesOp(getDatabaseContext(), {
        barbershopId: shop.id,
        userId: req.authUser?.id ?? null,
        kind: d.kind,
        categoryId: d.categoryId ?? null,
        description: d.description,
        counterparty: d.counterparty,
        amountCents: d.amountCents,
        competenceDate: d.competenceDate,
        dueDate: d.dueDate,
        paymentMethod: d.paymentMethod ?? null,
        recurrence: d.recurrence,
        occurrences: d.occurrences,
        paidImmediately: d.paidImmediately,
        notes: d.notes,
        idempotencyKey: d.idempotencyKey,
      });

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        action: 'financial_entry.created',
        entityType: 'financial_entry',
        entityId: created[0]?.['id'] as number | undefined,
        details: { kind: d.kind, amountCents: d.amountCents, recurrence: d.recurrence, occurrences: created.length },
      });

      res.status(201).json({ entries: created });
    } catch (err) {
      console.error('Create entry failed:', err);
      res.status(500).json({ error: 'Erro ao criar lançamento.' });
    }
  });

  app.post('/api/finance/entries/:id/pay', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const { permissions } = await resolveCallerRoleAndPerms(req, shop);
      if (!permissions.registerExpenses) {
        res.status(403).json({ error: 'Sem permissão para dar baixa em lançamentos financeiros.' });
        return;
      }
      const id = Number(req.params['id']);
      const schema = z.object({
        amountCents: z.number().int().positive().max(100000000),
        interestCents: z.number().int().min(0).max(10000000).optional().default(0),
        fineCents: z.number().int().min(0).max(10000000).optional().default(0),
        discountCents: z.number().int().min(0).max(10000000).optional().default(0),
        paidDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        paymentMethod: paymentMethodEnum.default('pix'),
        registerInCash: z.boolean().optional().default(false),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Dados de baixa inválidos.' });
        return;
      }
      const d = parsed.data;
      const paidDate = d.paidDate || getTodayKeyInZone(DEFAULT_TIMEZONE);

      const updated = await payFinancialEntryOp(getDatabaseContext(), {
        barbershopId: shop.id,
        entryId: id,
        userId: req.authUser?.id ?? null,
        userName: req.authUser?.name ?? 'Operador',
        amountCents: d.amountCents,
        interestCents: d.interestCents,
        fineCents: d.fineCents,
        discountCents: d.discountCents,
        paidDate,
        paymentMethod: d.paymentMethod,
        registerInCash: d.registerInCash,
      });

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        action: 'financial_entry.paid',
        entityType: 'financial_entry',
        entityId: updated['id'] as number | undefined,
        details: { amountCents: d.amountCents, status: updated['status'] },
      });

      res.json(updated);
    } catch (err: unknown) {
      const e = err as { status?: number; statusCode?: number; message?: string };
      const status = e.status ?? e.statusCode;
      if (status) {
        res.status(status).json({ error: e.message });
        return;
      }
      console.error('Pay entry failed:', err);
      res.status(500).json({ error: 'Erro ao registrar baixa.' });
    }
  });

  app.post('/api/finance/entries/:id/cancel', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const id = Number(req.params['id']);
      const updated = await getDatabaseContext().financial.updateEntry(shop.id, id, { status: 'canceled' });
      if (!updated) {
        res.status(404).json({ error: 'Lançamento não encontrado.' });
        return;
      }
      res.json(updated);
    } catch (err) {
      console.error('Cancel entry failed:', err);
      res.status(500).json({ error: 'Erro ao cancelar lançamento.' });
    }
  });

  // -------------------------------------------------------------------------
  // COMMISSIONS (RULES, SUMMARY & PAYOUTS)
  // -------------------------------------------------------------------------
  app.get('/api/finance/commission-rules', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const rows = await getDatabaseContext().commissions.listRules(shop.id);
      rows.sort((a, b) => a.priority - b.priority || a.id - b.id);
      res.json({ rules: rows });
    } catch (err) {
      console.error('List commission rules failed:', err);
      res.status(500).json({ error: 'Erro ao carregar regras de comissão.' });
    }
  });

  app.post('/api/finance/commission-rules', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const { permissions } = await resolveCallerRoleAndPerms(req, shop);
      if (!permissions.editFinanceRules) {
        res.status(403).json({ error: 'Sem permissão para criar regras de comissão.' });
        return;
      }
      const schema = z.object({
        professionalId: z.number().int().positive().nullable().optional(),
        itemType: z.enum(['service', 'product']).default('service'),
        serviceId: z.number().int().positive().nullable().optional(),
        productId: z.number().int().positive().nullable().optional(),
        ruleType: z.enum(['percent', 'fixed']).default('percent'),
        percentRate: z.number().int().min(0).max(100).default(50),
        fixedCents: z.number().int().min(0).max(10000000).default(0),
        progressiveTiersJson: z
          .array(z.object({ minRevenueCents: z.number().int().min(0), ratePercent: z.number().int().min(0).max(100) }))
          .optional()
          .default([]),
        dayKeysJson: z.array(z.enum(['0', '1', '2', '3', '4', '5', '6'])).optional().default([]),
        startHour: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(),
        endHour: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(),
        priority: z.number().int().min(1).max(999).default(100),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Regra inválida.' });
        return;
      }
      const created = await getDatabaseContext().commissions.createRule(shop.id, {
        professionalId: parsed.data.professionalId ?? null,
        itemType: parsed.data.itemType,
        serviceId: parsed.data.serviceId ?? null,
        productId: parsed.data.productId ?? null,
        ruleType: parsed.data.ruleType,
        percentRate: parsed.data.percentRate,
        fixedCents: parsed.data.fixedCents,
        progressiveTiersJson: parsed.data.progressiveTiersJson,
        dayKeysJson: parsed.data.dayKeysJson,
        startHour: parsed.data.startHour ?? null,
        endHour: parsed.data.endHour ?? null,
        priority: parsed.data.priority,
        isActive: true,
      });
      res.status(201).json(created);
    } catch (err) {
      console.error('Create commission rule failed:', err);
      res.status(500).json({ error: 'Erro ao criar regra de comissão.' });
    }
  });

  app.delete('/api/finance/commission-rules/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const id = Number(req.params['id']);
      await getDatabaseContext().commissions.deleteRule(shop.id, id);
      res.json({ ok: true });
    } catch (err) {
      console.error('Delete commission rule failed:', err);
      res.status(500).json({ error: 'Erro ao remover regra.' });
    }
  });

  app.get('/api/finance/commissions/summary', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const ctx = getDatabaseContext();
      const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE);
      const monthDef = currentMonthRange(todayKey);
      const periodStart = String(req.query['startDate'] || monthDef.start);
      const periodEnd = String(req.query['endDate'] || monthDef.end);

      const [profs, allOrders, apptPage, allPayouts] = await Promise.all([
        ctx.professionals.listByShop(shop.id),
        fetchFullOrdersOp(ctx, shop.id),
        ctx.appointments.listByShop(shop.id, { limit: 1000 }),
        ctx.commissions.listPayouts(shop.id),
      ]);
      profs.sort((a, b) => a.id - b.id);
      const appts = apptPage.items;
      const payouts = allPayouts.filter((p) => p.status !== 'canceled');

      const paidItemKeys = new Set<string>();
      for (const pay of payouts) {
        const keys = Array.isArray(pay.itemIdsJson) ? pay.itemIdsJson : [];
        for (const k of keys) paidItemKeys.add(k);
      }

      const linkedApptIds = new Set(allOrders.filter((o) => o.appointmentId).map((o) => o.appointmentId!));

      const summaries = profs.map((prof) => {
        let servicesCount = 0;
        let productsCount = 0;
        let grossCents = 0;
        let commissionCents = 0;
        let unpaidCommissionCents = 0;
        let paidCommissionCents = 0;
        const unpaidItemKeys: string[] = [];
        const lineItems: { key: string; date: string; description: string; type: 'service' | 'product'; totalCents: number; commissionCents: number; paid: boolean }[] = [];

        for (const o of allOrders) {
          if (o.status === 'canceled' || o.status === 'refunded') continue;
          if (o.effectiveDate < periodStart || o.effectiveDate > periodEnd) continue;
          for (const it of o.items) {
            if (it.professionalId !== prof.id) continue;
            const netQty = Math.max(0, it.quantity - it.returnedQuantity);
            if (netQty <= 0) continue;
            const ratio = it.quantity > 0 ? netQty / it.quantity : 0;
            const key = `oi:${it.id}`;
            const isPaid = paidItemKeys.has(key);
            const itemTotal = roundCents(it.totalCents * ratio);
            const itemComm = roundCents(it.commissionCents * ratio);
            if (it.itemType === 'service') servicesCount += netQty;
            else productsCount += netQty;
            grossCents += itemTotal;
            commissionCents += itemComm;
            if (isPaid) paidCommissionCents += itemComm;
            else {
              unpaidCommissionCents += itemComm;
              unpaidItemKeys.push(key);
            }
            lineItems.push({
              key, date: o.effectiveDate, description: `${o.code} · ${it.descriptionSnapshot}`,
              type: it.itemType, totalCents: itemTotal, commissionCents: itemComm, paid: isPaid,
            });
          }
        }

        // Legacy completed appointments without linked order
        for (const a of appts) {
          if (a.professionalId !== prof.id || a.status !== 'completed') continue;
          if (linkedApptIds.has(a.id)) continue;
          const eff = a.effectiveDate || a.date;
          if (eff < periodStart || eff > periodEnd) continue;
          const key = `ap:${a.id}`;
          const isPaid = paidItemKeys.has(key);
          const itemComm = roundCents((a.priceCentsSnapshot * a.commissionRateSnapshot) / 100);
          servicesCount += 1;
          grossCents += a.priceCentsSnapshot;
          commissionCents += itemComm;
          if (isPaid) paidCommissionCents += itemComm;
          else {
            unpaidCommissionCents += itemComm;
            unpaidItemKeys.push(key);
          }
          lineItems.push({
            key, date: eff, description: `${a.code} · ${a.serviceNameSnapshot}`,
            type: 'service', totalCents: a.priceCentsSnapshot, commissionCents: itemComm, paid: isPaid,
          });
        }

        return {
          professionalId: prof.id,
          professionalName: prof.displayName?.trim() || prof.name,
          photoUrl: prof.photoUrl,
          servicesCount,
          productsCount,
          grossCents,
          commissionCents,
          paidCommissionCents,
          unpaidCommissionCents,
          unpaidItemKeys,
          lineItems,
        };
      });

      res.json({
        periodStart,
        periodEnd,
        summaries,
        payouts: payouts.map((p) => ({
          ...p,
          professionalName: profs.find((x) => x.id === p.professionalId)?.displayName || profs.find((x) => x.id === p.professionalId)?.name || 'Profissional',
          paidAt: p.paidAt ? p.paidAt.toISOString() : null,
          createdAt: p.createdAt.toISOString(),
        })),
      });
    } catch (err) {
      console.error('Commission summary failed:', err);
      res.status(500).json({ error: 'Erro ao calcular comissões.' });
    }
  });

  app.post('/api/finance/commissions/payouts', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const { permissions } = await resolveCallerRoleAndPerms(req, shop);
      if (!permissions.closeCommissions) {
        res.status(403).json({ error: 'Sem permissão para fechar repasses de comissão.' });
        return;
      }
      const schema = z.object({
        professionalId: z.number().int().positive(),
        periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        periodEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        advanceCents: z.number().int().min(0).max(100000000).optional().default(0),
        paymentMethod: paymentMethodEnum.default('pix'),
        notes: z.string().max(400).optional().default(''),
        itemKeys: z.array(z.string()).min(1, 'Nenhum item pendente selecionado.'),
        commissionCents: z.number().int().min(0),
        grossCents: z.number().int().min(0),
        servicesCount: z.number().int().min(0),
        productsCount: z.number().int().min(0),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
        return;
      }
      const d = parsed.data;
      const payout = await closeCommissionPayoutOp(getDatabaseContext(), {
        barbershopId: shop.id,
        userId: req.authUser?.id ?? null,
        professionalId: d.professionalId,
        periodStart: d.periodStart,
        periodEnd: d.periodEnd,
        advanceCents: d.advanceCents,
        paymentMethod: d.paymentMethod,
        notes: d.notes,
        itemKeys: d.itemKeys,
        commissionCents: d.commissionCents,
        grossCents: d.grossCents,
        servicesCount: d.servicesCount,
        productsCount: d.productsCount,
      });

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        action: 'commission.payout_created',
        entityType: 'commission_payout',
        entityId: payout.id,
        details: { code: payout.code, netPayoutCents: payout.netPayoutCents, itemsCount: d.itemKeys.length },
      });

      res.status(201).json({ ...payout, paidAt: payout.paidAt?.toISOString() ?? null, createdAt: payout.createdAt.toISOString() });
    } catch (err: unknown) {
      const e = err as { status?: number; statusCode?: number; message?: string };
      const status = e.status ?? e.statusCode;
      if (status) {
        res.status(status).json({ error: e.message });
        return;
      }
      console.error('Create commission payout failed:', err);
      res.status(500).json({ error: 'Erro ao gerar repasse de comissão.' });
    }
  });

  // -------------------------------------------------------------------------
  // FINANCIAL GOALS
  // -------------------------------------------------------------------------
  app.get('/api/finance/goals', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const ctx = getDatabaseContext();
      const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE);
      const [goalRows, allOrders, clientPage, apptPage] = await Promise.all([
        ctx.financial.listGoals(shop.id),
        fetchFullOrdersOp(ctx, shop.id),
        ctx.clients.listByShop(shop.id, { limit: 1000 }),
        ctx.appointments.listByShop(shop.id, { limit: 1000 }),
      ]);
      goalRows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      const allClients = clientPage.items;
      const allAppts = apptPage.items;
      const linkedAppts = new Set(allOrders.filter((o) => o.appointmentId).map((o) => o.appointmentId!));

      const goals = goalRows.map((g) => {
        let start = todayKey;
        let end = todayKey;
        if (g.periodType === 'monthly') {
          const [y, m] = g.periodKey.split('-').map(Number);
          start = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-01`;
          const last = new Date(Date.UTC(y, m, 0, 12, 0, 0)).getUTCDate();
          end = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
        } else if (g.periodType === 'annual') {
          start = `${g.periodKey}-01-01`;
          end = `${g.periodKey}-12-31`;
        } else if (g.periodType === 'weekly') {
          start = g.periodKey;
          end = addDays(g.periodKey, 6);
        }

        const scopedOrders = allOrders.filter(
          (o) =>
            o.status !== 'canceled' &&
            o.status !== 'refunded' &&
            o.effectiveDate >= start &&
            o.effectiveDate <= end &&
            (g.scope === 'shop' || o.professionalId === g.professionalId || o.items.some((i) => i.professionalId === g.professionalId)),
        );

        let actualValue = 0;
        if (g.metric === 'revenue') {
          actualValue = scopedOrders.reduce((a, o) => a + o.totalCents, 0);
          actualValue += allAppts
            .filter(
              (a) =>
                a.status === 'completed' &&
                !linkedAppts.has(a.id) &&
                (a.effectiveDate || a.date) >= start &&
                (a.effectiveDate || a.date) <= end &&
                (g.scope === 'shop' || a.professionalId === g.professionalId),
            )
            .reduce((a, x) => a + x.priceCentsSnapshot, 0);
        } else if (g.metric === 'product_sales') {
          actualValue = scopedOrders.reduce(
            (a, o) =>
              a +
              o.items
                .filter((i) => i.itemType === 'product' && (g.scope === 'shop' || i.professionalId === g.professionalId))
                .reduce((s, i) => s + i.totalCents, 0),
            0,
          );
        } else if (g.metric === 'new_clients') {
          actualValue = allClients.filter((c) => {
            const dk = c.createdAt.toISOString().slice(0, 10);
            return dk >= start && dk <= end;
          }).length;
        } else if (g.metric === 'avg_ticket') {
          const totalRev = scopedOrders.reduce((a, o) => a + o.totalCents, 0);
          actualValue = scopedOrders.length > 0 ? roundCents(totalRev / scopedOrders.length) : 0;
        }

        const totalBiz = countBusinessDaysInRange(start, end);
        const elapsedEnd = todayKey < start ? start : todayKey > end ? end : todayKey;
        const elapsedBiz = todayKey < start ? 0 : countBusinessDaysInRange(start, elapsedEnd);
        const progress = computeGoalProgress(
          { ...g, scope: g.scope as 'shop' | 'professional', metric: g.metric as 'revenue', periodType: g.periodType as 'monthly', createdAt: g.createdAt.toISOString() },
          actualValue,
          elapsedBiz,
          totalBiz,
        );
        return { ...g, createdAt: g.createdAt.toISOString(), progress };
      });

      res.json({ goals });
    } catch (err) {
      console.error('List goals failed:', err);
      res.status(500).json({ error: 'Erro ao carregar metas.' });
    }
  });

  app.post('/api/finance/goals', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const { permissions } = await resolveCallerRoleAndPerms(req, shop);
      if (!permissions.manageGoals) {
        res.status(403).json({ error: 'Sem permissão para criar metas financeiras.' });
        return;
      }
      const schema = z.object({
        scope: z.enum(['shop', 'professional']).default('shop'),
        professionalId: z.number().int().positive().nullable().optional(),
        metric: z.enum(['revenue', 'product_sales', 'new_clients', 'avg_ticket']),
        periodType: z.enum(['daily', 'weekly', 'monthly', 'annual']).default('monthly'),
        periodKey: z.string().min(4).max(12),
        targetValue: z.number().int().positive().max(1000000000),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Meta inválida.' });
        return;
      }
      const created = await getDatabaseContext().financial.createGoal(shop.id, {
        scope: parsed.data.scope,
        professionalId: parsed.data.professionalId ?? null,
        metric: parsed.data.metric,
        periodType: parsed.data.periodType,
        periodKey: parsed.data.periodKey,
        targetValue: parsed.data.targetValue,
        isActive: true,
      });
      res.status(201).json({ ...created, createdAt: created.createdAt.toISOString() });
    } catch (err) {
      console.error('Create goal failed:', err);
      res.status(500).json({ error: 'Erro ao criar meta.' });
    }
  });

  app.delete('/api/finance/goals/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const { permissions } = await resolveCallerRoleAndPerms(req, shop);
      if (!permissions.manageGoals) {
        res.status(403).json({ error: 'Sem permissão para excluir metas financeiras.' });
        return;
      }
      const id = Number(req.params['id']);
      await getDatabaseContext().financial.deleteGoal(shop.id, id);
      res.json({ ok: true });
    } catch (err) {
      console.error('Delete goal failed:', err);
      res.status(500).json({ error: 'Erro ao excluir meta.' });
    }
  });

  // -------------------------------------------------------------------------
  // DRE & GIFT CARDS
  // -------------------------------------------------------------------------
  app.get('/api/finance/dre', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const { permissions } = await resolveCallerRoleAndPerms(req, shop);
      if (!permissions.viewFullFinance || !permissions.viewProfit) {
        res.status(403).json({ error: 'Sem permissão para visualizar o DRE e lucro.' });
        return;
      }
      const ctx = getDatabaseContext();
      const config = resolveFinanceConfig(shop.financeConfigJson);
      const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE);
      const monthDef = currentMonthRange(todayKey);
      const startDate = String(req.query['startDate'] || monthDef.start);
      const endDate = String(req.query['endDate'] || monthDef.end);
      const regime = req.query['regime'] === 'cash' ? 'cash' : 'accrual';

      const [allOrders, allEntries, apptPage] = await Promise.all([
        fetchFullOrdersOp(ctx, shop.id),
        fetchEntriesWithCategoriesOp(ctx, shop.id),
        ctx.appointments.listByShop(shop.id, { limit: 1000 }),
      ]);
      const dre = computeDRE({
        regime,
        startDate,
        endDate,
        orders: allOrders,
        legacyAppointments: apptPage.items.map(serializeApptForFinance),
        entries: allEntries,
        salesTaxRateBps: config.salesTaxRateBps,
      });
      res.json({ dre });
    } catch (err) {
      console.error('DRE failed:', err);
      res.status(500).json({ error: 'Erro ao gerar DRE.' });
    }
  });

  app.get('/api/finance/gift-cards', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const rows = await getDatabaseContext().financial.listGiftCards(shop.id);
      rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      res.json({
        giftCards: rows.map((g) => ({
          ...g,
          expiresAt: g.expiresAt ? g.expiresAt.toISOString() : null,
          createdAt: g.createdAt.toISOString(),
        })),
      });
    } catch (err) {
      console.error('List gift cards failed:', err);
      res.status(500).json({ error: 'Erro ao carregar vales-presente.' });
    }
  });

  app.post('/api/finance/gift-cards', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const schema = z.object({
        clientId: z.number().int().positive().nullable().optional(),
        initialCents: z.number().int().positive().max(10000000),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Valor inválido para vale-presente.' });
        return;
      }
      const created = await getDatabaseContext().financial.createGiftCard(shop.id, {
        code: makeCode('VLP'),
        clientId: parsed.data.clientId ?? null,
        initialCents: parsed.data.initialCents,
        balanceCents: parsed.data.initialCents,
        status: 'active',
        expiresAt: null,
      });
      res.status(201).json({ ...created, expiresAt: null, createdAt: created.createdAt.toISOString() });
    } catch (err) {
      console.error('Create gift card failed:', err);
      res.status(500).json({ error: 'Erro ao emitir vale-presente.' });
    }
  });
}
