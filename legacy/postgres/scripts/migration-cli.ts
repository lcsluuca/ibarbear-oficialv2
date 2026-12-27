import 'dotenv/config';
import { getEnvConfig } from '../src/config/env.ts';
import {
  analyzePostgresDataset,
  migratePostgresToFirestore,
} from '../src/database/migrations/postgresToFirestore.ts';
import { reconcilePostgresAndFirestore } from '../src/database/migrations/reconciler.ts';
import { getHomologFirestoreDriver } from '../src/database/providers/firestore/client.ts';

async function main() {
  const args = new Set(process.argv.slice(2));
  const shopArg = process.argv.find((a) => a.startsWith('--shop='));
  const shopId = shopArg ? Number(shopArg.split('=')[1]) : undefined;
  const forceEngine = args.has('--engine');

  const cfg = getEnvConfig();
  if (cfg.isProduction) {
    console.error(
      'BLOQUEADO: migration-cli não executa gravações em produção durante a Fase 1.',
    );
    if (!args.has('--analyze') && !args.has('--report')) {
      process.exit(1);
    }
  }

  if (args.has('--analyze') || args.has('--report') || process.argv.length <= 2) {
    const analysis = await analyzePostgresDataset(shopId);
    console.log(JSON.stringify({ command: 'analyze', ...analysis }, null, 2));
    return;
  }

  const driver = getHomologFirestoreDriver({ forceEngine });

  if (args.has('--dry-run')) {
    const dryReport = await migratePostgresToFirestore({
      driver,
      dryRun: true,
      barbershopId: shopId,
    });
    console.log(JSON.stringify(dryReport, null, 2));
    return;
  }

  if (args.has('--test') || args.has('--execute')) {
    if (!args.has('--confirm-nonprod')) {
      console.error(
        'Modo de gravação exige --confirm-nonprod para garantir execução exclusiva em homologação/teste.',
      );
      process.exit(1);
    }
    const execReport = await migratePostgresToFirestore({
      driver,
      dryRun: false,
      barbershopId: shopId,
    });
    const rec = await reconcilePostgresAndFirestore(driver, shopId);
    console.log(
      JSON.stringify(
        {
          migration: execReport,
          reconciliation: rec,
          quota: driver.quota.getReport(),
        },
        null,
        2,
      ),
    );
    return;
  }

  if (args.has('--validate')) {
    const rec = await reconcilePostgresAndFirestore(driver, shopId);
    console.log(JSON.stringify({ reconciliation: rec, quota: driver.quota.getReport() }, null, 2));
    if (!rec.allMatchedZeroDiff) {
      process.exit(2);
    }
    return;
  }

  console.error(
    'Uso: tsx scripts/migration-cli.ts [--analyze | --dry-run | --test --confirm-nonprod | --validate | --report] [--shop=ID] [--engine]',
  );
  process.exit(1);
}

main().catch((err) => {
  console.error('Erro no CLI de migração:', err instanceof Error ? err.message : err);
  process.exit(1);
});
