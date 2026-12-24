import type { OrderItemRecord, OrderPaymentRecord, OrderRecord } from '../../types/index.ts';
import { roundCents } from '../../utils/erpFinance.ts';
import { stripUndefinedFields } from '../adapters/firestoreAdapters.ts';
import type { FirestoreDriver, DocumentReferenceLike } from '../providers/firestore/client.ts';
import {
  assertIntegerCents,
  assertTenantOwnership,
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../validators/databaseValidators.ts';

export interface RefundOrderFirestoreInput {
  barbershopId: number;
  orderId: number;
  mode: 'full' | 'partial' | 'payment_only';
  refundAmountCents?: number;
  reason: string;
  restockItems?: Array<{ orderItemId: number; quantity: number }>;
  toStoreCredit?: boolean;
  actorUserId?: number | null;
  actorName?: string;
}

export async function refundOrderFirestoreAtomic(
  driver: FirestoreDriver,
  input: RefundOrderFirestoreInput,
): Promise<{
  order: OrderRecord;
  refundedCents: number;
  restockedUnits: number;
  reversedCommissionCents: number;
}> {
  if (!input.reason.trim()) {
    throw new ValidationError('Informe o motivo do estorno para registro de auditoria.');
  }

  return driver.runTransaction(async (tx) => {
    const orderRef = driver.doc(`barbershops/${input.barbershopId}/orders/${input.orderId}`);
    const activeRegRef = driver.doc(`barbershops/${input.barbershopId}/settings/activeCashRegister`);
    const seqRef = driver.doc('systemSettings/sequences');
    const receivablesQuery = driver
      .collection(`barbershops/${input.barbershopId}/financialEntries`)
      .where('orderId', '==', input.orderId);

    const [orderSnap, activeRegSnap, seqSnap, recSnap] = await Promise.all([
      tx.get(orderRef),
      tx.get(activeRegRef),
      tx.get(seqRef),
      tx.getQuery(receivablesQuery),
    ]);

    if (!orderSnap.exists) throw new NotFoundError('Comanda não encontrada.');
    const orderData = orderSnap.data()! as unknown as OrderRecord;
    assertTenantOwnership(input.barbershopId, Number(orderData.barbershopId), 'comanda');

    if (orderData.status === 'canceled') {
      throw new ConflictError('Comanda já está cancelada.');
    }

    const totalPaid = assertIntegerCents(Number(orderData.paidCents ?? 0), 'paidCents');
    const alreadyRefunded = assertIntegerCents(Number(orderData.refundedCents ?? 0), 'refundedCents');
    const paymentsList: OrderPaymentRecord[] = Array.isArray(orderData.payments)
      ? orderData.payments
      : [];
    const activePaymentBalance = paymentsList
      .filter((p) => p.status !== 'refunded')
      .reduce((acc, p) => acc + Math.max(0, p.amountCents - (p.refundedCents || 0)), 0);
    const refundableCap = paymentsList.length > 0 ? activePaymentBalance : Math.max(0, totalPaid);

    if (refundableCap <= 0 && (!input.restockItems || input.restockItems.length === 0)) {
      throw new ConflictError('Não há saldo pago disponível para estorno nesta comanda.');
    }

    const requestedRefund =
      input.mode === 'full'
        ? refundableCap
        : assertIntegerCents(input.refundAmountCents ?? refundableCap, 'refundAmountCents');

    if (requestedRefund <= 0 || requestedRefund > refundableCap) {
      throw new ValidationError(
        `Valor de estorno inválido (${requestedRefund} centavos; saldo disponível ${refundableCap} centavos).`,
      );
    }

    // Read affected product docs & client doc BEFORE writes
    const items = Array.isArray(orderData.items) ? [...orderData.items] : [];
    const restockTargets: Array<{ itemIndex: number; productId: number; qty: number }> = [];
    if (input.mode !== 'payment_only') {
      if (input.mode === 'full') {
        items.forEach((item, idx) => {
          if (item.itemType === 'product' && item.productId) {
            const unreturned = Math.max(0, item.quantity - (item.restockedQuantity || 0));
            if (unreturned > 0) {
              restockTargets.push({ itemIndex: idx, productId: item.productId, qty: unreturned });
            }
          }
        });
      } else if (input.restockItems) {
        for (const reqRestock of input.restockItems) {
          const idx = items.findIndex((i) => i.id === reqRestock.orderItemId);
          if (idx < 0) throw new NotFoundError(`Item #${reqRestock.orderItemId} não pertence à comanda.`);
          const item = items[idx];
          const unreturned = Math.max(0, item.quantity - (item.restockedQuantity || 0));
          if (reqRestock.quantity <= 0 || reqRestock.quantity > unreturned) {
            throw new ConflictError(
              `Quantidade de devolução inválida para "${item.descriptionSnapshot}" (restante: ${unreturned}).`,
            );
          }
          if (item.itemType === 'product' && item.productId) {
            restockTargets.push({ itemIndex: idx, productId: item.productId, qty: reqRestock.quantity });
          }
        }
      }
    }

    const uniqueProdIds = Array.from(new Set(restockTargets.map((r) => r.productId)));
    const prodRefs: DocumentReferenceLike[] = uniqueProdIds.map((pid) =>
      driver.doc(`barbershops/${input.barbershopId}/products/${pid}`),
    );
    const clientRef =
      input.toStoreCredit && orderData.clientId
        ? driver.doc(`barbershops/${input.barbershopId}/clients/${orderData.clientId}`)
        : null;
    const summaryRef = driver.doc(
      `barbershops/${input.barbershopId}/financialSummaries/${orderData.effectiveDate}`,
    );

    const readBatch = await tx.getAll(
      summaryRef,
      ...prodRefs,
      ...(clientRef ? [clientRef] : []),
    );
    const summarySnap = readBatch[0];
    const prodSnaps = readBatch.slice(1, 1 + prodRefs.length);
    const clientSnap = clientRef ? readBatch[1 + prodRefs.length] : null;

    if (input.toStoreCredit && (!clientSnap || !clientSnap.exists)) {
      throw new ValidationError('Comanda não possui cliente vinculado para crédito em loja.');
    }

    const prodMap = new Map<number, Record<string, unknown>>();
    uniqueProdIds.forEach((pid, idx) => {
      if (prodSnaps[idx].exists) prodMap.set(pid, prodSnaps[idx].data()!);
    });

    const seqData = seqSnap.exists ? seqSnap.data() || {} : {};
    let nextStockMovId = Number(seqData['stockMovements'] ?? 0);
    let nextCashMovId = Number(seqData['cashMovements'] ?? 0);
    const nextAuditId = Number(seqData['auditLogs'] ?? 0) + 1;
    const now = new Date();

    // Update restocked quantities & reversed commissions
    let totalRestockedUnits = 0;
    const refundRatio = refundableCap > 0 ? requestedRefund / refundableCap : 0;
    let reversedCommissionCents = 0;

    for (const target of restockTargets) {
      const item = items[target.itemIndex];
      items[target.itemIndex] = {
        ...item,
        returnedQuantity: (item.returnedQuantity || 0) + target.qty,
        restockedQuantity: (item.restockedQuantity || 0) + target.qty,
      };
      totalRestockedUnits += target.qty;
    }

    if (input.mode === 'full') {
      reversedCommissionCents = items.reduce((sum, i) => sum + (i.commissionCents || 0), 0);
      for (let i = 0; i < items.length; i++) {
        items[i] = { ...items[i], commissionCents: 0 };
      }
    } else if (refundRatio > 0) {
      for (let i = 0; i < items.length; i++) {
        const rev = roundCents((items[i].commissionCents || 0) * refundRatio);
        reversedCommissionCents += rev;
        items[i] = { ...items[i], commissionCents: Math.max(0, (items[i].commissionCents || 0) - rev) };
      }
    }

    // Allocate refund across payments
    const payments: OrderPaymentRecord[] = paymentsList.map((p) => ({ ...p }));
    let remainingToRefund = requestedRefund;
    const activeRegisterId = activeRegSnap.exists
      ? Number(activeRegSnap.data()?.['cashRegisterId'] ?? 0) || null
      : null;

    // ALL WRITES BELOW
    for (const [pid, prodData] of prodMap.entries()) {
      const added = restockTargets
        .filter((r) => r.productId === pid)
        .reduce((acc, r) => acc + r.qty, 0);
      if (added > 0) {
        nextStockMovId += 1;
        tx.update(driver.doc(`barbershops/${input.barbershopId}/products/${pid}`), {
          stockQuantity: Number(prodData['stockQuantity'] ?? 0) + added,
        });
        tx.create(driver.doc(`barbershops/${input.barbershopId}/stockMovements/${nextStockMovId}`), {
          id: nextStockMovId,
          barbershopId: input.barbershopId,
          productId: pid,
          type: 'in',
          quantity: added,
          reason: `Estorno comanda ${orderData.code}: ${input.reason}`,
          createdBy: input.actorUserId ?? null,
          createdAt: now,
        });
      }
    }

    for (let i = 0; i < payments.length && remainingToRefund > 0; i++) {
      const pay = payments[i];
      if (pay.status === 'refunded') continue;
      const avail = Math.max(0, pay.amountCents - (pay.refundedCents || 0));
      if (avail <= 0) continue;
      const delta = Math.min(avail, remainingToRefund);
      const nextPayRefunded = (pay.refundedCents || 0) + delta;
      const nextPayStatus = nextPayRefunded >= pay.amountCents ? 'refunded' : 'active';
      payments[i] = {
        ...pay,
        refundedCents: nextPayRefunded,
        status: nextPayStatus,
        refundReason: input.reason,
      };
      remainingToRefund -= delta;

      tx.update(driver.doc(`barbershops/${input.barbershopId}/payments/${pay.id}`), {
        refundedCents: nextPayRefunded,
        status: nextPayStatus,
        refundReason: input.reason,
      });

      if (activeRegisterId && pay.method === 'cash' && !input.toStoreCredit) {
        nextCashMovId += 1;
        tx.create(driver.doc(`barbershops/${input.barbershopId}/cashMovements/${nextCashMovId}`), {
          id: nextCashMovId,
          barbershopId: input.barbershopId,
          cashRegisterId: activeRegisterId,
          type: 'refund',
          method: 'cash',
          amountCents: delta,
          netAmountCents: delta,
          feeCents: 0,
          settled: true,
          reason: `Estorno ${orderData.code}: ${input.reason}`,
          originOrDest: orderData.clientName,
          referenceType: 'order',
          referenceId: String(orderData.id),
          createdByUserId: input.actorUserId ?? null,
          createdByName: input.actorName ?? 'Operador',
          createdAt: now,
        });
      }
    }

    // Cancel pending receivables linked to order when full refund
    if (input.mode === 'full') {
      for (const recDoc of recSnap.docs) {
        const rec = recDoc.data()!;
        if (rec['kind'] === 'receivable' && rec['status'] !== 'paid' && rec['status'] !== 'canceled') {
          tx.update(driver.doc(recDoc.path), { status: 'canceled', updatedAt: now });
        }
      }
    }

    if (input.toStoreCredit && clientRef && clientSnap) {
      const prevCredit = Number(clientSnap.data()!['creditBalanceCents'] ?? 0);
      tx.update(clientRef, {
        creditBalanceCents: prevCredit + requestedRefund,
        updatedAt: now,
      });
    }

    const nextPaidCents = Math.max(0, totalPaid - requestedRefund);
    const nextRefundedTotal = alreadyRefunded + requestedRefund;
    const nextOrderStatus: OrderRecord['status'] =
      nextPaidCents === 0 && input.mode === 'full' ? 'refunded' : orderData.status;

    const updatedOrder: OrderRecord = {
      ...orderData,
      status: nextOrderStatus,
      refundedCents: nextRefundedTotal,
      paidCents: nextPaidCents,
      balanceCents: Math.max(0, Number(orderData.totalCents ?? 0) - nextPaidCents),
      items,
      payments,
      updatedAt: now.toISOString(),
    };

    tx.update(
      orderRef,
      stripUndefinedFields({
        ...updatedOrder,
        updatedAt: now,
      }),
    );

    const prevSummary = summarySnap.exists ? summarySnap.data()! : {};
    tx.set(
      summaryRef,
      {
        refundsCents: Number(prevSummary['refundsCents'] ?? 0) + requestedRefund,
        updatedAt: now,
      },
      { merge: true },
    );

    tx.create(driver.doc(`barbershops/${input.barbershopId}/auditLogs/${nextAuditId}`), {
      id: nextAuditId,
      barbershopId: input.barbershopId,
      userId: input.actorUserId ?? null,
      actorName: input.actorName ?? 'Operador',
      actorRole: 'owner',
      module: 'pdv',
      action: 'order.refunded',
      entityType: 'order',
      entityId: String(input.orderId),
      reason: input.reason,
      afterJson: {
        mode: input.mode,
        refundedCents: requestedRefund,
        restockedUnits: totalRestockedUnits,
        reversedCommissionCents,
      },
      createdAt: now,
    });

    tx.set(
      seqRef,
      {
        ...seqData,
        stockMovements: nextStockMovId,
        cashMovements: nextCashMovId,
        auditLogs: nextAuditId,
        updatedAt: now,
      },
      { merge: true },
    );

    return {
      order: updatedOrder,
      refundedCents: requestedRefund,
      restockedUnits: totalRestockedUnits,
      reversedCommissionCents,
    };
  }, 'pos.refundOrderAtomic');
}
