# iBarbear Studio 4.0.0-beta.1 — Guia de Migração PostgreSQL -> Firestore

## 1. Estratégia Incremental e Não-Destrutiva

A migração do iBarbear Studio foi desenhada para ser **somente leitura na origem (PostgreSQL)**, **idempotente no destino (Firestore)**, **auditável linha a linha** e **restrita exclusivamente a ambientes de não-produção** nesta Fase 1.

Nenhum registro PostgreSQL é excluído, alterado ou truncado durante análise, dry-run, migração controlada ou reconciliação.

---

## 2. Comandos CLI Disponíveis (`package.json`)

| Script | Comando Interno | Efeito no PostgreSQL | Efeito no Firestore |
| :--- | :--- | :--- | :--- |
| `npm run migration:analyze` | `tsx scripts/migration-cli.ts --analyze` | Somente leitura | Nenhum (0 escritas) |
| `npm run migration:report` | `tsx scripts/migration-cli.ts --report` | Somente leitura | Nenhum (0 escritas) |
| `npm run migration:dry-run` | `tsx scripts/migration-cli.ts --dry-run` | Somente leitura | Simulação em memória (0 escritas reais) |
| `npm run migration:test` | `tsx scripts/migration-cli.ts --test --confirm-nonprod` | Somente leitura | Grava no Firestore Emulator ou engine de homologação (`APP_ENV != production`) |
| `npm run migration:validate` | `tsx scripts/migration-cli.ts --validate` | Somente leitura | Compara 15 métricas financeiras e de contagem (`diff === 0`) |

> **Trava de Segurança**: `--test` exige explicitamente `--confirm-nonprod` e recusa execução se `APP_ENV=production` ou `NODE_ENV=production`. Também aceita `--shop=<id>` para migrar uma única barbearia por vez.

---

## 3. Fluxo de Dados e Transformações

1. **Inspeção de Origem (`analyzePostgresDataset`)**:
   - Varre todas as **33 tabelas** definidas em `src/db/schema.ts`.
   - Detecta órfãos potenciais (`appointmentsWithoutShop`, `ordersWithoutShop`, `clientsWithoutShop`), imagens Base64 em `client_cut_photos` e calcula a estimativa de escritas e bytes no Firestore.
   - **Medição real no banco de desenvolvimento atual**:
     - `33` tabelas mapeadas;
     - `704` registros totais após execução dos testes (`675` antes da suíte final `test:400` / `646` na primeira leitura);
     - `625` escritas estimadas (~`522 KB`), bem abaixo do limite Spark de `20.000` escritas/dia e `1 GiB`;
     - `0` órfãos detectados.

2. **Sanitização e Exclusão Estrita de Segredos (`SENSITIVE_EXCLUDED_FIELDS`)**:
   Os seguintes campos e tabelas **nunca são copiados para o Firestore**:
   - `users.passwordHash`, `users.verificationToken`, `users.resetToken`, `users.resetTokenExpiresAt`
   - `adminAccounts.passwordHash`, `adminAccounts.mfaSecretEnc`, `adminAccounts.mfaRecoveryHashesJson`
   - `userSessions` (toda a tabela — exige reautenticação segura no destino)
   - `authTokens` (toda a tabela — tokens efêmeros/descartáveis)
   - `rateLimitBuckets` (estado transitório por janela)
   - `clientCutPhotos.imageData` (Base64 bruto proibido no Firestore; descarregado para `StorageProvider` e substituído por `storagePath` + `imageUrl`)

3. **Conversões Estruturais de Modelo**:
   - `orders` incorpora `order_items` (`items[]`) e `order_payments` (`payments[]`) para leituras em 1 documento.
   - `appointments` popula `slotReservations/{profId}_{YYYY-MM-DD}` para locking transacional.
   - `clients.normalizedPhone` e `users.email` / `barbershops.slug` / `platformAdmins.email` criam documentos determinísticos em `uniqueConstraints` para garantir unicidade sem chaves SQL.
   - Cada documento migrado recebe `legacyId` preservando o ID numérico original para rastreabilidade e reexecução idempotente (`CT-136`).

4. **Offloading de Imagens Base64 (`StorageProvider`)**:
   - Imagens `data:image/...;base64,...` em logos, capas, produtos, profissionais ou fotos de corte (`cut_photos`) são convertidas em arquivos físicos via `LocalPersistentStorageProvider` (ou URL externa) antes de gravar o documento no Firestore.
   - Para `cut_photos`, `consentGranted === true` é obrigatório (`CT-131`); fotos sem consentimento explícito são bloqueadas.

---

## 4. Reconciliação Financeira e de Integridade (`src/database/migrations/reconciler.ts`)

Após a execução controlada (`CT-134`), `reconcilePostgresAndFirestore()` verifica **15 métricas com tolerância zero (`diff === 0`)**:

1. `clients_count`
2. `professionals_count`
3. `services_count`
4. `appointments_count`
5. `products_count`
6. `stock_total_quantity`
7. `orders_count`
8. `gross_revenue_cents`
9. `net_revenue_cents`
10. `pending_payables_cents`
11. `pending_receivables_cents`
12. `commissions_net_cents`
13. `cash_flow_net_cents`
14. `refunds_total_cents`
15. `subscriptions_approved_cents`

Na validação `CT-135` executada neste ambiente (`286` documentos gravados no `TransactionalFirestoreEngine` a partir da base dev), todas as **15 métricas apresentaram diferença exata `0`** e `orphansDetected = 0`.
