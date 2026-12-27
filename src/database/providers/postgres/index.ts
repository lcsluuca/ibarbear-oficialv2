import crypto from 'node:crypto';
import { and, asc, desc, eq, gt, gte, ilike, isNull, lte, ne, or, sql } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import {
  adminAccounts,
  appointments,
  auditLogs,
  authTokens,
  barbershops,
  cashMovements,
  cashRegisters,
  clientActivityNotes,
  clientCutPhotos,
  clientErrorLogs,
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
  platformConfig,
  products,
  professionals,
  services,
  stockMovements,
  subscriptionPayments,
  supportTickets,
  systemLogs,
  teamMembers,
  userSessions,
  users,
} from '../../../db/schema.ts';
import { DEFAULT_EXPENSE_CATEGORIES } from '../../../utils/erpFinance.ts';
import type {
  Appointment,
  CashMovement,
  CashRegister,
  CommissionRule,
  FinancialEntry,
  OrderItemRecord,
  OrderPaymentRecord,
  OrderRecord,
} from '../../../types/index.ts';
import { decodeCursor, encodeCursor } from '../../adapters/firestoreAdapters.ts';
import {
  assertIntegerCents,
  assertTenantOwnership,
  ConflictError,
  NotFoundError,
} from '../../validators/databaseValidators.ts';
import type {
  AdminAccountEntity,
  AppointmentEntity,
  AuditLogEntity,
  AuthTokenEntity,
  BarbershopEntity,
  ClientCutPhotoEntity,
  ClientEntity,
  ClientErrorLogEntity,
  ClientNoteEntity,
  CommissionPayoutEntity,
  CursorPage,
  DatabaseContext,
  ExpenseCategoryEntity,
  FinancialGoalEntity,
  GiftCardEntity,
  IntegrityReportEntity,
  PaginationInput,
  ProductEntity,
  ProfessionalEntity,
  ServiceEntity,
  SessionEntity,
  StockMovementEntity,
  SubscriptionPaymentEntity,
  SupportTicketEntity,
  SystemLogEntity,
  TeamMemberEntity,
  UserEntity,
} from '../../interfaces/repositories.ts';

function dateKeyToLockInt(dateKey: string): number {
  return Number(dateKey.replace(/\D/g, '')) || 0;
}

function paginateRows<T extends { id: number }>(
  rows: T[],
  limit: number,
): CursorPage<T> {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore && items.length > 0 ? encodeCursor(items[items.length - 1].id) : null;
  return { items, nextCursor, hasMore };
}

function mapPgOrder(
  o: typeof orders.$inferSelect,
  items: Array<typeof orderItems.$inferSelect>,
  payments: Array<typeof orderPayments.$inferSelect>,
): OrderRecord {
  return {
    id: o.id,
    barbershopId: o.barbershopId,
    code: o.code,
    type: o.type as OrderRecord['type'],
    status: o.status as OrderRecord['status'],
    clientId: o.clientId,
    clientName: o.clientName,
    appointmentId: o.appointmentId,
    professionalId: o.professionalId,
    professionalName: null,
    subtotalCents: o.subtotalCents,
    discountCents: o.discountCents,
    discountReason: o.discountReason,
    discountApprovedByUserId: o.discountApprovedByUserId,
    discountApprovedByName: o.discountApprovedByName,
    discountApprovalJson: o.discountApprovalJson ?? null,
    surchargeCents: o.surchargeCents,
    tipCents: o.tipCents,
    taxCents: o.taxCents,
    totalCents: o.totalCents,
    paidCents: o.paidCents,
    refundedCents: o.refundedCents,
    balanceCents: o.balanceCents,
    correlationId: o.correlationId,
    notes: o.notes,
    cancelReason: o.cancelReason,
    effectiveDate: o.effectiveDate,
    paidAt: o.paidAt ? o.paidAt.toISOString() : null,
    createdAt: o.createdAt.toISOString(),
    updatedAt: o.updatedAt.toISOString(),
    items: items.map(
      (i): OrderItemRecord => ({
        id: i.id,
        orderId: i.orderId,
        itemType: i.itemType as OrderItemRecord['itemType'],
        serviceId: i.serviceId,
        productId: i.productId,
        professionalId: i.professionalId,
        descriptionSnapshot: i.descriptionSnapshot,
        quantity: i.quantity,
        unitPriceCents: i.unitPriceCents,
        costCentsSnapshot: i.costCentsSnapshot,
        discountCents: i.discountCents,
        totalCents: i.totalCents,
        commissionRateSnapshot: i.commissionRateSnapshot,
        commissionFixedCents: i.commissionFixedCents,
        commissionCents: i.commissionCents,
        commissionRuleSource: i.commissionRuleSource,
        returnedQuantity: i.returnedQuantity,
        restockedQuantity: i.restockedQuantity,
      }),
    ),
    payments: payments.map(
      (p): OrderPaymentRecord => ({
        id: p.id,
        orderId: p.orderId,
        cashRegisterId: p.cashRegisterId,
        method: p.method as OrderPaymentRecord['method'],
        amountCents: p.amountCents,
        appliedPaymentCents: p.appliedPaymentCents,
        tenderedCents: p.tenderedCents,
        changeCents: p.changeCents,
        refundedCents: p.refundedCents,
        correlationId: p.correlationId,
        cardBrand: p.cardBrand,
        cardAcquirer: p.cardAcquirer,
        installments: p.installments,
        feeRateBps: p.feeRateBps,
        anticipationFeeBps: p.anticipationFeeBps,
        feeCents: p.feeCents,
        netAmountCents: p.netAmountCents,
        settlementDays: p.settlementDays,
        expectedSettlementDate: p.expectedSettlementDate,
        settlementStatus: p.settlementStatus as OrderPaymentRecord['settlementStatus'],
        origin: p.origin as OrderPaymentRecord['origin'],
        status: p.status as OrderPaymentRecord['status'],
        refundReason: p.refundReason,
        paidAt: p.paidAt.toISOString(),
      }),
    ),
  };
}

export function createPostgresDatabaseContext(): DatabaseContext {
  return {
    provider: 'postgres',

    users: {
      async findById(id) {
        const [row] = await db.select().from(users).where(eq(users.id, id)).limit(1);
        return row ? (row as unknown as UserEntity) : null;
      },
      async findByUid(uid) {
        const [row] = await db.select().from(users).where(eq(users.uid, uid)).limit(1);
        return row ? (row as unknown as UserEntity) : null;
      },
      async findByEmail(email) {
        const [row] = await db
          .select()
          .from(users)
          .where(eq(users.email, email.trim().toLowerCase()))
          .limit(1);
        return row ? (row as unknown as UserEntity) : null;
      },
      async create(input) {
        const [row] = await db
          .insert(users)
          .values({
            uid: input.uid,
            email: input.email.trim().toLowerCase(),
            name: input.name,
            passwordHash: input.passwordHash,
            emailVerified: input.emailVerified,
            role: input.role,
            avatarUrl: input.avatarUrl,
            tokenVersion: input.tokenVersion,
            failedLoginAttempts: input.failedLoginAttempts,
            lockedUntil: input.lockedUntil,
            passwordChangedAt: input.passwordChangedAt,
          })
          .returning();
        return row as unknown as UserEntity;
      },
      async update(id, patch) {
        const [row] = await db
          .update(users)
          .set(patch as Partial<typeof users.$inferInsert>)
          .where(eq(users.id, id))
          .returning();
        return row ? (row as unknown as UserEntity) : null;
      },
      async upsertFromFirebase(input) {
        const normEmail = input.email.trim().toLowerCase();
        const [existingByEmail] = await db
          .select()
          .from(users)
          .where(eq(users.email, normEmail))
          .limit(1);
        if (existingByEmail?.lockedUntil && existingByEmail.lockedUntil.getTime() > Date.now()) {
          return null;
        }
        if (existingByEmail) {
          const [updated] = await db
            .update(users)
            .set({
              uid: input.uid,
              emailVerified: existingByEmail.emailVerified || input.emailVerified,
              avatarUrl: input.avatarUrl ?? existingByEmail.avatarUrl,
              role: input.isAdmin ? 'superadmin' : existingByEmail.role,
            })
            .where(eq(users.id, existingByEmail.id))
            .returning();
          return updated ? (updated as unknown as UserEntity) : null;
        }
        const [inserted] = await db
          .insert(users)
          .values({
            uid: input.uid,
            email: normEmail,
            name: input.name,
            emailVerified: input.emailVerified,
            avatarUrl: input.avatarUrl,
            role: input.isAdmin ? 'superadmin' : 'owner',
          })
          .onConflictDoUpdate({
            target: users.uid,
            set: {
              email: normEmail,
              name: input.name,
              emailVerified: input.emailVerified,
            },
          })
          .returning();
        return inserted ? (inserted as unknown as UserEntity) : null;
      },
      async incrementTokenVersion(id) {
        const [updated] = await db
          .update(users)
          .set({ tokenVersion: sql`${users.tokenVersion} + 1` })
          .where(eq(users.id, id))
          .returning({ tokenVersion: users.tokenVersion });
        return updated?.tokenVersion ?? 1;
      },
    },

    barbershops: {
      async findById(id) {
        const [row] = await db.select().from(barbershops).where(eq(barbershops.id, id)).limit(1);
        if (!row) return null;
        return { ...row, timezone: 'America/Sao_Paulo' } as unknown as BarbershopEntity;
      },
      async findBySlug(slug) {
        const [row] = await db
          .select()
          .from(barbershops)
          .where(eq(barbershops.slug, slug.trim().toLowerCase()))
          .limit(1);
        if (!row) return null;
        return { ...row, timezone: 'America/Sao_Paulo' } as unknown as BarbershopEntity;
      },
      async findByOwner(ownerId) {
        const rows = await db
          .select()
          .from(barbershops)
          .where(eq(barbershops.ownerId, ownerId))
          .orderBy(asc(barbershops.id));
        return rows.map((r) => ({ ...r, timezone: 'America/Sao_Paulo' }) as unknown as BarbershopEntity);
      },
      async findSandboxByParent(ownerId, parentShopId) {
        const [row] = await db
          .select()
          .from(barbershops)
          .where(
            and(
              eq(barbershops.ownerId, ownerId),
              eq(barbershops.isSandbox, true),
              eq(barbershops.sandboxParentShopId, parentShopId),
            ),
          )
          .limit(1);
        return row ? ({ ...row, timezone: 'America/Sao_Paulo' } as unknown as BarbershopEntity) : null;
      },
      async listAll(page?: PaginationInput) {
        const limit = Math.min(200, Math.max(1, page?.limit ?? 50));
        const cursorNum = Number(decodeCursor(page?.cursor) || 0);
        const rows = await db
          .select()
          .from(barbershops)
          .where(cursorNum > 0 ? sql`${barbershops.id} < ${cursorNum}` : undefined)
          .orderBy(desc(barbershops.id))
          .limit(limit + 1);
        return paginateRows(
          rows.map((r) => ({ ...r, timezone: 'America/Sao_Paulo' }) as unknown as BarbershopEntity),
          limit,
        );
      },
      async create(input) {
        const [row] = await db
          .insert(barbershops)
          .values({
            ownerId: input.ownerId,
            name: input.name,
            slug: input.slug.trim().toLowerCase(),
            description: input.description,
            logoUrl: input.logoUrl,
            coverUrl: input.coverUrl,
            galleryJson: input.galleryJson,
            accentColor: input.accentColor,
            themeStyle: input.themeStyle,
            phone: input.phone,
            whatsapp: input.whatsapp,
            email: input.email,
            instagram: input.instagram,
            address: input.address,
            city: input.city,
            state: input.state,
            businessHoursJson: input.businessHoursJson,
            crmConfigJson: input.crmConfigJson,
            financeConfigJson: input.financeConfigJson,
            showProducts: input.showProducts,
            onboardingStep: input.onboardingStep,
            onboardingCompleted: input.onboardingCompleted,
            isDemo: input.isDemo,
            isSandbox: input.isSandbox,
            sandboxParentShopId: input.sandboxParentShopId,
            sandboxLastResetAt: input.sandboxLastResetAt,
            isPublished: input.isPublished,
            plan: input.plan,
            subscriptionStatus: input.subscriptionStatus,
            subscriptionExpiresAt: input.subscriptionExpiresAt,
            mpPreapprovalId: input.mpPreapprovalId,
          })
          .returning();
        return { ...row, timezone: 'America/Sao_Paulo' } as unknown as BarbershopEntity;
      },
      async update(id, patch) {
        const [row] = await db
          .update(barbershops)
          .set({ ...(patch as Partial<typeof barbershops.$inferInsert>), updatedAt: new Date() })
          .where(eq(barbershops.id, id))
          .returning();
        return row ? ({ ...row, timezone: 'America/Sao_Paulo' } as unknown as BarbershopEntity) : null;
      },
    },

    team: {
      async listByShop(barbershopId) {
        const rows = await db
          .select()
          .from(teamMembers)
          .where(eq(teamMembers.barbershopId, barbershopId))
          .orderBy(asc(teamMembers.id));
        return rows as unknown as TeamMemberEntity[];
      },
      async findActiveByUser(barbershopId, userId) {
        const [row] = await db
          .select()
          .from(teamMembers)
          .where(
            and(
              eq(teamMembers.barbershopId, barbershopId),
              eq(teamMembers.userId, userId),
              eq(teamMembers.isActive, true),
            ),
          )
          .limit(1);
        return row ? (row as unknown as TeamMemberEntity) : null;
      },
      async create(input) {
        const [row] = await db
          .insert(teamMembers)
          .values({
            barbershopId: input.barbershopId,
            userId: input.userId,
            professionalId: input.professionalId,
            name: input.name,
            email: input.email,
            role: input.role,
            permissionsJson: input.permissionsJson,
            isActive: input.isActive,
          })
          .returning();
        return row as unknown as TeamMemberEntity;
      },
      async update(barbershopId, id, patch) {
        const [row] = await db
          .update(teamMembers)
          .set(patch as Partial<typeof teamMembers.$inferInsert>)
          .where(and(eq(teamMembers.barbershopId, barbershopId), eq(teamMembers.id, id)))
          .returning();
        return row ? (row as unknown as TeamMemberEntity) : null;
      },
      async deactivate(barbershopId, id) {
        const updated = await db
          .update(teamMembers)
          .set({ isActive: false })
          .where(and(eq(teamMembers.barbershopId, barbershopId), eq(teamMembers.id, id)))
          .returning();
        return updated.length > 0;
      },
    },

    clients: {
      async listByShop(barbershopId, page) {
        const limit = Math.min(200, Math.max(1, page?.limit ?? 50));
        const cursorNum = Number(decodeCursor(page?.cursor) || 0);
        const rows = await db
          .select()
          .from(clients)
          .where(
            cursorNum > 0
              ? and(eq(clients.barbershopId, barbershopId), sql`${clients.id} < ${cursorNum}`)
              : eq(clients.barbershopId, barbershopId),
          )
          .orderBy(desc(clients.id))
          .limit(limit + 1);
        return paginateRows(rows as unknown as ClientEntity[], limit);
      },
      async findById(barbershopId, id) {
        const [row] = await db
          .select()
          .from(clients)
          .where(and(eq(clients.barbershopId, barbershopId), eq(clients.id, id)))
          .limit(1);
        return row ? (row as unknown as ClientEntity) : null;
      },
      async findByNormalizedPhone(barbershopId, phone) {
        const [row] = await db
          .select()
          .from(clients)
          .where(and(eq(clients.barbershopId, barbershopId), eq(clients.normalizedPhone, phone)))
          .limit(1);
        return row ? (row as unknown as ClientEntity) : null;
      },
      async create(input) {
        assertIntegerCents(input.creditBalanceCents, 'creditBalanceCents');
        const [row] = await db
          .insert(clients)
          .values(input as unknown as typeof clients.$inferInsert)
          .returning();
        return row as unknown as ClientEntity;
      },
      async update(barbershopId, id, patch) {
        const [row] = await db
          .update(clients)
          .set({ ...(patch as Partial<typeof clients.$inferInsert>), updatedAt: new Date() })
          .where(and(eq(clients.barbershopId, barbershopId), eq(clients.id, id)))
          .returning();
        return row ? (row as unknown as ClientEntity) : null;
      },
      async remove(barbershopId, id) {
        const deleted = await db
          .delete(clients)
          .where(and(eq(clients.barbershopId, barbershopId), eq(clients.id, id)))
          .returning();
        return deleted.length > 0;
      },
    },

    professionals: {
      async listByShop(barbershopId, onlyActive = false) {
        const rows = await db
          .select()
          .from(professionals)
          .where(
            onlyActive
              ? and(eq(professionals.barbershopId, barbershopId), eq(professionals.isActive, true))
              : eq(professionals.barbershopId, barbershopId),
          )
          .orderBy(asc(professionals.id));
        return rows as unknown as ProfessionalEntity[];
      },
      async findById(barbershopId, id) {
        const [row] = await db
          .select()
          .from(professionals)
          .where(and(eq(professionals.barbershopId, barbershopId), eq(professionals.id, id)))
          .limit(1);
        return row ? (row as unknown as ProfessionalEntity) : null;
      },
      async create(input) {
        const [row] = await db
          .insert(professionals)
          .values(input as unknown as typeof professionals.$inferInsert)
          .returning();
        return row as unknown as ProfessionalEntity;
      },
      async update(barbershopId, id, patch) {
        const [row] = await db
          .update(professionals)
          .set(patch as Partial<typeof professionals.$inferInsert>)
          .where(and(eq(professionals.barbershopId, barbershopId), eq(professionals.id, id)))
          .returning();
        return row ? (row as unknown as ProfessionalEntity) : null;
      },
      async remove(barbershopId, id) {
        const deleted = await db
          .delete(professionals)
          .where(and(eq(professionals.barbershopId, barbershopId), eq(professionals.id, id)))
          .returning();
        return deleted.length > 0;
      },
    },

    appointments: {
      async listByShop(barbershopId, filters) {
        const limit = Math.min(200, Math.max(1, filters?.limit ?? 100));
        const cursorNum = Number(decodeCursor(filters?.cursor) || 0);
        const conditions = [eq(appointments.barbershopId, barbershopId)];
        if (filters?.date) conditions.push(eq(appointments.date, filters.date));
        if (filters?.startDate) conditions.push(gte(appointments.date, filters.startDate));
        if (filters?.endDate) conditions.push(lte(appointments.date, filters.endDate));
        if (cursorNum > 0) conditions.push(sql`${appointments.id} < ${cursorNum}`);
        const rows = await db
          .select()
          .from(appointments)
          .where(and(...conditions))
          .orderBy(desc(appointments.id))
          .limit(limit + 1);
        return paginateRows(rows as unknown as AppointmentEntity[], limit);
      },
      async listByClient(barbershopId, clientId) {
        const rows = await db
          .select()
          .from(appointments)
          .where(and(eq(appointments.barbershopId, barbershopId), eq(appointments.clientId, clientId)))
          .orderBy(desc(appointments.date), desc(appointments.startMinutes));
        return rows as unknown as AppointmentEntity[];
      },
      async findById(barbershopId, id) {
        const [row] = await db
          .select()
          .from(appointments)
          .where(and(eq(appointments.barbershopId, barbershopId), eq(appointments.id, id)))
          .limit(1);
        return row ? (row as unknown as AppointmentEntity) : null;
      },
      async findByCode(barbershopId, code) {
        const [row] = await db
          .select()
          .from(appointments)
          .where(and(eq(appointments.barbershopId, barbershopId), eq(appointments.code, code)))
          .limit(1);
        return row ? (row as unknown as AppointmentEntity) : null;
      },
      async createAtomic(params) {
        assertIntegerCents(params.payload.priceCentsSnapshot, 'priceCentsSnapshot');
        return db.transaction(async (tx) => {
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(${params.barbershopId}, ${dateKeyToLockInt(params.date)})`,
          );
          if (params.allowOverlapCheck !== false) {
            const existing = await tx
              .select({
                id: appointments.id,
                startMinutes: appointments.startMinutes,
                endMinutes: appointments.endMinutes,
                status: appointments.status,
              })
              .from(appointments)
              .where(
                and(
                  eq(appointments.barbershopId, params.barbershopId),
                  eq(appointments.professionalId, params.professionalId),
                  eq(appointments.date, params.date),
                  ne(appointments.status, 'canceled'),
                  ne(appointments.status, 'no_show'),
                ),
              );
            const overlap = existing.find(
              (a) => params.startMinutes < a.endMinutes && a.startMinutes < params.endMinutes,
            );
            if (overlap) {
              throw new ConflictError(
                'Este horário acabou de ser ocupado por outro agendamento. Escolha outro horário.',
              );
            }
          }
          const code = `AGD-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
          const [created] = await tx
            .insert(appointments)
            .values({
              ...(params.payload as unknown as typeof appointments.$inferInsert),
              code,
              barbershopId: params.barbershopId,
              professionalId: params.professionalId,
              serviceId: params.serviceId,
              date: params.date,
              startMinutes: params.startMinutes,
              endMinutes: params.endMinutes,
            })
            .returning();
          return created as unknown as AppointmentEntity;
        });
      },
      async rescheduleAtomic(params) {
        return db.transaction(async (tx) => {
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(${params.barbershopId}, ${dateKeyToLockInt(params.targetDate)})`,
          );
          const [current] = await tx
            .select()
            .from(appointments)
            .where(
              and(
                eq(appointments.barbershopId, params.barbershopId),
                eq(appointments.id, params.appointmentId),
              ),
            )
            .limit(1);
          if (!current) return null;
          assertTenantOwnership(params.barbershopId, current.barbershopId, 'agendamento');

          const existing = await tx
            .select()
            .from(appointments)
            .where(
              and(
                eq(appointments.barbershopId, params.barbershopId),
                eq(appointments.professionalId, params.targetProfessionalId),
                eq(appointments.date, params.targetDate),
                ne(appointments.id, params.appointmentId),
                ne(appointments.status, 'canceled'),
                ne(appointments.status, 'no_show'),
              ),
            );
          const overlap = existing.find(
            (a) => params.targetStartMinutes < a.endMinutes && a.startMinutes < params.targetEndMinutes,
          );
          if (overlap) {
            throw new ConflictError('O novo horário selecionado já está ocupado.');
          }
          const [updated] = await tx
            .update(appointments)
            .set({
              ...(params.patch as Partial<typeof appointments.$inferInsert>),
              professionalId: params.targetProfessionalId,
              date: params.targetDate,
              startMinutes: params.targetStartMinutes,
              endMinutes: params.targetEndMinutes,
              updatedAt: new Date(),
            })
            .where(eq(appointments.id, params.appointmentId))
            .returning();
          return updated as unknown as AppointmentEntity;
        });
      },
      async updateStatus(barbershopId, id, patch) {
        const [updated] = await db
          .update(appointments)
          .set({ ...(patch as Partial<typeof appointments.$inferInsert>), updatedAt: new Date() })
          .where(and(eq(appointments.barbershopId, barbershopId), eq(appointments.id, id)))
          .returning();
        return updated ? (updated as unknown as AppointmentEntity) : null;
      },
      async remove(barbershopId, id) {
        const deleted = await db
          .delete(appointments)
          .where(and(eq(appointments.barbershopId, barbershopId), eq(appointments.id, id)))
          .returning();
        return deleted.length > 0;
      },
    },

    services: {
      async listByShop(barbershopId, onlyActive = false) {
        const rows = await db
          .select()
          .from(services)
          .where(
            onlyActive
              ? and(eq(services.barbershopId, barbershopId), eq(services.isActive, true))
              : eq(services.barbershopId, barbershopId),
          )
          .orderBy(asc(services.id));
        return rows as unknown as ServiceEntity[];
      },
      async findById(barbershopId, id) {
        const [row] = await db
          .select()
          .from(services)
          .where(and(eq(services.barbershopId, barbershopId), eq(services.id, id)))
          .limit(1);
        return row ? (row as unknown as ServiceEntity) : null;
      },
      async create(input) {
        assertIntegerCents(input.priceCents, 'priceCents');
        const [row] = await db
          .insert(services)
          .values(input as unknown as typeof services.$inferInsert)
          .returning();
        return row as unknown as ServiceEntity;
      },
      async update(barbershopId, id, patch) {
        const [row] = await db
          .update(services)
          .set(patch as Partial<typeof services.$inferInsert>)
          .where(and(eq(services.barbershopId, barbershopId), eq(services.id, id)))
          .returning();
        return row ? (row as unknown as ServiceEntity) : null;
      },
      async remove(barbershopId, id) {
        const deleted = await db
          .delete(services)
          .where(and(eq(services.barbershopId, barbershopId), eq(services.id, id)))
          .returning();
        return deleted.length > 0;
      },
    },

    products: {
      async listByShop(barbershopId, onlyActive = false) {
        const rows = await db
          .select()
          .from(products)
          .where(
            onlyActive
              ? and(eq(products.barbershopId, barbershopId), eq(products.isActive, true))
              : eq(products.barbershopId, barbershopId),
          )
          .orderBy(asc(products.id));
        return rows as unknown as ProductEntity[];
      },
      async findById(barbershopId, id) {
        const [row] = await db
          .select()
          .from(products)
          .where(and(eq(products.barbershopId, barbershopId), eq(products.id, id)))
          .limit(1);
        return row ? (row as unknown as ProductEntity) : null;
      },
      async create(input) {
        assertIntegerCents(input.costCents, 'costCents');
        assertIntegerCents(input.priceCents, 'priceCents');
        const [row] = await db
          .insert(products)
          .values(input as unknown as typeof products.$inferInsert)
          .returning();
        return row as unknown as ProductEntity;
      },
      async update(barbershopId, id, patch) {
        const [row] = await db
          .update(products)
          .set(patch as Partial<typeof products.$inferInsert>)
          .where(and(eq(products.barbershopId, barbershopId), eq(products.id, id)))
          .returning();
        return row ? (row as unknown as ProductEntity) : null;
      },
      async remove(barbershopId, id) {
        const deleted = await db
          .delete(products)
          .where(and(eq(products.barbershopId, barbershopId), eq(products.id, id)))
          .returning();
        return deleted.length > 0;
      },
    },

    inventory: {
      async listMovements(barbershopId, productId, limit = 100) {
        const rows = await db
          .select()
          .from(stockMovements)
          .where(
            productId
              ? and(eq(stockMovements.barbershopId, barbershopId), eq(stockMovements.productId, productId))
              : eq(stockMovements.barbershopId, barbershopId),
          )
          .orderBy(desc(stockMovements.id))
          .limit(limit);
        return rows as unknown as StockMovementEntity[];
      },
      async adjustStockAtomic(params) {
        return db.transaction(async (tx) => {
          const locked = await tx.execute<typeof products.$inferSelect>(
            sql`SELECT * FROM products WHERE id = ${params.productId} AND barbershop_id = ${params.barbershopId} FOR UPDATE`,
          );
          const prod = locked.rows[0];
          if (!prod) throw new NotFoundError('Produto não encontrado.');
          let nextQty = Number((prod as { stock_quantity?: number; stockQuantity?: number }).stockQuantity ?? (prod as { stock_quantity?: number }).stock_quantity ?? 0);
          if (params.type === 'in') nextQty += params.quantity;
          else if (params.type === 'out') {
            if (!params.allowNegativeStock && nextQty < params.quantity) {
              throw new ConflictError(`Estoque insuficiente para ${prod.name}.`);
            }
            nextQty -= params.quantity;
          } else {
            nextQty = params.quantity;
          }
          const [updatedProd] = await tx
            .update(products)
            .set({ stockQuantity: nextQty })
            .where(eq(products.id, params.productId))
            .returning();
          const [mov] = await tx
            .insert(stockMovements)
            .values({
              barbershopId: params.barbershopId,
              productId: params.productId,
              type: params.type,
              quantity: params.quantity,
              reason: params.reason,
              createdBy: params.createdBy,
            })
            .returning();
          return {
            product: updatedProd as unknown as ProductEntity,
            movement: mov as unknown as StockMovementEntity,
          };
        });
      },
    },

    orders: {
      async listByShop(barbershopId, filters) {
        const limit = Math.min(200, Math.max(1, filters?.limit ?? 50));
        const cursorNum = Number(decodeCursor(filters?.cursor) || 0);
        const conds = [eq(orders.barbershopId, barbershopId)];
        if (filters?.status) conds.push(eq(orders.status, filters.status));
        if (filters?.effectiveDate) conds.push(eq(orders.effectiveDate, filters.effectiveDate));
        if (cursorNum > 0) conds.push(sql`${orders.id} < ${cursorNum}`);
        const rows = await db
          .select()
          .from(orders)
          .where(and(...conds))
          .orderBy(desc(orders.id))
          .limit(limit + 1);

        const mapped = await Promise.all(
          rows.map(async (o) => {
            const [items, pays] = await Promise.all([
              db.select().from(orderItems).where(eq(orderItems.orderId, o.id)),
              db.select().from(orderPayments).where(eq(orderPayments.orderId, o.id)),
            ]);
            return mapPgOrder(o, items, pays);
          }),
        );
        return paginateRows(mapped, limit);
      },
      async findById(barbershopId, orderId) {
        const [o] = await db
          .select()
          .from(orders)
          .where(and(eq(orders.barbershopId, barbershopId), eq(orders.id, orderId)))
          .limit(1);
        if (!o) return null;
        const [items, pays] = await Promise.all([
          db.select().from(orderItems).where(eq(orderItems.orderId, o.id)),
          db.select().from(orderPayments).where(eq(orderPayments.orderId, o.id)),
        ]);
        return mapPgOrder(o, items, pays);
      },
      async findByIdempotencyKey(barbershopId, key) {
        const [o] = await db
          .select()
          .from(orders)
          .where(and(eq(orders.barbershopId, barbershopId), eq(orders.idempotencyKey, key)))
          .limit(1);
        if (!o) return null;
        const [items, pays] = await Promise.all([
          db.select().from(orderItems).where(eq(orderItems.orderId, o.id)),
          db.select().from(orderPayments).where(eq(orderPayments.orderId, o.id)),
        ]);
        return mapPgOrder(o, items, pays);
      },
    },

    payments: {
      async listByOrder(barbershopId, orderId) {
        const rows = await db
          .select()
          .from(orderPayments)
          .where(and(eq(orderPayments.barbershopId, barbershopId), eq(orderPayments.orderId, orderId)))
          .orderBy(asc(orderPayments.id));
        return rows.map((p) => ({
          ...p,
          method: p.method as OrderPaymentRecord['method'],
          settlementStatus: p.settlementStatus as OrderPaymentRecord['settlementStatus'],
          origin: p.origin as OrderPaymentRecord['origin'],
          status: p.status as OrderPaymentRecord['status'],
          paidAt: p.paidAt.toISOString(),
        }));
      },
      async listByShop(barbershopId, limit = 100) {
        const rows = await db
          .select()
          .from(orderPayments)
          .where(eq(orderPayments.barbershopId, barbershopId))
          .orderBy(desc(orderPayments.id))
          .limit(limit);
        return rows.map((p) => ({
          ...p,
          method: p.method as OrderPaymentRecord['method'],
          settlementStatus: p.settlementStatus as OrderPaymentRecord['settlementStatus'],
          origin: p.origin as OrderPaymentRecord['origin'],
          status: p.status as OrderPaymentRecord['status'],
          paidAt: p.paidAt.toISOString(),
        }));
      },
    },

    cashRegisters: {
      async listByShop(barbershopId, limit = 50) {
        const rows = await db
          .select()
          .from(cashRegisters)
          .where(eq(cashRegisters.barbershopId, barbershopId))
          .orderBy(desc(cashRegisters.id))
          .limit(limit);
        return rows.map((r) => ({
          ...r,
          status: r.status as CashRegister['status'],
          openedAt: r.openedAt.toISOString(),
          closedAt: r.closedAt ? r.closedAt.toISOString() : null,
        }));
      },
      async findOpen(barbershopId) {
        const [r] = await db
          .select()
          .from(cashRegisters)
          .where(and(eq(cashRegisters.barbershopId, barbershopId), eq(cashRegisters.status, 'open')))
          .limit(1);
        if (!r) return null;
        return {
          ...r,
          status: 'open',
          openedAt: r.openedAt.toISOString(),
          closedAt: r.closedAt ? r.closedAt.toISOString() : null,
        };
      },
      async findById(barbershopId, id) {
        const [r] = await db
          .select()
          .from(cashRegisters)
          .where(and(eq(cashRegisters.barbershopId, barbershopId), eq(cashRegisters.id, id)))
          .limit(1);
        if (!r) return null;
        return {
          ...r,
          status: r.status as CashRegister['status'],
          openedAt: r.openedAt.toISOString(),
          closedAt: r.closedAt ? r.closedAt.toISOString() : null,
        };
      },
      async listMovements(barbershopId, cashRegisterId) {
        const rows = await db
          .select()
          .from(cashMovements)
          .where(
            and(
              eq(cashMovements.barbershopId, barbershopId),
              eq(cashMovements.cashRegisterId, cashRegisterId),
            ),
          )
          .orderBy(asc(cashMovements.id));
        return rows.map((m) => ({
          ...m,
          type: m.type as CashMovement['type'],
          method: m.method as CashMovement['method'],
          createdAt: m.createdAt.toISOString(),
        }));
      },
    },

    commissions: {
      async listRules(barbershopId) {
        const rows = await db
          .select()
          .from(commissionRules)
          .where(eq(commissionRules.barbershopId, barbershopId))
          .orderBy(desc(commissionRules.priority));
        return rows.map((r) => ({
          ...r,
          itemType: r.itemType as CommissionRule['itemType'],
          ruleType: r.ruleType as CommissionRule['ruleType'],
          createdAt: r.createdAt.toISOString(),
        }));
      },
      async createRule(barbershopId, input) {
        const [row] = await db
          .insert(commissionRules)
          .values({ ...(input as unknown as typeof commissionRules.$inferInsert), barbershopId })
          .returning();
        return {
          ...row,
          itemType: row.itemType as CommissionRule['itemType'],
          ruleType: row.ruleType as CommissionRule['ruleType'],
          createdAt: row.createdAt.toISOString(),
        };
      },
      async deleteRule(barbershopId, id) {
        const deleted = await db
          .delete(commissionRules)
          .where(and(eq(commissionRules.barbershopId, barbershopId), eq(commissionRules.id, id)))
          .returning();
        return deleted.length > 0;
      },
      async listPayouts(barbershopId) {
        const rows = await db
          .select()
          .from(commissionPayouts)
          .where(eq(commissionPayouts.barbershopId, barbershopId))
          .orderBy(desc(commissionPayouts.id));
        return rows as unknown as CommissionPayoutEntity[];
      },
    },

    financial: {
      async listCategories(barbershopId) {
        const rows = await db
          .select()
          .from(expenseCategories)
          .where(eq(expenseCategories.barbershopId, barbershopId))
          .orderBy(asc(expenseCategories.id));
        return rows as unknown as ExpenseCategoryEntity[];
      },
      async createCategory(barbershopId, input) {
        const [row] = await db
          .insert(expenseCategories)
          .values({ ...(input as unknown as typeof expenseCategories.$inferInsert), barbershopId })
          .returning();
        return row as unknown as ExpenseCategoryEntity;
      },
      async ensureDefaultCategories(barbershopId) {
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
      },
      async listEntries(barbershopId, kind) {
        const rows = await db
          .select()
          .from(financialEntries)
          .where(
            kind
              ? and(eq(financialEntries.barbershopId, barbershopId), eq(financialEntries.kind, kind))
              : eq(financialEntries.barbershopId, barbershopId),
          )
          .orderBy(desc(financialEntries.id));
        return rows.map((e) => ({
          ...e,
          kind: e.kind as FinancialEntry['kind'],
          paymentMethod: (e.paymentMethod as FinancialEntry['paymentMethod']) ?? null,
          recurrence: e.recurrence as FinancialEntry['recurrence'],
          status: e.status as FinancialEntry['status'],
          createdAt: e.createdAt.toISOString(),
        }));
      },
      async findEntryById(barbershopId, id) {
        const [e] = await db
          .select()
          .from(financialEntries)
          .where(and(eq(financialEntries.barbershopId, barbershopId), eq(financialEntries.id, id)))
          .limit(1);
        if (!e) return null;
        return {
          ...e,
          kind: e.kind as FinancialEntry['kind'],
          paymentMethod: (e.paymentMethod as FinancialEntry['paymentMethod']) ?? null,
          recurrence: e.recurrence as FinancialEntry['recurrence'],
          status: e.status as FinancialEntry['status'],
          createdAt: e.createdAt.toISOString(),
        };
      },
      async createEntry(barbershopId, input) {
        const [row] = await db
          .insert(financialEntries)
          .values({ ...(input as unknown as typeof financialEntries.$inferInsert), barbershopId })
          .returning();
        return {
          ...row,
          kind: row.kind as FinancialEntry['kind'],
          paymentMethod: (row.paymentMethod as FinancialEntry['paymentMethod']) ?? null,
          recurrence: row.recurrence as FinancialEntry['recurrence'],
          status: row.status as FinancialEntry['status'],
          createdAt: row.createdAt.toISOString(),
        };
      },
      async updateEntry(barbershopId, id, patch) {
        const [row] = await db
          .update(financialEntries)
          .set({ ...(patch as Partial<typeof financialEntries.$inferInsert>), updatedAt: new Date() })
          .where(and(eq(financialEntries.barbershopId, barbershopId), eq(financialEntries.id, id)))
          .returning();
        if (!row) return null;
        return {
          ...row,
          kind: row.kind as FinancialEntry['kind'],
          paymentMethod: (row.paymentMethod as FinancialEntry['paymentMethod']) ?? null,
          recurrence: row.recurrence as FinancialEntry['recurrence'],
          status: row.status as FinancialEntry['status'],
          createdAt: row.createdAt.toISOString(),
        };
      },
      async listGoals(barbershopId) {
        const rows = await db
          .select()
          .from(financialGoals)
          .where(eq(financialGoals.barbershopId, barbershopId))
          .orderBy(desc(financialGoals.id));
        return rows as unknown as FinancialGoalEntity[];
      },
      async createGoal(barbershopId, input) {
        const [row] = await db
          .insert(financialGoals)
          .values({ ...(input as unknown as typeof financialGoals.$inferInsert), barbershopId })
          .returning();
        return row as unknown as FinancialGoalEntity;
      },
      async deleteGoal(barbershopId, id) {
        const deleted = await db
          .delete(financialGoals)
          .where(and(eq(financialGoals.barbershopId, barbershopId), eq(financialGoals.id, id)))
          .returning();
        return deleted.length > 0;
      },
      async listGiftCards(barbershopId) {
        const rows = await db
          .select()
          .from(giftCards)
          .where(eq(giftCards.barbershopId, barbershopId))
          .orderBy(desc(giftCards.id));
        return rows as unknown as GiftCardEntity[];
      },
      async findGiftCardByCode(barbershopId, code) {
        const [row] = await db
          .select()
          .from(giftCards)
          .where(and(eq(giftCards.barbershopId, barbershopId), eq(giftCards.code, code.trim().toUpperCase())))
          .limit(1);
        return row ? (row as unknown as GiftCardEntity) : null;
      },
      async createGiftCard(barbershopId, input) {
        const [row] = await db
          .insert(giftCards)
          .values({ ...(input as unknown as typeof giftCards.$inferInsert), barbershopId })
          .returning();
        return row as unknown as GiftCardEntity;
      },
      async updateGiftCard(barbershopId, id, patch) {
        const [row] = await db
          .update(giftCards)
          .set(patch as Partial<typeof giftCards.$inferInsert>)
          .where(and(eq(giftCards.barbershopId, barbershopId), eq(giftCards.id, id)))
          .returning();
        return row ? (row as unknown as GiftCardEntity) : null;
      },
    },

    subscriptions: {
      async findPaymentById(id) {
        const [row] = await db
          .select()
          .from(subscriptionPayments)
          .where(eq(subscriptionPayments.id, id))
          .limit(1);
        return row ? (row as unknown as SubscriptionPaymentEntity) : null;
      },
      async findPaymentByIdempotencyKey(key) {
        const [row] = await db
          .select()
          .from(subscriptionPayments)
          .where(eq(subscriptionPayments.idempotencyKey, key))
          .limit(1);
        return row ? (row as unknown as SubscriptionPaymentEntity) : null;
      },
      async listPaymentsByShop(barbershopId) {
        const rows = await db
          .select()
          .from(subscriptionPayments)
          .where(eq(subscriptionPayments.barbershopId, barbershopId))
          .orderBy(desc(subscriptionPayments.id));
        return rows as unknown as SubscriptionPaymentEntity[];
      },
      async createPaymentIntent(input) {
        const [row] = await db
          .insert(subscriptionPayments)
          .values(input as unknown as typeof subscriptionPayments.$inferInsert)
          .returning();
        return row as unknown as SubscriptionPaymentEntity;
      },
      async updatePayment(id, patch) {
        const [row] = await db
          .update(subscriptionPayments)
          .set(patch as Partial<typeof subscriptionPayments.$inferInsert>)
          .where(eq(subscriptionPayments.id, id))
          .returning();
        return row ? (row as unknown as SubscriptionPaymentEntity) : null;
      },
    },

    audit: {
      async append(input) {
        const [row] = await db
          .insert(auditLogs)
          .values(input as unknown as typeof auditLogs.$inferInsert)
          .returning();
        return row as unknown as AuditLogEntity;
      },
      async listByShop(barbershopId, filters) {
        const conds = [eq(auditLogs.barbershopId, barbershopId)];
        if (filters?.module) conds.push(eq(auditLogs.module, filters.module));
        if (filters?.entityType) conds.push(eq(auditLogs.entityType, filters.entityType));
        const rows = await db
          .select()
          .from(auditLogs)
          .where(and(...conds))
          .orderBy(desc(auditLogs.id))
          .limit(filters?.limit ?? 100);
        return rows as unknown as AuditLogEntity[];
      },
    },

    integrity: {
      async saveReport(input) {
        const [row] = await db
          .insert(integrityReports)
          .values(input as unknown as typeof integrityReports.$inferInsert)
          .returning();
        return row as unknown as IntegrityReportEntity;
      },
      async listReports(barbershopId, limit = 20) {
        const rows = await db
          .select()
          .from(integrityReports)
          .where(eq(integrityReports.barbershopId, barbershopId))
          .orderBy(desc(integrityReports.id))
          .limit(limit);
        return rows as unknown as IntegrityReportEntity[];
      },
    },

    sessions: {
      async create(input) {
        const [row] = await db
          .insert(userSessions)
          .values(input as unknown as typeof userSessions.$inferInsert)
          .returning();
        return row as unknown as SessionEntity;
      },
      async findByJti(jti) {
        const [row] = await db
          .select()
          .from(userSessions)
          .where(eq(userSessions.jti, jti))
          .limit(1);
        return row ? (row as unknown as SessionEntity) : null;
      },
      async listActiveByUser(userId) {
        const rows = await db
          .select()
          .from(userSessions)
          .where(
            and(
              eq(userSessions.userId, userId),
              isNull(userSessions.revokedAt),
              gt(userSessions.expiresAt, new Date()),
            ),
          )
          .orderBy(desc(userSessions.createdAt));
        return rows as unknown as SessionEntity[];
      },
      async listByUser(userId, limit = 15) {
        const rows = await db
          .select()
          .from(userSessions)
          .where(eq(userSessions.userId, userId))
          .orderBy(desc(userSessions.lastSeenAt))
          .limit(limit);
        return rows as unknown as SessionEntity[];
      },
      async touchLastSeen(jti) {
        await db
          .update(userSessions)
          .set({ lastSeenAt: new Date() })
          .where(eq(userSessions.jti, jti));
      },
      async revokeByJti(jti, reason) {
        await db
          .update(userSessions)
          .set({ revokedAt: new Date(), revokeReason: reason })
          .where(and(eq(userSessions.jti, jti), isNull(userSessions.revokedAt)));
      },
      async revokeAllForUser(userId, reason, exceptJti) {
        const conds = [eq(userSessions.userId, userId), isNull(userSessions.revokedAt)];
        if (exceptJti) conds.push(ne(userSessions.jti, exceptJti));
        const res = await db
          .update(userSessions)
          .set({ revokedAt: new Date(), revokeReason: reason })
          .where(and(...conds))
          .returning({ id: userSessions.id });
        return res.length;
      },
      async revokeAllForAdmin(adminAccountId, reason) {
        const res = await db
          .update(userSessions)
          .set({ revokedAt: new Date(), revokeReason: reason })
          .where(and(eq(userSessions.adminAccountId, adminAccountId), isNull(userSessions.revokedAt)))
          .returning({ id: userSessions.id });
        return res.length;
      },
    },

    superadmin: {
      async listAccounts() {
        const rows = await db.select().from(adminAccounts).orderBy(asc(adminAccounts.id));
        return rows as unknown as AdminAccountEntity[];
      },
      async findByEmail(email) {
        const [row] = await db
          .select()
          .from(adminAccounts)
          .where(eq(adminAccounts.email, email.trim().toLowerCase()))
          .limit(1);
        return row ? (row as unknown as AdminAccountEntity) : null;
      },
      async findById(id) {
        const [row] = await db.select().from(adminAccounts).where(eq(adminAccounts.id, id)).limit(1);
        return row ? (row as unknown as AdminAccountEntity) : null;
      },
      async createAccount(input) {
        const [row] = await db
          .insert(adminAccounts)
          .values({
            ...input,
            email: input.email.trim().toLowerCase(),
          } as unknown as typeof adminAccounts.$inferInsert)
          .returning();
        return row as unknown as AdminAccountEntity;
      },
      async updateAccount(id, patch) {
        const [row] = await db
          .update(adminAccounts)
          .set({ ...(patch as Partial<typeof adminAccounts.$inferInsert>), updatedAt: new Date() })
          .where(eq(adminAccounts.id, id))
          .returning();
        return row ? (row as unknown as AdminAccountEntity) : null;
      },
      async incrementTokenVersion(id) {
        const [row] = await db
          .update(adminAccounts)
          .set({ tokenVersion: sql`${adminAccounts.tokenVersion} + 1`, updatedAt: new Date() })
          .where(eq(adminAccounts.id, id))
          .returning({ tokenVersion: adminAccounts.tokenVersion });
        return row?.tokenVersion ?? 1;
      },
    },

    authTokens: {
      async issue(params) {
        const normEmail = params.email.trim().toLowerCase();
        const expiresAt = new Date(Date.now() + params.ttlMinutes * 60 * 1000);
        await db
          .update(authTokens)
          .set({ usedAt: new Date() })
          .where(
            and(
              eq(authTokens.email, normEmail),
              eq(authTokens.purpose, params.purpose),
              isNull(authTokens.usedAt),
            ),
          );
        const [row] = await db
          .insert(authTokens)
          .values({
            userId: params.userId ?? null,
            email: normEmail,
            purpose: params.purpose,
            tokenHash: params.tokenHash,
            attempts: 0,
            maxAttempts: params.maxAttempts,
            metadataJson: params.metadataJson ?? null,
            expiresAt,
          })
          .returning();
        return row as unknown as AuthTokenEntity;
      },
      async verifyAndConsume(params) {
        const conds = [
          eq(authTokens.tokenHash, params.tokenHash),
          eq(authTokens.purpose, params.purpose),
        ];
        if (params.email) conds.push(eq(authTokens.email, params.email.trim().toLowerCase()));
        const [tokenRow] = await db
          .select()
          .from(authTokens)
          .where(and(...conds))
          .limit(1);

        if (!tokenRow) {
          if (params.email) {
            const [latest] = await db
              .select()
              .from(authTokens)
              .where(
                and(
                  eq(authTokens.email, params.email.trim().toLowerCase()),
                  eq(authTokens.purpose, params.purpose),
                  isNull(authTokens.usedAt),
                ),
              )
              .limit(1);
            if (latest) {
              const nextAttempts = latest.attempts + 1;
              await db
                .update(authTokens)
                .set({
                  attempts: nextAttempts,
                  usedAt: nextAttempts >= latest.maxAttempts ? new Date() : latest.usedAt,
                })
                .where(eq(authTokens.id, latest.id));
              if (nextAttempts >= latest.maxAttempts) {
                return { valid: false, reason: 'max_attempts' };
              }
            }
          }
          return { valid: false, reason: 'not_found' };
        }
        if (tokenRow.usedAt) return { valid: false, reason: 'already_used' };
        if (tokenRow.expiresAt.getTime() < Date.now()) return { valid: false, reason: 'expired' };
        if (tokenRow.attempts >= tokenRow.maxAttempts) return { valid: false, reason: 'max_attempts' };

        const consumed = await db
          .update(authTokens)
          .set({ usedAt: new Date(), attempts: tokenRow.attempts + 1 })
          .where(and(eq(authTokens.id, tokenRow.id), isNull(authTokens.usedAt)))
          .returning();
        if (consumed.length === 0) return { valid: false, reason: 'already_used' };
        return { valid: true, record: consumed[0] as unknown as AuthTokenEntity };
      },
    },

    crm: {
      async listNotes(barbershopId, clientId) {
        const rows = await db
          .select()
          .from(clientActivityNotes)
          .where(
            and(
              eq(clientActivityNotes.barbershopId, barbershopId),
              eq(clientActivityNotes.clientId, clientId),
            ),
          )
          .orderBy(desc(clientActivityNotes.createdAt));
        return rows as unknown as ClientNoteEntity[];
      },
      async addNote(input) {
        const [row] = await db
          .insert(clientActivityNotes)
          .values(input as unknown as typeof clientActivityNotes.$inferInsert)
          .returning();
        return row as unknown as ClientNoteEntity;
      },
      async listCutPhotos(barbershopId, clientId) {
        const rows = await db
          .select()
          .from(clientCutPhotos)
          .where(
            and(
              eq(clientCutPhotos.barbershopId, barbershopId),
              eq(clientCutPhotos.clientId, clientId),
            ),
          )
          .orderBy(desc(clientCutPhotos.createdAt));
        return rows as unknown as ClientCutPhotoEntity[];
      },
      async findCutPhoto(barbershopId, photoId) {
        const [row] = await db
          .select()
          .from(clientCutPhotos)
          .where(
            and(
              eq(clientCutPhotos.barbershopId, barbershopId),
              eq(clientCutPhotos.id, photoId),
            ),
          )
          .limit(1);
        return row ? (row as unknown as ClientCutPhotoEntity) : null;
      },
      async addCutPhoto(input) {
        const [row] = await db
          .insert(clientCutPhotos)
          .values(input as unknown as typeof clientCutPhotos.$inferInsert)
          .returning();
        return row as unknown as ClientCutPhotoEntity;
      },
      async deleteCutPhoto(barbershopId, photoId) {
        const deleted = await db
          .delete(clientCutPhotos)
          .where(
            and(
              eq(clientCutPhotos.barbershopId, barbershopId),
              eq(clientCutPhotos.id, photoId),
            ),
          )
          .returning();
        return deleted.length > 0;
      },
    },

    support: {
      async createTicket(input) {
        const [row] = await db
          .insert(supportTickets)
          .values(input as unknown as typeof supportTickets.$inferInsert)
          .returning();
        return row as unknown as SupportTicketEntity;
      },
      async listTickets(limit = 50) {
        const rows = await db
          .select()
          .from(supportTickets)
          .orderBy(desc(supportTickets.createdAt))
          .limit(limit);
        return rows as unknown as SupportTicketEntity[];
      },
    },

    platformConfig: {
      async getValue(key) {
        const [row] = await db
          .select()
          .from(platformConfig)
          .where(eq(platformConfig.key, key))
          .limit(1);
        return row?.value ?? null;
      },
      async setValue(key, value) {
        const now = new Date();
        const [row] = await db
          .insert(platformConfig)
          .values({ key, value, updatedAt: now })
          .onConflictDoUpdate({
            target: platformConfig.key,
            set: { value, updatedAt: now },
          })
          .returning();
        return row;
      },
    },

    telemetry: {
      async recordSystemLog(input) {
        const [row] = await db
          .insert(systemLogs)
          .values(input as unknown as typeof systemLogs.$inferInsert)
          .returning();
        return row as unknown as SystemLogEntity;
      },
      async listSystemLogs(filters) {
        const conds = [];
        if (filters.level && ['info', 'warn', 'error', 'critical'].includes(filters.level)) {
          conds.push(eq(systemLogs.level, filters.level));
        }
        if (filters.category) {
          conds.push(eq(systemLogs.category, filters.category));
        }
        if (filters.search) {
          const pattern = `%${filters.search}%`;
          conds.push(
            or(
              ilike(systemLogs.message, pattern),
              ilike(systemLogs.route, pattern),
              ilike(systemLogs.correlationId, pattern),
            )!,
          );
        }
        const whereClause = conds.length > 0 ? and(...conds) : undefined;
        const offset = (filters.page - 1) * filters.pageSize;
        const [items, totalRows] = await Promise.all([
          db
            .select()
            .from(systemLogs)
            .where(whereClause)
            .orderBy(desc(systemLogs.createdAt))
            .limit(filters.pageSize)
            .offset(offset),
          db
            .select({ count: sql<number>`count(*)::int` })
            .from(systemLogs)
            .where(whereClause),
        ]);
        return {
          items: items as unknown as SystemLogEntity[],
          total: totalRows[0]?.count ?? 0,
        };
      },
      async listRecentAlerts(sinceDate, limit = 25) {
        const rows = await db
          .select()
          .from(systemLogs)
          .where(
            and(
              gte(systemLogs.createdAt, sinceDate),
              or(eq(systemLogs.level, 'error'), eq(systemLogs.level, 'critical'))!,
            ),
          )
          .orderBy(desc(systemLogs.createdAt))
          .limit(limit);
        return rows as unknown as SystemLogEntity[];
      },
      async recordClientError(input) {
        const [row] = await db
          .insert(clientErrorLogs)
          .values(input as unknown as typeof clientErrorLogs.$inferInsert)
          .returning();
        return row as unknown as ClientErrorLogEntity;
      },
      async listClientErrors(limit = 50) {
        const rows = await db
          .select()
          .from(clientErrorLogs)
          .orderBy(desc(clientErrorLogs.createdAt))
          .limit(limit);
        return rows as unknown as ClientErrorLogEntity[];
      },
      async getHealthMetrics24h() {
        const oneDayAgo = new Date(Date.now() - 24 * 3600_000);
        const oneHourAgo = new Date(Date.now() - 3600_000);
        const [sysErr, cliErr, critHour, activeSess, shopsTotal] = await Promise.all([
          db
            .select({ count: sql<number>`count(*)::int` })
            .from(systemLogs)
            .where(
              and(
                gte(systemLogs.createdAt, oneDayAgo),
                or(eq(systemLogs.level, 'error'), eq(systemLogs.level, 'critical'))!,
              ),
            ),
          db
            .select({ count: sql<number>`count(*)::int` })
            .from(clientErrorLogs)
            .where(gte(clientErrorLogs.createdAt, oneDayAgo)),
          db
            .select({ count: sql<number>`count(*)::int` })
            .from(systemLogs)
            .where(and(gte(systemLogs.createdAt, oneHourAgo), eq(systemLogs.level, 'critical'))),
          db
            .select({ count: sql<number>`count(*)::int` })
            .from(userSessions)
            .where(and(isNull(userSessions.revokedAt), gt(userSessions.expiresAt, new Date()))),
          db.select({ count: sql<number>`count(*)::int` }).from(barbershops),
        ]);
        return {
          systemErrors24h: sysErr[0]?.count ?? 0,
          clientErrors24h: cliErr[0]?.count ?? 0,
          criticalLastHour: critHour[0]?.count ?? 0,
          activeSessions: activeSess[0]?.count ?? 0,
          totalBarbershops: shopsTotal[0]?.count ?? 0,
        };
      },
    },
  };
}
