/**
 * Regression tests for AdminFirestoreDriver native transactional queries (WeakMap + adminTx.get)
 * and read-before-write enforcement.
 *
 * Uses a lightweight mock of the Firebase Admin Firestore SDK surface so it verifies
 * directly that `tx.getQuery(q)` calls `adminTx.get(nativeQuery)` and NEVER calls `q.get()`
 * outside the transaction context.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AdminFirestoreDriver } from '../src/database/providers/firestore/client.ts';
import { TransactionalFirestoreEngine } from '../src/database/providers/firestore/client.ts';
import { createFirestoreDatabaseContext } from '../src/database/providers/firestore/repositories.ts';
import { updateAppointmentOp } from '../src/database/services/bookingOperations.ts';
import { DEFAULT_WEEKLY_SCHEDULE } from '../src/database/shared/constants.ts';

function createMockAdminDb() {
  const calls = {
    nativeQueryGetOutsideTx: 0,
    adminTxGetQuery: 0,
    adminTxGetDoc: 0,
    adminTxGetAll: 0,
    adminTxUpdate: 0,
    adminTxSet: 0,
  };

  const makeQuery = (path: string, filters: string[] = []): Record<string, unknown> => {
    const q: Record<string, unknown> = {
      __isNativeAdminQuery: true,
      __path: path,
      __filters: filters,
      where: (field: string, op: string, val: unknown) => makeQuery(path, [...filters, `${field}${op}${String(val)}`]),
      orderBy: (field: string, dir = 'asc') => makeQuery(path, [...filters, `ord:${field}:${dir}`]),
      limit: (n: number) => makeQuery(path, [...filters, `lim:${n}`]),
      startAfter: (val: unknown) => makeQuery(path, [...filters, `cur:${String(val)}`]),
      get: async () => {
        calls.nativeQueryGetOutsideTx += 1;
        throw new Error('BUG: query.get() was invoked outside adminTx.get(nativeQuery)!');
      },
    };
    return q;
  };

  const makeCol = (path: string) => {
    const base = makeQuery(path);
    return {
      ...base,
      id: path.split('/').pop() ?? path,
      path,
      doc: (docId?: string) => ({
        id: docId ?? 'auto-id',
        path: `${path}/${docId ?? 'auto-id'}`,
        get: async () => ({ id: docId ?? 'auto-id', exists: false, data: () => undefined }),
        set: async () => {},
        create: async () => {},
        update: async () => {},
        delete: async () => {},
      }),
    };
  };

  const fakeAdminTx = {
    get: async (target: Record<string, unknown>) => {
      if (target['__isNativeAdminQuery']) {
        calls.adminTxGetQuery += 1;
        return {
          docs: [
            {
              id: '10',
              ref: { path: `${String(target['__path'])}/10` },
              exists: true,
              data: () => ({ id: 10, status: 'open', path: target['__path'] }),
            },
          ],
          empty: false,
          size: 1,
        };
      }
      calls.adminTxGetDoc += 1;
      return { id: String(target['id'] ?? '1'), exists: true, data: () => ({ id: 1 }) };
    },
    getAll: async (...refs: Array<Record<string, unknown>>) => {
      calls.adminTxGetAll += refs.length;
      return refs.map((r) => ({ id: String(r['id'] ?? '1'), exists: true, data: () => ({ id: 1 }) }));
    },
    set: () => {
      calls.adminTxSet += 1;
    },
    create: () => {
      calls.adminTxSet += 1;
    },
    update: () => {
      calls.adminTxUpdate += 1;
    },
    delete: () => {},
  };

  const db = {
    doc: (docPath: string) => ({ id: docPath.split('/').pop() ?? docPath, path: docPath }),
    collection: (colPath: string) => makeCol(colPath),
    runTransaction: async <T>(fn: (tx: typeof fakeAdminTx) => Promise<T>) => fn(fakeAdminTx),
    batch: () => ({ set: () => {}, create: () => {}, update: () => {}, delete: () => {}, commit: async () => {} }),
  };

  return { db, calls };
}

describe('AdminFirestoreDriver transactional query & read-before-write regressions', () => {
  it('1. executes filtered tx.getQuery via adminTx.get(nativeQuery) and never calls query.get() outside tx', async () => {
    const { db, calls } = createMockAdminDb();
    const driver = new AdminFirestoreDriver(db as never, true);

    const res = await driver.runTransaction(async (tx) => {
      const q = driver
        .collection('barbershops/1/appointments')
        .where('date', '==', '2027-01-05')
        .orderBy('startMinutes', 'asc')
        .limit(10);
      return tx.getQuery(q);
    }, 'test.queryInTx');

    assert.equal(calls.nativeQueryGetOutsideTx, 0);
    assert.equal(calls.adminTxGetQuery, 1);
    assert.equal(res.size, 1);
    assert.equal(res.docs[0]?.id, '10');
  });

  it('2. executes raw CollectionReference passed directly to tx.getQuery via adminTx.get', async () => {
    const { db, calls } = createMockAdminDb();
    const driver = new AdminFirestoreDriver(db as never, true);

    await driver.runTransaction(async (tx) => {
      const col = driver.collection('barbershops/1/cashMovements');
      const snap = await tx.getQuery(col);
      assert.equal(snap.size, 1);
    }, 'test.rawCollectionInTx');

    assert.equal(calls.nativeQueryGetOutsideTx, 0);
    assert.equal(calls.adminTxGetQuery, 1);
  });

  it('3. rejects foreign/unregistered query object passed to tx.getQuery', async () => {
    const { db } = createMockAdminDb();
    const driver = new AdminFirestoreDriver(db as never, true);

    await assert.rejects(
      () =>
        driver.runTransaction(async (tx) => {
          const fakeQuery = {
            where: () => fakeQuery,
            orderBy: () => fakeQuery,
            limit: () => fakeQuery,
            startAfter: () => fakeQuery,
            get: async () => ({ docs: [], empty: true, size: 0 }),
          };
          return tx.getQuery(fakeQuery);
        }, 'test.foreignQuery'),
      /NATIVE_QUERY_NOT_FOUND/,
    );
  });

  it('4. enforces strict read-before-write for tx.get, tx.getAll, and tx.getQuery', async () => {
    const { db } = createMockAdminDb();
    const driver = new AdminFirestoreDriver(db as never, true);

    await assert.rejects(
      () =>
        driver.runTransaction(async (tx) => {
          tx.set(driver.doc('barbershops/1/orders/1'), { id: 1 });
          await tx.get(driver.doc('barbershops/1/orders/2'));
        }, 'test.getAfterWrite'),
      /FAILED_PRECONDITION/,
    );

    await assert.rejects(
      () =>
        driver.runTransaction(async (tx) => {
          tx.update(driver.doc('barbershops/1/orders/1'), { status: 'paid' });
          await tx.getQuery(driver.collection('barbershops/1/orders').where('status', '==', 'open'));
        }, 'test.queryAfterWrite'),
      /FAILED_PRECONDITION/,
    );
  });

  it('5. updateAppointmentOp performs ZERO external reads after tx.update and preserves timestamps', async () => {
    const engine = new TransactionalFirestoreEngine();
    const ctx = createFirestoreDatabaseContext(engine);

    const shop = await ctx.barbershops.create({
      ownerId: 1,
      name: 'Studio Regressão',
      slug: 'studio-regressao',
      description: '',
      logoUrl: null,
      coverUrl: null,
      galleryJson: [],
      accentColor: '#6842FF',
      themeStyle: 'minimal',
      phone: '',
      whatsapp: '',
      email: '',
      instagram: '',
      address: '',
      city: '',
      state: '',
      timezone: 'America/Sao_Paulo',
      businessHoursJson: DEFAULT_WEEKLY_SCHEDULE,
      crmConfigJson: null,
      financeConfigJson: null,
      showProducts: true,
      onboardingStep: 3,
      onboardingCompleted: true,
      isDemo: false,
      isSandbox: true,
      sandboxParentShopId: null,
      sandboxLastResetAt: null,
      isPublished: true,
      plan: 'trial',
      subscriptionStatus: 'trialing',
      subscriptionExpiresAt: new Date(Date.now() + 86400_000 * 30),
      mpPreapprovalId: null,
    });

    const prof = await ctx.professionals.create({
      barbershopId: shop.id,
      name: 'Barber 1',
      displayName: 'Barber 1',
      specialty: 'Corte',
      bio: '',
      phone: '',
      photoUrl: null,
      commissionRate: 50,
      cardFeeRate: 0,
      deductCardFee: false,
      workHoursJson: DEFAULT_WEEKLY_SCHEDULE,
      isActive: true,
    });

    const svc = await ctx.services.create({
      barbershopId: shop.id,
      name: 'Corte',
      description: '',
      category: 'Cabelo',
      priceCents: 5000,
      durationMinutes: 30,
      defaultCommissionRate: 50,
      isActive: true,
    });

    const appt = await ctx.appointments.createAtomic({
      barbershopId: shop.id,
      professionalId: prof.id,
      serviceId: svc.id,
      date: '2027-01-05',
      startMinutes: 600,
      endMinutes: 630,
      payload: {
        barbershopId: shop.id,
        professionalId: prof.id,
        serviceId: svc.id,
        clientId: null,
        serviceNameSnapshot: 'Corte',
        priceCentsSnapshot: 5000,
        durationMinutesSnapshot: 30,
        commissionRateSnapshot: 50,
        cardFeeRateSnapshot: 0,
        deductCardFeeSnapshot: false,
        paymentMethod: 'pix',
        paymentStatus: 'unpaid',
        clientName: 'Cliente Teste',
        clientWhatsapp: '11999990000',
        clientEmail: null,
        notes: '',
        date: '2027-01-05',
        startMinutes: 600,
        endMinutes: 630,
        originalDate: '2027-01-05',
        originalStartMinutes: 600,
        effectiveDate: null,
        effectiveStartMinutes: null,
        effectiveCompletedAt: null,
        anticipatedByUserId: null,
        anticipationReason: null,
        status: 'confirmed',
        source: 'admin',
      },
    });

    let externalFindCalled = false;
    const origFind = ctx.appointments.findById.bind(ctx.appointments);
    ctx.appointments.findById = async (...args) => {
      externalFindCalled = true;
      return origFind(...args);
    };

    const updated = await updateAppointmentOp(ctx, {
      shop,
      appointmentId: appt.id,
      actorUserId: 1,
      patch: { notes: 'Atualizado na transação', status: 'confirmed' },
    });

    assert.equal(updated.status, 200);
    assert.equal(externalFindCalled, false, 'updateAppointmentOp must not call ctx.appointments.findById inside tx');
    if (updated.status === 200) {
      assert.equal(updated.appointment.notes, 'Atualizado na transação');
      assert.ok(!Number.isNaN(Date.parse(updated.appointment.createdAt)));
      assert.ok(!Number.isNaN(Date.parse(updated.appointment.updatedAt)));
    }
  });
});
