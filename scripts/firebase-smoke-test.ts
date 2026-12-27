import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  getNamedFirestoreInstance,
  STANDALONE_FIREBASE_PROJECT_ID,
  STANDALONE_FIRESTORE_DATABASE_ID,
} from '../src/database/providers/firestore/connection.ts';

/**
 * Controlled Smoke Test for Official Standalone Firestore Database (ibarbear / (default)).
 *
 * SAFETY GATE:
 * This script is PREPARED and MUST NOT run automatically.
 * To execute it intentionally during authorized homologation, BOTH are required:
 *   1. CLI flag: --authorize-real-write
 *   2. Environment variable: ALLOW_REAL_FIREBASE_SMOKE_TEST=true
 *
 * All created documents use an isolated prefix `homolog_smoke_<runId>` and
 * ONLY those exact documents are deleted in the finally block.
 */
async function main() {
  const args = new Set(process.argv.slice(2));
  const authorizedFlag = args.has('--authorize-real-write');
  const authorizedEnv = process.env['ALLOW_REAL_FIREBASE_SMOKE_TEST'] === 'true';

  if (!authorizedFlag || !authorizedEnv) {
    console.error(
      JSON.stringify(
        {
          command: 'firebase:smoke-test',
          status: 'BLOCKED_SAFETY_GATE',
          writesPerformed: 0,
          reason:
            'Execução bloqueada por segurança. Este script cria e remove registros fictícios no Firestore real ibarbear/(default) e exige --authorize-real-write + ALLOW_REAL_FIREBASE_SMOKE_TEST=true.',
          targetProjectId: STANDALONE_FIREBASE_PROJECT_ID,
          targetDatabaseId: STANDALONE_FIRESTORE_DATABASE_ID,
        },
        null,
        2,
      ),
    );
    process.exit(1);
  }

  const runId = `homolog_smoke_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const { db, target } = getNamedFirestoreInstance({
    overrideProjectId: STANDALONE_FIREBASE_PROJECT_ID,
    overrideDatabaseId: STANDALONE_FIRESTORE_DATABASE_ID,
    requireOfficialMatch: false,
    forbidEmulator: true,
    appName: 'ibarbear-standalone-smoke-test',
  });

  const createdPaths: string[] = [];
  const shopRef = db.doc(`barbershops/${runId}`);
  const profRef = db.doc(`barbershops/${runId}/professionals/${runId}_prof`);
  const svcRef = db.doc(`barbershops/${runId}/services/${runId}_svc`);
  const clientRef = db.doc(`barbershops/${runId}/clients/${runId}_client`);
  const apptRef = db.doc(`barbershops/${runId}/appointments/${runId}_appt`);
  const orderRef = db.doc(`barbershops/${runId}/orders/${runId}_order`);

  try {
    const now = new Date();
    // 1. Create fictitious isolated barbershop
    await shopRef.create({
      id: runId,
      name: `Homolog Smoke ${runId}`,
      slug: runId,
      isSandbox: true,
      isHomologSmoke: true,
      smokeRunId: runId,
      plan: 'trial',
      subscriptionStatus: 'trialing',
      createdAt: now,
    });
    createdPaths.push(shopRef.path);

    // 2. Create fictitious professional, service, client, appointment
    await profRef.create({
      id: `${runId}_prof`,
      barbershopId: runId,
      name: 'Barbeiro Fictício Smoke',
      commissionRate: 50,
      isActive: true,
      smokeRunId: runId,
      createdAt: now,
    });
    createdPaths.push(profRef.path);

    await svcRef.create({
      id: `${runId}_svc`,
      barbershopId: runId,
      name: 'Corte Fictício Smoke',
      priceCents: 6000,
      durationMinutes: 40,
      isActive: true,
      smokeRunId: runId,
      createdAt: now,
    });
    createdPaths.push(svcRef.path);

    await clientRef.create({
      id: `${runId}_client`,
      barbershopId: runId,
      name: 'Cliente Fictício Smoke',
      whatsapp: '00000000000',
      normalizedPhone: '00000000000',
      status: 'active',
      smokeRunId: runId,
      createdAt: now,
    });
    createdPaths.push(clientRef.path);

    await apptRef.create({
      id: `${runId}_appt`,
      barbershopId: runId,
      professionalId: `${runId}_prof`,
      serviceId: `${runId}_svc`,
      clientId: `${runId}_client`,
      date: '2027-01-15',
      startMinutes: 600,
      endMinutes: 640,
      priceCentsSnapshot: 6000,
      status: 'confirmed',
      smokeRunId: runId,
      createdAt: now,
    });
    createdPaths.push(apptRef.path);

    // 3. Read back all records
    const [shopSnap, apptSnap] = await Promise.all([shopRef.get(), apptRef.get()]);
    assert.equal(shopSnap.exists, true);
    assert.equal(apptSnap.exists, true);

    // 4. Update appointment
    await apptRef.update({ status: 'completed', updatedAt: new Date() });
    const apptUpdated = await apptRef.get();
    assert.equal(apptUpdated.data()?.['status'], 'completed');

    // 5. Simulate sale order and validate integer cent financial consistency
    await orderRef.create({
      id: `${runId}_order`,
      barbershopId: runId,
      appointmentId: `${runId}_appt`,
      subtotalCents: 6000,
      discountCents: 1000,
      totalCents: 5000,
      paidCents: 5000,
      balanceCents: 0,
      status: 'paid',
      smokeRunId: runId,
      createdAt: new Date(),
    });
    createdPaths.push(orderRef.path);

    const ordSnap = await orderRef.get();
    const ordData = ordSnap.data()!;
    assert.equal(
      Number(ordData['subtotalCents']) - Number(ordData['discountCents']),
      Number(ordData['totalCents']),
    );
    assert.equal(Number(ordData['totalCents']) - Number(ordData['paidCents']), 0);

    console.log(
      JSON.stringify(
        {
          command: 'firebase:smoke-test',
          status: 'PASSED_AND_CLEANING_UP',
          runId,
          projectId: target.projectId,
          databaseId: target.databaseId,
          createdDocumentsCount: createdPaths.length,
        },
        null,
        2,
      ),
    );
  } finally {
    // 6. Strictly remove ONLY the exact documents created by this run (reverse order)
    let deletedCount = 0;
    for (const docPath of [...createdPaths].reverse()) {
      try {
        await db.doc(docPath).delete();
        deletedCount += 1;
      } catch {
        console.error(`Falha ao limpar documento de smoke test: ${docPath}`);
      }
    }
    console.log(
      JSON.stringify({
        cleanup: 'completed',
        runId,
        deletedDocumentsCount: deletedCount,
      }),
    );
  }
}

main().catch((err) => {
  console.error(
    JSON.stringify({
      command: 'firebase:smoke-test',
      status: 'FAILED',
      error: err instanceof Error ? err.message : 'unknown error',
    }),
  );
  process.exit(1);
});
