import type { CashMovement, CashRegister, PaymentMethod } from '../../types/index.ts';
import { calculateCashRegisterTotals } from '../../utils/erpFinance.ts';
import { hashUniqueKey, stripUndefinedFields, toDate } from '../adapters/firestoreAdapters.ts';
import type { FirestoreDriver } from '../providers/firestore/client.ts';
import {
  assertIntegerCents,
  assertTenantOwnership,
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../validators/databaseValidators.ts';

export async function openCashRegisterFirestoreAtomic(
  driver: FirestoreDriver,
  params: {
    barbershopId: number;
    openingBalanceCents: number;
    openingNotes?: string;
    blindMode?: boolean;
    actorUserId?: number | null;
    actorName?: string;
  },
): Promise<CashRegister> {
  const openingCents = assertIntegerCents(params.openingBalanceCents, 'openingBalanceCents');

  return driver.runTransaction(async (tx) => {
    const activeRef = driver.doc(`barbershops/${params.barbershopId}/settings/activeCashRegister`);
    const seqRef = driver.doc('systemSettings/sequences');
    const [activeSnap, seqSnap] = await tx.getAll(activeRef, seqRef);

    if (activeSnap.exists && activeSnap.data()?.['cashRegisterId']) {
      throw new ConflictError('Já existe um caixa aberto nesta barbearia.');
    }

    const seqData = seqSnap.exists ? seqSnap.data() || {} : {};
    const regId = Number(seqData['cashRegisters'] ?? 0) + 1;
    const movId = Number(seqData['cashMovements'] ?? 0) + 1;
    const auditId = Number(seqData['auditLogs'] ?? 0) + 1;
    const now = new Date();
    const code = `CX-${String(regId).padStart(4, '0')}`;

    const reg: CashRegister = {
      id: regId,
      barbershopId: params.barbershopId,
      code,
      status: 'open',
      openedByUserId: params.actorUserId ?? null,
      openedByName: params.actorName ?? 'Operador',
      openedAt: now.toISOString(),
      openingBalanceCents: openingCents,
      openingNotes: params.openingNotes ?? '',
      closedByUserId: null,
      closedByName: null,
      closedAt: null,
      expectedCashCents: openingCents,
      countedCashCents: null,
      divergenceCents: null,
      divergenceReason: null,
      blindMode: Boolean(params.blindMode),
      denominationsJson: null,
      alertsSnapshotJson: null,
      approvedByUserId: null,
      approvedByName: null,
      summaryJson: null,
    };

    tx.set(
      seqRef,
      { ...seqData, cashRegisters: regId, cashMovements: movId, auditLogs: auditId, updatedAt: now },
      { merge: true },
    );
    tx.set(activeRef, { cashRegisterId: regId, code, openedAt: now });
    tx.create(
      driver.doc(`barbershops/${params.barbershopId}/cashRegisters/${regId}`),
      stripUndefinedFields({ ...reg, openedAt: now }),
    );
    tx.create(driver.doc(`barbershops/${params.barbershopId}/cashMovements/${movId}`), {
      id: movId,
      barbershopId: params.barbershopId,
      cashRegisterId: regId,
      type: 'opening',
      method: 'cash',
      amountCents: openingCents,
      netAmountCents: openingCents,
      feeCents: 0,
      settled: true,
      reason: 'Abertura de caixa',
      originOrDest: params.actorName ?? 'Operador',
      referenceType: 'cash_register',
      referenceId: String(regId),
      createdByUserId: params.actorUserId ?? null,
      createdByName: params.actorName ?? 'Operador',
      createdAt: now,
    });
    tx.create(driver.doc(`barbershops/${params.barbershopId}/auditLogs/${auditId}`), {
      id: auditId,
      barbershopId: params.barbershopId,
      userId: params.actorUserId ?? null,
      actorName: params.actorName ?? 'Operador',
      actorRole: 'owner',
      module: 'caixa',
      action: 'cash_register.opened',
      entityType: 'cash_register',
      entityId: String(regId),
      afterJson: { code, openingBalanceCents: openingCents },
      createdAt: now,
    });

    return reg;
  }, 'cash.openAtomic');
}

export async function recordCashMovementFirestoreAtomic(
  driver: FirestoreDriver,
  params: {
    barbershopId: number;
    cashRegisterId: number;
    type: 'manual_in' | 'manual_out' | 'bleed' | 'supply' | 'adjustment';
    method?: PaymentMethod;
    amountCents: number;
    reason: string;
    originOrDest?: string;
    idempotencyKey?: string;
    actorUserId?: number | null;
    actorName?: string;
  },
): Promise<CashMovement> {
  const amount = assertIntegerCents(
    params.amountCents,
    'amountCents',
    params.type === 'adjustment',
  );
  if (amount === 0 || (params.type !== 'adjustment' && amount < 0)) {
    throw new ValidationError('Valor da movimentação de caixa inválido.');
  }
  if (!params.reason.trim()) {
    throw new ValidationError('Informe o motivo da movimentação de caixa.');
  }

  return driver.runTransaction(async (tx) => {
    const regRef = driver.doc(`barbershops/${params.barbershopId}/cashRegisters/${params.cashRegisterId}`);
    const seqRef = driver.doc('systemSettings/sequences');
    const idemRef = params.idempotencyKey
      ? driver.doc(`uniqueConstraints/${hashUniqueKey(`cash_mov:${params.barbershopId}`, params.idempotencyKey)}`)
      : null;

    const reads = await tx.getAll(regRef, seqRef, ...(idemRef ? [idemRef] : []));
    const regSnap = reads[0];
    const seqSnap = reads[1];
    const idemSnap = idemRef ? reads[2] : null;

    if (!regSnap.exists) throw new NotFoundError('Caixa não encontrado.');
    const regData = regSnap.data()!;
    assertTenantOwnership(params.barbershopId, Number(regData['barbershopId']), 'caixa');
    if (regData['status'] !== 'open') {
      throw new ConflictError('Movimentações só são permitidas com o caixa aberto.');
    }

    if (idemSnap && idemSnap.exists) {
      const target = String(idemSnap.data()!['targetPath']);
      const existing = await tx.get(driver.doc(target));
      if (existing.exists) return existing.data() as unknown as CashMovement;
    }

    const seqData = seqSnap.exists ? seqSnap.data() || {} : {};
    const movId = Number(seqData['cashMovements'] ?? 0) + 1;
    const now = new Date();
    const movPath = `barbershops/${params.barbershopId}/cashMovements/${movId}`;

    const movement: CashMovement = {
      id: movId,
      barbershopId: params.barbershopId,
      cashRegisterId: params.cashRegisterId,
      type: params.type,
      method: params.method ?? 'cash',
      amountCents: amount,
      netAmountCents: amount,
      feeCents: 0,
      settled: true,
      reason: params.reason.trim(),
      originOrDest: params.originOrDest ?? '',
      referenceType: 'manual',
      referenceId: null,
      createdByUserId: params.actorUserId ?? null,
      createdByName: params.actorName ?? 'Operador',
      createdAt: now.toISOString(),
    };

    tx.set(seqRef, { ...seqData, cashMovements: movId, updatedAt: now }, { merge: true });
    if (idemRef) {
      tx.create(idemRef, { scope: `cash_mov:${params.barbershopId}`, targetPath: movPath, createdAt: now });
    }
    tx.create(driver.doc(movPath), stripUndefinedFields({ ...movement, createdAt: now }));
    return movement;
  }, 'cash.movementAtomic');
}

export async function closeCashRegisterFirestoreAtomic(
  driver: FirestoreDriver,
  params: {
    barbershopId: number;
    cashRegisterId: number;
    countedCashCents: number;
    divergenceReason?: string | null;
    denominationsJson?: Record<string, number> | null;
    actorUserId?: number | null;
    actorName?: string;
  },
): Promise<CashRegister> {
  const countedCents = assertIntegerCents(params.countedCashCents, 'countedCashCents');

  return driver.runTransaction(async (tx) => {
    const regRef = driver.doc(`barbershops/${params.barbershopId}/cashRegisters/${params.cashRegisterId}`);
    const activeRef = driver.doc(`barbershops/${params.barbershopId}/settings/activeCashRegister`);
    const seqRef = driver.doc('systemSettings/sequences');
    const movQuery = driver
      .collection(`barbershops/${params.barbershopId}/cashMovements`)
      .where('cashRegisterId', '==', params.cashRegisterId);

    const [regSnap, activeSnap, seqSnap, movSnap] = await Promise.all([
      tx.get(regRef),
      tx.get(activeRef),
      tx.get(seqRef),
      tx.getQuery(movQuery),
    ]);

    if (!regSnap.exists) throw new NotFoundError('Caixa não encontrado.');
    const regData = regSnap.data()!;
    assertTenantOwnership(params.barbershopId, Number(regData['barbershopId']), 'caixa');
    if (regData['status'] !== 'open') {
      throw new ConflictError('Este caixa já está fechado.');
    }

    const movements: CashMovement[] = movSnap.docs.map((d) => {
      const m = d.data()!;
      return {
        id: Number(m['id']),
        barbershopId: Number(m['barbershopId']),
        cashRegisterId: Number(m['cashRegisterId']),
        type: m['type'] as CashMovement['type'],
        method: m['method'] as CashMovement['method'],
        amountCents: Number(m['amountCents'] ?? 0),
        netAmountCents: Number(m['netAmountCents'] ?? 0),
        feeCents: Number(m['feeCents'] ?? 0),
        settled: Boolean(m['settled'] ?? true),
        reason: String(m['reason'] ?? ''),
        originOrDest: String(m['originOrDest'] ?? ''),
        referenceType: (m['referenceType'] as string | null) ?? null,
        referenceId: (m['referenceId'] as string | null) ?? null,
        createdByUserId: m['createdByUserId'] ? Number(m['createdByUserId']) : null,
        createdByName: String(m['createdByName'] ?? ''),
        createdAt: toDate(m['createdAt']).toISOString(),
      };
    });

    const totals = calculateCashRegisterTotals(movements, Number(regData['openingBalanceCents'] ?? 0));
    const divergenceCents = countedCents - totals.expectedPhysicalCashCents;
    if (divergenceCents !== 0 && !(params.divergenceReason || '').trim()) {
      throw new ValidationError(
        `Divergência de ${divergenceCents} centavos detectada. Informe a justificativa do fechamento.`,
      );
    }

    const seqData = seqSnap.exists ? seqSnap.data() || {} : {};
    const auditId = Number(seqData['auditLogs'] ?? 0) + 1;
    const now = new Date();

    const closedReg: CashRegister = {
      id: params.cashRegisterId,
      barbershopId: params.barbershopId,
      code: String(regData['code']),
      status: 'closed',
      openedByUserId: regData['openedByUserId'] ? Number(regData['openedByUserId']) : null,
      openedByName: String(regData['openedByName'] ?? ''),
      openedAt: toDate(regData['openedAt']).toISOString(),
      openingBalanceCents: Number(regData['openingBalanceCents'] ?? 0),
      openingNotes: String(regData['openingNotes'] ?? ''),
      closedByUserId: params.actorUserId ?? null,
      closedByName: params.actorName ?? 'Operador',
      closedAt: now.toISOString(),
      expectedCashCents: totals.expectedPhysicalCashCents,
      countedCashCents: countedCents,
      divergenceCents,
      divergenceReason: params.divergenceReason ?? null,
      blindMode: Boolean(regData['blindMode']),
      denominationsJson: params.denominationsJson ?? null,
      alertsSnapshotJson: [],
      approvedByUserId: params.actorUserId ?? null,
      approvedByName: params.actorName ?? 'Operador',
      summaryJson: totals as unknown as Record<string, unknown>,
    };

    tx.set(seqRef, { ...seqData, auditLogs: auditId, updatedAt: now }, { merge: true });
    if (activeSnap.exists && Number(activeSnap.data()?.['cashRegisterId']) === params.cashRegisterId) {
      tx.delete(activeRef);
    }
    tx.update(
      regRef,
      stripUndefinedFields({
        ...closedReg,
        openedAt: toDate(regData['openedAt']),
        closedAt: now,
      }),
    );
    tx.create(driver.doc(`barbershops/${params.barbershopId}/auditLogs/${auditId}`), {
      id: auditId,
      barbershopId: params.barbershopId,
      userId: params.actorUserId ?? null,
      actorName: params.actorName ?? 'Operador',
      actorRole: 'owner',
      module: 'caixa',
      action: 'cash_register.closed',
      entityType: 'cash_register',
      entityId: String(params.cashRegisterId),
      afterJson: {
        expectedCashCents: totals.expectedPhysicalCashCents,
        countedCashCents: countedCents,
        divergenceCents,
      },
      createdAt: now,
    });

    return closedReg;
  }, 'cash.closeAtomic');
}
