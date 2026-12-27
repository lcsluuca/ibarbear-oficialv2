import crypto from 'node:crypto';
import { and, desc, eq, gte, inArray, lte, ne, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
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
  integrityReports,
  orderItems,
  orderPayments,
  orders,
  products,
  professionals,
  services,
  stockMovements,
  teamMembers,
} from '../../db/schema.ts';
import {
  buildNextRecurrenceDates,
  calculateCashRegisterTotals,
  currentMonthRange,
  DEFAULT_EXPENSE_CATEGORIES,
  evaluateCashClosingAlerts,
  OWNER_PERMISSIONS,
  resolveCommissionForItem,
  resolveEffectivePermissions,
  resolveFinanceConfig,
  roundCents,
} from '../../utils/erpFinance.ts';
import { addDays, DEFAULT_TIMEZONE, getTodayKeyInZone } from '../../utils/scheduling.ts';
import type {
  CashClosingAlert,
  CashMovement,
  CashRegister,
  CommissionRule,
  DayKey,
  DiscountApprovalAudit,
  FinanceConfig,
  FinancialEntry,
  OrderItemRecord,
  OrderPaymentRecord,
  OrderRecord,
  PaymentMethod,
  PermissionMatrix,
  ProgressiveTier,
  TeamRole,
} from '../../types/index.ts';
import type {
  BarbershopEntity,
  CommissionPayoutEntity,
  DatabaseContext,
  ExpenseCategoryEntity,
} from '../interfaces/repositories.ts';
import { getHomologFirestoreDriver } from '../providers/firestore/client.ts';
import { stripUndefinedFields, toDate, toIntegerCents, toNullableDate } from '../adapters/firestoreAdapters.ts';
import { ConflictError, NotFoundError, ValidationError } from '../validators/databaseValidators.ts';
import type { IntegrityDataset } from '../../utils/integrityChecks.ts';

export type PgTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export function makeErpCode(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

export function serializePgCashRegister(r: typeof cashRegisters.$inferSelect): CashRegister {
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

export function serializePgCashMovement(m: typeof cashMovements.$inferSelect): CashMovement {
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

export function mapFsCashRegister(
  id: string,
  barbershopId: number,
  d: Record<string, unknown>,
): CashRegister {
  const numId = Number(d['id'] ?? id);
  return {
    id: numId,
    barbershopId: Number(d['barbershopId'] ?? barbershopId),
    code: String(d['code'] ?? ''),
    status: d['status'] === 'closed' ? 'closed' : 'open',
    openedByUserId: d['openedByUserId'] != null ? Number(d['openedByUserId']) : null,
    openedByName: String(d['openedByName'] ?? ''),
    openedAt: toDate(d['openedAt']).toISOString(),
    openingBalanceCents: toIntegerCents(d['openingBalanceCents'], 0),
    openingNotes: String(d['openingNotes'] ?? ''),
    closedByUserId: d['closedByUserId'] != null ? Number(d['closedByUserId']) : null,
    closedByName: (d['closedByName'] as string | null) ?? null,
    closedAt: d['closedAt'] ? toDate(d['closedAt']).toISOString() : null,
    expectedCashCents: toIntegerCents(d['expectedCashCents'], 0),
    countedCashCents: d['countedCashCents'] != null ? toIntegerCents(d['countedCashCents'], 0) : null,
    divergenceCents: d['divergenceCents'] != null ? toIntegerCents(d['divergenceCents'], 0) : null,
    divergenceReason: (d['divergenceReason'] as string | null) ?? null,
    blindMode: Boolean(d['blindMode'] ?? false),
    denominationsJson: (d['denominationsJson'] as Record<string, number> | null) ?? null,
    alertsSnapshotJson: (d['alertsSnapshotJson'] as CashClosingAlert[] | null) ?? null,
    approvedByUserId: d['approvedByUserId'] != null ? Number(d['approvedByUserId']) : null,
    approvedByName: (d['approvedByName'] as string | null) ?? null,
    summaryJson: (d['summaryJson'] as Record<string, unknown> | null) ?? null,
  };
}

export function mapFsCashMovement(
  id: string,
  barbershopId: number,
  d: Record<string, unknown>,
): CashMovement {
  const numId = Number(d['id'] ?? id);
  return {
    id: numId,
    barbershopId: Number(d['barbershopId'] ?? barbershopId),
    cashRegisterId: Number(d['cashRegisterId'] ?? 0),
    type: (d['type'] as CashMovement['type']) || 'sale_in',
    method: (d['method'] as PaymentMethod) || 'cash',
    amountCents: toIntegerCents(d['amountCents'], 0),
    netAmountCents: toIntegerCents(d['netAmountCents'], 0),
    feeCents: toIntegerCents(d['feeCents'], 0),
    settled: Boolean(d['settled'] ?? true),
    reason: String(d['reason'] ?? ''),
    originOrDest: String(d['originOrDest'] ?? ''),
    referenceType: (d['referenceType'] as string | null) ?? null,
    referenceId: (d['referenceId'] as string | null) ?? null,
    createdByUserId: d['createdByUserId'] != null ? Number(d['createdByUserId']) : null,
    createdByName: String(d['createdByName'] ?? ''),
    createdAt: toDate(d['createdAt']).toISOString(),
  };
}

export async function ensureDefaultExpenseCategoriesOp(
  ctx: DatabaseContext,
  barbershopId: number,
): Promise<void> {
  if (ctx.provider === 'postgres') {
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
    return;
  }

  await ctx.financial.ensureDefaultCategories(barbershopId);
}

export async function resolveCallerRoleAndPermsOp(
  ctx: DatabaseContext,
  authUserId: number | null | undefined,
  shop: Pick<BarbershopEntity, 'id' | 'ownerId' | 'financeConfigJson'>,
): Promise<{
  role: TeamRole;
  permissions: PermissionMatrix;
  config: FinanceConfig;
  professionalId: number | null;
}> {
  const config = resolveFinanceConfig(shop.financeConfigJson);
  if (authUserId && authUserId === shop.ownerId) {
    return { role: 'owner', permissions: { ...OWNER_PERMISSIONS }, config, professionalId: null };
  }

  if (ctx.provider === 'postgres') {
    const [member] = await db
      .select()
      .from(teamMembers)
      .where(
        and(
          eq(teamMembers.barbershopId, shop.id),
          eq(teamMembers.userId, authUserId ?? -1),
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

  const members = await ctx.team.listByShop(shop.id);
  const member = members.find((m) => m.userId === (authUserId ?? -1) && m.isActive);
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
      : resolveEffectivePermissions(role, config, member.permissionsJson);
  return { role, permissions, config, professionalId: member.professionalId ?? null };
}

export async function fetchFullOrdersOp(
  ctx: DatabaseContext,
  barbershopId: number,
  filterOrderId?: number,
): Promise<OrderRecord[]> {
  if (ctx.provider === 'postgres') {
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
    const profMap = new Map(profRows.map((p) => [p.id, p.displayName?.trim() || p.name]));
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

  // Firestore path
  if (filterOrderId !== undefined) {
    const single = await ctx.orders.findById(barbershopId, filterOrderId);
    if (!single) return [];
    const [profs, pays] = await Promise.all([
      ctx.professionals.listByShop(barbershopId),
      single.payments.length > 0 ? Promise.resolve(single.payments) : ctx.payments.listByOrder(barbershopId, single.id),
    ]);
    const profMap = new Map<number, string>(profs.map((p) => [p.id, p.displayName?.trim() || p.name]));
    return [
      {
        ...single,
        professionalName: single.professionalId ? (profMap.get(single.professionalId) ?? single.professionalName ?? null) : null,
        items: single.items.map((it) => ({
          ...it,
          professionalName: it.professionalId ? (profMap.get(it.professionalId) ?? it.professionalName ?? null) : null,
        })),
        payments: pays,
      },
    ];
  }

  const [allOrdersRes, profs] = await Promise.all([
    ctx.orders.listByShop(barbershopId, { limit: 1000 }),
    ctx.professionals.listByShop(barbershopId),
  ]);
  const profMap = new Map<number, string>(profs.map((p) => [p.id, p.displayName?.trim() || p.name]));
  return allOrdersRes.items.map((o) => ({
    ...o,
    professionalName: o.professionalId ? (profMap.get(o.professionalId) ?? o.professionalName ?? null) : null,
    items: o.items.map((it) => ({
      ...it,
      professionalName: it.professionalId ? (profMap.get(it.professionalId) ?? it.professionalName ?? null) : null,
    })),
  }));
}

export async function fetchEntriesWithCategoriesOp(
  ctx: DatabaseContext,
  barbershopId: number,
): Promise<FinancialEntry[]> {
  await ensureDefaultExpenseCategoriesOp(ctx, barbershopId);
  const today = getTodayKeyInZone(DEFAULT_TIMEZONE);

  if (ctx.provider === 'postgres') {
    const [rows, cats] = await Promise.all([
      db
        .select()
        .from(financialEntries)
        .where(eq(financialEntries.barbershopId, barbershopId))
        .orderBy(desc(financialEntries.dueDate), desc(financialEntries.id)),
      db.select().from(expenseCategories).where(eq(expenseCategories.barbershopId, barbershopId)),
    ]);
    const catMap = new Map(cats.map((c) => [c.id, c]));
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

  const [rows, cats] = await Promise.all([
    ctx.financial.listEntries(barbershopId),
    ctx.financial.listCategories(barbershopId),
  ]);
  const catMap = new Map(cats.map((c) => [c.id, c]));
  return rows
    .map((e) => {
      const cat = e.categoryId ? catMap.get(e.categoryId) : undefined;
      let status = e.status;
      if ((status === 'pending' || status === 'partial') && e.dueDate < today) {
        status = 'overdue';
      }
      return {
        ...e,
        categoryName: cat?.name ?? e.categoryName ?? null,
        categoryType: cat?.type ?? e.categoryType ?? null,
        status,
      };
    })
    .sort((a, b) => (b.dueDate !== a.dueDate ? b.dueDate.localeCompare(a.dueDate) : b.id - a.id));
}

export async function ensureOrderForAppointmentOp(
  ctx: DatabaseContext,
  params: {
    shop: BarbershopEntity;
    appointmentId: number;
    userId: number | null;
    pgTx?: PgTx;
  },
): Promise<{ id: number } | null> {
  const { shop, appointmentId, userId, pgTx } = params;
  if (ctx.provider === 'postgres') {
    const runner = async (tx: PgTx) => {
      const [appt] = await tx
        .select()
        .from(appointments)
        .where(and(eq(appointments.id, appointmentId), eq(appointments.barbershopId, shop.id)))
        .limit(1);
      if (!appt) return null;

      const [existing] = await tx
        .select({ id: orders.id })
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
          code: makeErpCode('CMD'),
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
        .returning({ id: orders.id });

      const [prof] = await tx
        .select()
        .from(professionals)
        .where(eq(professionals.id, appt.professionalId))
        .limit(1);
      const [svc] = await tx
        .select()
        .from(services)
        .where(eq(services.id, appt.serviceId))
        .limit(1);
      const timeHHMM = `${String(Math.floor(appt.startMinutes / 60)).padStart(2, '0')}:${String(appt.startMinutes % 60).padStart(2, '0')}`;
      const comm = resolveCommissionForItem({
        itemType: 'service',
        itemTotalCents: appt.priceCentsSnapshot,
        quantity: 1,
        professional: prof ?? null,
        service: svc ?? null,
        rules,
        defaultProductCommissionRate: config.defaultProductCommissionRate,
        dateKey: appt.date,
        timeHHMM,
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
    };
    return pgTx ? runner(pgTx) : db.transaction(runner);
  }

  // Firestore path
  const driver = ctx.firestoreDriver ?? getHomologFirestoreDriver();
  return driver.runTransaction(async (tx) => {
    const apptRef = driver.doc(`barbershops/${shop.id}/appointments/${appointmentId}`);
    const existingQuery = driver
      .collection(`barbershops/${shop.id}/orders`)
      .where('appointmentId', '==', appointmentId);
    const rulesQuery = driver
      .collection(`barbershops/${shop.id}/commissionRules`)
      .where('isActive', '==', true);
    const seqRef = driver.doc('systemSettings/sequences');

    const [apptSnap, existingSnap, rulesSnap, seqSnap] = await Promise.all([
      tx.get(apptRef),
      tx.getQuery(existingQuery),
      tx.getQuery(rulesQuery),
      tx.get(seqRef),
    ]);
    if (!apptSnap.exists) return null;
    const activeExisting = existingSnap.docs.find((d) => d.data()?.['status'] !== 'canceled');
    if (activeExisting) {
      return { id: Number(activeExisting.data()!['id'] ?? activeExisting.id) };
    }

    const appt = apptSnap.data()!;
    const profId = Number(appt['professionalId']);
    const serviceId = Number(appt['serviceId']);
    const [profSnap, svcSnap] = await Promise.all([
      tx.get(driver.doc(`barbershops/${shop.id}/professionals/${profId}`)),
      tx.get(driver.doc(`barbershops/${shop.id}/services/${serviceId}`)),
    ]);

    const config = resolveFinanceConfig(shop.financeConfigJson);
    const rules: CommissionRule[] = rulesSnap.docs.map((d) => {
      const r = d.data()!;
      return {
        id: Number(r['id'] ?? d.id),
        barbershopId: shop.id,
        professionalId: r['professionalId'] != null ? Number(r['professionalId']) : null,
        itemType: r['itemType'] === 'product' ? 'product' : 'service',
        serviceId: r['serviceId'] != null ? Number(r['serviceId']) : null,
        productId: r['productId'] != null ? Number(r['productId']) : null,
        ruleType: r['ruleType'] === 'fixed' ? 'fixed' : 'percent',
        percentRate: Number(r['percentRate'] ?? 0),
        fixedCents: toIntegerCents(r['fixedCents'], 0),
        progressiveTiersJson: Array.isArray(r['progressiveTiersJson'])
          ? (r['progressiveTiersJson'] as ProgressiveTier[])
          : [],
        dayKeysJson: Array.isArray(r['dayKeysJson']) ? (r['dayKeysJson'] as DayKey[]) : [],
        startHour: (r['startHour'] as string | null) ?? null,
        endHour: (r['endHour'] as string | null) ?? null,
        priority: Number(r['priority'] ?? 0),
        isActive: true,
        createdAt: toDate(r['createdAt']).toISOString(),
      };
    });

    const priceCents = toIntegerCents(appt['priceCentsSnapshot'], 0);
    const startMins = Number(appt['startMinutes'] ?? 0);
    const timeHHMM = `${String(Math.floor(startMins / 60)).padStart(2, '0')}:${String(startMins % 60).padStart(2, '0')}`;
    const profObj = profSnap.exists
      ? { id: profId, commissionRate: Number(profSnap.data()!['commissionRate'] ?? 50) }
      : null;
    const svcObj = svcSnap.exists
      ? {
          id: serviceId,
          defaultCommissionRate:
            svcSnap.data()!['defaultCommissionRate'] != null
              ? Number(svcSnap.data()!['defaultCommissionRate'])
              : null,
        }
      : null;

    const comm = resolveCommissionForItem({
      itemType: 'service',
      itemTotalCents: priceCents,
      quantity: 1,
      professional: profObj,
      service: svcObj,
      rules,
      defaultProductCommissionRate: config.defaultProductCommissionRate,
      dateKey: String(appt['date']),
      timeHHMM,
    });

    const seqData = seqSnap.exists ? seqSnap.data() || {} : {};
    const nextOrderId = Number(seqData['orders'] ?? 0) + 1;
    const nextItemId = Number(seqData['orderItems'] ?? 0) + 1;
    const now = new Date();
    const orderStatus = appt['status'] === 'awaiting_payment' ? 'awaiting_payment' : 'in_progress';
    const itemRecord: OrderItemRecord = {
      id: nextItemId,
      orderId: nextOrderId,
      itemType: 'service',
      serviceId,
      productId: null,
      professionalId: profId,
      professionalName: profSnap.exists ? String(profSnap.data()!['name'] ?? '') : null,
      descriptionSnapshot: String(appt['serviceNameSnapshot'] ?? 'Serviço'),
      quantity: 1,
      unitPriceCents: priceCents,
      costCentsSnapshot: 0,
      discountCents: 0,
      totalCents: priceCents,
      commissionRateSnapshot: comm.ratePercent,
      commissionFixedCents: comm.fixedCents,
      commissionCents: comm.commissionCents,
      commissionRuleSource: comm.source,
      returnedQuantity: 0,
      restockedQuantity: 0,
    };

    const orderDoc = stripUndefinedFields({
      id: nextOrderId,
      legacyId: nextOrderId,
      barbershopId: shop.id,
      code: makeErpCode('CMD'),
      type: 'tab',
      status: orderStatus,
      clientId: appt['clientId'] != null ? Number(appt['clientId']) : null,
      clientName: String(appt['clientName'] ?? 'Cliente'),
      appointmentId,
      professionalId: profId,
      subtotalCents: priceCents,
      discountCents: 0,
      discountReason: '',
      discountApprovedByUserId: null,
      discountApprovedByName: null,
      discountApprovalJson: null,
      surchargeCents: 0,
      tipCents: 0,
      taxCents: 0,
      totalCents: priceCents,
      paidCents: 0,
      refundedCents: 0,
      balanceCents: priceCents,
      correlationId: null,
      notes: String(appt['notes'] ?? ''),
      cancelReason: null,
      openedByUserId: userId,
      effectiveDate: String(appt['effectiveDate'] || appt['date']),
      paidAt: null,
      createdAt: now,
      updatedAt: now,
      items: [itemRecord],
      payments: [] as OrderPaymentRecord[],
    });

    tx.set(seqRef, { ...seqData, orders: nextOrderId, orderItems: nextItemId, updatedAt: now }, { merge: true });
    tx.create(driver.doc(`barbershops/${shop.id}/orders/${nextOrderId}`), orderDoc);
    return { id: nextOrderId };
  }, 'erp.ensureOrderForAppointment');
}

// ---------------------------------------------------------------------------
// CASH REGISTER OPERATIONS
// ---------------------------------------------------------------------------

export async function listCashRegistersOp(
  ctx: DatabaseContext,
  barbershopId: number,
): Promise<CashRegister[]> {
  if (ctx.provider === 'postgres') {
    const rows = await db
      .select()
      .from(cashRegisters)
      .where(eq(cashRegisters.barbershopId, barbershopId))
      .orderBy(desc(cashRegisters.openedAt));
    return rows.map(serializePgCashRegister);
  }
  return ctx.cashRegisters.listByShop(barbershopId, 100);
}

export async function getCurrentCashRegisterOp(
  ctx: DatabaseContext,
  barbershopId: number,
): Promise<{ register: CashRegister | null; movements: CashMovement[]; totals: ReturnType<typeof calculateCashRegisterTotals> | null }> {
  if (ctx.provider === 'postgres') {
    const [openReg] = await db
      .select()
      .from(cashRegisters)
      .where(and(eq(cashRegisters.barbershopId, barbershopId), eq(cashRegisters.status, 'open')))
      .orderBy(desc(cashRegisters.openedAt))
      .limit(1);
    if (!openReg) return { register: null, movements: [], totals: null };
    const movs = await db
      .select()
      .from(cashMovements)
      .where(and(eq(cashMovements.cashRegisterId, openReg.id), eq(cashMovements.barbershopId, barbershopId)))
      .orderBy(cashMovements.createdAt);
    const serialized = movs.map(serializePgCashMovement);
    return {
      register: serializePgCashRegister(openReg),
      movements: serialized,
      totals: calculateCashRegisterTotals(serialized, openReg.openingBalanceCents),
    };
  }

  const openReg = await ctx.cashRegisters.findOpen(barbershopId);
  if (!openReg) return { register: null, movements: [], totals: null };
  const movs = await ctx.cashRegisters.listMovements(barbershopId, openReg.id);
  return {
    register: openReg,
    movements: movs,
    totals: calculateCashRegisterTotals(movs, openReg.openingBalanceCents),
  };
}

export async function getCashRegisterMovementsOp(
  ctx: DatabaseContext,
  barbershopId: number,
  cashRegisterId: number,
): Promise<{ register: CashRegister; movements: CashMovement[]; totals: ReturnType<typeof calculateCashRegisterTotals> } | null> {
  if (ctx.provider === 'postgres') {
    const [reg] = await db
      .select()
      .from(cashRegisters)
      .where(and(eq(cashRegisters.id, cashRegisterId), eq(cashRegisters.barbershopId, barbershopId)))
      .limit(1);
    if (!reg) return null;
    const movs = await db
      .select()
      .from(cashMovements)
      .where(and(eq(cashMovements.cashRegisterId, reg.id), eq(cashMovements.barbershopId, barbershopId)))
      .orderBy(cashMovements.createdAt);
    const serialized = movs.map(serializePgCashMovement);
    return {
      register: serializePgCashRegister(reg),
      movements: serialized,
      totals: calculateCashRegisterTotals(serialized, reg.openingBalanceCents),
    };
  }

  const reg = await ctx.cashRegisters.findById(barbershopId, cashRegisterId);
  if (!reg) return null;
  const movs = await ctx.cashRegisters.listMovements(barbershopId, reg.id);
  return {
    register: reg,
    movements: movs,
    totals: calculateCashRegisterTotals(movs, reg.openingBalanceCents),
  };
}

export async function openCashRegisterOp(
  ctx: DatabaseContext,
  params: {
    barbershopId: number;
    userId: number | null;
    userName: string;
    openingBalanceCents: number;
    openingNotes: string;
  },
): Promise<CashRegister> {
  if (ctx.provider === 'postgres') {
    const reg = await db.transaction(async (tx) => {
      const [existingOpen] = await tx
        .select({ id: cashRegisters.id })
        .from(cashRegisters)
        .where(and(eq(cashRegisters.barbershopId, params.barbershopId), eq(cashRegisters.status, 'open')))
        .limit(1);
      if (existingOpen) {
        throw Object.assign(new Error('Já existe um caixa aberto para este estabelecimento.'), { status: 409 });
      }
      const [created] = await tx
        .insert(cashRegisters)
        .values({
          barbershopId: params.barbershopId,
          code: makeErpCode('CXA'),
          status: 'open',
          openedByUserId: params.userId,
          openedByName: params.userName,
          openingBalanceCents: params.openingBalanceCents,
          openingNotes: params.openingNotes,
          expectedCashCents: params.openingBalanceCents,
        })
        .returning();

      await tx.insert(cashMovements).values({
        barbershopId: params.barbershopId,
        cashRegisterId: created.id,
        type: 'opening',
        method: 'cash',
        amountCents: params.openingBalanceCents,
        netAmountCents: params.openingBalanceCents,
        feeCents: 0,
        settled: true,
        reason: 'Saldo inicial de abertura',
        originOrDest: 'Fundo de caixa',
        createdByUserId: params.userId,
        createdByName: params.userName,
      });
      return created;
    });
    return serializePgCashRegister(reg);
  }

  const driver = ctx.firestoreDriver ?? getHomologFirestoreDriver();
  return driver.runTransaction(async (tx) => {
    const openQuery = driver
      .collection(`barbershops/${params.barbershopId}/cashRegisters`)
      .where('status', '==', 'open')
      .limit(1);
    const seqRef = driver.doc('systemSettings/sequences');
    const [openSnap, seqSnap] = await Promise.all([tx.getQuery(openQuery), tx.get(seqRef)]);
    if (!openSnap.empty) {
      throw new ConflictError('Já existe um caixa aberto para este estabelecimento.');
    }

    const seqData = seqSnap.exists ? seqSnap.data() || {} : {};
    const regId = Number(seqData['cashRegisters'] ?? 0) + 1;
    const movId = Number(seqData['cashMovements'] ?? 0) + 1;
    const now = new Date();
    const code = makeErpCode('CXA');

    const regDoc: Record<string, unknown> = {
      id: regId,
      legacyId: regId,
      barbershopId: params.barbershopId,
      code,
      status: 'open',
      openedByUserId: params.userId,
      openedByName: params.userName,
      openedAt: now,
      openingBalanceCents: params.openingBalanceCents,
      openingNotes: params.openingNotes,
      closedByUserId: null,
      closedByName: null,
      closedAt: null,
      expectedCashCents: params.openingBalanceCents,
      countedCashCents: null,
      divergenceCents: null,
      divergenceReason: null,
      blindMode: false,
      denominationsJson: null,
      alertsSnapshotJson: null,
      approvedByUserId: null,
      approvedByName: null,
      summaryJson: null,
    };
    const movDoc: Record<string, unknown> = {
      id: movId,
      legacyId: movId,
      barbershopId: params.barbershopId,
      cashRegisterId: regId,
      type: 'opening',
      method: 'cash',
      amountCents: params.openingBalanceCents,
      netAmountCents: params.openingBalanceCents,
      feeCents: 0,
      settled: true,
      reason: 'Saldo inicial de abertura',
      originOrDest: 'Fundo de caixa',
      referenceType: null,
      referenceId: null,
      createdByUserId: params.userId,
      createdByName: params.userName,
      createdAt: now,
    };

    tx.set(seqRef, { ...seqData, cashRegisters: regId, cashMovements: movId, updatedAt: now }, { merge: true });
    tx.create(driver.doc(`barbershops/${params.barbershopId}/cashRegisters/${regId}`), regDoc);
    tx.create(driver.doc(`barbershops/${params.barbershopId}/cashMovements/${movId}`), movDoc);
    return mapFsCashRegister(String(regId), params.barbershopId, regDoc);
  }, 'cash.openAtomic');
}

export async function recordCashMovementOp(
  ctx: DatabaseContext,
  params: {
    barbershopId: number;
    cashRegisterId: number;
    userId: number | null;
    userName: string;
    type: 'bleed' | 'supply' | 'manual_in' | 'manual_out';
    method: PaymentMethod;
    amountCents: number;
    reason: string;
    originOrDest: string;
    idempotencyKey?: string;
  },
): Promise<CashMovement> {
  if (ctx.provider === 'postgres') {
    const mov = await db.transaction(async (tx) => {
      const [reg] = await tx
        .select()
        .from(cashRegisters)
        .where(and(eq(cashRegisters.id, params.cashRegisterId), eq(cashRegisters.barbershopId, params.barbershopId)))
        .limit(1);
      if (!reg) throw Object.assign(new Error('Caixa não encontrado.'), { status: 404 });
      if (reg.status !== 'open') {
        throw Object.assign(new Error('Não é possível movimentar um caixa já fechado.'), { status: 409 });
      }
      if (params.idempotencyKey) {
        const [dup] = await tx
          .select()
          .from(cashMovements)
          .where(eq(cashMovements.idempotencyKey, params.idempotencyKey))
          .limit(1);
        if (dup) return dup;
      }

      const [created] = await tx
        .insert(cashMovements)
        .values({
          barbershopId: params.barbershopId,
          cashRegisterId: reg.id,
          type: params.type,
          method: params.type === 'bleed' || params.type === 'supply' ? 'cash' : params.method,
          amountCents: params.amountCents,
          netAmountCents: params.amountCents,
          feeCents: 0,
          settled: params.method !== 'pending',
          reason: params.reason,
          originOrDest: params.originOrDest,
          idempotencyKey: params.idempotencyKey ?? null,
          createdByUserId: params.userId,
          createdByName: params.userName,
        })
        .returning();

      const allMovs = await tx.select().from(cashMovements).where(eq(cashMovements.cashRegisterId, reg.id));
      const totals = calculateCashRegisterTotals(allMovs.map(serializePgCashMovement), reg.openingBalanceCents);
      await tx
        .update(cashRegisters)
        .set({ expectedCashCents: totals.expectedPhysicalCashCents })
        .where(eq(cashRegisters.id, reg.id));
      return created;
    });
    return serializePgCashMovement(mov);
  }

  const driver = ctx.firestoreDriver ?? getHomologFirestoreDriver();
  return driver.runTransaction(async (tx) => {
    const regRef = driver.doc(`barbershops/${params.barbershopId}/cashRegisters/${params.cashRegisterId}`);
    const movsQuery = driver
      .collection(`barbershops/${params.barbershopId}/cashMovements`)
      .where('cashRegisterId', '==', params.cashRegisterId);
    const seqRef = driver.doc('systemSettings/sequences');
    const [regSnap, movsSnap, seqSnap] = await Promise.all([
      tx.get(regRef),
      tx.getQuery(movsQuery),
      tx.get(seqRef),
    ]);
    if (!regSnap.exists) throw new NotFoundError('Caixa não encontrado.');
    const regData = regSnap.data()!;
    if (regData['status'] !== 'open') {
      throw new ConflictError('Não é possível movimentar um caixa já fechado.');
    }

    const existingMovs = movsSnap.docs.map((d) => mapFsCashMovement(d.id, params.barbershopId, d.data()!));
    if (params.idempotencyKey) {
      const dupSnap = await tx.getQuery(
        driver
          .collection(`barbershops/${params.barbershopId}/cashMovements`)
          .where('idempotencyKey', '==', params.idempotencyKey)
          .limit(1),
      );
      if (!dupSnap.empty) {
        return mapFsCashMovement(dupSnap.docs[0].id, params.barbershopId, dupSnap.docs[0].data()!);
      }
    }

    const seqData = seqSnap.exists ? seqSnap.data() || {} : {};
    const movId = Number(seqData['cashMovements'] ?? 0) + 1;
    const now = new Date();
    const effectiveMethod: PaymentMethod =
      params.type === 'bleed' || params.type === 'supply' ? 'cash' : params.method;

    const movDoc = stripUndefinedFields({
      id: movId,
      legacyId: movId,
      barbershopId: params.barbershopId,
      cashRegisterId: params.cashRegisterId,
      type: params.type,
      method: effectiveMethod,
      amountCents: params.amountCents,
      netAmountCents: params.amountCents,
      feeCents: 0,
      settled: effectiveMethod !== 'pending',
      reason: params.reason,
      originOrDest: params.originOrDest,
      referenceType: null,
      referenceId: null,
      idempotencyKey: params.idempotencyKey ?? null,
      createdByUserId: params.userId,
      createdByName: params.userName,
      createdAt: now,
    });

    const mappedNew = mapFsCashMovement(String(movId), params.barbershopId, movDoc);
    const openingBal = toIntegerCents(regData['openingBalanceCents'], 0);
    const totals = calculateCashRegisterTotals([...existingMovs, mappedNew], openingBal);

    tx.set(seqRef, { ...seqData, cashMovements: movId, updatedAt: now }, { merge: true });
    tx.create(driver.doc(`barbershops/${params.barbershopId}/cashMovements/${movId}`), movDoc);
    tx.update(regRef, { expectedCashCents: totals.expectedPhysicalCashCents });
    return mappedNew;
  }, 'cash.movementAtomic');
}

export async function closeCashRegisterOp(
  ctx: DatabaseContext,
  params: {
    barbershopId: number;
    cashRegisterId: number;
    userId: number | null;
    userName: string;
    canApproveDivergence: boolean;
    countedCashCents: number;
    divergenceReason: string;
    blindMode: boolean;
    denominationsJson: Record<string, number> | null;
  },
): Promise<CashRegister> {
  if (ctx.provider === 'postgres') {
    const closed = await db.transaction(async (tx) => {
      const [reg] = await tx
        .select()
        .from(cashRegisters)
        .where(and(eq(cashRegisters.id, params.cashRegisterId), eq(cashRegisters.barbershopId, params.barbershopId)))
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
            eq(orders.barbershopId, params.barbershopId),
            inArray(orders.status, ['open', 'in_progress', 'awaiting_payment', 'partial']),
          ),
        );
      const serializedMovs = allMovs.map(serializePgCashMovement);
      const totals = calculateCashRegisterTotals(serializedMovs, reg.openingBalanceCents);
      const divergenceCents = params.countedCashCents - totals.expectedPhysicalCashCents;
      const reason = params.divergenceReason.trim();
      if (divergenceCents !== 0 && reason.length < 3) {
        throw Object.assign(
          new Error('Há divergência no fechamento. Informe uma justificativa obrigatória.'),
          { status: 400 },
        );
      }

      const alerts = evaluateCashClosingAlerts({
        expectedCashCents: totals.expectedPhysicalCashCents,
        countedCashCents: params.countedCashCents,
        openingBalanceCents: reg.openingBalanceCents,
        openOrdersCount: openOrds.length,
        openOrdersTotalCents: openOrds.reduce((a, o) => a + o.balanceCents, 0),
        movements: serializedMovs,
        pendingSettlementCents: totals.unsettledPendingCents,
      });

      const [updated] = await tx
        .update(cashRegisters)
        .set({
          status: 'closed',
          closedByUserId: params.userId,
          closedByName: params.userName,
          closedAt: new Date(),
          expectedCashCents: totals.expectedPhysicalCashCents,
          countedCashCents: params.countedCashCents,
          divergenceCents,
          divergenceReason: divergenceCents !== 0 ? reason : null,
          blindMode: params.blindMode,
          denominationsJson: params.denominationsJson,
          alertsSnapshotJson: alerts,
          approvedByUserId: divergenceCents !== 0 && params.canApproveDivergence ? params.userId : null,
          approvedByName: divergenceCents !== 0 && params.canApproveDivergence ? params.userName : null,
          summaryJson: totals as unknown as Record<string, unknown>,
        })
        .where(and(eq(cashRegisters.id, reg.id), eq(cashRegisters.barbershopId, params.barbershopId)))
        .returning();
      return updated;
    });
    return serializePgCashRegister(closed);
  }

  const driver = ctx.firestoreDriver ?? getHomologFirestoreDriver();
  return driver.runTransaction(async (tx) => {
    const regRef = driver.doc(`barbershops/${params.barbershopId}/cashRegisters/${params.cashRegisterId}`);
    const movsQuery = driver
      .collection(`barbershops/${params.barbershopId}/cashMovements`)
      .where('cashRegisterId', '==', params.cashRegisterId);
    const ordersQuery = driver.collection(`barbershops/${params.barbershopId}/orders`);

    const [regSnap, movsSnap, ordersSnap] = await Promise.all([
      tx.get(regRef),
      tx.getQuery(movsQuery),
      tx.getQuery(ordersQuery),
    ]);
    if (!regSnap.exists) throw new NotFoundError('Caixa não encontrado.');
    const regData = regSnap.data()!;
    if (regData['status'] !== 'open') throw new ConflictError('Este caixa já está fechado.');

    const movs = movsSnap.docs.map((d) => mapFsCashMovement(d.id, params.barbershopId, d.data()!));
    const openStatuses = new Set(['open', 'in_progress', 'awaiting_payment', 'partial']);
    const openOrds = ordersSnap.docs
      .map((d) => d.data()!)
      .filter((o) => openStatuses.has(String(o['status'])));

    const openingBal = toIntegerCents(regData['openingBalanceCents'], 0);
    const totals = calculateCashRegisterTotals(movs, openingBal);
    const divergenceCents = params.countedCashCents - totals.expectedPhysicalCashCents;
    const reason = params.divergenceReason.trim();
    if (divergenceCents !== 0 && reason.length < 3) {
      throw new ValidationError('Há divergência no fechamento. Informe uma justificativa obrigatória.');
    }

    const alerts = evaluateCashClosingAlerts({
      expectedCashCents: totals.expectedPhysicalCashCents,
      countedCashCents: params.countedCashCents,
      openingBalanceCents: openingBal,
      openOrdersCount: openOrds.length,
      openOrdersTotalCents: openOrds.reduce((a, o) => a + toIntegerCents(o['balanceCents'], 0), 0),
      movements: movs,
      pendingSettlementCents: totals.unsettledPendingCents,
    });

    const now = new Date();
    const patch = {
      status: 'closed',
      closedByUserId: params.userId,
      closedByName: params.userName,
      closedAt: now,
      expectedCashCents: totals.expectedPhysicalCashCents,
      countedCashCents: params.countedCashCents,
      divergenceCents,
      divergenceReason: divergenceCents !== 0 ? reason : null,
      blindMode: params.blindMode,
      denominationsJson: params.denominationsJson,
      alertsSnapshotJson: alerts,
      approvedByUserId: divergenceCents !== 0 && params.canApproveDivergence ? params.userId : null,
      approvedByName: divergenceCents !== 0 && params.canApproveDivergence ? params.userName : null,
      summaryJson: totals as unknown as Record<string, unknown>,
    };
    tx.update(regRef, patch);
    return mapFsCashRegister(String(params.cashRegisterId), params.barbershopId, { ...regData, ...patch });
  }, 'cash.closeAtomic');
}

export async function adjustCashRegisterOp(
  ctx: DatabaseContext,
  params: {
    barbershopId: number;
    cashRegisterId: number;
    userId: number | null;
    userName: string;
    amountCents: number;
    reason: string;
  },
): Promise<CashMovement> {
  if (ctx.provider === 'postgres') {
    const [reg] = await db
      .select()
      .from(cashRegisters)
      .where(and(eq(cashRegisters.id, params.cashRegisterId), eq(cashRegisters.barbershopId, params.barbershopId)))
      .limit(1);
    if (!reg) throw Object.assign(new Error('Caixa não encontrado.'), { status: 404 });

    const [mov] = await db
      .insert(cashMovements)
      .values({
        barbershopId: params.barbershopId,
        cashRegisterId: reg.id,
        type: 'adjustment',
        method: 'cash',
        amountCents: params.amountCents,
        netAmountCents: params.amountCents,
        feeCents: 0,
        settled: true,
        reason: `Ajuste pós-fechamento: ${params.reason}`,
        originOrDest: 'Correção auditada',
        createdByUserId: params.userId,
        createdByName: params.userName,
      })
      .returning();
    return serializePgCashMovement(mov);
  }

  const driver = ctx.firestoreDriver ?? getHomologFirestoreDriver();
  return driver.runTransaction(async (tx) => {
    const regRef = driver.doc(`barbershops/${params.barbershopId}/cashRegisters/${params.cashRegisterId}`);
    const seqRef = driver.doc('systemSettings/sequences');
    const [regSnap, seqSnap] = await Promise.all([tx.get(regRef), tx.get(seqRef)]);
    if (!regSnap.exists) throw new NotFoundError('Caixa não encontrado.');
    const seqData = seqSnap.exists ? seqSnap.data() || {} : {};
    const movId = Number(seqData['cashMovements'] ?? 0) + 1;
    const now = new Date();
    const movDoc = {
      id: movId,
      legacyId: movId,
      barbershopId: params.barbershopId,
      cashRegisterId: params.cashRegisterId,
      type: 'adjustment',
      method: 'cash',
      amountCents: params.amountCents,
      netAmountCents: params.amountCents,
      feeCents: 0,
      settled: true,
      reason: `Ajuste pós-fechamento: ${params.reason}`,
      originOrDest: 'Correção auditada',
      referenceType: null,
      referenceId: null,
      createdByUserId: params.userId,
      createdByName: params.userName,
      createdAt: now,
    };
    tx.set(seqRef, { ...seqData, cashMovements: movId, updatedAt: now }, { merge: true });
    tx.create(driver.doc(`barbershops/${params.barbershopId}/cashMovements/${movId}`), movDoc);
    return mapFsCashMovement(String(movId), params.barbershopId, movDoc);
  }, 'cash.adjustAtomic');
}

// ---------------------------------------------------------------------------
// FINANCIAL ENTRIES & COMMISSIONS
// ---------------------------------------------------------------------------

export async function createFinancialEntriesOp(
  ctx: DatabaseContext,
  params: {
    barbershopId: number;
    userId: number | null;
    kind: 'payable' | 'receivable';
    categoryId: number | null;
    description: string;
    counterparty: string;
    amountCents: number;
    competenceDate: string;
    dueDate: string;
    paymentMethod: PaymentMethod | null;
    recurrence: FinancialEntry['recurrence'];
    occurrences: number;
    paidImmediately: boolean;
    notes: string;
    idempotencyKey?: string;
  },
): Promise<Array<Record<string, unknown>>> {
  const count = params.recurrence === 'once' ? 1 : Math.max(1, Math.min(24, params.occurrences));
  const dueDates = buildNextRecurrenceDates(params.dueDate, params.recurrence, count);
  const compDates = buildNextRecurrenceDates(params.competenceDate, params.recurrence, count);
  const groupId = count > 1 ? `REC-${crypto.randomBytes(4).toString('hex').toUpperCase()}` : null;

  if (ctx.provider === 'postgres') {
    const created = await db.transaction(async (tx) => {
      if (params.idempotencyKey) {
        const [dup] = await tx
          .select()
          .from(financialEntries)
          .where(eq(financialEntries.idempotencyKey, params.idempotencyKey))
          .limit(1);
        if (dup) return [dup];
      }
      const inserted: (typeof financialEntries.$inferSelect)[] = [];
      for (let i = 0; i < dueDates.length; i++) {
        const paidNow = params.paidImmediately && i === 0;
        const [row] = await tx
          .insert(financialEntries)
          .values({
            barbershopId: params.barbershopId,
            kind: params.kind,
            categoryId: params.categoryId,
            description: count > 1 ? `${params.description} (${i + 1}/${count})` : params.description,
            counterparty: params.counterparty,
            amountCents: params.amountCents,
            paidAmountCents: paidNow ? params.amountCents : 0,
            competenceDate: compDates[i] ?? params.competenceDate,
            dueDate: dueDates[i],
            paidDate: paidNow ? params.dueDate : null,
            paymentMethod: params.paymentMethod,
            recurrence: params.recurrence,
            recurrenceGroupId: groupId,
            recurrenceSeq: i + 1,
            status: paidNow ? 'paid' : 'pending',
            notes: params.notes,
            isSystemGenerated: false,
            idempotencyKey: i === 0 ? (params.idempotencyKey ?? null) : null,
            createdByUserId: params.userId,
          })
          .returning();
        inserted.push(row);
      }
      return inserted;
    });
    return created.map((e) => ({ ...e, createdAt: e.createdAt.toISOString() }));
  }

  const driver = ctx.firestoreDriver ?? getHomologFirestoreDriver();
  return driver.runTransaction(async (tx) => {
    if (params.idempotencyKey) {
      const dupSnap = await tx.getQuery(
        driver
          .collection(`barbershops/${params.barbershopId}/financialEntries`)
          .where('idempotencyKey', '==', params.idempotencyKey)
          .limit(1),
      );
      if (!dupSnap.empty) {
        const d = dupSnap.docs[0].data()!;
        return [{ ...d, createdAt: toDate(d['createdAt']).toISOString() }];
      }
    }
    const seqRef = driver.doc('systemSettings/sequences');
    const seqSnap = await tx.get(seqRef);
    const seqData = seqSnap.exists ? seqSnap.data() || {} : {};
    let nextId = Number(seqData['financialEntries'] ?? 0);
    const now = new Date();
    const out: Array<Record<string, unknown>> = [];

    for (let i = 0; i < dueDates.length; i++) {
      nextId += 1;
      const paidNow = params.paidImmediately && i === 0;
      const docData = stripUndefinedFields({
        id: nextId,
        legacyId: nextId,
        barbershopId: params.barbershopId,
        kind: params.kind,
        categoryId: params.categoryId,
        description: count > 1 ? `${params.description} (${i + 1}/${count})` : params.description,
        counterparty: params.counterparty,
        amountCents: params.amountCents,
        paidAmountCents: paidNow ? params.amountCents : 0,
        interestCents: 0,
        fineCents: 0,
        discountCents: 0,
        competenceDate: compDates[i] ?? params.competenceDate,
        dueDate: dueDates[i],
        paidDate: paidNow ? params.dueDate : null,
        paymentMethod: params.paymentMethod,
        recurrence: params.recurrence,
        recurrenceGroupId: groupId,
        recurrenceSeq: i + 1,
        status: paidNow ? 'paid' : 'pending',
        orderId: null,
        appointmentId: null,
        cashRegisterId: null,
        receiptUrl: null,
        notes: params.notes,
        isSystemGenerated: false,
        idempotencyKey: i === 0 ? (params.idempotencyKey ?? null) : null,
        createdByUserId: params.userId,
        createdAt: now,
        updatedAt: now,
      });
      tx.create(driver.doc(`barbershops/${params.barbershopId}/financialEntries/${nextId}`), docData);
      out.push({ ...docData, createdAt: now.toISOString() });
    }
    tx.set(seqRef, { ...seqData, financialEntries: nextId, updatedAt: now }, { merge: true });
    return out;
  }, 'financial.createEntriesAtomic');
}

export async function payFinancialEntryOp(
  ctx: DatabaseContext,
  params: {
    barbershopId: number;
    entryId: number;
    userId: number | null;
    userName: string;
    amountCents: number;
    interestCents: number;
    fineCents: number;
    discountCents: number;
    paidDate: string;
    paymentMethod: PaymentMethod;
    registerInCash: boolean;
  },
): Promise<Record<string, unknown>> {
  if (ctx.provider === 'postgres') {
    const updated = await db.transaction(async (tx) => {
      const [entry] = await tx
        .select()
        .from(financialEntries)
        .where(and(eq(financialEntries.id, params.entryId), eq(financialEntries.barbershopId, params.barbershopId)))
        .for('update')
        .limit(1);
      if (!entry) throw Object.assign(new Error('Lançamento não encontrado.'), { status: 404 });
      if (entry.status === 'canceled') {
        throw Object.assign(new Error('Não é possível dar baixa em lançamento cancelado.'), { status: 409 });
      }

      const nextInterest = entry.interestCents + params.interestCents;
      const nextFine = entry.fineCents + params.fineCents;
      const nextDiscount = entry.discountCents + params.discountCents;
      const nextPaid = entry.paidAmountCents + params.amountCents;
      const totalDue = Math.max(0, entry.amountCents + nextInterest + nextFine - nextDiscount);
      if (nextPaid > totalDue) {
        throw Object.assign(new Error('Valor da baixa excede o saldo devedor do título.'), { status: 409 });
      }
      const nextStatus = nextPaid >= totalDue ? 'paid' : 'partial';

      let cashRegId = entry.cashRegisterId;
      if (params.registerInCash) {
        const [openReg] = await tx
          .select()
          .from(cashRegisters)
          .where(and(eq(cashRegisters.barbershopId, params.barbershopId), eq(cashRegisters.status, 'open')))
          .limit(1);
        if (openReg) {
          cashRegId = openReg.id;
          await tx.insert(cashMovements).values({
            barbershopId: params.barbershopId,
            cashRegisterId: openReg.id,
            type: entry.kind === 'receivable' ? 'manual_in' : 'manual_out',
            method: params.paymentMethod,
            amountCents: params.amountCents,
            netAmountCents: params.amountCents,
            feeCents: 0,
            settled: true,
            reason: `${entry.kind === 'receivable' ? 'Recebimento' : 'Pagamento'}: ${entry.description}`,
            originOrDest: entry.counterparty,
            referenceType: 'financial_entry',
            referenceId: String(entry.id),
            createdByUserId: params.userId,
            createdByName: params.userName,
          });
          const allMovs = await tx.select().from(cashMovements).where(eq(cashMovements.cashRegisterId, openReg.id));
          const totals = calculateCashRegisterTotals(allMovs.map(serializePgCashMovement), openReg.openingBalanceCents);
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
          paidDate: params.paidDate,
          paymentMethod: params.paymentMethod,
          status: nextStatus,
          cashRegisterId: cashRegId,
          updatedAt: new Date(),
        })
        .where(eq(financialEntries.id, entry.id))
        .returning();
      return saved;
    });
    return { ...updated, createdAt: updated.createdAt.toISOString() };
  }

  const driver = ctx.firestoreDriver ?? getHomologFirestoreDriver();
  return driver.runTransaction(async (tx) => {
    const entryRef = driver.doc(`barbershops/${params.barbershopId}/financialEntries/${params.entryId}`);
    const openRegQuery = driver
      .collection(`barbershops/${params.barbershopId}/cashRegisters`)
      .where('status', '==', 'open')
      .limit(1);
    const seqRef = driver.doc('systemSettings/sequences');
    const [entrySnap, openRegSnap, seqSnap] = await Promise.all([
      tx.get(entryRef),
      tx.getQuery(openRegQuery),
      tx.get(seqRef),
    ]);
    if (!entrySnap.exists) throw new NotFoundError('Lançamento não encontrado.');
    const entry = entrySnap.data()!;
    if (entry['status'] === 'canceled') {
      throw new ConflictError('Não é possível dar baixa em lançamento cancelado.');
    }

    const nextInterest = toIntegerCents(entry['interestCents'], 0) + params.interestCents;
    const nextFine = toIntegerCents(entry['fineCents'], 0) + params.fineCents;
    const nextDiscount = toIntegerCents(entry['discountCents'], 0) + params.discountCents;
    const nextPaid = toIntegerCents(entry['paidAmountCents'], 0) + params.amountCents;
    const amountCents = toIntegerCents(entry['amountCents'], 0);
    const totalDue = Math.max(0, amountCents + nextInterest + nextFine - nextDiscount);
    if (nextPaid > totalDue) {
      throw new ConflictError('Valor da baixa excede o saldo devedor do título.');
    }
    const nextStatus = nextPaid >= totalDue ? 'paid' : 'partial';

    let cashRegId = entry['cashRegisterId'] != null ? Number(entry['cashRegisterId']) : null;
    const seqData = seqSnap.exists ? seqSnap.data() || {} : {};
    let nextMovId = Number(seqData['cashMovements'] ?? 0);
    const now = new Date();

    if (params.registerInCash && !openRegSnap.empty) {
      const regDoc = openRegSnap.docs[0];
      const regData = regDoc.data()!;
      const regId = Number(regData['id'] ?? regDoc.id);
      cashRegId = regId;
      const existingMovsSnap = await tx.getQuery(
        driver
          .collection(`barbershops/${params.barbershopId}/cashMovements`)
          .where('cashRegisterId', '==', regId),
      );
      const existingMovs = existingMovsSnap.docs.map((d) =>
        mapFsCashMovement(d.id, params.barbershopId, d.data()!),
      );
      nextMovId += 1;
      const movData = {
        id: nextMovId,
        legacyId: nextMovId,
        barbershopId: params.barbershopId,
        cashRegisterId: regId,
        type: entry['kind'] === 'receivable' ? 'manual_in' : 'manual_out',
        method: params.paymentMethod,
        amountCents: params.amountCents,
        netAmountCents: params.amountCents,
        feeCents: 0,
        settled: true,
        reason: `${entry['kind'] === 'receivable' ? 'Recebimento' : 'Pagamento'}: ${String(entry['description'] ?? '')}`,
        originOrDest: String(entry['counterparty'] ?? ''),
        referenceType: 'financial_entry',
        referenceId: String(params.entryId),
        createdByUserId: params.userId,
        createdByName: params.userName,
        createdAt: now,
      };
      const totals = calculateCashRegisterTotals(
        [...existingMovs, mapFsCashMovement(String(nextMovId), params.barbershopId, movData)],
        toIntegerCents(regData['openingBalanceCents'], 0),
      );
      tx.set(seqRef, { ...seqData, cashMovements: nextMovId, updatedAt: now }, { merge: true });
      tx.create(driver.doc(`barbershops/${params.barbershopId}/cashMovements/${nextMovId}`), movData);
      tx.update(driver.doc(`barbershops/${params.barbershopId}/cashRegisters/${regId}`), {
        expectedCashCents: totals.expectedPhysicalCashCents,
      });
    }

    const patch = {
      paidAmountCents: nextPaid,
      interestCents: nextInterest,
      fineCents: nextFine,
      discountCents: nextDiscount,
      paidDate: params.paidDate,
      paymentMethod: params.paymentMethod,
      status: nextStatus,
      cashRegisterId: cashRegId,
      updatedAt: now,
    };
    tx.update(entryRef, patch);
    return {
      ...entry,
      ...patch,
      createdAt: toDate(entry['createdAt']).toISOString(),
    };
  }, 'financial.payEntryAtomic');
}

export async function closeCommissionPayoutOp(
  ctx: DatabaseContext,
  params: {
    barbershopId: number;
    userId: number | null;
    professionalId: number;
    periodStart: string;
    periodEnd: string;
    advanceCents: number;
    paymentMethod: PaymentMethod;
    notes: string;
    itemKeys: string[];
    commissionCents: number;
    grossCents: number;
    servicesCount: number;
    productsCount: number;
  },
): Promise<CommissionPayoutEntity> {
  const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE);
  const netPayoutCents = Math.max(0, params.commissionCents - params.advanceCents);

  if (ctx.provider === 'postgres') {
    const payout = await db.transaction(async (tx) => {
      await tx
        .select({ id: barbershops.id })
        .from(barbershops)
        .where(eq(barbershops.id, params.barbershopId))
        .for('update');
      const existingPayouts = await tx
        .select({ itemIdsJson: commissionPayouts.itemIdsJson })
        .from(commissionPayouts)
        .where(and(eq(commissionPayouts.barbershopId, params.barbershopId), ne(commissionPayouts.status, 'canceled')));
      const alreadyPaid = new Set<string>();
      for (const ep of existingPayouts) {
        const arr = Array.isArray(ep.itemIdsJson) ? (ep.itemIdsJson as string[]) : [];
        for (const k of arr) alreadyPaid.add(k);
      }
      if (params.itemKeys.find((k) => alreadyPaid.has(k))) {
        throw Object.assign(new Error('Um ou mais itens já foram incluídos em outro repasse pago.'), { status: 409 });
      }
      const [prof] = await tx
        .select()
        .from(professionals)
        .where(and(eq(professionals.id, params.professionalId), eq(professionals.barbershopId, params.barbershopId)))
        .limit(1);
      if (!prof) throw Object.assign(new Error('Profissional não encontrado.'), { status: 404 });

      const [commCat] = await tx
        .select()
        .from(expenseCategories)
        .where(and(eq(expenseCategories.barbershopId, params.barbershopId), eq(expenseCategories.type, 'commission')))
        .limit(1);

      const [entry] = await tx
        .insert(financialEntries)
        .values({
          barbershopId: params.barbershopId,
          kind: 'payable',
          categoryId: commCat?.id ?? null,
          description: `Repasse comissão · ${prof.displayName || prof.name} (${params.periodStart} a ${params.periodEnd})`,
          counterparty: prof.displayName || prof.name,
          amountCents: netPayoutCents,
          paidAmountCents: netPayoutCents,
          competenceDate: params.periodEnd,
          dueDate: todayKey,
          paidDate: todayKey,
          paymentMethod: params.paymentMethod,
          recurrence: 'once',
          status: 'paid',
          notes: params.notes,
          isSystemGenerated: true,
          createdByUserId: params.userId,
        })
        .returning();

      const [saved] = await tx
        .insert(commissionPayouts)
        .values({
          barbershopId: params.barbershopId,
          code: makeErpCode('COM'),
          professionalId: prof.id,
          periodStart: params.periodStart,
          periodEnd: params.periodEnd,
          grossCents: params.grossCents,
          cardFeeCents: 0,
          advanceCents: params.advanceCents,
          commissionCents: params.commissionCents,
          netPayoutCents,
          servicesCount: params.servicesCount,
          productsCount: params.productsCount,
          status: 'paid',
          financialEntryId: entry.id,
          paymentMethod: params.paymentMethod,
          notes: params.notes,
          itemIdsJson: params.itemKeys,
          paidAt: new Date(),
          createdByUserId: params.userId,
        })
        .returning();
      return saved;
    });
    return {
      ...payout,
      legacyId: payout.id,
      status: (payout.status as CommissionPayoutEntity['status']) || 'paid',
      itemIdsJson: Array.isArray(payout.itemIdsJson) ? (payout.itemIdsJson as string[]) : [],
    };
  }

  const driver = ctx.firestoreDriver ?? getHomologFirestoreDriver();
  return driver.runTransaction(async (tx) => {
    const profRef = driver.doc(`barbershops/${params.barbershopId}/professionals/${params.professionalId}`);
    const payoutsQuery = driver.collection(`barbershops/${params.barbershopId}/commissions`);
    const catsQuery = driver
      .collection(`barbershops/${params.barbershopId}/expenseCategories`)
      .where('type', '==', 'commission')
      .limit(1);
    const seqRef = driver.doc('systemSettings/sequences');

    const [profSnap, payoutsSnap, catsSnap, seqSnap] = await Promise.all([
      tx.get(profRef),
      tx.getQuery(payoutsQuery),
      tx.getQuery(catsQuery),
      tx.get(seqRef),
    ]);
    if (!profSnap.exists) throw new NotFoundError('Profissional não encontrado.');

    const alreadyPaid = new Set<string>();
    for (const doc of payoutsSnap.docs) {
      const data = doc.data()!;
      if (data['status'] === 'canceled') continue;
      const arr = Array.isArray(data['itemIdsJson']) ? (data['itemIdsJson'] as string[]) : [];
      for (const k of arr) alreadyPaid.add(k);
    }
    if (params.itemKeys.find((k) => alreadyPaid.has(k))) {
      throw new ConflictError('Um ou mais itens já foram incluídos em outro repasse pago.');
    }

    const profData = profSnap.data()!;
    const profDisplay = String(profData['displayName'] || profData['name'] || 'Profissional');
    const commCatId = !catsSnap.empty ? Number(catsSnap.docs[0].data()!['id'] ?? catsSnap.docs[0].id) : null;
    const seqData = seqSnap.exists ? seqSnap.data() || {} : {};
    const entryId = Number(seqData['financialEntries'] ?? 0) + 1;
    const payoutId = Number(seqData['commissionPayouts'] ?? 0) + 1;
    const now = new Date();

    const entryDoc = stripUndefinedFields({
      id: entryId,
      legacyId: entryId,
      barbershopId: params.barbershopId,
      kind: 'payable',
      categoryId: commCatId,
      description: `Repasse comissão · ${profDisplay} (${params.periodStart} a ${params.periodEnd})`,
      counterparty: profDisplay,
      amountCents: netPayoutCents,
      paidAmountCents: netPayoutCents,
      interestCents: 0,
      fineCents: 0,
      discountCents: 0,
      competenceDate: params.periodEnd,
      dueDate: todayKey,
      paidDate: todayKey,
      paymentMethod: params.paymentMethod,
      recurrence: 'once',
      recurrenceGroupId: null,
      recurrenceSeq: 1,
      status: 'paid',
      orderId: null,
      appointmentId: null,
      cashRegisterId: null,
      receiptUrl: null,
      notes: params.notes,
      isSystemGenerated: true,
      createdByUserId: params.userId,
      createdAt: now,
      updatedAt: now,
    });

    const payoutEntity: CommissionPayoutEntity = {
      id: payoutId,
      legacyId: payoutId,
      barbershopId: params.barbershopId,
      code: makeErpCode('COM'),
      professionalId: params.professionalId,
      periodStart: params.periodStart,
      periodEnd: params.periodEnd,
      grossCents: params.grossCents,
      cardFeeCents: 0,
      advanceCents: params.advanceCents,
      commissionCents: params.commissionCents,
      netPayoutCents,
      servicesCount: params.servicesCount,
      productsCount: params.productsCount,
      status: 'paid',
      financialEntryId: entryId,
      cashRegisterId: null,
      paymentMethod: params.paymentMethod,
      notes: params.notes,
      itemIdsJson: params.itemKeys,
      paidAt: now,
      createdByUserId: params.userId,
      createdAt: now,
    };

    tx.set(
      seqRef,
      { ...seqData, financialEntries: entryId, commissionPayouts: payoutId, updatedAt: now },
      { merge: true },
    );
    tx.create(driver.doc(`barbershops/${params.barbershopId}/financialEntries/${entryId}`), entryDoc);
    tx.create(
      driver.doc(`barbershops/${params.barbershopId}/commissions/${payoutId}`),
      stripUndefinedFields({ ...payoutEntity }),
    );
    return payoutEntity;
  }, 'commissions.payoutAtomic');
}

// ---------------------------------------------------------------------------
// SANDBOX SEED & RESET
// ---------------------------------------------------------------------------

export async function resetSandboxOp(
  ctx: DatabaseContext,
  barbershopId: number,
): Promise<void> {
  if (ctx.provider === 'postgres') {
    await db.transaction(async (tx) => {
      await tx.delete(commissionPayouts).where(eq(commissionPayouts.barbershopId, barbershopId));
      await tx.delete(commissionRules).where(eq(commissionRules.barbershopId, barbershopId));
      await tx.delete(orderPayments).where(eq(orderPayments.barbershopId, barbershopId));
      await tx.delete(orderItems).where(eq(orderItems.barbershopId, barbershopId));
      await tx.delete(financialEntries).where(eq(financialEntries.barbershopId, barbershopId));
      await tx.delete(orders).where(eq(orders.barbershopId, barbershopId));
      await tx.delete(cashMovements).where(eq(cashMovements.barbershopId, barbershopId));
      await tx.delete(cashRegisters).where(eq(cashRegisters.barbershopId, barbershopId));
      await tx.delete(stockMovements).where(eq(stockMovements.barbershopId, barbershopId));
      await tx.delete(appointments).where(eq(appointments.barbershopId, barbershopId));
      await tx.delete(giftCards).where(eq(giftCards.barbershopId, barbershopId));
      await tx.delete(financialGoals).where(eq(financialGoals.barbershopId, barbershopId));
      await tx.delete(clients).where(eq(clients.barbershopId, barbershopId));
      await tx.delete(products).where(eq(products.barbershopId, barbershopId));
      await tx.delete(services).where(eq(services.barbershopId, barbershopId));
      await tx.delete(professionals).where(eq(professionals.barbershopId, barbershopId));
      await tx.delete(integrityReports).where(eq(integrityReports.barbershopId, barbershopId));
      await tx
        .update(barbershops)
        .set({ sandboxLastResetAt: new Date(), updatedAt: new Date() })
        .where(eq(barbershops.id, barbershopId));
    });
    return;
  }

  const driver = ctx.firestoreDriver ?? getHomologFirestoreDriver();
  const subcols = [
    'commissions',
    'commissionRules',
    'payments',
    'financialEntries',
    'orders',
    'cashMovements',
    'cashRegisters',
    'stockMovements',
    'appointments',
    'slotReservations',
    'giftCards',
    'goals',
    'clients',
    'products',
    'services',
    'professionals',
    'integrityChecks',
  ];
  for (const col of subcols) {
    const snap = await driver.collection(`barbershops/${barbershopId}/${col}`).get();
    if (snap.empty) continue;
    for (let i = 0; i < snap.docs.length; i += 400) {
      const batch = driver.batch();
      for (const d of snap.docs.slice(i, i + 400)) {
        batch.delete(driver.doc(`barbershops/${barbershopId}/${col}/${d.id}`));
      }
      await batch.commit();
    }
  }
  await ctx.barbershops.update(barbershopId, { sandboxLastResetAt: new Date() });
}

export type SandboxPreset =
  | 'standard'
  | 'divergence'
  | 'delinquency'
  | 'full_homologation'
  | 'compact'
  | 'full'
  | 'normal'
  | 'critical_stock'
  | 'high_demand'
  | 'low_demand'
  | 'multi_pro'
  | 'history_90d';

function resolveSandboxSeedDays(preset: SandboxPreset, requestedDays: number): number {
  if (preset === 'history_90d') return Math.max(requestedDays, 90);
  if (preset === 'low_demand') return 0;
  return requestedDays;
}

function resolveSandboxPaidOffsets(preset: SandboxPreset, days: number): number[] {
  if (preset === 'low_demand') return [];
  if (preset === 'high_demand') return [-6, -5, -4, -3, -2, -1, 0, 0];
  if (preset === 'history_90d') return [-82, -67, -51, -36, -24, -14, -7, -3, -1];
  if (preset === 'full' || preset === 'multi_pro' || preset === 'full_homologation') return [-5, -4, -3, -2, -1];
  if (preset === 'compact') return [-3, -2, -1];
  return [0, -1, -2, -5, -10].filter((offset) => Math.abs(offset) <= days);
}

export async function seedSandboxOp(
  ctx: DatabaseContext,
  params: {
    shop: BarbershopEntity;
    userId: number | null;
    userName: string;
    preset: SandboxPreset;
    days: number;
    todayKey: string;
  },
) {
  const { shop, userId, userName, preset, todayKey } = params;
  const days = resolveSandboxSeedDays(preset, params.days);
  const paidDays = resolveSandboxPaidOffsets(preset, days);

  if (ctx.provider === 'postgres') {
    await ensureDefaultExpenseCategoriesOp(ctx, shop.id);
    const cats = await db
      .select()
      .from(expenseCategories)
      .where(eq(expenseCategories.barbershopId, shop.id));
    const catOp = cats.find((c) => c.name.includes('Aluguel')) ?? cats[0];
    const catCogs = cats.find((c) => c.type === 'cost_of_goods') ?? cats[0];

    return db.transaction(async (tx) => {
      const profSeed = [
        { barbershopId: shop.id, name: 'Lucas Ferreira (Sandbox)', displayName: 'Lucas F.', commissionRate: 50, cardFeeRate: 0, deductCardFee: false, isActive: true, workHoursJson: shop.businessHoursJson },
        { barbershopId: shop.id, name: 'Rafael Costa (Sandbox)', displayName: 'Rafael C.', commissionRate: 45, cardFeeRate: 0, deductCardFee: false, isActive: true, workHoursJson: shop.businessHoursJson },
        { barbershopId: shop.id, name: 'Bruno Almeida (Sandbox)', displayName: 'Bruno A.', commissionRate: 50, cardFeeRate: 0, deductCardFee: false, isActive: true, workHoursJson: shop.businessHoursJson },
      ];
      if (preset === 'multi_pro') {
        profSeed.push(
          { barbershopId: shop.id, name: 'Diego Martins (Sandbox)', displayName: 'Diego M.', commissionRate: 48, cardFeeRate: 0, deductCardFee: false, isActive: true, workHoursJson: shop.businessHoursJson },
          { barbershopId: shop.id, name: 'Thiago Nogueira (Sandbox)', displayName: 'Thiago N.', commissionRate: 42, cardFeeRate: 0, deductCardFee: false, isActive: true, workHoursJson: shop.businessHoursJson },
        );
      }
      const profs = await tx.insert(professionals).values(profSeed).returning();

      const svcSeed = [
        { barbershopId: shop.id, name: 'Corte Degradê (Sandbox)', description: 'Corte masculino na régua e navalha', category: 'Cabelo', durationMinutes: 45, priceCents: 6000, defaultCommissionRate: 50, isActive: true, showOnPublic: true },
        { barbershopId: shop.id, name: 'Barba Completa (Sandbox)', description: 'Toalha quente e navalha', category: 'Barba', durationMinutes: 30, priceCents: 4500, defaultCommissionRate: 50, isActive: true, showOnPublic: true },
        { barbershopId: shop.id, name: 'Combo Corte + Barba (Sandbox)', description: 'Pacote completo assinatura', category: 'Combos', durationMinutes: 60, priceCents: 9500, defaultCommissionRate: 50, isActive: true, showOnPublic: true },
        { barbershopId: shop.id, name: 'Hidratação Capilar (Sandbox)', description: 'Tratamento intensivo', category: 'Tratamento', durationMinutes: 30, priceCents: 5000, defaultCommissionRate: 40, isActive: true, showOnPublic: true },
      ];
      const svcs = await tx.insert(services).values(svcSeed).returning();

      const prodSeed =
        preset === 'critical_stock'
          ? [
              { barbershopId: shop.id, name: 'Pomada Esgotada Vitrine (Sandbox)', category: 'Finalizadores', description: 'Fixação alta sem brilho', costCents: 2200, priceCents: 5500, stockQuantity: 0, minStock: 3, isActive: true, showOnPublic: true },
              { barbershopId: shop.id, name: 'Lâmina Interna Oculta (Sandbox)', category: 'Insumos', description: 'Uso interno', costCents: 1200, priceCents: 3500, stockQuantity: 0, minStock: 5, isActive: true, showOnPublic: false },
              { barbershopId: shop.id, name: 'Óleo para Barba Crítico (Sandbox)', category: 'Barba', description: 'Estoque crítico', costCents: 1800, priceCents: 4800, stockQuantity: 1, minStock: 4, isActive: true, showOnPublic: true },
            ]
          : [
              { barbershopId: shop.id, name: 'Pomada Matte 120g (Sandbox)', category: 'Finalizadores', description: 'Fixação alta sem brilho', costCents: 2200, priceCents: 5500, stockQuantity: 18, minStock: 5, isActive: true, showOnPublic: true },
              { barbershopId: shop.id, name: 'Óleo para Barba 30ml (Sandbox)', category: 'Barba', description: 'Hidratação e brilho natural', costCents: 1800, priceCents: 4800, stockQuantity: 12, minStock: 4, isActive: true, showOnPublic: true },
              { barbershopId: shop.id, name: 'Shampoo Mentolado (Sandbox)', category: 'Cuidados', description: 'Uso diário refrescante', costCents: 1500, priceCents: 4200, stockQuantity: 2, minStock: 5, isActive: true, showOnPublic: true },
            ];
      const prods = await tx.insert(products).values(prodSeed).returning();

      const clientSeed = [
        { barbershopId: shop.id, name: 'Gabriel Oliveira (Sandbox)', whatsapp: '(11) 99901-1001', normalizedPhone: '11999011001', preferredProfessionalId: profs[0].id, status: 'active', tagsJson: ['vip'], creditBalanceCents: 3000 },
        { barbershopId: shop.id, name: 'Matheus Santos (Sandbox)', whatsapp: '(11) 99901-1002', normalizedPhone: '11999011002', preferredProfessionalId: profs[1].id, status: 'active', tagsJson: ['recorrente'], creditBalanceCents: 0 },
        { barbershopId: shop.id, name: 'Pedro Henrique (Sandbox)', whatsapp: '(11) 99901-1003', normalizedPhone: '11999011003', preferredProfessionalId: profs[2].id, status: 'active', tagsJson: [], creditBalanceCents: 0 },
        { barbershopId: shop.id, name: 'Thiago Martins (Sandbox)', whatsapp: '(11) 99901-1004', normalizedPhone: '11999011004', preferredProfessionalId: profs[0].id, status: 'active', tagsJson: ['combo'], creditBalanceCents: 0 },
      ];
      const cls = await tx.insert(clients).values(clientSeed).returning();

      const apptSeeds = [
        { code: makeErpCode('SBX'), barbershopId: shop.id, professionalId: profs[0].id, serviceId: svcs[0].id, clientId: cls[0].id, serviceNameSnapshot: svcs[0].name, priceCentsSnapshot: svcs[0].priceCents, durationMinutesSnapshot: svcs[0].durationMinutes, commissionRateSnapshot: 50, cardFeeRateSnapshot: 0, deductCardFeeSnapshot: false, paymentMethod: 'pix', paymentStatus: 'paid', clientName: cls[0].name, clientWhatsapp: cls[0].whatsapp, notes: 'Gerado pelo Sandbox', date: todayKey, startMinutes: 540, endMinutes: 585, effectiveDate: todayKey, effectiveStartMinutes: 540, effectiveCompletedAt: new Date(), status: 'completed', source: 'admin' },
        { code: makeErpCode('SBX'), barbershopId: shop.id, professionalId: profs[1].id, serviceId: svcs[2].id, clientId: cls[1].id, serviceNameSnapshot: svcs[2].name, priceCentsSnapshot: svcs[2].priceCents, durationMinutesSnapshot: svcs[2].durationMinutes, commissionRateSnapshot: 45, cardFeeRateSnapshot: 0, deductCardFeeSnapshot: false, paymentMethod: 'credit', paymentStatus: 'paid', clientName: cls[1].name, clientWhatsapp: cls[1].whatsapp, notes: 'Gerado pelo Sandbox', date: addDays(todayKey, -1), startMinutes: 600, endMinutes: 660, effectiveDate: addDays(todayKey, -1), effectiveStartMinutes: 600, effectiveCompletedAt: new Date(), status: 'completed', source: 'admin' },
        { code: makeErpCode('SBX'), barbershopId: shop.id, professionalId: profs[2].id, serviceId: svcs[1].id, clientId: cls[2].id, serviceNameSnapshot: svcs[1].name, priceCentsSnapshot: svcs[1].priceCents, durationMinutesSnapshot: svcs[1].durationMinutes, commissionRateSnapshot: 50, cardFeeRateSnapshot: 0, deductCardFeeSnapshot: false, paymentMethod: 'cash', paymentStatus: 'unpaid', clientName: cls[2].name, clientWhatsapp: cls[2].whatsapp, notes: 'Agendamento futuro p/ homologação de conclusão antecipada', date: addDays(todayKey, 3), startMinutes: 660, endMinutes: 690, status: 'confirmed', source: 'admin' },
      ];
      const insertedAppts = await tx.insert(appointments).values(apptSeeds).returning();

      const [openReg] = await tx
        .insert(cashRegisters)
        .values({
          barbershopId: shop.id,
          code: makeErpCode('CXS'),
          status: 'open',
          openedByUserId: userId,
          openedByName: userName,
          openingBalanceCents: 20000,
          openingNotes: 'Fundo inicial gerado pelo gerador de homologação',
          expectedCashCents: preset === 'divergence' ? 25500 : 28000,
        })
        .returning();

      await tx.insert(cashMovements).values([
        { barbershopId: shop.id, cashRegisterId: openReg.id, type: 'opening', method: 'cash', amountCents: 20000, netAmountCents: 20000, feeCents: 0, settled: true, reason: 'Saldo inicial de abertura (Sandbox)', originOrDest: 'Fundo de caixa', createdByUserId: userId, createdByName: userName },
        { barbershopId: shop.id, cashRegisterId: openReg.id, type: 'sale_in', method: 'cash', amountCents: 8000, netAmountCents: 8000, feeCents: 0, settled: true, reason: 'Venda balcão dinheiro (Sandbox)', originOrDest: cls[0].name, createdByUserId: userId, createdByName: userName },
        ...(preset === 'divergence'
          ? [{ barbershopId: shop.id, cashRegisterId: openReg.id, type: 'bleed', method: 'cash', amountCents: 2500, netAmountCents: 2500, feeCents: 0, settled: true, reason: 'Sangria teste divergência', originOrDest: 'Cofre', createdByUserId: userId, createdByName: userName }]
          : []),
      ]);

      for (let idx = 0; idx < paidDays.length; idx++) {
        const dKey = addDays(todayKey, paidDays[idx]);
        const svc = svcs[idx % svcs.length];
        const prod = prods[idx % prods.length];
        const prof = profs[idx % profs.length];
        const cl = cls[idx % cls.length];
        const total = svc.priceCents + prod.priceCents;
        const [ord] = await tx
          .insert(orders)
          .values({
            barbershopId: shop.id,
            code: makeErpCode('PDV'),
            type: 'pos',
            status: 'paid',
            clientId: cl.id,
            clientName: cl.name,
            professionalId: prof.id,
            subtotalCents: total,
            discountCents: 0,
            totalCents: total,
            paidCents: total,
            balanceCents: 0,
            effectiveDate: dKey,
            paidAt: new Date(),
            notes: 'Venda gerada no Sandbox',
            openedByUserId: userId,
          })
          .returning();

        await tx.insert(orderItems).values([
          { barbershopId: shop.id, orderId: ord.id, itemType: 'service', serviceId: svc.id, professionalId: prof.id, descriptionSnapshot: svc.name, quantity: 1, unitPriceCents: svc.priceCents, costCentsSnapshot: 0, discountCents: 0, totalCents: svc.priceCents, commissionRateSnapshot: 50, commissionFixedCents: 0, commissionCents: roundCents(svc.priceCents * 0.5), commissionRuleSource: 'sandbox_seed' },
          { barbershopId: shop.id, orderId: ord.id, itemType: 'product', productId: prod.id, professionalId: prof.id, descriptionSnapshot: prod.name, quantity: 1, unitPriceCents: prod.priceCents, costCentsSnapshot: prod.costCents, discountCents: 0, totalCents: prod.priceCents, commissionRateSnapshot: 15, commissionFixedCents: 0, commissionCents: roundCents(prod.priceCents * 0.15), commissionRuleSource: 'sandbox_seed' },
        ]);

        const method: PaymentMethod = idx % 3 === 0 ? 'pix' : idx % 3 === 1 ? 'credit' : 'cash';
        const feeCents = method === 'credit' ? roundCents(total * 0.0299) : 0;
        await tx.insert(orderPayments).values({
          barbershopId: shop.id,
          orderId: ord.id,
          cashRegisterId: openReg.id,
          method,
          amountCents: total,
          appliedPaymentCents: total,
          tenderedCents: total,
          changeCents: 0,
          installments: 1,
          feeRateBps: method === 'credit' ? 299 : 0,
          feeCents,
          netAmountCents: total - feeCents,
          settlementDays: method === 'credit' ? 30 : 0,
          expectedSettlementDate: method === 'credit' ? addDays(dKey, 30) : dKey,
          settlementStatus: method === 'credit' ? 'pending' : 'settled',
          origin: 'manual',
          status: 'active',
          createdByUserId: userId,
        });
      }

      const [openTab] = await tx
        .insert(orders)
        .values({
          barbershopId: shop.id,
          code: makeErpCode('CMD'),
          type: 'tab',
          status: 'in_progress',
          clientId: cls[3].id,
          clientName: cls[3].name,
          professionalId: profs[0].id,
          subtotalCents: svcs[0].priceCents,
          discountCents: 0,
          totalCents: svcs[0].priceCents,
          paidCents: 0,
          balanceCents: svcs[0].priceCents,
          effectiveDate: todayKey,
          notes: 'Comanda em atendimento no Sandbox',
          openedByUserId: userId,
        })
        .returning();
      await tx.insert(orderItems).values({
        barbershopId: shop.id,
        orderId: openTab.id,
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
        commissionCents: roundCents(svcs[0].priceCents * 0.5),
        commissionRuleSource: 'sandbox_seed',
      });

      const entrySeeds: (typeof financialEntries.$inferInsert)[] = [
        { barbershopId: shop.id, kind: 'payable', categoryId: catCogs?.id ?? null, description: 'Compra pomadas fornecedor (Homologação)', counterparty: 'Distribuidora BarberPro', amountCents: 48000, paidAmountCents: preset === 'delinquency' ? 0 : 48000, competenceDate: addDays(todayKey, -3), dueDate: addDays(todayKey, -1), paidDate: preset === 'delinquency' ? null : addDays(todayKey, -1), paymentMethod: 'pix', status: preset === 'delinquency' ? 'overdue' : 'paid', recurrence: 'once', isSystemGenerated: false, createdByUserId: userId },
        { barbershopId: shop.id, kind: 'payable', categoryId: catOp?.id ?? null, description: 'Aluguel unidade (Homologação)', counterparty: 'Imobiliária Demo', amountCents: 280000, paidAmountCents: 0, competenceDate: todayKey, dueDate: addDays(todayKey, 10), status: 'pending', recurrence: 'monthly', isSystemGenerated: false, createdByUserId: userId },
      ];
      if (preset === 'delinquency') {
        entrySeeds.push(
          { barbershopId: shop.id, kind: 'receivable', categoryId: null, description: 'Pacote mensal vencido · Gabriel (Homologação)', counterparty: cls[0].name, amountCents: 18000, paidAmountCents: 0, competenceDate: addDays(todayKey, -15), dueDate: addDays(todayKey, -5), status: 'overdue', recurrence: 'once', isSystemGenerated: false, createdByUserId: userId },
          { barbershopId: shop.id, kind: 'receivable', categoryId: null, description: 'Saldo pendente venda parcial · Matheus (Homologação)', counterparty: cls[1].name, amountCents: 8600, paidAmountCents: 0, competenceDate: addDays(todayKey, -8), dueDate: addDays(todayKey, -1), status: 'overdue', recurrence: 'once', isSystemGenerated: false, createdByUserId: userId },
        );
      }
      await tx.insert(financialEntries).values(entrySeeds);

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
        financialEntries: entrySeeds.length,
        goals: 1,
      };
    });
  }

  // Firestore sandbox seeding
  await ensureDefaultExpenseCategoriesOp(ctx, shop.id);
  const cats = await ctx.financial.listCategories(shop.id);
  const catOp = cats.find((c) => c.name.includes('Aluguel')) ?? cats[0];
  const catCogs = cats.find((c) => c.type === 'cost_of_goods') ?? cats[0];

  const driver = ctx.firestoreDriver ?? getHomologFirestoreDriver();
  return driver.runTransaction(async (tx) => {
    const seqRef = driver.doc('systemSettings/sequences');
    const seqSnap = await tx.get(seqRef);
    const seq = seqSnap.exists ? { ...(seqSnap.data() || {}) } : {};
    const nextSeq = (k: string) => {
      const v = Number(seq[k] ?? 0) + 1;
      seq[k] = v;
      return v;
    };
    const now = new Date();

    const profs = [
      { id: nextSeq('professionals'), legacyId: 0, barbershopId: shop.id, name: 'Lucas Ferreira (Sandbox)', displayName: 'Lucas F.', commissionRate: 50, cardFeeRate: 0, deductCardFee: false, isActive: true, workHoursJson: shop.businessHoursJson, createdAt: now },
      { id: nextSeq('professionals'), legacyId: 0, barbershopId: shop.id, name: 'Rafael Costa (Sandbox)', displayName: 'Rafael C.', commissionRate: 45, cardFeeRate: 0, deductCardFee: false, isActive: true, workHoursJson: shop.businessHoursJson, createdAt: now },
      { id: nextSeq('professionals'), legacyId: 0, barbershopId: shop.id, name: 'Bruno Almeida (Sandbox)', displayName: 'Bruno A.', commissionRate: 50, cardFeeRate: 0, deductCardFee: false, isActive: true, workHoursJson: shop.businessHoursJson, createdAt: now },
    ];
    if (preset === 'multi_pro') {
      profs.push(
        { id: nextSeq('professionals'), legacyId: 0, barbershopId: shop.id, name: 'Diego Martins (Sandbox)', displayName: 'Diego M.', commissionRate: 48, cardFeeRate: 0, deductCardFee: false, isActive: true, workHoursJson: shop.businessHoursJson, createdAt: now },
        { id: nextSeq('professionals'), legacyId: 0, barbershopId: shop.id, name: 'Thiago Nogueira (Sandbox)', displayName: 'Thiago N.', commissionRate: 42, cardFeeRate: 0, deductCardFee: false, isActive: true, workHoursJson: shop.businessHoursJson, createdAt: now },
      );
    }
    for (const p of profs) {
      p.legacyId = p.id;
      tx.create(driver.doc(`barbershops/${shop.id}/professionals/${p.id}`), stripUndefinedFields(p));
    }

    const svcs = [
      { id: nextSeq('services'), legacyId: 0, barbershopId: shop.id, name: 'Corte Degradê (Sandbox)', description: 'Corte masculino na régua e navalha', category: 'Cabelo', durationMinutes: 45, priceCents: 6000, defaultCommissionRate: 50, isActive: true, showOnPublic: true, createdAt: now },
      { id: nextSeq('services'), legacyId: 0, barbershopId: shop.id, name: 'Barba Completa (Sandbox)', description: 'Toalha quente e navalha', category: 'Barba', durationMinutes: 30, priceCents: 4500, defaultCommissionRate: 50, isActive: true, showOnPublic: true, createdAt: now },
      { id: nextSeq('services'), legacyId: 0, barbershopId: shop.id, name: 'Combo Corte + Barba (Sandbox)', description: 'Pacote completo assinatura', category: 'Combos', durationMinutes: 60, priceCents: 9500, defaultCommissionRate: 50, isActive: true, showOnPublic: true, createdAt: now },
      { id: nextSeq('services'), legacyId: 0, barbershopId: shop.id, name: 'Hidratação Capilar (Sandbox)', description: 'Tratamento intensivo', category: 'Tratamento', durationMinutes: 30, priceCents: 5000, defaultCommissionRate: 40, isActive: true, showOnPublic: true, createdAt: now },
    ];
    for (const s of svcs) {
      s.legacyId = s.id;
      tx.create(driver.doc(`barbershops/${shop.id}/services/${s.id}`), stripUndefinedFields(s));
    }

    const prods =
      preset === 'critical_stock'
        ? [
            { id: nextSeq('products'), legacyId: 0, barbershopId: shop.id, name: 'Pomada Esgotada Vitrine (Sandbox)', category: 'Finalizadores', description: 'Fixação alta sem brilho', costCents: 2200, priceCents: 5500, stockQuantity: 0, minStock: 3, isActive: true, showOnPublic: true, createdAt: now },
            { id: nextSeq('products'), legacyId: 0, barbershopId: shop.id, name: 'Lâmina Interna Oculta (Sandbox)', category: 'Insumos', description: 'Uso interno', costCents: 1200, priceCents: 3500, stockQuantity: 0, minStock: 5, isActive: true, showOnPublic: false, createdAt: now },
            { id: nextSeq('products'), legacyId: 0, barbershopId: shop.id, name: 'Óleo para Barba Crítico (Sandbox)', category: 'Barba', description: 'Estoque crítico', costCents: 1800, priceCents: 4800, stockQuantity: 1, minStock: 4, isActive: true, showOnPublic: true, createdAt: now },
          ]
        : [
            { id: nextSeq('products'), legacyId: 0, barbershopId: shop.id, name: 'Pomada Matte 120g (Sandbox)', category: 'Finalizadores', description: 'Fixação alta sem brilho', costCents: 2200, priceCents: 5500, stockQuantity: 18, minStock: 5, isActive: true, showOnPublic: true, createdAt: now },
            { id: nextSeq('products'), legacyId: 0, barbershopId: shop.id, name: 'Óleo para Barba 30ml (Sandbox)', category: 'Barba', description: 'Hidratação e brilho natural', costCents: 1800, priceCents: 4800, stockQuantity: 12, minStock: 4, isActive: true, showOnPublic: true, createdAt: now },
            { id: nextSeq('products'), legacyId: 0, barbershopId: shop.id, name: 'Shampoo Mentolado (Sandbox)', category: 'Cuidados', description: 'Uso diário refrescante', costCents: 1500, priceCents: 4200, stockQuantity: 2, minStock: 5, isActive: true, showOnPublic: true, createdAt: now },
          ];
    for (const p of prods) {
      p.legacyId = p.id;
      tx.create(driver.doc(`barbershops/${shop.id}/products/${p.id}`), stripUndefinedFields(p));
    }

    const cls = [
      { id: nextSeq('clients'), legacyId: 0, barbershopId: shop.id, name: 'Gabriel Oliveira (Sandbox)', whatsapp: '(11) 99901-1001', normalizedPhone: '11999011001', preferredProfessionalId: profs[0].id, status: 'active', tagsJson: ['vip'], creditBalanceCents: 3000, createdAt: now, updatedAt: now },
      { id: nextSeq('clients'), legacyId: 0, barbershopId: shop.id, name: 'Matheus Santos (Sandbox)', whatsapp: '(11) 99901-1002', normalizedPhone: '11999011002', preferredProfessionalId: profs[1].id, status: 'active', tagsJson: ['recorrente'], creditBalanceCents: 0, createdAt: now, updatedAt: now },
      { id: nextSeq('clients'), legacyId: 0, barbershopId: shop.id, name: 'Pedro Henrique (Sandbox)', whatsapp: '(11) 99901-1003', normalizedPhone: '11999011003', preferredProfessionalId: profs[2].id, status: 'active', tagsJson: [], creditBalanceCents: 0, createdAt: now, updatedAt: now },
      { id: nextSeq('clients'), legacyId: 0, barbershopId: shop.id, name: 'Thiago Martins (Sandbox)', whatsapp: '(11) 99901-1004', normalizedPhone: '11999011004', preferredProfessionalId: profs[0].id, status: 'active', tagsJson: ['combo'], creditBalanceCents: 0, createdAt: now, updatedAt: now },
    ];
    for (const c of cls) {
      c.legacyId = c.id;
      tx.create(driver.doc(`barbershops/${shop.id}/clients/${c.id}`), stripUndefinedFields(c));
    }

    const apptSeeds = [
      { id: nextSeq('appointments'), legacyId: 0, code: makeErpCode('SBX'), barbershopId: shop.id, professionalId: profs[0].id, serviceId: svcs[0].id, clientId: cls[0].id, serviceNameSnapshot: svcs[0].name, priceCentsSnapshot: svcs[0].priceCents, durationMinutesSnapshot: svcs[0].durationMinutes, commissionRateSnapshot: 50, cardFeeRateSnapshot: 0, deductCardFeeSnapshot: false, paymentMethod: 'pix', paymentStatus: 'paid', clientName: cls[0].name, clientWhatsapp: cls[0].whatsapp, notes: 'Gerado pelo Sandbox', date: todayKey, startMinutes: 540, endMinutes: 585, effectiveDate: todayKey, effectiveStartMinutes: 540, effectiveCompletedAt: now, status: 'completed', source: 'admin', createdAt: now, updatedAt: now },
      { id: nextSeq('appointments'), legacyId: 0, code: makeErpCode('SBX'), barbershopId: shop.id, professionalId: profs[1].id, serviceId: svcs[2].id, clientId: cls[1].id, serviceNameSnapshot: svcs[2].name, priceCentsSnapshot: svcs[2].priceCents, durationMinutesSnapshot: svcs[2].durationMinutes, commissionRateSnapshot: 45, cardFeeRateSnapshot: 0, deductCardFeeSnapshot: false, paymentMethod: 'credit', paymentStatus: 'paid', clientName: cls[1].name, clientWhatsapp: cls[1].whatsapp, notes: 'Gerado pelo Sandbox', date: addDays(todayKey, -1), startMinutes: 600, endMinutes: 660, effectiveDate: addDays(todayKey, -1), effectiveStartMinutes: 600, effectiveCompletedAt: now, status: 'completed', source: 'admin', createdAt: now, updatedAt: now },
      { id: nextSeq('appointments'), legacyId: 0, code: makeErpCode('SBX'), barbershopId: shop.id, professionalId: profs[2].id, serviceId: svcs[1].id, clientId: cls[2].id, serviceNameSnapshot: svcs[1].name, priceCentsSnapshot: svcs[1].priceCents, durationMinutesSnapshot: svcs[1].durationMinutes, commissionRateSnapshot: 50, cardFeeRateSnapshot: 0, deductCardFeeSnapshot: false, paymentMethod: 'cash', paymentStatus: 'unpaid', clientName: cls[2].name, clientWhatsapp: cls[2].whatsapp, notes: 'Agendamento futuro p/ homologação de conclusão antecipada', date: addDays(todayKey, 3), startMinutes: 660, endMinutes: 690, status: 'confirmed', source: 'admin', createdAt: now, updatedAt: now },
    ];
    for (const a of apptSeeds) {
      a.legacyId = a.id;
      tx.create(driver.doc(`barbershops/${shop.id}/appointments/${a.id}`), stripUndefinedFields(a));
    }

    const openRegId = nextSeq('cashRegisters');
    tx.create(driver.doc(`barbershops/${shop.id}/cashRegisters/${openRegId}`), {
      id: openRegId,
      legacyId: openRegId,
      barbershopId: shop.id,
      code: makeErpCode('CXS'),
      status: 'open',
      openedByUserId: userId,
      openedByName: userName,
      openedAt: now,
      openingBalanceCents: 20000,
      openingNotes: 'Fundo inicial gerado pelo gerador de homologação',
      expectedCashCents: preset === 'divergence' ? 25500 : 28000,
    });
    const movSeeds = [
      { id: nextSeq('cashMovements'), barbershopId: shop.id, cashRegisterId: openRegId, type: 'opening', method: 'cash', amountCents: 20000, netAmountCents: 20000, feeCents: 0, settled: true, reason: 'Saldo inicial de abertura (Sandbox)', originOrDest: 'Fundo de caixa', createdByUserId: userId, createdByName: userName, createdAt: now },
      { id: nextSeq('cashMovements'), barbershopId: shop.id, cashRegisterId: openRegId, type: 'sale_in', method: 'cash', amountCents: 8000, netAmountCents: 8000, feeCents: 0, settled: true, reason: 'Venda balcão dinheiro (Sandbox)', originOrDest: cls[0].name, createdByUserId: userId, createdByName: userName, createdAt: now },
      ...(preset === 'divergence'
        ? [{ id: nextSeq('cashMovements'), barbershopId: shop.id, cashRegisterId: openRegId, type: 'bleed', method: 'cash', amountCents: 2500, netAmountCents: 2500, feeCents: 0, settled: true, reason: 'Sangria teste divergência', originOrDest: 'Cofre', createdByUserId: userId, createdByName: userName, createdAt: now }]
        : []),
    ];
    for (const m of movSeeds) {
      tx.create(driver.doc(`barbershops/${shop.id}/cashMovements/${m.id}`), m);
    }

    for (let idx = 0; idx < paidDays.length; idx++) {
      const dKey = addDays(todayKey, paidDays[idx]);
      const svc = svcs[idx % svcs.length];
      const prod = prods[idx % prods.length];
      const prof = profs[idx % profs.length];
      const cl = cls[idx % cls.length];
      const total = svc.priceCents + prod.priceCents;
      const ordId = nextSeq('orders');
      const item1Id = nextSeq('orderItems');
      const item2Id = nextSeq('orderItems');
      const payId = nextSeq('orderPayments');
      const method: PaymentMethod = idx % 3 === 0 ? 'pix' : idx % 3 === 1 ? 'credit' : 'cash';
      const feeCents = method === 'credit' ? roundCents(total * 0.0299) : 0;

      const items: OrderItemRecord[] = [
        { id: item1Id, orderId: ordId, itemType: 'service', serviceId: svc.id, productId: null, professionalId: prof.id, professionalName: prof.name, descriptionSnapshot: svc.name, quantity: 1, unitPriceCents: svc.priceCents, costCentsSnapshot: 0, discountCents: 0, totalCents: svc.priceCents, commissionRateSnapshot: 50, commissionFixedCents: 0, commissionCents: roundCents(svc.priceCents * 0.5), commissionRuleSource: 'sandbox_seed', returnedQuantity: 0, restockedQuantity: 0 },
        { id: item2Id, orderId: ordId, itemType: 'product', productId: prod.id, serviceId: null, professionalId: prof.id, professionalName: prof.name, descriptionSnapshot: prod.name, quantity: 1, unitPriceCents: prod.priceCents, costCentsSnapshot: prod.costCents, discountCents: 0, totalCents: prod.priceCents, commissionRateSnapshot: 15, commissionFixedCents: 0, commissionCents: roundCents(prod.priceCents * 0.15), commissionRuleSource: 'sandbox_seed', returnedQuantity: 0, restockedQuantity: 0 },
      ];
      const payObj: OrderPaymentRecord = {
        id: payId,
        orderId: ordId,
        cashRegisterId: openRegId,
        method,
        amountCents: total,
        appliedPaymentCents: total,
        tenderedCents: total,
        changeCents: 0,
        refundedCents: 0,
        correlationId: null,
        cardBrand: null,
        cardAcquirer: null,
        installments: 1,
        feeRateBps: method === 'credit' ? 299 : 0,
        anticipationFeeBps: 0,
        feeCents,
        netAmountCents: total - feeCents,
        settlementDays: method === 'credit' ? 30 : 0,
        expectedSettlementDate: method === 'credit' ? addDays(dKey, 30) : dKey,
        settlementStatus: method === 'credit' ? 'pending' : 'settled',
        origin: 'manual',
        status: 'active',
        refundReason: null,
        paidAt: now.toISOString(),
      };
      tx.create(
        driver.doc(`barbershops/${shop.id}/orders/${ordId}`),
        stripUndefinedFields({
          id: ordId,
          legacyId: ordId,
          barbershopId: shop.id,
          code: makeErpCode('PDV'),
          type: 'pos',
          status: 'paid',
          clientId: cl.id,
          clientName: cl.name,
          appointmentId: null,
          professionalId: prof.id,
          subtotalCents: total,
          discountCents: 0,
          discountReason: '',
          surchargeCents: 0,
          tipCents: 0,
          taxCents: 0,
          totalCents: total,
          paidCents: total,
          refundedCents: 0,
          balanceCents: 0,
          effectiveDate: dKey,
          paidAt: now,
          notes: 'Venda gerada no Sandbox',
          openedByUserId: userId,
          createdAt: now,
          updatedAt: now,
          items,
          payments: [payObj],
        }),
      );
      tx.create(
        driver.doc(`barbershops/${shop.id}/payments/${payId}`),
        stripUndefinedFields({ ...payObj, barbershopId: shop.id, paidAt: now }),
      );
    }

    const openTabId = nextSeq('orders');
    const openTabItemId = nextSeq('orderItems');
    tx.create(
      driver.doc(`barbershops/${shop.id}/orders/${openTabId}`),
      stripUndefinedFields({
        id: openTabId,
        legacyId: openTabId,
        barbershopId: shop.id,
        code: makeErpCode('CMD'),
        type: 'tab',
        status: 'in_progress',
        clientId: cls[3].id,
        clientName: cls[3].name,
        appointmentId: null,
        professionalId: profs[0].id,
        subtotalCents: svcs[0].priceCents,
        discountCents: 0,
        discountReason: '',
        surchargeCents: 0,
        tipCents: 0,
        taxCents: 0,
        totalCents: svcs[0].priceCents,
        paidCents: 0,
        refundedCents: 0,
        balanceCents: svcs[0].priceCents,
        effectiveDate: todayKey,
        notes: 'Comanda em atendimento no Sandbox',
        openedByUserId: userId,
        createdAt: now,
        updatedAt: now,
        items: [
          { id: openTabItemId, orderId: openTabId, itemType: 'service', serviceId: svcs[0].id, productId: null, professionalId: profs[0].id, professionalName: profs[0].name, descriptionSnapshot: svcs[0].name, quantity: 1, unitPriceCents: svcs[0].priceCents, costCentsSnapshot: 0, discountCents: 0, totalCents: svcs[0].priceCents, commissionRateSnapshot: 50, commissionFixedCents: 0, commissionCents: roundCents(svcs[0].priceCents * 0.5), commissionRuleSource: 'sandbox_seed', returnedQuantity: 0, restockedQuantity: 0 },
        ],
        payments: [],
      }),
    );

    const entrySeeds = [
      { id: nextSeq('financialEntries'), barbershopId: shop.id, kind: 'payable', categoryId: catCogs?.id ?? null, description: 'Compra pomadas fornecedor (Homologação)', counterparty: 'Distribuidora BarberPro', amountCents: 48000, paidAmountCents: preset === 'delinquency' ? 0 : 48000, interestCents: 0, fineCents: 0, discountCents: 0, competenceDate: addDays(todayKey, -3), dueDate: addDays(todayKey, -1), paidDate: preset === 'delinquency' ? null : addDays(todayKey, -1), paymentMethod: 'pix', status: preset === 'delinquency' ? 'overdue' : 'paid', recurrence: 'once', recurrenceSeq: 1, isSystemGenerated: false, createdByUserId: userId, createdAt: now, updatedAt: now },
      { id: nextSeq('financialEntries'), barbershopId: shop.id, kind: 'payable', categoryId: catOp?.id ?? null, description: 'Aluguel unidade (Homologação)', counterparty: 'Imobiliária Demo', amountCents: 280000, paidAmountCents: 0, interestCents: 0, fineCents: 0, discountCents: 0, competenceDate: todayKey, dueDate: addDays(todayKey, 10), paidDate: null, paymentMethod: null, status: 'pending', recurrence: 'monthly', recurrenceSeq: 1, isSystemGenerated: false, createdByUserId: userId, createdAt: now, updatedAt: now },
      ...(preset === 'delinquency'
        ? [
            { id: nextSeq('financialEntries'), barbershopId: shop.id, kind: 'receivable', categoryId: null, description: 'Pacote mensal vencido · Gabriel (Homologação)', counterparty: cls[0].name, amountCents: 18000, paidAmountCents: 0, interestCents: 0, fineCents: 0, discountCents: 0, competenceDate: addDays(todayKey, -15), dueDate: addDays(todayKey, -5), paidDate: null, paymentMethod: null, status: 'overdue', recurrence: 'once', recurrenceSeq: 1, isSystemGenerated: false, createdByUserId: userId, createdAt: now, updatedAt: now },
            { id: nextSeq('financialEntries'), barbershopId: shop.id, kind: 'receivable', categoryId: null, description: 'Saldo pendente venda parcial · Matheus (Homologação)', counterparty: cls[1].name, amountCents: 8600, paidAmountCents: 0, interestCents: 0, fineCents: 0, discountCents: 0, competenceDate: addDays(todayKey, -8), dueDate: addDays(todayKey, -1), paidDate: null, paymentMethod: null, status: 'overdue', recurrence: 'once', recurrenceSeq: 1, isSystemGenerated: false, createdByUserId: userId, createdAt: now, updatedAt: now },
          ]
        : []),
    ];
    for (const e of entrySeeds) {
      tx.create(driver.doc(`barbershops/${shop.id}/financialEntries/${e.id}`), stripUndefinedFields(e));
    }

    const goalId = nextSeq('goals');
    tx.create(driver.doc(`barbershops/${shop.id}/goals/${goalId}`), {
      id: goalId,
      legacyId: goalId,
      barbershopId: shop.id,
      scope: 'shop',
      professionalId: null,
      metric: 'revenue',
      periodType: 'monthly',
      periodKey: todayKey.slice(0, 7),
      targetValue: 1500000,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });

    tx.set(seqRef, { ...seq, updatedAt: now }, { merge: true });

    return {
      professionals: profs.length,
      services: svcs.length,
      products: prods.length,
      clients: cls.length,
      appointments: apptSeeds.length,
      orders: paidDays.length + 1,
      financialEntries: entrySeeds.length,
      goals: 1,
    };
  }, 'sandbox.seedAtomic');
}

// ---------------------------------------------------------------------------
// INTEGRITY CHECK INPUT GATHERING (DUAL-PROVIDER)
// ---------------------------------------------------------------------------

export async function gatherIntegrityInputsOp(
  ctx: DatabaseContext,
  barbershopId: number,
  todayKey: string,
  config: FinanceConfig,
): Promise<{
  dataset: IntegrityDataset;
  fullOrders: OrderRecord[];
  entries: FinancialEntry[];
  appointments: Array<{
    id: number;
    barbershopId: number;
    code: string;
    date: string;
    status: string;
    priceCentsSnapshot: number;
    paymentStatus: string;
    anticipationReason: string | null;
    effectiveDate: string | null;
    effectiveStartMinutes: number | null;
    effectiveCompletedAt: string | null;
    paymentMethod: PaymentMethod;
    professionalId: number;
    serviceId: number;
    clientId: number | null;
    serviceNameSnapshot: string;
    durationMinutesSnapshot: number;
    commissionRateSnapshot: number;
    cardFeeRateSnapshot: number;
    deductCardFeeSnapshot: boolean;
    clientName: string;
    clientWhatsapp: string;
    clientEmail?: string | null;
    notes: string;
    startMinutes: number;
    endMinutes: number;
    source: 'admin' | 'public';
    createdAt: string;
  }>;
}> {
  if (ctx.provider === 'postgres') {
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
      db.select().from(cashRegisters).where(eq(cashRegisters.barbershopId, barbershopId)),
      db.select().from(cashMovements).where(eq(cashMovements.barbershopId, barbershopId)),
      db.select().from(orders).where(eq(orders.barbershopId, barbershopId)),
      db.select().from(orderItems).where(eq(orderItems.barbershopId, barbershopId)),
      db.select().from(orderPayments).where(eq(orderPayments.barbershopId, barbershopId)),
      db.select().from(products).where(eq(products.barbershopId, barbershopId)),
      db.select().from(stockMovements).where(eq(stockMovements.barbershopId, barbershopId)),
      db.select().from(financialEntries).where(eq(financialEntries.barbershopId, barbershopId)),
      db.select().from(commissionPayouts).where(eq(commissionPayouts.barbershopId, barbershopId)),
      db.select().from(appointments).where(eq(appointments.barbershopId, barbershopId)),
      db.select().from(clients).where(eq(clients.barbershopId, barbershopId)),
      db
        .select({
          id: auditLogs.id,
          barbershopId: auditLogs.barbershopId,
          action: auditLogs.action,
          entityType: auditLogs.entityType,
          entityId: auditLogs.entityId,
        })
        .from(auditLogs)
        .where(eq(auditLogs.barbershopId, barbershopId)),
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

    const fullOrders: OrderRecord[] = ordRows.map((o) => ({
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

    const entries: FinancialEntry[] = entryRows.map((e) => ({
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
    }));

    const serializedAppts = apptRows.map((a) => ({
      ...a,
      paymentMethod: a.paymentMethod as PaymentMethod,
      paymentStatus: a.paymentStatus,
      status: a.status,
      source: (a.source === 'admin' ? 'admin' : 'public') as 'admin' | 'public',
      effectiveCompletedAt: a.effectiveCompletedAt ? a.effectiveCompletedAt.toISOString() : null,
      createdAt: a.createdAt.toISOString(),
    }));

    const dataset: IntegrityDataset = {
      barbershopId,
      todayKey,
      config,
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
    };

    return { dataset, fullOrders, entries, appointments: serializedAppts };
  }

  // Firestore path
  const driver = ctx.firestoreDriver ?? getHomologFirestoreDriver();
  const [
    fullOrders,
    entries,
    prods,
    payouts,
    apptPage,
    clientPage,
    audits,
    regSnap,
    movSnap,
    stockMovSnap,
  ] = await Promise.all([
    fetchFullOrdersOp(ctx, barbershopId),
    fetchEntriesWithCategoriesOp(ctx, barbershopId),
    ctx.products.listByShop(barbershopId),
    ctx.commissions.listPayouts(barbershopId),
    ctx.appointments.listByShop(barbershopId, { limit: 1000 }),
    ctx.clients.listByShop(barbershopId, { limit: 1000 }),
    ctx.audit.listByShop(barbershopId, { limit: 500 }),
    driver.collection(`barbershops/${barbershopId}/cashRegisters`).get(),
    driver.collection(`barbershops/${barbershopId}/cashMovements`).get(),
    driver.collection(`barbershops/${barbershopId}/stockMovements`).get(),
  ]);
  const appts = apptPage.items;
  const cls = clientPage.items;

  const regRows = regSnap.docs.map((d) => mapFsCashRegister(d.id, barbershopId, d.data() || {}));
  const movRows = movSnap.docs.map((d) => mapFsCashMovement(d.id, barbershopId, d.data() || {}));
  const stockMovRows = stockMovSnap.docs.map((d) => {
    const data = d.data() || {};
    return {
      id: Number(data['id'] ?? d.id),
      barbershopId,
      productId: Number(data['productId'] ?? 0),
      type: String(data['type'] ?? 'adjust'),
      quantity: Number(data['quantity'] ?? 0),
      reason: String(data['reason'] ?? ''),
    };
  });

  const flatItems: IntegrityDataset['orderItems'] = [];
  const flatPayments: IntegrityDataset['orderPayments'] = [];
  for (const o of fullOrders) {
    for (const it of o.items) {
      flatItems.push({
        id: it.id,
        barbershopId,
        orderId: o.id,
        itemType: it.itemType,
        productId: it.productId ?? null,
        quantity: it.quantity,
        returnedQuantity: it.returnedQuantity ?? 0,
        restockedQuantity: it.restockedQuantity ?? 0,
        unitPriceCents: it.unitPriceCents,
        costCentsSnapshot: it.costCentsSnapshot,
        discountCents: it.discountCents,
        totalCents: it.totalCents,
        commissionCents: it.commissionCents,
      });
    }
    for (const p of o.payments) {
      flatPayments.push({
        id: p.id,
        barbershopId,
        orderId: o.id,
        cashRegisterId: p.cashRegisterId ?? null,
        method: p.method,
        amountCents: p.amountCents,
        appliedPaymentCents: p.appliedPaymentCents ?? p.amountCents,
        tenderedCents: p.tenderedCents ?? 0,
        changeCents: p.changeCents ?? 0,
        refundedCents: p.refundedCents ?? 0,
        feeCents: p.feeCents,
        netAmountCents: p.netAmountCents,
        expectedSettlementDate: p.expectedSettlementDate ?? null,
        status: p.status,
        refundReason: p.refundReason ?? null,
        idempotencyKey: null,
      });
    }
  }

  const serializedAppts = appts.map((a) => ({
    id: a.id,
    barbershopId: a.barbershopId,
    code: a.code,
    date: a.date,
    status: a.status,
    priceCentsSnapshot: a.priceCentsSnapshot,
    paymentStatus: a.paymentStatus ?? 'unpaid',
    anticipationReason: a.anticipationReason ?? null,
    effectiveDate: a.effectiveDate ?? null,
    effectiveStartMinutes: a.effectiveStartMinutes ?? null,
    effectiveCompletedAt: a.effectiveCompletedAt ? a.effectiveCompletedAt.toISOString() : null,
    paymentMethod: a.paymentMethod as PaymentMethod,
    professionalId: a.professionalId,
    serviceId: a.serviceId,
    clientId: a.clientId ?? null,
    serviceNameSnapshot: a.serviceNameSnapshot,
    durationMinutesSnapshot: a.durationMinutesSnapshot,
    commissionRateSnapshot: a.commissionRateSnapshot,
    cardFeeRateSnapshot: a.cardFeeRateSnapshot,
    deductCardFeeSnapshot: a.deductCardFeeSnapshot,
    clientName: a.clientName,
    clientWhatsapp: a.clientWhatsapp,
    clientEmail: a.clientEmail ?? null,
    notes: a.notes,
    startMinutes: a.startMinutes,
    endMinutes: a.endMinutes,
    source: (a.source === 'admin' ? 'admin' : 'public') as 'admin' | 'public',
    createdAt: a.createdAt.toISOString(),
  }));

  const dataset: IntegrityDataset = {
    barbershopId,
    todayKey,
    config,
    cashRegisters: regRows.map((r) => ({
      id: r.id,
      barbershopId: r.barbershopId,
      code: r.code,
      status: r.status,
      openingBalanceCents: r.openingBalanceCents,
      expectedCashCents: r.expectedCashCents,
      countedCashCents: r.countedCashCents,
      divergenceCents: r.divergenceCents,
      divergenceReason: r.divergenceReason,
    })),
    cashMovements: movRows.map((m) => ({
      id: m.id,
      barbershopId: m.barbershopId,
      cashRegisterId: m.cashRegisterId,
      type: m.type,
      method: m.method,
      amountCents: m.amountCents,
      netAmountCents: m.netAmountCents,
      feeCents: m.feeCents,
      settled: m.settled,
      referenceType: m.referenceType ?? null,
      referenceId: m.referenceId ?? null,
    })),
    orders: fullOrders.map((o) => ({
      id: o.id,
      barbershopId: o.barbershopId,
      code: o.code,
      status: o.status,
      clientId: o.clientId ?? null,
      appointmentId: o.appointmentId ?? null,
      subtotalCents: o.subtotalCents,
      discountCents: o.discountCents,
      surchargeCents: o.surchargeCents ?? 0,
      tipCents: o.tipCents,
      taxCents: o.taxCents,
      totalCents: o.totalCents,
      paidCents: o.paidCents,
      refundedCents: o.refundedCents ?? 0,
      balanceCents: o.balanceCents,
    })),
    orderItems: flatItems,
    orderPayments: flatPayments,
    products: prods.map((p) => ({
      id: p.id,
      barbershopId: p.barbershopId,
      name: p.name,
      costCents: p.costCents,
      stockQuantity: p.stockQuantity,
      minStock: p.minStock,
      isActive: p.isActive,
      showOnPublic: p.showOnPublic,
    })),
    stockMovements: stockMovRows,
    financialEntries: entries.map((e) => ({
      id: e.id,
      barbershopId: e.barbershopId,
      kind: e.kind,
      description: e.description,
      amountCents: e.amountCents,
      paidAmountCents: e.paidAmountCents,
      interestCents: e.interestCents,
      fineCents: e.fineCents,
      discountCents: e.discountCents,
      dueDate: e.dueDate,
      status: e.status,
      orderId: e.orderId ?? null,
      appointmentId: e.appointmentId ?? null,
      isSystemGenerated: e.isSystemGenerated,
      recurrenceGroupId: e.recurrenceGroupId ?? null,
      recurrenceSeq: e.recurrenceSeq,
    })),
    commissionPayouts: payouts.map((p) => ({
      id: p.id,
      barbershopId: p.barbershopId,
      code: p.code,
      status: p.status,
      grossCents: p.grossCents,
      cardFeeCents: p.cardFeeCents,
      advanceCents: p.advanceCents,
      commissionCents: p.commissionCents,
      netPayoutCents: p.netPayoutCents,
      financialEntryId: p.financialEntryId ?? null,
      itemIdsJson: Array.isArray(p.itemIdsJson) ? p.itemIdsJson : [],
    })),
    appointments: serializedAppts.map((a) => ({
      id: a.id,
      barbershopId: a.barbershopId,
      code: a.code,
      date: a.date,
      status: a.status,
      priceCentsSnapshot: a.priceCentsSnapshot,
      paymentStatus: a.paymentStatus,
      anticipationReason: a.anticipationReason,
    })),
    clients: cls.map((c) => ({
      id: c.id,
      barbershopId: c.barbershopId,
      name: c.name,
      promoConsent: c.promoConsent,
      promoConsentAt: c.promoConsentAt,
    })),
    auditLogs: audits.map((a) => ({
      id: a.id,
      barbershopId: a.barbershopId,
      action: a.action,
      entityType: a.entityType,
      entityId: a.entityId,
    })),
  };

  return { dataset, fullOrders, entries, appointments: serializedAppts };
}

