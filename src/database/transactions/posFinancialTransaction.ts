import type {
  FinanceConfig,
  OrderItemRecord,
  OrderPaymentRecord,
  OrderRecord,
  PaymentMethod,
} from '../../types/index.ts';
import {
  calculatePaymentSettlement,
  resolveFinanceConfig,
  roundCents,
  summarizeSplitPayments,
} from '../../utils/erpFinance.ts';
import { getTodayKeyInZone, DEFAULT_TIMEZONE } from '../../utils/scheduling.ts';
import { hashUniqueKey, stripUndefinedFields } from '../adapters/firestoreAdapters.ts';
import type { FirestoreDriver, DocumentReferenceLike } from '../providers/firestore/client.ts';
import {
  assertIntegerCents,
  assertTenantOwnership,
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../validators/databaseValidators.ts';

export interface CreateOrderFirestoreInput {
  barbershopId: number;
  type: 'tab' | 'pos';
  clientId?: number | null;
  clientName?: string;
  appointmentId?: number | null;
  professionalId?: number | null;
  discountCents?: number;
  discountReason?: string;
  surchargeCents?: number;
  tipCents?: number;
  notes?: string;
  idempotencyKey?: string;
  actorUserId?: number | null;
  actorName?: string;
  actorRole?: string;
  items: Array<{
    itemType: 'service' | 'product';
    serviceId?: number | null;
    productId?: number | null;
    professionalId?: number | null;
    quantity: number;
    unitPriceCents?: number;
    discountCents?: number;
  }>;
  payments?: Array<{
    method: PaymentMethod;
    amountCents: number;
    tenderedCents?: number;
    installments?: number;
    acquirer?: string | null;
    brand?: string | null;
    anticipateCard?: boolean;
    idempotencyKey?: string;
  }>;
}

function resolveDiscountCap(
  subtotalCents: number,
  discountCents: number,
  config: FinanceConfig,
  actorRole: string,
  discountReason: string,
): void {
  if (discountCents < 0) {
    throw new ValidationError('Desconto não pode ser negativo.');
  }
  if (discountCents === 0) return;
  if (discountCents > subtotalCents) {
    throw new ValidationError('Desconto não pode ser maior que o subtotal da comanda.');
  }
  if (config.requireDiscountReason && !discountReason.trim()) {
    throw new ValidationError('Informe o motivo do desconto aplicado.');
  }
  const maxStandardCents = roundCents((subtotalCents * config.maxDiscountPercent) / 100);
  if (discountCents <= maxStandardCents) return;

  const approverRoles = config.discountApproverRoles || ['owner', 'manager'];
  const canOverride =
    config.allowExceptionalDiscounts &&
    approverRoles.includes(actorRole as 'owner' | 'manager' | 'financial');
  if (!canOverride) {
    throw new ValidationError(
      `Desconto excede o teto padrão de ${config.maxDiscountPercent}% (${maxStandardCents} centavos) sem aprovação autorizada.`,
    );
  }
  const maxExceptionalPercent = config.maxExceptionalDiscountPercent ?? 50;
  const maxExceptionalCents = roundCents((subtotalCents * maxExceptionalPercent) / 100);
  if (discountCents > maxExceptionalCents) {
    throw new ValidationError(
      `Desconto excede até mesmo o limite excepcional máximo de ${maxExceptionalPercent}%.`,
    );
  }
}

export async function createPosOrderFirestoreAtomic(
  driver: FirestoreDriver,
  input: CreateOrderFirestoreInput,
): Promise<OrderRecord> {
  if (!input.items || input.items.length === 0) {
    throw new ValidationError('Adicione pelo menos um item à venda ou comanda.');
  }

  return driver.runTransaction(async (tx) => {
    const shopRef = driver.doc(`barbershops/${input.barbershopId}`);
    const activeRegRef = driver.doc(`barbershops/${input.barbershopId}/settings/activeCashRegister`);
    const seqRef = driver.doc('systemSettings/sequences');
    const idemRef = input.idempotencyKey
      ? driver.doc(`uniqueConstraints/${hashUniqueKey(`order_idem:${input.barbershopId}`, input.idempotencyKey)}`)
      : null;

    // Collect unique product/service/professional refs BEFORE any write
    const prodIds = Array.from(
      new Set(input.items.filter((i) => i.itemType === 'product' && i.productId).map((i) => i.productId!)),
    );
    const svcIds = Array.from(
      new Set(input.items.filter((i) => i.itemType === 'service' && i.serviceId).map((i) => i.serviceId!)),
    );
    const profIds = Array.from(
      new Set(
        [
          input.professionalId,
          ...input.items.map((i) => i.professionalId),
        ].filter((id): id is number => Boolean(id)),
      ),
    );

    const staticRefs: DocumentReferenceLike[] = [shopRef, activeRegRef, seqRef];
    if (idemRef) staticRefs.push(idemRef);
    const prodRefs = prodIds.map((id) => driver.doc(`barbershops/${input.barbershopId}/products/${id}`));
    const svcRefs = svcIds.map((id) => driver.doc(`barbershops/${input.barbershopId}/services/${id}`));
    const profRefs = profIds.map((id) => driver.doc(`barbershops/${input.barbershopId}/professionals/${id}`));
    const clientRef = input.clientId
      ? driver.doc(`barbershops/${input.barbershopId}/clients/${input.clientId}`)
      : null;

    const allReads = await tx.getAll(
      ...staticRefs,
      ...prodRefs,
      ...svcRefs,
      ...profRefs,
      ...(clientRef ? [clientRef] : []),
    );

    let offset = 0;
    const shopSnap = allReads[offset++];
    const activeRegSnap = allReads[offset++];
    const seqSnap = allReads[offset++];
    const idemSnap = idemRef ? allReads[offset++] : null;
    const prodSnaps = allReads.slice(offset, offset + prodRefs.length);
    offset += prodRefs.length;
    const svcSnaps = allReads.slice(offset, offset + svcRefs.length);
    offset += svcRefs.length;
    const profSnaps = allReads.slice(offset, offset + profRefs.length);
    offset += profRefs.length;
    const clientSnap = clientRef ? allReads[offset++] : null;

    if (!shopSnap.exists) throw new NotFoundError('Barbearia não encontrada.');
    const shopData = shopSnap.data()!;
    const financeCfg = resolveFinanceConfig(
      shopData['financeConfigJson'] as Partial<FinanceConfig> | null | undefined,
    );

    // Check idempotency if provided
    if (idemSnap && idemSnap.exists) {
      const existingOrderPath = String(idemSnap.data()!['targetPath']);
      const existingSnap = await tx.get(driver.doc(existingOrderPath));
      if (existingSnap.exists) {
        return existingSnap.data() as unknown as OrderRecord;
      }
    }

    const activeRegisterId = activeRegSnap.exists
      ? Number(activeRegSnap.data()?.['cashRegisterId'] ?? 0) || null
      : null;

    const hasCashPayment = (input.payments || []).some((p) => p.method === 'cash');
    if (
      ((input.payments && input.payments.length > 0 && financeCfg.requireCashOpenForPos) ||
        hasCashPayment) &&
      !activeRegisterId
    ) {
      throw new ConflictError(
        'É necessário abrir o caixa antes de receber pagamentos em dinheiro ou finalizar venda no PDV.',
      );
    }

    const tz = String(shopData['timezone'] || DEFAULT_TIMEZONE);
    const effectiveDate = getTodayKeyInZone(tz);
    const summaryRef = driver.doc(`barbershops/${input.barbershopId}/financialSummaries/${effectiveDate}`);
    const summarySnap = await tx.get(summaryRef);

    const prodMap = new Map<number, Record<string, unknown>>();
    prodIds.forEach((id, idx) => {
      if (!prodSnaps[idx].exists) throw new NotFoundError(`Produto #${id} não encontrado.`);
      const data = prodSnaps[idx].data()!;
      assertTenantOwnership(input.barbershopId, Number(data['barbershopId']), 'produto');
      prodMap.set(id, data);
    });

    const svcMap = new Map<number, Record<string, unknown>>();
    svcIds.forEach((id, idx) => {
      if (!svcSnaps[idx].exists) throw new NotFoundError(`Serviço #${id} não encontrado.`);
      const data = svcSnaps[idx].data()!;
      assertTenantOwnership(input.barbershopId, Number(data['barbershopId']), 'serviço');
      svcMap.set(id, data);
    });

    const profMap = new Map<number, Record<string, unknown>>();
    profIds.forEach((id, idx) => {
      if (profSnaps[idx].exists) {
        const data = profSnaps[idx].data()!;
        assertTenantOwnership(input.barbershopId, Number(data['barbershopId']), 'profissional');
        profMap.set(id, data);
      }
    });

    // Aggregate product demand to block concurrent oversell cleanly
    const productDemand = new Map<number, number>();
    for (const rawItem of input.items) {
      if (!Number.isInteger(rawItem.quantity) || rawItem.quantity <= 0) {
        throw new ValidationError('Quantidade do item deve ser um inteiro positivo.');
      }
      if (rawItem.itemType === 'product' && rawItem.productId) {
        productDemand.set(
          rawItem.productId,
          (productDemand.get(rawItem.productId) ?? 0) + rawItem.quantity,
        );
      }
    }

    for (const [prodId, neededQty] of productDemand.entries()) {
      const prod = prodMap.get(prodId)!;
      const currentStock = Number(prod['stockQuantity'] ?? 0);
      if (!financeCfg.allowNegativeStock && currentStock < neededQty) {
        throw new ConflictError(
          `Estoque insuficiente para ${String(prod['name'])}: disponível ${currentStock}, solicitado ${neededQty}.`,
        );
      }
    }

    const seqData = seqSnap.exists ? seqSnap.data() || {} : {};
    let nextOrderId = Number(seqData['orders'] ?? 0) + 1;
    let nextItemId = Number(seqData['orderItems'] ?? 0);
    let nextPaymentId = Number(seqData['orderPayments'] ?? 0);
    let nextCashMovId = Number(seqData['cashMovements'] ?? 0);
    let nextStockMovId = Number(seqData['stockMovements'] ?? 0);
    let nextEntryId = Number(seqData['financialEntries'] ?? 0);
    let nextAuditId = Number(seqData['auditLogs'] ?? 0) + 1;
    let nextOutboxId = Number(seqData['outboxEvents'] ?? 0) + 1;
    const now = new Date();
    const nowIso = now.toISOString();

    const builtItems: OrderItemRecord[] = [];
    let subtotalCents = 0;

    for (const rawItem of input.items) {
      nextItemId += 1;
      const itemDiscount = assertIntegerCents(rawItem.discountCents ?? 0, 'item.discountCents');
      const profId = rawItem.professionalId ?? input.professionalId ?? null;
      const prof = profId ? profMap.get(profId) : undefined;

      if (rawItem.itemType === 'product') {
        if (!rawItem.productId) throw new ValidationError('productId obrigatório para item do tipo produto.');
        const prod = prodMap.get(rawItem.productId)!;
        const unitPrice = assertIntegerCents(
          rawItem.unitPriceCents ?? Number(prod['priceCents'] ?? 0),
          'unitPriceCents',
        );
        const costCents = assertIntegerCents(Number(prod['costCents'] ?? 0), 'costCents');
        const lineTotal = Math.max(0, unitPrice * rawItem.quantity - itemDiscount);
        const commRate = prof ? financeCfg.defaultProductCommissionRate : 0;
        const commCents = roundCents((lineTotal * commRate) / 100);
        subtotalCents += lineTotal;
        builtItems.push({
          id: nextItemId,
          orderId: nextOrderId,
          itemType: 'product',
          serviceId: null,
          productId: rawItem.productId,
          professionalId: profId,
          professionalName: prof ? String(prof['name']) : null,
          descriptionSnapshot: String(prod['name']),
          quantity: rawItem.quantity,
          unitPriceCents: unitPrice,
          costCentsSnapshot: costCents,
          discountCents: itemDiscount,
          totalCents: lineTotal,
          commissionRateSnapshot: commRate,
          commissionFixedCents: 0,
          commissionCents: commCents,
          commissionRuleSource: prof ? 'product_default' : 'none',
          returnedQuantity: 0,
          restockedQuantity: 0,
        });
      } else {
        if (!rawItem.serviceId) throw new ValidationError('serviceId obrigatório para item do tipo serviço.');
        const svc = svcMap.get(rawItem.serviceId)!;
        const unitPrice = assertIntegerCents(
          rawItem.unitPriceCents ?? Number(svc['priceCents'] ?? 0),
          'unitPriceCents',
        );
        const lineTotal = Math.max(0, unitPrice * rawItem.quantity - itemDiscount);
        const commRate = Number(svc['defaultCommissionRate'] ?? prof?.['commissionRate'] ?? 0);
        const commCents = prof ? roundCents((lineTotal * commRate) / 100) : 0;
        subtotalCents += lineTotal;
        builtItems.push({
          id: nextItemId,
          orderId: nextOrderId,
          itemType: 'service',
          serviceId: rawItem.serviceId,
          productId: null,
          professionalId: profId,
          professionalName: prof ? String(prof['name']) : null,
          descriptionSnapshot: String(svc['name']),
          quantity: rawItem.quantity,
          unitPriceCents: unitPrice,
          costCentsSnapshot: 0,
          discountCents: itemDiscount,
          totalCents: lineTotal,
          commissionRateSnapshot: commRate,
          commissionFixedCents: 0,
          commissionCents: commCents,
          commissionRuleSource: svc['defaultCommissionRate'] != null ? 'service' : 'professional',
          returnedQuantity: 0,
          restockedQuantity: 0,
        });
      }
    }

    const discountCents = assertIntegerCents(input.discountCents ?? 0, 'discountCents');
    const surchargeCents = assertIntegerCents(input.surchargeCents ?? 0, 'surchargeCents');
    const tipCents = assertIntegerCents(input.tipCents ?? 0, 'tipCents');
    resolveDiscountCap(
      subtotalCents,
      discountCents,
      financeCfg,
      input.actorRole ?? 'owner',
      input.discountReason ?? '',
    );

    const netBeforeTax = Math.max(0, subtotalCents - discountCents + surchargeCents);
    const taxCents = roundCents((netBeforeTax * financeCfg.salesTaxRateBps) / 10000);
    const totalCents = netBeforeTax + tipCents;

    // Validate store credit if used
    const storeCreditUsed = (input.payments || [])
      .filter((p) => p.method === 'store_credit')
      .reduce((sum, p) => sum + assertIntegerCents(p.amountCents, 'payment.amountCents'), 0);
    if (storeCreditUsed > 0) {
      if (!clientSnap || !clientSnap.exists) {
        throw new ValidationError('Selecione um cliente cadastrado para utilizar crédito em loja.');
      }
      const availableCredit = Number(clientSnap.data()!['creditBalanceCents'] ?? 0);
      if (availableCredit < storeCreditUsed) {
        throw new ConflictError(
          `Saldo de crédito em loja insuficiente (disponível ${availableCredit} centavos).`,
        );
      }
    }

    const builtPayments: OrderPaymentRecord[] = [];
    const createdEntries: Array<Record<string, unknown>> = [];
    const createdCashMovs: Array<Record<string, unknown>> = [];
    let remainingToCover = totalCents;

    for (const p of input.payments || []) {
      const requested = assertIntegerCents(p.amountCents, 'payment.amountCents');
      if (requested <= 0) throw new ValidationError('Valor de pagamento deve ser positivo.');
      if (financeCfg.enabledPaymentMethods[p.method] === false) {
        throw new ValidationError(`Meio de pagamento "${p.method}" está desabilitado.`);
      }

      if (p.method !== 'cash' && requested > remainingToCover) {
        throw new ValidationError(
          'Pagamento eletrônico não pode ultrapassar o saldo devedor da comanda.',
        );
      }

      const applied = p.method === 'cash' ? Math.min(requested, remainingToCover) : requested;
      const tendered = p.method === 'cash' ? Math.max(applied, p.tenderedCents ?? requested) : applied;
      const settlement = calculatePaymentSettlement({
        method: p.method,
        amountCents: applied,
        tenderedCents: tendered,
        installments: p.installments,
        acquirer: p.acquirer,
        brand: p.brand,
        anticipateCard: p.anticipateCard,
        config: financeCfg,
        paidDate: effectiveDate,
      });

      remainingToCover = Math.max(0, remainingToCover - applied);
      nextPaymentId += 1;

      const paymentRecord: OrderPaymentRecord = {
        id: nextPaymentId,
        orderId: nextOrderId,
        cashRegisterId: activeRegisterId,
        method: p.method,
        amountCents: applied,
        appliedPaymentCents: applied,
        tenderedCents: tendered,
        changeCents: settlement.changeCents,
        refundedCents: 0,
        cardBrand: p.brand ?? null,
        cardAcquirer: p.acquirer ?? null,
        installments: p.installments ?? 1,
        feeRateBps: settlement.feeRateBps,
        anticipationFeeBps: settlement.anticipationFeeBps,
        feeCents: settlement.feeCents,
        netAmountCents: settlement.netAmountCents,
        settlementDays: settlement.settlementDays,
        expectedSettlementDate: settlement.expectedSettlementDate,
        settlementStatus: settlement.settlementStatus,
        origin: 'manual',
        status: 'active',
        refundReason: null,
        paidAt: nowIso,
      };
      builtPayments.push(paymentRecord);

      if (activeRegisterId && p.method !== 'pending' && p.method !== 'store_credit') {
        nextCashMovId += 1;
        createdCashMovs.push({
          id: nextCashMovId,
          barbershopId: input.barbershopId,
          cashRegisterId: activeRegisterId,
          type: 'sale_in',
          method: p.method,
          amountCents: applied,
          netAmountCents: settlement.netAmountCents,
          feeCents: settlement.feeCents,
          settled: settlement.settlementStatus === 'settled',
          reason: `Venda ${input.type.toUpperCase()} #${nextOrderId}`,
          originOrDest: input.clientName || 'Cliente Balcão',
          referenceType: 'order',
          referenceId: String(nextOrderId),
          createdByUserId: input.actorUserId ?? null,
          createdByName: input.actorName ?? 'Operador',
          createdAt: now,
        });
      }

      if (p.method === 'pending' || settlement.settlementStatus === 'pending') {
        nextEntryId += 1;
        createdEntries.push({
          id: nextEntryId,
          barbershopId: input.barbershopId,
          kind: 'receivable',
          categoryId: null,
          description: `Recebível venda #${nextOrderId} (${p.method})`,
          counterparty: input.clientName || 'Cliente Balcão',
          amountCents: settlement.netAmountCents,
          paidAmountCents: 0,
          interestCents: 0,
          fineCents: 0,
          discountCents: 0,
          competenceDate: effectiveDate,
          dueDate: settlement.expectedSettlementDate,
          paidDate: null,
          paymentMethod: p.method,
          recurrence: 'once',
          recurrenceGroupId: null,
          recurrenceSeq: 1,
          status: 'pending',
          orderId: nextOrderId,
          appointmentId: input.appointmentId ?? null,
          cashRegisterId: activeRegisterId,
          receiptUrl: null,
          notes: '',
          isSystemGenerated: true,
          createdByUserId: input.actorUserId ?? null,
          createdAt: now,
          updatedAt: now,
        });
      }
    }

    const summary = summarizeSplitPayments(builtPayments, totalCents);
    const orderStatus: OrderRecord['status'] =
      builtPayments.length === 0
        ? 'open'
        : summary.status === 'paid'
          ? 'paid'
          : 'partial';
    const code = `CMD-${String(nextOrderId).padStart(5, '0')}`;
    const orderDocPath = `barbershops/${input.barbershopId}/orders/${nextOrderId}`;

    const orderRecord: OrderRecord = {
      id: nextOrderId,
      barbershopId: input.barbershopId,
      code,
      type: input.type,
      status: orderStatus,
      clientId: input.clientId ?? null,
      clientName: input.clientName || String(clientSnap?.data()?.['name'] ?? 'Cliente Balcão'),
      appointmentId: input.appointmentId ?? null,
      professionalId: input.professionalId ?? null,
      professionalName: input.professionalId
        ? String(profMap.get(input.professionalId)?.['name'] ?? '') || null
        : null,
      subtotalCents,
      discountCents,
      discountReason: input.discountReason ?? '',
      surchargeCents,
      tipCents,
      taxCents,
      totalCents,
      paidCents: summary.paidCents,
      refundedCents: 0,
      balanceCents: summary.balanceCents,
      notes: input.notes ?? '',
      cancelReason: null,
      effectiveDate,
      paidAt: orderStatus === 'paid' ? nowIso : null,
      createdAt: nowIso,
      updatedAt: nowIso,
      items: builtItems,
      payments: builtPayments,
    };

    // ALL WRITES ONLY START HERE
    for (const [prodId, neededQty] of productDemand.entries()) {
      const prod = prodMap.get(prodId)!;
      const nextQty = Number(prod['stockQuantity'] ?? 0) - neededQty;
      nextStockMovId += 1;
      tx.update(driver.doc(`barbershops/${input.barbershopId}/products/${prodId}`), {
        stockQuantity: nextQty,
      });
      tx.create(driver.doc(`barbershops/${input.barbershopId}/stockMovements/${nextStockMovId}`), {
        id: nextStockMovId,
        barbershopId: input.barbershopId,
        productId: prodId,
        type: 'out',
        quantity: neededQty,
        reason: `Saída venda ${code}`,
        createdBy: input.actorUserId ?? null,
        createdAt: now,
      });
    }

    if (storeCreditUsed > 0 && clientRef && clientSnap) {
      const prevCredit = Number(clientSnap.data()!['creditBalanceCents'] ?? 0);
      tx.update(clientRef, {
        creditBalanceCents: prevCredit - storeCreditUsed,
        updatedAt: now,
      });
    }

    for (const pay of builtPayments) {
      tx.create(
        driver.doc(`barbershops/${input.barbershopId}/payments/${pay.id}`),
        stripUndefinedFields({ ...pay, barbershopId: input.barbershopId, paidAt: now }),
      );
    }
    for (const mov of createdCashMovs) {
      tx.create(
        driver.doc(`barbershops/${input.barbershopId}/cashMovements/${mov['id']}`),
        stripUndefinedFields(mov),
      );
    }
    for (const entry of createdEntries) {
      tx.create(
        driver.doc(`barbershops/${input.barbershopId}/financialEntries/${entry['id']}`),
        stripUndefinedFields(entry),
      );
    }

    tx.create(
      driver.doc(orderDocPath),
      stripUndefinedFields({
        ...orderRecord,
        idempotencyKey: input.idempotencyKey ?? null,
        createdAt: now,
        updatedAt: now,
        paidAt: orderStatus === 'paid' ? now : null,
      }),
    );

    if (idemRef) {
      tx.create(idemRef, {
        scope: `order_idem:${input.barbershopId}`,
        targetPath: orderDocPath,
        createdAt: now,
      });
    }

    // Update incremental daily financial summary
    const prevSummary = summarySnap.exists ? summarySnap.data()! : {};
    tx.set(
      summaryRef,
      {
        date: effectiveDate,
        barbershopId: input.barbershopId,
        grossSalesCents: Number(prevSummary['grossSalesCents'] ?? 0) + totalCents,
        paidSalesCents: Number(prevSummary['paidSalesCents'] ?? 0) + summary.paidCents,
        discountsCents: Number(prevSummary['discountsCents'] ?? 0) + discountCents,
        ordersCount: Number(prevSummary['ordersCount'] ?? 0) + 1,
        updatedAt: now,
      },
      { merge: true },
    );

    tx.create(driver.doc(`barbershops/${input.barbershopId}/auditLogs/${nextAuditId}`), {
      id: nextAuditId,
      barbershopId: input.barbershopId,
      userId: input.actorUserId ?? null,
      actorName: input.actorName ?? 'Operador',
      actorRole: input.actorRole ?? 'owner',
      module: 'pdv',
      action: 'order.created',
      entityType: 'order',
      entityId: String(nextOrderId),
      afterJson: {
        code,
        totalCents,
        paidCents: summary.paidCents,
        status: orderStatus,
      },
      isSandbox: Boolean(shopData['isSandbox']),
      createdAt: now,
    });

    tx.create(driver.doc(`barbershops/${input.barbershopId}/outboxEvents/${nextOutboxId}`), {
      id: nextOutboxId,
      eventType: 'order.created',
      aggregateType: 'order',
      aggregateId: String(nextOrderId),
      payload: { code, totalCents, paidCents: summary.paidCents },
      status: 'pending',
      createdAt: now,
    });

    tx.set(
      seqRef,
      {
        ...seqData,
        orders: nextOrderId,
        orderItems: nextItemId,
        orderPayments: nextPaymentId,
        cashMovements: nextCashMovId,
        stockMovements: nextStockMovId,
        financialEntries: nextEntryId,
        auditLogs: nextAuditId,
        outboxEvents: nextOutboxId,
        updatedAt: now,
      },
      { merge: true },
    );

    return orderRecord;
  }, 'pos.createOrderAtomic');
}
