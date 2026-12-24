import { getApps, initializeApp, cert, type App } from 'firebase-admin/app';
import {
  getFirestore,
  Timestamp,
  type Firestore,
  type Transaction as AdminTransaction,
  type DocumentReference as AdminDocRef,
  type Query as AdminQuery,
} from 'firebase-admin/firestore';
import { getEnvConfig } from '../../../config/env.ts';
import { assertNonProductionFirestoreTarget } from '../../validators/databaseValidators.ts';

export const HOMOLOG_FIREBASE_APP_NAME = 'ibarbear-firestore-homolog';

export type WhereFilterOp = '==' | '!=' | '<' | '<=' | '>' | '>=' | 'in' | 'array-contains';
export type OrderDirection = 'asc' | 'desc';

export interface QuotaCounters {
  reads: number;
  writes: number;
  deletes: number;
  transactionRetries: number;
}

export interface QuotaReport extends QuotaCounters {
  measurementMode: 'measured' | 'estimated';
  sparkDailyLimits: {
    reads: number;
    writes: number;
    deletes: number;
    storageBytes: number;
  };
  sparkUsagePercent: {
    reads: number;
    writes: number;
    deletes: number;
  };
  byOperation: Record<string, QuotaCounters>;
  byTenant: Record<string, QuotaCounters>;
  lastResetAt: string;
}

export class QuotaTracker {
  private reads = 0;
  private writes = 0;
  private deletes = 0;
  private transactionRetries = 0;
  private byOperation = new Map<string, QuotaCounters>();
  private byTenant = new Map<string, QuotaCounters>();
  private lastResetAt = new Date();

  private touch(
    map: Map<string, QuotaCounters>,
    key: string,
    delta: Partial<QuotaCounters>,
  ): void {
    const current = map.get(key) ?? { reads: 0, writes: 0, deletes: 0, transactionRetries: 0 };
    map.set(key, {
      reads: current.reads + (delta.reads ?? 0),
      writes: current.writes + (delta.writes ?? 0),
      deletes: current.deletes + (delta.deletes ?? 0),
      transactionRetries: current.transactionRetries + (delta.transactionRetries ?? 0),
    });
  }

  recordRead(count = 1, op = 'read', tenantId = 'global'): void {
    const safe = Math.max(0, count);
    this.reads += safe;
    this.touch(this.byOperation, op, { reads: safe });
    this.touch(this.byTenant, tenantId, { reads: safe });
  }

  recordWrite(count = 1, op = 'write', tenantId = 'global'): void {
    const safe = Math.max(0, count);
    this.writes += safe;
    this.touch(this.byOperation, op, { writes: safe });
    this.touch(this.byTenant, tenantId, { writes: safe });
  }

  recordDelete(count = 1, op = 'delete', tenantId = 'global'): void {
    const safe = Math.max(0, count);
    this.deletes += safe;
    this.touch(this.byOperation, op, { deletes: safe });
    this.touch(this.byTenant, tenantId, { deletes: safe });
  }

  recordRetry(op = 'transaction', tenantId = 'global'): void {
    this.transactionRetries += 1;
    this.touch(this.byOperation, op, { transactionRetries: 1 });
    this.touch(this.byTenant, tenantId, { transactionRetries: 1 });
  }

  reset(): void {
    this.reads = 0;
    this.writes = 0;
    this.deletes = 0;
    this.transactionRetries = 0;
    this.byOperation.clear();
    this.byTenant.clear();
    this.lastResetAt = new Date();
  }

  getReport(): QuotaReport {
    const sparkDailyLimits = {
      reads: 50_000,
      writes: 20_000,
      deletes: 20_000,
      storageBytes: 1_073_741_824, // 1 GiB
    };
    const byOperation: Record<string, QuotaCounters> = {};
    for (const [k, v] of this.byOperation.entries()) byOperation[k] = { ...v };
    const byTenant: Record<string, QuotaCounters> = {};
    for (const [k, v] of this.byTenant.entries()) byTenant[k] = { ...v };

    return {
      reads: this.reads,
      writes: this.writes,
      deletes: this.deletes,
      transactionRetries: this.transactionRetries,
      measurementMode: 'measured',
      sparkDailyLimits,
      sparkUsagePercent: {
        reads: Number(((this.reads / sparkDailyLimits.reads) * 100).toFixed(4)),
        writes: Number(((this.writes / sparkDailyLimits.writes) * 100).toFixed(4)),
        deletes: Number(((this.deletes / sparkDailyLimits.deletes) * 100).toFixed(4)),
      },
      byOperation,
      byTenant,
      lastResetAt: this.lastResetAt.toISOString(),
    };
  }
}

export interface DocumentSnapshotLike {
  id: string;
  path: string;
  exists: boolean;
  data(): Record<string, unknown> | undefined;
}

export interface DocumentReferenceLike {
  id: string;
  path: string;
  get(): Promise<DocumentSnapshotLike>;
  set(data: Record<string, unknown>, options?: { merge?: boolean }): Promise<void>;
  create(data: Record<string, unknown>): Promise<void>;
  update(data: Record<string, unknown>): Promise<void>;
  delete(): Promise<void>;
}

export interface QuerySnapshotLike {
  docs: DocumentSnapshotLike[];
  empty: boolean;
  size: number;
}

export interface QueryLike {
  where(field: string, op: WhereFilterOp, value: unknown): QueryLike;
  orderBy(field: string, direction?: OrderDirection): QueryLike;
  limit(n: number): QueryLike;
  startAfter(cursorValue: unknown): QueryLike;
  get(): Promise<QuerySnapshotLike>;
}

export interface CollectionReferenceLike extends QueryLike {
  id: string;
  path: string;
  doc(id?: string): DocumentReferenceLike;
}

export interface TransactionLike {
  get(ref: DocumentReferenceLike): Promise<DocumentSnapshotLike>;
  getAll(...refs: DocumentReferenceLike[]): Promise<DocumentSnapshotLike[]>;
  getQuery(query: QueryLike): Promise<QuerySnapshotLike>;
  set(ref: DocumentReferenceLike, data: Record<string, unknown>, options?: { merge?: boolean }): void;
  create(ref: DocumentReferenceLike, data: Record<string, unknown>): void;
  update(ref: DocumentReferenceLike, data: Record<string, unknown>): void;
  delete(ref: DocumentReferenceLike): void;
}

export interface WriteBatchLike {
  set(ref: DocumentReferenceLike, data: Record<string, unknown>, options?: { merge?: boolean }): void;
  create(ref: DocumentReferenceLike, data: Record<string, unknown>): void;
  update(ref: DocumentReferenceLike, data: Record<string, unknown>): void;
  delete(ref: DocumentReferenceLike): void;
  commit(): Promise<void>;
}

export interface FirestoreDriver {
  readonly mode: 'admin' | 'emulator' | 'transactional-engine';
  readonly quota: QuotaTracker;
  doc(path: string): DocumentReferenceLike;
  collection(path: string): CollectionReferenceLike;
  runTransaction<T>(fn: (tx: TransactionLike) => Promise<T>, label?: string): Promise<T>;
  batch(): WriteBatchLike;
}

function extractTenantFromPath(docOrColPath: string): string {
  const m = docOrColPath.match(/^barbershops\/([^/]+)/);
  return m ? `shop:${m[1]}` : 'global';
}

function deepClone<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (value instanceof Date) return new Date(value.getTime()) as unknown as T;
  if (value instanceof Timestamp) return new Date(value.toMillis()) as unknown as T;
  if (Array.isArray(value)) return value.map((item) => deepClone(item)) as unknown as T;
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = deepClone(v);
      }
    }
    return out as T;
  }
  return value;
}

function normalizeComparable(val: unknown): number | string | boolean {
  if (val instanceof Date) return val.getTime();
  if (val instanceof Timestamp) return val.toMillis();
  if (val && typeof val === 'object' && 'toDate' in val && typeof (val as { toDate: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().getTime();
  }
  if (typeof val === 'number' || typeof val === 'string' || typeof val === 'boolean') return val;
  return String(val ?? '');
}

function matchesWhere(docData: Record<string, unknown>, field: string, op: WhereFilterOp, expected: unknown): boolean {
  const parts = field.split('.');
  let current: unknown = docData;
  for (const p of parts) {
    if (current && typeof current === 'object' && p in (current as Record<string, unknown>)) {
      current = (current as Record<string, unknown>)[p];
    } else {
      current = undefined;
      break;
    }
  }
  if (op === 'array-contains') {
    return Array.isArray(current) && current.some((item) => normalizeComparable(item) === normalizeComparable(expected));
  }
  if (op === 'in') {
    return Array.isArray(expected) && expected.some((item) => normalizeComparable(item) === normalizeComparable(current));
  }
  if (current === null || current === undefined) {
    if (op === '==') return expected === null || expected === undefined;
    if (op === '!=') return expected !== null && expected !== undefined;
    return false;
  }
  const a = normalizeComparable(current);
  const b = normalizeComparable(expected);
  switch (op) {
    case '==':
      return a === b;
    case '!=':
      return a !== b;
    case '<':
      return a < b;
    case '<=':
      return a <= b;
    case '>':
      return a > b;
    case '>=':
      return a >= b;
    default:
      return false;
  }
}

interface StoredDoc {
  data: Record<string, unknown>;
  version: number;
}

/**
 * In-process ACID Firestore-compatible driver enforcing read-before-write,
 * optimistic version verification, atomic rollback, subcollections, and QuotaTracker.
 * Ideal for local CI/unit tests and environments without a Java Runtime for Firebase Emulator.
 */
export class TransactionalFirestoreEngine implements FirestoreDriver {
  readonly mode = 'transactional-engine' as const;
  readonly quota = new QuotaTracker();
  private store = new Map<string, StoredDoc>();
  private txLock: Promise<void> = Promise.resolve();
  private autoIdCounter = 0;

  clear(): void {
    this.store.clear();
    this.quota.reset();
    this.autoIdCounter = 0;
  }

  exportSnapshot(): Record<string, Record<string, unknown>> {
    const out: Record<string, Record<string, unknown>> = {};
    for (const [docPath, entry] of this.store.entries()) {
      out[docPath] = deepClone(entry.data);
    }
    return out;
  }

  importSnapshot(snapshot: Record<string, Record<string, unknown>>): void {
    this.store.clear();
    for (const [docPath, data] of Object.entries(snapshot)) {
      this.store.set(docPath, { data: deepClone(data), version: 1 });
    }
  }

  private getSnapshotSync(docPath: string): DocumentSnapshotLike {
    const stored = this.store.get(docPath);
    const id = docPath.split('/').pop() || docPath;
    if (!stored) {
      return { id, path: docPath, exists: false, data: () => undefined };
    }
    const copy = deepClone(stored.data);
    return { id, path: docPath, exists: true, data: () => copy };
  }

  private executeQuerySync(
    collectionPath: string,
    wheres: Array<{ field: string; op: WhereFilterOp; value: unknown }>,
    orders: Array<{ field: string; direction: OrderDirection }>,
    limitCount: number | null,
    afterVal: unknown | undefined,
  ): QuerySnapshotLike {
    const prefix = `${collectionPath}/`;
    const prefixDepth = collectionPath.split('/').length + 1;
    let results: DocumentSnapshotLike[] = [];

    for (const [docPath, entry] of this.store.entries()) {
      if (!docPath.startsWith(prefix)) continue;
      if (docPath.split('/').length !== prefixDepth) continue;
      const ok = wheres.every((w) => matchesWhere(entry.data, w.field, w.op, w.value));
      if (!ok) continue;
      const id = docPath.split('/').pop() || docPath;
      const cloned = deepClone(entry.data);
      results.push({ id, path: docPath, exists: true, data: () => cloned });
    }

    if (orders.length > 0) {
      results.sort((a, b) => {
        const da = a.data() || {};
        const db = b.data() || {};
        for (const ord of orders) {
          const va = ord.field === '__name__' ? a.id : normalizeComparable(da[ord.field]);
          const vb = ord.field === '__name__' ? b.id : normalizeComparable(db[ord.field]);
          if (va < vb) return ord.direction === 'asc' ? -1 : 1;
          if (va > vb) return ord.direction === 'asc' ? 1 : -1;
        }
        return 0;
      });
    }

    if (afterVal !== undefined && orders.length > 0) {
      const ord = orders[0];
      const target =
        typeof afterVal === 'object' && afterVal !== null && 'id' in afterVal
          ? ord.field === '__name__'
            ? (afterVal as DocumentSnapshotLike).id
            : normalizeComparable((afterVal as DocumentSnapshotLike).data()?.[ord.field])
          : normalizeComparable(afterVal);
      results = results.filter((doc) => {
        const current = ord.field === '__name__' ? doc.id : normalizeComparable(doc.data()?.[ord.field]);
        return ord.direction === 'asc' ? current > target : current < target;
      });
    }

    if (limitCount !== null && limitCount >= 0) {
      results = results.slice(0, limitCount);
    }

    return {
      docs: results,
      empty: results.length === 0,
      size: results.length,
    };
  }

  doc(docPath: string): DocumentReferenceLike {
    const cleanPath = docPath.replace(/^\/+|\/+$/g, '');
    const id = cleanPath.split('/').pop() || cleanPath;
    const tenant = extractTenantFromPath(cleanPath);

    return {
      id,
      path: cleanPath,
      get: async () => {
        this.quota.recordRead(1, 'doc.get', tenant);
        return this.getSnapshotSync(cleanPath);
      },
      set: async (data, options) => {
        this.quota.recordWrite(1, 'doc.set', tenant);
        const existing = this.store.get(cleanPath);
        const nextData =
          options?.merge && existing
            ? { ...deepClone(existing.data), ...deepClone(data) }
            : deepClone(data);
        this.store.set(cleanPath, { data: nextData, version: (existing?.version ?? 0) + 1 });
      },
      create: async (data) => {
        if (this.store.has(cleanPath)) {
          throw new Error(`ALREADY_EXISTS: Document already exists at ${cleanPath}`);
        }
        this.quota.recordWrite(1, 'doc.create', tenant);
        this.store.set(cleanPath, { data: deepClone(data), version: 1 });
      },
      update: async (data) => {
        const existing = this.store.get(cleanPath);
        if (!existing) {
          throw new Error(`NOT_FOUND: No document to update at ${cleanPath}`);
        }
        this.quota.recordWrite(1, 'doc.update', tenant);
        this.store.set(cleanPath, {
          data: { ...deepClone(existing.data), ...deepClone(data) },
          version: existing.version + 1,
        });
      },
      delete: async () => {
        this.quota.recordDelete(1, 'doc.delete', tenant);
        this.store.delete(cleanPath);
      },
    };
  }

  collection(collectionPath: string): CollectionReferenceLike {
    const cleanPath = collectionPath.replace(/^\/+|\/+$/g, '');
    const id = cleanPath.split('/').pop() || cleanPath;
    const tenant = extractTenantFromPath(cleanPath);

    const buildQuery = (
      wheres: Array<{ field: string; op: WhereFilterOp; value: unknown }> = [],
      orders: Array<{ field: string; direction: OrderDirection }> = [],
      limitCount: number | null = null,
      afterVal: unknown = undefined,
    ): QueryLike => ({
      where: (field, op, value) => buildQuery([...wheres, { field, op, value }], orders, limitCount, afterVal),
      orderBy: (field, direction = 'asc') =>
        buildQuery(wheres, [...orders, { field, direction }], limitCount, afterVal),
      limit: (n) => buildQuery(wheres, orders, n, afterVal),
      startAfter: (val) => buildQuery(wheres, orders, limitCount, val),
      get: async () => {
        const res = this.executeQuerySync(cleanPath, wheres, orders, limitCount, afterVal);
        // Firestore counts minimum 1 read for empty queries in quota monitoring
        this.quota.recordRead(Math.max(1, res.size), `query:${id}`, tenant);
        return res;
      },
    });

    const baseQuery = buildQuery();
    return {
      ...baseQuery,
      id,
      path: cleanPath,
      doc: (docId?: string) => {
        const finalId = docId || `auto_${++this.autoIdCounter}`;
        return this.doc(`${cleanPath}/${finalId}`);
      },
    };
  }

  async runTransaction<T>(fn: (tx: TransactionLike) => Promise<T>, label = 'transaction'): Promise<T> {
    let release!: () => void;
    const prev = this.txLock;
    this.txLock = new Promise<void>((res) => {
      release = res;
    });
    await prev;

    try {
      const maxAttempts = 5;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        let wrote = false;
        const readVersions = new Map<string, number>();
        const pendingOps: Array<{
          type: 'set' | 'create' | 'update' | 'delete';
          path: string;
          data?: Record<string, unknown>;
          merge?: boolean;
        }> = [];

        const tx: TransactionLike = {
          get: async (ref) => {
            if (wrote) {
              throw new Error(
                'Firestore transactions require all reads to be executed before all writes.',
              );
            }
            const tenant = extractTenantFromPath(ref.path);
            this.quota.recordRead(1, `${label}.get`, tenant);
            readVersions.set(ref.path, this.store.get(ref.path)?.version ?? 0);
            return this.getSnapshotSync(ref.path);
          },
          getAll: async (...refs) => {
            if (wrote) {
              throw new Error(
                'Firestore transactions require all reads to be executed before all writes.',
              );
            }
            return Promise.all(refs.map((r) => tx.get(r)));
          },
          getQuery: async (query) => {
            if (wrote) {
              throw new Error(
                'Firestore transactions require all reads to be executed before all writes.',
              );
            }
            const snap = await query.get();
            for (const doc of snap.docs) {
              readVersions.set(doc.path, this.store.get(doc.path)?.version ?? 0);
            }
            return snap;
          },
          set: (ref, data, options) => {
            wrote = true;
            pendingOps.push({ type: 'set', path: ref.path, data: deepClone(data), merge: options?.merge });
          },
          create: (ref, data) => {
            wrote = true;
            pendingOps.push({ type: 'create', path: ref.path, data: deepClone(data) });
          },
          update: (ref, data) => {
            wrote = true;
            pendingOps.push({ type: 'update', path: ref.path, data: deepClone(data) });
          },
          delete: (ref) => {
            wrote = true;
            pendingOps.push({ type: 'delete', path: ref.path });
          },
        };

        const result = await fn(tx);

        // Optimistic version validation + staged clone so rollback is 100% atomic
        let conflict = false;
        for (const [pathKey, expectedVer] of readVersions.entries()) {
          const actualVer = this.store.get(pathKey)?.version ?? 0;
          if (actualVer !== expectedVer) {
            conflict = true;
            break;
          }
        }
        if (conflict) {
          this.quota.recordRetry(label, 'global');
          continue;
        }

        const staged = new Map<string, StoredDoc | null>();
        for (const op of pendingOps) {
          const current = staged.has(op.path) ? staged.get(op.path) : this.store.get(op.path) ?? null;
          if (op.type === 'create') {
            if (current) {
              throw new Error(`ALREADY_EXISTS: Document already exists at ${op.path}`);
            }
            staged.set(op.path, { data: deepClone(op.data!), version: 1 });
          } else if (op.type === 'update') {
            if (!current) {
              throw new Error(`NOT_FOUND: No document to update at ${op.path}`);
            }
            staged.set(op.path, {
              data: { ...deepClone(current.data), ...deepClone(op.data!) },
              version: current.version + 1,
            });
          } else if (op.type === 'set') {
            const nextData =
              op.merge && current
                ? { ...deepClone(current.data), ...deepClone(op.data!) }
                : deepClone(op.data!);
            staged.set(op.path, { data: nextData, version: (current?.version ?? 0) + 1 });
          } else if (op.type === 'delete') {
            staged.set(op.path, null);
          }
        }

        // Commit staged changes atomically
        for (const [pathKey, nextVal] of staged.entries()) {
          const tenant = extractTenantFromPath(pathKey);
          if (nextVal === null) {
            this.store.delete(pathKey);
            this.quota.recordDelete(1, `${label}.commit`, tenant);
          } else {
            this.store.set(pathKey, nextVal);
            this.quota.recordWrite(1, `${label}.commit`, tenant);
          }
        }

        return result;
      }

      throw new Error(`ABORTED: Transaction ${label} exceeded max contention retries.`);
    } finally {
      release();
    }
  }

  batch(): WriteBatchLike {
    const ops: Array<{
      type: 'set' | 'create' | 'update' | 'delete';
      path: string;
      data?: Record<string, unknown>;
      merge?: boolean;
    }> = [];
    return {
      set: (ref, data, options) => ops.push({ type: 'set', path: ref.path, data: deepClone(data), merge: options?.merge }),
      create: (ref, data) => ops.push({ type: 'create', path: ref.path, data: deepClone(data) }),
      update: (ref, data) => ops.push({ type: 'update', path: ref.path, data: deepClone(data) }),
      delete: (ref) => ops.push({ type: 'delete', path: ref.path }),
      commit: async () => {
        if (ops.length > 500) {
          throw new Error('Firestore batch write limit of 500 operations exceeded.');
        }
        await this.runTransaction(async (tx) => {
          for (const op of ops) {
            const ref = this.doc(op.path);
            if (op.type === 'set') tx.set(ref, op.data!, { merge: op.merge });
            else if (op.type === 'create') tx.create(ref, op.data!);
            else if (op.type === 'update') tx.update(ref, op.data!);
            else tx.delete(ref);
          }
        }, 'batch');
      },
    };
  }
}

/**
 * Real Firebase Admin SDK Firestore driver connected either to FIRESTORE_EMULATOR_HOST
 * or to the Homologation Firebase Project via named app 'ibarbear-firestore-homolog'.
 */
export class AdminFirestoreDriver implements FirestoreDriver {
  readonly mode: 'admin' | 'emulator';
  readonly quota = new QuotaTracker();
  private readonly db: Firestore;

  constructor(db: Firestore, usesEmulator: boolean) {
    this.db = db;
    this.mode = usesEmulator ? 'emulator' : 'admin';
  }

  private wrapDoc(ref: AdminDocRef): DocumentReferenceLike {
    const tenant = extractTenantFromPath(ref.path);
    return {
      id: ref.id,
      path: ref.path,
      get: async () => {
        this.quota.recordRead(1, 'doc.get', tenant);
        const snap = await ref.get();
        return {
          id: snap.id,
          path: ref.path,
          exists: snap.exists,
          data: () => snap.data(),
        };
      },
      set: async (data, options) => {
        this.quota.recordWrite(1, 'doc.set', tenant);
        if (options?.merge) {
          await ref.set(data, { merge: true });
        } else {
          await ref.set(data);
        }
      },
      create: async (data) => {
        this.quota.recordWrite(1, 'doc.create', tenant);
        await ref.create(data);
      },
      update: async (data) => {
        this.quota.recordWrite(1, 'doc.update', tenant);
        await ref.update(data);
      },
      delete: async () => {
        this.quota.recordDelete(1, 'doc.delete', tenant);
        await ref.delete();
      },
    };
  }

  private wrapQuery(q: AdminQuery, colName: string, colPath: string): QueryLike {
    const tenant = extractTenantFromPath(colPath);
    return {
      where: (field, op, value) => this.wrapQuery(q.where(field, op, value), colName, colPath),
      orderBy: (field, direction = 'asc') => this.wrapQuery(q.orderBy(field, direction), colName, colPath),
      limit: (n) => this.wrapQuery(q.limit(n), colName, colPath),
      startAfter: (val) => this.wrapQuery(q.startAfter(val), colName, colPath),
      get: async () => {
        const snap = await q.get();
        this.quota.recordRead(Math.max(1, snap.size), `query:${colName}`, tenant);
        return {
          docs: snap.docs.map((d) => ({
            id: d.id,
            path: d.ref.path,
            exists: d.exists,
            data: () => d.data(),
          })),
          empty: snap.empty,
          size: snap.size,
        };
      },
    };
  }

  doc(docPath: string): DocumentReferenceLike {
    return this.wrapDoc(this.db.doc(docPath));
  }

  collection(collectionPath: string): CollectionReferenceLike {
    const col = this.db.collection(collectionPath);
    const wrappedQuery = this.wrapQuery(col, col.id, col.path);
    return {
      ...wrappedQuery,
      id: col.id,
      path: col.path,
      doc: (docId?: string) => (docId ? this.wrapDoc(col.doc(docId)) : this.wrapDoc(col.doc())),
    };
  }

  async runTransaction<T>(fn: (tx: TransactionLike) => Promise<T>, label = 'transaction'): Promise<T> {
    return this.db.runTransaction(async (adminTx: AdminTransaction) => {
      const tx: TransactionLike = {
        get: async (ref) => {
          this.quota.recordRead(1, `${label}.get`, extractTenantFromPath(ref.path));
          const snap = await adminTx.get(this.db.doc(ref.path));
          return {
            id: snap.id,
            path: ref.path,
            exists: snap.exists,
            data: () => snap.data(),
          };
        },
        getAll: async (...refs) => {
          for (const r of refs) {
            this.quota.recordRead(1, `${label}.getAll`, extractTenantFromPath(r.path));
          }
          const snaps = await adminTx.getAll(...refs.map((r) => this.db.doc(r.path)));
          return snaps.map((snap, idx) => ({
            id: snap.id,
            path: refs[idx].path,
            exists: snap.exists,
            data: () => snap.data(),
          }));
        },
        getQuery: async (query) => {
          return query.get();
        },
        set: (ref, data, options) => {
          this.quota.recordWrite(1, `${label}.set`, extractTenantFromPath(ref.path));
          if (options?.merge) {
            adminTx.set(this.db.doc(ref.path), data, { merge: true });
          } else {
            adminTx.set(this.db.doc(ref.path), data);
          }
        },
        create: (ref, data) => {
          this.quota.recordWrite(1, `${label}.create`, extractTenantFromPath(ref.path));
          adminTx.create(this.db.doc(ref.path), data);
        },
        update: (ref, data) => {
          this.quota.recordWrite(1, `${label}.update`, extractTenantFromPath(ref.path));
          adminTx.update(this.db.doc(ref.path), data);
        },
        delete: (ref) => {
          this.quota.recordDelete(1, `${label}.delete`, extractTenantFromPath(ref.path));
          adminTx.delete(this.db.doc(ref.path));
        },
      };
      return fn(tx);
    });
  }

  batch(): WriteBatchLike {
    const b = this.db.batch();
    return {
      set: (ref, data, options) => {
        this.quota.recordWrite(1, 'batch.set', extractTenantFromPath(ref.path));
        if (options?.merge) b.set(this.db.doc(ref.path), data, { merge: true });
        else b.set(this.db.doc(ref.path), data);
      },
      create: (ref, data) => {
        this.quota.recordWrite(1, 'batch.create', extractTenantFromPath(ref.path));
        b.create(this.db.doc(ref.path), data);
      },
      update: (ref, data) => {
        this.quota.recordWrite(1, 'batch.update', extractTenantFromPath(ref.path));
        b.update(this.db.doc(ref.path), data);
      },
      delete: (ref) => {
        this.quota.recordDelete(1, 'batch.delete', extractTenantFromPath(ref.path));
        b.delete(this.db.doc(ref.path));
      },
      commit: async () => {
        await b.commit();
      },
    };
  }
}

let cachedAdminApp: App | null = null;
let cachedAdminDriver: AdminFirestoreDriver | null = null;
let cachedEngineDriver: TransactionalFirestoreEngine | null = null;

export function getSharedTransactionalFirestoreEngine(): TransactionalFirestoreEngine {
  if (!cachedEngineDriver) {
    cachedEngineDriver = new TransactionalFirestoreEngine();
  }
  return cachedEngineDriver;
}

export function getHomologFirestoreDriver(options?: { forceEngine?: boolean }): FirestoreDriver {
  assertNonProductionFirestoreTarget();

  if (options?.forceEngine) {
    return getSharedTransactionalFirestoreEngine();
  }

  const cfg = getEnvConfig();
  if (cfg.firebase.usesEmulator || cfg.firebase.hasServiceAccountCredentials) {
    if (!cachedAdminDriver) {
      const existing = getApps().find((a) => a.name === HOMOLOG_FIREBASE_APP_NAME);
      if (existing) {
        cachedAdminApp = existing;
      } else if (cfg.firebase.hasServiceAccountCredentials) {
        cachedAdminApp = initializeApp(
          {
            credential: cert({
              projectId: cfg.firebase.projectId,
              clientEmail: cfg.firebase.clientEmail,
              privateKey: cfg.firebase.privateKey,
            }),
            projectId: cfg.firebase.projectId,
          },
          HOMOLOG_FIREBASE_APP_NAME,
        );
      } else {
        cachedAdminApp = initializeApp(
          {
            projectId: cfg.firebase.projectId || 'ibarbear-homolog-emulator',
          },
          HOMOLOG_FIREBASE_APP_NAME,
        );
      }
      const db =
        cfg.firebase.databaseId && cfg.firebase.databaseId !== '(default)'
          ? getFirestore(cachedAdminApp, cfg.firebase.databaseId)
          : getFirestore(cachedAdminApp);
      cachedAdminDriver = new AdminFirestoreDriver(db, cfg.firebase.usesEmulator);
    }
    return cachedAdminDriver;
  }

  // Safe local fallback when neither Emulator nor Service Account is configured in non-prod
  return getSharedTransactionalFirestoreEngine();
}

export async function checkFirestoreHealth(timeoutMs = 2500): Promise<{
  ok: boolean;
  mode: 'admin' | 'emulator' | 'transactional-engine';
  latencyMs: number;
  quota: QuotaReport;
}> {
  const started = Date.now();
  try {
    const driver = getHomologFirestoreDriver();
    const probe = driver.doc('systemSettings/_healthProbe').get();
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('Firestore healthcheck timeout')), timeoutMs),
    );
    await Promise.race([probe, timeout]);
    return {
      ok: true,
      mode: driver.mode,
      latencyMs: Date.now() - started,
      quota: driver.quota.getReport(),
    };
  } catch {
    return {
      ok: false,
      mode: 'transactional-engine',
      latencyMs: Date.now() - started,
      quota: getSharedTransactionalFirestoreEngine().quota.getReport(),
    };
  }
}
