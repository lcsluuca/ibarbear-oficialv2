import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { FirestoreDriver } from '../providers/firestore/client.ts';
import { assertNonProductionFirestoreTarget } from '../validators/databaseValidators.ts';

export const BARBERSHOP_SUBCOLLECTIONS = [
  'teamMembers',
  'professionals',
  'clients',
  'services',
  'products',
  'stockMovements',
  'appointments',
  'slotReservations',
  'cashRegisters',
  'cashMovements',
  'orders',
  'payments',
  'expenseCategories',
  'financialEntries',
  'commissionRules',
  'commissions',
  'goals',
  'giftCards',
  'cutPhotos',
  'clientNotes',
  'auditLogs',
  'integrityChecks',
  'financialSummaries',
  'settings',
  'outboxEvents',
] as const;

export const GLOBAL_BACKUP_COLLECTIONS = [
  'users',
  'barbershops',
  'platformAdmins',
  'platformSettings',
  'subscriptionPayments',
  'supportTickets',
  'clientErrorLogs',
  'uniqueConstraints',
] as const;

export interface FirestoreLogicalBackup {
  format: 'ibarbear-firestore-backup-v1';
  appVersion: '4.0.0-beta.9';
  exportedAt: string;
  scope: 'full' | 'barbershop';
  barbershopId: number | null;
  documentCount: number;
  sha256: string;
  estimatedSparkReadUnits: number;
  documents: Record<string, Record<string, unknown>>;
}

function serializeFirestoreValue(val: unknown): unknown {
  if (val instanceof Date) {
    return { __type: 'Date', iso: val.toISOString() };
  }
  if (
    val &&
    typeof val === 'object' &&
    'toDate' in val &&
    typeof (val as { toDate: () => Date }).toDate === 'function'
  ) {
    return { __type: 'Date', iso: (val as { toDate: () => Date }).toDate().toISOString() };
  }
  if (Array.isArray(val)) return val.map(serializeFirestoreValue);
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) out[k] = serializeFirestoreValue(v);
    }
    return out;
  }
  return val;
}

function deserializeFirestoreValue(val: unknown): unknown {
  if (Array.isArray(val)) return val.map(deserializeFirestoreValue);
  if (val && typeof val === 'object') {
    const rec = val as Record<string, unknown>;
    if (rec['__type'] === 'Date' && typeof rec['iso'] === 'string') {
      return new Date(rec['iso']);
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) {
      out[k] = deserializeFirestoreValue(v);
    }
    return out;
  }
  return val;
}

export async function exportFirestoreBackup(params: {
  driver: FirestoreDriver;
  barbershopId?: number;
  outputFile?: string;
}): Promise<FirestoreLogicalBackup> {
  const readsBefore = params.driver.quota.getReport().reads;
  const docs: Record<string, Record<string, unknown>> = {};

  const collectPath = (docPath: string, data: Record<string, unknown> | undefined) => {
    if (!data) return;
    docs[docPath] = serializeFirestoreValue(data) as Record<string, unknown>;
  };

  if (params.barbershopId) {
    const shopRef = params.driver.doc(`barbershops/${params.barbershopId}`);
    const shopSnap = await shopRef.get();
    if (shopSnap.exists) {
      collectPath(shopSnap.path, shopSnap.data());
    }
    for (const sub of BARBERSHOP_SUBCOLLECTIONS) {
      const snap = await params.driver
        .collection(`barbershops/${params.barbershopId}/${sub}`)
        .get();
      for (const d of snap.docs) {
        collectPath(d.path, d.data());
      }
    }
  } else {
    for (const col of GLOBAL_BACKUP_COLLECTIONS) {
      const snap = await params.driver.collection(col).get();
      for (const d of snap.docs) {
        collectPath(d.path, d.data());
      }
    }
    const shopsSnap = await params.driver.collection('barbershops').get();
    for (const shopDoc of shopsSnap.docs) {
      for (const sub of BARBERSHOP_SUBCOLLECTIONS) {
        const subSnap = await params.driver
          .collection(`barbershops/${shopDoc.id}/${sub}`)
          .get();
        for (const d of subSnap.docs) {
          collectPath(d.path, d.data());
        }
      }
    }
    const seqSnap = await params.driver.doc('systemSettings/sequences').get();
    if (seqSnap.exists) collectPath(seqSnap.path, seqSnap.data());
  }

  const readsAfter = params.driver.quota.getReport().reads;
  const stableJson = JSON.stringify(docs);
  const sha256 = crypto.createHash('sha256').update(stableJson).digest('hex');

  const backup: FirestoreLogicalBackup = {
    format: 'ibarbear-firestore-backup-v1',
    appVersion: '4.0.0-beta.9',
    exportedAt: new Date().toISOString(),
    scope: params.barbershopId ? 'barbershop' : 'full',
    barbershopId: params.barbershopId ?? null,
    documentCount: Object.keys(docs).length,
    sha256,
    estimatedSparkReadUnits: Math.max(0, readsAfter - readsBefore),
    documents: docs,
  };

  if (params.outputFile) {
    const abs = path.resolve(process.cwd(), params.outputFile);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, JSON.stringify(backup, null, 2), 'utf8');
  }

  return backup;
}

export async function verifyAndRestoreFirestoreBackup(params: {
  driver: FirestoreDriver;
  backup: FirestoreLogicalBackup;
  dryRun?: boolean;
  batchSize?: number;
}): Promise<{
  integrityValid: boolean;
  restoredCount: number;
  dryRun: boolean;
}> {
  assertNonProductionFirestoreTarget();

  if (params.backup.format !== 'ibarbear-firestore-backup-v1') {
    throw new Error('Formato de backup inválido ou incompatível.');
  }

  const computedHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(params.backup.documents))
    .digest('hex');
  if (computedHash !== params.backup.sha256) {
    throw new Error('Falha de integridade SHA-256 no arquivo de backup Firestore.');
  }

  const entries = Object.entries(params.backup.documents);
  if (params.dryRun) {
    return { integrityValid: true, restoredCount: entries.length, dryRun: true };
  }

  const batchSize = Math.min(400, Math.max(50, params.batchSize ?? 250));
  let restored = 0;
  for (let i = 0; i < entries.length; i += batchSize) {
    const slice = entries.slice(i, i + batchSize);
    const batch = params.driver.batch();
    for (const [docPath, raw] of slice) {
      batch.set(
        params.driver.doc(docPath),
        deserializeFirestoreValue(raw) as Record<string, unknown>,
      );
    }
    await batch.commit();
    restored += slice.length;
  }

  return { integrityValid: true, restoredCount: restored, dryRun: false };
}
