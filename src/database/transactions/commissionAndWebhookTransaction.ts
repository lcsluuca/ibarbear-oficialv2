import type { PaymentMethod } from '../../types/index.ts';
import { getTodayKeyInZone, DEFAULT_TIMEZONE } from '../../utils/scheduling.ts';
import { hashUniqueKey, stripUndefinedFields, toDate } from '../adapters/firestoreAdapters.ts';
import type { CommissionPayoutEntity } from '../interfaces/repositories.ts';
import type { FirestoreDriver } from '../providers/firestore/client.ts';
import {
  assertIntegerCents,
  assertTenantOwnership,
  ConflictError,
  NotFoundError,
} from '../validators/databaseValidators.ts';

export async function closeCommissionPayoutFirestoreAtomic(
  driver: FirestoreDriver,
  params: {
    barbershopId: number;
    professionalId: number;
    periodStart: string;
    periodEnd: string;
    grossCents: number;
    cardFeeCents: number;
    advanceCents: number;
    commissionCents: number;
    servicesCount: number;
    productsCount: number;
    itemIds: string[];
    paymentMethod: PaymentMethod;
    notes?: string;
    actorUserId?: number | null;
    actorName?: string;
  },
): Promise<CommissionPayoutEntity> {
  const gross = assertIntegerCents(params.grossCents, 'grossCents');
  const cardFee = assertIntegerCents(params.cardFeeCents, 'cardFeeCents');
  const advance = assertIntegerCents(params.advanceCents, 'advanceCents');
  const commission = assertIntegerCents(params.commissionCents, 'commissionCents');
  const netPayout = Math.max(0, commission - advance);

  return driver.runTransaction(async (tx) => {
    const profRef = driver.doc(
      `barbershops/${params.barbershopId}/professionals/${params.professionalId}`,
    );
    const activeRegRef = driver.doc(`barbershops/${params.barbershopId}/settings/activeCashRegister`);
    const seqRef = driver.doc('systemSettings/sequences');
    const payoutsQuery = driver
      .collection(`barbershops/${params.barbershopId}/commissions`)
      .where('professionalId', '==', params.professionalId);
    const [profSnap, activeRegSnap, seqSnap, existingPayoutsSnap] = await Promise.all([
      tx.get(profRef),
      tx.get(activeRegRef),
      tx.get(seqRef),
      tx.getQuery(payoutsQuery),
    ]);

    if (!profSnap.exists) throw new NotFoundError('Profissional não encontrado.');
    const profData = profSnap.data()!;
    assertTenantOwnership(params.barbershopId, Number(profData['barbershopId']), 'profissional');

    // Guard against double-paying already settled commission items inside the same transaction
    if (params.itemIds.length > 0) {
      const requestedSet = new Set(params.itemIds.map(String));
      for (const doc of existingPayoutsSnap.docs) {
        const d = doc.data();
        if (!d || d['status'] === 'canceled') continue;
        const paidItems = Array.isArray(d['itemIdsJson']) ? d['itemIdsJson'] : [];
        const duplicate = paidItems.find((id) => requestedSet.has(String(id)));
        if (duplicate !== undefined) {
          throw new ConflictError(
            `Duplicidade bloqueada: o item ${String(duplicate)} já foi pago no repasse ${String(d['code'] ?? doc.id)}.`,
          );
        }
      }
    }

    const activeRegisterId = activeRegSnap.exists
      ? Number(activeRegSnap.data()?.['cashRegisterId'] ?? 0) || null
      : null;

    if (params.paymentMethod === 'cash' && !activeRegisterId) {
      throw new ConflictError('Abra o caixa antes de pagar comissões em dinheiro.');
    }

    const seqData = seqSnap.exists ? seqSnap.data() || {} : {};
    const payoutId = Number(seqData['commissionPayouts'] ?? 0) + 1;
    const entryId = Number(seqData['financialEntries'] ?? 0) + 1;
    let cashMovId = Number(seqData['cashMovements'] ?? 0);
    const auditId = Number(seqData['auditLogs'] ?? 0) + 1;
    const now = new Date();
    const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE, now);
    const code = `COM-${String(payoutId).padStart(5, '0')}`;

    const payout: CommissionPayoutEntity = {
      id: payoutId,
      legacyId: payoutId,
      barbershopId: params.barbershopId,
      code,
      professionalId: params.professionalId,
      periodStart: params.periodStart,
      periodEnd: params.periodEnd,
      grossCents: gross,
      cardFeeCents: cardFee,
      advanceCents: advance,
      commissionCents: commission,
      netPayoutCents: netPayout,
      servicesCount: params.servicesCount,
      productsCount: params.productsCount,
      status: 'paid',
      financialEntryId: entryId,
      cashRegisterId: activeRegisterId,
      paymentMethod: params.paymentMethod,
      notes: params.notes ?? '',
      itemIdsJson: params.itemIds,
      paidAt: now,
      createdByUserId: params.actorUserId ?? null,
      createdAt: now,
    };

    if (params.paymentMethod === 'cash' && activeRegisterId && netPayout > 0) {
      cashMovId += 1;
      tx.create(driver.doc(`barbershops/${params.barbershopId}/cashMovements/${cashMovId}`), {
        id: cashMovId,
        barbershopId: params.barbershopId,
        cashRegisterId: activeRegisterId,
        type: 'manual_out',
        method: 'cash',
        amountCents: netPayout,
        netAmountCents: netPayout,
        feeCents: 0,
        settled: true,
        reason: `Repasse comissão ${code} - ${String(profData['name'])}`,
        originOrDest: String(profData['name']),
        referenceType: 'commission_payout',
        referenceId: String(payoutId),
        createdByUserId: params.actorUserId ?? null,
        createdByName: params.actorName ?? 'Operador',
        createdAt: now,
      });
    }

    tx.create(driver.doc(`barbershops/${params.barbershopId}/financialEntries/${entryId}`), {
      id: entryId,
      barbershopId: params.barbershopId,
      kind: 'payable',
      categoryId: null,
      description: `Pagamento de comissão ${code} (${String(profData['name'])})`,
      counterparty: String(profData['name']),
      amountCents: netPayout,
      paidAmountCents: netPayout,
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
      cashRegisterId: activeRegisterId,
      receiptUrl: null,
      notes: params.notes ?? '',
      isSystemGenerated: true,
      createdByUserId: params.actorUserId ?? null,
      createdAt: now,
      updatedAt: now,
    });

    tx.create(
      driver.doc(`barbershops/${params.barbershopId}/commissions/${payoutId}`),
      stripUndefinedFields({ ...payout }),
    );
    tx.create(driver.doc(`barbershops/${params.barbershopId}/auditLogs/${auditId}`), {
      id: auditId,
      barbershopId: params.barbershopId,
      userId: params.actorUserId ?? null,
      actorName: params.actorName ?? 'Operador',
      actorRole: 'owner',
      module: 'comissoes',
      action: 'commission.payout_paid',
      entityType: 'commission_payout',
      entityId: String(payoutId),
      afterJson: { code, professionalId: params.professionalId, netPayoutCents: netPayout },
      createdAt: now,
    });

    tx.set(
      seqRef,
      {
        ...seqData,
        commissionPayouts: payoutId,
        financialEntries: entryId,
        cashMovements: cashMovId,
        auditLogs: auditId,
        updatedAt: now,
      },
      { merge: true },
    );

    return payout;
  }, 'commission.closePayoutAtomic');
}

export async function processMercadoPagoWebhookFirestoreAtomic(
  driver: FirestoreDriver,
  params: {
    barbershopId: number;
    subscriptionPaymentId: number;
    mpPaymentId: string;
    providerStatus: 'approved' | 'pending' | 'rejected' | 'refunded' | 'canceled';
    paidAt?: Date;
  },
): Promise<{
  applied: boolean;
  reason: string;
  subscriptionStatus: string;
  subscriptionExpiresAt: Date;
}> {
  return driver.runTransaction(async (tx) => {
    const shopRef = driver.doc(`barbershops/${params.barbershopId}`);
    const subPayRef = driver.doc(`subscriptionPayments/${params.subscriptionPaymentId}`);
    const mpLockRef = driver.doc(
      `uniqueConstraints/${hashUniqueKey('mp_payment_lock', params.mpPaymentId)}`,
    );
    const seqRef = driver.doc('systemSettings/sequences');

    const [shopSnap, subPaySnap, mpLockSnap, seqSnap] = await tx.getAll(
      shopRef,
      subPayRef,
      mpLockRef,
      seqRef,
    );

    if (!shopSnap.exists) throw new NotFoundError('Barbearia não encontrada.');
    if (!subPaySnap.exists) throw new NotFoundError('Pagamento de assinatura não encontrado.');

    const shopData = shopSnap.data()!;
    const subPayData = subPaySnap.data()!;
    const currentExpires = toDate(shopData['subscriptionExpiresAt']);
    const currentShopStatus = String(shopData['subscriptionStatus'] ?? 'trialing');
    const currentPayStatus = String(subPayData['status'] ?? 'pending');

    // Out-of-order monotonic guard: never downgrade an already approved payment to pending
    if (currentPayStatus === 'approved' && params.providerStatus === 'pending') {
      return {
        applied: false,
        reason: 'out_of_order_ignored',
        subscriptionStatus: currentShopStatus,
        subscriptionExpiresAt: currentExpires,
      };
    }

    // Idempotent replay protection
    if (
      mpLockSnap.exists &&
      currentPayStatus === params.providerStatus &&
      params.providerStatus === 'approved'
    ) {
      return {
        applied: false,
        reason: 'duplicate_approved_ignored',
        subscriptionStatus: currentShopStatus,
        subscriptionExpiresAt: currentExpires,
      };
    }

    const now = new Date();
    const seqData = seqSnap.exists ? seqSnap.data() || {} : {};
    const auditId = Number(seqData['auditLogs'] ?? 0) + 1;

    let nextShopStatus = currentShopStatus;
    let nextExpires = currentExpires;
    const plan = subPayData['plan'] === 'annual' ? 'annual' : 'monthly';

    if (params.providerStatus === 'approved' && currentPayStatus !== 'approved') {
      const days = plan === 'annual' ? 365 : 30;
      const baseMs = Math.max(now.getTime(), currentExpires.getTime());
      nextExpires = new Date(baseMs + days * 86_400_000);
      nextShopStatus = 'active';
    } else if (params.providerStatus === 'refunded' || params.providerStatus === 'canceled') {
      nextShopStatus = 'past_due';
    }

    tx.set(seqRef, { ...seqData, auditLogs: auditId, updatedAt: now }, { merge: true });
    if (!mpLockSnap.exists) {
      tx.create(mpLockRef, {
        scope: 'mp_payment_lock',
        targetPath: `subscriptionPayments/${params.subscriptionPaymentId}`,
        status: params.providerStatus,
        createdAt: now,
      });
    } else {
      tx.update(mpLockRef, { status: params.providerStatus, updatedAt: now });
    }

    tx.update(subPayRef, {
      mpPaymentId: params.mpPaymentId,
      status: params.providerStatus,
      paidAt: params.providerStatus === 'approved' ? params.paidAt ?? now : subPayData['paidAt'] ?? null,
    });
    tx.update(shopRef, {
      plan,
      subscriptionStatus: nextShopStatus,
      subscriptionExpiresAt: nextExpires,
      updatedAt: now,
    });
    tx.create(driver.doc(`barbershops/${params.barbershopId}/auditLogs/${auditId}`), {
      id: auditId,
      barbershopId: params.barbershopId,
      userId: null,
      actorName: 'Mercado Pago Webhook',
      actorRole: 'integration',
      module: 'assinatura',
      action: `subscription.webhook_${params.providerStatus}`,
      entityType: 'subscription_payment',
      entityId: String(params.subscriptionPaymentId),
      afterJson: {
        mpPaymentId: params.mpPaymentId,
        providerStatus: params.providerStatus,
        nextShopStatus,
      },
      createdAt: now,
    });

    return {
      applied: true,
      reason: 'applied',
      subscriptionStatus: nextShopStatus,
      subscriptionExpiresAt: nextExpires,
    };
  }, 'webhook.mercadoPagoAtomic');
}
