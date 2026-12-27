# IBARBEAR_FIREBASE_BETA9 — Arquitetura Cloud Firestore & Índices

## 1. Alvos Oficiais e Isolamento

| Contexto | `projectId` | `databaseId` | Região | Edição / Plano |
| :--- | :--- | :--- | :--- | :--- |
| **Runtime real (homologação/produção)** | `ibarbear` | `(default)` | `southamerica-east1` (esperada — confirmar no Console) | `standard` / `spark` |
| **Emulador oficial (local / CI)** | `demo-ibarbear` | `(default)` | local | Firebase Emulator Suite |

- `.firebaserc` aponta exclusivamente para `"default": "demo-ibarbear"`.
- A allowlist em `src/database/providers/firestore/connection.ts` e `src/lib/firebase-admin.ts` impede fallback automático para qualquer outro projeto (Korte/ELECE/Default Gemini). A constante legada `OFFICIAL_FIREBASE_PROJECT_ID` existe apenas para diagnósticos explícitos com `requireOfficialMatch: true` e nunca é usada como default ou fallback.
- A aplicação inicia normalmente com o Firestore **completamente vazio**, sem necessidade de migração PostgreSQL e sem criação de documentos fictícios no boot.

## 2. Correções Críticas de Transação (`4.0.0-beta.9`)

### `AdminFirestoreDriver` (`src/database/providers/firestore/client.ts`)
- Anteriormente, `tx.getQuery()` chamava `query.get()` fora do contexto da transação Admin SDK.
- Agora, `collection()` e `wrapQuery()` registram cada query nativa em um `WeakMap<QueryLike, AdminQuery>` (`nativeQueries`).
- `tx.getQuery(q)` resolve o objeto nativo no `WeakMap` e executa **`adminTx.get(nativeQuery)`**, garantindo isolamento e retry ACID reais.
- Queries externas/não registradas são rejeitadas com erro `NATIVE_QUERY_NOT_FOUND`.
- Flag `hasWritten` garante estritamente a regra *read-before-write* do Firestore em `tx.get()`, `tx.getAll()` e `tx.getQuery()`.
- Todas as 27 chamadas `tx.getQuery(...)` nos motores transacionais (`bookingOperations.ts`, `erpHelpers.ts`, `erpOrderOperations.ts`, `cashRegisterTransaction.ts`, `commissionAndWebhookTransaction.ts`, `refundTransaction.ts`) agora executam dentro da transação real.

### `bookingOperations.ts` (`src/database/services/bookingOperations.ts`)
- Removida a leitura externa `ctx.appointments.findById(...)` que ocorria após `tx.update(...)`.
- A resposta mescla o snapshot transacional pré-escrita (`existing`) com o patch aplicado (`nextPatch`), normalizando datas via `toDate()` e `toNullableDate()`.

## 3. Tabela Completa de Índices Compostos (`firestore.indexes.json` — 25 índices)

Todos os 25 índices abaixo têm `queryScope: "COLLECTION"`. **Nenhum índice foi implantado automaticamente** nesta etapa.

| # | Coleção | Campos e Ordenação | Funcionalidade / Origem |
| :---: | :--- | :--- | :--- |
| 1 | `appointments` | `barbershopId ASC`, `date ASC`, `startMinutes ASC` | Agenda diária/período da barbearia |
| 2 | `appointments` | `professionalId ASC`, `date ASC`, `status ASC` | Conflito e disponibilidade por barbeiro |
| 3 | `orders` | `barbershopId ASC`, `status ASC`, `createdAt DESC` | Listagem de comandas e pedidos PDV |
| 4 | `orders` | `barbershopId ASC`, `effectiveDate DESC`, `status ASC` | Relatório financeiro por data efetiva |
| 5 | `cashMovements` | `cashRegisterId ASC`, `createdAt DESC` | Movimentações do caixa por data |
| 6 | `financialEntries` | `kind ASC`, `dueDate DESC` | Contas a pagar/receber por vencimento |
| 7 | `auditLogs` | `module ASC`, `createdAt DESC` | Auditoria filtrada por módulo |
| 8 | `auditLogs` | `entityType ASC`, `createdAt DESC` | Auditoria filtrada por entidade |
| 9 | `clients` | `normalizedPhone ASC`, `createdAt ASC` | Busca/deduplicação de clientes por telefone |
| 10 | `systemLogs` | `level ASC`, `createdAt DESC` | Logs técnicos por severidade |
| 11 | `systemLogs` | `category ASC`, `createdAt DESC` | Logs técnicos por categoria |
| 12 | `stockMovements` | `productId ASC`, `createdAt DESC` | Histórico de estoque por data |
| 13 | `commissions` | `professionalId ASC`, `periodEnd DESC` | Comissões por barbeiro e período |
| 14 | `commissionPayouts` | `professionalId ASC`, `periodEnd DESC` | Repasses pagos por barbeiro |
| 15 | `financialGoals` | `barbershopId ASC`, `month DESC` | Metas financeiras mensais |
| 16 | `integrityReports` | `barbershopId ASC`, `createdAt DESC` | Histórico de verificações de integridade |
| 17 | `subscriptionPayments` | `barbershopId ASC`, `createdAt DESC` | Pagamentos de assinatura por data |
| 18 | `supportTickets` | `status ASC`, `createdAt DESC` | Fila de suporte Super Admin |
| 19 | `professionals` | `isActive ASC`, `id ASC` | **[NOVO beta.9]** Listagem de profissionais ativos (`repositories.ts:483`) |
| 20 | `services` | `isActive ASC`, `id ASC` | **[NOVO beta.9]** Catálogo de serviços ativos (`repositories.ts:813`) |
| 21 | `products` | `isActive ASC`, `id ASC` | **[NOVO beta.9]** Catálogo de produtos ativos (`repositories.ts:865`) |
| 22 | `stockMovements` | `productId ASC`, `id DESC` | **[NOVO beta.9]** Paginação/listagem de movimentos (`repositories.ts:921`) |
| 23 | `payments` | `orderId ASC`, `id ASC` | **[NOVO beta.9]** Pagamentos por pedido PDV (`repositories.ts:1017`) |
| 24 | `cashMovements` | `cashRegisterId ASC`, `id ASC` | **[NOVO beta.9]** Movimentos ordenados por ID (`repositories.ts:1060`) |
| 25 | `subscriptionPayments` | `barbershopId ASC`, `id DESC` | **[NOVO beta.9]** Pagamentos de assinatura por ID (`repositories.ts:1315`) |

## 4. Deploy Futuro (Somente Após Autorização)

```bash
# Publicar apenas em homologação/produção autorizada do projeto ibarbear
firebase deploy --project ibarbear --only firestore:rules,firestore:indexes
```

## 5. CI Oficial com Emuladores

O workflow `.github/workflows/firebase-tests.yml` executa com **Node.js `24.24.0`**, **Java Temurin `25`** e **`firebase-tools@15.39.0`** no projeto `demo-ibarbear`, cobrindo `npm ci`, `lint`, `rules:lint`, todas as suítes de teste (incluindo `CT-156`), `build` e `scripts/verify-emulator-server.mjs`.
