# iBarbear Studio 4.0.0-beta.1 — Arquitetura Firebase Edition (Fase 1)

## 1. Visão Geral e Escopo da Fase 1

O **iBarbear Studio `4.0.0-beta.1` (Firebase Edition — Fase 1)** introduz uma camada completa de abstração de persistência baseada no **Repository Pattern** e motores transacionais ACID para preparar a migração controlada de PostgreSQL (Drizzle ORM) para **Cloud Firestore (Firebase Spark)** em ambientes de não-produção (`development`, `test`, `homologation`), preservando integralmente o PostgreSQL como provedor padrão de produção.

### Princípios Arquiteturais Inegociáveis
- **Reversibilidade imediata**: a troca de provedor ocorre por variável de ambiente (`DATABASE_PROVIDER=postgres` vs `DATABASE_PROVIDER=firestore`).
- **Bloqueio rígido em produção (Fail-Closed)**: `src/config/env.ts` e `src/database/providers/firestore/client.ts` proíbem a inicialização ou escrita no Firestore quando `APP_ENV=production` ou `NODE_ENV=production` nesta Fase 1.
- **Preservação integral do legado 3.2.2**: nenhuma tabela PostgreSQL foi removida, nenhum dado histórico ou de homologação foi apagado e nenhuma alteração visual/identidade foi aplicada ao frontend.
- **Compatibilidade Spark (sem Blaze obrigatório)**: imagens em Base64 não são gravadas em documentos Firestore (descarregadas via `StorageProvider` local/externo), evitando necessidade de Cloud Storage pago no plano Spark, e relatórios agregam em `financialSummaries` para economizar leituras diárias.

---

## 2. Topologia em Camadas (`src/database/`)

```text
+-----------------------------------------------------------------------+
| Express Routes / Services (server.ts, financeRoutes, studio32Routes)  |
+-----------------------------------+-----------------------------------+
                                    |
                                    v
+-----------------------------------------------------------------------+
| Factory & Guardrail: src/database/repositories/factory.ts             |
| getDatabaseContext() -> bloqueia Firestore se isProduction() === true |
+-------------------+-----------------------------------+---------------+
                    |                                   |
        DATABASE_PROVIDER=postgres          DATABASE_PROVIDER=firestore
                    v                                   v
+-----------------------------------+   +-------------------------------+
| PostgresDatabaseContext           |   | FirestoreDatabaseContext      |
| src/database/providers/postgres/  |   | src/database/providers/       |
| Drizzle ORM + pg_advisory_xact    |   | firestore/repositories.ts     |
+-----------------------------------+   +---------------+---------------+
                                                        |
                                                        v
                                        +-------------------------------+
                                        | 5 Motores Transacionais ACID  |
                                        | src/database/transactions/    |
                                        | Read-Before-Write + Rollback  |
                                        +---------------+---------------+
                                                        |
                                                        v
                                        +-------------------------------+
                                        | TransactionalFirestoreEngine  |
                                        | AdminFirestoreDriver          |
                                        | + QuotaTracker (Spark)        |
                                        +-------------------------------+
```

---

## 3. Catálogo dos 19 Repositórios (`src/database/interfaces/repositories.ts`)

1. `users` — Contas de proprietários, profissionais e operadores (`findById`, `findByUid`, `findByEmail`, `create`, `update`).
2. `barbershops` — Estabelecimentos multi-tenant, plano, assinatura, configuração CRM/financeira e flag `isSandbox`.
3. `team` — Equipe interna, vínculo usuário-barbearia e permissões granulares.
4. `clients` — Clientes com unicidade de `normalizedPhone` por barbearia, saldo `creditBalanceCents` e paginação por cursor.
5. `professionals` — Profissionais, comissões padrão e disponibilidade.
6. `appointments` — Agendamentos e reagendamento/cancelamento atômico com reserva de slot.
7. `services` — Catálogo de serviços, duração e preços em centavos inteiros.
8. `products` — Catálogo de produtos, SKU, custo, preço e saldo de estoque.
9. `inventory` — Movimentações de estoque imutáveis (`stock_movements`).
10. `orders` — Comandas/vendas PDV com snapshot de itens e pagamentos embutidos.
11. `payments` — Pagamentos PDV, taxas em bps, recebíveis D+N e atualização de liquidação.
12. `cashRegisters` — Abertura de caixa único ativo, movimentações (`suprimento`/`sangria`) e fechamento inteligente com justificativa de divergência.
13. `commissions` — Regras de comissão e fechamento atômico de repasses (`commission_payouts`).
14. `financial` — Categorias de despesa, lançamentos AP/AR, metas financeiras e vales-presente (`gift_cards`).
15. `subscriptions` — Pagamentos Mercado Pago com idempotência e proteção contra replay/fora de ordem.
16. `audit` — Logs de auditoria financeiros e operacionais (`auditLogs`) imutáveis.
17. `integrity` — Relatórios de auditoria da Central de Integridade (`integrityReports`).
18. `sessions` — Sessões persistidas (`userSessions`) e revogação individual ou seletiva/global por `userId`.
19. `superadmin` — Contas administrativas da plataforma (`platformAdmins`), logs estruturados e configuração global.

---

## 4. Motores Transacionais ACID (`src/database/transactions/`)

O Cloud Firestore não possui `ROLLBACK` SQL automático nem `pg_advisory_xact_lock`, além de exigir **todas as leituras antes de qualquer escrita** dentro de `runTransaction`. Cada fluxo crítico recebeu um motor dedicado:

| Arquivo | Operação | Invariantes Garantidas |
| :--- | :--- | :--- |
| `bookingTransaction.ts` | Agendar, Reagendar, Cancelar | Trava determinística em `slotReservations/{profId}_{YYYY-MM-DD}`; impede sobreposição paralela e libera slot no cancelamento/reagendamento. |
| `posFinancialTransaction.ts` | Venda PDV completa | Exige caixa aberto para dinheiro (`DEF-006`/`DEF-010`), reserva atômica da última unidade de estoque, split de pagamentos, cálculo de taxa bps e recebível D+N, governança de desconto, atualização de `financialSummaries`, log de auditoria e outbox. |
| `refundTransaction.ts` | Estorno (`full`, `partial`, `payment_only`) | Impede dupla devolução de estoque (`DEF-012`), reverte comissão/recebível/crédito em loja e garante saldo estornável válido sem duplicar deduções parciais. |
| `cashRegisterTransaction.ts` | Abertura, Suprimento/Sangria, Fechamento | Trava de caixa único aberto em `settings/activeCashRegister`, idempotência via `correlationId` e justificativa obrigatória para fechamento com divergência. |
| `commissionAndWebhookTransaction.ts` | Repasse de comissão e Webhook Mercado Pago | Garante saída de caixa/despesa ao pagar comissão; garante idempotência e proteção contra eventos fora de ordem em webhooks Mercado Pago. |

---

## 5. Estado Atual: O que Já Opera nos Repositórios vs. Fase 2 (Cutover Express)

Para evitar qualquer risco de regressão em produção durante a Fase 1:
- **Implementado e testado na Fase 1 (`src/database/`)**:
  - Interfaces completas dos 19 repositórios;
  - Provedor `PostgresDatabaseContext` completo via Drizzle ORM;
  - Provedor `FirestoreDatabaseContext` completo + 5 motores ACID + `QuotaTracker` + `StorageProvider` + `consumeFirestoreRateLimit`;
  - Pipeline completo de migração (`analyze`, `dry-run`, `test`, `validate`), reconciliação (15 métricas com diferença zero) e backup/restore Spark;
  - Integração em `src/middleware/rateLimit.ts` (rate limiter distribuído no Firestore quando `DATABASE_PROVIDER=firestore`) e `src/server/superadminHealthRoutes.ts` (`/api/health/ready` e `/api/superadmin/system-health` reportando `databaseProvider` e telemetria Spark sem segredos);
  - Endpoints de mídia `/api/storage/public/...` e `/api/storage/private/...` protegidos por `requireAuth` e `resolveTenant` em `server.ts`.
- **Mantido em Drizzle/PostgreSQL para cutover controlado na Fase 2**:
  - As rotas Express legadas em `server.ts`, `src/server/financeRoutes.ts`, `src/server/authSecurityRoutes.ts` e `src/server/studio32Routes.ts` continuam executando diretamente no PostgreSQL quando `DATABASE_PROVIDER=postgres` (comportamento padrão obrigatório em produção). A ligação gradual dessas rotas ao `getDatabaseContext()` ocorrerá apenas na **Fase 2**, após homologação com Firebase Emulator + Java JRE ativo e assinatura de Go-Live do Firestore.
