import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  decodeCursor,
  encodeCursor,
  hashUniqueKey,
  toIntegerCents,
} from '../database/adapters/firestoreAdapters.ts';
import {
  exportFirestoreBackup,
  verifyAndRestoreFirestoreBackup,
} from '../database/migrations/backupRestore.ts';
import { TransactionalFirestoreEngine } from '../database/providers/firestore/client.ts';
import { createFirestoreDatabaseContext } from '../database/providers/firestore/repositories.ts';
import { LocalPersistentStorageProvider } from '../database/storage/storageProvider.ts';
import { bookAppointmentFirestoreAtomic } from '../database/transactions/bookingTransaction.ts';
import {
  closeCashRegisterFirestoreAtomic,
  openCashRegisterFirestoreAtomic,
} from '../database/transactions/cashRegisterTransaction.ts';
import { createPosOrderFirestoreAtomic } from '../database/transactions/posFinancialTransaction.ts';
import { refundOrderFirestoreAtomic } from '../database/transactions/refundTransaction.ts';
import {
  assertIntegerCents,
  assertNoRawBase64Image,
  assertTenantOwnership,
} from '../database/validators/databaseValidators.ts';
import { DEFAULT_WEEKLY_SCHEDULE } from '../database/shared/constants.ts';

describe('iBarbear 4.0 Firebase Edition - Unit & Transaction Contracts', () => {
  it('validates integer cents, Base64 guard, cursor encoding, and tenant ownership', () => {
    assert.equal(assertIntegerCents(1500, 'amount'), 1500);
    assert.throws(() => assertIntegerCents(12.5, 'amount'));
    assert.throws(() => assertIntegerCents(-10, 'amount'));
    assert.equal(toIntegerCents(49.9), 50);

    assert.throws(() => assertNoRawBase64Image('data:image/png;base64,AAAA'));
    assert.doesNotThrow(() => assertNoRawBase64Image('/api/storage/public/shop_1/logos/1.png'));

    assert.throws(() => assertTenantOwnership(1, 2, 'comanda'));
    const cur = encodeCursor(42);
    assert.equal(decodeCursor(cur), '42');
    assert.match(hashUniqueKey('user_email', 'TEST@ibarbear.app'), /^user_email_/);
  });

  it('enforces strict read-before-write and atomic rollback in TransactionalFirestoreEngine', async () => {
    const engine = new TransactionalFirestoreEngine();
    await engine.doc('barbershops/1/products/1').set({ id: 1, stockQuantity: 3 });

    await assert.rejects(() =>
      engine.runTransaction(async (tx) => {
        tx.set(engine.doc('barbershops/1/products/2'), { id: 2, stockQuantity: 5 });
        await tx.get(engine.doc('barbershops/1/products/1'));
      }),
    );

    await assert.rejects(() =>
      engine.runTransaction(async (tx) => {
        const snap = await tx.get(engine.doc('barbershops/1/products/1'));
        tx.update(engine.doc('barbershops/1/products/1'), {
          stockQuantity: Number(snap.data()!['stockQuantity']) - 1,
        });
        throw new Error('simulated mid-tx failure');
      }),
    );

    const afterRollback = await engine.doc('barbershops/1/products/1').get();
    assert.equal(afterRollback.data()!['stockQuantity'], 3);
  });

  it('prevents parallel double-booking and concurrent last-unit oversell', async () => {
    const engine = new TransactionalFirestoreEngine();
    const ctx = createFirestoreDatabaseContext(engine);

    const owner = await ctx.users.create({
      uid: 'u1',
      email: 'owner@test.app',
      name: 'Owner',
      passwordHash: null,
      emailVerified: true,
      role: 'owner',
      avatarUrl: null,
      tokenVersion: 1,
      failedLoginAttempts: 0,
      lockedUntil: null,
      passwordChangedAt: null,
    });

    const shop = await ctx.barbershops.create({
      ownerId: owner.id,
      name: 'Barbearia Alpha',
      slug: 'barbearia-alpha',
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
      subscriptionExpiresAt: new Date(Date.now() + 86400000 * 30),
      mpPreapprovalId: null,
    });

    const prof = await ctx.professionals.create({
      barbershopId: shop.id,
      name: 'Carlos',
      displayName: 'Carlos',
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
      name: 'Corte Degradê',
      description: '',
      category: 'Cabelo',
      priceCents: 5000,
      durationMinutes: 45,
      defaultCommissionRate: 50,
      isActive: true,
    });

    const prod = await ctx.products.create({
      barbershopId: shop.id,
      name: 'Pomada Matte',
      category: 'Finalização',
      description: '',
      photoUrl: null,
      barcode: null,
      costCents: 2000,
      priceCents: 4500,
      stockQuantity: 1,
      minStock: 1,
      isActive: true,
      showOnPublic: true,
    });

    // Future Tuesday date so business hours are open
    const futureTuesday = '2027-01-05';
    const bookingResults = await Promise.allSettled([
      bookAppointmentFirestoreAtomic(engine, {
        barbershopId: shop.id,
        professionalId: prof.id,
        serviceId: svc.id,
        clientName: 'João 1',
        clientWhatsapp: '11999990001',
        date: futureTuesday,
        startMinutes: 600,
      }),
      bookAppointmentFirestoreAtomic(engine, {
        barbershopId: shop.id,
        professionalId: prof.id,
        serviceId: svc.id,
        clientName: 'João 2',
        clientWhatsapp: '11999990002',
        date: futureTuesday,
        startMinutes: 615, // partial overlap!
      }),
    ]);

    assert.equal(bookingResults.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(bookingResults.filter((r) => r.status === 'rejected').length, 1);

    const reg = await openCashRegisterFirestoreAtomic(engine, {
      barbershopId: shop.id,
      openingBalanceCents: 10000,
      actorUserId: owner.id,
      actorName: owner.name,
    });
    assert.equal(reg.status, 'open');

    const posResults = await Promise.allSettled([
      createPosOrderFirestoreAtomic(engine, {
        barbershopId: shop.id,
        type: 'pos',
        items: [{ itemType: 'product', productId: prod.id, quantity: 1 }],
        payments: [{ method: 'cash', amountCents: 4500, tenderedCents: 5000 }],
      }),
      createPosOrderFirestoreAtomic(engine, {
        barbershopId: shop.id,
        type: 'pos',
        items: [{ itemType: 'product', productId: prod.id, quantity: 1 }],
        payments: [{ method: 'pix', amountCents: 4500 }],
      }),
    ]);

    const fulfilledOrder = posResults.find((r) => r.status === 'fulfilled');
    assert.ok(fulfilledOrder && fulfilledOrder.status === 'fulfilled');
    assert.equal(posResults.filter((r) => r.status === 'rejected').length, 1);

    const prodAfter = await ctx.products.findById(shop.id, prod.id);
    assert.equal(prodAfter?.stockQuantity, 0);

    // Refund restores stock once and reverses order
    const refund = await refundOrderFirestoreAtomic(engine, {
      barbershopId: shop.id,
      orderId: fulfilledOrder.value.id,
      mode: 'full',
      reason: 'Cliente desistiu',
    });
    assert.equal(refund.restockedUnits, 1);
    const prodRestocked = await ctx.products.findById(shop.id, prod.id);
    assert.equal(prodRestocked?.stockQuantity, 1);

    const closed = await closeCashRegisterFirestoreAtomic(engine, {
      barbershopId: shop.id,
      cashRegisterId: reg.id,
      countedCashCents: 10000,
    });
    assert.equal(closed.status, 'closed');
    assert.equal(closed.divergenceCents, 0);
  });

  it('offloads images cleanly via StorageProvider and verifies logical backup SHA-256 integrity', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ibarbear-storage-'));
    try {
      const storage = new LocalPersistentStorageProvider(tmpDir);
      const tinyPng =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8X8AAAAASUVORK5CYII=';

      await assert.rejects(() =>
        storage.saveBase64Image({
          barbershopId: 1,
          folder: 'cut_photos',
          entityId: 9,
          dataUriOrBase64: tinyPng,
          consentGranted: false,
          isPrivate: true,
        }),
      );

      const saved = await storage.saveBase64Image({
        barbershopId: 1,
        folder: 'cut_photos',
        entityId: 9,
        dataUriOrBase64: tinyPng,
        consentGranted: true,
        isPrivate: true,
      });
      assert.match(saved.publicUrl, /^\/api\/storage\/private\/shop_1\/cut_photos\//);
      const readBack = await storage.readObject(saved.objectKey);
      assert.ok(readBack && readBack.length > 0);

      const engine = new TransactionalFirestoreEngine();
      await engine.doc('barbershops/1').set({ id: 1, name: 'Teste', createdAt: new Date() });
      const backup = await exportFirestoreBackup({ driver: engine, barbershopId: 1 });
      assert.equal(backup.documentCount, 1);

      engine.clear();
      const restored = await verifyAndRestoreFirestoreBackup({ driver: engine, backup });
      assert.equal(restored.integrityValid, true);
      assert.equal(restored.restoredCount, 1);
      const shopAfter = await engine.doc('barbershops/1').get();
      assert.equal(shopAfter.data()?.['name'], 'Teste');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
