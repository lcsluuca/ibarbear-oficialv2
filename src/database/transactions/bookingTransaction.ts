import type { FinanceConfig, PaymentMethod } from '../../types/index.ts';
import {
  DEFAULT_TIMEZONE,
  getDayKey,
  getTodayKeyInZone,
  isWindowAllowedForDay,
} from '../../utils/scheduling.ts';
import { stripUndefinedFields } from '../adapters/firestoreAdapters.ts';
import type { AppointmentEntity } from '../interfaces/repositories.ts';
import type { FirestoreDriver } from '../providers/firestore/client.ts';
import {
  assertIntegerCents,
  assertTenantOwnership,
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../validators/databaseValidators.ts';

interface SlotReservationItem {
  appointmentId: number;
  startMinutes: number;
  endMinutes: number;
}

function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

export interface BookAppointmentFirestoreInput {
  barbershopId: number;
  professionalId: number;
  serviceId: number;
  clientId?: number | null;
  clientName: string;
  clientWhatsapp: string;
  clientEmail?: string | null;
  notes?: string;
  date: string; // YYYY-MM-DD
  startMinutes: number;
  paymentMethod?: PaymentMethod;
  source?: 'public' | 'admin';
  allowPast?: boolean;
  actorUserId?: number | null;
  actorName?: string;
}

export async function bookAppointmentFirestoreAtomic(
  driver: FirestoreDriver,
  input: BookAppointmentFirestoreInput,
): Promise<AppointmentEntity> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) {
    throw new ValidationError('Data inválida para agendamento (esperado YYYY-MM-DD).');
  }
  if (!Number.isInteger(input.startMinutes) || input.startMinutes < 0 || input.startMinutes >= 1440) {
    throw new ValidationError('Horário inicial inválido.');
  }

  return driver.runTransaction(async (tx) => {
    const shopRef = driver.doc(`barbershops/${input.barbershopId}`);
    const profRef = driver.doc(`barbershops/${input.barbershopId}/professionals/${input.professionalId}`);
    const svcRef = driver.doc(`barbershops/${input.barbershopId}/services/${input.serviceId}`);
    const slotRef = driver.doc(
      `barbershops/${input.barbershopId}/slotReservations/${input.professionalId}_${input.date}`,
    );
    const seqRef = driver.doc('systemSettings/sequences');

    const [shopSnap, profSnap, svcSnap, slotSnap, seqSnap] = await tx.getAll(
      shopRef,
      profRef,
      svcRef,
      slotRef,
      seqRef,
    );

    if (!shopSnap.exists) throw new NotFoundError('Barbearia não encontrada.');
    if (!profSnap.exists) throw new NotFoundError('Profissional não encontrado.');
    if (!svcSnap.exists) throw new NotFoundError('Serviço não encontrado.');

    const shopData = shopSnap.data()!;
    const profData = profSnap.data()!;
    const svcData = svcSnap.data()!;

    assertTenantOwnership(input.barbershopId, Number(profData['barbershopId']), 'profissional');
    assertTenantOwnership(input.barbershopId, Number(svcData['barbershopId']), 'serviço');

    if (profData['isActive'] === false) {
      throw new ValidationError('Profissional inativo para novos agendamentos.');
    }
    if (svcData['isActive'] === false) {
      throw new ValidationError('Serviço indisponível para agendamento.');
    }

    const duration = Number(svcData['durationMinutes'] ?? 30);
    const priceCents = assertIntegerCents(Number(svcData['priceCents'] ?? 0), 'priceCents');
    const endMinutes = input.startMinutes + duration;

    const tz = String(shopData['timezone'] || DEFAULT_TIMEZONE);
    const todayKey = getTodayKeyInZone(tz);
    if (!input.allowPast && input.date < todayKey) {
      throw new ValidationError('Não é permitido agendar em datas passadas.');
    }

    const dayKey = getDayKey(input.date);
    const shopHours = shopData['businessHoursJson'] as Record<
      string,
      { enabled: boolean; open: string; close: string; breakStart?: string; breakEnd?: string }
    >;
    const profHours = profData['workHoursJson'] as Record<
      string,
      { enabled: boolean; open: string; close: string; breakStart?: string; breakEnd?: string }
    >;

    if (shopHours && !isWindowAllowedForDay(input.startMinutes, endMinutes, shopHours[dayKey])) {
      throw new ConflictError('Horário fora do funcionamento do estabelecimento.');
    }
    if (profHours && !isWindowAllowedForDay(input.startMinutes, endMinutes, profHours[dayKey])) {
      throw new ConflictError('Profissional indisponível ou em pausa neste horário.');
    }

    const existingSlots: SlotReservationItem[] =
      slotSnap.exists && Array.isArray(slotSnap.data()?.['slots'])
        ? (slotSnap.data()!['slots'] as SlotReservationItem[])
        : [];

    const clash = existingSlots.find((s) =>
      overlaps(input.startMinutes, endMinutes, s.startMinutes, s.endMinutes),
    );
    if (clash) {
      throw new ConflictError(
        'Conflito de horário: este profissional já possui atendimento reservado neste intervalo.',
      );
    }

    const seqData = seqSnap.exists ? seqSnap.data() || {} : {};
    const apptId = Number(seqData['appointments'] ?? 0) + 1;
    const auditId = Number(seqData['auditLogs'] ?? 0) + 1;
    const outboxId = Number(seqData['outboxEvents'] ?? 0) + 1;
    const now = new Date();
    const code = `AGD-${String(apptId).padStart(5, '0')}`;

    const entity: AppointmentEntity = {
      id: apptId,
      legacyId: apptId,
      code,
      barbershopId: input.barbershopId,
      professionalId: input.professionalId,
      serviceId: input.serviceId,
      clientId: input.clientId ?? null,
      serviceNameSnapshot: String(svcData['name'] ?? 'Serviço'),
      priceCentsSnapshot: priceCents,
      durationMinutesSnapshot: duration,
      commissionRateSnapshot: Number(
        svcData['defaultCommissionRate'] ?? profData['commissionRate'] ?? 50,
      ),
      cardFeeRateSnapshot: Number(profData['cardFeeRate'] ?? 0),
      deductCardFeeSnapshot: Boolean(profData['deductCardFee'] ?? false),
      paymentMethod: input.paymentMethod ?? 'pending',
      paymentStatus: 'unpaid',
      clientName: input.clientName.trim(),
      clientWhatsapp: input.clientWhatsapp.trim(),
      clientEmail: input.clientEmail ?? null,
      notes: input.notes ?? '',
      date: input.date,
      startMinutes: input.startMinutes,
      endMinutes,
      originalDate: input.date,
      originalStartMinutes: input.startMinutes,
      effectiveDate: null,
      effectiveStartMinutes: null,
      effectiveCompletedAt: null,
      anticipatedByUserId: null,
      anticipationReason: null,
      status: 'confirmed',
      source: input.source ?? 'public',
      createdAt: now,
      updatedAt: now,
    };

    tx.set(
      seqRef,
      { ...seqData, appointments: apptId, auditLogs: auditId, outboxEvents: outboxId, updatedAt: now },
      { merge: true },
    );
    tx.set(
      slotRef,
      {
        barbershopId: input.barbershopId,
        professionalId: input.professionalId,
        date: input.date,
        slots: [
          ...existingSlots,
          { appointmentId: apptId, startMinutes: input.startMinutes, endMinutes },
        ],
        updatedAt: now,
      },
      { merge: true },
    );
    tx.create(
      driver.doc(`barbershops/${input.barbershopId}/appointments/${apptId}`),
      stripUndefinedFields({ ...entity }),
    );
    tx.create(driver.doc(`barbershops/${input.barbershopId}/auditLogs/${auditId}`), {
      id: auditId,
      barbershopId: input.barbershopId,
      userId: input.actorUserId ?? null,
      actorName: input.actorName ?? input.clientName,
      actorRole: input.source === 'admin' ? 'team' : 'client',
      module: 'agenda',
      action: 'appointment.created',
      entityType: 'appointment',
      entityId: String(apptId),
      afterJson: { code, date: input.date, startMinutes: input.startMinutes, endMinutes },
      isSandbox: Boolean(shopData['isSandbox']),
      createdAt: now,
    });
    tx.create(driver.doc(`barbershops/${input.barbershopId}/outboxEvents/${outboxId}`), {
      id: outboxId,
      eventType: 'appointment.created',
      aggregateType: 'appointment',
      aggregateId: String(apptId),
      payload: { code, date: input.date, startMinutes: input.startMinutes },
      status: 'pending',
      createdAt: now,
    });

    return entity;
  }, 'booking.createAtomic');
}

export async function rescheduleAppointmentFirestoreAtomic(
  driver: FirestoreDriver,
  params: {
    barbershopId: number;
    appointmentId: number;
    targetProfessionalId: number;
    targetDate: string;
    targetStartMinutes: number;
    actorUserId?: number | null;
    actorName?: string;
  },
): Promise<AppointmentEntity> {
  return driver.runTransaction(async (tx) => {
    const shopRef = driver.doc(`barbershops/${params.barbershopId}`);
    const apptRef = driver.doc(
      `barbershops/${params.barbershopId}/appointments/${params.appointmentId}`,
    );
    const profRef = driver.doc(
      `barbershops/${params.barbershopId}/professionals/${params.targetProfessionalId}`,
    );
    const seqRef = driver.doc('systemSettings/sequences');

    const [shopSnap, apptSnap, profSnap, seqSnap] = await tx.getAll(
      shopRef,
      apptRef,
      profRef,
      seqRef,
    );
    if (!shopSnap.exists) throw new NotFoundError('Barbearia não encontrada.');
    if (!apptSnap.exists) throw new NotFoundError('Agendamento não encontrado.');
    if (!profSnap.exists) throw new NotFoundError('Profissional de destino não encontrado.');

    const apptData = apptSnap.data()!;
    assertTenantOwnership(params.barbershopId, Number(apptData['barbershopId']), 'agendamento');

    const oldKey = `${apptData['professionalId']}_${apptData['date']}`;
    const newKey = `${params.targetProfessionalId}_${params.targetDate}`;
    const oldSlotRef = driver.doc(`barbershops/${params.barbershopId}/slotReservations/${oldKey}`);
    const newSlotRef = driver.doc(`barbershops/${params.barbershopId}/slotReservations/${newKey}`);
    const oldSlotSnap = await tx.get(oldSlotRef);
    const newSlotSnap = oldKey === newKey ? oldSlotSnap : await tx.get(newSlotRef);

    const duration = Number(apptData['durationMinutesSnapshot'] ?? 30);
    const targetEndMinutes = params.targetStartMinutes + duration;

    const newSlotsRaw: SlotReservationItem[] =
      newSlotSnap.exists && Array.isArray(newSlotSnap.data()?.['slots'])
        ? (newSlotSnap.data()!['slots'] as SlotReservationItem[])
        : [];
    const newSlotsWithoutSelf = newSlotsRaw.filter(
      (s) => s.appointmentId !== params.appointmentId,
    );
    const clash = newSlotsWithoutSelf.find((s) =>
      overlaps(params.targetStartMinutes, targetEndMinutes, s.startMinutes, s.endMinutes),
    );
    if (clash) {
      throw new ConflictError('Novo horário indisponível: conflito com outro atendimento.');
    }

    const seqData = seqSnap.exists ? seqSnap.data() || {} : {};
    const auditId = Number(seqData['auditLogs'] ?? 0) + 1;
    const now = new Date();

    tx.set(seqRef, { ...seqData, auditLogs: auditId, updatedAt: now }, { merge: true });
    if (oldKey !== newKey && oldSlotSnap.exists) {
      const oldSlots = Array.isArray(oldSlotSnap.data()?.['slots'])
        ? (oldSlotSnap.data()!['slots'] as SlotReservationItem[]).filter(
            (s) => s.appointmentId !== params.appointmentId,
          )
        : [];
      tx.set(oldSlotRef, { slots: oldSlots, updatedAt: now }, { merge: true });
    }
    tx.set(
      newSlotRef,
      {
        barbershopId: params.barbershopId,
        professionalId: params.targetProfessionalId,
        date: params.targetDate,
        slots: [
          ...newSlotsWithoutSelf,
          {
            appointmentId: params.appointmentId,
            startMinutes: params.targetStartMinutes,
            endMinutes: targetEndMinutes,
          },
        ],
        updatedAt: now,
      },
      { merge: true },
    );

    const nextDoc = {
      ...apptData,
      professionalId: params.targetProfessionalId,
      date: params.targetDate,
      startMinutes: params.targetStartMinutes,
      endMinutes: targetEndMinutes,
      updatedAt: now,
    };
    tx.update(apptRef, nextDoc);
    tx.create(driver.doc(`barbershops/${params.barbershopId}/auditLogs/${auditId}`), {
      id: auditId,
      barbershopId: params.barbershopId,
      userId: params.actorUserId ?? null,
      actorName: params.actorName ?? 'Operador',
      actorRole: 'team',
      module: 'agenda',
      action: 'appointment.rescheduled',
      entityType: 'appointment',
      entityId: String(params.appointmentId),
      beforeJson: {
        professionalId: apptData['professionalId'],
        date: apptData['date'],
        startMinutes: apptData['startMinutes'],
      },
      afterJson: {
        professionalId: params.targetProfessionalId,
        date: params.targetDate,
        startMinutes: params.targetStartMinutes,
      },
      isSandbox: Boolean(shopSnap.data()!['isSandbox']),
      createdAt: now,
    });

    return nextDoc as unknown as AppointmentEntity;
  }, 'booking.rescheduleAtomic');
}

export async function cancelAppointmentFirestoreAtomic(
  driver: FirestoreDriver,
  params: {
    barbershopId: number;
    appointmentId: number;
    reason?: string;
    actorUserId?: number | null;
    actorName?: string;
  },
): Promise<AppointmentEntity> {
  return driver.runTransaction(async (tx) => {
    const apptRef = driver.doc(
      `barbershops/${params.barbershopId}/appointments/${params.appointmentId}`,
    );
    const seqRef = driver.doc('systemSettings/sequences');
    const [apptSnap, seqSnap] = await tx.getAll(apptRef, seqRef);
    if (!apptSnap.exists) throw new NotFoundError('Agendamento não encontrado.');

    const apptData = apptSnap.data()!;
    assertTenantOwnership(params.barbershopId, Number(apptData['barbershopId']), 'agendamento');

    const slotRef = driver.doc(
      `barbershops/${params.barbershopId}/slotReservations/${apptData['professionalId']}_${apptData['date']}`,
    );
    const slotSnap = await tx.get(slotRef);

    const now = new Date();
    const seqData = seqSnap.exists ? seqSnap.data() || {} : {};
    const auditId = Number(seqData['auditLogs'] ?? 0) + 1;

    tx.set(seqRef, { ...seqData, auditLogs: auditId, updatedAt: now }, { merge: true });
    if (slotSnap.exists && Array.isArray(slotSnap.data()?.['slots'])) {
      const remaining = (slotSnap.data()!['slots'] as SlotReservationItem[]).filter(
        (s) => s.appointmentId !== params.appointmentId,
      );
      tx.set(slotRef, { slots: remaining, updatedAt: now }, { merge: true });
    }

    const updated = {
      ...apptData,
      status: 'canceled',
      updatedAt: now,
    };
    tx.update(apptRef, updated);
    tx.create(driver.doc(`barbershops/${params.barbershopId}/auditLogs/${auditId}`), {
      id: auditId,
      barbershopId: params.barbershopId,
      userId: params.actorUserId ?? null,
      actorName: params.actorName ?? 'Operador',
      actorRole: 'team',
      module: 'agenda',
      action: 'appointment.canceled',
      entityType: 'appointment',
      entityId: String(params.appointmentId),
      reason: params.reason ?? 'Cancelamento solicitado',
      createdAt: now,
    });
    return updated as unknown as AppointmentEntity;
  }, 'booking.cancelAtomic');
}

export type { FinanceConfig };
