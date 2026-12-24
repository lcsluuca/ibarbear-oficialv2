import crypto from 'node:crypto';
import type {
  Appointment,
  CashMovement,
  CashRegister,
  CommissionRule,
  OrderRecord,
  FinancialEntry,
} from '../../../types/index.ts';
import type {
  AdminAccountEntity,
  AppointmentEntity,
  AppointmentRepository,
  AuditLogEntity,
  AuditRepository,
  BarbershopEntity,
  BarbershopRepository,
  CashRegisterRepository,
  ClientEntity,
  ClientRepository,
  CommissionPayoutEntity,
  CommissionRepository,
  CursorPage,
  DatabaseContext,
  ExpenseCategoryEntity,
  FinancialGoalEntity,
  FinancialRepository,
  GiftCardEntity,
  IntegrityReportEntity,
  IntegrityRepository,
  InventoryRepository,
  OrderRepository,
  PaginationInput,
  PaymentRepository,
  ProductEntity,
  ProductRepository,
  ProfessionalEntity,
  ProfessionalRepository,
  ServiceEntity,
  ServiceRepository,
  SessionEntity,
  SessionRepository,
  StockMovementEntity,
  SubscriptionPaymentEntity,
  SubscriptionRepository,
  SuperAdminRepository,
  TeamMemberEntity,
  TeamRepository,
  UserEntity,
  UserRepository,
} from '../../interfaces/repositories.ts';
import {
  decodeCursor,
  encodeCursor,
  hashUniqueKey,
  stripUndefinedFields,
  toDate,
  toIntegerCents,
  toNullableDate,
} from '../../adapters/firestoreAdapters.ts';
import {
  assertIntegerCents,
  assertNoRawBase64Image,
  assertTenantOwnership,
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../../validators/databaseValidators.ts';
import type { FirestoreDriver, TransactionLike } from './client.ts';

const COUNTERS_DOC_PATH = 'systemSettings/sequences';

async function nextSequence(
  tx: TransactionLike,
  driver: FirestoreDriver,
  key: string,
): Promise<number> {
  const ref = driver.doc(COUNTERS_DOC_PATH);
  const snap = await tx.get(ref);
  const data = snap.exists ? snap.data() || {} : {};
  const nextVal = Number(data[key] ?? 0) + 1;
  tx.set(ref, { ...data, [key]: nextVal, updatedAt: new Date() }, { merge: true });
  return nextVal;
}

function uniqueDocPath(scope: string, value: string): string {
  return `uniqueConstraints/${hashUniqueKey(scope, value)}`;
}

async function claimUnique(
  tx: TransactionLike,
  driver: FirestoreDriver,
  scope: string,
  value: string,
  targetPath: string,
): Promise<void> {
  const ref = driver.doc(uniqueDocPath(scope, value));
  const snap = await tx.get(ref);
  if (snap.exists) {
    throw new ConflictError(`Registro duplicado para ${scope}.`);
  }
  tx.create(ref, { scope, targetPath, createdAt: new Date() });
}

function applyPagination<T extends { id: number }>(
  allSortedDesc: T[],
  page?: PaginationInput,
): CursorPage<T> {
  const limit = Math.min(200, Math.max(1, page?.limit ?? 50));
  const cursorId = decodeCursor(page?.cursor);
  let filtered = allSortedDesc;
  if (cursorId) {
    const numCursor = Number(cursorId);
    if (Number.isFinite(numCursor)) {
      filtered = allSortedDesc.filter((item) => item.id < numCursor);
    }
  }
  const items = filtered.slice(0, limit);
  const hasMore = filtered.length > limit;
  const nextCursor = hasMore && items.length > 0 ? encodeCursor(items[items.length - 1].id) : null;
  return { items, nextCursor, hasMore };
}

function intervalsOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

const ACTIVE_APPOINTMENT_STATUSES = new Set([
  'pending',
  'confirmed',
  'in_progress',
  'awaiting_payment',
]);

export function createFirestoreDatabaseContext(driver: FirestoreDriver): DatabaseContext {
  const users: UserRepository = {
    async findById(id) {
      const snap = await driver.doc(`users/${id}`).get();
      if (!snap.exists) return null;
      return mapUser(snap.id, snap.data()!);
    },
    async findByUid(uid) {
      const q = await driver.collection('users').where('uid', '==', uid).limit(1).get();
      if (q.empty) return null;
      return mapUser(q.docs[0].id, q.docs[0].data()!);
    },
    async findByEmail(email) {
      const norm = email.trim().toLowerCase();
      const q = await driver.collection('users').where('email', '==', norm).limit(1).get();
      if (q.empty) return null;
      return mapUser(q.docs[0].id, q.docs[0].data()!);
    },
    async create(input) {
      const normEmail = input.email.trim().toLowerCase();
      return driver.runTransaction(async (tx) => {
        const emailRef = driver.doc(uniqueDocPath('user_email', normEmail));
        const uidRef = driver.doc(uniqueDocPath('user_uid', input.uid));
        const seqRef = driver.doc(COUNTERS_DOC_PATH);
        const [emailSnap, uidSnap, seqSnap] = await tx.getAll(emailRef, uidRef, seqRef);
        if (emailSnap.exists) throw new ConflictError('Este e-mail já está cadastrado.');
        if (uidSnap.exists) throw new ConflictError('UID de usuário já cadastrado.');
        const seqData = seqSnap.exists ? seqSnap.data() || {} : {};
        const nextId = Number(seqData['users'] ?? 0) + 1;

        const now = new Date();
        const docPath = `users/${nextId}`;
        const entity: UserEntity = {
          ...input,
          id: nextId,
          legacyId: input.legacyId ?? nextId,
          email: normEmail,
          createdAt: now,
        };
        tx.set(seqRef, { ...seqData, users: nextId, updatedAt: now }, { merge: true });
        tx.create(emailRef, { scope: 'user_email', targetPath: docPath, createdAt: now });
        tx.create(uidRef, { scope: 'user_uid', targetPath: docPath, createdAt: now });
        tx.create(driver.doc(docPath), stripUndefinedFields({ ...entity }));
        return entity;
      }, 'users.create');
    },
    async update(id, patch) {
      const ref = driver.doc(`users/${id}`);
      const snap = await ref.get();
      if (!snap.exists) return null;
      const merged = stripUndefinedFields({ ...snap.data()!, ...patch });
      await ref.update(merged);
      return mapUser(String(id), merged);
    },
  };

  const barbershops: BarbershopRepository = {
    async findById(id) {
      const snap = await driver.doc(`barbershops/${id}`).get();
      if (!snap.exists) return null;
      return mapBarbershop(snap.id, snap.data()!);
    },
    async findBySlug(slug) {
      const q = await driver
        .collection('barbershops')
        .where('slug', '==', slug.trim().toLowerCase())
        .limit(1)
        .get();
      if (q.empty) return null;
      return mapBarbershop(q.docs[0].id, q.docs[0].data()!);
    },
    async findByOwner(ownerId) {
      const q = await driver.collection('barbershops').where('ownerId', '==', ownerId).get();
      return q.docs.map((d) => mapBarbershop(d.id, d.data()!));
    },
    async listAll(page) {
      const q = await driver.collection('barbershops').orderBy('id', 'desc').get();
      const all = q.docs.map((d) => mapBarbershop(d.id, d.data()!));
      return applyPagination(all, page);
    },
    async create(input) {
      assertNoRawBase64Image(input.logoUrl, 'logoUrl');
      assertNoRawBase64Image(input.coverUrl, 'coverUrl');
      const slugNorm = input.slug.trim().toLowerCase();
      return driver.runTransaction(async (tx) => {
        const slugRef = driver.doc(uniqueDocPath('barbershop_slug', slugNorm));
        const seqRef = driver.doc(COUNTERS_DOC_PATH);
        const [slugSnap, seqSnap] = await tx.getAll(slugRef, seqRef);
        if (slugSnap.exists) throw new ConflictError('Slug de barbearia já em uso.');
        const seqData = seqSnap.exists ? seqSnap.data() || {} : {};
        const nextId = Number(seqData['barbershops'] ?? 0) + 1;
        const now = new Date();
        const entity: BarbershopEntity = {
          ...input,
          id: nextId,
          legacyId: input.legacyId ?? nextId,
          slug: slugNorm,
          createdAt: now,
          updatedAt: now,
        };
        const docPath = `barbershops/${nextId}`;
        tx.set(seqRef, { ...seqData, barbershops: nextId, updatedAt: now }, { merge: true });
        tx.create(slugRef, { scope: 'barbershop_slug', targetPath: docPath, createdAt: now });
        tx.create(driver.doc(docPath), stripUndefinedFields({ ...entity }));
        return entity;
      }, 'barbershops.create');
    },
    async update(id, patch) {
      assertNoRawBase64Image(patch.logoUrl, 'logoUrl');
      assertNoRawBase64Image(patch.coverUrl, 'coverUrl');
      const ref = driver.doc(`barbershops/${id}`);
      const snap = await ref.get();
      if (!snap.exists) return null;
      const next = stripUndefinedFields({ ...snap.data()!, ...patch, updatedAt: new Date() });
      await ref.update(next);
      return mapBarbershop(String(id), next);
    },
  };

  const team: TeamRepository = {
    async listByShop(barbershopId) {
      const q = await driver
        .collection(`barbershops/${barbershopId}/teamMembers`)
        .orderBy('id', 'asc')
        .get();
      return q.docs.map((d) => mapTeamMember(d.id, barbershopId, d.data()!));
    },
    async findActiveByUser(barbershopId, userId) {
      const q = await driver
        .collection(`barbershops/${barbershopId}/teamMembers`)
        .where('userId', '==', userId)
        .where('isActive', '==', true)
        .limit(1)
        .get();
      if (q.empty) return null;
      return mapTeamMember(q.docs[0].id, barbershopId, q.docs[0].data()!);
    },
    async create(input) {
      assertTenantOwnership(input.barbershopId, input.barbershopId, 'teamMember');
      return driver.runTransaction(async (tx) => {
        const nextId = await nextSequence(tx, driver, 'teamMembers');
        const now = new Date();
        const entity: TeamMemberEntity = { ...input, id: nextId, legacyId: nextId, createdAt: now };
        tx.create(
          driver.doc(`barbershops/${input.barbershopId}/teamMembers/${nextId}`),
          stripUndefinedFields({ ...entity }),
        );
        return entity;
      }, 'team.create');
    },
    async deactivate(barbershopId, id) {
      const ref = driver.doc(`barbershops/${barbershopId}/teamMembers/${id}`);
      const snap = await ref.get();
      if (!snap.exists) return false;
      assertTenantOwnership(barbershopId, Number(snap.data()!['barbershopId']), 'teamMember');
      await ref.update({ isActive: false });
      return true;
    },
  };

  const clients: ClientRepository = {
    async listByShop(barbershopId, page) {
      const q = await driver
        .collection(`barbershops/${barbershopId}/clients`)
        .orderBy('id', 'desc')
        .get();
      const all = q.docs.map((d) => mapClient(d.id, barbershopId, d.data()!));
      return applyPagination(all, page);
    },
    async findById(barbershopId, id) {
      const snap = await driver.doc(`barbershops/${barbershopId}/clients/${id}`).get();
      if (!snap.exists) return null;
      const mapped = mapClient(snap.id, barbershopId, snap.data()!);
      assertTenantOwnership(barbershopId, mapped.barbershopId, 'cliente');
      return mapped;
    },
    async findByNormalizedPhone(barbershopId, phone) {
      const q = await driver
        .collection(`barbershops/${barbershopId}/clients`)
        .where('normalizedPhone', '==', phone)
        .limit(1)
        .get();
      if (q.empty) return null;
      return mapClient(q.docs[0].id, barbershopId, q.docs[0].data()!);
    },
    async create(input) {
      assertNoRawBase64Image(input.photoUrl, 'photoUrl');
      assertIntegerCents(input.creditBalanceCents, 'creditBalanceCents');
      return driver.runTransaction(async (tx) => {
        const phoneScope = `client_phone:${input.barbershopId}`;
        if (input.normalizedPhone) {
          const phoneRef = driver.doc(uniqueDocPath(phoneScope, input.normalizedPhone));
          const seqRef = driver.doc(COUNTERS_DOC_PATH);
          const [phoneSnap, seqSnap] = await tx.getAll(phoneRef, seqRef);
          if (phoneSnap.exists) {
            throw new ConflictError('Cliente com este telefone já cadastrado nesta barbearia.');
          }
          const seqData = seqSnap.exists ? seqSnap.data() || {} : {};
          const nextId = Number(seqData['clients'] ?? 0) + 1;
          const now = new Date();
          const entity: ClientEntity = {
            ...input,
            id: nextId,
            legacyId: input.legacyId ?? nextId,
            createdAt: now,
            updatedAt: now,
          };
          const docPath = `barbershops/${input.barbershopId}/clients/${nextId}`;
          tx.set(seqRef, { ...seqData, clients: nextId, updatedAt: now }, { merge: true });
          tx.create(phoneRef, { scope: phoneScope, targetPath: docPath, createdAt: now });
          tx.create(driver.doc(docPath), stripUndefinedFields({ ...entity }));
          return entity;
        }
        const nextId = await nextSequence(tx, driver, 'clients');
        const now = new Date();
        const entity: ClientEntity = {
          ...input,
          id: nextId,
          legacyId: input.legacyId ?? nextId,
          createdAt: now,
          updatedAt: now,
        };
        tx.create(
          driver.doc(`barbershops/${input.barbershopId}/clients/${nextId}`),
          stripUndefinedFields({ ...entity }),
        );
        return entity;
      }, 'clients.create');
    },
    async update(barbershopId, id, patch) {
      assertNoRawBase64Image(patch.photoUrl, 'photoUrl');
      if (patch.creditBalanceCents !== undefined) {
        assertIntegerCents(patch.creditBalanceCents, 'creditBalanceCents');
      }
      const ref = driver.doc(`barbershops/${barbershopId}/clients/${id}`);
      const snap = await ref.get();
      if (!snap.exists) return null;
      assertTenantOwnership(barbershopId, Number(snap.data()!['barbershopId']), 'cliente');
      const next = stripUndefinedFields({ ...snap.data()!, ...patch, updatedAt: new Date() });
      await ref.update(next);
      return mapClient(String(id), barbershopId, next);
    },
  };

  const professionals: ProfessionalRepository = {
    async listByShop(barbershopId, onlyActive = false) {
      const col = driver.collection(`barbershops/${barbershopId}/professionals`);
      const q = onlyActive
        ? await col.where('isActive', '==', true).orderBy('id', 'asc').get()
        : await col.orderBy('id', 'asc').get();
      return q.docs.map((d) => mapProfessional(d.id, barbershopId, d.data()!));
    },
    async findById(barbershopId, id) {
      const snap = await driver.doc(`barbershops/${barbershopId}/professionals/${id}`).get();
      if (!snap.exists) return null;
      const mapped = mapProfessional(snap.id, barbershopId, snap.data()!);
      assertTenantOwnership(barbershopId, mapped.barbershopId, 'profissional');
      return mapped;
    },
    async create(input) {
      assertNoRawBase64Image(input.photoUrl, 'photoUrl');
      return driver.runTransaction(async (tx) => {
        const nextId = await nextSequence(tx, driver, 'professionals');
        const now = new Date();
        const entity: ProfessionalEntity = {
          ...input,
          id: nextId,
          legacyId: input.legacyId ?? nextId,
          createdAt: now,
        };
        tx.create(
          driver.doc(`barbershops/${input.barbershopId}/professionals/${nextId}`),
          stripUndefinedFields({ ...entity }),
        );
        return entity;
      }, 'professionals.create');
    },
    async update(barbershopId, id, patch) {
      assertNoRawBase64Image(patch.photoUrl, 'photoUrl');
      const ref = driver.doc(`barbershops/${barbershopId}/professionals/${id}`);
      const snap = await ref.get();
      if (!snap.exists) return null;
      assertTenantOwnership(barbershopId, Number(snap.data()!['barbershopId']), 'profissional');
      const next = stripUndefinedFields({ ...snap.data()!, ...patch });
      await ref.update(next);
      return mapProfessional(String(id), barbershopId, next);
    },
  };

  const appointments: AppointmentRepository = {
    async listByShop(barbershopId, filters) {
      const q = await driver
        .collection(`barbershops/${barbershopId}/appointments`)
        .orderBy('id', 'desc')
        .get();
      let list = q.docs.map((d) => mapAppointment(d.id, barbershopId, d.data()!));
      if (filters?.date) list = list.filter((a) => a.date === filters.date);
      if (filters?.startDate) list = list.filter((a) => a.date >= filters.startDate!);
      if (filters?.endDate) list = list.filter((a) => a.date <= filters.endDate!);
      return applyPagination(list, { limit: filters?.limit, cursor: filters?.cursor });
    },
    async findById(barbershopId, id) {
      const snap = await driver.doc(`barbershops/${barbershopId}/appointments/${id}`).get();
      if (!snap.exists) return null;
      const mapped = mapAppointment(snap.id, barbershopId, snap.data()!);
      assertTenantOwnership(barbershopId, mapped.barbershopId, 'agendamento');
      return mapped;
    },
    async createAtomic(params) {
      assertIntegerCents(params.payload.priceCentsSnapshot, 'priceCentsSnapshot');
      if (params.endMinutes <= params.startMinutes) {
        throw new ValidationError('Horário final deve ser posterior ao horário inicial.');
      }
      return driver.runTransaction(async (tx) => {
        const slotDocPath = `barbershops/${params.barbershopId}/slotReservations/${params.professionalId}_${params.date}`;
        const slotRef = driver.doc(slotDocPath);
        const seqRef = driver.doc(COUNTERS_DOC_PATH);
        const [slotSnap, seqSnap] = await tx.getAll(slotRef, seqRef);

        const existingSlots: Array<{ appointmentId: number; startMinutes: number; endMinutes: number }> =
          slotSnap.exists && Array.isArray(slotSnap.data()?.['slots'])
            ? (slotSnap.data()!['slots'] as Array<{
                appointmentId: number;
                startMinutes: number;
                endMinutes: number;
              }>)
            : [];

        if (params.allowOverlapCheck !== false) {
          const conflict = existingSlots.find((s) =>
            intervalsOverlap(params.startMinutes, params.endMinutes, s.startMinutes, s.endMinutes),
          );
          if (conflict) {
            throw new ConflictError(
              'Este horário acabou de ser ocupado por outro agendamento. Escolha outro horário.',
            );
          }
        }

        const seqData = seqSnap.exists ? seqSnap.data() || {} : {};
        const nextId = Number(seqData['appointments'] ?? 0) + 1;
        const code = `AGD-${String(nextId).padStart(5, '0')}`;
        const now = new Date();
        const entity: AppointmentEntity = {
          ...params.payload,
          id: nextId,
          legacyId: params.payload.legacyId ?? nextId,
          code,
          barbershopId: params.barbershopId,
          professionalId: params.professionalId,
          serviceId: params.serviceId,
          date: params.date,
          startMinutes: params.startMinutes,
          endMinutes: params.endMinutes,
          createdAt: now,
          updatedAt: now,
        };

        const nextSlots = [
          ...existingSlots,
          { appointmentId: nextId, startMinutes: params.startMinutes, endMinutes: params.endMinutes },
        ];
        tx.set(seqRef, { ...seqData, appointments: nextId, updatedAt: now }, { merge: true });
        tx.set(
          slotRef,
          {
            barbershopId: params.barbershopId,
            professionalId: params.professionalId,
            date: params.date,
            slots: nextSlots,
            updatedAt: now,
          },
          { merge: true },
        );
        tx.create(
          driver.doc(`barbershops/${params.barbershopId}/appointments/${nextId}`),
          stripUndefinedFields({ ...entity }),
        );
        return entity;
      }, 'appointments.createAtomic');
    },
    async rescheduleAtomic(params) {
      if (params.targetEndMinutes <= params.targetStartMinutes) {
        throw new ValidationError('Horário final inválido para reagendamento.');
      }
      return driver.runTransaction(async (tx) => {
        const apptRef = driver.doc(`barbershops/${params.barbershopId}/appointments/${params.appointmentId}`);
        const apptSnap = await tx.get(apptRef);
        if (!apptSnap.exists) return null;
        const current = mapAppointment(apptSnap.id, params.barbershopId, apptSnap.data()!);
        assertTenantOwnership(params.barbershopId, current.barbershopId, 'agendamento');

        const oldKey = `${current.professionalId}_${current.date}`;
        const newKey = `${params.targetProfessionalId}_${params.targetDate}`;
        const oldSlotRef = driver.doc(`barbershops/${params.barbershopId}/slotReservations/${oldKey}`);
        const newSlotRef = driver.doc(`barbershops/${params.barbershopId}/slotReservations/${newKey}`);

        const oldSlotSnap = await tx.get(oldSlotRef);
        const newSlotSnap = oldKey === newKey ? oldSlotSnap : await tx.get(newSlotRef);

        const rawNewSlots: Array<{ appointmentId: number; startMinutes: number; endMinutes: number }> =
          newSlotSnap.exists && Array.isArray(newSlotSnap.data()?.['slots'])
            ? (newSlotSnap.data()!['slots'] as Array<{
                appointmentId: number;
                startMinutes: number;
                endMinutes: number;
              }>)
            : [];

        const filteredNewSlots = rawNewSlots.filter((s) => s.appointmentId !== current.id);
        const conflict = filteredNewSlots.find((s) =>
          intervalsOverlap(
            params.targetStartMinutes,
            params.targetEndMinutes,
            s.startMinutes,
            s.endMinutes,
          ),
        );
        if (conflict) {
          throw new ConflictError('O novo horário selecionado já está ocupado para este profissional.');
        }

        const now = new Date();
        if (oldKey !== newKey) {
          const oldSlots =
            oldSlotSnap.exists && Array.isArray(oldSlotSnap.data()?.['slots'])
              ? (oldSlotSnap.data()!['slots'] as Array<{
                  appointmentId: number;
                  startMinutes: number;
                  endMinutes: number;
                }>).filter((s) => s.appointmentId !== current.id)
              : [];
          tx.set(
            oldSlotRef,
            {
              barbershopId: params.barbershopId,
              professionalId: current.professionalId,
              date: current.date,
              slots: oldSlots,
              updatedAt: now,
            },
            { merge: true },
          );
        }

        tx.set(
          newSlotRef,
          {
            barbershopId: params.barbershopId,
            professionalId: params.targetProfessionalId,
            date: params.targetDate,
            slots: [
              ...filteredNewSlots,
              {
                appointmentId: current.id,
                startMinutes: params.targetStartMinutes,
                endMinutes: params.targetEndMinutes,
              },
            ],
            updatedAt: now,
          },
          { merge: true },
        );

        const nextAppt = stripUndefinedFields({
          ...apptSnap.data()!,
          ...params.patch,
          professionalId: params.targetProfessionalId,
          date: params.targetDate,
          startMinutes: params.targetStartMinutes,
          endMinutes: params.targetEndMinutes,
          updatedAt: now,
        });
        tx.update(apptRef, nextAppt);
        return mapAppointment(apptSnap.id, params.barbershopId, nextAppt);
      }, 'appointments.rescheduleAtomic');
    },
    async updateStatus(barbershopId, id, patch) {
      return driver.runTransaction(async (tx) => {
        const ref = driver.doc(`barbershops/${barbershopId}/appointments/${id}`);
        const snap = await tx.get(ref);
        if (!snap.exists) return null;
        const current = mapAppointment(snap.id, barbershopId, snap.data()!);
        assertTenantOwnership(barbershopId, current.barbershopId, 'agendamento');

        const slotRef = driver.doc(
          `barbershops/${barbershopId}/slotReservations/${current.professionalId}_${current.date}`,
        );
        const slotSnap = await tx.get(slotRef);

        const nextStatus = patch.status ?? current.status;
        if (!ACTIVE_APPOINTMENT_STATUSES.has(nextStatus) && slotSnap.exists) {
          const prevSlots = Array.isArray(slotSnap.data()?.['slots'])
            ? (slotSnap.data()!['slots'] as Array<{
                appointmentId: number;
                startMinutes: number;
                endMinutes: number;
              }>)
            : [];
          tx.set(
            slotRef,
            {
              slots: prevSlots.filter((s) => s.appointmentId !== current.id),
              updatedAt: new Date(),
            },
            { merge: true },
          );
        }

        const merged = stripUndefinedFields({ ...snap.data()!, ...patch, updatedAt: new Date() });
        tx.update(ref, merged);
        return mapAppointment(snap.id, barbershopId, merged);
      }, 'appointments.updateStatus');
    },
  };

  const services: ServiceRepository = {
    async listByShop(barbershopId, onlyActive = false) {
      const col = driver.collection(`barbershops/${barbershopId}/services`);
      const q = onlyActive
        ? await col.where('isActive', '==', true).orderBy('id', 'asc').get()
        : await col.orderBy('id', 'asc').get();
      return q.docs.map((d) => mapService(d.id, barbershopId, d.data()!));
    },
    async findById(barbershopId, id) {
      const snap = await driver.doc(`barbershops/${barbershopId}/services/${id}`).get();
      if (!snap.exists) return null;
      const mapped = mapService(snap.id, barbershopId, snap.data()!);
      assertTenantOwnership(barbershopId, mapped.barbershopId, 'serviço');
      return mapped;
    },
    async create(input) {
      assertIntegerCents(input.priceCents, 'priceCents');
      return driver.runTransaction(async (tx) => {
        const nextId = await nextSequence(tx, driver, 'services');
        const entity: ServiceEntity = {
          ...input,
          id: nextId,
          legacyId: input.legacyId ?? nextId,
          createdAt: new Date(),
        };
        tx.create(
          driver.doc(`barbershops/${input.barbershopId}/services/${nextId}`),
          stripUndefinedFields({ ...entity }),
        );
        return entity;
      }, 'services.create');
    },
    async update(barbershopId, id, patch) {
      if (patch.priceCents !== undefined) assertIntegerCents(patch.priceCents, 'priceCents');
      const ref = driver.doc(`barbershops/${barbershopId}/services/${id}`);
      const snap = await ref.get();
      if (!snap.exists) return null;
      assertTenantOwnership(barbershopId, Number(snap.data()!['barbershopId']), 'serviço');
      const merged = stripUndefinedFields({ ...snap.data()!, ...patch });
      await ref.update(merged);
      return mapService(String(id), barbershopId, merged);
    },
    async remove(barbershopId, id) {
      const ref = driver.doc(`barbershops/${barbershopId}/services/${id}`);
      const snap = await ref.get();
      if (!snap.exists) return false;
      assertTenantOwnership(barbershopId, Number(snap.data()!['barbershopId']), 'serviço');
      await ref.delete();
      return true;
    },
  };

  const products: ProductRepository = {
    async listByShop(barbershopId, onlyActive = false) {
      const col = driver.collection(`barbershops/${barbershopId}/products`);
      const q = onlyActive
        ? await col.where('isActive', '==', true).orderBy('id', 'asc').get()
        : await col.orderBy('id', 'asc').get();
      return q.docs.map((d) => mapProduct(d.id, barbershopId, d.data()!));
    },
    async findById(barbershopId, id) {
      const snap = await driver.doc(`barbershops/${barbershopId}/products/${id}`).get();
      if (!snap.exists) return null;
      const mapped = mapProduct(snap.id, barbershopId, snap.data()!);
      assertTenantOwnership(barbershopId, mapped.barbershopId, 'produto');
      return mapped;
    },
    async create(input) {
      assertNoRawBase64Image(input.photoUrl, 'photoUrl');
      assertIntegerCents(input.costCents, 'costCents');
      assertIntegerCents(input.priceCents, 'priceCents');
      return driver.runTransaction(async (tx) => {
        const nextId = await nextSequence(tx, driver, 'products');
        const entity: ProductEntity = {
          ...input,
          id: nextId,
          legacyId: input.legacyId ?? nextId,
          createdAt: new Date(),
        };
        tx.create(
          driver.doc(`barbershops/${input.barbershopId}/products/${nextId}`),
          stripUndefinedFields({ ...entity }),
        );
        return entity;
      }, 'products.create');
    },
    async update(barbershopId, id, patch) {
      assertNoRawBase64Image(patch.photoUrl, 'photoUrl');
      if (patch.costCents !== undefined) assertIntegerCents(patch.costCents, 'costCents');
      if (patch.priceCents !== undefined) assertIntegerCents(patch.priceCents, 'priceCents');
      const ref = driver.doc(`barbershops/${barbershopId}/products/${id}`);
      const snap = await ref.get();
      if (!snap.exists) return null;
      assertTenantOwnership(barbershopId, Number(snap.data()!['barbershopId']), 'produto');
      const merged = stripUndefinedFields({ ...snap.data()!, ...patch });
      await ref.update(merged);
      return mapProduct(String(id), barbershopId, merged);
    },
    async remove(barbershopId, id) {
      const ref = driver.doc(`barbershops/${barbershopId}/products/${id}`);
      const snap = await ref.get();
      if (!snap.exists) return false;
      assertTenantOwnership(barbershopId, Number(snap.data()!['barbershopId']), 'produto');
      await ref.delete();
      return true;
    },
  };

  const inventory: InventoryRepository = {
    async listMovements(barbershopId, productId, limit = 100) {
      const col = driver.collection(`barbershops/${barbershopId}/stockMovements`);
      const q = productId
        ? await col.where('productId', '==', productId).orderBy('id', 'desc').limit(limit).get()
        : await col.orderBy('id', 'desc').limit(limit).get();
      return q.docs.map((d) => mapStockMovement(d.id, barbershopId, d.data()!));
    },
    async adjustStockAtomic(params) {
      if (!Number.isInteger(params.quantity) || params.quantity <= 0) {
        if (params.type !== 'adjustment' || params.quantity < 0) {
          throw new ValidationError('Quantidade de movimentação de estoque inválida.');
        }
      }
      return driver.runTransaction(async (tx) => {
        const prodRef = driver.doc(`barbershops/${params.barbershopId}/products/${params.productId}`);
        const seqRef = driver.doc(COUNTERS_DOC_PATH);
        const [prodSnap, seqSnap] = await tx.getAll(prodRef, seqRef);
        if (!prodSnap.exists) {
          throw new NotFoundError('Produto não encontrado.');
        }
        const product = mapProduct(prodSnap.id, params.barbershopId, prodSnap.data()!);
        assertTenantOwnership(params.barbershopId, product.barbershopId, 'produto');

        let nextQty = product.stockQuantity;
        if (params.type === 'in') nextQty += params.quantity;
        else if (params.type === 'out') {
          if (!params.allowNegativeStock && product.stockQuantity < params.quantity) {
            throw new ConflictError(
              `Estoque insuficiente para ${product.name}: disponível ${product.stockQuantity}, solicitado ${params.quantity}.`,
            );
          }
          nextQty -= params.quantity;
        } else {
          nextQty = params.quantity;
        }

        const seqData = seqSnap.exists ? seqSnap.data() || {} : {};
        const movId = Number(seqData['stockMovements'] ?? 0) + 1;
        const now = new Date();
        const movement: StockMovementEntity = {
          id: movId,
          legacyId: movId,
          barbershopId: params.barbershopId,
          productId: params.productId,
          type: params.type,
          quantity: params.quantity,
          reason: params.reason,
          createdBy: params.createdBy,
          createdAt: now,
        };

        tx.set(seqRef, { ...seqData, stockMovements: movId, updatedAt: now }, { merge: true });
        tx.update(prodRef, { stockQuantity: nextQty });
        tx.create(
          driver.doc(`barbershops/${params.barbershopId}/stockMovements/${movId}`),
          stripUndefinedFields({ ...movement }),
        );

        return {
          product: { ...product, stockQuantity: nextQty },
          movement,
        };
      }, 'inventory.adjustStockAtomic');
    },
  };

  const orders: OrderRepository = {
    async listByShop(barbershopId, filters) {
      const q = await driver
        .collection(`barbershops/${barbershopId}/orders`)
        .orderBy('id', 'desc')
        .get();
      let list = q.docs.map((d) => mapOrder(d.id, barbershopId, d.data()!));
      if (filters?.status) list = list.filter((o) => o.status === filters.status);
      if (filters?.effectiveDate) list = list.filter((o) => o.effectiveDate === filters.effectiveDate);
      return applyPagination(list, { limit: filters?.limit, cursor: filters?.cursor });
    },
    async findById(barbershopId, orderId) {
      const snap = await driver.doc(`barbershops/${barbershopId}/orders/${orderId}`).get();
      if (!snap.exists) return null;
      const mapped = mapOrder(snap.id, barbershopId, snap.data()!);
      assertTenantOwnership(barbershopId, mapped.barbershopId, 'comanda');
      return mapped;
    },
    async findByIdempotencyKey(barbershopId, key) {
      const q = await driver
        .collection(`barbershops/${barbershopId}/orders`)
        .where('idempotencyKey', '==', key)
        .limit(1)
        .get();
      if (q.empty) return null;
      return mapOrder(q.docs[0].id, barbershopId, q.docs[0].data()!);
    },
  };

  const payments: PaymentRepository = {
    async listByOrder(barbershopId, orderId) {
      const q = await driver
        .collection(`barbershops/${barbershopId}/payments`)
        .where('orderId', '==', orderId)
        .orderBy('id', 'asc')
        .get();
      return q.docs.map((d) => mapPayment(d.id, d.data()!));
    },
    async listByShop(barbershopId, limit = 100) {
      const q = await driver
        .collection(`barbershops/${barbershopId}/payments`)
        .orderBy('id', 'desc')
        .limit(limit)
        .get();
      return q.docs.map((d) => mapPayment(d.id, d.data()!));
    },
  };

  const cashRegisters: CashRegisterRepository = {
    async listByShop(barbershopId, limit = 50) {
      const q = await driver
        .collection(`barbershops/${barbershopId}/cashRegisters`)
        .orderBy('id', 'desc')
        .limit(limit)
        .get();
      return q.docs.map((d) => mapCashRegister(d.id, barbershopId, d.data()!));
    },
    async findOpen(barbershopId) {
      const q = await driver
        .collection(`barbershops/${barbershopId}/cashRegisters`)
        .where('status', '==', 'open')
        .limit(1)
        .get();
      if (q.empty) return null;
      return mapCashRegister(q.docs[0].id, barbershopId, q.docs[0].data()!);
    },
    async findById(barbershopId, id) {
      const snap = await driver.doc(`barbershops/${barbershopId}/cashRegisters/${id}`).get();
      if (!snap.exists) return null;
      const mapped = mapCashRegister(snap.id, barbershopId, snap.data()!);
      assertTenantOwnership(barbershopId, mapped.barbershopId, 'caixa');
      return mapped;
    },
    async listMovements(barbershopId, cashRegisterId) {
      const q = await driver
        .collection(`barbershops/${barbershopId}/cashMovements`)
        .where('cashRegisterId', '==', cashRegisterId)
        .orderBy('id', 'asc')
        .get();
      return q.docs.map((d) => mapCashMovement(d.id, barbershopId, d.data()!));
    },
  };

  const commissions: CommissionRepository = {
    async listRules(barbershopId) {
      const q = await driver
        .collection(`barbershops/${barbershopId}/commissionRules`)
        .orderBy('priority', 'desc')
        .get();
      return q.docs.map((d) => mapCommissionRule(d.id, barbershopId, d.data()!));
    },
    async createRule(barbershopId, input) {
      return driver.runTransaction(async (tx) => {
        const nextId = await nextSequence(tx, driver, 'commissionRules');
        const entity: CommissionRule = {
          ...input,
          id: nextId,
          barbershopId,
          createdAt: new Date().toISOString(),
        };
        tx.create(
          driver.doc(`barbershops/${barbershopId}/commissionRules/${nextId}`),
          stripUndefinedFields({ ...entity }),
        );
        return entity;
      }, 'commissions.createRule');
    },
    async deleteRule(barbershopId, id) {
      const ref = driver.doc(`barbershops/${barbershopId}/commissionRules/${id}`);
      const snap = await ref.get();
      if (!snap.exists) return false;
      assertTenantOwnership(barbershopId, Number(snap.data()!['barbershopId']), 'regra de comissão');
      await ref.delete();
      return true;
    },
    async listPayouts(barbershopId) {
      const q = await driver
        .collection(`barbershops/${barbershopId}/commissions`)
        .orderBy('id', 'desc')
        .get();
      return q.docs.map((d) => mapCommissionPayout(d.id, barbershopId, d.data()!));
    },
  };

  const financial: FinancialRepository = {
    async listCategories(barbershopId) {
      const q = await driver
        .collection(`barbershops/${barbershopId}/expenseCategories`)
        .orderBy('id', 'asc')
        .get();
      return q.docs.map((d) => mapExpenseCategory(d.id, barbershopId, d.data()!));
    },
    async createCategory(barbershopId, input) {
      return driver.runTransaction(async (tx) => {
        const nextId = await nextSequence(tx, driver, 'expenseCategories');
        const entity: ExpenseCategoryEntity = {
          ...input,
          id: nextId,
          legacyId: nextId,
          barbershopId,
          createdAt: new Date(),
        };
        tx.create(
          driver.doc(`barbershops/${barbershopId}/expenseCategories/${nextId}`),
          stripUndefinedFields({ ...entity }),
        );
        return entity;
      }, 'financial.createCategory');
    },
    async listEntries(barbershopId, kind) {
      const col = driver.collection(`barbershops/${barbershopId}/financialEntries`);
      const q = kind
        ? await col.where('kind', '==', kind).orderBy('id', 'desc').get()
        : await col.orderBy('id', 'desc').get();
      return q.docs.map((d) => mapFinancialEntry(d.id, barbershopId, d.data()!));
    },
    async createEntry(barbershopId, input) {
      assertIntegerCents(input.amountCents, 'amountCents');
      return driver.runTransaction(async (tx) => {
        const nextId = await nextSequence(tx, driver, 'financialEntries');
        const entity: FinancialEntry = {
          ...input,
          id: nextId,
          barbershopId,
          createdAt: new Date().toISOString(),
        };
        tx.create(
          driver.doc(`barbershops/${barbershopId}/financialEntries/${nextId}`),
          stripUndefinedFields({ ...entity }),
        );
        return entity;
      }, 'financial.createEntry');
    },
    async updateEntry(barbershopId, id, patch) {
      if (patch.amountCents !== undefined) assertIntegerCents(patch.amountCents, 'amountCents');
      const ref = driver.doc(`barbershops/${barbershopId}/financialEntries/${id}`);
      const snap = await ref.get();
      if (!snap.exists) return null;
      assertTenantOwnership(barbershopId, Number(snap.data()!['barbershopId']), 'lançamento financeiro');
      const merged = stripUndefinedFields({ ...snap.data()!, ...patch });
      await ref.update(merged);
      return mapFinancialEntry(String(id), barbershopId, merged);
    },
    async listGoals(barbershopId) {
      const q = await driver
        .collection(`barbershops/${barbershopId}/goals`)
        .orderBy('id', 'desc')
        .get();
      return q.docs.map((d) => mapFinancialGoal(d.id, barbershopId, d.data()!));
    },
    async createGoal(barbershopId, input) {
      return driver.runTransaction(async (tx) => {
        const nextId = await nextSequence(tx, driver, 'goals');
        const now = new Date();
        const entity: FinancialGoalEntity = {
          ...input,
          id: nextId,
          legacyId: nextId,
          barbershopId,
          createdAt: now,
          updatedAt: now,
        };
        tx.create(
          driver.doc(`barbershops/${barbershopId}/goals/${nextId}`),
          stripUndefinedFields({ ...entity }),
        );
        return entity;
      }, 'financial.createGoal');
    },
    async deleteGoal(barbershopId, id) {
      const ref = driver.doc(`barbershops/${barbershopId}/goals/${id}`);
      const snap = await ref.get();
      if (!snap.exists) return false;
      assertTenantOwnership(barbershopId, Number(snap.data()!['barbershopId']), 'meta');
      await ref.delete();
      return true;
    },
    async listGiftCards(barbershopId) {
      const q = await driver
        .collection(`barbershops/${barbershopId}/giftCards`)
        .orderBy('id', 'desc')
        .get();
      return q.docs.map((d) => mapGiftCard(d.id, barbershopId, d.data()!));
    },
    async createGiftCard(barbershopId, input) {
      assertIntegerCents(input.initialCents, 'initialCents');
      assertIntegerCents(input.balanceCents, 'balanceCents');
      return driver.runTransaction(async (tx) => {
        const codeScope = `giftcard:${barbershopId}`;
        const codeRef = driver.doc(uniqueDocPath(codeScope, input.code));
        const seqRef = driver.doc(COUNTERS_DOC_PATH);
        const [codeSnap, seqSnap] = await tx.getAll(codeRef, seqRef);
        if (codeSnap.exists) throw new ConflictError('Código de vale-presente já existente.');
        const seqData = seqSnap.exists ? seqSnap.data() || {} : {};
        const nextId = Number(seqData['giftCards'] ?? 0) + 1;
        const now = new Date();
        const entity: GiftCardEntity = {
          ...input,
          id: nextId,
          legacyId: nextId,
          barbershopId,
          createdAt: now,
        };
        const docPath = `barbershops/${barbershopId}/giftCards/${nextId}`;
        tx.set(seqRef, { ...seqData, giftCards: nextId, updatedAt: now }, { merge: true });
        tx.create(codeRef, { scope: codeScope, targetPath: docPath, createdAt: now });
        tx.create(driver.doc(docPath), stripUndefinedFields({ ...entity }));
        return entity;
      }, 'financial.createGiftCard');
    },
  };

  const subscriptions: SubscriptionRepository = {
    async findPaymentById(id) {
      const snap = await driver.doc(`subscriptionPayments/${id}`).get();
      if (!snap.exists) return null;
      return mapSubscriptionPayment(snap.id, snap.data()!);
    },
    async findPaymentByIdempotencyKey(key) {
      const q = await driver
        .collection('subscriptionPayments')
        .where('idempotencyKey', '==', key)
        .limit(1)
        .get();
      if (q.empty) return null;
      return mapSubscriptionPayment(q.docs[0].id, q.docs[0].data()!);
    },
    async listPaymentsByShop(barbershopId) {
      const q = await driver
        .collection('subscriptionPayments')
        .where('barbershopId', '==', barbershopId)
        .orderBy('id', 'desc')
        .get();
      return q.docs.map((d) => mapSubscriptionPayment(d.id, d.data()!));
    },
    async createPaymentIntent(input) {
      assertIntegerCents(input.amountCents, 'amountCents');
      return driver.runTransaction(async (tx) => {
        const idemRef = driver.doc(uniqueDocPath('sub_idem', input.idempotencyKey));
        const seqRef = driver.doc(COUNTERS_DOC_PATH);
        const [idemSnap, seqSnap] = await tx.getAll(idemRef, seqRef);
        if (idemSnap.exists) {
          const targetPath = String(idemSnap.data()!['targetPath']);
          const existingSnap = await driver.doc(targetPath).get();
          if (existingSnap.exists) {
            return mapSubscriptionPayment(existingSnap.id, existingSnap.data()!);
          }
        }
        const seqData = seqSnap.exists ? seqSnap.data() || {} : {};
        const nextId = Number(seqData['subscriptionPayments'] ?? 0) + 1;
        const now = new Date();
        const entity: SubscriptionPaymentEntity = {
          ...input,
          id: nextId,
          legacyId: nextId,
          createdAt: now,
        };
        const docPath = `subscriptionPayments/${nextId}`;
        tx.set(seqRef, { ...seqData, subscriptionPayments: nextId, updatedAt: now }, { merge: true });
        tx.create(idemRef, { scope: 'sub_idem', targetPath: docPath, createdAt: now });
        tx.create(driver.doc(docPath), stripUndefinedFields({ ...entity }));
        return entity;
      }, 'subscriptions.createPaymentIntent');
    },
  };

  const audit: AuditRepository = {
    async append(input) {
      return driver.runTransaction(async (tx) => {
        const nextId = await nextSequence(tx, driver, 'auditLogs');
        const now = new Date();
        const entity: AuditLogEntity = { ...input, id: nextId, legacyId: nextId, createdAt: now };
        const colPath = input.barbershopId
          ? `barbershops/${input.barbershopId}/auditLogs/${nextId}`
          : `systemLogs/${nextId}`;
        tx.create(driver.doc(colPath), stripUndefinedFields({ ...entity }));
        return entity;
      }, 'audit.append');
    },
    async listByShop(barbershopId, filters) {
      const q = await driver
        .collection(`barbershops/${barbershopId}/auditLogs`)
        .orderBy('id', 'desc')
        .limit(filters?.limit ?? 100)
        .get();
      let list = q.docs.map((d) => mapAuditLog(d.id, d.data()!));
      if (filters?.module) list = list.filter((a) => a.module === filters.module);
      if (filters?.entityType) list = list.filter((a) => a.entityType === filters.entityType);
      return list;
    },
  };

  const integrity: IntegrityRepository = {
    async saveReport(input) {
      return driver.runTransaction(async (tx) => {
        const nextId = await nextSequence(tx, driver, 'integrityReports');
        const now = new Date();
        const entity: IntegrityReportEntity = { ...input, id: nextId, legacyId: nextId, createdAt: now };
        tx.create(
          driver.doc(`barbershops/${input.barbershopId}/integrityChecks/${nextId}`),
          stripUndefinedFields({ ...entity }),
        );
        return entity;
      }, 'integrity.saveReport');
    },
    async listReports(barbershopId, limit = 20) {
      const q = await driver
        .collection(`barbershops/${barbershopId}/integrityChecks`)
        .orderBy('id', 'desc')
        .limit(limit)
        .get();
      return q.docs.map((d) => mapIntegrityReport(d.id, barbershopId, d.data()!));
    },
  };

  const sessions: SessionRepository = {
    async create(input) {
      const now = new Date();
      const entity: SessionEntity = { ...input, createdAt: now, lastSeenAt: now };
      await driver.doc(`sessions/${input.jti}`).set(stripUndefinedFields({ ...entity }));
      return entity;
    },
    async findByJti(jti) {
      const snap = await driver.doc(`sessions/${jti}`).get();
      if (!snap.exists) return null;
      return mapSession(snap.id, snap.data()!);
    },
    async listActiveByUser(userId) {
      const now = Date.now();
      const q = await driver
        .collection('sessions')
        .where('userId', '==', userId)
        .where('revokedAt', '==', null)
        .get();
      return q.docs
        .map((d) => mapSession(d.id, d.data()!))
        .filter((s) => s.expiresAt.getTime() > now);
    },
    async revokeByJti(jti, reason) {
      const ref = driver.doc(`sessions/${jti}`);
      const snap = await ref.get();
      if (!snap.exists) return;
      await ref.update({ revokedAt: new Date(), revokeReason: reason });
    },
    async revokeAllForUser(userId, reason, exceptJti) {
      const q = await driver
        .collection('sessions')
        .where('userId', '==', userId)
        .where('revokedAt', '==', null)
        .get();
      let count = 0;
      const batch = driver.batch();
      for (const doc of q.docs) {
        if (exceptJti && doc.id === exceptJti) continue;
        batch.update(driver.doc(`sessions/${doc.id}`), {
          revokedAt: new Date(),
          revokeReason: reason,
        });
        count++;
      }
      if (count > 0) await batch.commit();
      return count;
    },
    async revokeAllForAdmin(adminAccountId, reason) {
      const q = await driver
        .collection('sessions')
        .where('adminAccountId', '==', adminAccountId)
        .where('revokedAt', '==', null)
        .get();
      let count = 0;
      const batch = driver.batch();
      for (const doc of q.docs) {
        batch.update(driver.doc(`sessions/${doc.id}`), {
          revokedAt: new Date(),
          revokeReason: reason,
        });
        count++;
      }
      if (count > 0) await batch.commit();
      return count;
    },
  };

  const superadmin: SuperAdminRepository = {
    async listAccounts() {
      const q = await driver.collection('platformAdmins').orderBy('id', 'asc').get();
      return q.docs.map((d) => mapAdminAccount(d.id, d.data()!));
    },
    async findByEmail(email) {
      const norm = email.trim().toLowerCase();
      const q = await driver.collection('platformAdmins').where('email', '==', norm).limit(1).get();
      if (q.empty) return null;
      return mapAdminAccount(q.docs[0].id, q.docs[0].data()!);
    },
    async findById(id) {
      const snap = await driver.doc(`platformAdmins/${id}`).get();
      if (!snap.exists) return null;
      return mapAdminAccount(snap.id, snap.data()!);
    },
    async createAccount(input) {
      const normEmail = input.email.trim().toLowerCase();
      return driver.runTransaction(async (tx) => {
        const emailRef = driver.doc(uniqueDocPath('admin_email', normEmail));
        const seqRef = driver.doc(COUNTERS_DOC_PATH);
        const [emailSnap, seqSnap] = await tx.getAll(emailRef, seqRef);
        if (emailSnap.exists) throw new ConflictError('Conta administrativa já existe para este e-mail.');
        const seqData = seqSnap.exists ? seqSnap.data() || {} : {};
        const nextId = Number(seqData['adminAccounts'] ?? 0) + 1;
        const now = new Date();
        const entity: AdminAccountEntity = {
          ...input,
          id: nextId,
          legacyId: nextId,
          email: normEmail,
          createdAt: now,
          updatedAt: now,
        };
        const docPath = `platformAdmins/${nextId}`;
        tx.set(seqRef, { ...seqData, adminAccounts: nextId, updatedAt: now }, { merge: true });
        tx.create(emailRef, { scope: 'admin_email', targetPath: docPath, createdAt: now });
        tx.create(driver.doc(docPath), stripUndefinedFields({ ...entity }));
        return entity;
      }, 'superadmin.createAccount');
    },
    async updateAccount(id, patch) {
      const ref = driver.doc(`platformAdmins/${id}`);
      const snap = await ref.get();
      if (!snap.exists) return null;
      const merged = stripUndefinedFields({ ...snap.data()!, ...patch, updatedAt: new Date() });
      await ref.update(merged);
      return mapAdminAccount(String(id), merged);
    },
  };

  return {
    provider: 'firestore',
    users,
    barbershops,
    team,
    clients,
    professionals,
    appointments,
    services,
    products,
    inventory,
    orders,
    payments,
    cashRegisters,
    commissions,
    financial,
    subscriptions,
    audit,
    integrity,
    sessions,
    superadmin,
  };
}

export async function consumeFirestoreRateLimit(
  driver: FirestoreDriver,
  bucketKey: string,
  maxHits: number,
  windowSeconds: number,
  blockSeconds: number,
): Promise<{ allowed: boolean; hits: number; remaining: number; retryAfterSeconds: number }> {
  const safeId = crypto.createHash('sha256').update(bucketKey).digest('hex').slice(0, 40);
  const ref = driver.doc(`rateLimitBuckets/${safeId}`);
  return driver.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const nowMs = Date.now();
    const now = new Date(nowMs);
    if (!snap.exists) {
      tx.set(ref, {
        bucketKey,
        hits: 1,
        resetAt: new Date(nowMs + windowSeconds * 1000),
        blockedUntil: null,
        updatedAt: now,
      });
      return { allowed: true, hits: 1, remaining: Math.max(0, maxHits - 1), retryAfterSeconds: 0 };
    }

    const d = snap.data()!;
    const blockedUntil = toNullableDate(d['blockedUntil']);
    const resetAt = toDate(d['resetAt'], now);
    const currentHits = Number(d['hits'] ?? 0);

    if (blockedUntil && blockedUntil.getTime() > nowMs) {
      tx.update(ref, { hits: currentHits + 1, updatedAt: now });
      return {
        allowed: false,
        hits: currentHits + 1,
        remaining: 0,
        retryAfterSeconds: Math.max(1, Math.ceil((blockedUntil.getTime() - nowMs) / 1000)),
      };
    }

    if (resetAt.getTime() <= nowMs) {
      tx.update(ref, {
        hits: 1,
        resetAt: new Date(nowMs + windowSeconds * 1000),
        blockedUntil: null,
        updatedAt: now,
      });
      return { allowed: true, hits: 1, remaining: Math.max(0, maxHits - 1), retryAfterSeconds: 0 };
    }

    const nextHits = currentHits + 1;
    const exceeded = nextHits > maxHits;
    const nextBlockedUntil = exceeded ? new Date(nowMs + blockSeconds * 1000) : null;
    tx.update(ref, {
      hits: nextHits,
      blockedUntil: nextBlockedUntil,
      updatedAt: now,
    });
    if (exceeded) {
      return {
        allowed: false,
        hits: nextHits,
        remaining: 0,
        retryAfterSeconds: Math.max(1, blockSeconds),
      };
    }
    return {
      allowed: true,
      hits: nextHits,
      remaining: Math.max(0, maxHits - nextHits),
      retryAfterSeconds: 0,
    };
  }, 'rateLimit.consume');
}

// ---------------------------------------------------------------------------
// MAPPERS
// ---------------------------------------------------------------------------

function mapUser(id: string, d: Record<string, unknown>): UserEntity {
  const numId = Number(d['id'] ?? id);
  return {
    id: numId,
    legacyId: Number(d['legacyId'] ?? numId),
    uid: String(d['uid'] ?? ''),
    email: String(d['email'] ?? ''),
    name: String(d['name'] ?? ''),
    passwordHash: (d['passwordHash'] as string | null) ?? null,
    emailVerified: Boolean(d['emailVerified']),
    role: d['role'] === 'superadmin' ? 'superadmin' : 'owner',
    avatarUrl: (d['avatarUrl'] as string | null) ?? null,
    tokenVersion: Number(d['tokenVersion'] ?? 1),
    failedLoginAttempts: Number(d['failedLoginAttempts'] ?? 0),
    lockedUntil: toNullableDate(d['lockedUntil']),
    passwordChangedAt: toNullableDate(d['passwordChangedAt']),
    createdAt: toDate(d['createdAt']),
  };
}

function mapBarbershop(id: string, d: Record<string, unknown>): BarbershopEntity {
  const numId = Number(d['id'] ?? id);
  return {
    id: numId,
    legacyId: Number(d['legacyId'] ?? numId),
    ownerId: Number(d['ownerId'] ?? 0),
    name: String(d['name'] ?? ''),
    slug: String(d['slug'] ?? ''),
    description: String(d['description'] ?? ''),
    logoUrl: (d['logoUrl'] as string | null) ?? null,
    coverUrl: (d['coverUrl'] as string | null) ?? null,
    galleryJson: Array.isArray(d['galleryJson']) ? (d['galleryJson'] as string[]) : [],
    accentColor: String(d['accentColor'] ?? '#6842FF'),
    themeStyle: String(d['themeStyle'] ?? 'minimal'),
    phone: String(d['phone'] ?? ''),
    whatsapp: String(d['whatsapp'] ?? ''),
    email: String(d['email'] ?? ''),
    instagram: String(d['instagram'] ?? ''),
    address: String(d['address'] ?? ''),
    city: String(d['city'] ?? ''),
    state: String(d['state'] ?? ''),
    timezone: String(d['timezone'] ?? 'America/Sao_Paulo'),
    businessHoursJson: d['businessHoursJson'] as BarbershopEntity['businessHoursJson'],
    crmConfigJson: (d['crmConfigJson'] as BarbershopEntity['crmConfigJson']) ?? null,
    financeConfigJson: (d['financeConfigJson'] as BarbershopEntity['financeConfigJson']) ?? null,
    showProducts: Boolean(d['showProducts'] ?? true),
    onboardingStep: Number(d['onboardingStep'] ?? 1),
    onboardingCompleted: Boolean(d['onboardingCompleted'] ?? false),
    isDemo: Boolean(d['isDemo'] ?? false),
    isSandbox: Boolean(d['isSandbox'] ?? false),
    sandboxParentShopId: d['sandboxParentShopId'] ? Number(d['sandboxParentShopId']) : null,
    sandboxLastResetAt: toNullableDate(d['sandboxLastResetAt']),
    isPublished: Boolean(d['isPublished'] ?? true),
    plan: (d['plan'] as BarbershopEntity['plan']) || 'trial',
    subscriptionStatus: String(d['subscriptionStatus'] ?? 'trialing'),
    subscriptionExpiresAt: toDate(d['subscriptionExpiresAt']),
    mpPreapprovalId: (d['mpPreapprovalId'] as string | null) ?? null,
    createdAt: toDate(d['createdAt']),
    updatedAt: toDate(d['updatedAt']),
  };
}

function mapTeamMember(id: string, barbershopId: number, d: Record<string, unknown>): TeamMemberEntity {
  const numId = Number(d['id'] ?? id);
  return {
    id: numId,
    legacyId: Number(d['legacyId'] ?? numId),
    barbershopId: Number(d['barbershopId'] ?? barbershopId),
    userId: d['userId'] ? Number(d['userId']) : null,
    professionalId: d['professionalId'] ? Number(d['professionalId']) : null,
    name: String(d['name'] ?? ''),
    email: String(d['email'] ?? ''),
    role: String(d['role'] ?? 'barber'),
    permissionsJson: (d['permissionsJson'] as TeamMemberEntity['permissionsJson']) ?? null,
    isActive: Boolean(d['isActive'] ?? true),
    createdAt: toDate(d['createdAt']),
  };
}

function mapClient(id: string, barbershopId: number, d: Record<string, unknown>): ClientEntity {
  const numId = Number(d['id'] ?? id);
  return {
    id: numId,
    legacyId: Number(d['legacyId'] ?? numId),
    barbershopId: Number(d['barbershopId'] ?? barbershopId),
    name: String(d['name'] ?? ''),
    whatsapp: String(d['whatsapp'] ?? ''),
    normalizedPhone: String(d['normalizedPhone'] ?? ''),
    email: (d['email'] as string | null) ?? null,
    birthDate: (d['birthDate'] as string | null) ?? null,
    photoUrl: (d['photoUrl'] as string | null) ?? null,
    notes: String(d['notes'] ?? ''),
    preferences: String(d['preferences'] ?? ''),
    preferredProfessionalId: d['preferredProfessionalId']
      ? Number(d['preferredProfessionalId'])
      : null,
    appointmentRemindersConsent: Boolean(d['appointmentRemindersConsent'] ?? true),
    promoConsent: Boolean(d['promoConsent'] ?? false),
    promoConsentAt: toNullableDate(d['promoConsentAt']),
    promoConsentSource: (d['promoConsentSource'] as string | null) ?? null,
    promoConsentBy: d['promoConsentBy'] ? Number(d['promoConsentBy']) : null,
    photoConsent: Boolean(d['photoConsent'] ?? false),
    photoConsentAt: toNullableDate(d['photoConsentAt']),
    photoConsentSource: (d['photoConsentSource'] as string | null) ?? null,
    photoConsentBy: d['photoConsentBy'] ? Number(d['photoConsentBy']) : null,
    creditBalanceCents: toIntegerCents(d['creditBalanceCents'], 0),
    status: (d['status'] as ClientEntity['status']) || 'active',
    tagsJson: Array.isArray(d['tagsJson']) ? (d['tagsJson'] as string[]) : [],
    sharedPhoneFlag: Boolean(d['sharedPhoneFlag'] ?? false),
    createdAt: toDate(d['createdAt']),
    updatedAt: toDate(d['updatedAt']),
  };
}

function mapProfessional(
  id: string,
  barbershopId: number,
  d: Record<string, unknown>,
): ProfessionalEntity {
  const numId = Number(d['id'] ?? id);
  return {
    id: numId,
    legacyId: Number(d['legacyId'] ?? numId),
    barbershopId: Number(d['barbershopId'] ?? barbershopId),
    name: String(d['name'] ?? ''),
    displayName: (d['displayName'] as string | null) ?? null,
    specialty: String(d['specialty'] ?? ''),
    bio: String(d['bio'] ?? ''),
    phone: String(d['phone'] ?? ''),
    photoUrl: (d['photoUrl'] as string | null) ?? null,
    commissionRate: Number(d['commissionRate'] ?? 50),
    cardFeeRate: Number(d['cardFeeRate'] ?? 0),
    deductCardFee: Boolean(d['deductCardFee'] ?? false),
    workHoursJson: d['workHoursJson'] as ProfessionalEntity['workHoursJson'],
    isActive: Boolean(d['isActive'] ?? true),
    createdAt: toDate(d['createdAt']),
  };
}

function mapAppointment(
  id: string,
  barbershopId: number,
  d: Record<string, unknown>,
): AppointmentEntity {
  const numId = Number(d['id'] ?? id);
  return {
    id: numId,
    legacyId: Number(d['legacyId'] ?? numId),
    code: String(d['code'] ?? ''),
    barbershopId: Number(d['barbershopId'] ?? barbershopId),
    professionalId: Number(d['professionalId'] ?? 0),
    serviceId: Number(d['serviceId'] ?? 0),
    clientId: d['clientId'] ? Number(d['clientId']) : null,
    serviceNameSnapshot: String(d['serviceNameSnapshot'] ?? ''),
    priceCentsSnapshot: toIntegerCents(d['priceCentsSnapshot'], 0),
    durationMinutesSnapshot: Number(d['durationMinutesSnapshot'] ?? 30),
    commissionRateSnapshot: Number(d['commissionRateSnapshot'] ?? 50),
    cardFeeRateSnapshot: Number(d['cardFeeRateSnapshot'] ?? 0),
    deductCardFeeSnapshot: Boolean(d['deductCardFeeSnapshot'] ?? false),
    paymentMethod: String(d['paymentMethod'] ?? 'pending'),
    paymentStatus: (d['paymentStatus'] as Appointment['paymentStatus']) || 'unpaid',
    clientName: String(d['clientName'] ?? ''),
    clientWhatsapp: String(d['clientWhatsapp'] ?? ''),
    clientEmail: (d['clientEmail'] as string | null) ?? null,
    notes: String(d['notes'] ?? ''),
    date: String(d['date'] ?? ''),
    startMinutes: Number(d['startMinutes'] ?? 0),
    endMinutes: Number(d['endMinutes'] ?? 0),
    originalDate: (d['originalDate'] as string | null) ?? null,
    originalStartMinutes: d['originalStartMinutes'] != null ? Number(d['originalStartMinutes']) : null,
    effectiveDate: (d['effectiveDate'] as string | null) ?? null,
    effectiveStartMinutes:
      d['effectiveStartMinutes'] != null ? Number(d['effectiveStartMinutes']) : null,
    effectiveCompletedAt: toNullableDate(d['effectiveCompletedAt']),
    anticipatedByUserId: d['anticipatedByUserId'] ? Number(d['anticipatedByUserId']) : null,
    anticipationReason: (d['anticipationReason'] as string | null) ?? null,
    status: (d['status'] as Appointment['status']) || 'confirmed',
    source: d['source'] === 'admin' ? 'admin' : 'public',
    createdAt: toDate(d['createdAt']),
    updatedAt: toDate(d['updatedAt']),
  };
}

function mapService(id: string, barbershopId: number, d: Record<string, unknown>): ServiceEntity {
  const numId = Number(d['id'] ?? id);
  return {
    id: numId,
    legacyId: Number(d['legacyId'] ?? numId),
    barbershopId: Number(d['barbershopId'] ?? barbershopId),
    name: String(d['name'] ?? ''),
    description: String(d['description'] ?? ''),
    category: String(d['category'] ?? ''),
    priceCents: toIntegerCents(d['priceCents'], 0),
    durationMinutes: Number(d['durationMinutes'] ?? 30),
    defaultCommissionRate:
      d['defaultCommissionRate'] != null ? Number(d['defaultCommissionRate']) : null,
    isActive: Boolean(d['isActive'] ?? true),
    createdAt: toDate(d['createdAt']),
  };
}

function mapProduct(id: string, barbershopId: number, d: Record<string, unknown>): ProductEntity {
  const numId = Number(d['id'] ?? id);
  return {
    id: numId,
    legacyId: Number(d['legacyId'] ?? numId),
    barbershopId: Number(d['barbershopId'] ?? barbershopId),
    name: String(d['name'] ?? ''),
    category: String(d['category'] ?? ''),
    description: String(d['description'] ?? ''),
    photoUrl: (d['photoUrl'] as string | null) ?? null,
    barcode: (d['barcode'] as string | null) ?? null,
    costCents: toIntegerCents(d['costCents'], 0),
    priceCents: toIntegerCents(d['priceCents'], 0),
    stockQuantity: Number(d['stockQuantity'] ?? 0),
    minStock: Number(d['minStock'] ?? 0),
    isActive: Boolean(d['isActive'] ?? true),
    showOnPublic: Boolean(d['showOnPublic'] ?? true),
    createdAt: toDate(d['createdAt']),
  };
}

function mapStockMovement(
  id: string,
  barbershopId: number,
  d: Record<string, unknown>,
): StockMovementEntity {
  const numId = Number(d['id'] ?? id);
  return {
    id: numId,
    legacyId: Number(d['legacyId'] ?? numId),
    barbershopId: Number(d['barbershopId'] ?? barbershopId),
    productId: Number(d['productId'] ?? 0),
    type: (d['type'] as StockMovementEntity['type']) || 'in',
    quantity: Number(d['quantity'] ?? 0),
    reason: String(d['reason'] ?? ''),
    createdBy: d['createdBy'] ? Number(d['createdBy']) : null,
    createdAt: toDate(d['createdAt']),
  };
}

function mapOrder(id: string, barbershopId: number, d: Record<string, unknown>): OrderRecord {
  const numId = Number(d['id'] ?? id);
  return {
    id: numId,
    barbershopId: Number(d['barbershopId'] ?? barbershopId),
    code: String(d['code'] ?? ''),
    type: (d['type'] as OrderRecord['type']) || 'pos',
    status: (d['status'] as OrderRecord['status']) || 'open',
    clientId: d['clientId'] ? Number(d['clientId']) : null,
    clientName: String(d['clientName'] ?? 'Cliente Balcão'),
    appointmentId: d['appointmentId'] ? Number(d['appointmentId']) : null,
    professionalId: d['professionalId'] ? Number(d['professionalId']) : null,
    professionalName: (d['professionalName'] as string | null) ?? null,
    subtotalCents: toIntegerCents(d['subtotalCents'], 0),
    discountCents: toIntegerCents(d['discountCents'], 0),
    discountReason: String(d['discountReason'] ?? ''),
    discountApprovedByUserId: d['discountApprovedByUserId']
      ? Number(d['discountApprovedByUserId'])
      : null,
    discountApprovedByName: (d['discountApprovedByName'] as string | null) ?? null,
    discountApprovalJson: (d['discountApprovalJson'] as OrderRecord['discountApprovalJson']) ?? null,
    surchargeCents: toIntegerCents(d['surchargeCents'], 0),
    tipCents: toIntegerCents(d['tipCents'], 0),
    taxCents: toIntegerCents(d['taxCents'], 0),
    totalCents: toIntegerCents(d['totalCents'], 0),
    paidCents: toIntegerCents(d['paidCents'], 0),
    refundedCents: toIntegerCents(d['refundedCents'], 0),
    balanceCents: toIntegerCents(d['balanceCents'], 0),
    correlationId: (d['correlationId'] as string | null) ?? null,
    notes: String(d['notes'] ?? ''),
    cancelReason: (d['cancelReason'] as string | null) ?? null,
    effectiveDate: String(d['effectiveDate'] ?? ''),
    paidAt: d['paidAt'] ? toDate(d['paidAt']).toISOString() : null,
    createdAt: toDate(d['createdAt']).toISOString(),
    updatedAt: toDate(d['updatedAt']).toISOString(),
    items: Array.isArray(d['items']) ? (d['items'] as OrderRecord['items']) : [],
    payments: Array.isArray(d['payments']) ? (d['payments'] as OrderRecord['payments']) : [],
  };
}

function mapPayment(id: string, d: Record<string, unknown>): OrderRecord['payments'][number] {
  const numId = Number(d['id'] ?? id);
  return {
    id: numId,
    orderId: Number(d['orderId'] ?? 0),
    cashRegisterId: d['cashRegisterId'] ? Number(d['cashRegisterId']) : null,
    method: (d['method'] as OrderRecord['payments'][number]['method']) || 'cash',
    amountCents: toIntegerCents(d['amountCents'], 0),
    appliedPaymentCents: toIntegerCents(d['appliedPaymentCents'] ?? d['amountCents'], 0),
    tenderedCents: toIntegerCents(d['tenderedCents'] ?? d['amountCents'], 0),
    changeCents: toIntegerCents(d['changeCents'], 0),
    refundedCents: toIntegerCents(d['refundedCents'], 0),
    correlationId: (d['correlationId'] as string | null) ?? null,
    cardBrand: (d['cardBrand'] as string | null) ?? null,
    cardAcquirer: (d['cardAcquirer'] as string | null) ?? null,
    installments: Number(d['installments'] ?? 1),
    feeRateBps: Number(d['feeRateBps'] ?? 0),
    anticipationFeeBps: Number(d['anticipationFeeBps'] ?? 0),
    feeCents: toIntegerCents(d['feeCents'], 0),
    netAmountCents: toIntegerCents(d['netAmountCents'], 0),
    settlementDays: Number(d['settlementDays'] ?? 0),
    expectedSettlementDate: String(d['expectedSettlementDate'] ?? ''),
    settlementStatus: d['settlementStatus'] === 'pending' ? 'pending' : 'settled',
    origin: d['origin'] === 'provider' ? 'provider' : 'manual',
    status: d['status'] === 'refunded' ? 'refunded' : 'active',
    refundReason: (d['refundReason'] as string | null) ?? null,
    paidAt: toDate(d['paidAt']).toISOString(),
  };
}

function mapCashRegister(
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
    openedByUserId: d['openedByUserId'] ? Number(d['openedByUserId']) : null,
    openedByName: String(d['openedByName'] ?? ''),
    openedAt: toDate(d['openedAt']).toISOString(),
    openingBalanceCents: toIntegerCents(d['openingBalanceCents'], 0),
    openingNotes: String(d['openingNotes'] ?? ''),
    closedByUserId: d['closedByUserId'] ? Number(d['closedByUserId']) : null,
    closedByName: (d['closedByName'] as string | null) ?? null,
    closedAt: d['closedAt'] ? toDate(d['closedAt']).toISOString() : null,
    expectedCashCents: toIntegerCents(d['expectedCashCents'], 0),
    countedCashCents: d['countedCashCents'] != null ? toIntegerCents(d['countedCashCents'], 0) : null,
    divergenceCents: d['divergenceCents'] != null ? toIntegerCents(d['divergenceCents'], 0) : null,
    divergenceReason: (d['divergenceReason'] as string | null) ?? null,
    blindMode: Boolean(d['blindMode'] ?? false),
    denominationsJson: (d['denominationsJson'] as Record<string, number> | null) ?? null,
    alertsSnapshotJson: (d['alertsSnapshotJson'] as CashRegister['alertsSnapshotJson']) ?? null,
    approvedByUserId: d['approvedByUserId'] ? Number(d['approvedByUserId']) : null,
    approvedByName: (d['approvedByName'] as string | null) ?? null,
    summaryJson: (d['summaryJson'] as Record<string, unknown> | null) ?? null,
  };
}

function mapCashMovement(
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
    method: (d['method'] as CashMovement['method']) || 'cash',
    amountCents: toIntegerCents(d['amountCents'], 0),
    netAmountCents: toIntegerCents(d['netAmountCents'], 0),
    feeCents: toIntegerCents(d['feeCents'], 0),
    settled: Boolean(d['settled'] ?? true),
    reason: String(d['reason'] ?? ''),
    originOrDest: String(d['originOrDest'] ?? ''),
    referenceType: (d['referenceType'] as string | null) ?? null,
    referenceId: (d['referenceId'] as string | null) ?? null,
    createdByUserId: d['createdByUserId'] ? Number(d['createdByUserId']) : null,
    createdByName: String(d['createdByName'] ?? ''),
    createdAt: toDate(d['createdAt']).toISOString(),
  };
}

function mapCommissionRule(
  id: string,
  barbershopId: number,
  d: Record<string, unknown>,
): CommissionRule {
  const numId = Number(d['id'] ?? id);
  return {
    id: numId,
    barbershopId: Number(d['barbershopId'] ?? barbershopId),
    professionalId: d['professionalId'] ? Number(d['professionalId']) : null,
    itemType: d['itemType'] === 'product' ? 'product' : 'service',
    serviceId: d['serviceId'] ? Number(d['serviceId']) : null,
    productId: d['productId'] ? Number(d['productId']) : null,
    ruleType: d['ruleType'] === 'fixed' ? 'fixed' : 'percent',
    percentRate: Number(d['percentRate'] ?? 0),
    fixedCents: toIntegerCents(d['fixedCents'], 0),
    progressiveTiersJson: Array.isArray(d['progressiveTiersJson'])
      ? (d['progressiveTiersJson'] as CommissionRule['progressiveTiersJson'])
      : [],
    dayKeysJson: Array.isArray(d['dayKeysJson'])
      ? (d['dayKeysJson'] as CommissionRule['dayKeysJson'])
      : [],
    startHour: (d['startHour'] as string | null) ?? null,
    endHour: (d['endHour'] as string | null) ?? null,
    priority: Number(d['priority'] ?? 0),
    isActive: Boolean(d['isActive'] ?? true),
    createdAt: toDate(d['createdAt']).toISOString(),
  };
}

function mapCommissionPayout(
  id: string,
  barbershopId: number,
  d: Record<string, unknown>,
): CommissionPayoutEntity {
  const numId = Number(d['id'] ?? id);
  return {
    id: numId,
    legacyId: Number(d['legacyId'] ?? numId),
    barbershopId: Number(d['barbershopId'] ?? barbershopId),
    code: String(d['code'] ?? ''),
    professionalId: Number(d['professionalId'] ?? 0),
    periodStart: String(d['periodStart'] ?? ''),
    periodEnd: String(d['periodEnd'] ?? ''),
    grossCents: toIntegerCents(d['grossCents'], 0),
    cardFeeCents: toIntegerCents(d['cardFeeCents'], 0),
    advanceCents: toIntegerCents(d['advanceCents'], 0),
    commissionCents: toIntegerCents(d['commissionCents'], 0),
    netPayoutCents: toIntegerCents(d['netPayoutCents'], 0),
    servicesCount: Number(d['servicesCount'] ?? 0),
    productsCount: Number(d['productsCount'] ?? 0),
    status: (d['status'] as CommissionPayoutEntity['status']) || 'pending',
    financialEntryId: d['financialEntryId'] ? Number(d['financialEntryId']) : null,
    cashRegisterId: d['cashRegisterId'] ? Number(d['cashRegisterId']) : null,
    paymentMethod: (d['paymentMethod'] as string | null) ?? null,
    notes: String(d['notes'] ?? ''),
    itemIdsJson: Array.isArray(d['itemIdsJson']) ? (d['itemIdsJson'] as string[]) : [],
    paidAt: toNullableDate(d['paidAt']),
    createdByUserId: d['createdByUserId'] ? Number(d['createdByUserId']) : null,
    createdAt: toDate(d['createdAt']),
  };
}

function mapExpenseCategory(
  id: string,
  barbershopId: number,
  d: Record<string, unknown>,
): ExpenseCategoryEntity {
  const numId = Number(d['id'] ?? id);
  return {
    id: numId,
    legacyId: Number(d['legacyId'] ?? numId),
    barbershopId: Number(d['barbershopId'] ?? barbershopId),
    name: String(d['name'] ?? ''),
    type: (d['type'] as ExpenseCategoryEntity['type']) || 'operational',
    isDefault: Boolean(d['isDefault'] ?? false),
    color: String(d['color'] ?? '#6842FF'),
    createdAt: toDate(d['createdAt']),
  };
}

function mapFinancialEntry(
  id: string,
  barbershopId: number,
  d: Record<string, unknown>,
): FinancialEntry {
  const numId = Number(d['id'] ?? id);
  return {
    id: numId,
    barbershopId: Number(d['barbershopId'] ?? barbershopId),
    kind: d['kind'] === 'receivable' ? 'receivable' : 'payable',
    categoryId: d['categoryId'] ? Number(d['categoryId']) : null,
    categoryName: (d['categoryName'] as string | null) ?? null,
    categoryType: (d['categoryType'] as FinancialEntry['categoryType']) ?? null,
    description: String(d['description'] ?? ''),
    counterparty: String(d['counterparty'] ?? ''),
    amountCents: toIntegerCents(d['amountCents'], 0),
    paidAmountCents: toIntegerCents(d['paidAmountCents'], 0),
    interestCents: toIntegerCents(d['interestCents'], 0),
    fineCents: toIntegerCents(d['fineCents'], 0),
    discountCents: toIntegerCents(d['discountCents'], 0),
    competenceDate: String(d['competenceDate'] ?? ''),
    dueDate: String(d['dueDate'] ?? ''),
    paidDate: (d['paidDate'] as string | null) ?? null,
    paymentMethod: (d['paymentMethod'] as FinancialEntry['paymentMethod']) ?? null,
    recurrence: (d['recurrence'] as FinancialEntry['recurrence']) || 'once',
    recurrenceGroupId: (d['recurrenceGroupId'] as string | null) ?? null,
    recurrenceSeq: Number(d['recurrenceSeq'] ?? 1),
    status: (d['status'] as FinancialEntry['status']) || 'pending',
    orderId: d['orderId'] ? Number(d['orderId']) : null,
    appointmentId: d['appointmentId'] ? Number(d['appointmentId']) : null,
    cashRegisterId: d['cashRegisterId'] ? Number(d['cashRegisterId']) : null,
    receiptUrl: (d['receiptUrl'] as string | null) ?? null,
    notes: String(d['notes'] ?? ''),
    isSystemGenerated: Boolean(d['isSystemGenerated'] ?? false),
    createdAt: toDate(d['createdAt']).toISOString(),
  };
}

function mapFinancialGoal(
  id: string,
  barbershopId: number,
  d: Record<string, unknown>,
): FinancialGoalEntity {
  const numId = Number(d['id'] ?? id);
  return {
    id: numId,
    legacyId: Number(d['legacyId'] ?? numId),
    barbershopId: Number(d['barbershopId'] ?? barbershopId),
    scope: d['scope'] === 'professional' ? 'professional' : 'shop',
    professionalId: d['professionalId'] ? Number(d['professionalId']) : null,
    metric: (d['metric'] as FinancialGoalEntity['metric']) || 'revenue',
    periodType: (d['periodType'] as FinancialGoalEntity['periodType']) || 'monthly',
    periodKey: String(d['periodKey'] ?? ''),
    targetValue: Number(d['targetValue'] ?? 0),
    isActive: Boolean(d['isActive'] ?? true),
    createdAt: toDate(d['createdAt']),
    updatedAt: toDate(d['updatedAt']),
  };
}

function mapGiftCard(id: string, barbershopId: number, d: Record<string, unknown>): GiftCardEntity {
  const numId = Number(d['id'] ?? id);
  return {
    id: numId,
    legacyId: Number(d['legacyId'] ?? numId),
    barbershopId: Number(d['barbershopId'] ?? barbershopId),
    code: String(d['code'] ?? ''),
    clientId: d['clientId'] ? Number(d['clientId']) : null,
    initialCents: toIntegerCents(d['initialCents'], 0),
    balanceCents: toIntegerCents(d['balanceCents'], 0),
    status: (d['status'] as GiftCardEntity['status']) || 'active',
    expiresAt: toNullableDate(d['expiresAt']),
    createdAt: toDate(d['createdAt']),
  };
}

function mapSubscriptionPayment(id: string, d: Record<string, unknown>): SubscriptionPaymentEntity {
  const numId = Number(d['id'] ?? id);
  return {
    id: numId,
    legacyId: Number(d['legacyId'] ?? numId),
    barbershopId: Number(d['barbershopId'] ?? 0),
    plan: d['plan'] === 'annual' ? 'annual' : 'monthly',
    amountCents: toIntegerCents(d['amountCents'], 0),
    status: String(d['status'] ?? 'pending'),
    paymentMethod: String(d['paymentMethod'] ?? 'pix'),
    idempotencyKey: String(d['idempotencyKey'] ?? ''),
    mpPaymentId: (d['mpPaymentId'] as string | null) ?? null,
    mpPreferenceId: (d['mpPreferenceId'] as string | null) ?? null,
    checkoutUrl: (d['checkoutUrl'] as string | null) ?? null,
    paidAt: toNullableDate(d['paidAt']),
    periodStart: toNullableDate(d['periodStart']),
    periodEnd: toNullableDate(d['periodEnd']),
    createdAt: toDate(d['createdAt']),
  };
}

function mapAuditLog(id: string, d: Record<string, unknown>): AuditLogEntity {
  const numId = Number(d['id'] ?? id);
  return {
    id: numId,
    legacyId: Number(d['legacyId'] ?? numId),
    barbershopId: d['barbershopId'] != null ? Number(d['barbershopId']) : null,
    userId: d['userId'] != null ? Number(d['userId']) : null,
    actorName: String(d['actorName'] ?? 'Sistema'),
    actorRole: String(d['actorRole'] ?? 'system'),
    module: String(d['module'] ?? 'geral'),
    action: String(d['action'] ?? ''),
    entityType: String(d['entityType'] ?? ''),
    entityId: (d['entityId'] as string | null) ?? null,
    reason: (d['reason'] as string | null) ?? null,
    beforeJson: (d['beforeJson'] as Record<string, unknown> | null) ?? null,
    afterJson: (d['afterJson'] as Record<string, unknown> | null) ?? null,
    detailsJson: (d['detailsJson'] as Record<string, unknown> | null) ?? null,
    ipAddress: (d['ipAddress'] as string | null) ?? null,
    userAgent: (d['userAgent'] as string | null) ?? null,
    isSandbox: Boolean(d['isSandbox'] ?? false),
    createdAt: toDate(d['createdAt']),
  };
}

function mapIntegrityReport(
  id: string,
  barbershopId: number,
  d: Record<string, unknown>,
): IntegrityReportEntity {
  const numId = Number(d['id'] ?? id);
  return {
    id: numId,
    legacyId: Number(d['legacyId'] ?? numId),
    barbershopId: Number(d['barbershopId'] ?? barbershopId),
    runByUserId: d['runByUserId'] ? Number(d['runByUserId']) : null,
    runByName: String(d['runByName'] ?? ''),
    overallStatus: (d['overallStatus'] as IntegrityReportEntity['overallStatus']) || 'ok',
    okCount: Number(d['okCount'] ?? 0),
    warningCount: Number(d['warningCount'] ?? 0),
    criticalCount: Number(d['criticalCount'] ?? 0),
    checksJson: Array.isArray(d['checksJson'])
      ? (d['checksJson'] as IntegrityReportEntity['checksJson'])
      : [],
    createdAt: toDate(d['createdAt']),
  };
}

function mapSession(jti: string, d: Record<string, unknown>): SessionEntity {
  return {
    jti: String(d['jti'] ?? jti),
    userId: d['userId'] != null ? Number(d['userId']) : null,
    adminAccountId: d['adminAccountId'] != null ? Number(d['adminAccountId']) : null,
    kind: d['kind'] === 'superadmin' ? 'superadmin' : 'user',
    tokenVersion: Number(d['tokenVersion'] ?? 1),
    userAgent: String(d['userAgent'] ?? ''),
    ipAddress: String(d['ipAddress'] ?? ''),
    expiresAt: toDate(d['expiresAt']),
    lastSeenAt: toDate(d['lastSeenAt']),
    revokedAt: toNullableDate(d['revokedAt']),
    revokeReason: (d['revokeReason'] as string | null) ?? null,
    createdAt: toDate(d['createdAt']),
  };
}

function mapAdminAccount(id: string, d: Record<string, unknown>): AdminAccountEntity {
  const numId = Number(d['id'] ?? id);
  return {
    id: numId,
    legacyId: Number(d['legacyId'] ?? numId),
    email: String(d['email'] ?? ''),
    name: String(d['name'] ?? ''),
    passwordHash: String(d['passwordHash'] ?? ''),
    role: d['role'] === 'support_ops' ? 'support_ops' : 'global_admin',
    mfaEnabled: Boolean(d['mfaEnabled'] ?? false),
    mfaSecretEnc: (d['mfaSecretEnc'] as string | null) ?? null,
    mfaRecoveryHashesJson: Array.isArray(d['mfaRecoveryHashesJson'])
      ? (d['mfaRecoveryHashesJson'] as string[])
      : [],
    tokenVersion: Number(d['tokenVersion'] ?? 1),
    failedAttempts: Number(d['failedAttempts'] ?? 0),
    lockedUntil: toNullableDate(d['lockedUntil']),
    isActive: Boolean(d['isActive'] ?? true),
    lastLoginAt: toNullableDate(d['lastLoginAt']),
    createdAt: toDate(d['createdAt']),
    updatedAt: toDate(d['updatedAt']),
  };
}
