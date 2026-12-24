import { asc, eq, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  adminAccounts,
  appointments,
  auditLogs,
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
  teamMembers,
  users,
} from '../../db/schema.ts';
import { hashUniqueKey, stripUndefinedFields } from '../adapters/firestoreAdapters.ts';
import type { FirestoreDriver } from '../providers/firestore/client.ts';
import { resolveStorageProvider, sanitizeOrOffloadImageUrl, type StorageProvider } from '../storage/storageProvider.ts';
import { assertNonProductionFirestoreTarget } from '../validators/databaseValidators.ts';

export const SENSITIVE_EXCLUDED_FIELDS = [
  'users.passwordHash',
  'users.verificationToken',
  'users.resetToken',
  'users.resetTokenExpiresAt',
  'adminAccounts.passwordHash',
  'adminAccounts.mfaSecretEnc',
  'adminAccounts.mfaRecoveryHashesJson',
  'userSessions (toda a tabela — reautenticação exigida)',
  'authTokens (toda a tabela — tokens descartáveis)',
  'rateLimitBuckets (estado efêmero)',
  'clientCutPhotos.imageData (descarregado para StorageProvider)',
] as const;

export const ALL_33_POSTGRES_TABLES = [
  'users',
  'barbershops',
  'professionals',
  'team_members',
  'clients',
  'services',
  'products',
  'stock_movements',
  'appointments',
  'cash_registers',
  'cash_movements',
  'orders',
  'order_items',
  'order_payments',
  'expense_categories',
  'financial_entries',
  'commission_rules',
  'commission_payouts',
  'financial_goals',
  'gift_cards',
  'client_cut_photos',
  'client_activity_notes',
  'subscription_payments',
  'support_tickets',
  'audit_logs',
  'integrity_reports',
  'client_error_logs',
  'platform_config',
  'admin_accounts',
  'user_sessions',
  'auth_tokens',
  'rate_limit_buckets',
  'system_logs',
] as const;

export interface PostgresDatasetAnalysis {
  analyzedAt: string;
  tableCounts: Record<string, number>;
  totalRows: number;
  barbershopIds: number[];
  sandboxShopIds: number[];
  orphanChecks: {
    appointmentsWithoutShop: number;
    ordersWithoutShop: number;
    clientsWithoutShop: number;
    cutPhotosWithBase64: number;
    cutPhotosBytesApprox: number;
  };
  estimatedFirestoreWrites: number;
  estimatedFirestoreBytes: number;
  sparkDailyWriteLimit: number;
  sparkStorageLimitBytes: number;
  excludedSensitiveFields: readonly string[];
}

export async function analyzePostgresDataset(
  targetShopId?: number,
): Promise<PostgresDatasetAnalysis> {
  const counts: Record<string, number> = {};
  for (const tbl of ALL_33_POSTGRES_TABLES) {
    try {
      const res = await db.execute<{ cnt: number }>(
        sql.raw(`SELECT count(*)::int AS cnt FROM "${tbl}"`),
      );
      counts[tbl] = Number(res.rows[0]?.cnt ?? 0);
    } catch {
      counts[tbl] = 0;
    }
  }

  const shops = targetShopId
    ? await db.select().from(barbershops).where(eq(barbershops.id, targetShopId))
    : await db.select().from(barbershops).orderBy(asc(barbershops.id));

  const orphanApptsRes = await db.execute<{ cnt: number }>(
    sql`SELECT count(*)::int AS cnt FROM appointments a LEFT JOIN barbershops b ON b.id = a.barbershop_id WHERE b.id IS NULL`,
  );
  const orphanOrdersRes = await db.execute<{ cnt: number }>(
    sql`SELECT count(*)::int AS cnt FROM orders o LEFT JOIN barbershops b ON b.id = o.barbershop_id WHERE b.id IS NULL`,
  );
  const orphanClientsRes = await db.execute<{ cnt: number }>(
    sql`SELECT count(*)::int AS cnt FROM clients c LEFT JOIN barbershops b ON b.id = c.barbershop_id WHERE b.id IS NULL`,
  );
  const cutPhotoStatsRes = await db.execute<{ cnt: number; bytes: number }>(
    sql`SELECT count(*)::int AS cnt, COALESCE(sum(length(image_data)), 0)::bigint AS bytes FROM client_cut_photos WHERE image_data IS NOT NULL`,
  );

  // Exclude transient sessions/tokens/rate_limit_buckets/system_logs from default Firestore copy
  const excludedCount =
    (counts['user_sessions'] || 0) +
    (counts['auth_tokens'] || 0) +
    (counts['rate_limit_buckets'] || 0) +
    (counts['system_logs'] || 0);
  // order_items and order_payments are embedded into orders (+ payments mirror), plus uniqueConstraints
  const totalMigratedDocs = Math.max(
    0,
    Object.values(counts).reduce((a, b) => a + b, 0) - excludedCount - (counts['order_items'] || 0),
  );
  const estimatedUniqueDocs =
    (counts['users'] || 0) * 2 +
    (counts['barbershops'] || 0) +
    (counts['orders'] || 0) +
    (counts['clients'] || 0);
  const estimatedWrites = totalMigratedDocs + estimatedUniqueDocs + 10;
  const estimatedBytes = totalMigratedDocs * 950; // ~950 bytes average structured doc without Base64

  return {
    analyzedAt: new Date().toISOString(),
    tableCounts: counts,
    totalRows: Object.values(counts).reduce((a, b) => a + b, 0),
    barbershopIds: shops.map((s) => s.id),
    sandboxShopIds: shops.filter((s) => s.isSandbox).map((s) => s.id),
    orphanChecks: {
      appointmentsWithoutShop: Number(orphanApptsRes.rows[0]?.cnt ?? 0),
      ordersWithoutShop: Number(orphanOrdersRes.rows[0]?.cnt ?? 0),
      clientsWithoutShop: Number(orphanClientsRes.rows[0]?.cnt ?? 0),
      cutPhotosWithBase64: Number(cutPhotoStatsRes.rows[0]?.cnt ?? 0),
      cutPhotosBytesApprox: Number(cutPhotoStatsRes.rows[0]?.bytes ?? 0),
    },
    estimatedFirestoreWrites: estimatedWrites,
    estimatedFirestoreBytes: estimatedBytes,
    sparkDailyWriteLimit: 20_000,
    sparkStorageLimitBytes: 1_073_741_824,
    excludedSensitiveFields: SENSITIVE_EXCLUDED_FIELDS,
  };
}

export interface MigrationExecutionReport {
  mode: 'dry-run' | 'execute';
  startedAt: string;
  finishedAt: string;
  barbershopFilter: number | null;
  documentsPrepared: number;
  documentsWritten: number;
  offloadedImages: number;
  skippedSensitiveCollections: string[];
  perCollectionCounts: Record<string, number>;
  errors: string[];
}

export async function migratePostgresToFirestore(options: {
  driver: FirestoreDriver;
  dryRun: boolean;
  barbershopId?: number;
  batchSize?: number;
  storage?: StorageProvider;
}): Promise<MigrationExecutionReport> {
  assertNonProductionFirestoreTarget();

  const startedAt = new Date().toISOString();
  const batchSize = Math.min(400, Math.max(50, options.batchSize ?? 250));
  const storage = options.storage ?? resolveStorageProvider();
  const perCollectionCounts: Record<string, number> = {};
  const errors: string[] = [];
  let documentsPrepared = 0;
  let documentsWritten = 0;
  let offloadedImages = 0;

  const stagedWrites: Array<{ path: string; data: Record<string, unknown> }> = [];
  const bump = (col: string, n = 1) => {
    perCollectionCounts[col] = (perCollectionCounts[col] ?? 0) + n;
    documentsPrepared += n;
  };

  // 1. Users (excluding passwordHash & ephemeral reset/verification tokens)
  const allUsers = await db.select().from(users).orderBy(asc(users.id));
  for (const u of allUsers) {
    const p = `users/${u.id}`;
    stagedWrites.push({
      path: p,
      data: stripUndefinedFields({
        id: u.id,
        legacyId: u.id,
        uid: u.uid,
        email: u.email.toLowerCase(),
        name: u.name,
        passwordHash: null, // Excluded for zero secret leakage
        emailVerified: u.emailVerified,
        role: u.role,
        avatarUrl: await sanitizeOrOffloadImageUrl({
          barbershopId: 0,
          folder: 'clients',
          entityId: `user_${u.id}`,
          urlOrDataUri: u.avatarUrl,
          storage,
        }),
        tokenVersion: u.tokenVersion,
        failedLoginAttempts: 0,
        lockedUntil: null,
        passwordChangedAt: u.passwordChangedAt ?? null,
        createdAt: u.createdAt,
      }),
    });
    stagedWrites.push({
      path: `uniqueConstraints/${hashUniqueKey('user_email', u.email.toLowerCase())}`,
      data: { scope: 'user_email', targetPath: p, createdAt: u.createdAt },
    });
    stagedWrites.push({
      path: `uniqueConstraints/${hashUniqueKey('user_uid', u.uid)}`,
      data: { scope: 'user_uid', targetPath: p, createdAt: u.createdAt },
    });
    bump('users', 1);
  }

  // 2. Platform Admins (excluding passwordHash & mfaSecretEnc & recovery hashes)
  const admins = await db.select().from(adminAccounts).orderBy(asc(adminAccounts.id));
  for (const a of admins) {
    stagedWrites.push({
      path: `platformAdmins/${a.id}`,
      data: {
        id: a.id,
        legacyId: a.id,
        email: a.email.toLowerCase(),
        name: a.name,
        role: a.role,
        mfaEnabled: a.mfaEnabled,
        tokenVersion: a.tokenVersion,
        isActive: a.isActive,
        lastLoginAt: a.lastLoginAt ?? null,
        createdAt: a.createdAt,
        updatedAt: a.updatedAt,
      },
    });
    bump('platformAdmins', 1);
  }

  // 3. Platform Settings (excluding password hashes)
  const configs = await db.select().from(platformConfig).orderBy(asc(platformConfig.id));
  for (const c of configs) {
    if (c.key.includes('hash') || c.key.includes('secret')) continue;
    stagedWrites.push({
      path: `platformSettings/${c.key}`,
      data: { id: c.id, key: c.key, value: c.value, updatedAt: c.updatedAt },
    });
    bump('platformSettings', 1);
  }

  // 4. Support tickets & client error logs
  const tickets = await db.select().from(supportTickets).orderBy(asc(supportTickets.id));
  for (const t of tickets) {
    stagedWrites.push({
      path: `supportTickets/${t.id}`,
      data: { ...t, legacyId: t.id },
    });
    bump('supportTickets', 1);
  }

  const cErrors = await db.select().from(clientErrorLogs).orderBy(asc(clientErrorLogs.id));
  for (const ce of cErrors) {
    stagedWrites.push({
      path: `clientErrorLogs/${ce.id}`,
      data: { ...ce, legacyId: ce.id },
    });
    bump('clientErrorLogs', 1);
  }

  // 5. Barbershops & all tenant subcollections
  const shops = options.barbershopId
    ? await db.select().from(barbershops).where(eq(barbershops.id, options.barbershopId))
    : await db.select().from(barbershops).orderBy(asc(barbershops.id));

  const seqMax: Record<string, number> = {
    users: allUsers.reduce((m, u) => Math.max(m, u.id), 0),
    barbershops: shops.reduce((m, s) => Math.max(m, s.id), 0),
    adminAccounts: admins.reduce((m, a) => Math.max(m, a.id), 0),
    teamMembers: 0,
    professionals: 0,
    clients: 0,
    services: 0,
    products: 0,
    stockMovements: 0,
    appointments: 0,
    cashRegisters: 0,
    cashMovements: 0,
    orders: 0,
    orderItems: 0,
    orderPayments: 0,
    expenseCategories: 0,
    financialEntries: 0,
    commissionRules: 0,
    commissionPayouts: 0,
    goals: 0,
    giftCards: 0,
    subscriptionPayments: 0,
    auditLogs: 0,
    integrityReports: 0,
    outboxEvents: 0,
  };

  for (const shop of shops) {
    const logoUrl = await sanitizeOrOffloadImageUrl({
      barbershopId: shop.id,
      folder: 'logos',
      entityId: shop.id,
      urlOrDataUri: shop.logoUrl,
      storage,
    });
    if (shop.logoUrl?.startsWith('data:image/')) offloadedImages++;

    const coverUrl = await sanitizeOrOffloadImageUrl({
      barbershopId: shop.id,
      folder: 'covers',
      entityId: shop.id,
      urlOrDataUri: shop.coverUrl,
      storage,
    });
    if (shop.coverUrl?.startsWith('data:image/')) offloadedImages++;

    const shopPath = `barbershops/${shop.id}`;
    stagedWrites.push({
      path: shopPath,
      data: stripUndefinedFields({
        ...shop,
        legacyId: shop.id,
        logoUrl,
        coverUrl,
        timezone: 'America/Sao_Paulo',
        mpPreapprovalId: shop.mpPreapprovalId ?? null,
      }),
    });
    stagedWrites.push({
      path: `uniqueConstraints/${hashUniqueKey('barbershop_slug', shop.slug)}`,
      data: { scope: 'barbershop_slug', targetPath: shopPath, createdAt: shop.createdAt },
    });
    bump('barbershops', 1);

    const [
      tMembers,
      profs,
      shopClients,
      shopServices,
      shopProducts,
      shopStockMovs,
      shopAppts,
      shopCashRegs,
      shopCashMovs,
      shopOrders,
      shopOrderItems,
      shopOrderPays,
      shopExpCats,
      shopFinEntries,
      shopCommRules,
      shopCommPayouts,
      shopGoals,
      shopGiftCards,
      shopCutPhotos,
      shopNotes,
      shopSubPays,
      shopAudits,
      shopIntegrity,
    ] = await Promise.all([
      db.select().from(teamMembers).where(eq(teamMembers.barbershopId, shop.id)),
      db.select().from(professionals).where(eq(professionals.barbershopId, shop.id)),
      db.select().from(clients).where(eq(clients.barbershopId, shop.id)),
      db.select().from(services).where(eq(services.barbershopId, shop.id)),
      db.select().from(products).where(eq(products.barbershopId, shop.id)),
      db.select().from(stockMovements).where(eq(stockMovements.barbershopId, shop.id)),
      db.select().from(appointments).where(eq(appointments.barbershopId, shop.id)),
      db.select().from(cashRegisters).where(eq(cashRegisters.barbershopId, shop.id)),
      db.select().from(cashMovements).where(eq(cashMovements.barbershopId, shop.id)),
      db.select().from(orders).where(eq(orders.barbershopId, shop.id)),
      db.select().from(orderItems).where(eq(orderItems.barbershopId, shop.id)),
      db.select().from(orderPayments).where(eq(orderPayments.barbershopId, shop.id)),
      db.select().from(expenseCategories).where(eq(expenseCategories.barbershopId, shop.id)),
      db.select().from(financialEntries).where(eq(financialEntries.barbershopId, shop.id)),
      db.select().from(commissionRules).where(eq(commissionRules.barbershopId, shop.id)),
      db.select().from(commissionPayouts).where(eq(commissionPayouts.barbershopId, shop.id)),
      db.select().from(financialGoals).where(eq(financialGoals.barbershopId, shop.id)),
      db.select().from(giftCards).where(eq(giftCards.barbershopId, shop.id)),
      db.select().from(clientCutPhotos).where(eq(clientCutPhotos.barbershopId, shop.id)),
      db.select().from(clientActivityNotes).where(eq(clientActivityNotes.barbershopId, shop.id)),
      db.select().from(subscriptionPayments).where(eq(subscriptionPayments.barbershopId, shop.id)),
      db.select().from(auditLogs).where(eq(auditLogs.barbershopId, shop.id)),
      db.select().from(integrityReports).where(eq(integrityReports.barbershopId, shop.id)),
    ]);

    for (const tm of tMembers) {
      seqMax['teamMembers'] = Math.max(seqMax['teamMembers'], tm.id);
      stagedWrites.push({ path: `${shopPath}/teamMembers/${tm.id}`, data: { ...tm, legacyId: tm.id } });
      bump('teamMembers');
    }

    for (const p of profs) {
      seqMax['professionals'] = Math.max(seqMax['professionals'], p.id);
      const photoUrl = await sanitizeOrOffloadImageUrl({
        barbershopId: shop.id,
        folder: 'professionals',
        entityId: p.id,
        urlOrDataUri: p.photoUrl,
        storage,
      });
      if (p.photoUrl?.startsWith('data:image/')) offloadedImages++;
      stagedWrites.push({
        path: `${shopPath}/professionals/${p.id}`,
        data: stripUndefinedFields({ ...p, legacyId: p.id, photoUrl }),
      });
      bump('professionals');
    }

    for (const c of shopClients) {
      seqMax['clients'] = Math.max(seqMax['clients'], c.id);
      const photoUrl = await sanitizeOrOffloadImageUrl({
        barbershopId: shop.id,
        folder: 'clients',
        entityId: c.id,
        urlOrDataUri: c.photoUrl,
        storage,
      });
      if (c.photoUrl?.startsWith('data:image/')) offloadedImages++;
      const cPath = `${shopPath}/clients/${c.id}`;
      stagedWrites.push({
        path: cPath,
        data: stripUndefinedFields({ ...c, legacyId: c.id, photoUrl }),
      });
      if (c.normalizedPhone) {
        stagedWrites.push({
          path: `uniqueConstraints/${hashUniqueKey(`client_phone:${shop.id}`, c.normalizedPhone)}`,
          data: { scope: `client_phone:${shop.id}`, targetPath: cPath, createdAt: c.createdAt },
        });
      }
      bump('clients');
    }

    for (const s of shopServices) {
      seqMax['services'] = Math.max(seqMax['services'], s.id);
      stagedWrites.push({ path: `${shopPath}/services/${s.id}`, data: { ...s, legacyId: s.id } });
      bump('services');
    }

    for (const pr of shopProducts) {
      seqMax['products'] = Math.max(seqMax['products'], pr.id);
      const photoUrl = await sanitizeOrOffloadImageUrl({
        barbershopId: shop.id,
        folder: 'products',
        entityId: pr.id,
        urlOrDataUri: pr.photoUrl,
        storage,
      });
      if (pr.photoUrl?.startsWith('data:image/')) offloadedImages++;
      stagedWrites.push({
        path: `${shopPath}/products/${pr.id}`,
        data: stripUndefinedFields({ ...pr, legacyId: pr.id, photoUrl }),
      });
      bump('products');
    }

    for (const sm of shopStockMovs) {
      seqMax['stockMovements'] = Math.max(seqMax['stockMovements'], sm.id);
      stagedWrites.push({
        path: `${shopPath}/stockMovements/${sm.id}`,
        data: { ...sm, legacyId: sm.id },
      });
      bump('stockMovements');
    }

    // Build slotReservations map alongside appointments
    const slotGroups = new Map<
      string,
      Array<{ appointmentId: number; startMinutes: number; endMinutes: number }>
    >();
    const activeStatuses = new Set(['pending', 'confirmed', 'in_progress', 'awaiting_payment']);
    for (const a of shopAppts) {
      seqMax['appointments'] = Math.max(seqMax['appointments'], a.id);
      stagedWrites.push({ path: `${shopPath}/appointments/${a.id}`, data: { ...a, legacyId: a.id } });
      bump('appointments');
      if (activeStatuses.has(a.status)) {
        const key = `${a.professionalId}_${a.date}`;
        const list = slotGroups.get(key) ?? [];
        list.push({ appointmentId: a.id, startMinutes: a.startMinutes, endMinutes: a.endMinutes });
        slotGroups.set(key, list);
      }
    }
    for (const [key, slots] of slotGroups.entries()) {
      const [profIdStr, dateStr] = key.split('_');
      stagedWrites.push({
        path: `${shopPath}/slotReservations/${key}`,
        data: {
          barbershopId: shop.id,
          professionalId: Number(profIdStr),
          date: dateStr,
          slots,
          updatedAt: new Date(),
        },
      });
    }

    for (const cr of shopCashRegs) {
      seqMax['cashRegisters'] = Math.max(seqMax['cashRegisters'], cr.id);
      stagedWrites.push({
        path: `${shopPath}/cashRegisters/${cr.id}`,
        data: { ...cr, legacyId: cr.id },
      });
      if (cr.status === 'open') {
        stagedWrites.push({
          path: `${shopPath}/settings/activeCashRegister`,
          data: { cashRegisterId: cr.id, code: cr.code, openedAt: cr.openedAt },
        });
      }
      bump('cashRegisters');
    }

    for (const cm of shopCashMovs) {
      seqMax['cashMovements'] = Math.max(seqMax['cashMovements'], cm.id);
      stagedWrites.push({
        path: `${shopPath}/cashMovements/${cm.id}`,
        data: { ...cm, legacyId: cm.id },
      });
      bump('cashMovements');
    }

    // Group order items and payments by orderId AND also populate payments subcollection
    const itemsByOrder = new Map<number, typeof shopOrderItems>();
    for (const oi of shopOrderItems) {
      seqMax['orderItems'] = Math.max(seqMax['orderItems'], oi.id);
      const arr = itemsByOrder.get(oi.orderId) ?? [];
      arr.push(oi);
      itemsByOrder.set(oi.orderId, arr);
    }
    const paysByOrder = new Map<number, typeof shopOrderPays>();
    for (const op of shopOrderPays) {
      seqMax['orderPayments'] = Math.max(seqMax['orderPayments'], op.id);
      const arr = paysByOrder.get(op.orderId) ?? [];
      arr.push(op);
      paysByOrder.set(op.orderId, arr);
      stagedWrites.push({
        path: `${shopPath}/payments/${op.id}`,
        data: stripUndefinedFields({ ...op, legacyId: op.id }),
      });
      bump('payments');
    }

    const dailySummaries = new Map<
      string,
      { grossSalesCents: number; paidSalesCents: number; refundsCents: number; discountsCents: number; ordersCount: number }
    >();

    for (const o of shopOrders) {
      seqMax['orders'] = Math.max(seqMax['orders'], o.id);
      const oItems = itemsByOrder.get(o.id) ?? [];
      const oPays = paysByOrder.get(o.id) ?? [];
      const oPath = `${shopPath}/orders/${o.id}`;
      stagedWrites.push({
        path: oPath,
        data: stripUndefinedFields({
          ...o,
          legacyId: o.id,
          items: oItems,
          payments: oPays,
        }),
      });
      if (o.idempotencyKey) {
        stagedWrites.push({
          path: `uniqueConstraints/${hashUniqueKey(`order_idem:${shop.id}`, o.idempotencyKey)}`,
          data: { scope: `order_idem:${shop.id}`, targetPath: oPath, createdAt: o.createdAt },
        });
      }
      bump('orders');

      if (o.status !== 'canceled') {
        const cur = dailySummaries.get(o.effectiveDate) ?? {
          grossSalesCents: 0,
          paidSalesCents: 0,
          refundsCents: 0,
          discountsCents: 0,
          ordersCount: 0,
        };
        cur.grossSalesCents += o.totalCents;
        cur.paidSalesCents += o.paidCents;
        cur.refundsCents += o.refundedCents;
        cur.discountsCents += o.discountCents;
        cur.ordersCount += 1;
        dailySummaries.set(o.effectiveDate, cur);
      }
    }

    for (const [dateKey, sum] of dailySummaries.entries()) {
      stagedWrites.push({
        path: `${shopPath}/financialSummaries/${dateKey}`,
        data: { date: dateKey, barbershopId: shop.id, ...sum, updatedAt: new Date() },
      });
    }

    for (const ec of shopExpCats) {
      seqMax['expenseCategories'] = Math.max(seqMax['expenseCategories'], ec.id);
      stagedWrites.push({
        path: `${shopPath}/expenseCategories/${ec.id}`,
        data: { ...ec, legacyId: ec.id },
      });
      bump('expenseCategories');
    }

    for (const fe of shopFinEntries) {
      seqMax['financialEntries'] = Math.max(seqMax['financialEntries'], fe.id);
      stagedWrites.push({
        path: `${shopPath}/financialEntries/${fe.id}`,
        data: stripUndefinedFields({ ...fe, legacyId: fe.id }),
      });
      bump('financialEntries');
    }

    for (const cr of shopCommRules) {
      seqMax['commissionRules'] = Math.max(seqMax['commissionRules'], cr.id);
      stagedWrites.push({
        path: `${shopPath}/commissionRules/${cr.id}`,
        data: { ...cr, legacyId: cr.id },
      });
      bump('commissionRules');
    }

    for (const cp of shopCommPayouts) {
      seqMax['commissionPayouts'] = Math.max(seqMax['commissionPayouts'], cp.id);
      stagedWrites.push({
        path: `${shopPath}/commissions/${cp.id}`,
        data: stripUndefinedFields({ ...cp, legacyId: cp.id }),
      });
      bump('commissions');
    }

    for (const g of shopGoals) {
      seqMax['goals'] = Math.max(seqMax['goals'], g.id);
      stagedWrites.push({ path: `${shopPath}/goals/${g.id}`, data: { ...g, legacyId: g.id } });
      bump('goals');
    }

    for (const gc of shopGiftCards) {
      seqMax['giftCards'] = Math.max(seqMax['giftCards'], gc.id);
      const gcPath = `${shopPath}/giftCards/${gc.id}`;
      stagedWrites.push({ path: gcPath, data: stripUndefinedFields({ ...gc, legacyId: gc.id }) });
      stagedWrites.push({
        path: `uniqueConstraints/${hashUniqueKey(`giftcard:${shop.id}`, gc.code)}`,
        data: { scope: `giftcard:${shop.id}`, targetPath: gcPath, createdAt: gc.createdAt },
      });
      bump('giftCards');
    }

    for (const photo of shopCutPhotos) {
      let imageUrl = photo.imageUrl;
      if (!imageUrl && photo.imageData) {
        const mime = photo.imageMimeType || 'image/jpeg';
        const dataUri = photo.imageData.startsWith('data:')
          ? photo.imageData
          : `data:${mime};base64,${photo.imageData}`;
        imageUrl = await sanitizeOrOffloadImageUrl({
          barbershopId: shop.id,
          folder: 'cut_photos',
          entityId: photo.id,
          urlOrDataUri: dataUri,
          storage,
          consentGranted: photo.consentGranted,
          isPrivate: photo.isPrivate,
        });
        offloadedImages++;
      }
      stagedWrites.push({
        path: `${shopPath}/cutPhotos/${photo.id}`,
        data: stripUndefinedFields({
          id: photo.id,
          legacyId: photo.id,
          barbershopId: photo.barbershopId,
          clientId: photo.clientId,
          appointmentId: photo.appointmentId,
          professionalId: photo.professionalId,
          imageUrl,
          caption: photo.caption,
          consentGranted: photo.consentGranted,
          isPrivate: photo.isPrivate,
          takenAt: photo.takenAt,
          createdAt: photo.createdAt,
        }),
      });
      bump('cutPhotos');
    }

    for (const note of shopNotes) {
      stagedWrites.push({
        path: `${shopPath}/clientNotes/${note.id}`,
        data: { ...note, legacyId: note.id },
      });
      bump('clientNotes');
    }

    for (const sp of shopSubPays) {
      seqMax['subscriptionPayments'] = Math.max(seqMax['subscriptionPayments'], sp.id);
      const spPath = `subscriptionPayments/${sp.id}`;
      stagedWrites.push({
        path: spPath,
        data: stripUndefinedFields({ ...sp, legacyId: sp.id }),
      });
      stagedWrites.push({
        path: `uniqueConstraints/${hashUniqueKey('sub_idem', sp.idempotencyKey)}`,
        data: { scope: 'sub_idem', targetPath: spPath, createdAt: sp.createdAt },
      });
      if (sp.mpPaymentId) {
        stagedWrites.push({
          path: `uniqueConstraints/${hashUniqueKey('mp_payment_lock', sp.mpPaymentId)}`,
          data: { scope: 'mp_payment_lock', targetPath: spPath, status: sp.status, createdAt: sp.createdAt },
        });
      }
      bump('subscriptionPayments');
    }

    for (const al of shopAudits) {
      seqMax['auditLogs'] = Math.max(seqMax['auditLogs'], al.id);
      stagedWrites.push({
        path: `${shopPath}/auditLogs/${al.id}`,
        data: stripUndefinedFields({ ...al, legacyId: al.id }),
      });
      bump('auditLogs');
    }

    for (const ir of shopIntegrity) {
      seqMax['integrityReports'] = Math.max(seqMax['integrityReports'], ir.id);
      stagedWrites.push({
        path: `${shopPath}/integrityChecks/${ir.id}`,
        data: stripUndefinedFields({ ...ir, legacyId: ir.id }),
      });
      bump('integrityChecks');
    }
  }

  // Write counters & checkpoint only when NOT dryRun
  stagedWrites.push({
    path: 'systemSettings/sequences',
    data: { ...seqMax, updatedAt: new Date() },
  });

  if (!options.dryRun) {
    for (let i = 0; i < stagedWrites.length; i += batchSize) {
      const chunk = stagedWrites.slice(i, i + batchSize);
      const batch = options.driver.batch();
      for (const item of chunk) {
        batch.set(options.driver.doc(item.path), item.data, { merge: true });
      }
      await batch.commit();
      documentsWritten += chunk.length;
    }

    await options.driver.doc('systemSettings/migrationCheckpoint').set({
      lastExecutedAt: new Date(),
      barbershopFilter: options.barbershopId ?? null,
      documentsWritten,
      perCollectionCounts,
    });
  }

  return {
    mode: options.dryRun ? 'dry-run' : 'execute',
    startedAt,
    finishedAt: new Date().toISOString(),
    barbershopFilter: options.barbershopId ?? null,
    documentsPrepared,
    documentsWritten,
    offloadedImages,
    skippedSensitiveCollections: [...SENSITIVE_EXCLUDED_FIELDS],
    perCollectionCounts,
    errors,
  };
}
