# Plano de Migração Controlada — `PostgreSQL → projects/ibarbear/databases/(default)` (`4.0.0-beta.5`)

> **Status:** `PREPARADO — NÃO EXECUTADO`.  
> Nenhuma migração real, escrita fictícia ou exclusão de dados foi realizada. `DATABASE_PROVIDER=postgres` permanece ativo em produção.

---

## 1. Destino Oficial
- **Projeto:** `ibarbear` (Spark gratuito)
- **Database ID:** `(default)`
- **Edição / Modo:** `Standard` / `Native`
- **Região esperada:** `southamerica-east1` *(confirmar efetivamente antes da migração real via `gcloud firestore databases describe --database="(default)" --project="ibarbear"`)*
- **Exclusões obrigatórias:** Korte (`continual-quill-37cdj`), ELECE e Default Gemini Project **não** são tocados.

---

## 2. Cobertura dos 34 Caminhos Canônicos
Conforme `/src/database/providers/firestore/collections.ts`:
- **8 coleções raiz:** `users`, `barbershops`, `platformConfig`, `platformAdmins`, `sessions`, `rateLimits`, `webhookEvents`, `uniqueConstraints`.
- **26 subcoleções por barbearia (`/barbershops/{barbershopId}/...`):** `professionals`, `teamMembers`, `clients`, `services`, `products`, `stockMovements`, `appointments`, `slotReservations`, `cashRegisters`, `cashMovements`, `orders`, `payments`, `expenseCategories`, `financialEntries`, `commissionRules`, `commissionPayouts`, `financialGoals`, `financialSummaries`, `giftCards`, `cutPhotos`, `clientNotes`, `subscriptionPayments`, `supportTickets`, `auditLogs`, `integrityReports`, `settings`.

---

## 3. Fases da Migração (Reversível e Auditável)

1. **Backup prévio imutável (PostgreSQL + Firestore):**
   - `pg_dump` assinado (SHA-256) do PostgreSQL de origem.
   - `npm run backup:export` para snapshot lógico com checksum SHA-256 (rejeita arquivo adulterado — ver `CT-198`).
2. **Análise e Dry-Run (sem escritas):**
   - `npm run migration:analyze` — contagem por tabela/tenant, verificação de nulos, datas e centavos inteiros.
   - `npm run migration:dry-run` — simulação de transformação e estimativa de leituras/gravações no plano Spark.
3. **Validação & Transformação:**
   - Valores monetários estritamente em **centavos inteiros** (`assertIntegerCents`).
   - Imagens **fora do Firestore** (bloqueio de `data:image/` via `assertNoRawBase64Image`).
   - Chaves de unicidade (`email`, `slug`, `idempotencyKey`) em `uniqueConstraints`.
   - Preservação de `legacyId` numérico para reconciliação e rollback determinístico.
4. **Importação Idempotente (lotes dentro da cota Spark):**
   - Escrita com `set(..., { merge: false })` por ID determinístico (`legacyId`), permitindo reexecução segura sem duplicidade.
   - Throttling abaixo de **85% do limite diário Spark** (50k leituras / 20k gravações / 20k exclusões).
5. **Reconciliação Financeira (`CT-199`):**
   - Comparação PostgreSQL ↔ Firestore (`src/database/migrations/reconciler.ts`): contagem de entidades, saldo de estoque, pedidos, receita bruta/líquida, contas a pagar/receber, comissões, fluxo de caixa, estornos, assinaturas e detecção de órfãos.
   - Critério de aprovação: **`allMatchedZeroDiff === true` e `orphansDetected === 0`**.
6. **Validação de Integridade & Segurança:**
   - Executar `npm run rules:lint`, `npm run test:emulator` (`CT-141..CT-200` com `demo-ibarbear` e **Java JDK 25+**), e os 40 checks de integridade financeira.
   - Publicar `firestore.rules` (default-deny) e `firestore.indexes.json` **somente** após revisão manual do proprietário.
7. **Rollback imediato:**
   - Reversão instantânea via `DATABASE_PROVIDER=postgres` (PostgreSQL preservado intacto durante toda a janela de homologação).
   - Restauração lógica verificada por SHA-256 via `npm run backup:restore` em caso de necessidade.
8. **Controle de Consumo Spark (Painel Superadmin):**
   - Monitoramento em `GET /api/superadmin/firestore/quota` com alertas em **50% / 70% / 85% / 95%**, taxa de cache, projeção mensal e quebra por barbearia (`byTenant`).
