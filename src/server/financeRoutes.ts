import crypto from 'node:crypto';
import type { Express, RequestHandler, Response } from 'express';
import { and, desc, eq, gte, inArray, lte, ne, sql } from 'drizzle-orm';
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
  expenseCategories,
  financialEntries,
  financialGoals,
  giftCards,
  orderItems,
  orderPayments,
  orders,
  products,
  professionals,
  services,
  stockMovements,
  teamMembers,
} from '../db/schema.ts';
import type { AuthRequest } from '../middleware/auth.ts';
import {
  buildNextRecurrenceDates,
  calculateCashRegisterTotals,
  calculatePaymentSettlement,
  computeDRE,
  computeFinancialIntelligence,
  computeGoalProgress,
  computeUnifiedKpis,
  countBusinessDaysInRange,
  currentMonthRange,
  DEFAULT_EXPENSE_CATEGORIES,
  evaluateCashClosingAlerts,
  OWNER_PERMISSIONS,
  resolveCommissionForItem,
  resolveEffectivePermissions,
  resolveFinanceConfig,
  roundCents,
  summarizeSplitPayments,
  validateCashTender,
  validateDiscountRule,
} from '../utils/erpFinance.ts';
import { addDays, DEFAULT_TIMEZONE, getTodayKeyInZone, getZonedDateParts } from '../utils/scheduling.ts';
import type {
  Appointment as AppointmentType,
  CashClosingAlert,
  CashMovement,
  CashRegister,
  CommissionRule,
  DayKey,
  DiscountApprovalAudit,
  FinanceConfig,
  FinancialEntry,
  OrderRecord,
  PaymentMethod,
  PermissionMatrix,
  ProgressiveTier,
  TeamRole,
} from '../types/index.ts';

type ShopRow = typeof barbershops.$inferSelect;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface FinanceRouteDeps {
  requireAuth: RequestHandler;
  resolveTenant: (req: AuthRequest, res: Response, enforceActive?: boolean) => Promise<ShopRow | null>;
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
  const existing = await db
    .select({ id: expenseCategories.id })
    .from(expenseCategories)
    .where(eq(expenseCategories.barbershopId, barbershopId))
    .limit(1);
  if (existing.length > 0) return;

  await db.insert(expenseCategories).values(
    DEFAULT_EXPENSE_CATEGORIES.map((c) => ({
      barbershopId,
      name: c.name,
      type: c.type,
      isDefault: true,
      color: c.color,
    })),
  );
}

export function serializeCashRegister(r: typeof cashRegisters.$inferSelect): CashRegister {
  return {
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
    blindMode: Boolean(r.blindMode),
    denominationsJson: (r.denominationsJson as Record<string, number> | null) ?? null,
    alertsSnapshotJson: (r.alertsSnapshotJson as CashClosingAlert[] | null) ?? null,
    approvedByUserId: r.approvedByUserId ?? null,
    approvedByName: r.approvedByName ?? null,
    summaryJson: (r.summaryJson as Record<string, unknown> | null) ?? null,
  };
}

function serializeCashMovement(m: typeof cashMovements.$inferSelect): CashMovement {
  return {
    id: m.id,
    barbershopId: m.barbershopId,
    cashRegisterId: m.cashRegisterId,
    type: m.type as CashMovement['type'],
    method: m.method as PaymentMethod,
    amountCents: m.amountCents,
    netAmountCents: m.netAmountCents,
    feeCents: m.feeCents,
    settled: m.settled,
    reason: m.reason,
    originOrDest: m.originOrDest,
    referenceType: m.referenceType,
    referenceId: m.referenceId,
    createdByUserId: m.createdByUserId,
    createdByName: m.createdByName,
    createdAt: m.createdAt.toISOString(),
  };
}

export async function resolveCallerRoleAndPerms(
  req: AuthRequest,
  shop: ShopRow,
): Promise<{ role: TeamRole; permissions: PermissionMatrix; config: FinanceConfig; professionalId: number | null }> {
  const config = resolveFinanceConfig(shop.financeConfigJson);
  if (req.authUser && req.authUser.id === shop.ownerId) {
    return { role: 'owner', permissions: { ...OWNER_PERMISSIONS }, config, professionalId: null };
  }
  const [member] = await db
    .select()
    .from(teamMembers)
    .where(
      and(
        eq(teamMembers.barbershopId, shop.id),
        eq(teamMembers.userId, req.authUser?.id ?? -1),
        eq(teamMembers.isActive, true),
      ),
    )
    .limit(1);
  if (!member) {
    return { role: 'owner', permissions: { ...OWNER_PERMISSIONS }, config, professionalId: null };
  }
  const validRoles: TeamRole[] = ['manager', 'financial', 'auditor', 'reception', 'barber'];
  const role: TeamRole = validRoles.includes(member.role as TeamRole)
    ? (member.role as TeamRole)
    : 'reception';
  const permissions =
    role === 'owner'
      ? { ...OWNER_PERMISSIONS }
      : resolveEffectivePermissions(role, config, member.permissionsJson as Partial<PermissionMatrix> | null);
  return { role, permissions, config, professionalId: member.professionalId ?? null };
}

async function fetchFullOrders(barbershopId: number, filterOrderId?: number): Promise<OrderRecord[]> {
  const orderRows = await db
    .select()
    .from(orders)
    .where(
      filterOrderId
        ? and(eq(orders.barbershopId, barbershopId), eq(orders.id, filterOrderId))
        : eq(orders.barbershopId, barbershopId),
    )
    .orderBy(desc(orders.createdAt));
  if (orderRows.length === 0) return [];
  const ids = orderRows.map((o) => o.id);
  const [itemRows, payRows, profRows] = await Promise.all([
    db
      .select()
      .from(orderItems)
      .where(and(eq(orderItems.barbershopId, barbershopId), inArray(orderItems.orderId, ids)))
      .orderBy(orderItems.id),
    db
      .select()
      .from(orderPayments)
      .where(and(eq(orderPayments.barbershopId, barbershopId), inArray(orderPayments.orderId, ids)))
      .orderBy(orderPayments.id),
    db
      .select({ id: professionals.id, name: professionals.name, displayName: professionals.displayName })
      .from(professionals)
      .where(eq(professionals.barbershopId, barbershopId)),
  ]);
  const profMap = new Map(
    profRows.map((p) => [p.id, p.displayName?.trim() || p.name]),
  );
  const itemsByOrder = new Map<number, typeof itemRows>();
  for (const it of itemRows) {
    const arr = itemsByOrder.get(it.orderId) ?? [];
    arr.push(it);
    itemsByOrder.set(it.orderId, arr);
  }
  const paysByOrder = new Map<number, typeof payRows>();
  for (const p of payRows) {
    const arr = paysByOrder.get(p.orderId) ?? [];
    arr.push(p);
    paysByOrder.set(p.orderId, arr);
  }
  return orderRows.map((o) => ({
    id: o.id,
    barbershopId: o.barbershopId,
    code: o.code,
    type: o.type === 'pos' ? 'pos' : 'tab',
    status: o.status as OrderRecord['status'],
    clientId: o.clientId,
    clientName: o.clientName,
    appointmentId: o.appointmentId,
    professionalId: o.professionalId,
    professionalName: o.professionalId ? (profMap.get(o.professionalId) ?? null) : null,
    subtotalCents: o.subtotalCents,
    discountCents: o.discountCents,
    discountReason: o.discountReason,
    discountApprovedByUserId: o.discountApprovedByUserId ?? null,
    discountApprovedByName: o.discountApprovedByName ?? null,
    discountApprovalJson: (o.discountApprovalJson as DiscountApprovalAudit | null) ?? null,
    surchargeCents: o.surchargeCents ?? 0,
    tipCents: o.tipCents,
    taxCents: o.taxCents,
    totalCents: o.totalCents,
    paidCents: o.paidCents,
    refundedCents: o.refundedCents ?? 0,
    balanceCents: o.balanceCents,
    correlationId: o.correlationId ?? null,
    notes: o.notes,
    cancelReason: o.cancelReason,
    effectiveDate: o.effectiveDate,
    paidAt: o.paidAt ? o.paidAt.toISOString() : null,
    createdAt: o.createdAt.toISOString(),
    updatedAt: o.updatedAt.toISOString(),
    items: (itemsByOrder.get(o.id) ?? []).map((it) => ({
      id: it.id,
      orderId: it.orderId,
      itemType: it.itemType === 'product' ? 'product' : 'service',
      serviceId: it.serviceId,
      productId: it.productId,
      professionalId: it.professionalId,
      professionalName: it.professionalId ? (profMap.get(it.professionalId) ?? null) : null,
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
    payments: (paysByOrder.get(o.id) ?? []).map((p) => ({
      id: p.id,
      orderId: p.orderId,
      cashRegisterId: p.cashRegisterId,
      method: p.method as PaymentMethod,
      amountCents: p.amountCents,
      appliedPaymentCents: p.appliedPaymentCents && p.appliedPaymentCents > 0 ? p.appliedPaymentCents : p.amountCents,
      tenderedCents: p.tenderedCents,
      changeCents: p.changeCents,
      refundedCents: p.refundedCents ?? 0,
      correlationId: p.correlationId ?? null,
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
}

async function fetchEntriesWithCategories(barbershopId: number): Promise<FinancialEntry[]> {
  await ensureDefaultExpenseCategories(barbershopId);
  const [rows, cats] = await Promise.all([
    db
      .select()
      .from(financialEntries)
      .where(eq(financialEntries.barbershopId, barbershopId))
      .orderBy(desc(financialEntries.dueDate), desc(financialEntries.id)),
    db.select().from(expenseCategories).where(eq(expenseCategories.barbershopId, barbershopId)),
  ]);
  const catMap = new Map(cats.map((c) => [c.id, c]));
  const today = getTodayKeyInZone(DEFAULT_TIMEZONE);
  return rows.map((e) => {
    const cat = e.categoryId ? catMap.get(e.categoryId) : undefined;
    let status = e.status as FinancialEntry['status'];
    if ((status === 'pending' || status === 'partial') && e.dueDate < today) {
      status = 'overdue';
    }
    return {
      id: e.id,
      barbershopId: e.barbershopId,
      kind: e.kind === 'receivable' ? 'receivable' : 'payable',
      categoryId: e.categoryId,
      categoryName: cat?.name ?? null,
      categoryType: (cat?.type as FinancialEntry['categoryType']) ?? null,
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
      status,
      orderId: e.orderId,
      appointmentId: e.appointmentId,
      cashRegisterId: e.cashRegisterId,
      receiptUrl: e.receiptUrl,
      notes: e.notes,
      isSystemGenerated: e.isSystemGenerated,
      createdAt: e.createdAt.toISOString(),
    };
  });
}

async function recalcOrderTotalsInTx(tx: Tx, barbershopId: number, orderId: number) {
  const [order] = await tx
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.barbershopId, barbershopId)))
    .limit(1);
  if (!order) return null;

  const [items, pays] = await Promise.all([
    tx.select().from(orderItems).where(and(eq(orderItems.orderId, orderId), eq(orderItems.barbershopId, barbershopId))),
    tx.select().from(orderPayments).where(and(eq(orderPayments.orderId, orderId), eq(orderPayments.barbershopId, barbershopId))),
  ]);

  const subtotalCents = items.reduce((acc, it) => {
    if (it.returnedQuantity > 0 && order.status !== 'refunded') {
      const netQty = Math.max(0, it.quantity - it.returnedQuantity);
      const unitNet = it.quantity > 0 ? it.totalCents / it.quantity : 0;
      return acc + roundCents(unitNet * netQty);
    }
    return acc + it.totalCents;
  }, 0);
  const totalCents = Math.max(
    0,
    subtotalCents - order.discountCents + (order.surchargeCents || 0) + order.tipCents + order.taxCents,
  );
  const summary = summarizeSplitPayments(
    pays.map((p) => ({
      amountCents: p.amountCents,
      appliedPaymentCents: p.appliedPaymentCents > 0 ? p.appliedPaymentCents : p.amountCents,
      refundedCents: p.refundedCents,
      status: p.status === 'refunded' ? 'refunded' : 'active',
    })),
    totalCents,
  );

  let nextStatus = order.status;
  let finalPaid = summary.paidCents;
  let finalBalance = summary.balanceCents;
  if (order.status === 'refunded' || order.status === 'canceled') {
    finalPaid = order.status === 'refunded' ? 0 : summary.paidCents;
    finalBalance = 0;
  } else {
    if (summary.status === 'paid' && totalCents > 0) nextStatus = 'paid';
    else if (summary.status === 'partial') nextStatus = 'partial';
    else if (order.status === 'paid' || order.status === 'partial') nextStatus = 'awaiting_payment';
  }

  const [updated] = await tx
    .update(orders)
    .set({
      subtotalCents,
      totalCents,
      paidCents: finalPaid,
      balanceCents: finalBalance,
      status: nextStatus,
      paidAt: nextStatus === 'paid' && !order.paidAt ? new Date() : order.paidAt,
      updatedAt: new Date(),
    })
    .where(and(eq(orders.id, orderId), eq(orders.barbershopId, barbershopId)))
    .returning();

  return updated;
}

async function computeOrderItemPayloadInTx(
  tx: Tx,
  params: {
    barbershopId: number;
    itemType: 'service' | 'product';
    serviceId?: number | null;
    productId?: number | null;
    professionalId?: number | null;
    quantity: number;
    unitPriceCents?: number;
    discountCents?: number;
    config: FinanceConfig;
    rules: CommissionRule[];
    dateKey: string;
    timeHHMM: string;
  },
) {
  let description = '';
  let unitPriceCents = params.unitPriceCents ?? 0;
  let costCentsSnapshot = 0;
  let svcObj: typeof services.$inferSelect | null = null;
  let prodObj: typeof products.$inferSelect | null = null;

  if (params.itemType === 'service') {
    if (!params.serviceId) throw Object.assign(new Error('Selecione um serviço válido.'), { status: 400 });
    const [svc] = await tx
      .select()
      .from(services)
      .where(and(eq(services.id, params.serviceId), eq(services.barbershopId, params.barbershopId)))
      .limit(1);
    if (!svc) throw Object.assign(new Error('Serviço não encontrado.'), { status: 404 });
    svcObj = svc;
    description = svc.name;
    if (params.unitPriceCents === undefined) unitPriceCents = svc.priceCents;
  } else {
    if (!params.productId) throw Object.assign(new Error('Selecione um produto válido.'), { status: 400 });
    const [prod] = await tx
      .select()
      .from(products)
      .where(and(eq(products.id, params.productId), eq(products.barbershopId, params.barbershopId)))
      .for('update')
      .limit(1);
    if (!prod) throw Object.assign(new Error('Produto não encontrado.'), { status: 404 });
    prodObj = prod;
    description = prod.name;
    costCentsSnapshot = prod.costCents ?? 0;
    if (params.unitPriceCents === undefined) unitPriceCents = prod.priceCents;
  }

  let profObj: typeof professionals.$inferSelect | null = null;
  if (params.professionalId) {
    const [p] = await tx
      .select()
      .from(professionals)
      .where(and(eq(professionals.id, params.professionalId), eq(professionals.barbershopId, params.barbershopId)))
      .limit(1);
    if (p) profObj = p;
  }

  const qty = Math.max(1, Math.round(params.quantity));
  const gross = roundCents(unitPriceCents * qty);
  const disc = Math.max(0, Math.min(gross, Math.round(params.discountCents ?? 0)));
  const totalCents = gross - disc;

  // Accumulated revenue in current month for progressive tiers
  let accRevenue = 0;
  if (profObj) {
    const { start, end } = currentMonthRange(params.dateKey);
    const prevRows = await tx
      .select({ totalCents: orderItems.totalCents, effectiveDate: orders.effectiveDate })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .where(
        and(
          eq(orderItems.barbershopId, params.barbershopId),
          eq(orderItems.professionalId, profObj.id),
          gte(orders.effectiveDate, start),
          lte(orders.effectiveDate, end),
          ne(orders.status, 'canceled'),
        ),
      );
    accRevenue = prevRows.reduce((a, r) => a + r.totalCents, 0);
  }

  const comm = resolveCommissionForItem({
    itemType: params.itemType,
    itemTotalCents: totalCents,
    quantity: qty,
    professional: profObj,
    service: svcObj,
    product: prodObj,
    rules: params.rules,
    defaultProductCommissionRate: params.config.defaultProductCommissionRate,
    dateKey: params.dateKey,
    timeHHMM: params.timeHHMM,
    profAccumulatedRevenueCents: accRevenue,
  });

  return {
    descriptionSnapshot: description,
    serviceId: svcObj?.id ?? null,
    productId: prodObj?.id ?? null,
    professionalId: profObj?.id ?? null,
    quantity: qty,
    unitPriceCents,
    costCentsSnapshot,
    discountCents: disc,
    totalCents,
    commissionRateSnapshot: comm.ratePercent,
    commissionFixedCents: comm.fixedCents,
    commissionCents: comm.commissionCents,
    commissionRuleSource: comm.source,
    productStock: prodObj?.stockQuantity ?? null,
  };
}

export async function createOrderForAppointmentInTx(
  tx: Tx,
  shop: ShopRow,
  appt: typeof appointments.$inferSelect,
  userId: number | null,
) {
  const [existing] = await tx
    .select()
    .from(orders)
    .where(and(eq(orders.barbershopId, shop.id), eq(orders.appointmentId, appt.id), ne(orders.status, 'canceled')))
    .limit(1);
  if (existing) return existing;

  const config = resolveFinanceConfig(shop.financeConfigJson);
  const rulesRaw = await tx
    .select()
    .from(commissionRules)
    .where(and(eq(commissionRules.barbershopId, shop.id), eq(commissionRules.isActive, true)));
  const rules: CommissionRule[] = rulesRaw.map((r) => ({
    ...r,
    itemType: r.itemType === 'product' ? 'product' : 'service',
    ruleType: r.ruleType === 'fixed' ? 'fixed' : 'percent',
    progressiveTiersJson: (r.progressiveTiersJson as ProgressiveTier[]) ?? [],
    dayKeysJson: (r.dayKeysJson as DayKey[]) ?? [],
    createdAt: r.createdAt.toISOString(),
  }));

  const [created] = await tx
    .insert(orders)
    .values({
      barbershopId: shop.id,
      code: makeCode('CMD'),
      type: 'tab',
      status: appt.status === 'awaiting_payment' ? 'awaiting_payment' : 'in_progress',
      clientId: appt.clientId ?? null,
      clientName: appt.clientName,
      appointmentId: appt.id,
      professionalId: appt.professionalId,
      subtotalCents: appt.priceCentsSnapshot,
      discountCents: 0,
      discountReason: '',
      tipCents: 0,
      taxCents: 0,
      totalCents: appt.priceCentsSnapshot,
      paidCents: 0,
      balanceCents: appt.priceCentsSnapshot,
      notes: appt.notes || '',
      openedByUserId: userId,
      effectiveDate: appt.effectiveDate || appt.date,
    })
    .returning();

  const [prof] = await tx
    .select()
    .from(professionals)
    .where(and(eq(professionals.id, appt.professionalId), eq(professionals.barbershopId, shop.id)))
    .limit(1);
  const [svc] = await tx
    .select()
    .from(services)
    .where(and(eq(services.id, appt.serviceId), eq(services.barbershopId, shop.id)))
    .limit(1);
  const comm = resolveCommissionForItem({
    itemType: 'service',
    itemTotalCents: appt.priceCentsSnapshot,
    quantity: 1,
    professional: prof ?? null,
    service: svc ?? null,
    rules,
    defaultProductCommissionRate: config.defaultProductCommissionRate,
    dateKey: appt.effectiveDate || appt.date,
  });

  await tx.insert(orderItems).values({
    barbershopId: shop.id,
    orderId: created.id,
    itemType: 'service',
    serviceId: appt.serviceId,
    productId: null,
    professionalId: appt.professionalId,
    descriptionSnapshot: appt.serviceNameSnapshot,
    quantity: 1,
    unitPriceCents: appt.priceCentsSnapshot,
    costCentsSnapshot: 0,
    discountCents: 0,
    totalCents: appt.priceCentsSnapshot,
    commissionRateSnapshot: comm.ratePercent,
    commissionFixedCents: comm.fixedCents,
    commissionCents: comm.commissionCents,
    commissionRuleSource: comm.source,
  });

  return created;
}

export function registerFinanceRoutes(app: Express, deps: FinanceRouteDeps) {
  const { requireAuth, resolveTenant, recordAudit } = deps;

  // -------------------------------------------------------------------------
  // FINANCE OVERVIEW / CONFIG / AUDIT / TEAM RBAC
  // -------------------------------------------------------------------------
  app.get('/api/finance/overview', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      await ensureDefaultExpenseCategories(shop.id);
      const { role, permissions, config } = await resolveCallerRoleAndPerms(req, shop);

      const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE);
      const monthDef = currentMonthRange(todayKey);
      const startDate = String(req.query['startDate'] || monthDef.start);
      const endDate = String(req.query['endDate'] || monthDef.end);
      const regime = req.query['regime'] === 'cash' ? 'cash' : 'accrual';

      const [allOrders, allEntries, allAppts, allProds, openRegs, cats, rules, payouts, goals] =
        await Promise.all([
          fetchFullOrders(shop.id),
          fetchEntriesWithCategories(shop.id),
          db.select().from(appointments).where(eq(appointments.barbershopId, shop.id)),
          db.select().from(products).where(eq(products.barbershopId, shop.id)),
          db
            .select()
            .from(cashRegisters)
            .where(and(eq(cashRegisters.barbershopId, shop.id), eq(cashRegisters.status, 'open')))
            .limit(1),
          db.select().from(expenseCategories).where(eq(expenseCategories.barbershopId, shop.id)).orderBy(expenseCategories.name),
          db.select().from(commissionRules).where(eq(commissionRules.barbershopId, shop.id)).orderBy(commissionRules.priority),
          db.select().from(commissionPayouts).where(eq(commissionPayouts.barbershopId, shop.id)).orderBy(desc(commissionPayouts.createdAt)),
          db.select().from(financialGoals).where(eq(financialGoals.barbershopId, shop.id)).orderBy(desc(financialGoals.createdAt)),
        ]);

      const serializedAppts: AppointmentType[] = allAppts.map((a) => ({
        ...a,
        paymentMethod: a.paymentMethod as PaymentMethod,
        paymentStatus: a.paymentStatus as AppointmentType['paymentStatus'],
        status: a.status as AppointmentType['status'],
        source: a.source === 'admin' ? 'admin' : 'public',
        effectiveCompletedAt: a.effectiveCompletedAt ? a.effectiveCompletedAt.toISOString() : null,
        createdAt: a.createdAt.toISOString(),
      }));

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

      let openCashTotals = null;
      let cashBalanceCents = 0;
      if (openRegs[0]) {
        const movs = await db
          .select()
          .from(cashMovements)
          .where(eq(cashMovements.cashRegisterId, openRegs[0].id))
          .orderBy(cashMovements.id);
        openCashTotals = calculateCashRegisterTotals(movs.map(serializeCashMovement), openRegs[0].openingBalanceCents);
        cashBalanceCents = openCashTotals.expectedPhysicalCashCents + openCashTotals.electronicSettledCents;
      }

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

      res.json({
        role,
        permissions,
        config,
        todayKey,
        dre,
        unifiedKpis,
        insights,
        openCashRegister: openRegs[0] ? serializeCashRegister(openRegs[0]) : null,
        openCashTotals,
        ordersCount: allOrders.length,
        entriesCount: allEntries.length,
        categories: cats,
        commissionRules: rules.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
        commissionPayouts: payouts.map((p) => ({
          ...p,
          paidAt: p.paidAt ? p.paidAt.toISOString() : null,
          createdAt: p.createdAt.toISOString(),
        })),
        goals: goals.map((g) => ({ ...g, createdAt: g.createdAt.toISOString() })),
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
      const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE);
      const monthDef = currentMonthRange(todayKey);
      const startDate = String(req.query['startDate'] || monthDef.start);
      const endDate = String(req.query['endDate'] || monthDef.end);
      const [allOrders, allEntries, allAppts] = await Promise.all([
        fetchFullOrders(shop.id),
        fetchEntriesWithCategories(shop.id),
        db.select().from(appointments).where(eq(appointments.barbershopId, shop.id)),
      ]);
      const serializedAppts: AppointmentType[] = allAppts.map((a) => ({
        ...a,
        paymentMethod: a.paymentMethod as PaymentMethod,
        paymentStatus: a.paymentStatus as AppointmentType['paymentStatus'],
        status: a.status as AppointmentType['status'],
        source: a.source === 'admin' ? 'admin' : 'public',
        effectiveCompletedAt: a.effectiveCompletedAt ? a.effectiveCompletedAt.toISOString() : null,
        createdAt: a.createdAt.toISOString(),
      }));
      const kpis = computeUnifiedKpis({
        orders: allOrders,
        appointments: serializedAppts,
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

      await db
        .update(barbershops)
        .set({ financeConfigJson: merged, updatedAt: new Date() })
        .where(eq(barbershops.id, shop.id));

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
      await db
        .update(barbershops)
        .set({ financeConfigJson: merged, updatedAt: new Date() })
        .where(eq(barbershops.id, shop.id));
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
      const logs = await db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.barbershopId, shop.id))
        .orderBy(desc(auditLogs.createdAt))
        .limit(120);
      res.json({
        logs: logs.map((l) => ({
          id: l.id,
          barbershopId: l.barbershopId,
          userId: l.userId,
          action: l.action,
          entityType: l.entityType,
          entityId: l.entityId,
          detailsJson: (l.detailsJson as Record<string, unknown> | null) ?? null,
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
      const rows = await db
        .select()
        .from(teamMembers)
        .where(eq(teamMembers.barbershopId, shop.id))
        .orderBy(teamMembers.id);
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
      const [created] = await db
        .insert(teamMembers)
        .values({
          barbershopId: shop.id,
          name: parsed.data.name,
          email: parsed.data.email.toLowerCase(),
          role: parsed.data.role,
          professionalId: parsed.data.professionalId ?? null,
          permissionsJson: (parsed.data.permissionsJson as Partial<PermissionMatrix> | null) ?? null,
          isActive: true,
        })
        .returning();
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
      await db.delete(teamMembers).where(and(eq(teamMembers.id, id), eq(teamMembers.barbershopId, shop.id)));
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
      const regs = await db
        .select()
        .from(cashRegisters)
        .where(eq(cashRegisters.barbershopId, shop.id))
        .orderBy(desc(cashRegisters.openedAt))
        .limit(50);
      res.json({ registers: regs.map(serializeCashRegister) });
    } catch (err) {
      console.error('List cash registers failed:', err);
      res.status(500).json({ error: 'Erro ao listar caixas.' });
    }
  });

  app.get('/api/cash-registers/current', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const [openReg] = await db
        .select()
        .from(cashRegisters)
        .where(and(eq(cashRegisters.barbershopId, shop.id), eq(cashRegisters.status, 'open')))
        .limit(1);
      if (!openReg) {
        res.json({ register: null, movements: [], totals: null });
        return;
      }
      const movs = await db
        .select()
        .from(cashMovements)
        .where(eq(cashMovements.cashRegisterId, openReg.id))
        .orderBy(desc(cashMovements.id));
      const serializedMovs = movs.map(serializeCashMovement);
      const totals = calculateCashRegisterTotals(serializedMovs, openReg.openingBalanceCents);
      res.json({ register: serializeCashRegister(openReg), movements: serializedMovs, totals });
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
      const [reg] = await db
        .select()
        .from(cashRegisters)
        .where(and(eq(cashRegisters.id, id), eq(cashRegisters.barbershopId, shop.id)))
        .limit(1);
      if (!reg) {
        res.status(404).json({ error: 'Caixa não encontrado.' });
        return;
      }
      const movs = await db
        .select()
        .from(cashMovements)
        .where(and(eq(cashMovements.cashRegisterId, reg.id), eq(cashMovements.barbershopId, shop.id)))
        .orderBy(desc(cashMovements.id));
      const serialized = movs.map(serializeCashMovement);
      res.json({
        register: serializeCashRegister(reg),
        movements: serialized,
        totals: calculateCashRegisterTotals(serialized, reg.openingBalanceCents),
      });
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

      const reg = await db.transaction(async (tx) => {
        const [existingOpen] = await tx
          .select({ id: cashRegisters.id })
          .from(cashRegisters)
          .where(and(eq(cashRegisters.barbershopId, shop.id), eq(cashRegisters.status, 'open')))
          .limit(1);
        if (existingOpen) {
          throw Object.assign(new Error('Já existe um caixa aberto para este estabelecimento.'), { status: 409 });
        }
        const [created] = await tx
          .insert(cashRegisters)
          .values({
            barbershopId: shop.id,
            code: makeCode('CXA'),
            status: 'open',
            openedByUserId: req.authUser?.id ?? null,
            openedByName: req.authUser?.name ?? 'Operador',
            openingBalanceCents: parsed.data.openingBalanceCents,
            openingNotes: parsed.data.openingNotes,
            expectedCashCents: parsed.data.openingBalanceCents,
          })
          .returning();

        await tx.insert(cashMovements).values({
          barbershopId: shop.id,
          cashRegisterId: created.id,
          type: 'opening',
          method: 'cash',
          amountCents: parsed.data.openingBalanceCents,
          netAmountCents: parsed.data.openingBalanceCents,
          feeCents: 0,
          settled: true,
          reason: 'Saldo inicial de abertura',
          originOrDest: 'Fundo de caixa',
          createdByUserId: req.authUser?.id ?? null,
          createdByName: req.authUser?.name ?? 'Operador',
        });
        return created;
      });

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        action: 'cash_register.opened',
        entityType: 'cash_register',
        entityId: reg.id,
        details: { code: reg.code, openingBalanceCents: reg.openingBalanceCents },
      });

      res.status(201).json(serializeCashRegister(reg));
    } catch (err: unknown) {
      const e = err as { status?: number; code?: string; message?: string };
      if (e.code === '23505') {
        res.status(409).json({ error: 'Já existe um caixa aberto para este estabelecimento.' });
        return;
      }
      if (e.status) {
        res.status(e.status).json({ error: e.message });
        return;
      }
      console.error('Open cash register failed:', err);
      res.status(500).json({ error: 'Erro ao abrir caixa.' });
    }
  });

  app.post('/api/cash-registers/:id/movements', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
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
      const result = await db.transaction(async (tx) => {
        const [reg] = await tx
          .select()
          .from(cashRegisters)
          .where(and(eq(cashRegisters.id, id), eq(cashRegisters.barbershopId, shop.id)))
          .limit(1);
        if (!reg) throw Object.assign(new Error('Caixa não encontrado.'), { status: 404 });
        if (reg.status !== 'open') {
          throw Object.assign(new Error('Não é possível movimentar um caixa já fechado.'), { status: 409 });
        }

        if (d.idempotencyKey) {
          const [dup] = await tx
            .select()
            .from(cashMovements)
            .where(eq(cashMovements.idempotencyKey, d.idempotencyKey))
            .limit(1);
          if (dup) return dup;
        }

        const [created] = await tx
          .insert(cashMovements)
          .values({
            barbershopId: shop.id,
            cashRegisterId: reg.id,
            type: d.type,
            method: d.type === 'bleed' || d.type === 'supply' ? 'cash' : d.method,
            amountCents: d.amountCents,
            netAmountCents: d.amountCents,
            feeCents: 0,
            settled: d.method !== 'pending',
            reason: d.reason,
            originOrDest: d.originOrDest,
            idempotencyKey: d.idempotencyKey ?? null,
            createdByUserId: req.authUser?.id ?? null,
            createdByName: req.authUser?.name ?? 'Operador',
          })
          .returning();

        const allMovs = await tx.select().from(cashMovements).where(eq(cashMovements.cashRegisterId, reg.id));
        const totals = calculateCashRegisterTotals(allMovs.map(serializeCashMovement), reg.openingBalanceCents);
        await tx
          .update(cashRegisters)
          .set({ expectedCashCents: totals.expectedPhysicalCashCents })
          .where(eq(cashRegisters.id, reg.id));

        return created;
      });

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        action: `cash_register.${d.type}`,
        entityType: 'cash_movement',
        entityId: result.id,
        details: { amountCents: d.amountCents, reason: d.reason },
      });

      res.status(201).json(serializeCashMovement(result));
    } catch (err: unknown) {
      const e = err as { status?: number; message?: string };
      if (e.status === 409) {
        const shopIdForAudit = Number(req.params['id']);
        const shop = await db
          .select({ id: barbershops.id, isSandbox: barbershops.isSandbox })
          .from(barbershops)
          .innerJoin(cashRegisters, eq(cashRegisters.barbershopId, barbershops.id))
          .where(eq(cashRegisters.id, Number.isFinite(shopIdForAudit) ? shopIdForAudit : -1))
          .limit(1);
        await recordAudit({
          barbershopId: shop[0]?.id ?? null,
          userId: req.authUser?.id,
          actorName: req.authUser?.name,
          module: 'caixa',
          action: 'cash_register.closed_edit_rejected',
          entityType: 'cash_register',
          entityId: req.params['id'],
          reason: e.message || 'Tentativa de movimentar caixa fechado',
          afterJson: { status: 'Recusado', payload: req.body },
          isSandbox: Boolean(shop[0]?.isSandbox),
        });
      }
      if (e.status) {
        res.status(e.status).json({ error: e.message });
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

      const closed = await db.transaction(async (tx) => {
        const [reg] = await tx
          .select()
          .from(cashRegisters)
          .where(and(eq(cashRegisters.id, id), eq(cashRegisters.barbershopId, shop.id)))
          .for('update')
          .limit(1);
        if (!reg) throw Object.assign(new Error('Caixa não encontrado.'), { status: 404 });
        if (reg.status !== 'open') {
          throw Object.assign(new Error('Este caixa já está fechado.'), { status: 409 });
        }

        const allMovs = await tx.select().from(cashMovements).where(eq(cashMovements.cashRegisterId, reg.id));
        const openOrds = await tx
          .select({ totalCents: orders.totalCents, balanceCents: orders.balanceCents })
          .from(orders)
          .where(
            and(
              eq(orders.barbershopId, shop.id),
              inArray(orders.status, ['open', 'in_progress', 'awaiting_payment', 'partial']),
            ),
          );
        const totals = calculateCashRegisterTotals(allMovs.map(serializeCashMovement), reg.openingBalanceCents);
        const divergenceCents = parsed.data.countedCashCents - totals.expectedPhysicalCashCents;
        const reason = parsed.data.divergenceReason.trim();
        if (divergenceCents !== 0 && reason.length < 3) {
          throw Object.assign(
            new Error('Há divergência no fechamento. Informe uma justificativa obrigatória.'),
            { status: 400 },
          );
        }

        const alerts = evaluateCashClosingAlerts({
          expectedCashCents: totals.expectedPhysicalCashCents,
          countedCashCents: parsed.data.countedCashCents,
          openingBalanceCents: reg.openingBalanceCents,
          openOrdersCount: openOrds.length,
          openOrdersTotalCents: openOrds.reduce((a, o) => a + o.balanceCents, 0),
          movements: allMovs.map(serializeCashMovement),
          pendingSettlementCents: totals.unsettledPendingCents,
        });

        const [updated] = await tx
          .update(cashRegisters)
          .set({
            status: 'closed',
            closedByUserId: req.authUser?.id ?? null,
            closedByName: req.authUser?.name ?? 'Operador',
            closedAt: new Date(),
            expectedCashCents: totals.expectedPhysicalCashCents,
            countedCashCents: parsed.data.countedCashCents,
            divergenceCents,
            divergenceReason: divergenceCents !== 0 ? reason : null,
            blindMode: parsed.data.blindMode,
            denominationsJson: parsed.data.denominationsJson ?? null,
            alertsSnapshotJson: alerts,
            approvedByUserId: divergenceCents !== 0 && permissions.approveCashDivergence ? (req.authUser?.id ?? null) : null,
            approvedByName: divergenceCents !== 0 && permissions.approveCashDivergence ? (req.authUser?.name ?? null) : null,
            summaryJson: totals as unknown as Record<string, unknown>,
          })
          .where(and(eq(cashRegisters.id, reg.id), eq(cashRegisters.barbershopId, shop.id)))
          .returning();

        return updated;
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

      res.json(serializeCashRegister(closed));
    } catch (err: unknown) {
      const e = err as { status?: number; message?: string };
      if (e.status) {
        res.status(e.status).json({ error: e.message });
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

      const [reg] = await db
        .select()
        .from(cashRegisters)
        .where(and(eq(cashRegisters.id, id), eq(cashRegisters.barbershopId, shop.id)))
        .limit(1);
      if (!reg) {
        res.status(404).json({ error: 'Caixa não encontrado.' });
        return;
      }

      const [mov] = await db
        .insert(cashMovements)
        .values({
          barbershopId: shop.id,
          cashRegisterId: reg.id,
          type: 'adjustment',
          method: 'cash',
          amountCents: parsed.data.amountCents,
          netAmountCents: parsed.data.amountCents,
          feeCents: 0,
          settled: true,
          reason: `Ajuste pós-fechamento: ${parsed.data.reason}`,
          originOrDest: 'Correção auditada',
          createdByUserId: req.authUser?.id ?? null,
          createdByName: req.authUser?.name ?? 'Gestor',
        })
        .returning();

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        action: 'cash_register.adjusted',
        entityType: 'cash_register',
        entityId: reg.id,
        details: { amountCents: parsed.data.amountCents, reason: parsed.data.reason },
      });

      res.status(201).json(serializeCashMovement(mov));
    } catch (err) {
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
      const list = await fetchFullOrders(shop.id);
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
      const list = await fetchFullOrders(shop.id, id);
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
    const rejectedAuditBox: {
      value: {
        barbershopId: number;
        isSandbox: boolean;
        role: string;
        action: string;
        reason: string;
        afterJson: Record<string, unknown>;
      } | null;
    } = { value: null };

    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const { role, permissions, config } = await resolveCallerRoleAndPerms(req, shop);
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
      const d = parsed.data;
      const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE);
      const nowParts = getZonedDateParts(new Date(), DEFAULT_TIMEZONE);
      const timeHHMM = `${String(nowParts.hour).padStart(2, '0')}:${String(nowParts.minute).padStart(2, '0')}`;

      if (d.type === 'pos' && config.requireCashOpenForPos) {
        const [openReg] = await db
          .select({ id: cashRegisters.id })
          .from(cashRegisters)
          .where(and(eq(cashRegisters.barbershopId, shop.id), eq(cashRegisters.status, 'open')))
          .limit(1);
        if (!openReg) {
          res.status(409).json({ error: 'Abra o caixa antes de registrar vendas no PDV.' });
          return;
        }
      }

      const txOutcome = await db.transaction(async (tx) => {
        if (d.idempotencyKey) {
          const [dup] = await tx
            .select({ id: orders.id })
            .from(orders)
            .where(and(eq(orders.barbershopId, shop.id), eq(orders.idempotencyKey, d.idempotencyKey)))
            .limit(1);
          if (dup) return { orderId: dup.id, discountAudit: null };
        }

        if (d.appointmentId) {
          const [existingForAppt] = await tx
            .select({ id: orders.id })
            .from(orders)
            .where(
              and(
                eq(orders.barbershopId, shop.id),
                eq(orders.appointmentId, d.appointmentId),
                ne(orders.status, 'canceled'),
              ),
            )
            .limit(1);
          if (existingForAppt) return { orderId: existingForAppt.id, discountAudit: null };
        }

        let resolvedClientName = d.clientName?.trim() || 'Cliente avulso';
        if (d.clientId) {
          const [cl] = await tx
            .select({ name: clients.name })
            .from(clients)
            .where(and(eq(clients.id, d.clientId), eq(clients.barbershopId, shop.id)))
            .limit(1);
          if (cl) resolvedClientName = cl.name;
        }

        const rulesRaw = await tx
          .select()
          .from(commissionRules)
          .where(and(eq(commissionRules.barbershopId, shop.id), eq(commissionRules.isActive, true)));
        const rules: CommissionRule[] = rulesRaw.map((r) => ({
          ...r,
          itemType: r.itemType === 'product' ? 'product' : 'service',
          ruleType: r.ruleType === 'fixed' ? 'fixed' : 'percent',
          progressiveTiersJson: (r.progressiveTiersJson as ProgressiveTier[]) ?? [],
          dayKeysJson: (r.dayKeysJson as DayKey[]) ?? [],
          createdAt: r.createdAt.toISOString(),
        }));

        const effDate = d.effectiveDate || todayKey;
        const computedItems = [];
        for (const it of d.items) {
          const itemPayload = await computeOrderItemPayloadInTx(tx, {
            barbershopId: shop.id,
            itemType: it.itemType,
            serviceId: it.serviceId,
            productId: it.productId,
            professionalId: it.professionalId ?? d.professionalId,
            quantity: it.quantity,
            unitPriceCents: it.unitPriceCents,
            discountCents: it.discountCents,
            config,
            rules,
            dateKey: effDate,
            timeHHMM,
          });
          if (it.itemType === 'product' && !config.allowNegativeStock) {
            if (itemPayload.productStock !== null && itemPayload.productStock < itemPayload.quantity) {
              rejectedAuditBox.value = {
                barbershopId: shop.id,
                isSandbox: Boolean(shop.isSandbox),
                role,
                action: 'order.payment_rejected',
                reason: `Estoque insuficiente para ${itemPayload.descriptionSnapshot}`,
                afterJson: {
                  clientName: resolvedClientName,
                  product: itemPayload.descriptionSnapshot,
                  availableStock: itemPayload.productStock,
                  requestedQty: itemPayload.quantity,
                  status: 'Recusado',
                },
              };
              throw Object.assign(
                new Error(`Estoque insuficiente para ${itemPayload.descriptionSnapshot} (${itemPayload.productStock} un. disponíveis).`),
                { status: 409 },
              );
            }
          }
          computedItems.push({ raw: it, payload: itemPayload });
        }

        // DEF-006: Validate order + item + coupon + promotion discount against subtotal
        const subtotalCents = computedItems.reduce((acc, c) => acc + c.payload.totalCents, 0);
        const itemDiscountsCents = computedItems.reduce((acc, c) => acc + c.payload.discountCents, 0);
        const effectiveOrderDiscount = d.discountCents + d.couponDiscountCents + d.promotionDiscountCents;

        if (effectiveOrderDiscount > 0 || itemDiscountsCents > 0) {
          const reason = (d.exceptionalDiscountReason || d.discountReason || '').trim();
          const discCheck = validateDiscountRule({
            subtotalCents,
            orderDiscountCents: d.discountCents,
            itemDiscountsCents,
            couponDiscountCents: d.couponDiscountCents,
            promotionDiscountCents: d.promotionDiscountCents,
            config,
            callerRole: role,
            exceptionalApproved: d.exceptionalDiscountApproved,
            exceptionalReason: reason,
          });
          if (!discCheck.ok) {
            rejectedAuditBox.value = {
              barbershopId: shop.id,
              isSandbox: Boolean(shop.isSandbox),
              role,
              action: 'order.discount_rejected',
              reason: discCheck.errorMessage || 'Desconto acima do limite permitido.',
              afterJson: {
                clientName: resolvedClientName,
                subtotalCents,
                requestedDiscountCents: discCheck.totalDiscountCents,
                maxAllowedCents: discCheck.maxAllowedCents,
                allowedPercent: discCheck.allowedPercent,
                status: 'Recusado',
              },
            };
            throw Object.assign(new Error(discCheck.errorMessage || 'Desconto acima do limite.'), {
              status: discCheck.requiresException && !discCheck.exceedsExceptionalLimit ? 403 : 400,
            });
          }
        }

        const orderCode = makeCode(d.type === 'pos' ? 'PDV' : 'CMD');
        const reasonText = (d.exceptionalDiscountReason || d.discountReason || '').trim();
        const discEval = validateDiscountRule({
          subtotalCents,
          orderDiscountCents: d.discountCents,
          itemDiscountsCents,
          couponDiscountCents: d.couponDiscountCents,
          promotionDiscountCents: d.promotionDiscountCents,
          config,
          callerRole: role,
          exceptionalApproved: d.exceptionalDiscountApproved,
          exceptionalReason: reasonText,
        });
        const approvalAudit: DiscountApprovalAudit | null =
          discEval.requiresException && discEval.ok
            ? {
                originalSubtotalCents: subtotalCents,
                allowedPercent: discEval.allowedPercent,
                maxAllowedCents: discEval.maxAllowedCents,
                requestedDiscountCents: discEval.totalDiscountCents,
                approvedDiscountCents: discEval.totalDiscountCents,
                reason: reasonText,
                requesterUserId: req.authUser?.id ?? null,
                requesterName: req.authUser?.name ?? 'Operador',
                approverUserId: req.authUser?.id ?? null,
                approverName: req.authUser?.name ?? 'Gestor',
                approverRole: role,
                approvedAt: new Date().toISOString(),
                orderId: null,
                orderCode,
              }
            : null;

        const [created] = await tx
          .insert(orders)
          .values({
            barbershopId: shop.id,
            code: orderCode,
            type: d.type,
            status: 'open',
            clientId: d.clientId ?? null,
            clientName: resolvedClientName,
            appointmentId: d.appointmentId ?? null,
            professionalId: d.professionalId ?? null,
            subtotalCents: 0,
            discountCents: effectiveOrderDiscount,
            discountReason: reasonText,
            discountApprovedByUserId: approvalAudit ? (req.authUser?.id ?? null) : null,
            discountApprovedByName: approvalAudit ? (req.authUser?.name ?? 'Gestor') : null,
            discountApprovalJson: approvalAudit,
            surchargeCents: d.surchargeCents,
            tipCents: d.tipCents,
            taxCents: 0,
            totalCents: 0,
            paidCents: 0,
            refundedCents: 0,
            balanceCents: 0,
            correlationId: d.correlationId ?? null,
            notes: d.notes,
            openedByUserId: req.authUser?.id ?? null,
            effectiveDate: effDate,
            idempotencyKey: d.idempotencyKey ?? null,
          })
          .returning();

        for (const c of computedItems) {
          await tx.insert(orderItems).values({
            barbershopId: shop.id,
            orderId: created.id,
            itemType: c.raw.itemType,
            serviceId: c.payload.serviceId,
            productId: c.payload.productId,
            professionalId: c.payload.professionalId,
            descriptionSnapshot: c.payload.descriptionSnapshot,
            quantity: c.payload.quantity,
            unitPriceCents: c.payload.unitPriceCents,
            costCentsSnapshot: c.payload.costCentsSnapshot,
            discountCents: c.payload.discountCents,
            totalCents: c.payload.totalCents,
            commissionRateSnapshot: c.payload.commissionRateSnapshot,
            commissionFixedCents: c.payload.commissionFixedCents,
            commissionCents: c.payload.commissionCents,
            commissionRuleSource: c.payload.commissionRuleSource,
          });
        }

        await recalcOrderTotalsInTx(tx, shop.id, created.id);
        return { orderId: created.id, discountAudit: approvalAudit };
      });

      const full = await fetchFullOrders(shop.id, txOutcome.orderId);
      if (txOutcome.discountAudit) {
        await recordAudit({
          barbershopId: shop.id,
          userId: req.authUser?.id,
          actorName: req.authUser?.name,
          actorRole: role,
          module: d.type === 'pos' ? 'pdv' : 'comandas',
          action: 'order.discount_approved',
          entityType: 'order',
          entityId: txOutcome.orderId,
          reason: txOutcome.discountAudit.reason,
          afterJson: {
            code: full[0]?.code,
            clientName: full[0]?.clientName,
            subtotalCents: txOutcome.discountAudit.originalSubtotalCents,
            requestedDiscountCents: txOutcome.discountAudit.requestedDiscountCents,
            maxAllowedCents: txOutcome.discountAudit.maxAllowedCents,
            allowedPercent: txOutcome.discountAudit.allowedPercent,
            approverName: txOutcome.discountAudit.approverName,
            status: 'Autorizado',
          },
          isSandbox: Boolean(shop.isSandbox),
        });
      }
      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        actorName: req.authUser?.name,
        actorRole: role,
        module: d.type === 'pos' ? 'pdv' : 'comandas',
        action: 'order.created',
        entityType: 'order',
        entityId: txOutcome.orderId,
        afterJson: {
          code: full[0]?.code,
          clientName: full[0]?.clientName,
          type: d.type,
          totalCents: full[0]?.totalCents,
          status: full[0]?.status,
        },
        details: { code: full[0]?.code, type: d.type, totalCents: full[0]?.totalCents },
        isSandbox: Boolean(shop.isSandbox),
      });
      res.status(201).json(full[0]);
    } catch (err: unknown) {
      if (rejectedAuditBox.value) {
        await recordAudit({
          barbershopId: rejectedAuditBox.value.barbershopId,
          userId: req.authUser?.id,
          actorName: req.authUser?.name,
          actorRole: rejectedAuditBox.value.role,
          module: 'pdv',
          action: rejectedAuditBox.value.action,
          entityType: 'order',
          reason: rejectedAuditBox.value.reason,
          afterJson: rejectedAuditBox.value.afterJson,
          isSandbox: rejectedAuditBox.value.isSandbox,
        });
      }
      const e = err as { status?: number; message?: string };
      if (e.status) {
        res.status(e.status).json({ error: e.message });
        return;
      }
      console.error('Create order failed:', err);
      res.status(500).json({ error: 'Erro ao criar comanda/venda.' });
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
      const nowParts = getZonedDateParts(new Date(), DEFAULT_TIMEZONE);
      const timeHHMM = `${String(nowParts.hour).padStart(2, '0')}:${String(nowParts.minute).padStart(2, '0')}`;

      await db.transaction(async (tx) => {
        const [order] = await tx
          .select()
          .from(orders)
          .where(and(eq(orders.id, orderId), eq(orders.barbershopId, shop.id)))
          .for('update')
          .limit(1);
        if (!order) throw Object.assign(new Error('Comanda não encontrada.'), { status: 404 });
        if (order.status === 'paid' || order.status === 'canceled' || order.status === 'refunded') {
          throw Object.assign(new Error('Não é possível adicionar itens a uma comanda encerrada.'), { status: 409 });
        }

        const rulesRaw = await tx
          .select()
          .from(commissionRules)
          .where(and(eq(commissionRules.barbershopId, shop.id), eq(commissionRules.isActive, true)));
        const rules: CommissionRule[] = rulesRaw.map((r) => ({
          ...r,
          itemType: r.itemType === 'product' ? 'product' : 'service',
          ruleType: r.ruleType === 'fixed' ? 'fixed' : 'percent',
          progressiveTiersJson: (r.progressiveTiersJson as ProgressiveTier[]) ?? [],
          dayKeysJson: (r.dayKeysJson as DayKey[]) ?? [],
          createdAt: r.createdAt.toISOString(),
        }));

        const itemPayload = await computeOrderItemPayloadInTx(tx, {
          barbershopId: shop.id,
          itemType: parsed.data.itemType,
          serviceId: parsed.data.serviceId,
          productId: parsed.data.productId,
          professionalId: parsed.data.professionalId ?? order.professionalId,
          quantity: parsed.data.quantity,
          unitPriceCents: parsed.data.unitPriceCents,
          discountCents: parsed.data.discountCents,
          config,
          rules,
          dateKey: order.effectiveDate,
          timeHHMM,
        });

        if (parsed.data.itemType === 'product' && !config.allowNegativeStock) {
          if (itemPayload.productStock !== null && itemPayload.productStock < itemPayload.quantity) {
            throw Object.assign(
              new Error(`Estoque insuficiente para ${itemPayload.descriptionSnapshot} (${itemPayload.productStock} un.).`),
              { status: 409 },
            );
          }
        }

        await tx.insert(orderItems).values({
          barbershopId: shop.id,
          orderId,
          itemType: parsed.data.itemType,
          serviceId: itemPayload.serviceId,
          productId: itemPayload.productId,
          professionalId: itemPayload.professionalId,
          descriptionSnapshot: itemPayload.descriptionSnapshot,
          quantity: itemPayload.quantity,
          unitPriceCents: itemPayload.unitPriceCents,
          costCentsSnapshot: itemPayload.costCentsSnapshot,
          discountCents: itemPayload.discountCents,
          totalCents: itemPayload.totalCents,
          commissionRateSnapshot: itemPayload.commissionRateSnapshot,
          commissionFixedCents: itemPayload.commissionFixedCents,
          commissionCents: itemPayload.commissionCents,
          commissionRuleSource: itemPayload.commissionRuleSource,
        });

        // DEF-006: invalidate prior discount approval whenever items change
        if (order.discountApprovalJson) {
          const allItems = await tx
            .select()
            .from(orderItems)
            .where(and(eq(orderItems.orderId, orderId), eq(orderItems.barbershopId, shop.id)));
          const newSub = allItems.reduce((a, i) => a + i.totalCents, 0);
          const itemDiscs = allItems.reduce((a, i) => a + i.discountCents, 0);
          const discCheck = validateDiscountRule({
            subtotalCents: newSub,
            orderDiscountCents: order.discountCents,
            itemDiscountsCents: itemDiscs,
            config,
            callerRole: role,
            exceptionalApproved: false,
          });
          await tx
            .update(orders)
            .set({
              discountApprovedByUserId: null,
              discountApprovedByName: null,
              discountApprovalJson: null,
              discountCents: discCheck.ok ? order.discountCents : discCheck.maxAllowedCents,
            })
            .where(eq(orders.id, orderId));
        }

        await recalcOrderTotalsInTx(tx, shop.id, orderId);
      });

      const full = await fetchFullOrders(shop.id, orderId);
      res.status(201).json(full[0]);
    } catch (err: unknown) {
      const e = err as { status?: number; message?: string };
      if (e.status) {
        res.status(e.status).json({ error: e.message });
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
      const { role, config } = await resolveCallerRoleAndPerms(req, shop);
      const orderId = Number(req.params['id']);
      const itemId = Number(req.params['itemId']);
      await db.transaction(async (tx) => {
        const [order] = await tx
          .select()
          .from(orders)
          .where(and(eq(orders.id, orderId), eq(orders.barbershopId, shop.id)))
          .for('update')
          .limit(1);
        if (!order) throw Object.assign(new Error('Comanda não encontrada.'), { status: 404 });
        if (order.status === 'paid' || order.status === 'canceled' || order.status === 'refunded') {
          throw Object.assign(new Error('Não é possível remover itens de uma comanda encerrada.'), { status: 409 });
        }
        await tx
          .delete(orderItems)
          .where(
            and(
              eq(orderItems.id, itemId),
              eq(orderItems.orderId, orderId),
              eq(orderItems.barbershopId, shop.id),
            ),
          );

        // DEF-006: Re-check discount when item removed; invalidate prior exception approval so it cannot be reused
        const remItems = await tx
          .select()
          .from(orderItems)
          .where(and(eq(orderItems.orderId, orderId), eq(orderItems.barbershopId, shop.id)));
        const remSubtotal = remItems.reduce((a, i) => a + i.totalCents, 0);
        const remItemDiscs = remItems.reduce((a, i) => a + i.discountCents, 0);
        if (order.discountCents > 0 || order.discountApprovalJson) {
          const check = validateDiscountRule({
            subtotalCents: remSubtotal,
            orderDiscountCents: order.discountCents,
            itemDiscountsCents: remItemDiscs,
            config,
            callerRole: role,
            exceptionalApproved: false,
          });
          if (!check.ok || order.discountApprovalJson) {
            await tx
              .update(orders)
              .set({
                discountApprovedByUserId: null,
                discountApprovedByName: null,
                discountApprovalJson: null,
                discountCents: check.ok ? order.discountCents : Math.min(order.discountCents, check.maxAllowedCents),
              })
              .where(eq(orders.id, orderId));
          }
        }

        await recalcOrderTotalsInTx(tx, shop.id, orderId);
      });
      const full = await fetchFullOrders(shop.id, orderId);
      res.json(full[0]);
    } catch (err: unknown) {
      const e = err as { status?: number; message?: string };
      if (e.status) {
        res.status(e.status).json({ error: e.message });
        return;
      }
      console.error('Delete order item failed:', err);
      res.status(500).json({ error: 'Erro ao remover item.' });
    }
  });

  app.patch('/api/orders/:id', requireAuth, async (req: AuthRequest, res) => {
    const rejectedAuditBox: {
      value: {
        barbershopId: number;
        isSandbox: boolean;
        role: string;
        action: string;
        reason: string;
        afterJson: Record<string, unknown>;
      } | null;
    } = { value: null };

    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const { role, permissions, config } = await resolveCallerRoleAndPerms(req, shop);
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

      const approvalCreated = await db.transaction(async (tx) => {
        const [order] = await tx
          .select()
          .from(orders)
          .where(and(eq(orders.id, orderId), eq(orders.barbershopId, shop.id)))
          .for('update')
          .limit(1);
        if (!order) throw Object.assign(new Error('Comanda não encontrada.'), { status: 404 });
        if (order.status === 'paid' || order.status === 'canceled' || order.status === 'refunded') {
          throw Object.assign(new Error('Comanda encerrada não pode ser editada.'), { status: 409 });
        }

        const items = await tx
          .select()
          .from(orderItems)
          .where(and(eq(orderItems.orderId, orderId), eq(orderItems.barbershopId, shop.id)));
        const itemDiscs = items.reduce((a, i) => a + i.discountCents, 0);
        const nextDiscount = parsed.data.discountCents ?? order.discountCents;
        const reason = (
          parsed.data.exceptionalDiscountReason ||
          parsed.data.discountReason ||
          order.discountReason ||
          ''
        ).trim();

        let nextApprovedById = order.discountApprovedByUserId;
        let nextApprovedByName = order.discountApprovedByName;
        let nextApprovalJson = order.discountApprovalJson as DiscountApprovalAudit | null;
        let createdNewApproval: DiscountApprovalAudit | null = null;

        if (parsed.data.discountCents !== undefined || parsed.data.exceptionalDiscountApproved) {
          const check = validateDiscountRule({
            subtotalCents: order.subtotalCents,
            orderDiscountCents: nextDiscount,
            itemDiscountsCents: itemDiscs,
            config,
            callerRole: role,
            exceptionalApproved: parsed.data.exceptionalDiscountApproved,
            exceptionalReason: reason,
          });
          if (!check.ok) {
            rejectedAuditBox.value = {
              barbershopId: shop.id,
              isSandbox: Boolean(shop.isSandbox),
              role,
              action: 'order.discount_rejected',
              reason: check.errorMessage || 'Desconto acima do limite permitido.',
              afterJson: {
                code: order.code,
                clientName: order.clientName,
                subtotalCents: order.subtotalCents,
                requestedDiscountCents: check.totalDiscountCents,
                maxAllowedCents: check.maxAllowedCents,
                allowedPercent: check.allowedPercent,
                status: 'Recusado',
              },
            };
            throw Object.assign(new Error(check.errorMessage || 'Desconto acima do limite.'), {
              status: check.requiresException && !check.exceedsExceptionalLimit ? 403 : 400,
            });
          }
          if (check.requiresException && check.ok) {
            createdNewApproval = {
              originalSubtotalCents: order.subtotalCents,
              allowedPercent: check.allowedPercent,
              maxAllowedCents: check.maxAllowedCents,
              requestedDiscountCents: check.totalDiscountCents,
              approvedDiscountCents: check.totalDiscountCents,
              reason,
              requesterUserId: req.authUser?.id ?? null,
              requesterName: req.authUser?.name ?? 'Operador',
              approverUserId: req.authUser?.id ?? null,
              approverName: req.authUser?.name ?? 'Gestor',
              approverRole: role,
              approvedAt: new Date().toISOString(),
              orderId: order.id,
              orderCode: order.code,
            };
            nextApprovedById = req.authUser?.id ?? null;
            nextApprovedByName = req.authUser?.name ?? 'Gestor';
            nextApprovalJson = createdNewApproval;
          } else if (nextDiscount <= check.maxAllowedCents) {
            nextApprovedById = null;
            nextApprovedByName = null;
            nextApprovalJson = null;
          }
        }

        await tx
          .update(orders)
          .set({
            discountCents: nextDiscount,
            discountReason: reason,
            discountApprovedByUserId: nextApprovedById,
            discountApprovedByName: nextApprovedByName,
            discountApprovalJson: nextApprovalJson,
            surchargeCents: parsed.data.surchargeCents ?? order.surchargeCents,
            tipCents: parsed.data.tipCents ?? order.tipCents,
            notes: parsed.data.notes ?? order.notes,
            clientId: parsed.data.clientId !== undefined ? parsed.data.clientId : order.clientId,
            clientName: parsed.data.clientName ?? order.clientName,
            status: parsed.data.status ?? order.status,
            updatedAt: new Date(),
          })
          .where(and(eq(orders.id, orderId), eq(orders.barbershopId, shop.id)));
        await recalcOrderTotalsInTx(tx, shop.id, orderId);
        return createdNewApproval;
      });

      const full = await fetchFullOrders(shop.id, orderId);
      if (approvalCreated) {
        await recordAudit({
          barbershopId: shop.id,
          userId: req.authUser?.id,
          actorName: req.authUser?.name,
          actorRole: role,
          module: 'comandas',
          action: 'order.discount_approved',
          entityType: 'order',
          entityId: orderId,
          reason: approvalCreated.reason,
          afterJson: {
            code: full[0]?.code,
            clientName: full[0]?.clientName,
            subtotalCents: approvalCreated.originalSubtotalCents,
            requestedDiscountCents: approvalCreated.requestedDiscountCents,
            maxAllowedCents: approvalCreated.maxAllowedCents,
            allowedPercent: approvalCreated.allowedPercent,
            approverName: approvalCreated.approverName,
            status: 'Autorizado',
          },
          isSandbox: Boolean(shop.isSandbox),
        });
      }
      res.json(full[0]);
    } catch (err: unknown) {
      if (rejectedAuditBox.value) {
        await recordAudit({
          barbershopId: rejectedAuditBox.value.barbershopId,
          userId: req.authUser?.id,
          actorName: req.authUser?.name,
          actorRole: rejectedAuditBox.value.role,
          module: 'comandas',
          action: rejectedAuditBox.value.action,
          entityType: 'order',
          entityId: req.params['id'],
          reason: rejectedAuditBox.value.reason,
          afterJson: rejectedAuditBox.value.afterJson,
          isSandbox: rejectedAuditBox.value.isSandbox,
        });
      }
      const e = err as { status?: number; message?: string };
      if (e.status) {
        res.status(e.status).json({ error: e.message });
        return;
      }
      console.error('Update order failed:', err);
      res.status(500).json({ error: 'Erro ao atualizar comanda.' });
    }
  });

  app.post('/api/orders/:id/payments', requireAuth, async (req: AuthRequest, res) => {
    const rejectedAuditBox: {
      value: {
        barbershopId: number;
        isSandbox: boolean;
        role: string;
        action: string;
        reason: string;
        afterJson: Record<string, unknown>;
      } | null;
    } = { value: null };

    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const { role, permissions, config } = await resolveCallerRoleAndPerms(req, shop);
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

      const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE);
      const outcome = await db.transaction(async (tx) => {
        const [order] = await tx
          .select()
          .from(orders)
          .where(and(eq(orders.id, orderId), eq(orders.barbershopId, shop.id)))
          .for('update')
          .limit(1);
        if (!order) throw Object.assign(new Error('Comanda não encontrada.'), { status: 404 });
        if (order.status === 'canceled' || order.status === 'refunded') {
          throw Object.assign(new Error('Não é possível receber em comanda cancelada/estornada.'), { status: 409 });
        }
        if (order.balanceCents <= 0 && order.totalCents > 0) {
          throw Object.assign(new Error('Esta venda/comanda já foi totalmente quitada.'), { status: 409 });
        }

        const [openReg] = await tx
          .select()
          .from(cashRegisters)
          .where(and(eq(cashRegisters.barbershopId, shop.id), eq(cashRegisters.status, 'open')))
          .limit(1);

        const mustSettleFull =
          parsed.data.requireFullSettlement ?? (order.type === 'pos' && !parsed.data.allowPartial);

        // Pre-validate every payment line BEFORE inserting anything
        let totalAppliedCents = 0;
        const normalizedLines: Array<{
          raw: (typeof parsed.data.payments)[number];
          appliedCents: number;
          tenderedCents: number;
          changeCents: number;
        }> = [];

        for (const p of parsed.data.payments) {
          if (!config.enabledPaymentMethods[p.method]) {
            throw Object.assign(
              new Error(`Forma de pagamento desativada nas configurações: ${p.method}.`),
              { status: 400 },
            );
          }

          if (p.method === 'cash') {
            // DEF-007: NEVER fallback tenderedCents to amountCents! 0 or absent MUST fail.
            const rawTendered = p.tenderedCents ?? 0;
            const targetForLine = parsed.data.allowPartial
              ? p.amountCents
              : Math.max(p.amountCents, parsed.data.payments.length === 1 && mustSettleFull ? order.balanceCents : p.amountCents);
            const cashCheck = validateCashTender({
              totalDueCents: targetForLine,
              tenderedCents: rawTendered,
              allowPartial: parsed.data.allowPartial,
              clientId: order.clientId,
              dueDate: parsed.data.partialDueDate,
            });
            if (!cashCheck.ok) {
              rejectedAuditBox.value = {
                barbershopId: shop.id,
                isSandbox: Boolean(shop.isSandbox),
                role,
                action: 'order.payment_rejected',
                reason: cashCheck.errorMessage || 'Pagamento em dinheiro insuficiente.',
                afterJson: {
                  code: order.code,
                  clientName: order.clientName,
                  method: 'Dinheiro',
                  totalCents: order.balanceCents,
                  tenderedCents: rawTendered,
                  appliedPaymentCents: 0,
                  differenceCents: Math.max(0, targetForLine - rawTendered),
                  status: 'Recusado',
                  correlationId: parsed.data.correlationId || null,
                },
              };
              throw Object.assign(new Error(cashCheck.errorMessage || 'Pagamento insuficiente.'), { status: 400 });
            }
            const applied = Math.min(cashCheck.appliedPaymentCents, order.balanceCents);
            const change = Math.max(0, rawTendered - applied);
            totalAppliedCents += applied;
            normalizedLines.push({
              raw: p,
              appliedCents: applied,
              tenderedCents: rawTendered,
              changeCents: change,
            });
          } else {
            totalAppliedCents += p.amountCents;
            normalizedLines.push({
              raw: p,
              appliedCents: p.amountCents,
              tenderedCents: 0,
              changeCents: 0,
            });
          }
        }

        // Reject partial payment on POS / requireFullSettlement when allowPartial is NOT authorized
        if (mustSettleFull && totalAppliedCents < order.balanceCents) {
          const missing = order.balanceCents - totalAppliedCents;
          const fmtMissing = `R$ ${(missing / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
          const msg = `Pagamento insuficiente. Ainda faltam ${fmtMissing} para concluir esta venda.`;
          rejectedAuditBox.value = {
            barbershopId: shop.id,
            isSandbox: Boolean(shop.isSandbox),
            role,
            action: 'order.payment_rejected',
            reason: msg,
            afterJson: {
              code: order.code,
              clientName: order.clientName,
              method: parsed.data.payments.map((x) => x.method).join(' + '),
              totalCents: order.balanceCents,
              tenderedCents: normalizedLines.reduce((a, x) => a + (x.tenderedCents || x.appliedCents), 0),
              appliedPaymentCents: totalAppliedCents,
              differenceCents: missing,
              status: 'Recusado',
              correlationId: parsed.data.correlationId || null,
            },
          };
          throw Object.assign(new Error(msg), { status: 400 });
        }

        // Validate partial payment authorization prerequisites (Scenario E)
        const remainingAfterPayment = Math.max(0, order.balanceCents - totalAppliedCents);
        if (parsed.data.allowPartial && remainingAfterPayment > 0) {
          if (!order.clientId) {
            throw Object.assign(
              new Error('Selecione um cliente identificado para autorizar pagamento parcial.'),
              { status: 400 },
            );
          }
          if (!parsed.data.partialDueDate) {
            throw Object.assign(
              new Error('Informe a data de vencimento do saldo pendente para pagamento parcial.'),
              { status: 400 },
            );
          }
        }

        const prevPaidBefore = order.paidCents;
        const createdPayments: (typeof orderPayments.$inferSelect)[] = [];

        for (const line of normalizedLines) {
          const p = line.raw;
          if (p.idempotencyKey) {
            const [dup] = await tx
              .select()
              .from(orderPayments)
              .where(eq(orderPayments.idempotencyKey, p.idempotencyKey))
              .limit(1);
            if (dup) {
              createdPayments.push(dup);
              continue;
            }
          }

          // Deduct store credit if applicable
          if (p.method === 'store_credit') {
            if (!order.clientId) {
              throw Object.assign(new Error('Vincule um cliente para usar crédito em loja.'), { status: 400 });
            }
            const [updatedClient] = await tx
              .update(clients)
              .set({
                creditBalanceCents: sql`${clients.creditBalanceCents} - ${line.appliedCents}`,
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(clients.id, order.clientId),
                  eq(clients.barbershopId, shop.id),
                  gte(clients.creditBalanceCents, line.appliedCents),
                ),
              )
              .returning();
            if (!updatedClient) {
              throw Object.assign(new Error('Saldo de crédito em loja insuficiente.'), { status: 409 });
            }
          }

          // Deduct gift card / voucher if code provided
          if (p.method === 'voucher' && p.giftCardCode?.trim()) {
            const code = p.giftCardCode.trim().toUpperCase();
            const [updatedCard] = await tx
              .update(giftCards)
              .set({
                balanceCents: sql`${giftCards.balanceCents} - ${line.appliedCents}`,
              })
              .where(
                and(
                  eq(giftCards.barbershopId, shop.id),
                  eq(giftCards.code, code),
                  eq(giftCards.status, 'active'),
                  gte(giftCards.balanceCents, line.appliedCents),
                ),
              )
              .returning();
            if (!updatedCard) {
              throw Object.assign(new Error('Vale-presente inválido ou com saldo insuficiente.'), { status: 409 });
            }
          }

          const settle = calculatePaymentSettlement({
            method: p.method,
            amountCents: line.appliedCents,
            tenderedCents: line.tenderedCents,
            installments: p.installments,
            acquirer: p.cardAcquirer,
            brand: p.cardBrand,
            anticipateCard: p.anticipateCard,
            config,
            paidDate: todayKey,
          });

          const [savedPay] = await tx
            .insert(orderPayments)
            .values({
              barbershopId: shop.id,
              orderId: order.id,
              cashRegisterId: openReg?.id ?? null,
              method: p.method,
              amountCents: line.appliedCents,
              appliedPaymentCents: line.appliedCents,
              tenderedCents: p.method === 'cash' ? line.tenderedCents : 0,
              changeCents: p.method === 'cash' ? line.changeCents : 0,
              refundedCents: 0,
              correlationId: parsed.data.correlationId ?? null,
              cardBrand: p.cardBrand ?? null,
              cardAcquirer: p.cardAcquirer ?? null,
              installments: p.installments,
              feeRateBps: settle.feeRateBps,
              anticipationFeeBps: settle.anticipationFeeBps,
              feeCents: settle.feeCents,
              netAmountCents: settle.netAmountCents,
              settlementDays: settle.settlementDays,
              expectedSettlementDate: settle.expectedSettlementDate,
              settlementStatus: settle.settlementStatus,
              origin: 'manual',
              status: 'active',
              idempotencyKey: p.idempotencyKey ?? null,
              createdByUserId: req.authUser?.id ?? null,
            })
            .returning();
          createdPayments.push(savedPay);

          // Record net cash-in movement (excluding change returned to customer!)
          if (openReg) {
            await tx.insert(cashMovements).values({
              barbershopId: shop.id,
              cashRegisterId: openReg.id,
              type: 'sale_in',
              method: p.method,
              amountCents: line.appliedCents,
              netAmountCents: settle.netAmountCents,
              feeCents: settle.feeCents,
              settled: settle.settlementStatus === 'settled',
              reason: `Recebimento ${order.code}`,
              originOrDest: order.clientName,
              referenceType: 'order_payment',
              referenceId: String(savedPay.id),
              createdByUserId: req.authUser?.id ?? null,
              createdByName: req.authUser?.name ?? 'Operador',
            });
          }

          if (p.method === 'pending' || settle.settlementStatus === 'pending') {
            await tx.insert(financialEntries).values({
              barbershopId: shop.id,
              kind: 'receivable',
              description:
                p.method === 'pending'
                  ? `Conta em aberto · ${order.code} (${order.clientName})`
                  : `Recebimento cartão (${p.installments}x) · ${order.code}`,
              counterparty: p.method === 'pending' ? order.clientName : (p.cardAcquirer || 'Adquirente'),
              amountCents: settle.netAmountCents,
              paidAmountCents: 0,
              competenceDate: order.effectiveDate,
              dueDate: settle.expectedSettlementDate,
              paymentMethod: p.method,
              recurrence: 'once',
              status: 'pending',
              orderId: order.id,
              appointmentId: order.appointmentId,
              isSystemGenerated: true,
              createdByUserId: req.authUser?.id ?? null,
            });
          }
        }

        // Scenario E: generate receivable for remaining balance when allowPartial is enabled
        if (parsed.data.allowPartial && remainingAfterPayment > 0 && parsed.data.partialDueDate) {
          await tx.insert(financialEntries).values({
            barbershopId: shop.id,
            kind: 'receivable',
            description: `Saldo restante · ${order.code} (${order.clientName})`,
            counterparty: order.clientName,
            amountCents: remainingAfterPayment,
            paidAmountCents: 0,
            competenceDate: order.effectiveDate,
            dueDate: parsed.data.partialDueDate,
            paymentMethod: 'pending',
            recurrence: 'once',
            status: parsed.data.partialDueDate < todayKey ? 'overdue' : 'pending',
            orderId: order.id,
            appointmentId: order.appointmentId,
            isSystemGenerated: true,
            createdByUserId: req.authUser?.id ?? null,
          });
        }

        if (openReg) {
          const allMovs = await tx.select().from(cashMovements).where(eq(cashMovements.cashRegisterId, openReg.id));
          const totals = calculateCashRegisterTotals(allMovs.map(serializeCashMovement), openReg.openingBalanceCents);
          await tx
            .update(cashRegisters)
            .set({ expectedCashCents: totals.expectedPhysicalCashCents })
            .where(eq(cashRegisters.id, openReg.id));
        }

        const updatedOrder = await recalcOrderTotalsInTx(tx, shop.id, orderId);

        if (prevPaidBefore === 0 && (updatedOrder?.paidCents ?? 0) > 0) {
          const items = await tx
            .select()
            .from(orderItems)
            .where(and(eq(orderItems.orderId, orderId), eq(orderItems.itemType, 'product')));
          for (const it of items) {
            if (!it.productId) continue;
            if (!config.allowNegativeStock) {
              const [dec] = await tx
                .update(products)
                .set({ stockQuantity: sql`${products.stockQuantity} - ${it.quantity}` })
                .where(
                  and(
                    eq(products.id, it.productId),
                    eq(products.barbershopId, shop.id),
                    gte(products.stockQuantity, it.quantity),
                  ),
                )
                .returning();
              if (!dec) {
                throw Object.assign(
                  new Error(`Estoque insuficiente para concluir venda de ${it.descriptionSnapshot}.`),
                  { status: 409 },
                );
              }
            } else {
              await tx
                .update(products)
                .set({ stockQuantity: sql`${products.stockQuantity} - ${it.quantity}` })
                .where(and(eq(products.id, it.productId), eq(products.barbershopId, shop.id)));
            }
            await tx.insert(stockMovements).values({
              barbershopId: shop.id,
              productId: it.productId,
              type: 'out',
              quantity: it.quantity,
              reason: `Venda ${order.code}`,
              createdBy: req.authUser?.id ?? null,
            });
          }
        }

        if (order.appointmentId && updatedOrder) {
          const [appt] = await tx
            .select()
            .from(appointments)
            .where(and(eq(appointments.id, order.appointmentId), eq(appointments.barbershopId, shop.id)))
            .limit(1);
          if (appt) {
            const payStatus =
              updatedOrder.status === 'paid' ? 'paid' : updatedOrder.paidCents > 0 ? 'partial' : 'unpaid';
            const canCompleteToday =
              updatedOrder.status === 'paid' && appt.date <= todayKey;
            const anticipationAllowed =
              updatedOrder.status === 'paid' &&
              appt.date > todayKey &&
              parsed.data.anticipateFutureAppointment &&
              (parsed.data.anticipationReason?.trim().length ?? 0) >= 5;

            if (canCompleteToday || anticipationAllowed) {
              const zParts = getZonedDateParts(new Date(), DEFAULT_TIMEZONE);
              await tx
                .update(appointments)
                .set({
                  paymentStatus: payStatus,
                  status: 'completed',
                  effectiveDate: anticipationAllowed ? todayKey : appt.effectiveDate || appt.date,
                  effectiveStartMinutes: anticipationAllowed ? zParts.minutes : appt.effectiveStartMinutes ?? appt.startMinutes,
                  originalDate: anticipationAllowed ? appt.originalDate || appt.date : appt.originalDate,
                  originalStartMinutes: anticipationAllowed ? appt.originalStartMinutes ?? appt.startMinutes : appt.originalStartMinutes,
                  effectiveCompletedAt: new Date(),
                  anticipatedByUserId: anticipationAllowed ? req.authUser?.id ?? null : appt.anticipatedByUserId,
                  anticipationReason: anticipationAllowed ? parsed.data.anticipationReason!.trim() : appt.anticipationReason,
                  updatedAt: new Date(),
                })
                .where(eq(appointments.id, appt.id));
            } else {
              await tx
                .update(appointments)
                .set({ paymentStatus: payStatus, updatedAt: new Date() })
                .where(eq(appointments.id, appt.id));
            }
          }
        }

        return { updatedOrder, createdPayments, normalizedLines };
      });

      const full = await fetchFullOrders(shop.id, orderId);
      const totalTendered = outcome.normalizedLines.reduce((a, l) => a + l.tenderedCents, 0);
      const totalApplied = outcome.normalizedLines.reduce((a, l) => a + l.appliedCents, 0);
      const totalChange = outcome.normalizedLines.reduce((a, l) => a + l.changeCents, 0);
      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        actorName: req.authUser?.name,
        actorRole: role,
        module: full[0]?.type === 'pos' ? 'pdv' : 'comandas',
        action: 'order.payment_recorded',
        entityType: 'order',
        entityId: orderId,
        afterJson: {
          code: full[0]?.code,
          clientName: full[0]?.clientName,
          method: outcome.createdPayments.map((p) => p.method).join(' + '),
          totalCents: full[0]?.totalCents,
          tenderedCents: totalTendered > 0 ? totalTendered : undefined,
          appliedPaymentCents: totalApplied,
          changeCents: totalChange,
          differenceCents: full[0]?.balanceCents ?? 0,
          status: full[0]?.status === 'partial' ? 'Pagamento parcial' : 'Pago',
          correlationId: parsed.data.correlationId || null,
        },
        details: {
          code: full[0]?.code,
          status: full[0]?.status,
          paidCents: full[0]?.paidCents,
          paymentsCount: outcome.createdPayments.length,
        },
        isSandbox: Boolean(shop.isSandbox),
      });
      res.status(201).json(full[0]);
    } catch (err: unknown) {
      if (rejectedAuditBox.value) {
        await recordAudit({
          barbershopId: rejectedAuditBox.value.barbershopId,
          userId: req.authUser?.id,
          actorName: req.authUser?.name,
          actorRole: rejectedAuditBox.value.role,
          module: 'pdv',
          action: rejectedAuditBox.value.action,
          entityType: 'order',
          entityId: req.params['id'],
          reason: rejectedAuditBox.value.reason,
          afterJson: rejectedAuditBox.value.afterJson,
          isSandbox: rejectedAuditBox.value.isSandbox,
        });
      }
      const e = err as { status?: number; message?: string };
      if (e.status) {
        res.status(e.status).json({ error: e.message });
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
      await db.transaction(async (tx) => {
        const [order] = await tx
          .select()
          .from(orders)
          .where(and(eq(orders.id, orderId), eq(orders.barbershopId, shop.id)))
          .limit(1);
        if (!order) throw Object.assign(new Error('Comanda não encontrada.'), { status: 404 });
        if (order.paidCents > 0) {
          throw Object.assign(new Error('Comanda com pagamentos registrados deve ser estornada, não cancelada.'), { status: 409 });
        }
        await tx
          .update(orders)
          .set({ status: 'canceled', balanceCents: 0, cancelReason: parsed.data.reason, updatedAt: new Date() })
          .where(eq(orders.id, orderId));
      });
      const full = await fetchFullOrders(shop.id, orderId);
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
        afterJson: { code: full[0]?.code, clientName: full[0]?.clientName, status: 'Cancelado' },
        details: { reason: parsed.data.reason },
        isSandbox: Boolean(shop.isSandbox),
      });
      res.json(full[0]);
    } catch (err: unknown) {
      const e = err as { status?: number; message?: string };
      if (e.status) {
        res.status(e.status).json({ error: e.message });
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

      const refundSummary = await db.transaction(async (tx) => {
        const [order] = await tx
          .select()
          .from(orders)
          .where(and(eq(orders.id, orderId), eq(orders.barbershopId, shop.id)))
          .for('update')
          .limit(1);
        if (!order) throw Object.assign(new Error('Comanda não encontrada.'), { status: 404 });
        if (order.status === 'refunded') {
          throw Object.assign(new Error('Esta comanda já foi estornada integralmente.'), { status: 409 });
        }

        const beforeState = {
          status: order.status,
          totalCents: order.totalCents,
          paidCents: order.paidCents,
          refundedCents: order.refundedCents,
          balanceCents: order.balanceCents,
        };

        const activePays = await tx
          .select()
          .from(orderPayments)
          .where(and(eq(orderPayments.orderId, orderId), eq(orderPayments.status, 'active')))
          .orderBy(orderPayments.id);
        const [openReg] = await tx
          .select()
          .from(cashRegisters)
          .where(and(eq(cashRegisters.barbershopId, shop.id), eq(cashRegisters.status, 'open')))
          .limit(1);

        const refundType = parsed.data.refundType;
        let refundedNow = 0;

        if (refundType === 'full_return') {
          for (const p of activePays) {
            const remainingPay = Math.max(0, (p.appliedPaymentCents || p.amountCents) - (p.refundedCents || 0));
            await tx
              .update(orderPayments)
              .set({
                status: 'refunded',
                refundedCents: p.appliedPaymentCents || p.amountCents,
                refundReason: parsed.data.reason,
              })
              .where(eq(orderPayments.id, p.id));
            refundedNow += remainingPay;

            if (openReg && !parsed.data.returnToStoreCredit && remainingPay > 0) {
              const netRatio = p.amountCents > 0 ? p.netAmountCents / p.amountCents : 1;
              await tx.insert(cashMovements).values({
                barbershopId: shop.id,
                cashRegisterId: openReg.id,
                type: 'refund',
                method: p.method as PaymentMethod,
                amountCents: -remainingPay,
                netAmountCents: -roundCents(remainingPay * netRatio),
                feeCents: 0,
                settled: true,
                reason: `Estorno ${order.code}: ${parsed.data.reason}`,
                originOrDest: order.clientName,
                referenceType: 'order_refund',
                referenceId: String(p.id),
                createdByUserId: req.authUser?.id ?? null,
                createdByName: req.authUser?.name ?? 'Gestor',
              });
            }
          }

          // Restock remaining un-restocked quantity ONLY ONCE when resaleCondition is true
          const items = await tx
            .select()
            .from(orderItems)
            .where(and(eq(orderItems.orderId, orderId), eq(orderItems.itemType, 'product')));
          for (const it of items) {
            const alreadyRestocked = it.restockedQuantity || 0;
            const toRestock = parsed.data.resaleCondition ? Math.max(0, it.quantity - alreadyRestocked) : 0;
            await tx
              .update(orderItems)
              .set({
                returnedQuantity: it.quantity,
                restockedQuantity: alreadyRestocked + toRestock,
              })
              .where(eq(orderItems.id, it.id));
            if (toRestock > 0 && it.productId && order.paidCents > 0) {
              await tx
                .update(products)
                .set({ stockQuantity: sql`${products.stockQuantity} + ${toRestock}` })
                .where(and(eq(products.id, it.productId), eq(products.barbershopId, shop.id)));
              await tx.insert(stockMovements).values({
                barbershopId: shop.id,
                productId: it.productId,
                type: 'in',
                quantity: toRestock,
                reason: `Devolução para revenda (${order.code})`,
                createdBy: req.authUser?.id ?? null,
              });
            }
          }

          // Cancel open system receivables generated by this order so no phantom debt stays
          await tx
            .update(financialEntries)
            .set({ status: 'canceled' })
            .where(
              and(
                eq(financialEntries.barbershopId, shop.id),
                eq(financialEntries.orderId, order.id),
                eq(financialEntries.isSystemGenerated, true),
                inArray(financialEntries.status, ['pending', 'partial', 'overdue']),
              ),
            );

          await tx
            .update(orders)
            .set({
              status: 'refunded',
              paidCents: 0,
              refundedCents: (order.refundedCents || 0) + refundedNow,
              balanceCents: 0,
              cancelReason: parsed.data.reason,
              updatedAt: new Date(),
            })
            .where(eq(orders.id, orderId));

          if (order.appointmentId) {
            await tx
              .update(appointments)
              .set({ paymentStatus: 'refunded', updatedAt: new Date() })
              .where(and(eq(appointments.id, order.appointmentId), eq(appointments.barbershopId, shop.id)));
          }
        } else if (refundType === 'payment_only') {
          // Reverse selected payment(s) without returning order items -> balance reopens legitimately
          const targetPays =
            parsed.data.paymentIds && parsed.data.paymentIds.length > 0
              ? activePays.filter((p) => parsed.data.paymentIds!.includes(p.id))
              : activePays;
          if (targetPays.length === 0) {
            throw Object.assign(new Error('Nenhum pagamento ativo selecionado para estorno.'), { status: 400 });
          }
          for (const p of targetPays) {
            const remainingPay = Math.max(0, (p.appliedPaymentCents || p.amountCents) - (p.refundedCents || 0));
            await tx
              .update(orderPayments)
              .set({
                status: 'refunded',
                refundedCents: p.appliedPaymentCents || p.amountCents,
                refundReason: parsed.data.reason,
              })
              .where(eq(orderPayments.id, p.id));
            refundedNow += remainingPay;

            if (openReg && !parsed.data.returnToStoreCredit && remainingPay > 0) {
              await tx.insert(cashMovements).values({
                barbershopId: shop.id,
                cashRegisterId: openReg.id,
                type: 'refund',
                method: p.method as PaymentMethod,
                amountCents: -remainingPay,
                netAmountCents: -remainingPay,
                feeCents: 0,
                settled: true,
                reason: `Estorno pagamento ${order.code}: ${parsed.data.reason}`,
                originOrDest: order.clientName,
                referenceType: 'order_refund',
                referenceId: String(p.id),
                createdByUserId: req.authUser?.id ?? null,
                createdByName: req.authUser?.name ?? 'Gestor',
              });
            }
          }
          await tx
            .update(orders)
            .set({ refundedCents: (order.refundedCents || 0) + refundedNow })
            .where(eq(orders.id, orderId));
          const updatedOrd = await recalcOrderTotalsInTx(tx, shop.id, orderId);
          if (order.appointmentId && updatedOrd) {
            const paySt = updatedOrd.paidCents > 0 ? 'partial' : 'unpaid';
            await tx
              .update(appointments)
              .set({ paymentStatus: paySt, updatedAt: new Date() })
              .where(and(eq(appointments.id, order.appointmentId), eq(appointments.barbershopId, shop.id)));
          }
        } else {
          // partial_return
          const items = await tx
            .select()
            .from(orderItems)
            .where(and(eq(orderItems.orderId, orderId), eq(orderItems.barbershopId, shop.id)));
          let partialValueToRefund = parsed.data.refundAmountCents ?? 0;

          if (parsed.data.itemReturns && parsed.data.itemReturns.length > 0) {
            let computedFromItems = 0;
            for (const ret of parsed.data.itemReturns) {
              const it = items.find((x) => x.id === ret.orderItemId);
              if (!it) continue;
              const availableReturn = Math.max(0, it.quantity - (it.returnedQuantity || 0));
              const qtyToReturn = Math.min(availableReturn, ret.quantity);
              if (qtyToReturn <= 0) continue;
              const unitNet = it.quantity > 0 ? it.totalCents / it.quantity : 0;
              computedFromItems += roundCents(unitNet * qtyToReturn);

              const alreadyRestocked = it.restockedQuantity || 0;
              const toRestock =
                parsed.data.resaleCondition && it.itemType === 'product'
                  ? Math.min(qtyToReturn, Math.max(0, it.quantity - alreadyRestocked))
                  : 0;
              await tx
                .update(orderItems)
                .set({
                  returnedQuantity: (it.returnedQuantity || 0) + qtyToReturn,
                  restockedQuantity: alreadyRestocked + toRestock,
                })
                .where(eq(orderItems.id, it.id));

              if (toRestock > 0 && it.productId && order.paidCents > 0) {
                await tx
                  .update(products)
                  .set({ stockQuantity: sql`${products.stockQuantity} + ${toRestock}` })
                  .where(and(eq(products.id, it.productId), eq(products.barbershopId, shop.id)));
                await tx.insert(stockMovements).values({
                  barbershopId: shop.id,
                  productId: it.productId,
                  type: 'in',
                  quantity: toRestock,
                  reason: `Devolução parcial (${order.code})`,
                  createdBy: req.authUser?.id ?? null,
                });
              }
            }
            if (!parsed.data.refundAmountCents) partialValueToRefund = computedFromItems;
          }

          if (partialValueToRefund <= 0) {
            throw Object.assign(new Error('Informe os itens ou valor válido para devolução parcial.'), { status: 400 });
          }

          let remainingToRefund = Math.min(partialValueToRefund, order.paidCents);
          for (const p of activePays) {
            if (remainingToRefund <= 0) break;
            const payAvail = Math.max(0, (p.appliedPaymentCents || p.amountCents) - (p.refundedCents || 0));
            if (payAvail <= 0) continue;
            const take = Math.min(remainingToRefund, payAvail);
            const fullPayRefunded = take >= payAvail;
            await tx
              .update(orderPayments)
              .set({
                refundedCents: (p.refundedCents || 0) + take,
                status: fullPayRefunded ? 'refunded' : 'active',
                refundReason: parsed.data.reason,
              })
              .where(eq(orderPayments.id, p.id));
            remainingToRefund -= take;
            refundedNow += take;

            if (openReg && !parsed.data.returnToStoreCredit) {
              await tx.insert(cashMovements).values({
                barbershopId: shop.id,
                cashRegisterId: openReg.id,
                type: 'refund',
                method: p.method as PaymentMethod,
                amountCents: -take,
                netAmountCents: -take,
                feeCents: 0,
                settled: true,
                reason: `Estorno parcial ${order.code}: ${parsed.data.reason}`,
                originOrDest: order.clientName,
                referenceType: 'order_refund',
                referenceId: String(p.id),
                createdByUserId: req.authUser?.id ?? null,
                createdByName: req.authUser?.name ?? 'Gestor',
              });
            }
          }

          await tx
            .update(orders)
            .set({ refundedCents: (order.refundedCents || 0) + refundedNow })
            .where(eq(orders.id, orderId));
          await recalcOrderTotalsInTx(tx, shop.id, orderId);
        }

        if (parsed.data.returnToStoreCredit && order.clientId && refundedNow > 0) {
          await tx
            .update(clients)
            .set({ creditBalanceCents: sql`${clients.creditBalanceCents} + ${refundedNow}`, updatedAt: new Date() })
            .where(and(eq(clients.id, order.clientId), eq(clients.barbershopId, shop.id)));
        }

        if (openReg) {
          const allMovs = await tx.select().from(cashMovements).where(eq(cashMovements.cashRegisterId, openReg.id));
          const totals = calculateCashRegisterTotals(allMovs.map(serializeCashMovement), openReg.openingBalanceCents);
          await tx
            .update(cashRegisters)
            .set({ expectedCashCents: totals.expectedPhysicalCashCents })
            .where(eq(cashRegisters.id, openReg.id));
        }

        return { beforeState, refundedNow, refundType, code: order.code, clientName: order.clientName };
      });

      const full = await fetchFullOrders(shop.id, orderId);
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
          totalCents: full[0]?.totalCents,
          differenceCents: full[0]?.balanceCents ?? 0,
          status: full[0]?.status === 'refunded' ? 'Estornado' : full[0]?.status,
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

      res.json(full[0]);
    } catch (err: unknown) {
      const e = err as { status?: number; message?: string };
      if (e.status) {
        res.status(e.status).json({ error: e.message });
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

      const allOrds = await fetchFullOrders(shop.id);
      const impacted = allOrds
        .filter((o) => o.status === 'refunded')
        .map((o) => {
          const refundedSum = o.payments
            .filter((p) => p.status === 'refunded')
            .reduce((a, p) => a + (p.appliedPaymentCents || p.amountCents), 0);
          const needsRepair =
            o.balanceCents !== 0 ||
            o.paidCents !== 0 ||
            ((o.refundedCents || 0) === 0 && refundedSum > 0);
          return {
            orderId: o.id,
            code: o.code,
            clientName: o.clientName,
            totalCents: o.totalCents,
            currentPaidCents: o.paidCents,
            currentBalanceCents: o.balanceCents,
            currentRefundedCents: o.refundedCents || 0,
            proposedPaidCents: 0,
            proposedBalanceCents: 0,
            proposedRefundedCents: Math.max(o.refundedCents || 0, refundedSum),
            needsRepair,
          };
        })
        .filter((x) => x.needsRepair);

      if (!simulate && impacted.length > 0) {
        if (!permissions.authorizeRefunds) {
          res.status(403).json({ error: 'Apenas perfis com authorizeRefunds podem aplicar correção.' });
          return;
        }
        await db.transaction(async (tx) => {
          for (const item of impacted) {
            await tx
              .update(orders)
              .set({
                paidCents: 0,
                balanceCents: 0,
                refundedCents: item.proposedRefundedCents,
                updatedAt: new Date(),
              })
              .where(and(eq(orders.id, item.orderId), eq(orders.barbershopId, shop.id)));
          }
        });
        await recordAudit({
          barbershopId: shop.id,
          userId: req.authUser?.id,
          actorName: req.authUser?.name,
          actorRole: role,
          module: 'integridade',
          action: 'order.refund_reconciled',
          entityType: 'order',
          reason: 'Reconciliação auditada de estornos históricos (DEF-012)',
          afterJson: { repairedCount: impacted.length, codes: impacted.map((x) => x.code) },
          isSandbox: Boolean(shop.isSandbox),
        });
      }

      res.json({
        simulate,
        impactedCount: impacted.length,
        impacted,
      });
    } catch (err) {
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
      await ensureDefaultExpenseCategories(shop.id);
      const rows = await db
        .select()
        .from(expenseCategories)
        .where(eq(expenseCategories.barbershopId, shop.id))
        .orderBy(expenseCategories.name);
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
      const [created] = await db
        .insert(expenseCategories)
        .values({ ...parsed.data, barbershopId: shop.id, isDefault: false })
        .returning();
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
      const list = await fetchEntriesWithCategories(shop.id);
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
      const count = d.recurrence === 'once' ? 1 : Math.max(1, Math.min(24, d.occurrences));
      const dueDates = buildNextRecurrenceDates(d.dueDate, d.recurrence, count);
      const compDates = buildNextRecurrenceDates(d.competenceDate, d.recurrence, count);
      const groupId = count > 1 ? `REC-${crypto.randomBytes(4).toString('hex').toUpperCase()}` : null;

      const created = await db.transaction(async (tx) => {
        if (d.idempotencyKey) {
          const [dup] = await tx
            .select()
            .from(financialEntries)
            .where(eq(financialEntries.idempotencyKey, d.idempotencyKey))
            .limit(1);
          if (dup) return [dup];
        }
        const inserted: (typeof financialEntries.$inferSelect)[] = [];
        for (let i = 0; i < dueDates.length; i++) {
          const paidNow = d.paidImmediately && i === 0;
          const [row] = await tx
            .insert(financialEntries)
            .values({
              barbershopId: shop.id,
              kind: d.kind,
              categoryId: d.categoryId ?? null,
              description: count > 1 ? `${d.description} (${i + 1}/${count})` : d.description,
              counterparty: d.counterparty,
              amountCents: d.amountCents,
              paidAmountCents: paidNow ? d.amountCents : 0,
              competenceDate: compDates[i] ?? d.competenceDate,
              dueDate: dueDates[i],
              paidDate: paidNow ? d.dueDate : null,
              paymentMethod: d.paymentMethod ?? null,
              recurrence: d.recurrence,
              recurrenceGroupId: groupId,
              recurrenceSeq: i + 1,
              status: paidNow ? 'paid' : 'pending',
              notes: d.notes,
              isSystemGenerated: false,
              idempotencyKey: i === 0 ? (d.idempotencyKey ?? null) : null,
              createdByUserId: req.authUser?.id ?? null,
            })
            .returning();
          inserted.push(row);
        }
        return inserted;
      });

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        action: 'financial_entry.created',
        entityType: 'financial_entry',
        entityId: created[0]?.id,
        details: { kind: d.kind, amountCents: d.amountCents, recurrence: d.recurrence, occurrences: created.length },
      });

      res.status(201).json({ entries: created.map((e) => ({ ...e, createdAt: e.createdAt.toISOString() })) });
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

      const updated = await db.transaction(async (tx) => {
        const [entry] = await tx
          .select()
          .from(financialEntries)
          .where(and(eq(financialEntries.id, id), eq(financialEntries.barbershopId, shop.id)))
          .for('update')
          .limit(1);
        if (!entry) throw Object.assign(new Error('Lançamento não encontrado.'), { status: 404 });
        if (entry.status === 'canceled') {
          throw Object.assign(new Error('Não é possível dar baixa em lançamento cancelado.'), { status: 409 });
        }

        const nextInterest = entry.interestCents + d.interestCents;
        const nextFine = entry.fineCents + d.fineCents;
        const nextDiscount = entry.discountCents + d.discountCents;
        const nextPaid = entry.paidAmountCents + d.amountCents;
        const totalDue = Math.max(0, entry.amountCents + nextInterest + nextFine - nextDiscount);
        if (nextPaid > totalDue) {
          throw Object.assign(new Error('Valor da baixa excede o saldo devedor do título.'), { status: 409 });
        }
        const nextStatus = nextPaid >= totalDue ? 'paid' : 'partial';

        let cashRegId = entry.cashRegisterId;
        if (d.registerInCash) {
          const [openReg] = await tx
            .select()
            .from(cashRegisters)
            .where(and(eq(cashRegisters.barbershopId, shop.id), eq(cashRegisters.status, 'open')))
            .limit(1);
          if (openReg) {
            cashRegId = openReg.id;
            await tx.insert(cashMovements).values({
              barbershopId: shop.id,
              cashRegisterId: openReg.id,
              type: entry.kind === 'receivable' ? 'manual_in' : 'manual_out',
              method: d.paymentMethod,
              amountCents: d.amountCents,
              netAmountCents: d.amountCents,
              feeCents: 0,
              settled: true,
              reason: `${entry.kind === 'receivable' ? 'Recebimento' : 'Pagamento'}: ${entry.description}`,
              originOrDest: entry.counterparty,
              referenceType: 'financial_entry',
              referenceId: String(entry.id),
              createdByUserId: req.authUser?.id ?? null,
              createdByName: req.authUser?.name ?? 'Operador',
            });
            const allMovs = await tx.select().from(cashMovements).where(eq(cashMovements.cashRegisterId, openReg.id));
            const totals = calculateCashRegisterTotals(allMovs.map(serializeCashMovement), openReg.openingBalanceCents);
            await tx
              .update(cashRegisters)
              .set({ expectedCashCents: totals.expectedPhysicalCashCents })
              .where(eq(cashRegisters.id, openReg.id));
          }
        }

        const [saved] = await tx
          .update(financialEntries)
          .set({
            paidAmountCents: nextPaid,
            interestCents: nextInterest,
            fineCents: nextFine,
            discountCents: nextDiscount,
            paidDate,
            paymentMethod: d.paymentMethod,
            status: nextStatus,
            cashRegisterId: cashRegId,
            updatedAt: new Date(),
          })
          .where(eq(financialEntries.id, entry.id))
          .returning();

        return saved;
      });

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        action: 'financial_entry.paid',
        entityType: 'financial_entry',
        entityId: updated.id,
        details: { amountCents: d.amountCents, status: updated.status },
      });

      res.json({ ...updated, createdAt: updated.createdAt.toISOString() });
    } catch (err: unknown) {
      const e = err as { status?: number; message?: string };
      if (e.status) {
        res.status(e.status).json({ error: e.message });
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
      const [updated] = await db
        .update(financialEntries)
        .set({ status: 'canceled', updatedAt: new Date() })
        .where(and(eq(financialEntries.id, id), eq(financialEntries.barbershopId, shop.id)))
        .returning();
      if (!updated) {
        res.status(404).json({ error: 'Lançamento não encontrado.' });
        return;
      }
      res.json({ ...updated, createdAt: updated.createdAt.toISOString() });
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
      const rows = await db
        .select()
        .from(commissionRules)
        .where(eq(commissionRules.barbershopId, shop.id))
        .orderBy(commissionRules.priority, commissionRules.id);
      res.json({ rules: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })) });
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
      const [created] = await db
        .insert(commissionRules)
        .values({ ...parsed.data, barbershopId: shop.id, isActive: true })
        .returning();
      res.status(201).json({ ...created, createdAt: created.createdAt.toISOString() });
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
      await db.delete(commissionRules).where(and(eq(commissionRules.id, id), eq(commissionRules.barbershopId, shop.id)));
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
      const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE);
      const monthDef = currentMonthRange(todayKey);
      const periodStart = String(req.query['startDate'] || monthDef.start);
      const periodEnd = String(req.query['endDate'] || monthDef.end);

      const [profs, allOrders, appts, payouts] = await Promise.all([
        db.select().from(professionals).where(eq(professionals.barbershopId, shop.id)).orderBy(professionals.id),
        fetchFullOrders(shop.id),
        db.select().from(appointments).where(eq(appointments.barbershopId, shop.id)),
        db.select().from(commissionPayouts).where(and(eq(commissionPayouts.barbershopId, shop.id), ne(commissionPayouts.status, 'canceled'))),
      ]);

      const paidItemKeys = new Set<string>();
      for (const pay of payouts) {
        const keys = Array.isArray(pay.itemIdsJson) ? (pay.itemIdsJson as string[]) : [];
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

      const payout = await db.transaction(async (tx) => {
        // Lock shop row briefly to serialize concurrent payout closures and prevent double-pay
        await tx
          .select({ id: barbershops.id })
          .from(barbershops)
          .where(eq(barbershops.id, shop.id))
          .for('update');
        const existingPayouts = await tx
          .select({ itemIdsJson: commissionPayouts.itemIdsJson })
          .from(commissionPayouts)
          .where(and(eq(commissionPayouts.barbershopId, shop.id), ne(commissionPayouts.status, 'canceled')));
        const alreadyPaid = new Set<string>();
        for (const ep of existingPayouts) {
          const arr = Array.isArray(ep.itemIdsJson) ? (ep.itemIdsJson as string[]) : [];
          for (const k of arr) alreadyPaid.add(k);
        }
        const dup = d.itemKeys.find((k) => alreadyPaid.has(k));
        if (dup) {
          throw Object.assign(new Error('Um ou mais itens já foram incluídos em outro repasse pago.'), { status: 409 });
        }

        const [prof] = await tx
          .select()
          .from(professionals)
          .where(and(eq(professionals.id, d.professionalId), eq(professionals.barbershopId, shop.id)))
          .limit(1);
        if (!prof) throw Object.assign(new Error('Profissional não encontrado.'), { status: 404 });

        const [commCat] = await tx
          .select()
          .from(expenseCategories)
          .where(and(eq(expenseCategories.barbershopId, shop.id), eq(expenseCategories.type, 'commission')))
          .limit(1);

        const netPayoutCents = Math.max(0, d.commissionCents - d.advanceCents);
        const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE);

        const [entry] = await tx
          .insert(financialEntries)
          .values({
            barbershopId: shop.id,
            kind: 'payable',
            categoryId: commCat?.id ?? null,
            description: `Repasse comissão · ${prof.displayName || prof.name} (${d.periodStart} a ${d.periodEnd})`,
            counterparty: prof.displayName || prof.name,
            amountCents: netPayoutCents,
            paidAmountCents: netPayoutCents,
            competenceDate: d.periodEnd,
            dueDate: todayKey,
            paidDate: todayKey,
            paymentMethod: d.paymentMethod,
            recurrence: 'once',
            status: 'paid',
            notes: d.notes,
            isSystemGenerated: true,
            createdByUserId: req.authUser?.id ?? null,
          })
          .returning();

        const [saved] = await tx
          .insert(commissionPayouts)
          .values({
            barbershopId: shop.id,
            code: makeCode('COM'),
            professionalId: prof.id,
            periodStart: d.periodStart,
            periodEnd: d.periodEnd,
            grossCents: d.grossCents,
            cardFeeCents: 0,
            advanceCents: d.advanceCents,
            commissionCents: d.commissionCents,
            netPayoutCents,
            servicesCount: d.servicesCount,
            productsCount: d.productsCount,
            status: 'paid',
            financialEntryId: entry.id,
            paymentMethod: d.paymentMethod,
            notes: d.notes,
            itemIdsJson: d.itemKeys,
            paidAt: new Date(),
            createdByUserId: req.authUser?.id ?? null,
          })
          .returning();

        return saved;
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
      const e = err as { status?: number; message?: string };
      if (e.status) {
        res.status(e.status).json({ error: e.message });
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
      const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE);
      const [goalRows, allOrders, allClients, allAppts] = await Promise.all([
        db.select().from(financialGoals).where(eq(financialGoals.barbershopId, shop.id)).orderBy(desc(financialGoals.createdAt)),
        fetchFullOrders(shop.id),
        db.select().from(clients).where(eq(clients.barbershopId, shop.id)),
        db.select().from(appointments).where(eq(appointments.barbershopId, shop.id)),
      ]);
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
      const [created] = await db
        .insert(financialGoals)
        .values({ ...parsed.data, barbershopId: shop.id, isActive: true })
        .returning();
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
      await db.delete(financialGoals).where(and(eq(financialGoals.id, id), eq(financialGoals.barbershopId, shop.id)));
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
      const config = resolveFinanceConfig(shop.financeConfigJson);
      const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE);
      const monthDef = currentMonthRange(todayKey);
      const startDate = String(req.query['startDate'] || monthDef.start);
      const endDate = String(req.query['endDate'] || monthDef.end);
      const regime = req.query['regime'] === 'cash' ? 'cash' : 'accrual';

      const [allOrders, allEntries, allAppts] = await Promise.all([
        fetchFullOrders(shop.id),
        fetchEntriesWithCategories(shop.id),
        db.select().from(appointments).where(eq(appointments.barbershopId, shop.id)),
      ]);
      const dre = computeDRE({
        regime,
        startDate,
        endDate,
        orders: allOrders,
        legacyAppointments: allAppts.map((a) => ({
          ...a,
          paymentMethod: a.paymentMethod as PaymentMethod,
          paymentStatus: a.paymentStatus as AppointmentType['paymentStatus'],
          status: a.status as AppointmentType['status'],
          source: a.source === 'admin' ? 'admin' : 'public',
          effectiveCompletedAt: a.effectiveCompletedAt ? a.effectiveCompletedAt.toISOString() : null,
          createdAt: a.createdAt.toISOString(),
        })),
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
      const rows = await db
        .select()
        .from(giftCards)
        .where(eq(giftCards.barbershopId, shop.id))
        .orderBy(desc(giftCards.createdAt));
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
      const [created] = await db
        .insert(giftCards)
        .values({
          barbershopId: shop.id,
          code: makeCode('VLP'),
          clientId: parsed.data.clientId ?? null,
          initialCents: parsed.data.initialCents,
          balanceCents: parsed.data.initialCents,
          status: 'active',
        })
        .returning();
      res.status(201).json({ ...created, expiresAt: null, createdAt: created.createdAt.toISOString() });
    } catch (err) {
      console.error('Create gift card failed:', err);
      res.status(500).json({ error: 'Erro ao emitir vale-presente.' });
    }
  });
}
