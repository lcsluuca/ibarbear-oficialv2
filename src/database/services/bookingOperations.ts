import crypto from 'node:crypto';
import { normalizePhone } from '../../utils/crm.ts';
import { resolveFinanceConfig } from '../../utils/erpFinance.ts';
import {
  DEFAULT_TIMEZONE,
  computeAvailableSlots,
  findNextAvailableSlot,
  getDayKey,
  getTodayKeyInZone,
  getZonedDateParts,
  isProfessionalAvailable,
  isWindowAllowedForDay,
  pickBestProfessional,
} from '../../utils/scheduling.ts';
import type {
  AppointmentEntity,
  BarbershopEntity,
  ClientEntity,
  DatabaseContext,
} from '../interfaces/repositories.ts';
import { getHomologFirestoreDriver } from '../providers/firestore/client.ts';
import { stripUndefinedFields, toDate, toNullableDate } from '../adapters/firestoreAdapters.ts';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../validators/databaseValidators.ts';
import type { PaymentMethod } from '../../types/index.ts';
import { ensureOrderForAppointmentOp } from './erpOperations.ts';

function dateKeyToInt(dateKey: string): number {
  return Number(dateKey.replace(/-/g, '')) || 0;
}

function generateBookingCode(): string {
  return `AG-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function normalizeNameForCompare(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}


export function serializeAppointmentEntity(
  a: AppointmentEntity,
  prof?: { name: string; displayName?: string | null; photoUrl?: string | null } | null,
) {
  return {
    id: a.id,
    code: a.code,
    barbershopId: a.barbershopId,
    professionalId: a.professionalId,
    serviceId: a.serviceId,
    clientId: a.clientId,
    serviceNameSnapshot: a.serviceNameSnapshot,
    priceCentsSnapshot: a.priceCentsSnapshot,
    durationMinutesSnapshot: a.durationMinutesSnapshot,
    commissionRateSnapshot: a.commissionRateSnapshot,
    cardFeeRateSnapshot: a.cardFeeRateSnapshot,
    deductCardFeeSnapshot: a.deductCardFeeSnapshot,
    paymentMethod: a.paymentMethod,
    paymentStatus: a.paymentStatus,
    clientName: a.clientName,
    clientWhatsapp: a.clientWhatsapp,
    clientEmail: a.clientEmail,
    notes: a.notes,
    date: a.date,
    startMinutes: a.startMinutes,
    endMinutes: a.endMinutes,
    originalDate: a.originalDate,
    originalStartMinutes: a.originalStartMinutes,
    effectiveDate: a.effectiveDate,
    effectiveStartMinutes: a.effectiveStartMinutes,
    effectiveCompletedAt: a.effectiveCompletedAt ? a.effectiveCompletedAt.toISOString() : null,
    anticipatedByUserId: a.anticipatedByUserId,
    anticipationReason: a.anticipationReason,
    status: a.status,
    source: a.source,
    createdAt: a.createdAt.toISOString(),
    updatedAt: a.updatedAt.toISOString(),
    professionalName: prof?.name ?? 'Profissional',
    professionalDisplayName: prof?.displayName?.trim() || prof?.name || 'Profissional',
    professionalPhoto: prof?.photoUrl ?? null,
  };
}


export async function findOrCreateClientOp(
  ctx: DatabaseContext,
  params: {
    barbershopId: number;
    name: string;
    whatsapp: string;
    email?: string | null;
    preferredProfessionalId?: number | null;
    createdAt?: Date;
  },
): Promise<number> {

  const normPhone = normalizePhone(params.whatsapp);
  const cleanName = params.name.trim().slice(0, 120) || 'Cliente';
  const cleanEmail = params.email?.trim() || null;

  if (normPhone.length >= 8) {
    const existing = await ctx.clients.findByNormalizedPhone(params.barbershopId, normPhone);
    if (existing) {
      const existingNorm = normalizeNameForCompare(existing.name);
      const incomingNorm = normalizeNameForCompare(cleanName);
      const namesDiffer =
        existingNorm &&
        incomingNorm &&
        existingNorm !== incomingNorm &&
        !existingNorm.includes(incomingNorm) &&
        !incomingNorm.includes(existingNorm);

      const updates: Partial<ClientEntity> = {};
      let changed = false;
      if (!existing.email && cleanEmail) {
        updates.email = cleanEmail;
        changed = true;
      }
      if (namesDiffer && !existing.sharedPhoneFlag) {
        updates.sharedPhoneFlag = true;
        changed = true;
      }
      if (changed) {
        await ctx.clients.update(params.barbershopId, existing.id, updates);
      }
      return existing.id;
    }
  }

  const created = await ctx.clients.create({
    barbershopId: params.barbershopId,
    name: cleanName,
    whatsapp: params.whatsapp.trim().slice(0, 32),
    normalizedPhone: normPhone || cleanName.toLowerCase().slice(0, 32),
    email: cleanEmail,
    birthDate: null,
    photoUrl: null,
    notes: '',
    preferences: '',
    preferredProfessionalId: params.preferredProfessionalId ?? null,
    appointmentRemindersConsent: true,
    promoConsent: false,
    promoConsentAt: null,
    promoConsentSource: null,
    promoConsentBy: null,
    photoConsent: false,
    photoConsentAt: null,
    photoConsentSource: null,
    photoConsentBy: null,
    creditBalanceCents: 0,
    status: 'active',
    tagsJson: [],
    sharedPhoneFlag: false,
  });
  return created.id;
}

export async function backfillClientsForBarbershopOp(
  ctx: DatabaseContext,
  barbershopId: number,
): Promise<void> {

  const allApptsRes = await ctx.appointments.listByShop(barbershopId, { limit: 2000 });
  const unlinked = allApptsRes.items.filter((a) => !a.clientId);
  if (unlinked.length === 0) return;
  for (const appt of unlinked) {
    const clientId = await findOrCreateClientOp(ctx, {
      barbershopId,
      name: appt.clientName,
      whatsapp: appt.clientWhatsapp,
      email: appt.clientEmail,
      preferredProfessionalId: appt.professionalId,
      createdAt: appt.createdAt,
    });
    await ctx.appointments.updateStatus(barbershopId, appt.id, { clientId });
  }
}

export async function getAvailabilityOp(
  ctx: DatabaseContext,
  params: {
    shop: BarbershopEntity;
    date: string;
    serviceId: number;
    professionalId: number | null;
    ignoreAppointmentId?: number;
  },
) {

  const svc = await ctx.services.findById(params.shop.id, params.serviceId);
  if (!svc) return { slots: [], foundService: false };

  const [profs, dayApptsRes] = await Promise.all([
    ctx.professionals.listByShop(params.shop.id, true),
    ctx.appointments.listByShop(params.shop.id, { date: params.date, limit: 500 }),
  ]);

  const slots = computeAvailableSlots({
    date: params.date,
    durationMinutes: svc.durationMinutes,
    businessHours: params.shop.businessHoursJson,
    professionals: profs,
    existingAppointments: dayApptsRes.items.map((a) => ({ ...a, status: a.status as 'pending' })),
    preferredProfessionalId: params.professionalId,
    ignoreAppointmentId: params.ignoreAppointmentId,
    timeZone: DEFAULT_TIMEZONE,
    stepMinutes: 15,
  });
  return { slots, foundService: true };
}

export async function getNextAvailableOp(
  ctx: DatabaseContext,
  params: {
    shop: BarbershopEntity;
    serviceId: number;
    professionalId: number | null;
    now?: Date;
  },
) {
  const now = params.now ?? new Date();
  const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE, now);


  const svc = await ctx.services.findById(params.shop.id, params.serviceId);
  if (!svc || !svc.isActive) return { next: null, todayKey };

  const [profs, allApptsRes] = await Promise.all([
    ctx.professionals.listByShop(params.shop.id, true),
    ctx.appointments.listByShop(params.shop.id, { startDate: todayKey, limit: 2000 }),
  ]);
  const upcoming = allApptsRes.items.filter((a) => a.date >= todayKey);

  const next = findNextAvailableSlot({
    durationMinutes: svc.durationMinutes,
    businessHours: params.shop.businessHoursJson,
    professionals: profs,
    existingAppointments: upcoming.map((a) => ({ ...a, status: a.status as 'pending' })),
    preferredProfessionalId: params.professionalId,
    now,
    timeZone: DEFAULT_TIMEZONE,
    maxDaysAhead: 30,
    stepMinutes: 15,
  });
  return { next, todayKey };
}

interface SlotReservationItem {
  appointmentId: number;
  startMinutes: number;
  endMinutes: number;
}

function slotsOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

export async function bookAppointmentOp(
  ctx: DatabaseContext,
  params: {
    shop: BarbershopEntity;
    serviceId: number;
    professionalId: number | null;
    date: string;
    startMinutes: number;
    clientName: string;
    clientWhatsapp: string;
    clientEmail?: string | null;
    notes?: string;
    paymentMethod?: PaymentMethod;
    source: 'public' | 'admin';
    status: 'pending' | 'confirmed';
    allowPast?: boolean;
    actorUserId?: number | null;
    actorName?: string;
  },
): Promise<{ status: 201; appointment: ReturnType<typeof serializeAppointmentEntity> } | { status: 400 | 404 | 409; error: string }> {
  const {
    shop,
    serviceId,
    professionalId,
    date,
    startMinutes,
    clientName,
    clientWhatsapp,
    clientEmail,
    notes = '',
    paymentMethod = 'pix',
    source,
    status,
    allowPast = false,
  } = params;


  // Firestore atomic booking (handles both explicit professionalId and auto-pick null)
  const driver = ctx.firestoreDriver ?? getHomologFirestoreDriver();
  try {
    const preClientId = await findOrCreateClientOp(ctx, {
      barbershopId: shop.id,
      name: clientName,
      whatsapp: clientWhatsapp,
      email: clientEmail || null,
      preferredProfessionalId: professionalId ?? null,
    });

    const booked = await driver.runTransaction(async (tx) => {
      const shopRef = driver.doc(`barbershops/${shop.id}`);
      const svcRef = driver.doc(`barbershops/${shop.id}/services/${serviceId}`);
      const seqRef = driver.doc('systemSettings/sequences');
      const profQuery = driver
        .collection(`barbershops/${shop.id}/professionals`)
        .where('isActive', '==', true);
      const dayApptQuery = driver
        .collection(`barbershops/${shop.id}/appointments`)
        .where('date', '==', date);

      const [shopSnap, svcSnap, seqSnap, profSnapList, dayApptSnapList] = await Promise.all([
        tx.get(shopRef),
        tx.get(svcRef),
        tx.get(seqRef),
        tx.getQuery(profQuery),
        tx.getQuery(dayApptQuery),
      ]);

      if (!shopSnap.exists) throw new NotFoundError('Barbearia não encontrada.');
      if (!svcSnap.exists || svcSnap.data()?.['isActive'] === false) {
        throw new NotFoundError('Serviço indisponível ou não encontrado.');
      }

      const shopData = shopSnap.data()!;
      const svcData = svcSnap.data()!;
      const duration = Number(svcData['durationMinutes'] ?? 30);
      const priceCents = Math.round(Number(svcData['priceCents'] ?? 0));
      const endMinutes = startMinutes + duration;

      const zonedNow = getZonedDateParts(new Date(), DEFAULT_TIMEZONE);
      const todayKey = zonedNow.dateKey;
      if (!allowPast && (date < todayKey || (date === todayKey && startMinutes <= zonedNow.minutes))) {
        throw new ValidationError('Não é possível agendar em um horário que já passou.');
      }

      const dayKey = getDayKey(date);
      const shopHours = (shopData['businessHoursJson'] ?? shop.businessHoursJson) as typeof shop.businessHoursJson;
      if (!isWindowAllowedForDay(startMinutes, endMinutes, shopHours[dayKey])) {
        throw new ConflictError('Horário fora do funcionamento ou em intervalo do estabelecimento.');
      }

      const activeProfs: Array<Record<string, unknown> & { id: number }> = profSnapList.docs
        .map((d): Record<string, unknown> & { id: number } => {
          const data = d.data()! as Record<string, unknown>;
          return { ...data, id: Number(data['id']) };
        })
        .filter((p) => p['isActive'] !== false);

      const dayAppts = dayApptSnapList.docs.map((d) => {
        const a = d.data()!;
        return {
          id: Number(a['id']),
          professionalId: Number(a['professionalId']),
          date: String(a['date']),
          startMinutes: Number(a['startMinutes']),
          endMinutes: Number(a['endMinutes']),
          status: String(a['status'] ?? 'pending') as 'pending',
        };
      });

      let chosenProfData: Record<string, unknown> | null = null;
      let chosenProfId: number | null = null;

      if (professionalId !== null) {
        const found = activeProfs.find((p) => Number(p['id']) === professionalId) ?? null;
        if (!found) throw new NotFoundError('Profissional indisponível.');
        chosenProfData = found;
        chosenProfId = Number(found['id']);
      } else {
        const availableIds = activeProfs
          .filter((p) =>
            isProfessionalAvailable(
              {
                id: Number(p['id']),
                isActive: true,
                workHoursJson: (p['workHoursJson'] as typeof shop.businessHoursJson) ?? shopHours,
              },
              date,
              startMinutes,
              endMinutes,
              shopHours,
              dayAppts,
            ),
          )
          .map((p) => Number(p['id']));
        const pickedId = pickBestProfessional(availableIds, date, dayAppts);
        const found = activeProfs.find((p) => Number(p['id']) === pickedId) ?? null;
        if (!found) {
          throw new ConflictError('Nenhum profissional disponível neste horário. Tente outro horário.');
        }
        chosenProfData = found;
        chosenProfId = Number(found['id']);
      }

      const slotRef = driver.doc(`barbershops/${shop.id}/slotReservations/${chosenProfId}_${date}`);
      const slotSnap = await tx.get(slotRef);

      const profWorkHours = (chosenProfData['workHoursJson'] as typeof shop.businessHoursJson) ?? shopHours;
      const okProf = isProfessionalAvailable(
        { id: chosenProfId, isActive: true, workHoursJson: profWorkHours },
        date,
        startMinutes,
        endMinutes,
        shopHours,
        dayAppts,
      );
      if (!okProf) {
        throw new ConflictError('Este horário acabou de ser ocupado. Escolha outro horário disponível.');
      }

      const existingSlots: SlotReservationItem[] =
        slotSnap.exists && Array.isArray(slotSnap.data()?.['slots'])
          ? (slotSnap.data()!['slots'] as SlotReservationItem[])
          : [];
      const slotClash = existingSlots.find((s) =>
        slotsOverlap(startMinutes, endMinutes, s.startMinutes, s.endMinutes),
      );
      if (slotClash) {
        throw new ConflictError('Este horário acabou de ser ocupado. Escolha outro horário disponível.');
      }

      const seqData = seqSnap.exists ? seqSnap.data() || {} : {};
      const apptId = Number(seqData['appointments'] ?? 0) + 1;
      const auditId = Number(seqData['auditLogs'] ?? 0) + 1;
      const outboxId = Number(seqData['outboxEvents'] ?? 0) + 1;
      const now = new Date();
      const code = generateBookingCode();

      const entity: AppointmentEntity = {
        id: apptId,
        legacyId: apptId,
        code,
        barbershopId: shop.id,
        professionalId: chosenProfId,
        serviceId: Number(svcData['id'] ?? serviceId),
        clientId: preClientId,
        serviceNameSnapshot: String(svcData['name'] ?? 'Serviço'),
        priceCentsSnapshot: priceCents,
        durationMinutesSnapshot: duration,
        commissionRateSnapshot: Number(chosenProfData['commissionRate'] ?? svcData['defaultCommissionRate'] ?? 50),
        cardFeeRateSnapshot: Number(chosenProfData['cardFeeRate'] ?? 0),
        deductCardFeeSnapshot: Boolean(chosenProfData['deductCardFee'] ?? false),
        paymentMethod,
        paymentStatus: 'unpaid',
        clientName: clientName.trim(),
        clientWhatsapp: clientWhatsapp.trim(),
        clientEmail: clientEmail || null,
        notes,
        date,
        startMinutes,
        endMinutes,
        originalDate: date,
        originalStartMinutes: startMinutes,
        effectiveDate: null,
        effectiveStartMinutes: null,
        effectiveCompletedAt: null,
        anticipatedByUserId: null,
        anticipationReason: null,
        status,
        source,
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
          barbershopId: shop.id,
          professionalId: chosenProfId,
          date,
          slots: [...existingSlots, { appointmentId: apptId, startMinutes, endMinutes }],
          updatedAt: now,
        },
        { merge: true },
      );
      tx.create(
        driver.doc(`barbershops/${shop.id}/appointments/${apptId}`),
        stripUndefinedFields({ ...entity }),
      );
      tx.create(driver.doc(`barbershops/${shop.id}/auditLogs/${auditId}`), {
        id: auditId,
        barbershopId: shop.id,
        userId: params.actorUserId ?? null,
        actorName: params.actorName ?? clientName,
        actorRole: source === 'admin' ? 'team' : 'client',
        module: 'agenda',
        action: 'appointment.created',
        entityType: 'appointment',
        entityId: String(apptId),
        afterJson: { code, date, startMinutes, endMinutes },
        isSandbox: Boolean(shopData['isSandbox']),
        createdAt: now,
      });
      tx.create(driver.doc(`barbershops/${shop.id}/outboxEvents/${outboxId}`), {
        id: outboxId,
        eventType: 'appointment.created',
        aggregateType: 'appointment',
        aggregateId: String(apptId),
        payload: { code, date, startMinutes },
        status: 'pending',
        createdAt: now,
      });

      return {
        entity,
        prof: {
          name: String(chosenProfData['name'] ?? 'Profissional'),
          displayName: (chosenProfData['displayName'] as string | null) ?? null,
          photoUrl: (chosenProfData['photoUrl'] as string | null) ?? null,
        },
      };
    }, 'booking.createAtomic');

    return {
      status: 201 as const,
      appointment: serializeAppointmentEntity(booked.entity, booked.prof),
    };
  } catch (err) {
    if (err instanceof NotFoundError) return { status: 404 as const, error: err.message };
    if (err instanceof ValidationError) return { status: 400 as const, error: err.message };
    if (err instanceof ConflictError) return { status: 409 as const, error: err.message };
    throw err;
  }
}

export async function updateAppointmentOp(
  ctx: DatabaseContext,
  params: {
    shop: BarbershopEntity;
    appointmentId: number;
    actorUserId: number | null;
    patch: {
      status?: AppointmentEntity['status'];
      paymentMethod?: PaymentMethod;
      notes?: string;
      date?: string;
      startMinutes?: number;
      professionalId?: number;
      anticipate?: boolean;
      anticipationReason?: string;
    };
  },
): Promise<
  | { status: 200; appointment: ReturnType<typeof serializeAppointmentEntity>; isAnticipated: boolean }
  | { status: 404 | 409; error: string; code?: string }
> {
  const { shop, appointmentId, actorUserId, patch: d } = params;
  const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE);
  const nowParts = getZonedDateParts(new Date(), DEFAULT_TIMEZONE);
  const finConfig = resolveFinanceConfig(shop.financeConfigJson);


  // Firestore path
  const driver = ctx.firestoreDriver ?? getHomologFirestoreDriver();
  try {
    const out = await driver.runTransaction(async (tx) => {
      const apptRef = driver.doc(`barbershops/${shop.id}/appointments/${appointmentId}`);
      const apptSnap = await tx.get(apptRef);
      if (!apptSnap.exists) throw new NotFoundError('Agendamento não encontrado.');

      const existing = apptSnap.data()!;
      const existingStatus = String(existing['status'] ?? 'confirmed') as AppointmentEntity['status'];
      const existingDate = String(existing['date']);
      const existingStart = Number(existing['startMinutes']);
      const duration = Number(existing['durationMinutesSnapshot'] ?? 30);
      const existingProfId = Number(existing['professionalId']);

      const targetDate = d.date ?? existingDate;
      const targetStart = d.startMinutes ?? existingStart;
      const targetEnd = targetStart + duration;
      const targetProfId = d.professionalId ?? existingProfId;
      const isRescheduling =
        targetDate !== existingDate || targetStart !== existingStart || targetProfId !== existingProfId;

      let isAnticipated = false;
      if (d.status === 'completed' && targetDate > todayKey) {
        const reason = d.anticipationReason?.trim() ?? '';
        if (!d.anticipate || reason.length < 5) {
          throw Object.assign(
            new ConflictError(
              'Não é permitido concluir atendimentos de datas futuras pelo fluxo convencional. Use a opção de antecipação autorizada com justificativa obrigatória.',
            ),
            { code: 'FUTURE_COMPLETION_BLOCKED' },
          );
        }
        isAnticipated = true;
      }

      const profRef = driver.doc(`barbershops/${shop.id}/professionals/${targetProfId}`);
      const oldSlotRef = driver.doc(`barbershops/${shop.id}/slotReservations/${existingProfId}_${existingDate}`);
      const newSlotRef = driver.doc(`barbershops/${shop.id}/slotReservations/${targetProfId}_${targetDate}`);
      const reads = await tx.getAll(
        profRef,
        oldSlotRef,
        ...(oldSlotRef.path === newSlotRef.path ? [] : [newSlotRef]),
      );
      const profSnap = reads[0];
      const oldSlotSnap = reads[1];
      const newSlotSnap = oldSlotRef.path === newSlotRef.path ? oldSlotSnap : reads[2];

      if (isRescheduling) {
        if (!profSnap.exists || profSnap.data()?.['isActive'] === false) {
          throw new NotFoundError('Profissional indisponível.');
        }
        const dayApptsSnap = await tx.getQuery(
          driver.collection(`barbershops/${shop.id}/appointments`).where('date', '==', targetDate),
        );
        const dayAppts = dayApptsSnap.docs.map((doc) => {
          const a = doc.data()!;
          return {
            id: Number(a['id']),
            professionalId: Number(a['professionalId']),
            date: String(a['date']),
            startMinutes: Number(a['startMinutes']),
            endMinutes: Number(a['endMinutes']),
            status: String(a['status'] ?? 'pending') as 'pending',
          };
        });
        const profData = profSnap.data()!;
        const ok = isProfessionalAvailable(
          {
            id: targetProfId,
            isActive: true,
            workHoursJson: (profData['workHoursJson'] as typeof shop.businessHoursJson) ?? shop.businessHoursJson,
          },
          targetDate,
          targetStart,
          targetEnd,
          shop.businessHoursJson,
          dayAppts,
          appointmentId,
        );
        if (!ok) {
          throw new ConflictError('O novo horário selecionado já está ocupado ou fora do expediente.');
        }

        const newSlotsRaw: SlotReservationItem[] =
          newSlotSnap.exists && Array.isArray(newSlotSnap.data()?.['slots'])
            ? (newSlotSnap.data()!['slots'] as SlotReservationItem[])
            : [];
        const withoutSelf = newSlotsRaw.filter((s) => s.appointmentId !== appointmentId);
        if (withoutSelf.some((s) => slotsOverlap(targetStart, targetEnd, s.startMinutes, s.endMinutes))) {
          throw new ConflictError('O novo horário selecionado já está ocupado ou fora do expediente.');
        }
      }

      const nextStatus = d.status ?? existingStatus;
      const now = new Date();
      const releasingSlot = nextStatus === 'canceled' || nextStatus === 'no_show';

      if (isRescheduling || releasingSlot) {
        if (oldSlotSnap.exists && Array.isArray(oldSlotSnap.data()?.['slots'])) {
          const remaining = (oldSlotSnap.data()!['slots'] as SlotReservationItem[]).filter(
            (s) => s.appointmentId !== appointmentId,
          );
          tx.set(oldSlotRef, { slots: remaining, updatedAt: now }, { merge: true });
        }
        if (!releasingSlot && isRescheduling) {
          const base =
            newSlotSnap.exists && Array.isArray(newSlotSnap.data()?.['slots'])
              ? (newSlotSnap.data()!['slots'] as SlotReservationItem[]).filter(
                  (s) => s.appointmentId !== appointmentId,
                )
              : [];
          tx.set(
            newSlotRef,
            {
              barbershopId: shop.id,
              professionalId: targetProfId,
              date: targetDate,
              slots: [...base, { appointmentId, startMinutes: targetStart, endMinutes: targetEnd }],
              updatedAt: now,
            },
            { merge: true },
          );
        }
      }

      const nextPatch = {
        status: nextStatus,
        paymentMethod: d.paymentMethod ?? (existing['paymentMethod'] as PaymentMethod),
        notes: d.notes ?? String(existing['notes'] ?? ''),
        date: targetDate,
        startMinutes: targetStart,
        endMinutes: targetEnd,
        professionalId: targetProfId,
        originalDate: isAnticipated
          ? (existing['originalDate'] as string | null) || existingDate
          : (existing['originalDate'] as string | null) ?? null,
        originalStartMinutes: isAnticipated
          ? (existing['originalStartMinutes'] as number | null) ?? existingStart
          : (existing['originalStartMinutes'] as number | null) ?? null,
        effectiveDate: isAnticipated
          ? todayKey
          : nextStatus === 'completed'
            ? (existing['effectiveDate'] as string | null) || targetDate
            : (existing['effectiveDate'] as string | null) ?? null,
        effectiveStartMinutes: isAnticipated
          ? nowParts.minutes
          : nextStatus === 'completed'
            ? (existing['effectiveStartMinutes'] as number | null) ?? targetStart
            : (existing['effectiveStartMinutes'] as number | null) ?? null,
        effectiveCompletedAt:
          nextStatus === 'completed'
            ? existing['effectiveCompletedAt'] || now
            : existing['effectiveCompletedAt'] ?? null,
        anticipatedByUserId: isAnticipated
          ? actorUserId
          : (existing['anticipatedByUserId'] as number | null) ?? null,
        anticipationReason: isAnticipated
          ? d.anticipationReason!.trim()
          : (existing['anticipationReason'] as string | null) ?? null,
        updatedAt: now,
      };
      tx.update(apptRef, stripUndefinedFields(nextPatch));

      const profInfo = profSnap.exists
        ? {
            name: String(profSnap.data()!['name'] ?? 'Profissional'),
            displayName: (profSnap.data()!['displayName'] as string | null) ?? null,
            photoUrl: (profSnap.data()!['photoUrl'] as string | null) ?? null,
          }
        : null;

      // Build merged entity strictly from the pre-write transactional snapshot + applied patch
      const mergedEntity: AppointmentEntity = {
        id: Number(existing['id'] ?? appointmentId),
        legacyId: existing['legacyId'] != null ? Number(existing['legacyId']) : Number(existing['id'] ?? appointmentId),
        code: String(existing['code'] ?? ''),
        barbershopId: Number(existing['barbershopId'] ?? shop.id),
        professionalId: targetProfId,
        serviceId: Number(existing['serviceId']),
        clientId: existing['clientId'] != null ? Number(existing['clientId']) : null,
        serviceNameSnapshot: String(existing['serviceNameSnapshot'] ?? 'Serviço'),
        priceCentsSnapshot: Number(existing['priceCentsSnapshot'] ?? 0),
        durationMinutesSnapshot: duration,
        commissionRateSnapshot: Number(existing['commissionRateSnapshot'] ?? 50),
        cardFeeRateSnapshot: Number(existing['cardFeeRateSnapshot'] ?? 0),
        deductCardFeeSnapshot: Boolean(existing['deductCardFeeSnapshot'] ?? false),
        paymentMethod: nextPatch.paymentMethod,
        paymentStatus: (String(existing['paymentStatus'] ?? 'unpaid') as AppointmentEntity['paymentStatus']),
        clientName: String(existing['clientName'] ?? 'Cliente'),
        clientWhatsapp: String(existing['clientWhatsapp'] ?? ''),
        clientEmail: (existing['clientEmail'] as string | null) ?? null,
        notes: nextPatch.notes,
        date: nextPatch.date,
        startMinutes: nextPatch.startMinutes,
        endMinutes: nextPatch.endMinutes,
        originalDate: nextPatch.originalDate,
        originalStartMinutes: nextPatch.originalStartMinutes,
        effectiveDate: nextPatch.effectiveDate,
        effectiveStartMinutes: nextPatch.effectiveStartMinutes,
        effectiveCompletedAt: toNullableDate(nextPatch.effectiveCompletedAt),
        anticipatedByUserId: nextPatch.anticipatedByUserId,
        anticipationReason: nextPatch.anticipationReason,
        status: nextPatch.status,
        source: (existing['source'] === 'admin' ? 'admin' : 'public'),
        createdAt: toDate(existing['createdAt']),
        updatedAt: now,
      };

      return {
        mergedEntity,
        profInfo,
        isAnticipated,
        shouldOpenTab:
          finConfig.autoOpenTabOnStart &&
          (nextStatus === 'in_progress' || nextStatus === 'awaiting_payment') &&
          existingStatus !== nextStatus,
      };
    }, 'booking.updateAtomic');

    if (out.shouldOpenTab) {
      await ensureOrderForAppointmentOp(ctx, {
        shop,
        appointmentId,
        userId: actorUserId,
      });
    }

    return {
      status: 200 as const,
      appointment: serializeAppointmentEntity(out.mergedEntity, out.profInfo),
      isAnticipated: out.isAnticipated,
    };
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (err instanceof NotFoundError) return { status: 404 as const, error: err.message };
    if (err instanceof ConflictError) return { status: 409 as const, error: err.message, code };
    throw err;
  }
}

export async function removeAppointmentOp(
  ctx: DatabaseContext,
  barbershopId: number,
  appointmentId: number,
): Promise<void> {

  const driver = ctx.firestoreDriver ?? getHomologFirestoreDriver();
  await driver.runTransaction(async (tx) => {
    const apptRef = driver.doc(`barbershops/${barbershopId}/appointments/${appointmentId}`);
    const apptSnap = await tx.get(apptRef);
    if (!apptSnap.exists) return;
    const data = apptSnap.data()!;
    const slotRef = driver.doc(
      `barbershops/${barbershopId}/slotReservations/${data['professionalId']}_${data['date']}`,
    );
    const slotSnap = await tx.get(slotRef);
    if (slotSnap.exists && Array.isArray(slotSnap.data()?.['slots'])) {
      const remaining = (slotSnap.data()!['slots'] as SlotReservationItem[]).filter(
        (s) => s.appointmentId !== appointmentId,
      );
      tx.set(slotRef, { slots: remaining, updatedAt: new Date() }, { merge: true });
    }
    tx.delete(apptRef);
  }, 'booking.deleteAtomic');
}
