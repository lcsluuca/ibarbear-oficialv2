# iBarbear Studio 4.0.0-beta.1 — Modelo de Dados Cloud Firestore (33 Tabelas -> Coleções)

## 1. Convenções Globais do Modelo

- **Valores monetários**: todos os preços, custos, descontos, gorjetas, taxas, recebíveis, comissões e saldos são armazenados como **inteiros em centavos (`*Cents`)** — zero aritmética float.
- **Taxas percentuais**: representadas em **basis points (`*Bps`)** (ex.: `299` = `2,99%`).
- **Datas e Timestamps**: strings ISO-8601 (`YYYY-MM-DD` para datas contábeis/agenda e timestamps UTC ISO ou Firestore `Timestamp` na persistência nativa).
- **Rastreabilidade de migração**: documentos migrados preservam `legacyId: number` e `barbershopId: number`.
- **Anti-bloat Spark**: documentos grandes de mídia (Base64) são proibidos no Firestore (`assertNoRawBase64ForFirestore`); apenas URLs/caminhos do `StorageProvider` são persistidos.

---

## 2. Matriz Completa das 33 Tabelas PostgreSQL -> Firestore

| # | Tabela PostgreSQL (`src/db/schema.ts`) | Caminho no Firestore | Tipo / Cardinalidade | Índices / Unicidade | Regra & Limite Transacional |
| :- | :--- | :--- | :--- | :--- | :--- |
| 1 | `users` | `users/{userId}` | Coleção raiz | `uniqueConstraints/user_email_{hash}` | Sem `passwordHash`/tokens; leitura/escrita restrita ao próprio usuário |
| 2 | `barbershops` | `barbershops/{shopId}` | Coleção raiz (Tenant) | `uniqueConstraints/shop_slug_{slug}` | Leitura pública restrita a vitrine publicada (`publicProfile` / server-gated); escrita por owner/gerente |
| 3 | `professionals` | `barbershops/{shopId}/professionals/{profId}` | Subcoleção | `isActive` | Escrita por owner/gerente |
| 4 | `team_members` | `barbershops/{shopId}/teamMembers/{memberId}` | Subcoleção | `userId`, `isActive` | Governança RBAC do tenant |
| 5 | `clients` | `barbershops/{shopId}/clients/{clientId}` | Subcoleção | `uniqueConstraints/client_phone_{shopId}_{phone}`, `createdAt` | Paginação por cursor; proteção `creditBalanceCents >= 0` |
| 6 | `services` | `barbershops/{shopId}/services/{serviceId}` | Subcoleção | `isActive` | Escrita restrita ao tenant |
| 7 | `products` | `barbershops/{shopId}/products/{productId}` | Subcoleção | `sku`, `isActive` | Controle atômico de `stockQuantity` no PDV e estorno |
| 8 | `stock_movements` | `barbershops/{shopId}/stockMovements/{movId}` | Subcoleção append-only | `productId`, `createdAt` | Imutável (nunca editável/deletável) |
| 9 | `appointments` | `barbershops/{shopId}/appointments/{apptId}` | Subcoleção | `date`, `professionalId`, `status` | Lock determinístico em `slotReservations/{profId}_{date}` |
| 10 | `cash_registers` | `barbershops/{shopId}/cashRegisters/{regId}` | Subcoleção | `status`, `openedAt` | Lock de caixa único aberto em `settings/activeCashRegister` |
| 11 | `cash_movements` | `barbershops/{shopId}/cashMovements/{movId}` | Subcoleção append-only | `cashRegisterId`, `correlationId` | Idempotente por `correlationId` dentro de transação |
| 12 | `orders` | `barbershops/{shopId}/orders/{orderId}` | Subcoleção (agregado) | `status`, `effectiveDate`, `createdAt` | Agrega `items[]` e `payments[]` + resumo em `financialSummaries` |
| 13 | `order_items` | **Embutido** em `orders/{orderId}.items[]` | Subdocumento em array | — | Snapshot imutável de preço, custo e comissão no momento da venda |
| 14 | `order_payments` | **Embutido** em `orders/{orderId}.payments[]` + projeção `barbershops/{shopId}/payments/{payId}` | Subdocumento + projeção para recebíveis | `settlementStatus`, `expectedSettlementDate` | Permite conciliar D+N e estornos parciais sem duplicar |
| 15 | `expense_categories` | `barbershops/{shopId}/expenseCategories/{catId}` | Subcoleção | `dreGroup`, `isActive` | Base para DRE gerencial |
| 16 | `financial_entries` | `barbershops/{shopId}/financialEntries/{entryId}` | Subcoleção | `type`, `status`, `dueDate` | Contas a pagar/receber e despesas recorrentes |
| 17 | `commission_rules` | `barbershops/{shopId}/commissionRules/{ruleId}` | Subcoleção | `professionalId`, `serviceId`, `productId` | Precedência de regra preservada |
| 18 | `commission_payouts` | `barbershops/{shopId}/commissionPayouts/{payoutId}` | Subcoleção | `professionalId`, `paidAt` | Gerado atomicamente com despesa e movimento de caixa |
| 19 | `financial_goals` | `barbershops/{shopId}/financialGoals/{goalId}` | Subcoleção | `monthKey` | Metas mensais de faturamento/receita |
| 20 | `gift_cards` | `barbershops/{shopId}/giftCards/{cardId}` | Subcoleção | `code`, `status` | Saldo controlado atomicamente (`balanceCents >= 0`) |
| 21 | `client_cut_photos` | `barbershops/{shopId}/cutPhotos/{photoId}` | Subcoleção | `clientId`, `createdAt` | **Proibido Base64**: grava apenas `storagePath` + `consentGranted` |
| 22 | `client_activity_notes` | `barbershops/{shopId}/clientNotes/{noteId}` | Subcoleção | `clientId`, `createdAt` | Histórico CRM isolado ao tenant |
| 23 | `subscription_payments` | `barbershops/{shopId}/subscriptionPayments/{subId}` | Subcoleção | `mpPaymentId`, `status` | Idempotência via `webhookEvents/{eventKey}` |
| 24 | `support_tickets` | `barbershops/{shopId}/supportTickets/{ticketId}` | Subcoleção | `status`, `createdAt` | Leitura restrita ao tenant e `platformAdmins` |
| 25 | `audit_logs` | `barbershops/{shopId}/auditLogs/{logId}` | Subcoleção append-only | `createdAt`, `action` | **Estritamente imutável** (`update/delete` bloqueados nas Security Rules) |
| 26 | `integrity_reports` | `barbershops/{shopId}/integrityReports/{repId}` | Subcoleção append-only | `createdAt` | Relatórios das 40 verificações de integridade |
| 27 | `client_error_logs` | `system/telemetry/clientErrors/{errId}` | Coleção técnica sanitizada | `createdAt`, `barbershopId` | Acesso apenas servidor / `platformAdmins` |
| 28 | `platform_config` | `platformConfig/{key}` | Coleção de plataforma | `key` | Preços e parâmetros comerciais |
| 29 | `admin_accounts` | `platformAdmins/{adminId}` (sem segredos) | Coleção de plataforma | `uniqueConstraints/admin_email_{email}` | **Exclui** `passwordHash`, `mfaSecretEnc` e códigos de recuperação |
| 30 | `user_sessions` | `sessions/{sessionId}` | Coleção técnica de sessão | `userId`, `expiresAt` | **Não migrada** do PostgreSQL; acesso apenas via Admin SDK |
| 31 | `auth_tokens` | **Excluída da migração** (descartável) | Efêmera / servidor | — | Nunca sincronizada ao Firestore na migração |
| 32 | `rate_limit_buckets` | `rateLimits/{bucketKey}` | Coleção técnica | `windowExpiresAt` | Acesso apenas via Admin SDK no backend |
| 33 | `system_logs` | `system/telemetry/logs/{logId}` | Coleção técnica append-only | `ts`, `level` | Acesso apenas servidor / `platformAdmins` |

---

## 3. Coleções Auxiliares Próprias do Modelo Firestore

Além das 33 tabelas originais, o Firestore utiliza 4 coleções/documentos estruturais para garantir atomicidade e baixo consumo de leituras Spark:

1. `barbershops/{shopId}/slotReservations/{profId}_{YYYY-MM-DD}` — Lista de intervalos reservados do dia para lock transacional em 1 leitura.
2. `barbershops/{shopId}/settings/activeCashRegister` — Documento sentinela garantindo no máximo 1 caixa aberto simultaneamente por barbearia.
3. `barbershops/{shopId}/financialSummaries/{YYYY-MM-DD}` — Resumo diário pré-agregado de vendas, recebimentos líquidos, troco e quantidade de comandas (reduz drasticamente leituras de dashboard).
4. `uniqueConstraints/{key}` e `barbershops/{shopId}/webhookEvents/{key}` — Índices determinísticos de unicidade e idempotência de webhooks.

---

## 4. Índices Compostos (`firestore.indexes.json`)

O arquivo `/firestore.indexes.json` define os índices compostos necessários para agenda por profissional/data, fluxo de caixa por `effectiveDate`, contas AP/AR por `status + dueDate`, recebíveis D+N por `settlementStatus + expectedSettlementDate`, movimentações de caixa por `cashRegisterId` e auditoria cronológica.

---

## 5. Riscos Conhecidos e Controles Aplicados

| Risco | Mitigação Implementada |
| :--- | :--- |
| Limite de 1 MiB por documento / Base64 grande | Validador bloqueia Base64 antes de gravar; `StorageProvider` extrai mídia para armazenamento local/externo |
| Contenção de escrita em `financialSummaries` ou `slotReservations` | Particionamento por dia e por `(profId, data)` evitando hotspots globais |
| Leituras excessivas em dashboards no plano Spark | Projeção `financialSummaries/{YYYY-MM-DD}` + paginação por cursor (`limit` + `startAfter`) |
| Falta de UNIQUE nativo no Firestore | Coleção `uniqueConstraints` escrita dentro da mesma `runTransaction` |
