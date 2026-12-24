import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express, { type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import { and, desc, eq, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from './src/db/index.ts';
import {
  appointments,
  auditLogs,
  barbershops,
  cashRegisters,
  clientActivityNotes,
  clientCutPhotos,
  clientErrorLogs,
  clients,
  DEFAULT_WEEKLY_SCHEDULE,
  platformConfig,
  products,
  professionals,
  services,
  stockMovements,
  subscriptionPayments,
  supportTickets,
  users,
} from './src/db/schema.ts';
import { DEMO_SLUG, ensureDemoTenant } from './src/db/demo-seed.ts';
import {
  requireAuth,
  requireSuperadmin,
  type AuthRequest,
} from './src/middleware/auth.ts';
import {
  assertStartupEnvironment,
  getEnvConfig,
} from './src/config/env.ts';
import {
  logStructured,
  redactStringSecrets,
  requestCorrelationMiddleware,
  type CorrelatedRequest,
} from './src/lib/logger.ts';
import {
  createRateLimitMiddleware,
  RATE_LIMIT_POLICIES,
} from './src/middleware/rateLimit.ts';
import {
  validateMercadoPagoPaymentMatch,
  verifyMercadoPagoSignature,
} from './src/utils/mercadopago.ts';
import { registerAuthSecurityRoutes } from './src/server/authSecurityRoutes.ts';
import { registerHealthAndSuperadminRoutes } from './src/server/superadminHealthRoutes.ts';
import {
  computeAvailableSlots,
  DEFAULT_TIMEZONE,
  evaluatePasswordStrength,
  findNextAvailableSlot,
  getDayKey,
  getTodayKeyInZone,
  getZonedDateParts,
  isProfessionalAvailable,
  isWindowAllowedForDay,
  pickBestProfessional,
  slugify,
  toDateKey,
} from './src/utils/scheduling.ts';
import { isSubscriptionBlocked } from './src/utils/finance.ts';
import { DEFAULT_CRM_CONFIG, normalizePhone, resolveCrmConfig } from './src/utils/crm.ts';
import { OWNER_PERMISSIONS, resolveFinanceConfig } from './src/utils/erpFinance.ts';
import {
  createOrderForAppointmentInTx,
  registerFinanceRoutes,
  serializeCashRegister,
} from './src/server/financeRoutes.ts';
import { registerStudio32Routes } from './src/server/studio32Routes.ts';
import { resolveStorageProvider } from './src/database/storage/storageProvider.ts';
import type { WeeklySchedule } from './src/types/index.ts';

const PORT = Number(process.env['PORT'] || 3000);
const IS_PROD = process.env['NODE_ENV'] === 'production';

const PLAN_PRICES_CENTS: Record<'monthly' | 'annual', number> = {
  monthly: 8900,
  annual: 89000,
};

function serializeUser(u: {
  id: number;
  uid: string;
  email: string;
  name: string;
  role: string;
  emailVerified: boolean;
  avatarUrl: string | null;
  createdAt: Date;
}) {
  return {
    id: u.id,
    uid: u.uid,
    email: u.email,
    name: u.name,
    role: u.role === 'superadmin' ? 'superadmin' : 'owner',
    emailVerified: u.emailVerified,
    avatarUrl: u.avatarUrl,
    createdAt: u.createdAt.toISOString(),
  };
}

function safeHexColor(val: string | undefined, fallback = '#5B45F6'): string {
  if (!val) return fallback;
  return /^#[0-9a-fA-F]{6}$/.test(val.trim()) ? val.trim().toUpperCase() : fallback;
}

function safeOptionalUrl(val: string | null | undefined): string | null {
  if (!val) return null;
  const t = val.trim();
  if (!t) return null;
  if (t.startsWith('/') && !t.startsWith('//')) return t.slice(0, 500);
  try {
    const parsed = new URL(t);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString().slice(0, 500);
    }
    return null;
  } catch {
    return null;
  }
}

function generateBookingCode(): string {
  return `IB-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function serializeClient(c: typeof clients.$inferSelect) {
  return {
    id: c.id,
    barbershopId: c.barbershopId,
    name: c.name,
    whatsapp: c.whatsapp,
    normalizedPhone: c.normalizedPhone,
    email: c.email,
    birthDate: c.birthDate,
    photoUrl: c.photoUrl,
    notes: c.notes,
    preferences: c.preferences,
    preferredProfessionalId: c.preferredProfessionalId,
    appointmentRemindersConsent: c.appointmentRemindersConsent,
    promoConsent: c.promoConsent,
    promoConsentAt: c.promoConsentAt ? c.promoConsentAt.toISOString() : null,
    promoConsentSource: c.promoConsentSource ?? null,
    promoConsentBy: c.promoConsentBy ?? null,
    photoConsent: c.photoConsent,
    photoConsentAt: c.photoConsentAt ? c.photoConsentAt.toISOString() : null,
    photoConsentSource: c.photoConsentSource ?? null,
    photoConsentBy: c.photoConsentBy ?? null,
    creditBalanceCents: c.creditBalanceCents,
    status: (c.status === 'inactive' || c.status === 'blocked' ? c.status : 'active') as
      | 'active'
      | 'inactive'
      | 'blocked',
    tagsJson: Array.isArray(c.tagsJson) ? c.tagsJson : [],
    sharedPhoneFlag: c.sharedPhoneFlag,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

function normalizeNameForCompare(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

/**
 * Finds or creates a client record inside a booking transaction using normalized phone.
 * If the phone matches an existing record with a meaningfully different name, it flags
 * sharedPhoneFlag instead of silently duplicating or overwriting history.
 */
async function findOrCreateClientInTx(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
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
    const [existing] = await tx
      .select()
      .from(clients)
      .where(
        and(eq(clients.barbershopId, params.barbershopId), eq(clients.normalizedPhone, normPhone)),
      )
      .orderBy(clients.id)
      .limit(1);

    if (existing) {
      const existingNorm = normalizeNameForCompare(existing.name);
      const incomingNorm = normalizeNameForCompare(cleanName);
      const namesDiffer =
        existingNorm &&
        incomingNorm &&
        existingNorm !== incomingNorm &&
        !existingNorm.includes(incomingNorm) &&
        !incomingNorm.includes(existingNorm);

      const updates: Partial<typeof clients.$inferInsert> = { updatedAt: new Date() };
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
        await tx
          .update(clients)
          .set(updates)
          .where(and(eq(clients.id, existing.id), eq(clients.barbershopId, params.barbershopId)));
      }
      return existing.id;
    }
  }

  const [created] = await tx
    .insert(clients)
    .values({
      barbershopId: params.barbershopId,
      name: cleanName,
      whatsapp: params.whatsapp.trim().slice(0, 32),
      normalizedPhone: normPhone || cleanName.toLowerCase().slice(0, 32),
      email: cleanEmail,
      preferredProfessionalId: params.preferredProfessionalId ?? null,
      appointmentRemindersConsent: true,
      promoConsent: false,
      photoConsent: false,
      status: 'active',
      tagsJson: [],
      sharedPhoneFlag: false,
      ...(params.createdAt ? { createdAt: params.createdAt } : {}),
    })
    .returning({ id: clients.id });

  return created.id;
}

/**
 * Safely and idempotently links legacy appointments (client_id IS NULL) to client records.
 */
async function backfillClientsForBarbershop(barbershopId: number): Promise<void> {
  const unlinked = await db
    .select()
    .from(appointments)
    .where(and(eq(appointments.barbershopId, barbershopId), isNull(appointments.clientId)))
    .orderBy(appointments.date, appointments.startMinutes);

  if (unlinked.length === 0) return;

  await db.transaction(async (tx) => {
    for (const appt of unlinked) {
      const clientId = await findOrCreateClientInTx(tx, {
        barbershopId,
        name: appt.clientName,
        whatsapp: appt.clientWhatsapp,
        email: appt.clientEmail,
        preferredProfessionalId: appt.professionalId,
        createdAt: appt.createdAt,
      });
      await tx
        .update(appointments)
        .set({ clientId })
        .where(and(eq(appointments.id, appt.id), eq(appointments.barbershopId, barbershopId)));
    }
  });
}

// Lightweight in-memory rate limiter for client error diagnostic logging
const errorLogRateBuckets = new Map<string, { count: number; resetAt: number }>();
function checkDiagnosticRateLimit(key: string, maxPerMin = 20): boolean {
  const now = Date.now();
  const bucket = errorLogRateBuckets.get(key);
  if (!bucket || now > bucket.resetAt) {
    errorLogRateBuckets.set(key, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (bucket.count >= maxPerMin) return false;
  bucket.count += 1;
  return true;
}

async function recordAudit(params: {
  barbershopId?: number | null;
  userId?: number | null;
  actorName?: string;
  actorRole?: string;
  module?: string;
  action: string;
  entityType: string;
  entityId?: string | number | null;
  reason?: string | null;
  beforeJson?: Record<string, unknown> | null;
  afterJson?: Record<string, unknown> | null;
  details?: Record<string, unknown> | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  isSandbox?: boolean;
}) {
  try {
    await db.insert(auditLogs).values({
      barbershopId: params.barbershopId ?? null,
      userId: params.userId && params.userId > 0 ? params.userId : null,
      actorName: params.actorName || (params.userId && params.userId > 0 ? `Usuário #${params.userId}` : 'Sistema'),
      actorRole: params.actorRole || 'owner',
      module: params.module || params.entityType || 'geral',
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId != null ? String(params.entityId) : null,
      reason: params.reason ?? null,
      beforeJson: params.beforeJson ?? null,
      afterJson: params.afterJson ?? null,
      detailsJson: params.details ?? null,
      ipAddress: params.ipAddress ?? null,
      userAgent: params.userAgent ?? null,
      isSandbox: Boolean(params.isSandbox),
    });
  } catch (err) {
    console.error('Failed to record audit log:', err);
  }
}

async function generateUniqueSlug(baseName: string, excludeId?: number): Promise<string> {
  const base = slugify(baseName) || `barbearia-${crypto.randomBytes(2).toString('hex')}`;
  for (let i = 0; i < 10; i++) {
    const candidate = i === 0 ? base : `${base}-${i + 1}`;
    const [existing] = await db
      .select({ id: barbershops.id })
      .from(barbershops)
      .where(
        excludeId
          ? and(eq(barbershops.slug, candidate), ne(barbershops.id, excludeId))
          : eq(barbershops.slug, candidate),
      )
      .limit(1);
    if (!existing) return candidate;
  }
  return `${base}-${crypto.randomBytes(2).toString('hex')}`;
}

async function getOrCreateOwnerBarbershop(
  user: { id: number; name: string; email: string },
  activeShopId?: number,
) {
  if (activeShopId && activeShopId > 0) {
    const [targeted] = await db
      .select()
      .from(barbershops)
      .where(and(eq(barbershops.id, activeShopId), eq(barbershops.ownerId, user.id)))
      .limit(1);
    if (targeted) return targeted;
  }

  const [existingProd] = await db
    .select()
    .from(barbershops)
    .where(and(eq(barbershops.ownerId, user.id), eq(barbershops.isSandbox, false)))
    .orderBy(barbershops.id)
    .limit(1);
  if (existingProd) return existingProd;

  const [existingAny] = await db
    .select()
    .from(barbershops)
    .where(eq(barbershops.ownerId, user.id))
    .orderBy(barbershops.id)
    .limit(1);
  if (existingAny) return existingAny;

  const slug = await generateUniqueSlug(user.name ? `barbearia-${user.name}` : 'minha-barbearia');
  const expires = new Date(Date.now() + 14 * 86400000);
  const [created] = await db
    .insert(barbershops)
    .values({
      ownerId: user.id,
      name: user.name ? `Barbearia ${user.name.split(' ')[0]}` : 'Minha Barbearia',
      slug,
      email: user.email,
      businessHoursJson: DEFAULT_WEEKLY_SCHEDULE,
      plan: 'trial',
      subscriptionStatus: 'trialing',
      subscriptionExpiresAt: expires,
      onboardingStep: 1,
      onboardingCompleted: false,
      isDemo: false,
      isSandbox: false,
      isPublished: false,
    })
    .returning();
  return created;
}

async function loadWorkspace(
  user: {
    id: number;
    uid: string;
    email: string;
    name: string;
    role: string;
    emailVerified: boolean;
    avatarUrl: string | null;
    createdAt: Date;
  },
  activeShopId?: number,
) {
  const shop = await getOrCreateOwnerBarbershop(user, activeShopId);
  await backfillClientsForBarbershop(shop.id);

  const [profs, svcs, prods, appts, shopClients, payments, openRegs] = await Promise.all([
    db
      .select()
      .from(professionals)
      .where(eq(professionals.barbershopId, shop.id))
      .orderBy(professionals.id),
    db.select().from(services).where(eq(services.barbershopId, shop.id)).orderBy(services.id),
    db.select().from(products).where(eq(products.barbershopId, shop.id)).orderBy(products.id),
    db
      .select()
      .from(appointments)
      .where(eq(appointments.barbershopId, shop.id))
      .orderBy(appointments.date, appointments.startMinutes),
    db
      .select()
      .from(clients)
      .where(eq(clients.barbershopId, shop.id))
      .orderBy(clients.name),
    db
      .select()
      .from(subscriptionPayments)
      .where(eq(subscriptionPayments.barbershopId, shop.id))
      .orderBy(desc(subscriptionPayments.createdAt)),
    db
      .select()
      .from(cashRegisters)
      .where(and(eq(cashRegisters.barbershopId, shop.id), eq(cashRegisters.status, 'open')))
      .limit(1),
  ]);

  const profMap = new Map(profs.map((p) => [p.id, p]));
  return {
    user: serializeUser(user),
    barbershop: {
      ...shop,
      crmConfigJson: resolveCrmConfig(shop.crmConfigJson),
      financeConfigJson: resolveFinanceConfig(shop.financeConfigJson),
      sandboxLastResetAt: shop.sandboxLastResetAt ? shop.sandboxLastResetAt.toISOString() : null,
      subscriptionExpiresAt: shop.subscriptionExpiresAt.toISOString(),
      createdAt: shop.createdAt.toISOString(),
    },
    professionals: profs.map((p) => ({ ...p, createdAt: p.createdAt.toISOString() })),
    services: svcs.map((s) => ({ ...s, createdAt: s.createdAt.toISOString() })),
    products: prods.map((p) => ({ ...p, createdAt: p.createdAt.toISOString() })),
    appointments: appts.map((a) => ({
      ...a,
      effectiveCompletedAt: a.effectiveCompletedAt ? a.effectiveCompletedAt.toISOString() : null,
      createdAt: a.createdAt.toISOString(),
      professionalName: profMap.get(a.professionalId)?.name ?? 'Profissional',
      professionalDisplayName:
        profMap.get(a.professionalId)?.displayName?.trim() ||
        profMap.get(a.professionalId)?.name ||
        'Profissional',
      professionalPhoto: profMap.get(a.professionalId)?.photoUrl ?? null,
    })),
    clients: shopClients.map(serializeClient),
    payments: payments.map((p) => ({
      id: p.id,
      barbershopId: p.barbershopId,
      plan: p.plan,
      amountCents: p.amountCents,
      status: p.status,
      paymentMethod: p.paymentMethod,
      mpPaymentId: p.mpPaymentId,
      checkoutUrl: p.checkoutUrl,
      paidAt: p.paidAt ? p.paidAt.toISOString() : null,
      periodStart: p.periodStart ? p.periodStart.toISOString() : null,
      periodEnd: p.periodEnd ? p.periodEnd.toISOString() : null,
      createdAt: p.createdAt.toISOString(),
    })),
    mercadoPagoConfigured: Boolean(process.env['MERCADOPAGO_ACCESS_TOKEN']?.trim()),
    teamRole: 'owner' as const,
    permissions: { ...OWNER_PERMISSIONS },
    openCashRegister: openRegs[0] ? serializeCashRegister(openRegs[0]) : null,
    crmVersion: Date.now(),
    isSandbox: Boolean(shop.isSandbox),
    sandboxParentShopId: shop.sandboxParentShopId ?? null,
    appVersion: getEnvConfig().appDisplayVersion,
  };
}

const dayScheduleSchema = z.object({
  enabled: z.boolean(),
  open: z.string().regex(/^\d{2}:\d{2}$/),
  close: z.string().regex(/^\d{2}:\d{2}$/),
  breakStart: z.string().regex(/^\d{2}:\d{2}$/).optional().or(z.literal('')),
  breakEnd: z.string().regex(/^\d{2}:\d{2}$/).optional().or(z.literal('')),
});

const weeklyScheduleSchema = z.object({
  '0': dayScheduleSchema,
  '1': dayScheduleSchema,
  '2': dayScheduleSchema,
  '3': dayScheduleSchema,
  '4': dayScheduleSchema,
  '5': dayScheduleSchema,
  '6': dayScheduleSchema,
});

function dateKeyToInt(dateKey: string): number {
  return Number(dateKey.replace(/-/g, '')) || 0;
}

export async function createApp(options?: { attachVite?: boolean; listen?: boolean }) {
  const startupCfg = assertStartupEnvironment();
  const attachVite = options?.attachVite ?? true;
  const shouldListen = options?.listen ?? true;

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));
  app.use(requestCorrelationMiddleware);

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    next();
  });

  // -------------------------------------------------------------------------
  // HEALTH & HARDENED SUPERADMIN AUTH / OBSERVABILITY (IBARBEAR 3.2.2)
  // -------------------------------------------------------------------------
  registerHealthAndSuperadminRoutes(app);

  // -------------------------------------------------------------------------
  // AUTH, SESSIONS, EMAIL VERIFICATION & PASSWORD RECOVERY (IBARBEAR 3.2.2)
  // -------------------------------------------------------------------------
  registerAuthSecurityRoutes(app, {
    generateUniqueSlug,
    ensureDemoTenant,
    loadWorkspace,
    recordAudit,
  });

  app.get('/api/workspace', requireAuth, async (req: AuthRequest, res) => {
    try {
      if (req.authUser!.id === 0) {
        res.status(400).json({ error: 'Use o painel de superadministrador.' });
        return;
      }
      const workspace = await loadWorkspace(req.authUser!, req.activeShopId);
      res.json(workspace);
    } catch (err) {
      console.error('Workspace load failed:', err);
      res.status(500).json({ error: 'Não foi possível carregar os dados da barbearia.' });
    }
  });

  // Helper to get caller's tenant & enforce subscription status on operational mutations
  async function resolveTenant(req: AuthRequest, res: Response, enforceActive = false) {
    const shop = await getOrCreateOwnerBarbershop(req.authUser!, req.activeShopId);
    if (
      enforceActive &&
      isSubscriptionBlocked({
        isDemo: shop.isDemo,
        subscriptionStatus: shop.subscriptionStatus as 'active',
        subscriptionExpiresAt: shop.subscriptionExpiresAt.toISOString(),
      })
    ) {
      res.status(402).json({
        code: 'SUBSCRIPTION_EXPIRED',
        error: 'Sua assinatura expirou. Regularize na aba Assinatura para continuar.',
      });
      return null;
    }
    return shop;
  }

  // -------------------------------------------------------------------------
  // BARBERSHOP & ONBOARDING
  // -------------------------------------------------------------------------
  app.get('/api/barbershop/check-slug', requireAuth, async (req: AuthRequest, res) => {
    try {
      const raw = String(req.query['slug'] || '');
      const normalized = slugify(raw);
      if (normalized.length < 3) {
        res.json({ available: false, slug: normalized, reason: 'Mínimo de 3 caracteres.' });
        return;
      }
      const shop = await getOrCreateOwnerBarbershop(req.authUser!);
      const [existing] = await db
        .select({ id: barbershops.id })
        .from(barbershops)
        .where(and(eq(barbershops.slug, normalized), ne(barbershops.id, shop.id)))
        .limit(1);
      res.json({ available: !existing, slug: normalized });
    } catch (err) {
      console.error('Check slug failed:', err);
      res.status(500).json({ error: 'Erro ao validar endereço.' });
    }
  });

  app.patch('/api/barbershop', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;

      const schema = z.object({
        name: z.string().trim().min(2).max(120).optional(),
        slug: z.string().trim().min(3).max(60).optional(),
        description: z.string().max(1000).optional(),
        logoUrl: z.string().max(500).nullable().optional(),
        coverUrl: z.string().max(500).nullable().optional(),
        galleryJson: z.array(z.string().max(500)).max(6).optional(),
        accentColor: z.string().max(20).optional(),
        themeStyle: z.enum(['minimal', 'editorial', 'contrast']).optional(),
        phone: z.string().max(32).optional(),
        whatsapp: z.string().max(32).optional(),
        email: z.string().max(160).optional(),
        instagram: z.string().max(80).optional(),
        address: z.string().max(240).optional(),
        city: z.string().max(100).optional(),
        state: z.string().max(40).optional(),
        businessHoursJson: weeklyScheduleSchema.optional(),
        showProducts: z.boolean().optional(),
        onboardingStep: z.number().int().min(1).max(4).optional(),
        onboardingCompleted: z.boolean().optional(),
        isPublished: z.boolean().optional(),
        plan: z.enum(['trial', 'monthly', 'annual']).optional(),
      });

      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
        return;
      }

      const d = parsed.data;
      let nextSlug = shop.slug;
      if (d.slug !== undefined && !shop.isDemo) {
        const normalized = slugify(d.slug);
        if (normalized.length < 3) {
          res.status(400).json({ error: 'O endereço personalizado precisa de ao menos 3 caracteres.' });
          return;
        }
        const [conflict] = await db
          .select({ id: barbershops.id })
          .from(barbershops)
          .where(and(eq(barbershops.slug, normalized), ne(barbershops.id, shop.id)))
          .limit(1);
        if (conflict) {
          res.status(409).json({ error: 'Este endereço já está em uso por outra barbearia.' });
          return;
        }
        nextSlug = normalized;
      }

      // Note: plan selection on onboarding NEVER grants 'active' status without Mercado Pago verification;
      // new shops remain 'trialing' for their initial trial window or 'pending' until payment webhook arrives.
      const [updated] = await db
        .update(barbershops)
        .set({
          name: d.name ?? shop.name,
          slug: nextSlug,
          description: d.description ?? shop.description,
          logoUrl: d.logoUrl !== undefined ? safeOptionalUrl(d.logoUrl) : shop.logoUrl,
          coverUrl: d.coverUrl !== undefined ? safeOptionalUrl(d.coverUrl) : shop.coverUrl,
          galleryJson:
            d.galleryJson !== undefined
              ? (d.galleryJson.map((u) => safeOptionalUrl(u)).filter(Boolean) as string[])
              : shop.galleryJson,
          accentColor: d.accentColor ? safeHexColor(d.accentColor, shop.accentColor) : shop.accentColor,
          themeStyle: d.themeStyle ?? shop.themeStyle,
          phone: d.phone ?? shop.phone,
          whatsapp: d.whatsapp ?? shop.whatsapp,
          email: d.email ?? shop.email,
          instagram: d.instagram ?? shop.instagram,
          address: d.address ?? shop.address,
          city: d.city ?? shop.city,
          state: d.state ?? shop.state,
          businessHoursJson: (d.businessHoursJson as WeeklySchedule | undefined) ?? shop.businessHoursJson,
          showProducts: d.showProducts ?? shop.showProducts,
          onboardingStep: d.onboardingStep ?? shop.onboardingStep,
          onboardingCompleted: d.onboardingCompleted ?? shop.onboardingCompleted,
          isPublished: d.isPublished ?? shop.isPublished,
          plan: d.plan ?? shop.plan,
          updatedAt: new Date(),
        })
        .where(and(eq(barbershops.id, shop.id), eq(barbershops.ownerId, req.authUser!.id)))
        .returning();

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser!.id,
        action: 'barbershop_updated',
        entityType: 'barbershop',
        entityId: shop.id,
      });

      res.json({
        ...updated,
        subscriptionExpiresAt: updated.subscriptionExpiresAt.toISOString(),
        createdAt: updated.createdAt.toISOString(),
      });
    } catch (err) {
      console.error('Update barbershop failed:', err);
      res.status(500).json({ error: 'Não foi possível salvar as configurações.' });
    }
  });

  // -------------------------------------------------------------------------
  // PROFESSIONALS
  // -------------------------------------------------------------------------
  app.post('/api/professionals', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const schema = z.object({
        name: z.string().trim().min(2).max(120),
        displayName: z.string().trim().max(80).nullable().optional(),
        specialty: z.string().max(120).optional().default(''),
        bio: z.string().max(400).optional().default(''),
        phone: z.string().max(32).optional().default(''),
        photoUrl: z.string().max(500).nullable().optional(),
        commissionRate: z.number().int().min(0).max(100).default(50),
        cardFeeRate: z.number().int().min(0).max(2000).default(0),
        deductCardFee: z.boolean().default(false),
        workHoursJson: weeklyScheduleSchema.optional(),
        isActive: z.boolean().default(true),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
        return;
      }
      const d = parsed.data;
      const [created] = await db
        .insert(professionals)
        .values({
          barbershopId: shop.id,
          name: d.name,
          displayName: d.displayName?.trim() || null,
          specialty: d.specialty,
          bio: d.bio,
          phone: d.phone,
          photoUrl: safeOptionalUrl(d.photoUrl),
          commissionRate: d.commissionRate,
          cardFeeRate: d.cardFeeRate,
          deductCardFee: d.deductCardFee,
          workHoursJson: (d.workHoursJson as WeeklySchedule | undefined) ?? shop.businessHoursJson,
          isActive: d.isActive,
        })
        .returning();
      res.status(201).json({ ...created, createdAt: created.createdAt.toISOString() });
    } catch (err) {
      console.error('Create professional failed:', err);
      res.status(500).json({ error: 'Erro ao cadastrar profissional.' });
    }
  });

  app.patch('/api/professionals/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID inválido.' });
        return;
      }
      const schema = z.object({
        name: z.string().trim().min(2).max(120).optional(),
        displayName: z.string().trim().max(80).nullable().optional(),
        specialty: z.string().max(120).optional(),
        bio: z.string().max(400).optional(),
        phone: z.string().max(32).optional(),
        photoUrl: z.string().max(500).nullable().optional(),
        commissionRate: z.number().int().min(0).max(100).optional(),
        cardFeeRate: z.number().int().min(0).max(2000).optional(),
        deductCardFee: z.boolean().optional(),
        workHoursJson: weeklyScheduleSchema.optional(),
        isActive: z.boolean().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Dados inválidos.' });
        return;
      }
      const [existing] = await db
        .select()
        .from(professionals)
        .where(and(eq(professionals.id, id), eq(professionals.barbershopId, shop.id)))
        .limit(1);
      if (!existing) {
        res.status(404).json({ error: 'Profissional não encontrado.' });
        return;
      }
      const d = parsed.data;
      const [updated] = await db
        .update(professionals)
        .set({
          name: d.name ?? existing.name,
          displayName: d.displayName !== undefined ? (d.displayName?.trim() || null) : existing.displayName,
          specialty: d.specialty ?? existing.specialty,
          bio: d.bio ?? existing.bio,
          phone: d.phone ?? existing.phone,
          photoUrl: d.photoUrl !== undefined ? safeOptionalUrl(d.photoUrl) : existing.photoUrl,
          commissionRate: d.commissionRate ?? existing.commissionRate,
          cardFeeRate: d.cardFeeRate ?? existing.cardFeeRate,
          deductCardFee: d.deductCardFee ?? existing.deductCardFee,
          workHoursJson: (d.workHoursJson as WeeklySchedule | undefined) ?? existing.workHoursJson,
          isActive: d.isActive ?? existing.isActive,
        })
        .where(and(eq(professionals.id, id), eq(professionals.barbershopId, shop.id)))
        .returning();
      res.json({ ...updated, createdAt: updated.createdAt.toISOString() });
    } catch (err) {
      console.error('Update professional failed:', err);
      res.status(500).json({ error: 'Erro ao atualizar profissional.' });
    }
  });

  app.delete('/api/professionals/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID inválido.' });
        return;
      }
      await db
        .delete(professionals)
        .where(and(eq(professionals.id, id), eq(professionals.barbershopId, shop.id)));
      res.json({ ok: true });
    } catch (err) {
      console.error('Delete professional failed:', err);
      res.status(500).json({ error: 'Erro ao remover profissional.' });
    }
  });

  // -------------------------------------------------------------------------
  // SERVICES
  // -------------------------------------------------------------------------
  app.post('/api/services', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const schema = z.object({
        name: z.string().trim().min(2).max(120),
        description: z.string().max(400).optional().default(''),
        category: z.string().trim().min(1).max(60).optional().default('Cabelo'),
        priceCents: z.number().int().min(0).max(10000000),
        durationMinutes: z.number().int().min(5).max(480),
        defaultCommissionRate: z.number().int().min(0).max(100).nullable().optional(),
        isActive: z.boolean().default(true),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
        return;
      }
      const [created] = await db
        .insert(services)
        .values({ ...parsed.data, barbershopId: shop.id })
        .returning();
      res.status(201).json({ ...created, createdAt: created.createdAt.toISOString() });
    } catch (err) {
      console.error('Create service failed:', err);
      res.status(500).json({ error: 'Erro ao criar serviço.' });
    }
  });

  app.patch('/api/services/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const id = Number(req.params['id']);
      const schema = z.object({
        name: z.string().trim().min(2).max(120).optional(),
        description: z.string().max(400).optional(),
        category: z.string().trim().min(1).max(60).optional(),
        priceCents: z.number().int().min(0).max(10000000).optional(),
        durationMinutes: z.number().int().min(5).max(480).optional(),
        defaultCommissionRate: z.number().int().min(0).max(100).nullable().optional(),
        isActive: z.boolean().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success || !Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Dados inválidos.' });
        return;
      }
      const [existing] = await db
        .select()
        .from(services)
        .where(and(eq(services.id, id), eq(services.barbershopId, shop.id)))
        .limit(1);
      if (!existing) {
        res.status(404).json({ error: 'Serviço não encontrado.' });
        return;
      }
      const d = parsed.data;
      // Historical appointment snapshots remain untouched!
      const [updated] = await db
        .update(services)
        .set({
          name: d.name ?? existing.name,
          description: d.description ?? existing.description,
          category: d.category ?? existing.category,
          priceCents: d.priceCents ?? existing.priceCents,
          durationMinutes: d.durationMinutes ?? existing.durationMinutes,
          defaultCommissionRate:
            d.defaultCommissionRate !== undefined
              ? d.defaultCommissionRate
              : existing.defaultCommissionRate,
          isActive: d.isActive ?? existing.isActive,
        })
        .where(and(eq(services.id, id), eq(services.barbershopId, shop.id)))
        .returning();
      res.json({ ...updated, createdAt: updated.createdAt.toISOString() });
    } catch (err) {
      console.error('Update service failed:', err);
      res.status(500).json({ error: 'Erro ao atualizar serviço.' });
    }
  });

  app.delete('/api/services/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID inválido.' });
        return;
      }
      const [used] = await db
        .select({ id: appointments.id })
        .from(appointments)
        .where(and(eq(appointments.serviceId, id), eq(appointments.barbershopId, shop.id)))
        .limit(1);
      if (used) {
        res.status(409).json({
          error:
            'Este serviço possui agendamentos no histórico. Desative-o para preservar os valores antigos.',
        });
        return;
      }
      await db
        .delete(services)
        .where(and(eq(services.id, id), eq(services.barbershopId, shop.id)));
      res.json({ ok: true });
    } catch (err) {
      console.error('Delete service failed:', err);
      res.status(500).json({ error: 'Erro ao excluir serviço.' });
    }
  });

  // -------------------------------------------------------------------------
  // PRODUCTS & STOCK
  // -------------------------------------------------------------------------
  app.post('/api/products', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const schema = z.object({
        name: z.string().trim().min(2).max(120),
        category: z.string().trim().min(1).max(60).default('Finalização'),
        description: z.string().max(500).default(''),
        photoUrl: z.string().max(500).nullable().optional(),
        barcode: z.string().max(64).nullable().optional(),
        costCents: z.number().int().min(0).max(10000000).default(0),
        priceCents: z.number().int().min(0).max(10000000),
        stockQuantity: z.number().int().min(0).max(100000).default(0),
        minStock: z.number().int().min(0).max(10000).default(3),
        isActive: z.boolean().default(true),
        showOnPublic: z.boolean().default(true),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
        return;
      }
      const d = parsed.data;
      const [created] = await db
        .insert(products)
        .values({
          ...d,
          photoUrl: safeOptionalUrl(d.photoUrl),
          barbershopId: shop.id,
        })
        .returning();
      if (d.stockQuantity > 0) {
        await db.insert(stockMovements).values({
          barbershopId: shop.id,
          productId: created.id,
          type: 'in',
          quantity: d.stockQuantity,
          reason: 'Estoque inicial',
          createdBy: req.authUser!.id,
        });
      }
      res.status(201).json({ ...created, createdAt: created.createdAt.toISOString() });
    } catch (err) {
      console.error('Create product failed:', err);
      res.status(500).json({ error: 'Erro ao cadastrar produto.' });
    }
  });

  app.patch('/api/products/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const id = Number(req.params['id']);
      const schema = z.object({
        name: z.string().trim().min(2).max(120).optional(),
        category: z.string().trim().min(1).max(60).optional(),
        description: z.string().max(500).optional(),
        photoUrl: z.string().max(500).nullable().optional(),
        barcode: z.string().max(64).nullable().optional(),
        costCents: z.number().int().min(0).max(10000000).optional(),
        priceCents: z.number().int().min(0).max(10000000).optional(),
        minStock: z.number().int().min(0).max(10000).optional(),
        isActive: z.boolean().optional(),
        showOnPublic: z.boolean().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success || !Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Dados inválidos.' });
        return;
      }
      const [existing] = await db
        .select()
        .from(products)
        .where(and(eq(products.id, id), eq(products.barbershopId, shop.id)))
        .limit(1);
      if (!existing) {
        res.status(404).json({ error: 'Produto não encontrado.' });
        return;
      }
      const d = parsed.data;
      const [updated] = await db
        .update(products)
        .set({
          name: d.name ?? existing.name,
          category: d.category ?? existing.category,
          description: d.description ?? existing.description,
          photoUrl: d.photoUrl !== undefined ? safeOptionalUrl(d.photoUrl) : existing.photoUrl,
          barcode: d.barcode !== undefined ? (d.barcode?.trim() || null) : existing.barcode,
          costCents: d.costCents ?? existing.costCents,
          priceCents: d.priceCents ?? existing.priceCents,
          minStock: d.minStock ?? existing.minStock,
          isActive: d.isActive ?? existing.isActive,
          showOnPublic: d.showOnPublic ?? existing.showOnPublic,
        })
        .where(and(eq(products.id, id), eq(products.barbershopId, shop.id)))
        .returning();
      res.json({ ...updated, createdAt: updated.createdAt.toISOString() });
    } catch (err) {
      console.error('Update product failed:', err);
      res.status(500).json({ error: 'Erro ao atualizar produto.' });
    }
  });

  app.post('/api/products/:id/stock', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const id = Number(req.params['id']);
      const schema = z.object({
        type: z.enum(['in', 'out', 'adjustment']),
        quantity: z.number().int().min(0).max(100000),
        reason: z.string().max(160).default(''),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success || !Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Dados de movimentação inválidos.' });
        return;
      }
      const { type, quantity, reason } = parsed.data;
      const updated = await db.transaction(async (tx) => {
        const [prod] = await tx
          .select()
          .from(products)
          .where(and(eq(products.id, id), eq(products.barbershopId, shop.id)))
          .limit(1);
        if (!prod) return null;
        let nextQty = prod.stockQuantity;
        if (type === 'in') nextQty += quantity;
        else if (type === 'out') nextQty = Math.max(0, prod.stockQuantity - quantity);
        else nextQty = quantity;

        const [row] = await tx
          .update(products)
          .set({ stockQuantity: nextQty })
          .where(eq(products.id, prod.id))
          .returning();

        await tx.insert(stockMovements).values({
          barbershopId: shop.id,
          productId: prod.id,
          type,
          quantity,
          reason: reason || (type === 'in' ? 'Entrada manual' : type === 'out' ? 'Saída manual' : 'Ajuste de inventário'),
          createdBy: req.authUser!.id,
        });
        return row;
      });
      if (!updated) {
        res.status(404).json({ error: 'Produto não encontrado.' });
        return;
      }
      res.json({ ...updated, createdAt: updated.createdAt.toISOString() });
    } catch (err) {
      console.error('Stock adjustment failed:', err);
      res.status(500).json({ error: 'Erro ao atualizar estoque.' });
    }
  });

  app.get('/api/products/:id/movements', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID inválido.' });
        return;
      }
      const rows = await db
        .select()
        .from(stockMovements)
        .where(and(eq(stockMovements.productId, id), eq(stockMovements.barbershopId, shop.id)))
        .orderBy(desc(stockMovements.createdAt))
        .limit(20);
      res.json(rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })));
    } catch (err) {
      console.error('Load stock movements failed:', err);
      res.status(500).json({ error: 'Erro ao carregar histórico.' });
    }
  });

  app.delete('/api/products/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID inválido.' });
        return;
      }
      await db
        .delete(products)
        .where(and(eq(products.id, id), eq(products.barbershopId, shop.id)));
      res.json({ ok: true });
    } catch (err) {
      console.error('Delete product failed:', err);
      res.status(500).json({ error: 'Erro ao remover produto.' });
    }
  });

  // -------------------------------------------------------------------------
  // ATOMIC BOOKING HELPER (shared by Admin & Public routes)
  // -------------------------------------------------------------------------
  async function bookAppointmentAtomically(params: {
    shop: typeof barbershops.$inferSelect;
    serviceId: number;
    professionalId: number | null;
    date: string;
    startMinutes: number;
    clientName: string;
    clientWhatsapp: string;
    clientEmail?: string | null;
    notes?: string;
    paymentMethod?: 'pix' | 'credit' | 'debit' | 'cash';
    source: 'public' | 'admin';
    status: 'pending' | 'confirmed';
    allowPast?: boolean;
  }) {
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

    return await db.transaction(async (tx) => {
      // Serialize concurrent bookings for this tenant & date
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(${shop.id}, ${dateKeyToInt(date)})`,
      );

      const [svc] = await tx
        .select()
        .from(services)
        .where(and(eq(services.id, serviceId), eq(services.barbershopId, shop.id), eq(services.isActive, true)))
        .limit(1);
      if (!svc) {
        return { error: 'Serviço indisponível ou não encontrado.', status: 404 as const };
      }

      const endMinutes = startMinutes + svc.durationMinutes;
      const zonedNow = getZonedDateParts(new Date(), DEFAULT_TIMEZONE);
      const todayKey = zonedNow.dateKey;
      if (!allowPast) {
        const nowMins = zonedNow.minutes;
        if (date < todayKey || (date === todayKey && startMinutes <= nowMins)) {
          return { error: 'Não é possível agendar em um horário que já passou.', status: 400 as const };
        }
      }

      const dayKey = getDayKey(date);
      if (!isWindowAllowedForDay(startMinutes, endMinutes, shop.businessHoursJson[dayKey])) {
        return { error: 'Horário fora do funcionamento ou em intervalo do estabelecimento.', status: 409 as const };
      }

      const shopProfs = await tx
        .select()
        .from(professionals)
        .where(and(eq(professionals.barbershopId, shop.id), eq(professionals.isActive, true)));

      const dayAppts = await tx
        .select()
        .from(appointments)
        .where(and(eq(appointments.barbershopId, shop.id), eq(appointments.date, date)));

      let chosenProf = null as (typeof shopProfs)[number] | null;
      if (professionalId !== null) {
        const target = shopProfs.find((p) => p.id === professionalId);
        if (!target) {
          return { error: 'Profissional indisponível.', status: 404 as const };
        }
        const ok = isProfessionalAvailable(
          target,
          date,
          startMinutes,
          endMinutes,
          shop.businessHoursJson,
          dayAppts.map((a) => ({ ...a, status: a.status as 'pending' })),
        );
        if (!ok) {
          return {
            error: 'Este horário acabou de ser ocupado. Escolha outro horário disponível.',
            status: 409 as const,
          };
        }
        chosenProf = target;
      } else {
        const availableIds = shopProfs
          .filter((p) =>
            isProfessionalAvailable(
              p,
              date,
              startMinutes,
              endMinutes,
              shop.businessHoursJson,
              dayAppts.map((a) => ({ ...a, status: a.status as 'pending' })),
            ),
          )
          .map((p) => p.id);
        const pickedId = pickBestProfessional(
          availableIds,
          date,
          dayAppts.map((a) => ({ ...a, status: a.status as 'pending' })),
        );
        chosenProf = shopProfs.find((p) => p.id === pickedId) ?? null;
        if (!chosenProf) {
          return {
            error: 'Nenhum profissional disponível neste horário. Tente outro horário.',
            status: 409 as const,
          };
        }
      }

      const linkedClientId = await findOrCreateClientInTx(tx, {
        barbershopId: shop.id,
        name: clientName,
        whatsapp: clientWhatsapp,
        email: clientEmail || null,
        preferredProfessionalId: chosenProf.id,
      });

      const [created] = await tx
        .insert(appointments)
        .values({
          code: generateBookingCode(),
          barbershopId: shop.id,
          professionalId: chosenProf.id,
          serviceId: svc.id,
          clientId: linkedClientId,
          serviceNameSnapshot: svc.name,
          priceCentsSnapshot: svc.priceCents,
          durationMinutesSnapshot: svc.durationMinutes,
          commissionRateSnapshot: chosenProf.commissionRate,
          cardFeeRateSnapshot: chosenProf.cardFeeRate,
          deductCardFeeSnapshot: chosenProf.deductCardFee,
          paymentMethod,
          clientName,
          clientWhatsapp,
          clientEmail: clientEmail || null,
          notes,
          date,
          startMinutes,
          endMinutes,
          status,
          source,
        })
        .returning();

      return {
        appointment: {
          ...created,
          createdAt: created.createdAt.toISOString(),
          professionalName: chosenProf.name,
          professionalPhoto: chosenProf.photoUrl,
        },
        status: 201 as const,
      };
    });
  }

  // -------------------------------------------------------------------------
  // APPOINTMENTS (ADMIN)
  // -------------------------------------------------------------------------
  app.get('/api/appointments/availability', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const date = String(req.query['date'] || '');
      const serviceId = Number(req.query['serviceId']);
      const profRaw = req.query['professionalId'];
      const professionalId = profRaw && profRaw !== 'any' ? Number(profRaw) : null;
      const ignoreId = req.query['ignoreId'] ? Number(req.query['ignoreId']) : undefined;

      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isInteger(serviceId)) {
        res.status(400).json({ error: 'Parâmetros de disponibilidade inválidos.' });
        return;
      }
      const [svc] = await db
        .select()
        .from(services)
        .where(and(eq(services.id, serviceId), eq(services.barbershopId, shop.id)))
        .limit(1);
      if (!svc) {
        res.json({ slots: [] });
        return;
      }
      const [profs, dayAppts] = await Promise.all([
        db
          .select()
          .from(professionals)
          .where(and(eq(professionals.barbershopId, shop.id), eq(professionals.isActive, true))),
        db
          .select()
          .from(appointments)
          .where(and(eq(appointments.barbershopId, shop.id), eq(appointments.date, date))),
      ]);
      const slots = computeAvailableSlots({
        date,
        durationMinutes: svc.durationMinutes,
        businessHours: shop.businessHoursJson,
        professionals: profs,
        existingAppointments: dayAppts.map((a) => ({ ...a, status: a.status as 'pending' })),
        preferredProfessionalId: professionalId,
        ignoreAppointmentId: ignoreId,
        timeZone: DEFAULT_TIMEZONE,
        stepMinutes: 15,
      });
      res.json({ slots, timeZone: DEFAULT_TIMEZONE, todayKey: getTodayKeyInZone(DEFAULT_TIMEZONE) });
    } catch (err) {
      console.error('Availability failed:', err);
      res.status(500).json({ error: 'Erro ao consultar horários.' });
    }
  });

  app.post('/api/appointments', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const schema = z.object({
        serviceId: z.number().int().positive(),
        professionalId: z.number().int().positive().nullable().default(null),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        startMinutes: z.number().int().min(0).max(1439),
        clientName: z.string().trim().min(2).max(120),
        clientWhatsapp: z.string().trim().min(8).max(32),
        clientEmail: z.string().trim().email().optional().or(z.literal('')).nullable(),
        notes: z.string().max(500).optional().default(''),
        paymentMethod: z.enum(['pix', 'credit', 'debit', 'cash']).default('pix'),
        status: z.enum(['pending', 'confirmed']).default('confirmed'),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
        return;
      }
      const d = parsed.data;
      const result = await bookAppointmentAtomically({
        shop,
        serviceId: d.serviceId,
        professionalId: d.professionalId,
        date: d.date,
        startMinutes: d.startMinutes,
        clientName: d.clientName,
        clientWhatsapp: d.clientWhatsapp,
        clientEmail: d.clientEmail || null,
        notes: d.notes,
        paymentMethod: d.paymentMethod,
        source: 'admin',
        status: d.status,
        allowPast: false,
      });
      if ('error' in result) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.status(201).json(result.appointment);
    } catch (err) {
      console.error('Create appointment failed:', err);
      res.status(500).json({ error: 'Erro ao criar agendamento.' });
    }
  });

  app.patch('/api/appointments/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const id = Number(req.params['id']);
      const schema = z.object({
        status: z
          .enum([
            'pending',
            'confirmed',
            'in_progress',
            'awaiting_payment',
            'completed',
            'canceled',
            'no_show',
          ])
          .optional(),
        paymentMethod: z
          .enum(['pix', 'credit', 'debit', 'cash', 'transfer', 'voucher', 'store_credit', 'pending'])
          .optional(),
        notes: z.string().max(500).optional(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        startMinutes: z.number().int().min(0).max(1439).optional(),
        professionalId: z.number().int().positive().optional(),
        anticipate: z.boolean().optional().default(false),
        anticipationReason: z.string().max(400).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success || !Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Dados inválidos.' });
        return;
      }
      const d = parsed.data;
      const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE);
      const nowParts = getZonedDateParts(new Date(), DEFAULT_TIMEZONE);
      const finConfig = resolveFinanceConfig(shop.financeConfigJson);

      const result = await db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(appointments)
          .where(and(eq(appointments.id, id), eq(appointments.barbershopId, shop.id)))
          .limit(1);
        if (!existing) return { error: 'Agendamento não encontrado.', status: 404 as const };

        const targetDate = d.date ?? existing.date;
        const targetStart = d.startMinutes ?? existing.startMinutes;
        const targetEnd = targetStart + existing.durationMinutesSnapshot;
        const targetProfId = d.professionalId ?? existing.professionalId;
        const isRescheduling =
          targetDate !== existing.date ||
          targetStart !== existing.startMinutes ||
          targetProfId !== existing.professionalId;

        // DEF-001: Block conventional completion of future appointments
        let isAnticipated = false;
        if (d.status === 'completed' && targetDate > todayKey) {
          const reason = d.anticipationReason?.trim() ?? '';
          if (!d.anticipate || reason.length < 5) {
            return {
              error:
                'Não é permitido concluir atendimentos de datas futuras pelo fluxo convencional. Use a opção de antecipação autorizada com justificativa obrigatória.',
              code: 'FUTURE_COMPLETION_BLOCKED' as const,
              status: 409 as const,
            };
          }
          isAnticipated = true;
        }

        if (isRescheduling) {
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(${shop.id}, ${dateKeyToInt(targetDate)})`,
          );
          const [prof] = await tx
            .select()
            .from(professionals)
            .where(and(eq(professionals.id, targetProfId), eq(professionals.barbershopId, shop.id)))
            .limit(1);
          if (!prof || !prof.isActive) {
            return { error: 'Profissional indisponível.', status: 404 as const };
          }
          const dayAppts = await tx
            .select()
            .from(appointments)
            .where(and(eq(appointments.barbershopId, shop.id), eq(appointments.date, targetDate)));
          const ok = isProfessionalAvailable(
            prof,
            targetDate,
            targetStart,
            targetEnd,
            shop.businessHoursJson,
            dayAppts.map((a) => ({ ...a, status: a.status as 'pending' })),
            existing.id,
          );
          if (!ok) {
            return { error: 'O novo horário selecionado já está ocupado ou fora do expediente.', status: 409 as const };
          }
        }

        const nextStatus = d.status ?? existing.status;
        const [updated] = await tx
          .update(appointments)
          .set({
            status: nextStatus,
            paymentMethod: d.paymentMethod ?? existing.paymentMethod,
            notes: d.notes ?? existing.notes,
            date: targetDate,
            startMinutes: targetStart,
            endMinutes: targetEnd,
            professionalId: targetProfId,
            originalDate: isAnticipated ? existing.originalDate || existing.date : existing.originalDate,
            originalStartMinutes: isAnticipated
              ? existing.originalStartMinutes ?? existing.startMinutes
              : existing.originalStartMinutes,
            effectiveDate: isAnticipated
              ? todayKey
              : nextStatus === 'completed'
                ? existing.effectiveDate || targetDate
                : existing.effectiveDate,
            effectiveStartMinutes: isAnticipated
              ? nowParts.minutes
              : nextStatus === 'completed'
                ? existing.effectiveStartMinutes ?? targetStart
                : existing.effectiveStartMinutes,
            effectiveCompletedAt:
              nextStatus === 'completed'
                ? existing.effectiveCompletedAt || new Date()
                : existing.effectiveCompletedAt,
            anticipatedByUserId: isAnticipated ? req.authUser?.id ?? null : existing.anticipatedByUserId,
            anticipationReason: isAnticipated ? d.anticipationReason!.trim() : existing.anticipationReason,
            updatedAt: new Date(),
          })
          .where(and(eq(appointments.id, id), eq(appointments.barbershopId, shop.id)))
          .returning();

        // Auto-open tab order when transitioning to in_progress or awaiting_payment
        if (
          finConfig.autoOpenTabOnStart &&
          (nextStatus === 'in_progress' || nextStatus === 'awaiting_payment') &&
          existing.status !== nextStatus
        ) {
          await createOrderForAppointmentInTx(tx, shop, updated, req.authUser?.id ?? null);
        }

        const [prof] = await tx
          .select({ name: professionals.name, displayName: professionals.displayName, photoUrl: professionals.photoUrl })
          .from(professionals)
          .where(eq(professionals.id, updated.professionalId))
          .limit(1);

        return {
          appointment: {
            ...updated,
            effectiveCompletedAt: updated.effectiveCompletedAt
              ? updated.effectiveCompletedAt.toISOString()
              : null,
            createdAt: updated.createdAt.toISOString(),
            professionalName: prof?.name ?? 'Profissional',
            professionalDisplayName: prof?.displayName?.trim() || prof?.name || 'Profissional',
            professionalPhoto: prof?.photoUrl ?? null,
          },
          isAnticipated,
          status: 200 as const,
        };
      });

      if ('error' in result) {
        res.status(result.status).json({ error: result.error, ...('code' in result ? { code: result.code } : {}) });
        return;
      }

      if (result.isAnticipated) {
        await recordAudit({
          barbershopId: shop.id,
          userId: req.authUser?.id,
          action: 'appointment.anticipated_completion',
          entityType: 'appointment',
          entityId: result.appointment.id,
          details: {
            originalDate: result.appointment.originalDate,
            effectiveDate: result.appointment.effectiveDate,
            reason: result.appointment.anticipationReason,
          },
        });
      }

      res.json(result.appointment);
    } catch (err) {
      console.error('Update appointment failed:', err);
      res.status(500).json({ error: 'Erro ao atualizar agendamento.' });
    }
  });

  app.delete('/api/appointments/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID inválido.' });
        return;
      }
      await db
        .delete(appointments)
        .where(and(eq(appointments.id, id), eq(appointments.barbershopId, shop.id)));
      res.json({ ok: true });
    } catch (err) {
      console.error('Delete appointment failed:', err);
      res.status(500).json({ error: 'Erro ao excluir agendamento.' });
    }
  });

  // -------------------------------------------------------------------------
  // CLIENT DIAGNOSTIC ERROR LOGGING (Public, sanitized, rate-limited)
  // -------------------------------------------------------------------------
  app.post('/api/diagnostics/client-error', async (req: CorrelatedRequest, res) => {
    try {
      const ipKey = String(req.ip || req.headers['x-forwarded-for'] || 'anon').slice(0, 64);
      if (!checkDiagnosticRateLimit(ipKey, 20)) {
        res.status(204).end();
        return;
      }
      const schema = z.object({
        message: z.string().min(1).max(500),
        stack: z.string().max(2000).optional().default(''),
        route: z.string().max(200).optional().default(''),
        severity: z.enum(['warn', 'error', 'critical']).optional().default('error'),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(204).end();
        return;
      }
      const safeRoute = parsed.data.route.replace(/[^\w/\-.:?=&%]/g, '').slice(0, 200);
      const safeMessage = redactStringSecrets(parsed.data.message).slice(0, 500);
      const safeStack = redactStringSecrets(parsed.data.stack).slice(0, 2000);
      await db.insert(clientErrorLogs).values({
        severity: parsed.data.severity,
        correlationId: req.correlationId || '',
        route: safeRoute,
        message: safeMessage,
        stack: safeStack,
        userAgent: String(req.headers['user-agent'] || '').slice(0, 240),
      });
      logStructured({
        level: parsed.data.severity,
        category: 'http',
        correlationId: req.correlationId,
        route: safeRoute,
        message: `Erro reportado pelo cliente: ${safeMessage.slice(0, 140)}`,
        persist: parsed.data.severity === 'critical',
      });
      res.status(204).end();
    } catch {
      res.status(204).end();
    }
  });

  // -------------------------------------------------------------------------
  // CRM / CLIENTES (ADMIN, strictly tenant-isolated)
  // -------------------------------------------------------------------------
  app.get('/api/clients', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      await backfillClientsForBarbershop(shop.id);
      const list = await db
        .select()
        .from(clients)
        .where(eq(clients.barbershopId, shop.id))
        .orderBy(clients.name);
      res.json({ clients: list.map(serializeClient) });
    } catch (err) {
      console.error('List clients failed:', err);
      res.status(500).json({ error: 'Erro ao carregar clientes.' });
    }
  });

  app.post('/api/clients', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const schema = z.object({
        name: z.string().trim().min(2, 'Informe o nome do cliente.').max(120),
        whatsapp: z.string().trim().min(8, 'Informe um WhatsApp válido.').max(32),
        email: z.string().trim().email('E-mail inválido.').max(160).optional().or(z.literal('')).nullable(),
        birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')).nullable(),
        notes: z.string().max(1500).optional().default(''),
        preferences: z.string().max(1000).optional().default(''),
        preferredProfessionalId: z.number().int().positive().nullable().optional(),
        appointmentRemindersConsent: z.boolean().optional().default(true),
        promoConsent: z.boolean().optional().default(false),
        photoConsent: z.boolean().optional().default(false),
        consentSource: z.string().max(40).optional().default('admin'),
        status: z.enum(['active', 'inactive', 'blocked']).optional().default('active'),
        tagsJson: z.array(z.string().trim().min(1).max(32)).max(20).optional().default([]),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
        return;
      }
      const d = parsed.data;
      const normPhone = normalizePhone(d.whatsapp);
      if (normPhone.length < 8) {
        res.status(400).json({ error: 'Informe um WhatsApp válido com DDD.' });
        return;
      }

      if (d.preferredProfessionalId) {
        const [prof] = await db
          .select({ id: professionals.id })
          .from(professionals)
          .where(
            and(eq(professionals.id, d.preferredProfessionalId), eq(professionals.barbershopId, shop.id)),
          )
          .limit(1);
        if (!prof) {
          res.status(400).json({ error: 'Profissional preferido não pertence a esta barbearia.' });
          return;
        }
      }

      const [existingSamePhone] = await db
        .select({ id: clients.id, name: clients.name })
        .from(clients)
        .where(and(eq(clients.barbershopId, shop.id), eq(clients.normalizedPhone, normPhone)))
        .limit(1);

      const nowTs = new Date();
      const [created] = await db
        .insert(clients)
        .values({
          barbershopId: shop.id,
          name: d.name,
          whatsapp: d.whatsapp,
          normalizedPhone: normPhone,
          email: d.email || null,
          birthDate: d.birthDate || null,
          notes: d.notes,
          preferences: d.preferences,
          preferredProfessionalId: d.preferredProfessionalId ?? null,
          appointmentRemindersConsent: d.appointmentRemindersConsent,
          promoConsent: d.promoConsent,
          promoConsentAt: d.promoConsent ? nowTs : null,
          promoConsentSource: d.promoConsent ? d.consentSource : null,
          promoConsentBy: d.promoConsent ? (req.authUser?.id ?? null) : null,
          photoConsent: d.photoConsent,
          photoConsentAt: d.photoConsent ? nowTs : null,
          photoConsentSource: d.photoConsent ? d.consentSource : null,
          photoConsentBy: d.photoConsent ? (req.authUser?.id ?? null) : null,
          status: d.status,
          tagsJson: d.tagsJson,
          sharedPhoneFlag: Boolean(existingSamePhone),
        })
        .returning();

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        action: 'client.created',
        entityType: 'client',
        entityId: created.id,
        details: { name: created.name, sharedPhoneFlag: created.sharedPhoneFlag },
      });

      res.status(201).json(serializeClient(created));
    } catch (err) {
      console.error('Create client failed:', err);
      res.status(500).json({ error: 'Erro ao cadastrar cliente.' });
    }
  });

  app.patch('/api/clients/config', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const schema = z.object({
        recurringMinVisits: z.number().int().min(2).max(20).optional(),
        recurringWindowDays: z.number().int().min(15).max(365).optional(),
        vipMinVisits: z.number().int().min(2).max(100).optional(),
        vipMinSpentCents: z.number().int().min(0).max(10_000_000).optional(),
        inactiveDays: z.number().int().min(15).max(365).optional(),
        returnSoonWindowDays: z.number().int().min(1).max(30).optional(),
        customTags: z.array(z.string().trim().min(1).max(32)).max(24).optional(),
        templates: z
          .object({
            returnReminder: z.string().trim().min(10).max(1200).optional(),
            birthday: z.string().trim().min(10).max(1200).optional(),
            availableSlot: z.string().trim().min(10).max(1200).optional(),
          })
          .optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Configuração inválida.' });
        return;
      }
      const current = resolveCrmConfig(shop.crmConfigJson ?? DEFAULT_CRM_CONFIG);
      const next = resolveCrmConfig({
        ...current,
        ...parsed.data,
        templates: {
          ...current.templates,
          ...(parsed.data.templates || {}),
        },
      });
      await db
        .update(barbershops)
        .set({ crmConfigJson: next, updatedAt: new Date() })
        .where(eq(barbershops.id, shop.id));

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        action: 'crm.config_updated',
        entityType: 'barbershop',
        entityId: shop.id,
      });

      res.json({ crmConfig: next });
    } catch (err) {
      console.error('Update CRM config failed:', err);
      res.status(500).json({ error: 'Erro ao salvar configurações de clientes.' });
    }
  });

  app.get('/api/clients/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const clientId = Number(req.params['id']);
      if (!Number.isInteger(clientId) || clientId <= 0) {
        res.status(400).json({ error: 'Cliente inválido.' });
        return;
      }
      const [client] = await db
        .select()
        .from(clients)
        .where(and(eq(clients.id, clientId), eq(clients.barbershopId, shop.id)))
        .limit(1);
      if (!client) {
        res.status(404).json({ error: 'Cliente não encontrado.' });
        return;
      }

      const [clientAppts, notesList, photosList, profs] = await Promise.all([
        db
          .select()
          .from(appointments)
          .where(and(eq(appointments.barbershopId, shop.id), eq(appointments.clientId, clientId)))
          .orderBy(desc(appointments.date), desc(appointments.startMinutes)),
        db
          .select()
          .from(clientActivityNotes)
          .where(
            and(
              eq(clientActivityNotes.barbershopId, shop.id),
              eq(clientActivityNotes.clientId, clientId),
            ),
          )
          .orderBy(desc(clientActivityNotes.createdAt)),
        db
          .select({
            id: clientCutPhotos.id,
            barbershopId: clientCutPhotos.barbershopId,
            clientId: clientCutPhotos.clientId,
            appointmentId: clientCutPhotos.appointmentId,
            professionalId: clientCutPhotos.professionalId,
            imageUrl: clientCutPhotos.imageUrl,
            imageMimeType: clientCutPhotos.imageMimeType,
            caption: clientCutPhotos.caption,
            consentGranted: clientCutPhotos.consentGranted,
            isPrivate: clientCutPhotos.isPrivate,
            takenAt: clientCutPhotos.takenAt,
            createdAt: clientCutPhotos.createdAt,
            hasData: sql<boolean>`${clientCutPhotos.imageData} IS NOT NULL`,
          })
          .from(clientCutPhotos)
          .where(
            and(eq(clientCutPhotos.barbershopId, shop.id), eq(clientCutPhotos.clientId, clientId)),
          )
          .orderBy(desc(clientCutPhotos.takenAt), desc(clientCutPhotos.createdAt)),
        db
          .select({ id: professionals.id, name: professionals.name, photoUrl: professionals.photoUrl })
          .from(professionals)
          .where(eq(professionals.barbershopId, shop.id)),
      ]);

      const profMap = new Map(profs.map((p) => [p.id, p]));
      const apptMap = new Map(clientAppts.map((a) => [a.id, a]));

      res.json({
        client: serializeClient(client),
        appointments: clientAppts.map((a) => ({
          ...a,
          createdAt: a.createdAt.toISOString(),
          professionalName: profMap.get(a.professionalId)?.name ?? 'Profissional',
          professionalPhoto: profMap.get(a.professionalId)?.photoUrl ?? null,
        })),
        notes: notesList.map((n) => ({
          ...n,
          createdAt: n.createdAt.toISOString(),
        })),
        photos: photosList.map((p) => ({
          id: p.id,
          barbershopId: p.barbershopId,
          clientId: p.clientId,
          appointmentId: p.appointmentId,
          professionalId: p.professionalId,
          professionalName: p.professionalId ? (profMap.get(p.professionalId)?.name ?? null) : null,
          serviceName: p.appointmentId ? (apptMap.get(p.appointmentId)?.serviceNameSnapshot ?? null) : null,
          imageUrl: p.imageUrl,
          hasBinaryData: Boolean(p.hasData),
          caption: p.caption,
          consentGranted: p.consentGranted,
          isPrivate: p.isPrivate,
          takenAt: p.takenAt,
          createdAt: p.createdAt.toISOString(),
        })),
      });
    } catch (err) {
      console.error('Get client detail failed:', err);
      res.status(500).json({ error: 'Erro ao carregar perfil do cliente.' });
    }
  });

  app.patch('/api/clients/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const clientId = Number(req.params['id']);
      if (!Number.isInteger(clientId) || clientId <= 0) {
        res.status(400).json({ error: 'Cliente inválido.' });
        return;
      }
      const schema = z.object({
        name: z.string().trim().min(2).max(120).optional(),
        whatsapp: z.string().trim().min(8).max(32).optional(),
        email: z.string().trim().email('E-mail inválido.').max(160).optional().or(z.literal('')).nullable(),
        birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')).nullable(),
        notes: z.string().max(1500).optional(),
        preferences: z.string().max(1000).optional(),
        preferredProfessionalId: z.number().int().positive().nullable().optional(),
        appointmentRemindersConsent: z.boolean().optional(),
        promoConsent: z.boolean().optional(),
        photoConsent: z.boolean().optional(),
        consentSource: z.string().max(40).optional().default('admin'),
        status: z.enum(['active', 'inactive', 'blocked']).optional(),
        tagsJson: z.array(z.string().trim().min(1).max(32)).max(20).optional(),
        sharedPhoneFlag: z.boolean().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
        return;
      }

      const [existing] = await db
        .select()
        .from(clients)
        .where(and(eq(clients.id, clientId), eq(clients.barbershopId, shop.id)))
        .limit(1);
      if (!existing) {
        res.status(404).json({ error: 'Cliente não encontrado.' });
        return;
      }

      const d = parsed.data;
      if (d.preferredProfessionalId) {
        const [prof] = await db
          .select({ id: professionals.id })
          .from(professionals)
          .where(
            and(eq(professionals.id, d.preferredProfessionalId), eq(professionals.barbershopId, shop.id)),
          )
          .limit(1);
        if (!prof) {
          res.status(400).json({ error: 'Profissional inválido.' });
          return;
        }
      }

      const nextWhatsapp = d.whatsapp ?? existing.whatsapp;
      const nowTs = new Date();
      const promoChanged = d.promoConsent !== undefined && d.promoConsent !== existing.promoConsent;
      const photoChanged = d.photoConsent !== undefined && d.photoConsent !== existing.photoConsent;
      const [updated] = await db
        .update(clients)
        .set({
          name: d.name ?? existing.name,
          whatsapp: nextWhatsapp,
          normalizedPhone: normalizePhone(nextWhatsapp) || existing.normalizedPhone,
          email: d.email !== undefined ? (d.email || null) : existing.email,
          birthDate: d.birthDate !== undefined ? (d.birthDate || null) : existing.birthDate,
          notes: d.notes ?? existing.notes,
          preferences: d.preferences ?? existing.preferences,
          preferredProfessionalId:
            d.preferredProfessionalId !== undefined
              ? d.preferredProfessionalId
              : existing.preferredProfessionalId,
          appointmentRemindersConsent:
            d.appointmentRemindersConsent ?? existing.appointmentRemindersConsent,
          promoConsent: d.promoConsent ?? existing.promoConsent,
          promoConsentAt: promoChanged ? nowTs : existing.promoConsentAt,
          promoConsentSource: promoChanged ? d.consentSource : existing.promoConsentSource,
          promoConsentBy: promoChanged ? (req.authUser?.id ?? null) : existing.promoConsentBy,
          photoConsent: d.photoConsent ?? existing.photoConsent,
          photoConsentAt: photoChanged ? nowTs : existing.photoConsentAt,
          photoConsentSource: photoChanged ? d.consentSource : existing.photoConsentSource,
          photoConsentBy: photoChanged ? (req.authUser?.id ?? null) : existing.photoConsentBy,
          status: d.status ?? existing.status,
          tagsJson: d.tagsJson ?? existing.tagsJson,
          sharedPhoneFlag: d.sharedPhoneFlag ?? existing.sharedPhoneFlag,
          updatedAt: nowTs,
        })
        .where(and(eq(clients.id, clientId), eq(clients.barbershopId, shop.id)))
        .returning();

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        action: 'client.updated',
        entityType: 'client',
        entityId: updated.id,
        details: { fields: Object.keys(d) },
      });

      res.json(serializeClient(updated));
    } catch (err) {
      console.error('Update client failed:', err);
      res.status(500).json({ error: 'Erro ao atualizar cliente.' });
    }
  });

  app.delete('/api/clients/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const clientId = Number(req.params['id']);
      if (!Number.isInteger(clientId) || clientId <= 0) {
        res.status(400).json({ error: 'Cliente inválido.' });
        return;
      }
      const [existing] = await db
        .select({ id: clients.id })
        .from(clients)
        .where(and(eq(clients.id, clientId), eq(clients.barbershopId, shop.id)))
        .limit(1);
      if (!existing) {
        res.status(404).json({ error: 'Cliente não encontrado.' });
        return;
      }
      // Remove personal profile, photos and notes (ON DELETE CASCADE); appointments keep financial snapshots with client_id set null
      await db
        .delete(clients)
        .where(and(eq(clients.id, clientId), eq(clients.barbershopId, shop.id)));

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        action: 'client.deleted',
        entityType: 'client',
        entityId: clientId,
      });

      res.json({ ok: true });
    } catch (err) {
      console.error('Delete client failed:', err);
      res.status(500).json({ error: 'Erro ao remover cliente.' });
    }
  });

  app.post('/api/clients/:id/notes', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const clientId = Number(req.params['id']);
      const schema = z.object({
        content: z.string().trim().min(2, 'Escreva uma observação.').max(1000),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success || !Number.isInteger(clientId) || clientId <= 0) {
        res.status(400).json({ error: parsed.success ? 'Cliente inválido.' : parsed.error.issues[0]?.message });
        return;
      }
      const [client] = await db
        .select({ id: clients.id })
        .from(clients)
        .where(and(eq(clients.id, clientId), eq(clients.barbershopId, shop.id)))
        .limit(1);
      if (!client) {
        res.status(404).json({ error: 'Cliente não encontrado.' });
        return;
      }
      const [note] = await db
        .insert(clientActivityNotes)
        .values({
          barbershopId: shop.id,
          clientId,
          userId: req.authUser?.id && req.authUser.id > 0 ? req.authUser.id : null,
          authorName: req.authUser?.name || 'Equipe',
          content: parsed.data.content,
        })
        .returning();

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        action: 'client.note_added',
        entityType: 'client',
        entityId: clientId,
      });

      res.status(201).json({ ...note, createdAt: note.createdAt.toISOString() });
    } catch (err) {
      console.error('Add client note failed:', err);
      res.status(500).json({ error: 'Erro ao salvar observação.' });
    }
  });

  app.post(
    '/api/clients/:id/photos',
    express.json({ limit: '2mb' }),
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        const shop = await resolveTenant(req, res, true);
        if (!shop) return;
        const clientId = Number(req.params['id']);
        const schema = z.object({
          imageUrl: z.string().max(500).optional().nullable(),
          imageBase64: z.string().max(1_500_000).optional().nullable(),
          imageMimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']).optional().nullable(),
          caption: z.string().trim().max(300).optional().default(''),
          professionalId: z.number().int().positive().optional().nullable(),
          appointmentId: z.number().int().positive().optional().nullable(),
          takenAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
          consentGranted: z.literal(true, {
            message: 'Confirme o consentimento do cliente para armazenar a foto do corte.',
          }),
          isPrivate: z.boolean().optional().default(true),
        });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success || !Number.isInteger(clientId) || clientId <= 0) {
          res.status(400).json({
            error: parsed.success ? 'Cliente inválido.' : parsed.error.issues[0]?.message || 'Dados inválidos.',
          });
          return;
        }
        const [client] = await db
          .select({ id: clients.id })
          .from(clients)
          .where(and(eq(clients.id, clientId), eq(clients.barbershopId, shop.id)))
          .limit(1);
        if (!client) {
          res.status(404).json({ error: 'Cliente não encontrado.' });
          return;
        }

        const d = parsed.data;
        const safeUrl = d.imageUrl ? safeOptionalUrl(d.imageUrl) : null;
        let cleanBase64: string | null = null;
        let mime: string | null = null;

        if (d.imageBase64 && d.imageMimeType) {
          const stripped = d.imageBase64.replace(/^data:image\/(jpeg|png|webp);base64,/, '');
          const approxBytes = Math.floor((stripped.length * 3) / 4);
          if (approxBytes <= 0 || approxBytes > 1_050_000 || !/^[A-Za-z0-9+/=]+$/.test(stripped)) {
            res.status(400).json({ error: 'Imagem inválida ou maior que 1 MB após compressão.' });
            return;
          }
          cleanBase64 = stripped;
          mime = d.imageMimeType;
        }

        if (!safeUrl && !cleanBase64) {
          res.status(400).json({ error: 'Envie uma foto válida ou informe uma URL segura.' });
          return;
        }

        const [photo] = await db
          .insert(clientCutPhotos)
          .values({
            barbershopId: shop.id,
            clientId,
            appointmentId: d.appointmentId ?? null,
            professionalId: d.professionalId ?? null,
            imageUrl: safeUrl,
            imageData: cleanBase64,
            imageMimeType: mime,
            caption: d.caption,
            consentGranted: true,
            isPrivate: d.isPrivate,
            takenAt: d.takenAt || toDateKey(new Date()),
          })
          .returning({
            id: clientCutPhotos.id,
            barbershopId: clientCutPhotos.barbershopId,
            clientId: clientCutPhotos.clientId,
            appointmentId: clientCutPhotos.appointmentId,
            professionalId: clientCutPhotos.professionalId,
            imageUrl: clientCutPhotos.imageUrl,
            caption: clientCutPhotos.caption,
            consentGranted: clientCutPhotos.consentGranted,
            isPrivate: clientCutPhotos.isPrivate,
            takenAt: clientCutPhotos.takenAt,
            createdAt: clientCutPhotos.createdAt,
          });

        await recordAudit({
          barbershopId: shop.id,
          userId: req.authUser?.id,
          action: 'client.photo_added',
          entityType: 'client_cut_photo',
          entityId: photo.id,
          details: { clientId, isPrivate: photo.isPrivate },
        });

        res.status(201).json({
          ...photo,
          hasBinaryData: Boolean(cleanBase64),
          createdAt: photo.createdAt.toISOString(),
        });
      } catch (err) {
        console.error('Upload client photo failed:', err);
        res.status(500).json({ error: 'Erro ao salvar foto do corte.' });
      }
    },
  );

  app.get('/api/clients/:id/photos/:photoId/file', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const clientId = Number(req.params['id']);
      const photoId = Number(req.params['photoId']);
      if (!Number.isInteger(clientId) || !Number.isInteger(photoId)) {
        res.status(400).end();
        return;
      }
      const [photo] = await db
        .select({
          imageData: clientCutPhotos.imageData,
          imageMimeType: clientCutPhotos.imageMimeType,
        })
        .from(clientCutPhotos)
        .where(
          and(
            eq(clientCutPhotos.id, photoId),
            eq(clientCutPhotos.clientId, clientId),
            eq(clientCutPhotos.barbershopId, shop.id),
          ),
        )
        .limit(1);
      if (!photo || !photo.imageData) {
        res.status(404).end();
        return;
      }
      const allowedMime =
        photo.imageMimeType === 'image/png' || photo.imageMimeType === 'image/webp'
          ? photo.imageMimeType
          : 'image/jpeg';
      const buf = Buffer.from(photo.imageData, 'base64');
      res.setHeader('Content-Type', allowedMime);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.send(buf);
    } catch (err) {
      console.error('Serve client photo failed:', err);
      res.status(500).end();
    }
  });

  app.delete('/api/clients/:id/photos/:photoId', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const clientId = Number(req.params['id']);
      const photoId = Number(req.params['photoId']);
      if (!Number.isInteger(clientId) || !Number.isInteger(photoId)) {
        res.status(400).json({ error: 'Identificador inválido.' });
        return;
      }
      await db
        .delete(clientCutPhotos)
        .where(
          and(
            eq(clientCutPhotos.id, photoId),
            eq(clientCutPhotos.clientId, clientId),
            eq(clientCutPhotos.barbershopId, shop.id),
          ),
        );
      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        action: 'client.photo_deleted',
        entityType: 'client_cut_photo',
        entityId: photoId,
      });
      res.json({ ok: true });
    } catch (err) {
      console.error('Delete client photo failed:', err);
      res.status(500).json({ error: 'Erro ao remover foto.' });
    }
  });

  // -------------------------------------------------------------------------
  // PUBLIC BOOKING ROUTES (No auth required)
  // -------------------------------------------------------------------------
  app.get('/api/public/:slug', async (req, res) => {
    try {
      const slug = slugify(String(req.params['slug'] || ''));
      if (!slug) {
        res.status(404).json({ error: 'Estabelecimento não encontrado.' });
        return;
      }
      if (slug === DEMO_SLUG) {
        await ensureDemoTenant();
      }
      const [shop] = await db.select().from(barbershops).where(eq(barbershops.slug, slug)).limit(1);
      if (!shop || (!shop.isPublished && !shop.isDemo)) {
        res.status(404).json({ error: 'Esta página de agendamento não está disponível.' });
        return;
      }
      const [profs, svcs, prods] = await Promise.all([
        db
          .select({
            id: professionals.id,
            barbershopId: professionals.barbershopId,
            name: professionals.name,
            displayName: professionals.displayName,
            specialty: professionals.specialty,
            bio: professionals.bio,
            photoUrl: professionals.photoUrl,
            workHoursJson: professionals.workHoursJson,
            isActive: professionals.isActive,
          })
          .from(professionals)
          .where(and(eq(professionals.barbershopId, shop.id), eq(professionals.isActive, true)))
          .orderBy(professionals.id),
        db
          .select()
          .from(services)
          .where(and(eq(services.barbershopId, shop.id), eq(services.isActive, true)))
          .orderBy(services.id),
        shop.showProducts
          ? db
              .select()
              .from(products)
              .where(
                and(
                  eq(products.barbershopId, shop.id),
                  eq(products.isActive, true),
                  eq(products.showOnPublic, true),
                ),
              )
              .orderBy(products.id)
          : Promise.resolve([]),
      ]);

      const blocked = isSubscriptionBlocked({
        isDemo: shop.isDemo,
        subscriptionStatus: shop.subscriptionStatus as 'active',
        subscriptionExpiresAt: shop.subscriptionExpiresAt.toISOString(),
      });

      res.json({
        barbershop: {
          id: shop.id,
          name: shop.name,
          slug: shop.slug,
          description: shop.description,
          logoUrl: shop.logoUrl,
          coverUrl: shop.coverUrl,
          galleryJson: shop.galleryJson,
          accentColor: shop.accentColor,
          themeStyle: shop.themeStyle,
          phone: shop.phone,
          whatsapp: shop.whatsapp,
          email: shop.email,
          instagram: shop.instagram,
          address: shop.address,
          city: shop.city,
          state: shop.state,
          businessHoursJson: shop.businessHoursJson,
          showProducts: shop.showProducts,
          isDemo: shop.isDemo,
          acceptingBookings: !blocked,
        },
        professionals: profs,
        services: svcs,
        products: prods,
      });
    } catch (err) {
      console.error('Public profile failed:', err);
      res.status(500).json({ error: 'Erro ao carregar página da barbearia.' });
    }
  });

  app.get('/api/public/:slug/availability', async (req, res) => {
    try {
      const slug = slugify(String(req.params['slug'] || ''));
      const date = String(req.query['date'] || '');
      const serviceId = Number(req.query['serviceId']);
      const profRaw = req.query['professionalId'];
      const professionalId = profRaw && profRaw !== 'any' ? Number(profRaw) : null;

      if (!slug || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isInteger(serviceId)) {
        res.status(400).json({ error: 'Parâmetros inválidos.' });
        return;
      }
      const [shop] = await db.select().from(barbershops).where(eq(barbershops.slug, slug)).limit(1);
      if (!shop || (!shop.isPublished && !shop.isDemo)) {
        res.status(404).json({ error: 'Barbearia não encontrada.' });
        return;
      }
      const [svc] = await db
        .select()
        .from(services)
        .where(and(eq(services.id, serviceId), eq(services.barbershopId, shop.id), eq(services.isActive, true)))
        .limit(1);
      if (!svc) {
        res.json({ slots: [] });
        return;
      }
      const [profs, dayAppts] = await Promise.all([
        db
          .select({
            id: professionals.id,
            isActive: professionals.isActive,
            workHoursJson: professionals.workHoursJson,
          })
          .from(professionals)
          .where(and(eq(professionals.barbershopId, shop.id), eq(professionals.isActive, true))),
        db
          .select({
            id: appointments.id,
            professionalId: appointments.professionalId,
            date: appointments.date,
            startMinutes: appointments.startMinutes,
            endMinutes: appointments.endMinutes,
            status: appointments.status,
          })
          .from(appointments)
          .where(and(eq(appointments.barbershopId, shop.id), eq(appointments.date, date))),
      ]);
      const slots = computeAvailableSlots({
        date,
        durationMinutes: svc.durationMinutes,
        businessHours: shop.businessHoursJson,
        professionals: profs,
        existingAppointments: dayAppts.map((a) => ({ ...a, status: a.status as 'pending' })),
        preferredProfessionalId: professionalId,
        timeZone: DEFAULT_TIMEZONE,
        stepMinutes: 15,
      });
      res.json({ slots, timeZone: DEFAULT_TIMEZONE, todayKey: getTodayKeyInZone(DEFAULT_TIMEZONE) });
    } catch (err) {
      console.error('Public availability failed:', err);
      res.status(500).json({ error: 'Erro ao consultar disponibilidade.' });
    }
  });

  app.get('/api/public/:slug/next-available', async (req, res) => {
    try {
      const slug = slugify(String(req.params['slug'] || ''));
      const serviceId = Number(req.query['serviceId']);
      const profRaw = req.query['professionalId'];
      const professionalId = profRaw && profRaw !== 'any' ? Number(profRaw) : null;

      if (!slug || !Number.isInteger(serviceId)) {
        res.status(400).json({ error: 'Parâmetros inválidos.' });
        return;
      }
      const [shop] = await db.select().from(barbershops).where(eq(barbershops.slug, slug)).limit(1);
      if (!shop || (!shop.isPublished && !shop.isDemo)) {
        res.status(404).json({ error: 'Barbearia não encontrada.' });
        return;
      }
      const [svc] = await db
        .select()
        .from(services)
        .where(and(eq(services.id, serviceId), eq(services.barbershopId, shop.id), eq(services.isActive, true)))
        .limit(1);
      if (!svc) {
        res.json({ next: null });
        return;
      }

      const now = new Date();
      const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE, now);
      const [profs, upcomingAppts] = await Promise.all([
        db
          .select({
            id: professionals.id,
            name: professionals.name,
            isActive: professionals.isActive,
            workHoursJson: professionals.workHoursJson,
          })
          .from(professionals)
          .where(and(eq(professionals.barbershopId, shop.id), eq(professionals.isActive, true))),
        db
          .select({
            id: appointments.id,
            professionalId: appointments.professionalId,
            date: appointments.date,
            startMinutes: appointments.startMinutes,
            endMinutes: appointments.endMinutes,
            status: appointments.status,
          })
          .from(appointments)
          .where(and(eq(appointments.barbershopId, shop.id), sql`${appointments.date} >= ${todayKey}`)),
      ]);

      const next = findNextAvailableSlot({
        durationMinutes: svc.durationMinutes,
        businessHours: shop.businessHoursJson,
        professionals: profs,
        existingAppointments: upcomingAppts.map((a) => ({ ...a, status: a.status as 'pending' })),
        preferredProfessionalId: professionalId,
        now,
        timeZone: DEFAULT_TIMEZONE,
        maxDaysAhead: 30,
        stepMinutes: 15,
      });

      res.json({ next, timeZone: DEFAULT_TIMEZONE, todayKey });
    } catch (err) {
      console.error('Public next-available failed:', err);
      res.status(500).json({ error: 'Erro ao buscar próximo horário disponível.' });
    }
  });

  app.post(
    '/api/public/:slug/appointments',
    createRateLimitMiddleware(RATE_LIMIT_POLICIES.publicBooking),
    async (req, res) => {
    try {
      const slug = slugify(String(req.params['slug'] || ''));
      const [shop] = await db.select().from(barbershops).where(eq(barbershops.slug, slug)).limit(1);
      if (!shop || (!shop.isPublished && !shop.isDemo)) {
        res.status(404).json({ error: 'Estabelecimento não encontrado.' });
        return;
      }
      if (
        isSubscriptionBlocked({
          isDemo: shop.isDemo,
          subscriptionStatus: shop.subscriptionStatus as 'active',
          subscriptionExpiresAt: shop.subscriptionExpiresAt.toISOString(),
        })
      ) {
        res.status(403).json({ error: 'Este estabelecimento está temporariamente indisponível para agendamentos.' });
        return;
      }

      const schema = z.object({
        serviceId: z.number().int().positive(),
        professionalId: z.number().int().positive().nullable().default(null),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        startMinutes: z.number().int().min(0).max(1439),
        clientName: z.string().trim().min(2, 'Informe seu nome.').max(120),
        clientWhatsapp: z.string().trim().min(10, 'Informe um WhatsApp válido com DDD.').max(32),
        clientEmail: z.string().trim().email('E-mail inválido.').optional().or(z.literal('')).nullable(),
        notes: z.string().max(400).optional().default(''),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Verifique os dados informados.' });
        return;
      }
      const d = parsed.data;
      const result = await bookAppointmentAtomically({
        shop,
        serviceId: d.serviceId,
        professionalId: d.professionalId,
        date: d.date,
        startMinutes: d.startMinutes,
        clientName: d.clientName,
        clientWhatsapp: d.clientWhatsapp,
        clientEmail: d.clientEmail || null,
        notes: d.notes,
        source: 'public',
        status: 'pending',
        allowPast: false,
      });
      if ('error' in result) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      const a = result.appointment;
      res.status(201).json({
        ticket: {
          code: a.code,
          barbershopName: shop.name,
          barbershopAddress: [shop.address, shop.city, shop.state].filter(Boolean).join(' — '),
          barbershopWhatsapp: shop.whatsapp,
          serviceName: a.serviceNameSnapshot,
          professionalName: a.professionalName,
          date: a.date,
          startMinutes: a.startMinutes,
          endMinutes: a.endMinutes,
          priceCents: a.priceCentsSnapshot,
          clientName: a.clientName,
          status: a.status,
        },
      });
    } catch (err) {
      console.error('Public booking failed:', err);
      res.status(500).json({ error: 'Não foi possível concluir a reserva agora.' });
    }
  });

  app.post('/api/public/support', async (req, res) => {
    try {
      const schema = z.object({
        name: z.string().trim().min(2).max(120),
        email: z.string().trim().email().max(160),
        subject: z.string().trim().min(3).max(160),
        message: z.string().trim().min(10).max(2000),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Preencha todos os campos.' });
        return;
      }
      const [ticket] = await db.insert(supportTickets).values(parsed.data).returning();
      res.status(201).json({ ok: true, id: ticket.id });
    } catch (err) {
      console.error('Support ticket failed:', err);
      res.status(500).json({ error: 'Não foi possível enviar sua mensagem.' });
    }
  });

  // -------------------------------------------------------------------------
  // SUBSCRIPTIONS & MERCADO PAGO (AUD-14 HARDENED)
  // -------------------------------------------------------------------------
  app.post(
    '/api/subscription/checkout',
    requireAuth,
    createRateLimitMiddleware(RATE_LIMIT_POLICIES.checkout),
    async (req: AuthRequest, res) => {
      try {
        const shop = await resolveTenant(req, res, false);
        if (!shop) return;
        if (shop.isSandbox) {
          res.status(403).json({
            error: 'Cobranças reais estão bloqueadas no ambiente Sandbox isolado.',
          });
          return;
        }
        const cfg = getEnvConfig();
        if (cfg.isProduction && cfg.mercadoPago.accessTokenConfigured && !cfg.mercadoPago.webhookSecretConfigured) {
          logStructured({
            level: 'critical',
            category: 'webhook',
            correlationId: req.correlationId,
            route: '/api/subscription/checkout',
            method: 'POST',
            message: 'Checkout bloqueado: MERCADOPAGO_WEBHOOK_SECRET ausente em produção',
            barbershopId: shop.id,
            persist: true,
          });
          res.status(503).json({
            error: 'Configuração de cobrança incompleta no servidor (segredo de webhook ausente).',
          });
          return;
        }

        const schema = z.object({ plan: z.enum(['monthly', 'annual']) });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Plano inválido.' });
          return;
        }
        const plan = parsed.data.plan;
        const amountCents = PLAN_PRICES_CENTS[plan];

        // Prevent duplicate pending charges within 5 minutes for the same plan
        const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000);
        const recent = await db
          .select()
          .from(subscriptionPayments)
          .where(
            and(
              eq(subscriptionPayments.barbershopId, shop.id),
              eq(subscriptionPayments.plan, plan),
              eq(subscriptionPayments.status, 'pending'),
            ),
          )
          .orderBy(desc(subscriptionPayments.createdAt))
          .limit(1);

        if (recent[0] && recent[0].createdAt > fiveMinAgo && recent[0].checkoutUrl) {
          res.json({
            configured: true,
            checkoutUrl: recent[0].checkoutUrl,
            paymentId: recent[0].id,
            status: 'pending',
            reused: true,
          });
          return;
        }

        const idempotencyKey = `ibarbear-${shop.id}-${plan}-${crypto.randomUUID()}`;
        const [payment] = await db
          .insert(subscriptionPayments)
          .values({
            barbershopId: shop.id,
            plan,
            amountCents,
            status: 'pending',
            paymentMethod: 'mercadopago',
            idempotencyKey,
          })
          .returning();

        const mpToken = cfg.mercadoPago.accessToken;
        const appUrl =
          cfg.appUrl ||
          `${req.secure || req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${req.headers['x-forwarded-host'] || req.headers.host}`;

        if (!mpToken) {
          res.json({
            configured: false,
            paymentId: payment.id,
            status: 'pending',
            message:
              'Intenção de cobrança registrada como pendente. Configure MERCADOPAGO_ACCESS_TOKEN e MERCADOPAGO_WEBHOOK_SECRET nos segredos do ambiente para liberar o checkout oficial e a ativação automática via webhook.',
          });
          return;
        }

        const mpResponse = await fetch('https://api.mercadopago.com/checkout/preferences', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${mpToken}`,
            'Content-Type': 'application/json',
            'X-Idempotency-Key': idempotencyKey,
          },
          body: JSON.stringify({
            items: [
              {
                id: `ibarbear-${plan}`,
                title:
                  plan === 'annual'
                    ? 'IBarbear Profissional — Plano Anual'
                    : 'IBarbear Profissional — Plano Mensal',
                quantity: 1,
                currency_id: 'BRL',
                unit_price: amountCents / 100,
              },
            ],
            payer: { email: req.authUser!.email },
            external_reference: String(payment.id),
            notification_url: `${appUrl.replace(/\/$/, '')}/api/webhooks/mercadopago`,
            back_urls: {
              success: `${appUrl.replace(/\/$/, '')}/app?module=assinatura&payment=return`,
              pending: `${appUrl.replace(/\/$/, '')}/app?module=assinatura&payment=pending`,
              failure: `${appUrl.replace(/\/$/, '')}/app?module=assinatura&payment=failure`,
            },
            auto_return: 'approved',
          }),
        });

        const mpData = (await mpResponse.json()) as {
          id?: string;
          init_point?: string;
          sandbox_init_point?: string;
          message?: string;
        };
        if (!mpResponse.ok || (!mpData.init_point && !mpData.sandbox_init_point)) {
          logStructured({
            level: 'error',
            category: 'integration',
            correlationId: req.correlationId,
            route: '/api/subscription/checkout',
            method: 'POST',
            statusCode: 502,
            message: 'Mercado Pago retornou erro ao criar preferência de checkout',
            details: { status: mpResponse.status },
            barbershopId: shop.id,
            persist: true,
          });
          res.status(502).json({ error: 'Não foi possível gerar o checkout no Mercado Pago.' });
          return;
        }

        const checkoutUrl = mpData.init_point || mpData.sandbox_init_point!;
        await db
          .update(subscriptionPayments)
          .set({ mpPreferenceId: mpData.id ?? null, checkoutUrl })
          .where(eq(subscriptionPayments.id, payment.id));

        res.json({
          configured: true,
          paymentId: payment.id,
          checkoutUrl,
          status: 'pending',
        });
      } catch (err) {
        logStructured({
          level: 'error',
          category: 'integration',
          correlationId: req.correlationId,
          route: '/api/subscription/checkout',
          method: 'POST',
          message: `Erro no checkout: ${err instanceof Error ? err.message : 'erro desconhecido'}`,
          persist: true,
        });
        res.status(500).json({ error: 'Erro ao iniciar assinatura.' });
      }
    },
  );

  app.post('/api/webhooks/mercadopago', async (req: CorrelatedRequest, res) => {
    try {
      const cfg = getEnvConfig();
      const mpToken = cfg.mercadoPago.accessToken;
      const webhookSecret = cfg.mercadoPago.webhookSecret;

      const dataId = String(
        (req.body as { data?: { id?: string } })?.data?.id || req.query['data.id'] || '',
      ).trim();

      // Fail closed in production if webhook secret is absent
      if (cfg.isProduction && !webhookSecret) {
        logStructured({
          level: 'critical',
          category: 'webhook',
          correlationId: req.correlationId,
          route: '/api/webhooks/mercadopago',
          method: 'POST',
          statusCode: 503,
          message: 'Webhook Mercado Pago bloqueado em produção: MERCADOPAGO_WEBHOOK_SECRET ausente',
          persist: true,
        });
        res.status(503).json({ error: 'Webhook signature secret not configured.' });
        return;
      }

      if (webhookSecret) {
        const sigCheck = verifyMercadoPagoSignature({
          signatureHeader: String(req.headers['x-signature'] || ''),
          requestId: String(req.headers['x-request-id'] || ''),
          dataId,
          webhookSecret,
          toleranceSeconds: cfg.mercadoPago.webhookToleranceSeconds,
        });
        if (!sigCheck.valid) {
          logStructured({
            level: 'warn',
            category: 'webhook',
            correlationId: req.correlationId,
            route: '/api/webhooks/mercadopago',
            method: 'POST',
            statusCode: 401,
            message: `Assinatura do webhook Mercado Pago rejeitada (${sigCheck.reason})`,
            details: { reason: sigCheck.reason, dataId },
            persist: true,
          });
          res.status(401).json({ error: 'Assinatura do webhook inválida ou expirada.' });
          return;
        }
      }

      if (!mpToken || !/^\d+$/.test(dataId)) {
        res.status(200).json({ received: true, processed: false });
        return;
      }

      // Fetch authoritative status directly from Mercado Pago
      const mpRes = await fetch(`https://api.mercadopago.com/v1/payments/${dataId}`, {
        headers: { Authorization: `Bearer ${mpToken}` },
      });
      if (!mpRes.ok) {
        logStructured({
          level: 'warn',
          category: 'webhook',
          correlationId: req.correlationId,
          route: '/api/webhooks/mercadopago',
          message: `Consulta ao pagamento ${dataId} no Mercado Pago falhou (HTTP ${mpRes.status})`,
          persist: true,
        });
        res.status(200).json({ received: true, processed: false });
        return;
      }

      const mpPayment = (await mpRes.json()) as {
        id: number;
        status: string;
        currency_id?: string;
        collector_id?: number | string;
        payment_type_id?: string;
        external_reference?: string;
        transaction_amount?: number;
      };

      const localId = Number(mpPayment.external_reference);
      if (!Number.isInteger(localId) || localId <= 0) {
        res.status(200).json({ received: true, processed: false });
        return;
      }

      await db.transaction(async (tx) => {
        const [record] = await tx
          .select()
          .from(subscriptionPayments)
          .where(eq(subscriptionPayments.id, localId))
          .for('update')
          .limit(1);
        if (!record) return;

        const match = validateMercadoPagoPaymentMatch({
          paymentStatus: mpPayment.status,
          currencyId: mpPayment.currency_id,
          transactionAmount: mpPayment.transaction_amount,
          collectorId: mpPayment.collector_id,
          expectedAmountCents: record.amountCents,
          expectedCurrency: 'BRL',
          expectedCollectorId: cfg.mercadoPago.collectorId || undefined,
          currentLocalStatus: record.status,
        });

        if (!match.allowed) {
          if (match.reason !== 'already_approved_idempotent') {
            logStructured({
              level: 'critical',
              category: 'webhook',
              correlationId: req.correlationId,
              route: '/api/webhooks/mercadopago',
              message: `Divergência detectada em pagamento Mercado Pago #${mpPayment.id}: ${match.reason}`,
              details: { paymentId: record.id, mpPaymentId: String(mpPayment.id), reason: match.reason },
              barbershopId: record.barbershopId,
              persist: true,
            });
          }
          return;
        }

        const now = new Date();
        const durationDays = record.plan === 'annual' ? 365 : 30;

        if (match.nextStatus === 'approved') {
          const [shop] = await tx
            .select()
            .from(barbershops)
            .where(eq(barbershops.id, record.barbershopId))
            .for('update')
            .limit(1);
          if (!shop) return;

          const baseStart =
            shop.subscriptionExpiresAt.getTime() > now.getTime()
              ? shop.subscriptionExpiresAt
              : now;
          const periodEnd = new Date(baseStart.getTime() + durationDays * 86400000);

          await tx
            .update(subscriptionPayments)
            .set({
              status: 'approved',
              mpPaymentId: String(mpPayment.id),
              paymentMethod: mpPayment.payment_type_id || 'mercadopago',
              paidAt: now,
              periodStart: baseStart,
              periodEnd,
            })
            .where(eq(subscriptionPayments.id, record.id));

          await tx
            .update(barbershops)
            .set({
              plan: record.plan,
              subscriptionStatus: 'active',
              subscriptionExpiresAt: periodEnd,
              updatedAt: now,
            })
            .where(eq(barbershops.id, shop.id));

          await tx.insert(auditLogs).values({
            barbershopId: shop.id,
            actorName: 'Webhook Mercado Pago',
            actorRole: 'system',
            module: 'assinatura',
            action: 'subscription.webhook_approved',
            entityType: 'subscription_payment',
            entityId: String(record.id),
            afterJson: {
              mpPaymentId: String(mpPayment.id),
              plan: record.plan,
              amountCents: record.amountCents,
              periodEnd: periodEnd.toISOString(),
            },
          });
        } else {
          await tx
            .update(subscriptionPayments)
            .set({
              status: match.nextStatus,
              mpPaymentId: String(mpPayment.id),
            })
            .where(eq(subscriptionPayments.id, record.id));
        }
      });

      res.status(200).json({ received: true, processed: true });
    } catch (err) {
      logStructured({
        level: 'error',
        category: 'webhook',
        correlationId: req.correlationId,
        route: '/api/webhooks/mercadopago',
        method: 'POST',
        message: `Erro ao processar webhook Mercado Pago: ${err instanceof Error ? err.message : 'erro desconhecido'}`,
        persist: true,
      });
      res.status(500).json({ error: 'Webhook processing error.' });
    }
  });

  app.get('/api/superadmin/overview', requireSuperadmin, async (_req, res) => {
    try {
      await ensureDemoTenant();
      const [shops, allUsers, apptAgg, profAgg, tickets, logs] = await Promise.all([
        db.select().from(barbershops).orderBy(desc(barbershops.createdAt)),
        db
          .select({ id: users.id, name: users.name, email: users.email })
          .from(users),
        db
          .select({
            barbershopId: appointments.barbershopId,
            total: sql<number>`count(*)::int`,
            completedRev: sql<number>`coalesce(sum(case when ${appointments.status} = 'completed' then ${appointments.priceCentsSnapshot} else 0 end), 0)::int`,
          })
          .from(appointments)
          .groupBy(appointments.barbershopId),
        db
          .select({
            barbershopId: professionals.barbershopId,
            total: sql<number>`count(*)::int`,
          })
          .from(professionals)
          .groupBy(professionals.barbershopId),
        db.select().from(supportTickets).orderBy(desc(supportTickets.createdAt)).limit(25),
        db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(30),
      ]);

      const userMap = new Map(allUsers.map((u) => [u.id, u]));
      const apptMap = new Map(apptAgg.map((a) => [a.barbershopId, a]));
      const profMap = new Map(profAgg.map((p) => [p.barbershopId, p.total]));

      const rows = shops.map((s) => {
        const owner = userMap.get(s.ownerId);
        const agg = apptMap.get(s.id);
        return {
          id: s.id,
          name: s.name,
          slug: s.slug,
          ownerName: owner?.name ?? 'Proprietário',
          ownerEmail: owner?.email ?? '',
          city: s.city,
          state: s.state,
          plan: s.plan,
          subscriptionStatus: s.subscriptionStatus,
          subscriptionExpiresAt: s.subscriptionExpiresAt.toISOString(),
          createdAt: s.createdAt.toISOString(),
          isDemo: s.isDemo,
          isPublished: s.isPublished,
          appointmentCount: agg?.total ?? 0,
          professionalCount: profMap.get(s.id) ?? 0,
          completedRevenueCents: agg?.completedRev ?? 0,
        };
      });

      res.json({
        barbershops: rows,
        supportTickets: tickets.map((t) => ({ ...t, createdAt: t.createdAt.toISOString() })),
        auditLogs: logs.map((l) => ({ ...l, createdAt: l.createdAt.toISOString() })),
      });
    } catch (err) {
      console.error('Superadmin overview failed:', err);
      res.status(500).json({ error: 'Erro ao carregar indicadores globais.' });
    }
  });

  app.get('/api/superadmin/barbershops/:id', requireSuperadmin, async (req, res) => {
    try {
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID inválido.' });
        return;
      }
      const [shop] = await db.select().from(barbershops).where(eq(barbershops.id, id)).limit(1);
      if (!shop) {
        res.status(404).json({ error: 'Barbearia não encontrada.' });
        return;
      }
      const [owner] = await db
        .select({ name: users.name, email: users.email, emailVerified: users.emailVerified })
        .from(users)
        .where(eq(users.id, shop.ownerId))
        .limit(1);
      const payments = await db
        .select()
        .from(subscriptionPayments)
        .where(eq(subscriptionPayments.barbershopId, shop.id))
        .orderBy(desc(subscriptionPayments.createdAt))
        .limit(12);
      res.json({
        barbershop: {
          ...shop,
          subscriptionExpiresAt: shop.subscriptionExpiresAt.toISOString(),
          createdAt: shop.createdAt.toISOString(),
        },
        owner,
        payments: payments.map((p) => ({
          id: p.id,
          plan: p.plan,
          amountCents: p.amountCents,
          status: p.status,
          paymentMethod: p.paymentMethod,
          createdAt: p.createdAt.toISOString(),
          paidAt: p.paidAt ? p.paidAt.toISOString() : null,
        })),
      });
    } catch (err) {
      console.error('Superadmin detail failed:', err);
      res.status(500).json({ error: 'Erro ao consultar estabelecimento.' });
    }
  });

  app.patch('/api/superadmin/barbershops/:id', requireSuperadmin, async (req: AuthRequest, res) => {
    try {
      const id = Number(req.params['id']);
      const schema = z.object({
        subscriptionStatus: z
          .enum(['active', 'trialing', 'pending', 'past_due', 'expired', 'canceled'])
          .optional(),
        plan: z.enum(['trial', 'monthly', 'annual']).optional(),
        isPublished: z.boolean().optional(),
        extendDays: z.number().int().min(1).max(365).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success || !Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Dados inválidos.' });
        return;
      }
      const [shop] = await db.select().from(barbershops).where(eq(barbershops.id, id)).limit(1);
      if (!shop) {
        res.status(404).json({ error: 'Barbearia não encontrada.' });
        return;
      }
      const d = parsed.data;
      const nextExpires = d.extendDays
        ? new Date(
            Math.max(Date.now(), shop.subscriptionExpiresAt.getTime()) + d.extendDays * 86400000,
          )
        : shop.subscriptionExpiresAt;

      const [updated] = await db
        .update(barbershops)
        .set({
          subscriptionStatus: d.subscriptionStatus ?? shop.subscriptionStatus,
          plan: d.plan ?? shop.plan,
          isPublished: d.isPublished ?? shop.isPublished,
          subscriptionExpiresAt: nextExpires,
          updatedAt: new Date(),
        })
        .where(eq(barbershops.id, id))
        .returning();

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id ?? null,
        action: 'superadmin_updated_tenant',
        entityType: 'barbershop',
        entityId: shop.id,
        details: d,
      });

      res.json({
        ...updated,
        subscriptionExpiresAt: updated.subscriptionExpiresAt.toISOString(),
        createdAt: updated.createdAt.toISOString(),
      });
    } catch (err) {
      console.error('Superadmin update failed:', err);
      res.status(500).json({ error: 'Erro ao atualizar estabelecimento.' });
    }
  });

  // -------------------------------------------------------------------------
  // SECURE STORAGE SERVING (IBARBEAR 4.0 FIREBASE EDITION — OFFLOADED IMAGES)
  // -------------------------------------------------------------------------
  app.get('/api/storage/public/:shopSeg/:folder/:file', async (req, res) => {
    const { shopSeg, folder, file } = req.params;
    const allowedFolders = new Set(['logos', 'covers', 'products', 'professionals']);
    if (!/^shop_\d+$/.test(shopSeg) || !allowedFolders.has(folder) || !/^[a-zA-Z0-9._-]+$/.test(file)) {
      res.status(400).json({ error: 'Caminho de arquivo inválido.' });
      return;
    }
    const buf = await resolveStorageProvider().readObject(`${shopSeg}/${folder}/${file}`);
    if (!buf) {
      res.status(404).json({ error: 'Arquivo não encontrado.' });
      return;
    }
    const ext = path.extname(file).toLowerCase();
    const mime =
      ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : ext === '.svg' ? 'image/svg+xml' : 'image/jpeg';
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(buf);
  });

  app.get('/api/storage/private/:shopSeg/:folder/:file', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res);
      if (!shop) return;
      const { shopSeg, folder, file } = req.params;
      if (shopSeg !== `shop_${shop.id}` || !/^(clients|cut_photos)$/.test(folder) || !/^[a-zA-Z0-9._-]+$/.test(file)) {
        res.status(403).json({ error: 'Acesso negado ao arquivo privado.' });
        return;
      }
      const buf = await resolveStorageProvider().readObject(`${shopSeg}/${folder}/${file}`);
      if (!buf) {
        res.status(404).json({ error: 'Arquivo não encontrado.' });
        return;
      }
      const ext = path.extname(file).toLowerCase();
      const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
      res.setHeader('Content-Type', mime);
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(buf);
    } catch {
      if (!res.headersSent) {
        res.status(403).json({ error: 'Acesso negado.' });
      }
    }
  });

  // -------------------------------------------------------------------------
  // FINANCIAL ERP ROUTES (IBARBEAR 3.1 / 3.2)
  // -------------------------------------------------------------------------
  registerFinanceRoutes(app, { requireAuth, resolveTenant, recordAudit });
  registerStudio32Routes(app, { requireAuth, resolveTenant, recordAudit, loadWorkspace });

  // -------------------------------------------------------------------------
  // VITE / STATIC SPA SERVING
  // -------------------------------------------------------------------------
  if (attachVite) {
    if (IS_PROD) {
      const distDir = path.resolve(process.cwd(), 'dist');
      app.use(express.static(distDir, { index: false }));
      app.get(/^(?!\/api\/).*/, (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    } else {
      const vite = await createViteServer({
        server: { middlewareMode: true, hmr: false, ws: false },
        appType: 'custom',
        plugins: [
          {
            name: 'korte-disable-vite-client-ws',
            enforce: 'post',
            transform(code, id) {
              const cleanId = id.split('?')[0].replace(/\\/g, '/');
              if (!cleanId.endsWith('/vite/dist/client/client.mjs')) return;
              const next = code.replace(
                /const transport = normalizeModuleRunnerTransport\(\(\(\) => \{[\s\S]*?\}\)\(\)\);/,
                'const transport = normalizeModuleRunnerTransport({ async connect() {}, async disconnect() {}, send() {} });',
              );
              if (next !== code) {
                return { code: next, map: null };
              }
            },
          },
        ],
      });
      app.use(vite.middlewares);
      app.use(/^(?!\/api\/).*/, async (req, res, next) => {
        try {
          const url = req.originalUrl;
          const template = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf-8');
          const html = await vite.transformIndexHtml(url, template);
          res.status(200).set({ 'Content-Type': 'text/html' }).end(html);
        } catch (e) {
          vite.ssrFixStacktrace(e as Error);
          next(e);
        }
      });
    }
  }

  if (shouldListen) {
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`${startupCfg.appDisplayVersion} listening on http://0.0.0.0:${PORT} (${startupCfg.appEnv})`);
    });
  }

  return app;
}

const isEntryPoint =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntryPoint) {
  createApp().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
