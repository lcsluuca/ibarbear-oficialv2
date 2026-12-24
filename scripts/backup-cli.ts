import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getEnvConfig } from '../src/config/env.ts';
import {
  exportFirestoreBackup,
  verifyAndRestoreFirestoreBackup,
  type FirestoreLogicalBackup,
} from '../src/database/migrations/backupRestore.ts';
import { getHomologFirestoreDriver } from '../src/database/providers/firestore/client.ts';

async function main() {
  const args = new Set(process.argv.slice(2));
  const shopArg = process.argv.find((a) => a.startsWith('--shop='));
  const fileArg = process.argv.find((a) => a.startsWith('--file='));
  const shopId = shopArg ? Number(shopArg.split('=')[1]) : undefined;
  const forceEngine = args.has('--engine');

  const cfg = getEnvConfig();
  if (cfg.isProduction) {
    console.error('BLOQUEADO: backup-cli de homologação não opera em produção.');
    process.exit(1);
  }

  const driver = getHomologFirestoreDriver({ forceEngine });

  if (args.has('--export')) {
    const outFile =
      fileArg?.split('=')[1] ||
      `storage/backups/firestore-backup-${shopId ? `shop-${shopId}` : 'full'}-${Date.now()}.json`;
    const backup = await exportFirestoreBackup({
      driver,
      barbershopId: shopId,
      outputFile: outFile,
    });
    console.log(
      JSON.stringify(
        {
          action: 'export',
          outputFile: outFile,
          scope: backup.scope,
          barbershopId: backup.barbershopId,
          documentCount: backup.documentCount,
          sha256: backup.sha256,
          estimatedSparkReadUnits: backup.estimatedSparkReadUnits,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (args.has('--restore')) {
    if (!fileArg) {
      console.error('Informe --file=<caminho.json> para restaurar.');
      process.exit(1);
    }
    if (!args.has('--confirm-nonprod')) {
      console.error('Restauração requer --confirm-nonprod.');
      process.exit(1);
    }
    const raw = await fs.readFile(path.resolve(process.cwd(), fileArg.split('=')[1]), 'utf8');
    const parsed = JSON.parse(raw) as FirestoreLogicalBackup;
    const outcome = await verifyAndRestoreFirestoreBackup({
      driver,
      backup: parsed,
      dryRun: args.has('--dry-run'),
    });
    console.log(JSON.stringify({ action: 'restore', ...outcome }, null, 2));
    return;
  }

  console.error(
    'Uso: tsx scripts/backup-cli.ts [--export [--shop=ID] [--file=...]] | [--restore --file=... --confirm-nonprod [--dry-run]] [--engine]',
  );
  process.exit(1);
}

main().catch((err) => {
  console.error('Erro no CLI de backup:', err instanceof Error ? err.message : err);
  process.exit(1);
});
