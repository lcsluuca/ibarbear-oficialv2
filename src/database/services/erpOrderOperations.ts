import { and, eq, gte, inArray, lte, ne, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  appointments,
  cashMovements,
  cashRegisters,
  clients,
  commissionRules,
  financialEntries,
  giftCards,
  orderItems,
  orderPayments,
  orders,
  products,
  professionals,
  services,
  stockMovements,
} from '../../db/schema.ts';
import {
  calculateCashRegisterTotals,
  calculatePaymentSettlement,
  currentMonthRange,
  resolveCommissionForItem,
  roundCents,
  summarizeSplitPayments,
  validateCashTender,
  validateDiscountRule,
} from '../../utils/erpFinance.ts';
import { DEFAULT_TIMEZONE, getTodayKeyInZone, getZonedDateParts } from '../../utils/scheduling.ts';
import type {
  CommissionRule,
  DayKey,
  DiscountApprovalAudit,
  FinanceConfig,
  OrderItemRecord,
  OrderPaymentRecord,
  OrderRecord,
  PaymentMethod,
  ProgressiveTier,
  TeamRole,
} from '../../types/index.ts';
import type { BarbershopEntity, DatabaseContext } from '../interfaces/repositories.ts';
import { getHomologFirestoreDriver } from '../providers/firestore/client.ts';
import { stripUndefinedFields, toDate, toIntegerCents } from '../adapters/firestoreAdapters.ts';
import {
  fetchFullOrdersOp,
  makeErpCode,
  mapFsCashMovement,
  type PgTx,
  serializePgCashMovement,
} from './erpHelpers.ts';

export class ErpOperationError extends Error {
  status: number;
  rejectedAudit?: {
    action: string;
    reason: string;
    afterJson: Record<string, unknown>;
  };

  constructor(
    status: number,
    message: string,
    rejectedAudit?: {
      action: string;
      reason: string;
      afterJson: Record<string, unknown>;
    },
  ) {
    super(message);
    this.status = status;
    this.rejectedAudit = rejectedAudit;
  }
}

async function recalcOrderTotalsInPgTx(tx: PgTx, barbershopId: number, orderId: number) {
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

function recalcOrderSummaryPure(params: {
  items: OrderItemRecord[];
  payments: OrderPaymentRecord[];
  status: OrderRecord['status'];
  discountCents: number;
  surchargeCents: number;
  tipCents: number;
  taxCents: number;
  paidAt: string | null;
}) {
  const subtotalCents = params.items.reduce((acc, it) => {
    if (it.returnedQuantity > 0 && params.status !== 'refunded') {
      const netQty = Math.max(0, it.quantity - it.returnedQuantity);
      const unitNet = it.quantity > 0 ? it.totalCents / it.quantity : 0;
      return acc + roundCents(unitNet * netQty);
    }
    return acc + it.totalCents;
  }, 0);
  const totalCents = Math.max(
    0,
    subtotalCents - params.discountCents + (params.surchargeCents || 0) + params.tipCents + params.taxCents,
  );
  const summary = summarizeSplitPayments(
    params.payments.map((p) => ({
      amountCents: p.amountCents,
      appliedPaymentCents: (p.appliedPaymentCents ?? 0) > 0 ? p.appliedPaymentCents : p.amountCents,
      refundedCents: p.refundedCents,
      status: p.status === 'refunded' ? 'refunded' : 'active',
    })),
    totalCents,
  );

  let nextStatus = params.status;
  let finalPaid = summary.paidCents;
  let finalBalance = summary.balanceCents;
  if (params.status === 'refunded' || params.status === 'canceled') {
    finalPaid = params.status === 'refunded' ? 0 : summary.paidCents;
    finalBalance = 0;
  } else {
    if (summary.status === 'paid' && totalCents > 0) nextStatus = 'paid';
    else if (summary.status === 'partial') nextStatus = 'partial';
    else if (params.status === 'paid' || params.status === 'partial') nextStatus = 'awaiting_payment';
  }

  return {
    subtotalCents,
    totalCents,
    paidCents: finalPaid,
    balanceCents: finalBalance,
    status: nextStatus,
    paidAt: nextStatus === 'paid' && !params.paidAt ? new Date().toISOString() : params.paidAt,
  };
}

async function computeOrderItemPayloadInPgTx(
  tx: PgTx,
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
    if (!params.serviceId) throw new ErpOperationError(400, 'Selecione um serviço válido.');
    const [svc] = await tx
      .select()
      .from(services)
      .where(and(eq(services.id, params.serviceId), eq(services.barbershopId, params.barbershopId)))
      .limit(1);
    if (!svc) throw new ErpOperationError(404, 'Serviço não encontrado.');
    svcObj = svc;
    description = svc.name;
    if (params.unitPriceCents === undefined) unitPriceCents = svc.priceCents;
  } else {
    if (!params.productId) throw new ErpOperationError(400, 'Selecione um produto válido.');
    const [prod] = await tx
      .select()
      .from(products)
      .where(and(eq(products.id, params.productId), eq(products.barbershopId, params.barbershopId)))
      .for('update')
      .limit(1);
    if (!prod) throw new ErpOperationError(404, 'Produto não encontrado.');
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

  let accRevenue = 0;
  if (profObj) {
    const { start, end } = currentMonthRange(params.dateKey);
    const prevRows = await tx
      .select({ totalCents: orderItems.totalCents })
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

export async function createOrderOp(
  ctx: DatabaseContext,
  params: {
    shop: BarbershopEntity;
    userId: number | null;
    userName: string;
    role: TeamRole;
    config: FinanceConfig;
    input: {
      type: 'tab' | 'pos';
      clientId?: number | null;
      clientName?: string;
      appointmentId?: number | null;
      professionalId?: number | null;
      discountCents: number;
      discountReason: string;
      exceptionalDiscountApproved: boolean;
      exceptionalDiscountReason: string;
      couponDiscountCents: number;
      promotionDiscountCents: number;
      surchargeCents: number;
      tipCents: number;
      notes: string;
      effectiveDate?: string;
      idempotencyKey?: string;
      correlationId?: string;
      items: Array<{
        itemType: 'service' | 'product';
        serviceId?: number | null;
        productId?: number | null;
        professionalId?: number | null;
        quantity: number;
        unitPriceCents?: number;
        discountCents: number;
      }>;
    };
  },
): Promise<{ order: OrderRecord; discountAudit: DiscountApprovalAudit | null }> {
  const { shop, userId, userName, role, config, input: d } = params;
  const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE);
  const nowParts = getZonedDateParts(new Date(), DEFAULT_TIMEZONE);
  const timeHHMM = `${String(nowParts.hour).padStart(2, '0')}:${String(nowParts.minute).padStart(2, '0')}`;

  if (ctx.provider === 'postgres') {
    if (d.type === 'pos' && config.requireCashOpenForPos) {
      const [openReg] = await db
        .select({ id: cashRegisters.id })
        .from(cashRegisters)
        .where(and(eq(cashRegisters.barbershopId, shop.id), eq(cashRegisters.status, 'open')))
        .limit(1);
      if (!openReg) {
        throw new ErpOperationError(409, 'Abra o caixa antes de registrar vendas no PDV.');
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
        const itemPayload = await computeOrderItemPayloadInPgTx(tx, {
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
            throw new ErpOperationError(
              409,
              `Estoque insuficiente para ${itemPayload.descriptionSnapshot} (${itemPayload.productStock} un. disponíveis).`,
              {
                action: 'order.payment_rejected',
                reason: `Estoque insuficiente para ${itemPayload.descriptionSnapshot}`,
                afterJson: {
                  clientName: resolvedClientName,
                  product: itemPayload.descriptionSnapshot,
                  availableStock: itemPayload.productStock,
                  requestedQty: itemPayload.quantity,
                  status: 'Recusado',
                },
              },
            );
          }
        }
        computedItems.push({ raw: it, payload: itemPayload });
      }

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
          throw new ErpOperationError(
            discCheck.requiresException && !discCheck.exceedsExceptionalLimit ? 403 : 400,
            discCheck.errorMessage || 'Desconto acima do limite.',
            {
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
            },
          );
        }
      }

      const orderCode = makeErpCode(d.type === 'pos' ? 'PDV' : 'CMD');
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
              requesterUserId: userId,
              requesterName: userName,
              approverUserId: userId,
              approverName: userName,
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
          discountApprovedByUserId: approvalAudit ? userId : null,
          discountApprovedByName: approvalAudit ? userName : null,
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
          openedByUserId: userId,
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

      await recalcOrderTotalsInPgTx(tx, shop.id, created.id);
      return { orderId: created.id, discountAudit: approvalAudit };
    });

    const full = await fetchFullOrdersOp(ctx, shop.id, txOutcome.orderId);
    return { order: full[0], discountAudit: txOutcome.discountAudit };
  }

  // Firestore path
  const driver = ctx.firestoreDriver ?? getHomologFirestoreDriver();
  if (d.type === 'pos' && config.requireCashOpenForPos) {
    const openReg = await ctx.cashRegisters.findOpen(shop.id);
    if (!openReg) {
      throw new ErpOperationError(409, 'Abra o caixa antes de registrar vendas no PDV.');
    }
  }

  const effDate = d.effectiveDate || todayKey;
  const { start: monthStart, end: monthEnd } = currentMonthRange(effDate);
  const existingOrdersSnap = await driver.collection(`barbershops/${shop.id}/orders`).get();

  const out = await driver.runTransaction(async (tx) => {
    if (d.idempotencyKey) {
      const dupSnap = await tx.getQuery(
        driver
          .collection(`barbershops/${shop.id}/orders`)
          .where('idempotencyKey', '==', d.idempotencyKey)
          .limit(1),
      );
      if (!dupSnap.empty) {
        const dupId = Number(dupSnap.docs[0].data()!['id'] ?? dupSnap.docs[0].id);
        return { orderId: dupId, discountAudit: null };
      }
    }
    if (d.appointmentId) {
      const apptSnap = await tx.getQuery(
        driver
          .collection(`barbershops/${shop.id}/orders`)
          .where('appointmentId', '==', d.appointmentId),
      );
      const existingApptOrd = apptSnap.docs.find((x) => x.data()!['status'] !== 'canceled');
      if (existingApptOrd) {
        return { orderId: Number(existingApptOrd.data()!['id'] ?? existingApptOrd.id), discountAudit: null };
      }
    }

    const seqRef = driver.doc('systemSettings/sequences');
    const rulesQuery = driver
      .collection(`barbershops/${shop.id}/commissionRules`)
      .where('isActive', '==', true);
    const clientPromise = d.clientId
      ? tx.get(driver.doc(`barbershops/${shop.id}/clients/${d.clientId}`))
      : Promise.resolve(null);

    const [seqSnap, rulesSnap, clientSnap] = await Promise.all([
      tx.get(seqRef),
      tx.getQuery(rulesQuery),
      clientPromise,
    ]);

    const resolvedClientName =
      clientSnap && clientSnap.exists ? String(clientSnap.data()!['name'] ?? 'Cliente') : d.clientName?.trim() || 'Cliente avulso';

    const rules: CommissionRule[] = rulesSnap.docs.map((doc) => {
      const r = doc.data()!;
      return {
        id: Number(r['id'] ?? doc.id),
        barbershopId: shop.id,
        professionalId: r['professionalId'] != null ? Number(r['professionalId']) : null,
        itemType: r['itemType'] === 'product' ? 'product' : 'service',
        serviceId: r['serviceId'] != null ? Number(r['serviceId']) : null,
        productId: r['productId'] != null ? Number(r['productId']) : null,
        ruleType: r['ruleType'] === 'fixed' ? 'fixed' : 'percent',
        percentRate: Number(r['percentRate'] ?? 0),
        fixedCents: toIntegerCents(r['fixedCents'], 0),
        progressiveTiersJson: Array.isArray(r['progressiveTiersJson']) ? (r['progressiveTiersJson'] as ProgressiveTier[]) : [],
        dayKeysJson: Array.isArray(r['dayKeysJson']) ? (r['dayKeysJson'] as DayKey[]) : [],
        startHour: (r['startHour'] as string | null) ?? null,
        endHour: (r['endHour'] as string | null) ?? null,
        priority: Number(r['priority'] ?? 0),
        isActive: true,
        createdAt: toDate(r['createdAt']).toISOString(),
      };
    });

    const seq = seqSnap.exists ? { ...(seqSnap.data() || {}) } : {};
    const orderId = Number(seq['orders'] ?? 0) + 1;
    let nextItemId = Number(seq['orderItems'] ?? 0);

    const builtItems: OrderItemRecord[] = [];
    const prodRequestedQty = new Map<number, number>();

    for (const it of d.items) {
      let description = '';
      let unitPriceCents = it.unitPriceCents ?? 0;
      let costCentsSnapshot = 0;
      let svcObj: { id: number; defaultCommissionRate: number | null } | null = null;
      let prodObj: { id: number; stockQuantity: number; name: string } | null = null;

      if (it.itemType === 'service') {
        if (!it.serviceId) throw new ErpOperationError(400, 'Selecione um serviço válido.');
        const svcSnap = await tx.get(driver.doc(`barbershops/${shop.id}/services/${it.serviceId}`));
        if (!svcSnap.exists) throw new ErpOperationError(404, 'Serviço não encontrado.');
        const svc = svcSnap.data()!;
        svcObj = {
          id: it.serviceId,
          defaultCommissionRate: svc['defaultCommissionRate'] != null ? Number(svc['defaultCommissionRate']) : null,
        };
        description = String(svc['name'] ?? 'Serviço');
        if (it.unitPriceCents === undefined) unitPriceCents = toIntegerCents(svc['priceCents'], 0);
      } else {
        if (!it.productId) throw new ErpOperationError(400, 'Selecione um produto válido.');
        const prodSnap = await tx.get(driver.doc(`barbershops/${shop.id}/products/${it.productId}`));
        if (!prodSnap.exists) throw new ErpOperationError(404, 'Produto não encontrado.');
        const prod = prodSnap.data()!;
        prodObj = {
          id: it.productId,
          stockQuantity: Number(prod['stockQuantity'] ?? 0),
          name: String(prod['name'] ?? 'Produto'),
        };
        description = prodObj.name;
        costCentsSnapshot = toIntegerCents(prod['costCents'], 0);
        if (it.unitPriceCents === undefined) unitPriceCents = toIntegerCents(prod['priceCents'], 0);
        prodRequestedQty.set(it.productId, (prodRequestedQty.get(it.productId) ?? 0) + Math.max(1, Math.round(it.quantity)));
        if (!config.allowNegativeStock && prodObj.stockQuantity < prodRequestedQty.get(it.productId)!) {
          throw new ErpOperationError(
            409,
            `Estoque insuficiente para ${prodObj.name} (${prodObj.stockQuantity} un. disponíveis).`,
            {
              action: 'order.payment_rejected',
              reason: `Estoque insuficiente para ${prodObj.name}`,
              afterJson: {
                clientName: resolvedClientName,
                product: prodObj.name,
                availableStock: prodObj.stockQuantity,
                requestedQty: prodRequestedQty.get(it.productId)!,
                status: 'Recusado',
              },
            },
          );
        }
      }

      const targetProfId = it.professionalId ?? d.professionalId ?? null;
      let profObj: { id: number; commissionRate: number; name: string } | null = null;
      if (targetProfId) {
        const profSnap = await tx.get(driver.doc(`barbershops/${shop.id}/professionals/${targetProfId}`));
        if (profSnap.exists) {
          const pd = profSnap.data()!;
          profObj = {
            id: targetProfId,
            commissionRate: Number(pd['commissionRate'] ?? 50),
            name: String(pd['displayName'] || pd['name'] || 'Profissional'),
          };
        }
      }

      let accRevenue = 0;
      if (profObj) {
        for (const oDoc of existingOrdersSnap.docs) {
          const o = oDoc.data()!;
          if (o['status'] === 'canceled') continue;
          const oEff = String(o['effectiveDate'] ?? '');
          if (oEff < monthStart || oEff > monthEnd) continue;
          const oItems = Array.isArray(o['items']) ? (o['items'] as OrderItemRecord[]) : [];
          for (const oi of oItems) {
            if (oi.professionalId === profObj.id) accRevenue += oi.totalCents;
          }
        }
      }

      const qty = Math.max(1, Math.round(it.quantity));
      const gross = roundCents(unitPriceCents * qty);
      const disc = Math.max(0, Math.min(gross, Math.round(it.discountCents ?? 0)));
      const totalCents = gross - disc;

      const comm = resolveCommissionForItem({
        itemType: it.itemType,
        itemTotalCents: totalCents,
        quantity: qty,
        professional: profObj,
        service: svcObj,
        product: prodObj,
        rules,
        defaultProductCommissionRate: config.defaultProductCommissionRate,
        dateKey: effDate,
        timeHHMM,
        profAccumulatedRevenueCents: accRevenue,
      });

      nextItemId += 1;
      builtItems.push({
        id: nextItemId,
        orderId,
        itemType: it.itemType,
        serviceId: svcObj?.id ?? null,
        productId: prodObj?.id ?? null,
        professionalId: profObj?.id ?? null,
        professionalName: profObj?.name ?? null,
        descriptionSnapshot: description,
        quantity: qty,
        unitPriceCents,
        costCentsSnapshot,
        discountCents: disc,
        totalCents,
        commissionRateSnapshot: comm.ratePercent,
        commissionFixedCents: comm.fixedCents,
        commissionCents: comm.commissionCents,
        commissionRuleSource: comm.source,
        returnedQuantity: 0,
        restockedQuantity: 0,
      });
    }

    const subtotalCents = builtItems.reduce((acc, c) => acc + c.totalCents, 0);
    const itemDiscountsCents = builtItems.reduce((acc, c) => acc + c.discountCents, 0);
    const effectiveOrderDiscount = d.discountCents + d.couponDiscountCents + d.promotionDiscountCents;
    const reasonText = (d.exceptionalDiscountReason || d.discountReason || '').trim();

    if (effectiveOrderDiscount > 0 || itemDiscountsCents > 0) {
      const discCheck = validateDiscountRule({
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
      if (!discCheck.ok) {
        throw new ErpOperationError(
          discCheck.requiresException && !discCheck.exceedsExceptionalLimit ? 403 : 400,
          discCheck.errorMessage || 'Desconto acima do limite.',
          {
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
          },
        );
      }
    }

    const orderCode = makeErpCode(d.type === 'pos' ? 'PDV' : 'CMD');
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
            requesterUserId: userId,
            requesterName: userName,
            approverUserId: userId,
            approverName: userName,
            approverRole: role,
            approvedAt: new Date().toISOString(),
            orderId,
            orderCode,
          }
        : null;

    const totals = recalcOrderSummaryPure({
      items: builtItems,
      payments: [],
      status: 'open',
      discountCents: effectiveOrderDiscount,
      surchargeCents: d.surchargeCents,
      tipCents: d.tipCents,
      taxCents: 0,
      paidAt: null,
    });

    const now = new Date();
    const docData = stripUndefinedFields({
      id: orderId,
      legacyId: orderId,
      barbershopId: shop.id,
      code: orderCode,
      type: d.type,
      status: totals.status,
      clientId: d.clientId ?? null,
      clientName: resolvedClientName,
      appointmentId: d.appointmentId ?? null,
      professionalId: d.professionalId ?? null,
      subtotalCents: totals.subtotalCents,
      discountCents: effectiveOrderDiscount,
      discountReason: reasonText,
      discountApprovedByUserId: approvalAudit ? userId : null,
      discountApprovedByName: approvalAudit ? userName : null,
      discountApprovalJson: approvalAudit,
      surchargeCents: d.surchargeCents,
      tipCents: d.tipCents,
      taxCents: 0,
      totalCents: totals.totalCents,
      paidCents: totals.paidCents,
      refundedCents: 0,
      balanceCents: totals.balanceCents,
      correlationId: d.correlationId ?? null,
      notes: d.notes,
      cancelReason: null,
      openedByUserId: userId,
      effectiveDate: effDate,
      idempotencyKey: d.idempotencyKey ?? null,
      paidAt: null,
      createdAt: now,
      updatedAt: now,
      items: builtItems,
      payments: [] as OrderPaymentRecord[],
    });

    tx.set(seqRef, { ...seq, orders: orderId, orderItems: nextItemId, updatedAt: now }, { merge: true });
    tx.create(driver.doc(`barbershops/${shop.id}/orders/${orderId}`), docData);
    return { orderId, discountAudit: approvalAudit };
  }, 'orders.createAtomic');

  const full = await fetchFullOrdersOp(ctx, shop.id, out.orderId);
  return { order: full[0], discountAudit: out.discountAudit };
}

export async function addOrderItemOp(
  ctx: DatabaseContext,
  params: {
    shop: BarbershopEntity;
    orderId: number;
    role: TeamRole;
    config: FinanceConfig;
    item: {
      itemType: 'service' | 'product';
      serviceId?: number | null;
      productId?: number | null;
      professionalId?: number | null;
      quantity: number;
      unitPriceCents?: number;
      discountCents: number;
    };
  },
): Promise<OrderRecord> {
  const { shop, orderId, role, config, item } = params;
  const nowParts = getZonedDateParts(new Date(), DEFAULT_TIMEZONE);
  const timeHHMM = `${String(nowParts.hour).padStart(2, '0')}:${String(nowParts.minute).padStart(2, '0')}`;

  if (ctx.provider === 'postgres') {
    await db.transaction(async (tx) => {
      const [order] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.barbershopId, shop.id)))
        .for('update')
        .limit(1);
      if (!order) throw new ErpOperationError(404, 'Comanda não encontrada.');
      if (order.status === 'paid' || order.status === 'canceled' || order.status === 'refunded') {
        throw new ErpOperationError(409, 'Não é possível adicionar itens a uma comanda encerrada.');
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

      const itemPayload = await computeOrderItemPayloadInPgTx(tx, {
        barbershopId: shop.id,
        itemType: item.itemType,
        serviceId: item.serviceId,
        productId: item.productId,
        professionalId: item.professionalId ?? order.professionalId,
        quantity: item.quantity,
        unitPriceCents: item.unitPriceCents,
        discountCents: item.discountCents,
        config,
        rules,
        dateKey: order.effectiveDate,
        timeHHMM,
      });

      if (item.itemType === 'product' && !config.allowNegativeStock) {
        if (itemPayload.productStock !== null && itemPayload.productStock < itemPayload.quantity) {
          throw new ErpOperationError(
            409,
            `Estoque insuficiente para ${itemPayload.descriptionSnapshot} (${itemPayload.productStock} un.).`,
          );
        }
      }

      await tx.insert(orderItems).values({
        barbershopId: shop.id,
        orderId,
        itemType: item.itemType,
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

      await recalcOrderTotalsInPgTx(tx, shop.id, orderId);
    });
    const full = await fetchFullOrdersOp(ctx, shop.id, orderId);
    return full[0];
  }

  const driver = ctx.firestoreDriver ?? getHomologFirestoreDriver();
  await driver.runTransaction(async (tx) => {
    const orderRef = driver.doc(`barbershops/${shop.id}/orders/${orderId}`);
    const seqRef = driver.doc('systemSettings/sequences');
    const rulesQuery = driver.collection(`barbershops/${shop.id}/commissionRules`).where('isActive', '==', true);
    const [orderSnap, seqSnap, rulesSnap] = await Promise.all([
      tx.get(orderRef),
      tx.get(seqRef),
      tx.getQuery(rulesQuery),
    ]);
    if (!orderSnap.exists) throw new ErpOperationError(404, 'Comanda não encontrada.');
    const ord = orderSnap.data()!;
    const status = String(ord['status']) as OrderRecord['status'];
    if (status === 'paid' || status === 'canceled' || status === 'refunded') {
      throw new ErpOperationError(409, 'Não é possível adicionar itens a uma comanda encerrada.');
    }

    let description = '';
    let unitPriceCents = item.unitPriceCents ?? 0;
    let costCentsSnapshot = 0;
    let svcObj: { id: number; defaultCommissionRate: number | null } | null = null;
    let prodObj: { id: number; stockQuantity: number; name: string } | null = null;

    if (item.itemType === 'service') {
      if (!item.serviceId) throw new ErpOperationError(400, 'Selecione um serviço válido.');
      const svcSnap = await tx.get(driver.doc(`barbershops/${shop.id}/services/${item.serviceId}`));
      if (!svcSnap.exists) throw new ErpOperationError(404, 'Serviço não encontrado.');
      const svc = svcSnap.data()!;
      svcObj = {
        id: item.serviceId,
        defaultCommissionRate: svc['defaultCommissionRate'] != null ? Number(svc['defaultCommissionRate']) : null,
      };
      description = String(svc['name'] ?? 'Serviço');
      if (item.unitPriceCents === undefined) unitPriceCents = toIntegerCents(svc['priceCents'], 0);
    } else {
      if (!item.productId) throw new ErpOperationError(400, 'Selecione um produto válido.');
      const prodSnap = await tx.get(driver.doc(`barbershops/${shop.id}/products/${item.productId}`));
      if (!prodSnap.exists) throw new ErpOperationError(404, 'Produto não encontrado.');
      const prod = prodSnap.data()!;
      prodObj = {
        id: item.productId,
        stockQuantity: Number(prod['stockQuantity'] ?? 0),
        name: String(prod['name'] ?? 'Produto'),
      };
      description = prodObj.name;
      costCentsSnapshot = toIntegerCents(prod['costCents'], 0);
      if (item.unitPriceCents === undefined) unitPriceCents = toIntegerCents(prod['priceCents'], 0);
      const qtyReq = Math.max(1, Math.round(item.quantity));
      if (!config.allowNegativeStock && prodObj.stockQuantity < qtyReq) {
        throw new ErpOperationError(409, `Estoque insuficiente para ${prodObj.name} (${prodObj.stockQuantity} un.).`);
      }
    }

    const profId = item.professionalId ?? (ord['professionalId'] != null ? Number(ord['professionalId']) : null);
    let profObj: { id: number; commissionRate: number; name: string } | null = null;
    if (profId) {
      const profSnap = await tx.get(driver.doc(`barbershops/${shop.id}/professionals/${profId}`));
      if (profSnap.exists) {
        const pd = profSnap.data()!;
        profObj = {
          id: profId,
          commissionRate: Number(pd['commissionRate'] ?? 50),
          name: String(pd['displayName'] || pd['name'] || 'Profissional'),
        };
      }
    }

    const rules: CommissionRule[] = rulesSnap.docs.map((doc) => {
      const r = doc.data()!;
      return {
        id: Number(r['id'] ?? doc.id),
        barbershopId: shop.id,
        professionalId: r['professionalId'] != null ? Number(r['professionalId']) : null,
        itemType: r['itemType'] === 'product' ? 'product' : 'service',
        serviceId: r['serviceId'] != null ? Number(r['serviceId']) : null,
        productId: r['productId'] != null ? Number(r['productId']) : null,
        ruleType: r['ruleType'] === 'fixed' ? 'fixed' : 'percent',
        percentRate: Number(r['percentRate'] ?? 0),
        fixedCents: toIntegerCents(r['fixedCents'], 0),
        progressiveTiersJson: Array.isArray(r['progressiveTiersJson']) ? (r['progressiveTiersJson'] as ProgressiveTier[]) : [],
        dayKeysJson: Array.isArray(r['dayKeysJson']) ? (r['dayKeysJson'] as DayKey[]) : [],
        startHour: (r['startHour'] as string | null) ?? null,
        endHour: (r['endHour'] as string | null) ?? null,
        priority: Number(r['priority'] ?? 0),
        isActive: true,
        createdAt: toDate(r['createdAt']).toISOString(),
      };
    });

    const qty = Math.max(1, Math.round(item.quantity));
    const gross = roundCents(unitPriceCents * qty);
    const disc = Math.max(0, Math.min(gross, Math.round(item.discountCents ?? 0)));
    const totalCents = gross - disc;
    const comm = resolveCommissionForItem({
      itemType: item.itemType,
      itemTotalCents: totalCents,
      quantity: qty,
      professional: profObj,
      service: svcObj,
      product: prodObj,
      rules,
      defaultProductCommissionRate: config.defaultProductCommissionRate,
      dateKey: String(ord['effectiveDate'] ?? ''),
      timeHHMM,
    });

    const seq = seqSnap.exists ? { ...(seqSnap.data() || {}) } : {};
    const nextItemId = Number(seq['orderItems'] ?? 0) + 1;
    const prevItems = Array.isArray(ord['items']) ? ([...(ord['items'] as OrderItemRecord[])]) : [];
    const newItem: OrderItemRecord = {
      id: nextItemId,
      orderId,
      itemType: item.itemType,
      serviceId: svcObj?.id ?? null,
      productId: prodObj?.id ?? null,
      professionalId: profObj?.id ?? null,
      professionalName: profObj?.name ?? null,
      descriptionSnapshot: description,
      quantity: qty,
      unitPriceCents,
      costCentsSnapshot,
      discountCents: disc,
      totalCents,
      commissionRateSnapshot: comm.ratePercent,
      commissionFixedCents: comm.fixedCents,
      commissionCents: comm.commissionCents,
      commissionRuleSource: comm.source,
      returnedQuantity: 0,
      restockedQuantity: 0,
    };
    const nextItems = [...prevItems, newItem];
    let nextDiscountCents = toIntegerCents(ord['discountCents'], 0);
    let discountApprovedByUserId = ord['discountApprovedByUserId'] != null ? Number(ord['discountApprovedByUserId']) : null;
    let discountApprovedByName = (ord['discountApprovedByName'] as string | null) ?? null;
    let discountApprovalJson = (ord['discountApprovalJson'] as DiscountApprovalAudit | null) ?? null;

    if (discountApprovalJson) {
      const newSub = nextItems.reduce((a, i) => a + i.totalCents, 0);
      const itemDiscs = nextItems.reduce((a, i) => a + i.discountCents, 0);
      const discCheck = validateDiscountRule({
        subtotalCents: newSub,
        orderDiscountCents: nextDiscountCents,
        itemDiscountsCents: itemDiscs,
        config,
        callerRole: role,
        exceptionalApproved: false,
      });
      discountApprovedByUserId = null;
      discountApprovedByName = null;
      discountApprovalJson = null;
      nextDiscountCents = discCheck.ok ? nextDiscountCents : discCheck.maxAllowedCents;
    }

    const pays = Array.isArray(ord['payments']) ? (ord['payments'] as OrderPaymentRecord[]) : [];
    const summary = recalcOrderSummaryPure({
      items: nextItems,
      payments: pays,
      status,
      discountCents: nextDiscountCents,
      surchargeCents: toIntegerCents(ord['surchargeCents'], 0),
      tipCents: toIntegerCents(ord['tipCents'], 0),
      taxCents: toIntegerCents(ord['taxCents'], 0),
      paidAt: ord['paidAt'] ? toDate(ord['paidAt']).toISOString() : null,
    });

    const now = new Date();
    tx.set(seqRef, { ...seq, orderItems: nextItemId, updatedAt: now }, { merge: true });
    tx.update(
      orderRef,
      stripUndefinedFields({
        items: nextItems,
        discountCents: nextDiscountCents,
        discountApprovedByUserId,
        discountApprovedByName,
        discountApprovalJson,
        subtotalCents: summary.subtotalCents,
        totalCents: summary.totalCents,
        paidCents: summary.paidCents,
        balanceCents: summary.balanceCents,
        status: summary.status,
        paidAt: summary.paidAt ? new Date(summary.paidAt) : null,
        updatedAt: now,
      }),
    );
  }, 'orders.addItemAtomic');

  const full = await fetchFullOrdersOp(ctx, shop.id, orderId);
  return full[0];
}

export async function removeOrderItemOp(
  ctx: DatabaseContext,
  params: {
    shop: BarbershopEntity;
    orderId: number;
    itemId: number;
    role: TeamRole;
    config: FinanceConfig;
  },
): Promise<OrderRecord> {
  const { shop, orderId, itemId, role, config } = params;

  if (ctx.provider === 'postgres') {
    await db.transaction(async (tx) => {
      const [order] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.barbershopId, shop.id)))
        .for('update')
        .limit(1);
      if (!order) throw new ErpOperationError(404, 'Comanda não encontrada.');
      if (order.status === 'paid' || order.status === 'canceled' || order.status === 'refunded') {
        throw new ErpOperationError(409, 'Não é possível remover itens de uma comanda encerrada.');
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
      await recalcOrderTotalsInPgTx(tx, shop.id, orderId);
    });
    const full = await fetchFullOrdersOp(ctx, shop.id, orderId);
    return full[0];
  }

  const driver = ctx.firestoreDriver ?? getHomologFirestoreDriver();
  await driver.runTransaction(async (tx) => {
    const orderRef = driver.doc(`barbershops/${shop.id}/orders/${orderId}`);
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) throw new ErpOperationError(404, 'Comanda não encontrada.');
    const ord = orderSnap.data()!;
    const status = String(ord['status']) as OrderRecord['status'];
    if (status === 'paid' || status === 'canceled' || status === 'refunded') {
      throw new ErpOperationError(409, 'Não é possível remover itens de uma comanda encerrada.');
    }

    const prevItems = Array.isArray(ord['items']) ? (ord['items'] as OrderItemRecord[]) : [];
    const remItems = prevItems.filter((i) => i.id !== itemId);
    const remSubtotal = remItems.reduce((a, i) => a + i.totalCents, 0);
    const remItemDiscs = remItems.reduce((a, i) => a + i.discountCents, 0);

    let nextDiscount = toIntegerCents(ord['discountCents'], 0);
    let discountApprovedByUserId = ord['discountApprovedByUserId'] != null ? Number(ord['discountApprovedByUserId']) : null;
    let discountApprovedByName = (ord['discountApprovedByName'] as string | null) ?? null;
    let discountApprovalJson = (ord['discountApprovalJson'] as DiscountApprovalAudit | null) ?? null;

    if (nextDiscount > 0 || discountApprovalJson) {
      const check = validateDiscountRule({
        subtotalCents: remSubtotal,
        orderDiscountCents: nextDiscount,
        itemDiscountsCents: remItemDiscs,
        config,
        callerRole: role,
        exceptionalApproved: false,
      });
      if (!check.ok || discountApprovalJson) {
        discountApprovedByUserId = null;
        discountApprovedByName = null;
        discountApprovalJson = null;
        nextDiscount = check.ok ? nextDiscount : Math.min(nextDiscount, check.maxAllowedCents);
      }
    }

    const pays = Array.isArray(ord['payments']) ? (ord['payments'] as OrderPaymentRecord[]) : [];
    const summary = recalcOrderSummaryPure({
      items: remItems,
      payments: pays,
      status,
      discountCents: nextDiscount,
      surchargeCents: toIntegerCents(ord['surchargeCents'], 0),
      tipCents: toIntegerCents(ord['tipCents'], 0),
      taxCents: toIntegerCents(ord['taxCents'], 0),
      paidAt: ord['paidAt'] ? toDate(ord['paidAt']).toISOString() : null,
    });

    tx.update(
      orderRef,
      stripUndefinedFields({
        items: remItems,
        discountCents: nextDiscount,
        discountApprovedByUserId,
        discountApprovedByName,
        discountApprovalJson,
        subtotalCents: summary.subtotalCents,
        totalCents: summary.totalCents,
        paidCents: summary.paidCents,
        balanceCents: summary.balanceCents,
        status: summary.status,
        paidAt: summary.paidAt ? new Date(summary.paidAt) : null,
        updatedAt: new Date(),
      }),
    );
  }, 'orders.removeItemAtomic');

  const full = await fetchFullOrdersOp(ctx, shop.id, orderId);
  return full[0];
}

export async function updateOrderOp(
  ctx: DatabaseContext,
  params: {
    shop: BarbershopEntity;
    orderId: number;
    userId: number | null;
    userName: string;
    role: TeamRole;
    config: FinanceConfig;
    patch: {
      discountCents?: number;
      discountReason?: string;
      exceptionalDiscountApproved: boolean;
      exceptionalDiscountReason?: string;
      surchargeCents?: number;
      tipCents?: number;
      notes?: string;
      clientId?: number | null;
      clientName?: string;
      status?: 'open' | 'in_progress' | 'awaiting_payment';
    };
  },
): Promise<{ order: OrderRecord; approvalCreated: DiscountApprovalAudit | null }> {
  const { shop, orderId, userId, userName, role, config, patch: d } = params;

  if (ctx.provider === 'postgres') {
    const approvalCreated = await db.transaction(async (tx) => {
      const [order] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.barbershopId, shop.id)))
        .for('update')
        .limit(1);
      if (!order) throw new ErpOperationError(404, 'Comanda não encontrada.');
      if (order.status === 'paid' || order.status === 'canceled' || order.status === 'refunded') {
        throw new ErpOperationError(409, 'Comanda encerrada não pode ser editada.');
      }

      const items = await tx
        .select()
        .from(orderItems)
        .where(and(eq(orderItems.orderId, orderId), eq(orderItems.barbershopId, shop.id)));
      const itemDiscs = items.reduce((a, i) => a + i.discountCents, 0);
      const nextDiscount = d.discountCents ?? order.discountCents;
      const reason = (d.exceptionalDiscountReason || d.discountReason || order.discountReason || '').trim();

      let nextApprovedById = order.discountApprovedByUserId;
      let nextApprovedByName = order.discountApprovedByName;
      let nextApprovalJson = order.discountApprovalJson as DiscountApprovalAudit | null;
      let createdNewApproval: DiscountApprovalAudit | null = null;

      if (d.discountCents !== undefined || d.exceptionalDiscountApproved) {
        const check = validateDiscountRule({
          subtotalCents: order.subtotalCents,
          orderDiscountCents: nextDiscount,
          itemDiscountsCents: itemDiscs,
          config,
          callerRole: role,
          exceptionalApproved: d.exceptionalDiscountApproved,
          exceptionalReason: reason,
        });
        if (!check.ok) {
          throw new ErpOperationError(
            check.requiresException && !check.exceedsExceptionalLimit ? 403 : 400,
            check.errorMessage || 'Desconto acima do limite.',
            {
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
            },
          );
        }
        if (check.requiresException && check.ok) {
          createdNewApproval = {
            originalSubtotalCents: order.subtotalCents,
            allowedPercent: check.allowedPercent,
            maxAllowedCents: check.maxAllowedCents,
            requestedDiscountCents: check.totalDiscountCents,
            approvedDiscountCents: check.totalDiscountCents,
            reason,
            requesterUserId: userId,
            requesterName: userName,
            approverUserId: userId,
            approverName: userName,
            approverRole: role,
            approvedAt: new Date().toISOString(),
            orderId: order.id,
            orderCode: order.code,
          };
          nextApprovedById = userId;
          nextApprovedByName = userName;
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
          surchargeCents: d.surchargeCents ?? order.surchargeCents,
          tipCents: d.tipCents ?? order.tipCents,
          notes: d.notes ?? order.notes,
          clientId: d.clientId !== undefined ? d.clientId : order.clientId,
          clientName: d.clientName ?? order.clientName,
          status: d.status ?? order.status,
          updatedAt: new Date(),
        })
        .where(and(eq(orders.id, orderId), eq(orders.barbershopId, shop.id)));
      await recalcOrderTotalsInPgTx(tx, shop.id, orderId);
      return createdNewApproval;
    });

    const full = await fetchFullOrdersOp(ctx, shop.id, orderId);
    return { order: full[0], approvalCreated };
  }

  const driver = ctx.firestoreDriver ?? getHomologFirestoreDriver();
  const approvalCreated = await driver.runTransaction(async (tx) => {
    const orderRef = driver.doc(`barbershops/${shop.id}/orders/${orderId}`);
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) throw new ErpOperationError(404, 'Comanda não encontrada.');
    const ord = orderSnap.data()!;
    const status = String(ord['status']) as OrderRecord['status'];
    if (status === 'paid' || status === 'canceled' || status === 'refunded') {
      throw new ErpOperationError(409, 'Comanda encerrada não pode ser editada.');
    }

    const items = Array.isArray(ord['items']) ? (ord['items'] as OrderItemRecord[]) : [];
    const pays = Array.isArray(ord['payments']) ? (ord['payments'] as OrderPaymentRecord[]) : [];
    const itemDiscs = items.reduce((a, i) => a + i.discountCents, 0);
    const subtotalCents = toIntegerCents(ord['subtotalCents'], 0);
    const nextDiscount = d.discountCents ?? toIntegerCents(ord['discountCents'], 0);
    const reason = (d.exceptionalDiscountReason || d.discountReason || String(ord['discountReason'] ?? '')).trim();

    let nextApprovedById = ord['discountApprovedByUserId'] != null ? Number(ord['discountApprovedByUserId']) : null;
    let nextApprovedByName = (ord['discountApprovedByName'] as string | null) ?? null;
    let nextApprovalJson = (ord['discountApprovalJson'] as DiscountApprovalAudit | null) ?? null;
    let createdNewApproval: DiscountApprovalAudit | null = null;

    if (d.discountCents !== undefined || d.exceptionalDiscountApproved) {
      const check = validateDiscountRule({
        subtotalCents,
        orderDiscountCents: nextDiscount,
        itemDiscountsCents: itemDiscs,
        config,
        callerRole: role,
        exceptionalApproved: d.exceptionalDiscountApproved,
        exceptionalReason: reason,
      });
      if (!check.ok) {
        throw new ErpOperationError(
          check.requiresException && !check.exceedsExceptionalLimit ? 403 : 400,
          check.errorMessage || 'Desconto acima do limite.',
          {
            action: 'order.discount_rejected',
            reason: check.errorMessage || 'Desconto acima do limite permitido.',
            afterJson: {
              code: String(ord['code'] ?? ''),
              clientName: String(ord['clientName'] ?? ''),
              subtotalCents,
              requestedDiscountCents: check.totalDiscountCents,
              maxAllowedCents: check.maxAllowedCents,
              allowedPercent: check.allowedPercent,
              status: 'Recusado',
            },
          },
        );
      }
      if (check.requiresException && check.ok) {
        createdNewApproval = {
          originalSubtotalCents: subtotalCents,
          allowedPercent: check.allowedPercent,
          maxAllowedCents: check.maxAllowedCents,
          requestedDiscountCents: check.totalDiscountCents,
          approvedDiscountCents: check.totalDiscountCents,
          reason,
          requesterUserId: userId,
          requesterName: userName,
          approverUserId: userId,
          approverName: userName,
          approverRole: role,
          approvedAt: new Date().toISOString(),
          orderId,
          orderCode: String(ord['code'] ?? ''),
        };
        nextApprovedById = userId;
        nextApprovedByName = userName;
        nextApprovalJson = createdNewApproval;
      } else if (nextDiscount <= check.maxAllowedCents) {
        nextApprovedById = null;
        nextApprovedByName = null;
        nextApprovalJson = null;
      }
    }

    const nextSurcharge = d.surchargeCents ?? toIntegerCents(ord['surchargeCents'], 0);
    const nextTip = d.tipCents ?? toIntegerCents(ord['tipCents'], 0);
    const nextTax = toIntegerCents(ord['taxCents'], 0);
    const targetStatus = d.status ?? status;
    const summary = recalcOrderSummaryPure({
      items,
      payments: pays,
      status: targetStatus,
      discountCents: nextDiscount,
      surchargeCents: nextSurcharge,
      tipCents: nextTip,
      taxCents: nextTax,
      paidAt: ord['paidAt'] ? toDate(ord['paidAt']).toISOString() : null,
    });

    tx.update(
      orderRef,
      stripUndefinedFields({
        discountCents: nextDiscount,
        discountReason: reason,
        discountApprovedByUserId: nextApprovedById,
        discountApprovedByName: nextApprovedByName,
        discountApprovalJson: nextApprovalJson,
        surchargeCents: nextSurcharge,
        tipCents: nextTip,
        notes: d.notes ?? String(ord['notes'] ?? ''),
        clientId: d.clientId !== undefined ? d.clientId : (ord['clientId'] != null ? Number(ord['clientId']) : null),
        clientName: d.clientName ?? String(ord['clientName'] ?? ''),
        subtotalCents: summary.subtotalCents,
        totalCents: summary.totalCents,
        paidCents: summary.paidCents,
        balanceCents: summary.balanceCents,
        status: summary.status,
        paidAt: summary.paidAt ? new Date(summary.paidAt) : null,
        updatedAt: new Date(),
      }),
    );
    return createdNewApproval;
  }, 'orders.updateAtomic');

  const full = await fetchFullOrdersOp(ctx, shop.id, orderId);
  return { order: full[0], approvalCreated };
}

export async function recordOrderPaymentsOp(
  ctx: DatabaseContext,
  params: {
    shop: BarbershopEntity;
    orderId: number;
    userId: number | null;
    userName: string;
    role: TeamRole;
    config: FinanceConfig;
    input: {
      payments: Array<{
        method: PaymentMethod;
        amountCents: number;
        tenderedCents?: number;
        installments: number;
        cardBrand?: string | null;
        cardAcquirer?: string | null;
        anticipateCard: boolean;
        giftCardCode?: string | null;
        idempotencyKey?: string;
      }>;
      allowPartial: boolean;
      partialDueDate?: string | null;
      requireFullSettlement?: boolean;
      correlationId?: string;
      anticipateFutureAppointment: boolean;
      anticipationReason?: string;
    };
  },
) {
  const { shop, orderId, userId, userName, config, input } = params;
  const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE);

  if (ctx.provider === 'postgres') {
    const outcome = await db.transaction(async (tx) => {
      const [order] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.barbershopId, shop.id)))
        .for('update')
        .limit(1);
      if (!order) throw new ErpOperationError(404, 'Comanda não encontrada.');
      if (order.status === 'canceled' || order.status === 'refunded') {
        throw new ErpOperationError(409, 'Não é possível receber em comanda cancelada/estornada.');
      }
      if (order.balanceCents <= 0 && order.totalCents > 0) {
        throw new ErpOperationError(409, 'Esta venda/comanda já foi totalmente quitada.');
      }

      const [openReg] = await tx
        .select()
        .from(cashRegisters)
        .where(and(eq(cashRegisters.barbershopId, shop.id), eq(cashRegisters.status, 'open')))
        .limit(1);

      const mustSettleFull = input.requireFullSettlement ?? (order.type === 'pos' && !input.allowPartial);

      let totalAppliedCents = 0;
      const normalizedLines: Array<{
        raw: (typeof input.payments)[number];
        appliedCents: number;
        tenderedCents: number;
        changeCents: number;
      }> = [];

      for (const p of input.payments) {
        if (!config.enabledPaymentMethods[p.method]) {
          throw new ErpOperationError(400, `Forma de pagamento desativada nas configurações: ${p.method}.`);
        }

        if (p.method === 'cash') {
          const rawTendered = p.tenderedCents ?? 0;
          const targetForLine = input.allowPartial
            ? p.amountCents
            : Math.max(p.amountCents, input.payments.length === 1 && mustSettleFull ? order.balanceCents : p.amountCents);
          const cashCheck = validateCashTender({
            totalDueCents: targetForLine,
            tenderedCents: rawTendered,
            allowPartial: input.allowPartial,
            clientId: order.clientId,
            dueDate: input.partialDueDate,
          });
          if (!cashCheck.ok) {
            throw new ErpOperationError(400, cashCheck.errorMessage || 'Pagamento insuficiente.', {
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
                correlationId: input.correlationId || null,
              },
            });
          }
          const applied = Math.min(cashCheck.appliedPaymentCents, order.balanceCents);
          const change = Math.max(0, rawTendered - applied);
          totalAppliedCents += applied;
          normalizedLines.push({ raw: p, appliedCents: applied, tenderedCents: rawTendered, changeCents: change });
        } else {
          totalAppliedCents += p.amountCents;
          normalizedLines.push({ raw: p, appliedCents: p.amountCents, tenderedCents: 0, changeCents: 0 });
        }
      }

      if (mustSettleFull && totalAppliedCents < order.balanceCents) {
        const missing = order.balanceCents - totalAppliedCents;
        const fmtMissing = `R$ ${(missing / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        const msg = `Pagamento insuficiente. Ainda faltam ${fmtMissing} para concluir esta venda.`;
        throw new ErpOperationError(400, msg, {
          action: 'order.payment_rejected',
          reason: msg,
          afterJson: {
            code: order.code,
            clientName: order.clientName,
            method: input.payments.map((x) => x.method).join(' + '),
            totalCents: order.balanceCents,
            tenderedCents: normalizedLines.reduce((a, x) => a + (x.tenderedCents || x.appliedCents), 0),
            appliedPaymentCents: totalAppliedCents,
            differenceCents: missing,
            status: 'Recusado',
            correlationId: input.correlationId || null,
          },
        });
      }

      const remainingAfterPayment = Math.max(0, order.balanceCents - totalAppliedCents);
      if (input.allowPartial && remainingAfterPayment > 0) {
        if (!order.clientId) {
          throw new ErpOperationError(400, 'Selecione um cliente identificado para autorizar pagamento parcial.');
        }
        if (!input.partialDueDate) {
          throw new ErpOperationError(400, 'Informe a data de vencimento do saldo pendente para pagamento parcial.');
        }
      }

      const prevPaidBefore = order.paidCents;
      const createdPayments: Array<{ method: string }> = [];

      for (const line of normalizedLines) {
        const p = line.raw;
        if (p.idempotencyKey) {
          const [dup] = await tx
            .select()
            .from(orderPayments)
            .where(eq(orderPayments.idempotencyKey, p.idempotencyKey))
            .limit(1);
          if (dup) {
            createdPayments.push({ method: dup.method });
            continue;
          }
        }

        if (p.method === 'store_credit') {
          if (!order.clientId) {
            throw new ErpOperationError(400, 'Vincule um cliente para usar crédito em loja.');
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
            throw new ErpOperationError(409, 'Saldo de crédito em loja insuficiente.');
          }
        }

        if (p.method === 'voucher' && p.giftCardCode?.trim()) {
          const code = p.giftCardCode.trim().toUpperCase();
          const [updatedCard] = await tx
            .update(giftCards)
            .set({ balanceCents: sql`${giftCards.balanceCents} - ${line.appliedCents}` })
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
            throw new ErpOperationError(409, 'Vale-presente inválido ou com saldo insuficiente.');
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
            correlationId: input.correlationId ?? null,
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
            createdByUserId: userId,
          })
          .returning();
        createdPayments.push({ method: savedPay.method });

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
            createdByUserId: userId,
            createdByName: userName,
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
            createdByUserId: userId,
          });
        }
      }

      if (input.allowPartial && remainingAfterPayment > 0 && input.partialDueDate) {
        await tx.insert(financialEntries).values({
          barbershopId: shop.id,
          kind: 'receivable',
          description: `Saldo restante · ${order.code} (${order.clientName})`,
          counterparty: order.clientName,
          amountCents: remainingAfterPayment,
          paidAmountCents: 0,
          competenceDate: order.effectiveDate,
          dueDate: input.partialDueDate,
          paymentMethod: 'pending',
          recurrence: 'once',
          status: input.partialDueDate < todayKey ? 'overdue' : 'pending',
          orderId: order.id,
          appointmentId: order.appointmentId,
          isSystemGenerated: true,
          createdByUserId: userId,
        });
      }

      if (openReg) {
        const allMovs = await tx.select().from(cashMovements).where(eq(cashMovements.cashRegisterId, openReg.id));
        const totals = calculateCashRegisterTotals(allMovs.map(serializePgCashMovement), openReg.openingBalanceCents);
        await tx
          .update(cashRegisters)
          .set({ expectedCashCents: totals.expectedPhysicalCashCents })
          .where(eq(cashRegisters.id, openReg.id));
      }

      const updatedOrder = await recalcOrderTotalsInPgTx(tx, shop.id, orderId);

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
              throw new ErpOperationError(409, `Estoque insuficiente para concluir venda de ${it.descriptionSnapshot}.`);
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
            createdBy: userId,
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
          const payStatus = updatedOrder.status === 'paid' ? 'paid' : updatedOrder.paidCents > 0 ? 'partial' : 'unpaid';
          const canCompleteToday = updatedOrder.status === 'paid' && appt.date <= todayKey;
          const anticipationAllowed =
            updatedOrder.status === 'paid' &&
            appt.date > todayKey &&
            input.anticipateFutureAppointment &&
            (input.anticipationReason?.trim().length ?? 0) >= 5;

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
                anticipatedByUserId: anticipationAllowed ? userId : appt.anticipatedByUserId,
                anticipationReason: anticipationAllowed ? input.anticipationReason!.trim() : appt.anticipationReason,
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

      return { createdPayments, normalizedLines };
    });

    const full = await fetchFullOrdersOp(ctx, shop.id, orderId);
    return { order: full[0], createdPayments: outcome.createdPayments, normalizedLines: outcome.normalizedLines };
  }

  // Firestore path
  const driver = ctx.firestoreDriver ?? getHomologFirestoreDriver();
  const outcome = await driver.runTransaction(async (tx) => {
    const orderRef = driver.doc(`barbershops/${shop.id}/orders/${orderId}`);
    const openRegQuery = driver.collection(`barbershops/${shop.id}/cashRegisters`).where('status', '==', 'open').limit(1);
    const seqRef = driver.doc('systemSettings/sequences');

    const [orderSnap, openRegSnap, seqSnap] = await Promise.all([
      tx.get(orderRef),
      tx.getQuery(openRegQuery),
      tx.get(seqRef),
    ]);
    if (!orderSnap.exists) throw new ErpOperationError(404, 'Comanda não encontrada.');
    const ord = orderSnap.data()!;
    const status = String(ord['status']) as OrderRecord['status'];
    if (status === 'canceled' || status === 'refunded') {
      throw new ErpOperationError(409, 'Não é possível receber em comanda cancelada/estornada.');
    }

    const orderBalance = toIntegerCents(ord['balanceCents'], 0);
    const orderTotal = toIntegerCents(ord['totalCents'], 0);
    const orderPaidBefore = toIntegerCents(ord['paidCents'], 0);
    if (orderBalance <= 0 && orderTotal > 0) {
      throw new ErpOperationError(409, 'Esta venda/comanda já foi totalmente quitada.');
    }

    const orderClientId = ord['clientId'] != null ? Number(ord['clientId']) : null;
    const orderCode = String(ord['code'] ?? '');
    const orderClientName = String(ord['clientName'] ?? 'Cliente');
    const orderType = ord['type'] === 'pos' ? 'pos' : 'tab';
    const orderEffDate = String(ord['effectiveDate'] ?? todayKey);
    const orderApptId = ord['appointmentId'] != null ? Number(ord['appointmentId']) : null;

    const mustSettleFull = input.requireFullSettlement ?? (orderType === 'pos' && !input.allowPartial);

    let totalAppliedCents = 0;
    const normalizedLines: Array<{
      raw: (typeof input.payments)[number];
      appliedCents: number;
      tenderedCents: number;
      changeCents: number;
    }> = [];

    for (const p of input.payments) {
      if (!config.enabledPaymentMethods[p.method]) {
        throw new ErpOperationError(400, `Forma de pagamento desativada nas configurações: ${p.method}.`);
      }
      if (p.method === 'cash') {
        const rawTendered = p.tenderedCents ?? 0;
        const targetForLine = input.allowPartial
          ? p.amountCents
          : Math.max(p.amountCents, input.payments.length === 1 && mustSettleFull ? orderBalance : p.amountCents);
        const cashCheck = validateCashTender({
          totalDueCents: targetForLine,
          tenderedCents: rawTendered,
          allowPartial: input.allowPartial,
          clientId: orderClientId,
          dueDate: input.partialDueDate,
        });
        if (!cashCheck.ok) {
          throw new ErpOperationError(400, cashCheck.errorMessage || 'Pagamento insuficiente.', {
            action: 'order.payment_rejected',
            reason: cashCheck.errorMessage || 'Pagamento em dinheiro insuficiente.',
            afterJson: {
              code: orderCode,
              clientName: orderClientName,
              method: 'Dinheiro',
              totalCents: orderBalance,
              tenderedCents: rawTendered,
              appliedPaymentCents: 0,
              differenceCents: Math.max(0, targetForLine - rawTendered),
              status: 'Recusado',
              correlationId: input.correlationId || null,
            },
          });
        }
        const applied = Math.min(cashCheck.appliedPaymentCents, orderBalance);
        const change = Math.max(0, rawTendered - applied);
        totalAppliedCents += applied;
        normalizedLines.push({ raw: p, appliedCents: applied, tenderedCents: rawTendered, changeCents: change });
      } else {
        totalAppliedCents += p.amountCents;
        normalizedLines.push({ raw: p, appliedCents: p.amountCents, tenderedCents: 0, changeCents: 0 });
      }
    }

    if (mustSettleFull && totalAppliedCents < orderBalance) {
      const missing = orderBalance - totalAppliedCents;
      const fmtMissing = `R$ ${(missing / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      const msg = `Pagamento insuficiente. Ainda faltam ${fmtMissing} para concluir esta venda.`;
      throw new ErpOperationError(400, msg, {
        action: 'order.payment_rejected',
        reason: msg,
        afterJson: {
          code: orderCode,
          clientName: orderClientName,
          method: input.payments.map((x) => x.method).join(' + '),
          totalCents: orderBalance,
          tenderedCents: normalizedLines.reduce((a, x) => a + (x.tenderedCents || x.appliedCents), 0),
          appliedPaymentCents: totalAppliedCents,
          differenceCents: missing,
          status: 'Recusado',
          correlationId: input.correlationId || null,
        },
      });
    }

    const remainingAfterPayment = Math.max(0, orderBalance - totalAppliedCents);
    if (input.allowPartial && remainingAfterPayment > 0) {
      if (!orderClientId) {
        throw new ErpOperationError(400, 'Selecione um cliente identificado para autorizar pagamento parcial.');
      }
      if (!input.partialDueDate) {
        throw new ErpOperationError(400, 'Informe a data de vencimento do saldo pendente para pagamento parcial.');
      }
    }

    const openRegDoc = !openRegSnap.empty ? openRegSnap.docs[0] : null;
    const openRegId = openRegDoc ? Number(openRegDoc.data()!['id'] ?? openRegDoc.id) : null;
    const existingMovsSnap = openRegId
      ? await tx.getQuery(
          driver.collection(`barbershops/${shop.id}/cashMovements`).where('cashRegisterId', '==', openRegId),
        )
      : null;

    // Pre-read client, gift cards, products, appointment
    const needClient =
      orderClientId && normalizedLines.some((l) => l.raw.method === 'store_credit');
    const clientSnap = needClient && orderClientId
      ? await tx.get(driver.doc(`barbershops/${shop.id}/clients/${orderClientId}`))
      : null;

    const giftCardByCode = new Map<string, { ref: ReturnType<typeof driver.doc>; data: Record<string, unknown> }>();
    for (const l of normalizedLines) {
      if (l.raw.method === 'voucher' && l.raw.giftCardCode?.trim()) {
        const code = l.raw.giftCardCode.trim().toUpperCase();
        if (!giftCardByCode.has(code)) {
          const gcSnap = await tx.getQuery(
            driver.collection(`barbershops/${shop.id}/giftCards`).where('code', '==', code).limit(1),
          );
          if (!gcSnap.empty) {
            const gDoc = gcSnap.docs[0];
            giftCardByCode.set(code, {
              ref: driver.doc(`barbershops/${shop.id}/giftCards/${gDoc.id}`),
              data: gDoc.data()!,
            });
          }
        }
      }
    }

    const orderItemsArr = Array.isArray(ord['items']) ? (ord['items'] as OrderItemRecord[]) : [];
    const prodSnaps = new Map<number, { ref: ReturnType<typeof driver.doc>; data: Record<string, unknown> }>();
    if (orderPaidBefore === 0 && totalAppliedCents > 0) {
      for (const it of orderItemsArr) {
        if (it.itemType === 'product' && it.productId && !prodSnaps.has(it.productId)) {
          const pRef = driver.doc(`barbershops/${shop.id}/products/${it.productId}`);
          const pSnap = await tx.get(pRef);
          if (pSnap.exists) prodSnaps.set(it.productId, { ref: pRef, data: pSnap.data()! });
        }
      }
    }

    const apptSnap = orderApptId
      ? await tx.get(driver.doc(`barbershops/${shop.id}/appointments/${orderApptId}`))
      : null;

    const seq = seqSnap.exists ? { ...(seqSnap.data() || {}) } : {};
    const nextSeq = (k: string) => {
      const v = Number(seq[k] ?? 0) + 1;
      seq[k] = v;
      return v;
    };
    const now = new Date();
    const prevPayments = Array.isArray(ord['payments']) ? ([...(ord['payments'] as OrderPaymentRecord[])]) : [];
    const newPayments: OrderPaymentRecord[] = [];
    const createdPayments: Array<{ method: string }> = [];
    const newCashMovs: ReturnType<typeof mapFsCashMovement>[] = [];

    let clientCreditBalance = clientSnap && clientSnap.exists ? toIntegerCents(clientSnap.data()!['creditBalanceCents'], 0) : 0;

    for (const line of normalizedLines) {
      const p = line.raw;
      if (p.idempotencyKey) {
        const dupSnap = await tx.getQuery(
          driver.collection(`barbershops/${shop.id}/payments`).where('idempotencyKey', '==', p.idempotencyKey).limit(1),
        );
        if (!dupSnap.empty) {
          createdPayments.push({ method: String(dupSnap.docs[0].data()!['method']) });
          continue;
        }
      }

      if (p.method === 'store_credit') {
        if (!orderClientId || !clientSnap || !clientSnap.exists) {
          throw new ErpOperationError(400, 'Vincule um cliente para usar crédito em loja.');
        }
        if (clientCreditBalance < line.appliedCents) {
          throw new ErpOperationError(409, 'Saldo de crédito em loja insuficiente.');
        }
        clientCreditBalance -= line.appliedCents;
        tx.update(driver.doc(`barbershops/${shop.id}/clients/${orderClientId}`), {
          creditBalanceCents: clientCreditBalance,
          updatedAt: now,
        });
      }

      if (p.method === 'voucher' && p.giftCardCode?.trim()) {
        const code = p.giftCardCode.trim().toUpperCase();
        const card = giftCardByCode.get(code);
        const curBal = card ? toIntegerCents(card.data['balanceCents'], 0) : 0;
        if (!card || card.data['status'] !== 'active' || curBal < line.appliedCents) {
          throw new ErpOperationError(409, 'Vale-presente inválido ou com saldo insuficiente.');
        }
        const nextBal = curBal - line.appliedCents;
        card.data['balanceCents'] = nextBal;
        tx.update(card.ref, { balanceCents: nextBal });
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

      const payId = nextSeq('orderPayments');
      const payObj: OrderPaymentRecord = {
        id: payId,
        orderId,
        cashRegisterId: openRegId,
        method: p.method,
        amountCents: line.appliedCents,
        appliedPaymentCents: line.appliedCents,
        tenderedCents: p.method === 'cash' ? line.tenderedCents : 0,
        changeCents: p.method === 'cash' ? line.changeCents : 0,
        refundedCents: 0,
        correlationId: input.correlationId ?? null,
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
        refundReason: null,
        paidAt: now.toISOString(),
      };
      newPayments.push(payObj);
      createdPayments.push({ method: p.method });

      tx.create(
        driver.doc(`barbershops/${shop.id}/payments/${payId}`),
        stripUndefinedFields({
          ...payObj,
          barbershopId: shop.id,
          idempotencyKey: p.idempotencyKey ?? null,
          createdByUserId: userId,
          paidAt: now,
        }),
      );

      if (openRegId) {
        const movId = nextSeq('cashMovements');
        const movDoc = {
          id: movId,
          legacyId: movId,
          barbershopId: shop.id,
          cashRegisterId: openRegId,
          type: 'sale_in',
          method: p.method,
          amountCents: line.appliedCents,
          netAmountCents: settle.netAmountCents,
          feeCents: settle.feeCents,
          settled: settle.settlementStatus === 'settled',
          reason: `Recebimento ${orderCode}`,
          originOrDest: orderClientName,
          referenceType: 'order_payment',
          referenceId: String(payId),
          createdByUserId: userId,
          createdByName: userName,
          createdAt: now,
        };
        tx.create(driver.doc(`barbershops/${shop.id}/cashMovements/${movId}`), movDoc);
        newCashMovs.push(mapFsCashMovement(String(movId), shop.id, movDoc));
      }

      if (p.method === 'pending' || settle.settlementStatus === 'pending') {
        const entryId = nextSeq('financialEntries');
        tx.create(
          driver.doc(`barbershops/${shop.id}/financialEntries/${entryId}`),
          stripUndefinedFields({
            id: entryId,
            legacyId: entryId,
            barbershopId: shop.id,
            kind: 'receivable',
            categoryId: null,
            description:
              p.method === 'pending'
                ? `Conta em aberto · ${orderCode} (${orderClientName})`
                : `Recebimento cartão (${p.installments}x) · ${orderCode}`,
            counterparty: p.method === 'pending' ? orderClientName : (p.cardAcquirer || 'Adquirente'),
            amountCents: settle.netAmountCents,
            paidAmountCents: 0,
            interestCents: 0,
            fineCents: 0,
            discountCents: 0,
            competenceDate: orderEffDate,
            dueDate: settle.expectedSettlementDate,
            paidDate: null,
            paymentMethod: p.method,
            recurrence: 'once',
            recurrenceSeq: 1,
            status: 'pending',
            orderId,
            appointmentId: orderApptId,
            cashRegisterId: null,
            isSystemGenerated: true,
            createdByUserId: userId,
            createdAt: now,
            updatedAt: now,
          }),
        );
      }
    }

    if (input.allowPartial && remainingAfterPayment > 0 && input.partialDueDate) {
      const entryId = nextSeq('financialEntries');
      tx.create(
        driver.doc(`barbershops/${shop.id}/financialEntries/${entryId}`),
        stripUndefinedFields({
          id: entryId,
          legacyId: entryId,
          barbershopId: shop.id,
          kind: 'receivable',
          categoryId: null,
          description: `Saldo restante · ${orderCode} (${orderClientName})`,
          counterparty: orderClientName,
          amountCents: remainingAfterPayment,
          paidAmountCents: 0,
          interestCents: 0,
          fineCents: 0,
          discountCents: 0,
          competenceDate: orderEffDate,
          dueDate: input.partialDueDate,
          paidDate: null,
          paymentMethod: 'pending',
          recurrence: 'once',
          recurrenceSeq: 1,
          status: input.partialDueDate < todayKey ? 'overdue' : 'pending',
          orderId,
          appointmentId: orderApptId,
          cashRegisterId: null,
          isSystemGenerated: true,
          createdByUserId: userId,
          createdAt: now,
          updatedAt: now,
        }),
      );
    }

    if (openRegDoc && openRegId && existingMovsSnap) {
      const existingMovs = existingMovsSnap.docs.map((d) => mapFsCashMovement(d.id, shop.id, d.data()!));
      const openingBal = toIntegerCents(openRegDoc.data()!['openingBalanceCents'], 0);
      const totals = calculateCashRegisterTotals([...existingMovs, ...newCashMovs], openingBal);
      tx.update(driver.doc(`barbershops/${shop.id}/cashRegisters/${openRegId}`), {
        expectedCashCents: totals.expectedPhysicalCashCents,
      });
    }

    const allPayments = [...prevPayments, ...newPayments];
    const summary = recalcOrderSummaryPure({
      items: orderItemsArr,
      payments: allPayments,
      status,
      discountCents: toIntegerCents(ord['discountCents'], 0),
      surchargeCents: toIntegerCents(ord['surchargeCents'], 0),
      tipCents: toIntegerCents(ord['tipCents'], 0),
      taxCents: toIntegerCents(ord['taxCents'], 0),
      paidAt: ord['paidAt'] ? toDate(ord['paidAt']).toISOString() : null,
    });

    if (orderPaidBefore === 0 && summary.paidCents > 0) {
      for (const it of orderItemsArr) {
        if (it.itemType !== 'product' || !it.productId) continue;
        const pEntry = prodSnaps.get(it.productId);
        if (!pEntry) continue;
        const curQty = Number(pEntry.data['stockQuantity'] ?? 0);
        if (!config.allowNegativeStock && curQty < it.quantity) {
          throw new ErpOperationError(409, `Estoque insuficiente para concluir venda de ${it.descriptionSnapshot}.`);
        }
        const nextQty = curQty - it.quantity;
        pEntry.data['stockQuantity'] = nextQty;
        tx.update(pEntry.ref, { stockQuantity: nextQty });
        const smId = nextSeq('stockMovements');
        tx.create(driver.doc(`barbershops/${shop.id}/stockMovements/${smId}`), {
          id: smId,
          legacyId: smId,
          barbershopId: shop.id,
          productId: it.productId,
          type: 'out',
          quantity: it.quantity,
          reason: `Venda ${orderCode}`,
          createdBy: userId,
          createdAt: now,
        });
      }
    }

    if (orderApptId && apptSnap && apptSnap.exists) {
      const appt = apptSnap.data()!;
      const apptDate = String(appt['date'] ?? todayKey);
      const payStatus = summary.status === 'paid' ? 'paid' : summary.paidCents > 0 ? 'partial' : 'unpaid';
      const canCompleteToday = summary.status === 'paid' && apptDate <= todayKey;
      const anticipationAllowed =
        summary.status === 'paid' &&
        apptDate > todayKey &&
        input.anticipateFutureAppointment &&
        (input.anticipationReason?.trim().length ?? 0) >= 5;

      const apptRef = driver.doc(`barbershops/${shop.id}/appointments/${orderApptId}`);
      if (canCompleteToday || anticipationAllowed) {
        const zParts = getZonedDateParts(new Date(), DEFAULT_TIMEZONE);
        tx.update(
          apptRef,
          stripUndefinedFields({
            paymentStatus: payStatus,
            status: 'completed',
            effectiveDate: anticipationAllowed ? todayKey : (appt['effectiveDate'] as string | null) || apptDate,
            effectiveStartMinutes: anticipationAllowed
              ? zParts.minutes
              : (appt['effectiveStartMinutes'] as number | null) ?? Number(appt['startMinutes']),
            originalDate: anticipationAllowed ? (appt['originalDate'] as string | null) || apptDate : (appt['originalDate'] as string | null) ?? null,
            originalStartMinutes: anticipationAllowed
              ? (appt['originalStartMinutes'] as number | null) ?? Number(appt['startMinutes'])
              : (appt['originalStartMinutes'] as number | null) ?? null,
            effectiveCompletedAt: now,
            anticipatedByUserId: anticipationAllowed ? userId : (appt['anticipatedByUserId'] as number | null) ?? null,
            anticipationReason: anticipationAllowed
              ? input.anticipationReason!.trim()
              : (appt['anticipationReason'] as string | null) ?? null,
            updatedAt: now,
          }),
        );
      } else {
        tx.update(apptRef, { paymentStatus: payStatus, updatedAt: now });
      }
    }

    tx.set(seqRef, { ...seq, updatedAt: now }, { merge: true });
    tx.update(
      orderRef,
      stripUndefinedFields({
        payments: allPayments,
        subtotalCents: summary.subtotalCents,
        totalCents: summary.totalCents,
        paidCents: summary.paidCents,
        balanceCents: summary.balanceCents,
        status: summary.status,
        paidAt: summary.paidAt ? new Date(summary.paidAt) : null,
        updatedAt: now,
      }),
    );

    return { createdPayments, normalizedLines };
  }, 'orders.paymentAtomic');

  const full = await fetchFullOrdersOp(ctx, shop.id, orderId);
  return { order: full[0], createdPayments: outcome.createdPayments, normalizedLines: outcome.normalizedLines };
}

export async function cancelOrderOp(
  ctx: DatabaseContext,
  params: {
    barbershopId: number;
    orderId: number;
    reason: string;
  },
): Promise<OrderRecord> {
  if (ctx.provider === 'postgres') {
    await db.transaction(async (tx) => {
      const [order] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, params.orderId), eq(orders.barbershopId, params.barbershopId)))
        .limit(1);
      if (!order) throw new ErpOperationError(404, 'Comanda não encontrada.');
      if (order.paidCents > 0) {
        throw new ErpOperationError(409, 'Comanda com pagamentos registrados deve ser estornada, não cancelada.');
      }
      await tx
        .update(orders)
        .set({ status: 'canceled', balanceCents: 0, cancelReason: params.reason, updatedAt: new Date() })
        .where(eq(orders.id, params.orderId));
    });
    const full = await fetchFullOrdersOp(ctx, params.barbershopId, params.orderId);
    return full[0];
  }

  const driver = ctx.firestoreDriver ?? getHomologFirestoreDriver();
  await driver.runTransaction(async (tx) => {
    const orderRef = driver.doc(`barbershops/${params.barbershopId}/orders/${params.orderId}`);
    const snap = await tx.get(orderRef);
    if (!snap.exists) throw new ErpOperationError(404, 'Comanda não encontrada.');
    const ord = snap.data()!;
    if (toIntegerCents(ord['paidCents'], 0) > 0) {
      throw new ErpOperationError(409, 'Comanda com pagamentos registrados deve ser estornada, não cancelada.');
    }
    tx.update(orderRef, {
      status: 'canceled',
      balanceCents: 0,
      cancelReason: params.reason,
      updatedAt: new Date(),
    });
  }, 'orders.cancelAtomic');
  const full = await fetchFullOrdersOp(ctx, params.barbershopId, params.orderId);
  return full[0];
}

export async function refundOrderOp(
  ctx: DatabaseContext,
  params: {
    barbershopId: number;
    orderId: number;
    userId: number | null;
    userName: string;
    input: {
      reason: string;
      refundType: 'full_return' | 'payment_only' | 'partial_return';
      resaleCondition: boolean;
      returnToStoreCredit: boolean;
      refundAmountCents?: number;
      paymentIds?: number[];
      itemReturns?: Array<{ orderItemId: number; quantity: number }>;
    };
  },
) {
  const { barbershopId, orderId, userId, userName, input: d } = params;

  if (ctx.provider === 'postgres') {
    const refundSummary = await db.transaction(async (tx) => {
      const [order] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.barbershopId, barbershopId)))
        .for('update')
        .limit(1);
      if (!order) throw new ErpOperationError(404, 'Comanda não encontrada.');
      if (order.status === 'refunded') {
        throw new ErpOperationError(409, 'Esta comanda já foi estornada integralmente.');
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
        .where(and(eq(cashRegisters.barbershopId, barbershopId), eq(cashRegisters.status, 'open')))
        .limit(1);

      let refundedNow = 0;

      if (d.refundType === 'full_return') {
        for (const p of activePays) {
          const remainingPay = Math.max(0, (p.appliedPaymentCents || p.amountCents) - (p.refundedCents || 0));
          await tx
            .update(orderPayments)
            .set({ status: 'refunded', refundedCents: p.appliedPaymentCents || p.amountCents, refundReason: d.reason })
            .where(eq(orderPayments.id, p.id));
          refundedNow += remainingPay;

          if (openReg && !d.returnToStoreCredit && remainingPay > 0) {
            const netRatio = p.amountCents > 0 ? p.netAmountCents / p.amountCents : 1;
            await tx.insert(cashMovements).values({
              barbershopId,
              cashRegisterId: openReg.id,
              type: 'refund',
              method: p.method as PaymentMethod,
              amountCents: -remainingPay,
              netAmountCents: -roundCents(remainingPay * netRatio),
              feeCents: 0,
              settled: true,
              reason: `Estorno ${order.code}: ${d.reason}`,
              originOrDest: order.clientName,
              referenceType: 'order_refund',
              referenceId: String(p.id),
              createdByUserId: userId,
              createdByName: userName,
            });
          }
        }

        const items = await tx
          .select()
          .from(orderItems)
          .where(and(eq(orderItems.orderId, orderId), eq(orderItems.itemType, 'product')));
        for (const it of items) {
          const alreadyRestocked = it.restockedQuantity || 0;
          const toRestock = d.resaleCondition ? Math.max(0, it.quantity - alreadyRestocked) : 0;
          await tx
            .update(orderItems)
            .set({ returnedQuantity: it.quantity, restockedQuantity: alreadyRestocked + toRestock })
            .where(eq(orderItems.id, it.id));
          if (toRestock > 0 && it.productId && order.paidCents > 0) {
            await tx
              .update(products)
              .set({ stockQuantity: sql`${products.stockQuantity} + ${toRestock}` })
              .where(and(eq(products.id, it.productId), eq(products.barbershopId, barbershopId)));
            await tx.insert(stockMovements).values({
              barbershopId,
              productId: it.productId,
              type: 'in',
              quantity: toRestock,
              reason: `Devolução para revenda (${order.code})`,
              createdBy: userId,
            });
          }
        }

        await tx
          .update(financialEntries)
          .set({ status: 'canceled' })
          .where(
            and(
              eq(financialEntries.barbershopId, barbershopId),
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
            cancelReason: d.reason,
            updatedAt: new Date(),
          })
          .where(eq(orders.id, orderId));

        if (order.appointmentId) {
          await tx
            .update(appointments)
            .set({ paymentStatus: 'refunded', updatedAt: new Date() })
            .where(and(eq(appointments.id, order.appointmentId), eq(appointments.barbershopId, barbershopId)));
        }
      } else if (d.refundType === 'payment_only') {
        const targetPays =
          d.paymentIds && d.paymentIds.length > 0
            ? activePays.filter((p) => d.paymentIds!.includes(p.id))
            : activePays;
        if (targetPays.length === 0) {
          throw new ErpOperationError(400, 'Nenhum pagamento ativo selecionado para estorno.');
        }
        for (const p of targetPays) {
          const remainingPay = Math.max(0, (p.appliedPaymentCents || p.amountCents) - (p.refundedCents || 0));
          await tx
            .update(orderPayments)
            .set({ status: 'refunded', refundedCents: p.appliedPaymentCents || p.amountCents, refundReason: d.reason })
            .where(eq(orderPayments.id, p.id));
          refundedNow += remainingPay;

          if (openReg && !d.returnToStoreCredit && remainingPay > 0) {
            await tx.insert(cashMovements).values({
              barbershopId,
              cashRegisterId: openReg.id,
              type: 'refund',
              method: p.method as PaymentMethod,
              amountCents: -remainingPay,
              netAmountCents: -remainingPay,
              feeCents: 0,
              settled: true,
              reason: `Estorno pagamento ${order.code}: ${d.reason}`,
              originOrDest: order.clientName,
              referenceType: 'order_refund',
              referenceId: String(p.id),
              createdByUserId: userId,
              createdByName: userName,
            });
          }
        }
        await tx
          .update(orders)
          .set({ refundedCents: (order.refundedCents || 0) + refundedNow })
          .where(eq(orders.id, orderId));
        const updatedOrd = await recalcOrderTotalsInPgTx(tx, barbershopId, orderId);
        if (order.appointmentId && updatedOrd) {
          const paySt = updatedOrd.paidCents > 0 ? 'partial' : 'unpaid';
          await tx
            .update(appointments)
            .set({ paymentStatus: paySt, updatedAt: new Date() })
            .where(and(eq(appointments.id, order.appointmentId), eq(appointments.barbershopId, barbershopId)));
        }
      } else {
        const items = await tx
          .select()
          .from(orderItems)
          .where(and(eq(orderItems.orderId, orderId), eq(orderItems.barbershopId, barbershopId)));
        let partialValueToRefund = d.refundAmountCents ?? 0;

        if (d.itemReturns && d.itemReturns.length > 0) {
          let computedFromItems = 0;
          for (const ret of d.itemReturns) {
            const it = items.find((x) => x.id === ret.orderItemId);
            if (!it) continue;
            const availableReturn = Math.max(0, it.quantity - (it.returnedQuantity || 0));
            const qtyToReturn = Math.min(availableReturn, ret.quantity);
            if (qtyToReturn <= 0) continue;
            const unitNet = it.quantity > 0 ? it.totalCents / it.quantity : 0;
            computedFromItems += roundCents(unitNet * qtyToReturn);

            const alreadyRestocked = it.restockedQuantity || 0;
            const toRestock =
              d.resaleCondition && it.itemType === 'product'
                ? Math.min(qtyToReturn, Math.max(0, it.quantity - alreadyRestocked))
                : 0;
            await tx
              .update(orderItems)
              .set({ returnedQuantity: (it.returnedQuantity || 0) + qtyToReturn, restockedQuantity: alreadyRestocked + toRestock })
              .where(eq(orderItems.id, it.id));

            if (toRestock > 0 && it.productId && order.paidCents > 0) {
              await tx
                .update(products)
                .set({ stockQuantity: sql`${products.stockQuantity} + ${toRestock}` })
                .where(and(eq(products.id, it.productId), eq(products.barbershopId, barbershopId)));
              await tx.insert(stockMovements).values({
                barbershopId,
                productId: it.productId,
                type: 'in',
                quantity: toRestock,
                reason: `Devolução parcial (${order.code})`,
                createdBy: userId,
              });
            }
          }
          if (!d.refundAmountCents) partialValueToRefund = computedFromItems;
        }

        if (partialValueToRefund <= 0) {
          throw new ErpOperationError(400, 'Informe os itens ou valor válido para devolução parcial.');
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
            .set({ refundedCents: (p.refundedCents || 0) + take, status: fullPayRefunded ? 'refunded' : 'active', refundReason: d.reason })
            .where(eq(orderPayments.id, p.id));
          remainingToRefund -= take;
          refundedNow += take;

          if (openReg && !d.returnToStoreCredit) {
            await tx.insert(cashMovements).values({
              barbershopId,
              cashRegisterId: openReg.id,
              type: 'refund',
              method: p.method as PaymentMethod,
              amountCents: -take,
              netAmountCents: -take,
              feeCents: 0,
              settled: true,
              reason: `Estorno parcial ${order.code}: ${d.reason}`,
              originOrDest: order.clientName,
              referenceType: 'order_refund',
              referenceId: String(p.id),
              createdByUserId: userId,
              createdByName: userName,
            });
          }
        }

        await tx
          .update(orders)
          .set({ refundedCents: (order.refundedCents || 0) + refundedNow })
          .where(eq(orders.id, orderId));
        await recalcOrderTotalsInPgTx(tx, barbershopId, orderId);
      }

      if (d.returnToStoreCredit && order.clientId && refundedNow > 0) {
        await tx
          .update(clients)
          .set({ creditBalanceCents: sql`${clients.creditBalanceCents} + ${refundedNow}`, updatedAt: new Date() })
          .where(and(eq(clients.id, order.clientId), eq(clients.barbershopId, barbershopId)));
      }

      if (openReg) {
        const allMovs = await tx.select().from(cashMovements).where(eq(cashMovements.cashRegisterId, openReg.id));
        const totals = calculateCashRegisterTotals(allMovs.map(serializePgCashMovement), openReg.openingBalanceCents);
        await tx
          .update(cashRegisters)
          .set({ expectedCashCents: totals.expectedPhysicalCashCents })
          .where(eq(cashRegisters.id, openReg.id));
      }

      return { beforeState, refundedNow, refundType: d.refundType, code: order.code, clientName: order.clientName };
    });

    const full = await fetchFullOrdersOp(ctx, barbershopId, orderId);
    return { order: full[0], refundSummary };
  }

  // Firestore path
  const driver = ctx.firestoreDriver ?? getHomologFirestoreDriver();
  const refundSummary = await driver.runTransaction(async (tx) => {
    const orderRef = driver.doc(`barbershops/${barbershopId}/orders/${orderId}`);
    const openRegQuery = driver.collection(`barbershops/${barbershopId}/cashRegisters`).where('status', '==', 'open').limit(1);
    const seqRef = driver.doc('systemSettings/sequences');
    const [orderSnap, openRegSnap, seqSnap] = await Promise.all([
      tx.get(orderRef),
      tx.getQuery(openRegQuery),
      tx.get(seqRef),
    ]);
    if (!orderSnap.exists) throw new ErpOperationError(404, 'Comanda não encontrada.');
    const ord = orderSnap.data()!;
    const status = String(ord['status']) as OrderRecord['status'];
    if (status === 'refunded') throw new ErpOperationError(409, 'Esta comanda já foi estornada integralmente.');

    const beforeState = {
      status,
      totalCents: toIntegerCents(ord['totalCents'], 0),
      paidCents: toIntegerCents(ord['paidCents'], 0),
      refundedCents: toIntegerCents(ord['refundedCents'], 0),
      balanceCents: toIntegerCents(ord['balanceCents'], 0),
    };
    const orderCode = String(ord['code'] ?? '');
    const orderClientName = String(ord['clientName'] ?? 'Cliente');
    const orderClientId = ord['clientId'] != null ? Number(ord['clientId']) : null;
    const orderApptId = ord['appointmentId'] != null ? Number(ord['appointmentId']) : null;
    const orderPaidBefore = toIntegerCents(ord['paidCents'], 0);
    const orderRefundedBefore = toIntegerCents(ord['refundedCents'], 0);

    const items = Array.isArray(ord['items']) ? (ord['items'] as OrderItemRecord[]).map((x) => ({ ...x })) : [];
    const payments = Array.isArray(ord['payments']) ? (ord['payments'] as OrderPaymentRecord[]).map((x) => ({ ...x })) : [];
    const activePays = payments.filter((p) => p.status === 'active');

    const openRegDoc = !openRegSnap.empty ? openRegSnap.docs[0] : null;
    const openRegId = openRegDoc ? Number(openRegDoc.data()!['id'] ?? openRegDoc.id) : null;
    const existingMovsSnap = openRegId
      ? await tx.getQuery(
          driver.collection(`barbershops/${barbershopId}/cashMovements`).where('cashRegisterId', '==', openRegId),
        )
      : null;

    // Pre-read financialEntries & products & client if needed
    const sysEntriesSnap =
      d.refundType === 'full_return'
        ? await tx.getQuery(
            driver.collection(`barbershops/${barbershopId}/financialEntries`).where('orderId', '==', orderId),
          )
        : null;
    const clientSnap =
      d.returnToStoreCredit && orderClientId
        ? await tx.get(driver.doc(`barbershops/${barbershopId}/clients/${orderClientId}`))
        : null;

    const prodMap = new Map<number, { ref: ReturnType<typeof driver.doc>; data: Record<string, unknown> }>();
    for (const it of items) {
      if (it.itemType === 'product' && it.productId && !prodMap.has(it.productId)) {
        const ref = driver.doc(`barbershops/${barbershopId}/products/${it.productId}`);
        const pSnap = await tx.get(ref);
        if (pSnap.exists) prodMap.set(it.productId, { ref, data: pSnap.data()! });
      }
    }

    const seq = seqSnap.exists ? { ...(seqSnap.data() || {}) } : {};
    const nextSeq = (k: string) => {
      const v = Number(seq[k] ?? 0) + 1;
      seq[k] = v;
      return v;
    };
    const now = new Date();
    const newCashMovs: ReturnType<typeof mapFsCashMovement>[] = [];
    let refundedNow = 0;

    if (d.refundType === 'full_return') {
      for (const p of activePays) {
        const remainingPay = Math.max(0, (p.appliedPaymentCents || p.amountCents) - (p.refundedCents || 0));
        p.status = 'refunded';
        p.refundedCents = p.appliedPaymentCents || p.amountCents;
        p.refundReason = d.reason;
        refundedNow += remainingPay;
        tx.update(driver.doc(`barbershops/${barbershopId}/payments/${p.id}`), {
          status: 'refunded',
          refundedCents: p.refundedCents,
          refundReason: d.reason,
        });

        if (openRegId && !d.returnToStoreCredit && remainingPay > 0) {
          const netRatio = p.amountCents > 0 ? p.netAmountCents / p.amountCents : 1;
          const movId = nextSeq('cashMovements');
          const movDoc = {
            id: movId,
            legacyId: movId,
            barbershopId,
            cashRegisterId: openRegId,
            type: 'refund',
            method: p.method,
            amountCents: -remainingPay,
            netAmountCents: -roundCents(remainingPay * netRatio),
            feeCents: 0,
            settled: true,
            reason: `Estorno ${orderCode}: ${d.reason}`,
            originOrDest: orderClientName,
            referenceType: 'order_refund',
            referenceId: String(p.id),
            createdByUserId: userId,
            createdByName: userName,
            createdAt: now,
          };
          tx.create(driver.doc(`barbershops/${barbershopId}/cashMovements/${movId}`), movDoc);
          newCashMovs.push(mapFsCashMovement(String(movId), barbershopId, movDoc));
        }
      }

      for (const it of items) {
        if (it.itemType !== 'product') continue;
        const alreadyRestocked = it.restockedQuantity || 0;
        const toRestock = d.resaleCondition ? Math.max(0, it.quantity - alreadyRestocked) : 0;
        it.returnedQuantity = it.quantity;
        it.restockedQuantity = alreadyRestocked + toRestock;
        if (toRestock > 0 && it.productId && orderPaidBefore > 0) {
          const pe = prodMap.get(it.productId);
          if (pe) {
            const nextQty = Number(pe.data['stockQuantity'] ?? 0) + toRestock;
            pe.data['stockQuantity'] = nextQty;
            tx.update(pe.ref, { stockQuantity: nextQty });
          }
          const smId = nextSeq('stockMovements');
          tx.create(driver.doc(`barbershops/${barbershopId}/stockMovements/${smId}`), {
            id: smId,
            legacyId: smId,
            barbershopId,
            productId: it.productId,
            type: 'in',
            quantity: toRestock,
            reason: `Devolução para revenda (${orderCode})`,
            createdBy: userId,
            createdAt: now,
          });
        }
      }

      if (sysEntriesSnap) {
        for (const eDoc of sysEntriesSnap.docs) {
          const ed = eDoc.data()!;
          if (ed['isSystemGenerated'] === true && ['pending', 'partial', 'overdue'].includes(String(ed['status']))) {
            tx.update(driver.doc(`barbershops/${barbershopId}/financialEntries/${eDoc.id}`), {
              status: 'canceled',
              updatedAt: now,
            });
          }
        }
      }

      tx.update(
        orderRef,
        stripUndefinedFields({
          items,
          payments,
          status: 'refunded',
          paidCents: 0,
          refundedCents: orderRefundedBefore + refundedNow,
          balanceCents: 0,
          cancelReason: d.reason,
          updatedAt: now,
        }),
      );

      if (orderApptId) {
        tx.update(driver.doc(`barbershops/${barbershopId}/appointments/${orderApptId}`), {
          paymentStatus: 'refunded',
          updatedAt: now,
        });
      }
    } else if (d.refundType === 'payment_only') {
      const targetPays =
        d.paymentIds && d.paymentIds.length > 0
          ? activePays.filter((p) => d.paymentIds!.includes(p.id))
          : activePays;
      if (targetPays.length === 0) {
        throw new ErpOperationError(400, 'Nenhum pagamento ativo selecionado para estorno.');
      }
      for (const p of targetPays) {
        const remainingPay = Math.max(0, (p.appliedPaymentCents || p.amountCents) - (p.refundedCents || 0));
        p.status = 'refunded';
        p.refundedCents = p.appliedPaymentCents || p.amountCents;
        p.refundReason = d.reason;
        refundedNow += remainingPay;
        tx.update(driver.doc(`barbershops/${barbershopId}/payments/${p.id}`), {
          status: 'refunded',
          refundedCents: p.refundedCents,
          refundReason: d.reason,
        });

        if (openRegId && !d.returnToStoreCredit && remainingPay > 0) {
          const movId = nextSeq('cashMovements');
          const movDoc = {
            id: movId,
            legacyId: movId,
            barbershopId,
            cashRegisterId: openRegId,
            type: 'refund',
            method: p.method,
            amountCents: -remainingPay,
            netAmountCents: -remainingPay,
            feeCents: 0,
            settled: true,
            reason: `Estorno pagamento ${orderCode}: ${d.reason}`,
            originOrDest: orderClientName,
            referenceType: 'order_refund',
            referenceId: String(p.id),
            createdByUserId: userId,
            createdByName: userName,
            createdAt: now,
          };
          tx.create(driver.doc(`barbershops/${barbershopId}/cashMovements/${movId}`), movDoc);
          newCashMovs.push(mapFsCashMovement(String(movId), barbershopId, movDoc));
        }
      }

      const summary = recalcOrderSummaryPure({
        items,
        payments,
        status,
        discountCents: toIntegerCents(ord['discountCents'], 0),
        surchargeCents: toIntegerCents(ord['surchargeCents'], 0),
        tipCents: toIntegerCents(ord['tipCents'], 0),
        taxCents: toIntegerCents(ord['taxCents'], 0),
        paidAt: ord['paidAt'] ? toDate(ord['paidAt']).toISOString() : null,
      });

      tx.update(
        orderRef,
        stripUndefinedFields({
          payments,
          refundedCents: orderRefundedBefore + refundedNow,
          subtotalCents: summary.subtotalCents,
          totalCents: summary.totalCents,
          paidCents: summary.paidCents,
          balanceCents: summary.balanceCents,
          status: summary.status,
          paidAt: summary.paidAt ? new Date(summary.paidAt) : null,
          updatedAt: now,
        }),
      );

      if (orderApptId) {
        const paySt = summary.paidCents > 0 ? 'partial' : 'unpaid';
        tx.update(driver.doc(`barbershops/${barbershopId}/appointments/${orderApptId}`), {
          paymentStatus: paySt,
          updatedAt: now,
        });
      }
    } else {
      let partialValueToRefund = d.refundAmountCents ?? 0;
      if (d.itemReturns && d.itemReturns.length > 0) {
        let computedFromItems = 0;
        for (const ret of d.itemReturns) {
          const it = items.find((x) => x.id === ret.orderItemId);
          if (!it) continue;
          const availableReturn = Math.max(0, it.quantity - (it.returnedQuantity || 0));
          const qtyToReturn = Math.min(availableReturn, ret.quantity);
          if (qtyToReturn <= 0) continue;
          const unitNet = it.quantity > 0 ? it.totalCents / it.quantity : 0;
          computedFromItems += roundCents(unitNet * qtyToReturn);
          const alreadyRestocked = it.restockedQuantity || 0;
          const toRestock =
            d.resaleCondition && it.itemType === 'product'
              ? Math.min(qtyToReturn, Math.max(0, it.quantity - alreadyRestocked))
              : 0;
          it.returnedQuantity = (it.returnedQuantity || 0) + qtyToReturn;
          it.restockedQuantity = alreadyRestocked + toRestock;

          if (toRestock > 0 && it.productId && orderPaidBefore > 0) {
            const pe = prodMap.get(it.productId);
            if (pe) {
              const nextQty = Number(pe.data['stockQuantity'] ?? 0) + toRestock;
              pe.data['stockQuantity'] = nextQty;
              tx.update(pe.ref, { stockQuantity: nextQty });
            }
            const smId = nextSeq('stockMovements');
            tx.create(driver.doc(`barbershops/${barbershopId}/stockMovements/${smId}`), {
              id: smId,
              legacyId: smId,
              barbershopId,
              productId: it.productId,
              type: 'in',
              quantity: toRestock,
              reason: `Devolução parcial (${orderCode})`,
              createdBy: userId,
              createdAt: now,
            });
          }
        }
        if (!d.refundAmountCents) partialValueToRefund = computedFromItems;
      }

      if (partialValueToRefund <= 0) {
        throw new ErpOperationError(400, 'Informe os itens ou valor válido para devolução parcial.');
      }

      let remainingToRefund = Math.min(partialValueToRefund, orderPaidBefore);
      for (const p of activePays) {
        if (remainingToRefund <= 0) break;
        const payAvail = Math.max(0, (p.appliedPaymentCents || p.amountCents) - (p.refundedCents || 0));
        if (payAvail <= 0) continue;
        const take = Math.min(remainingToRefund, payAvail);
        const fullPayRefunded = take >= payAvail;
        p.refundedCents = (p.refundedCents || 0) + take;
        p.status = fullPayRefunded ? 'refunded' : 'active';
        p.refundReason = d.reason;
        tx.update(driver.doc(`barbershops/${barbershopId}/payments/${p.id}`), {
          refundedCents: p.refundedCents,
          status: p.status,
          refundReason: d.reason,
        });
        remainingToRefund -= take;
        refundedNow += take;

        if (openRegId && !d.returnToStoreCredit) {
          const movId = nextSeq('cashMovements');
          const movDoc = {
            id: movId,
            legacyId: movId,
            barbershopId,
            cashRegisterId: openRegId,
            type: 'refund',
            method: p.method,
            amountCents: -take,
            netAmountCents: -take,
            feeCents: 0,
            settled: true,
            reason: `Estorno parcial ${orderCode}: ${d.reason}`,
            originOrDest: orderClientName,
            referenceType: 'order_refund',
            referenceId: String(p.id),
            createdByUserId: userId,
            createdByName: userName,
            createdAt: now,
          };
          tx.create(driver.doc(`barbershops/${barbershopId}/cashMovements/${movId}`), movDoc);
          newCashMovs.push(mapFsCashMovement(String(movId), barbershopId, movDoc));
        }
      }

      const summary = recalcOrderSummaryPure({
        items,
        payments,
        status,
        discountCents: toIntegerCents(ord['discountCents'], 0),
        surchargeCents: toIntegerCents(ord['surchargeCents'], 0),
        tipCents: toIntegerCents(ord['tipCents'], 0),
        taxCents: toIntegerCents(ord['taxCents'], 0),
        paidAt: ord['paidAt'] ? toDate(ord['paidAt']).toISOString() : null,
      });

      tx.update(
        orderRef,
        stripUndefinedFields({
          items,
          payments,
          refundedCents: orderRefundedBefore + refundedNow,
          subtotalCents: summary.subtotalCents,
          totalCents: summary.totalCents,
          paidCents: summary.paidCents,
          balanceCents: summary.balanceCents,
          status: summary.status,
          paidAt: summary.paidAt ? new Date(summary.paidAt) : null,
          updatedAt: now,
        }),
      );
    }

    if (d.returnToStoreCredit && orderClientId && clientSnap && clientSnap.exists && refundedNow > 0) {
      const curCred = toIntegerCents(clientSnap.data()!['creditBalanceCents'], 0);
      tx.update(driver.doc(`barbershops/${barbershopId}/clients/${orderClientId}`), {
        creditBalanceCents: curCred + refundedNow,
        updatedAt: now,
      });
    }

    if (openRegDoc && openRegId && existingMovsSnap) {
      const existingMovs = existingMovsSnap.docs.map((x) => mapFsCashMovement(x.id, barbershopId, x.data()!));
      const openingBal = toIntegerCents(openRegDoc.data()!['openingBalanceCents'], 0);
      const totals = calculateCashRegisterTotals([...existingMovs, ...newCashMovs], openingBal);
      tx.update(driver.doc(`barbershops/${barbershopId}/cashRegisters/${openRegId}`), {
        expectedCashCents: totals.expectedPhysicalCashCents,
      });
    }

    tx.set(seqRef, { ...seq, updatedAt: now }, { merge: true });
    return { beforeState, refundedNow, refundType: d.refundType, code: orderCode, clientName: orderClientName };
  }, 'orders.refundAtomic');

  const full = await fetchFullOrdersOp(ctx, barbershopId, orderId);
  return { order: full[0], refundSummary };
}

export async function diagnoseRefundsOp(
  ctx: DatabaseContext,
  barbershopId: number,
  simulate: boolean,
  canRepair: boolean,
) {
  const allOrds = await fetchFullOrdersOp(ctx, barbershopId);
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
    if (!canRepair) {
      throw new ErpOperationError(403, 'Apenas perfis com authorizeRefunds podem aplicar correção.');
    }
    if (ctx.provider === 'postgres') {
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
            .where(and(eq(orders.id, item.orderId), eq(orders.barbershopId, barbershopId)));
        }
      });
    } else {
      const driver = ctx.firestoreDriver ?? getHomologFirestoreDriver();
      const batch = driver.batch();
      const now = new Date();
      for (const item of impacted) {
        batch.update(driver.doc(`barbershops/${barbershopId}/orders/${item.orderId}`), {
          paidCents: 0,
          balanceCents: 0,
          refundedCents: item.proposedRefundedCents,
          updatedAt: now,
        });
      }
      await batch.commit();
    }
  }

  return impacted;
}
