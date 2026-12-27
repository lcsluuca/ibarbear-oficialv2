# iBarbear Studio 4.0.0-beta.8 — Arquitetura Exclusiva Firebase Firestore

**Status**: Implementado localmente e pronto para homologação oficial  
**Versão**: `4.0.0-beta.8`  
**Banco de dados exclusivo**: **Firebase Cloud Firestore** (`ibarbear` / `(default)` / `southamerica-east1` / `standard` / `spark`)  
**Dependência de PostgreSQL em runtime**: **Zero**  
**Dependência de pacotes SQL em `package.json`**: **Zero** (`pg`, `@types/pg`, `drizzle-orm`, `drizzle-kit` removidos)  
**Dependência de bancos internos do AI Studio (Korte/ELECE)**: **Zero**

---

## 1. Decisão Arquitetural Definitiva

A partir da versão `4.0.0-beta.8`, o **iBarbear Studio** opera **exclusivamente sobre Firebase Cloud Firestore**:

1. **Início limpo (Empty Firestore Ready)**: a aplicação inicia normalmente com o banco Firestore completamente vazio, sem exigir seed automático, sem exigir migração prévia do PostgreSQL e sem elevar usuários comuns a Super Admin.
2. **Fail-Closed e trava de produção**:
   - `DATABASE_PROVIDER=postgres` é **rejeitado imediatamente** no boot (`Error: DATABASE_PROVIDER="postgres" não é mais suportado...`).
   - `APP_ENV=production` é **bloqueado** no boot enquanto `ALLOW_PRODUCTION_FIRESTORE=true` não for definido explicitamente após a homologação oficial.
   - Sem credenciais Firestore válidas em `homologation`/`production`, `/api/health/live` responde `200` (`version: 4.0.0-beta.8`) e `/api/health/ready` responde **`503`** (`status: "degraded"`, `checks.database: "unavailable"`).
3. **Desacoplamento total do Google AI Studio**:
   - `src/lib/firebase-admin.ts` e `src/lib/firebase.ts` não importam mais `firebase-applet-config.json` (que aponta para `continual-quill-37cdj`).
   - O backend utiliza exclusivamente variáveis de ambiente (`FIREBASE_PROJECT_ID`, `FIRESTORE_DATABASE_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` ou `GOOGLE_APPLICATION_CREDENTIALS`).
   - O frontend utiliza variáveis públicas opcionais `VITE_FIREBASE_*` (necessárias apenas para Login com Google).
4. **Arquivamento seguro do legado PostgreSQL**:
   - Nenhum comando `DROP`, `TRUNCATE` ou `DELETE` foi executado no banco PostgreSQL existente.
   - Arquivos legados foram preservados apenas para consulta histórica em `/legacy/postgres/` (excluídos de `tsconfig.json`, `vite.config.ts` e `server.js`).
   - Consulte `/legacy/postgres/README.md` para a lista completa de arquivos arquivados.

## 2. Verificação de Zero Dependências SQL em Runtime

Comando executado em `server.ts`, `src/`, `package.json`, `.env.hostinger.firestore.example` e scripts ativos:

```bash
grep -rnIE "SQL_HOST|SQL_DB_NAME|SQL_USER|SQL_PASSWORD|drizzle-orm|from ['\"]pg['\"]" server.ts src/ package.json .env.hostinger.firestore.example
```

**Resultado**: **0 ocorrências** em código de runtime e manifesto de dependências. As únicas referências a nomes `SQL_*` em scripts de teste servem exclusivamente para **remover/limpar** (`delete process.env[k]`) essas variáveis e provar que o servidor sobe sem elas.

---

## 3. Matriz Completa de Rotas da API (124 rotas HTTP auditadas)

Distribuição exata por arquivo:
- `server.ts`: **41** rotas
- `src/server/authSecurityRoutes.ts`: **16** rotas
- `src/server/financeRoutes.ts`: **42** rotas
- `src/server/studio32Routes.ts`: **10** rotas
- `src/server/superadminHealthRoutes.ts`: **15** rotas
- **Total**: **124** rotas HTTP registradas no Express (`DATABASE_PROVIDER=firestore`).

Legenda de validação:
- `TESTADO_LOCALMENTE`: validado em testes unitários, `test:phase2`, `test:empty-firestore`, `test:ct141-200` ou boot isolado `node server.js`.
- `ESTATICO_COMPILADO`: compilado em `tsc --noEmit` + `server.js` + revisado sobre repositórios Firestore (aguarda emulador oficial / Firestore real).
- `BLOQUEADO_EXTERNO`: depende de recurso externo ainda não disponível no container (ex.: emulador com Java JDK, SMTP real, credenciais Mercado Pago ou SA dedicada `ibarbear`).

### 3.1 Autenticação, Sessões e Segurança (`src/server/authSecurityRoutes.ts` — 16 rotas)

| # | Método | Endpoint | Funcionalidade | Repositório / Motor | Coleção Firestore | Autorização | Teste Associado | Status Impl. | Status Validação |
|---|---|---|---|---|---|---|---|---|---|
| 1 | POST | `/api/auth/register` | Cadastro de dono + criação da barbearia | `ctx.users`, `ctx.barbershops`, `ctx.sessions` | `users`, `barbershops`, `sessions`, `emailTokens` | Público (rate limit) | `empty-firestore-e2e` #2/#3, `CT-144` | Firestore-only | `TESTADO_LOCALMENTE` |
| 2 | POST | `/api/auth/login` | Login e-mail/senha com scrypt | `ctx.users`, `ctx.sessions` | `users`, `sessions`, `rateLimits` | Público (rate limit) | `empty-firestore-e2e` #2, `CT-141` | Firestore-only | `TESTADO_LOCALMENTE` |
| 3 | POST | `/api/auth/firebase-sync` | Sincroniza usuário Firebase Auth (Google) | `ctx.users`, `ctx.barbershops`, `ctx.sessions` | `users`, `barbershops`, `sessions` | `requireAuth` (ID Token) | Requer `VITE_FIREBASE_*` + Auth real | Firestore-only | `BLOQUEADO_EXTERNO` |
| 4 | POST | `/api/auth/demo` | Cria/abre sessão isolada de demonstração | `demo-seed.ts` (Firestore) | `users`, `barbershops`, `sessions`, subcoleções demo | Público (rate limit) | `test:phase2` #2, `CASE_D` | Firestore-only | `TESTADO_LOCALMENTE` |
| 5 | POST | `/api/auth/logout` | Encerra e revoga sessão ativa | `ctx.sessions` | `sessions` | Sessão / cookie | `test:phase2` #2, `CT-142` | Firestore-only | `TESTADO_LOCALMENTE` |
| 6 | GET | `/api/auth/sessions` | Lista sessões ativas do usuário | `ctx.sessions` | `sessions` | `requireAuth` | `test:phase2` #2, `CT-142` | Firestore-only | `TESTADO_LOCALMENTE` |
| 7 | DELETE | `/api/auth/sessions/:jti` | Revoga sessão específica por `jti` | `ctx.sessions` | `sessions` | `requireAuth` (dono) | `CT-142` | Firestore-only | `TESTADO_LOCALMENTE` |
| 8 | POST | `/api/auth/sessions/revoke-all` | Revoga todas as outras sessões | `ctx.sessions` | `sessions` | `requireAuth` | `CT-142` | Firestore-only | `TESTADO_LOCALMENTE` |
| 9 | POST | `/api/auth/verify-email` | Confirma e-mail por token hash | `ctx.emailTokens`, `ctx.users` | `emailTokens`, `users` | Público (token) | `test:unit` | Firestore-only | `ESTATICO_COMPILADO` |
| 10 | POST | `/api/auth/resend-verification` | Reenvia token de verificação | `ctx.emailTokens` | `emailTokens`, `emailOutbox` | `requireAuth` | `test:unit` | Firestore-only | `ESTATICO_COMPILADO` |
| 11 | POST | `/api/auth/forgot-password` | Solicita redefinição de senha | `ctx.emailTokens` | `emailTokens`, `emailOutbox` | Público (rate limit) | `test:unit` | Firestore-only | `ESTATICO_COMPILADO` |
| 12 | POST | `/api/auth/reset-password` | Redefine senha com token válido | `ctx.users`, `ctx.emailTokens`, `ctx.sessions` | `users`, `emailTokens`, `sessions` | Público (token) | `CT-141`, `CT-142` | Firestore-only | `ESTATICO_COMPILADO` |
| 13 | POST | `/api/auth/change-password` | Troca senha autenticado | `ctx.users`, `ctx.sessions` | `users`, `sessions` | `requireAuth` | `CT-141` | Firestore-only | `ESTATICO_COMPILADO` |
| 14 | POST | `/api/auth/request-email-change` | Inicia troca de e-mail com token | `ctx.emailTokens` | `emailTokens`, `emailOutbox` | `requireAuth` | `test:unit` | Firestore-only | `ESTATICO_COMPILADO` |
| 15 | POST | `/api/auth/confirm-email-change` | Confirma troca de e-mail | `ctx.users`, `ctx.emailTokens` | `users`, `emailTokens` | Público (token) | `test:unit` | Firestore-only | `ESTATICO_COMPILADO` |
| 16 | GET | `/api/sandbox/email-outbox` | Caixa de saída simulada (sandbox/test) | `ctx.emailOutbox` | `emailOutbox` | `requireAuth` (sandbox) | `empty-firestore-e2e` #2 | Firestore-only | `TESTADO_LOCALMENTE` |

### 3.2 Workspace, Catálogo, Agenda, CRM, Público, Assinaturas e Storage (`server.ts` — 41 rotas)

| # | Método | Endpoint | Funcionalidade | Repositório / Motor | Coleção Firestore | Autorização | Teste Associado | Status Impl. | Status Validação |
|---|---|---|---|---|---|---|---|---|---|
| 17 | GET | `/api/workspace` | Carrega snapshot completo da barbearia | `ctx.barbershops`, `professionals`, `services`, `products`, `appointments` | `barbershops/{id}/*` | `requireAuth` | `empty-firestore-e2e` #2 | Firestore-only | `TESTADO_LOCALMENTE` |
| 18 | GET | `/api/barbershop/check-slug` | Valida disponibilidade de slug | `ctx.barbershops` | `barbershops` | `requireAuth` | `CT-152` | Firestore-only | `TESTADO_LOCALMENTE` |
| 19 | PATCH | `/api/barbershop` | Atualiza perfil, horários e onboarding | `ctx.barbershops` | `barbershops` | `requireAuth` (owner/admin) | `empty-firestore-e2e` #4 | Firestore-only | `TESTADO_LOCALMENTE` |
| 20 | POST | `/api/professionals` | Cadastra profissional | `ctx.professionals` | `barbershops/{id}/professionals` | `requireAuth` | `empty-firestore-e2e` #4 | Firestore-only | `TESTADO_LOCALMENTE` |
| 21 | PATCH | `/api/professionals/:id` | Atualiza profissional | `ctx.professionals` | `barbershops/{id}/professionals` | `requireAuth` (tenant) | `CT-149` | Firestore-only | `ESTATICO_COMPILADO` |
| 22 | DELETE | `/api/professionals/:id` | Remove/inativa profissional | `ctx.professionals` | `barbershops/{id}/professionals` | `requireAuth` (tenant) | `CT-149` | Firestore-only | `ESTATICO_COMPILADO` |
| 23 | POST | `/api/services` | Cadastra serviço | `ctx.services` | `barbershops/{id}/services` | `requireAuth` | `empty-firestore-e2e` #4 | Firestore-only | `TESTADO_LOCALMENTE` |
| 24 | PATCH | `/api/services/:id` | Atualiza serviço | `ctx.services` | `barbershops/{id}/services` | `requireAuth` (tenant) | `CT-149` | Firestore-only | `ESTATICO_COMPILADO` |
| 25 | DELETE | `/api/services/:id` | Remove/inativa serviço | `ctx.services` | `barbershops/{id}/services` | `requireAuth` (tenant) | `CT-149` | Firestore-only | `ESTATICO_COMPILADO` |
| 26 | POST | `/api/products` | Cadastra produto com saldo inteiro | `ctx.products` | `barbershops/{id}/products` | `requireAuth` | `empty-firestore-e2e` #4, `CT-167` | Firestore-only | `TESTADO_LOCALMENTE` |
| 27 | PATCH | `/api/products/:id` | Atualiza produto | `ctx.products` | `barbershops/{id}/products` | `requireAuth` (tenant) | `CT-148` | Firestore-only | `ESTATICO_COMPILADO` |
| 28 | POST | `/api/products/:id/stock` | Ajuste atômico de estoque | `adjustProductStockFirestoreAtomic` | `products`, `stockMovements` | `requireAuth` (tenant) | `CT-168`..`CT-172` | Firestore-only | `TESTADO_LOCALMENTE` |
| 29 | GET | `/api/products/:id/movements` | Histórico de movimentações | `ctx.products` | `barbershops/{id}/stockMovements` | `requireAuth` (tenant) | `CT-172` | Firestore-only | `TESTADO_LOCALMENTE` |
| 30 | DELETE | `/api/products/:id` | Remove/inativa produto | `ctx.products` | `barbershops/{id}/products` | `requireAuth` (tenant) | `CT-148` | Firestore-only | `ESTATICO_COMPILADO` |
| 31 | GET | `/api/appointments/availability` | Calcula slots disponíveis | `bookingOperations.ts` | `appointments`, `professionals`, `services` | `requireAuth` | `CT-161`..`CT-164` | Firestore-only | `TESTADO_LOCALMENTE` |
| 32 | POST | `/api/appointments` | Cria agendamento atômico com lock | `bookingOperations.ts` | `appointments`, `slotReservations`, `clients` | `requireAuth` | `empty-firestore-e2e` #4, `CT-161`..`CT-164` | Firestore-only | `TESTADO_LOCALMENTE` |
| 33 | PATCH | `/api/appointments/:id` | Atualiza/remarca agendamento | `bookingOperations.ts` | `appointments`, `slotReservations` | `requireAuth` (tenant) | `CT-165` | Firestore-only | `TESTADO_LOCALMENTE` |
| 34 | DELETE | `/api/appointments/:id` | Cancela e libera slot | `bookingOperations.ts` | `appointments`, `slotReservations` | `requireAuth` (tenant) | `CT-166` | Firestore-only | `TESTADO_LOCALMENTE` |
| 35 | POST | `/api/diagnostics/client-error` | Telemetria segura de erro client | `ctx.telemetry` | `systemLogs` | Público (rate limit) | `ESTATICO_COMPILADO` | Firestore-only | `ESTATICO_COMPILADO` |
| 36 | GET | `/api/clients` | Lista clientes isolados por tenant | `ctx.clients` | `barbershops/{id}/clients` | `requireAuth` | `test:phase2` #2/#3, `CT-147`, `CASE_D` | Firestore-only | `TESTADO_LOCALMENTE` |
| 37 | POST | `/api/clients` | Cria cliente com flag de telefone compartilhado | `ctx.clients` | `barbershops/{id}/clients` | `requireAuth` | `test:phase2` #3, `empty-firestore-e2e` #4 | Firestore-only | `TESTADO_LOCALMENTE` |
| 38 | PATCH | `/api/clients/config` | Atualiza regras de CRM da loja | `ctx.barbershops` | `barbershops` | `requireAuth` | `ESTATICO_COMPILADO` | Firestore-only | `ESTATICO_COMPILADO` |
| 39 | GET | `/api/clients/:id` | Detalhe 360 do cliente | `ctx.clients`, `appointments`, `orders` | `clients`, `clientNotes`, `cutPhotos` | `requireAuth` (tenant) | `test:phase2` #3 | Firestore-only | `TESTADO_LOCALMENTE` |
| 40 | PATCH | `/api/clients/:id` | Atualiza ficha do cliente | `ctx.clients` | `barbershops/{id}/clients` | `requireAuth` (tenant) | `test:phase2` #3 | Firestore-only | `ESTATICO_COMPILADO` |
| 41 | DELETE | `/api/clients/:id` | Remove cliente | `ctx.clients` | `barbershops/{id}/clients` | `requireAuth` (tenant) | `CT-147` | Firestore-only | `ESTATICO_COMPILADO` |
| 42 | POST | `/api/clients/:id/notes` | Adiciona nota técnica | `ctx.clients` | `barbershops/{id}/clientNotes` | `requireAuth` (tenant) | `ESTATICO_COMPILADO` | Firestore-only | `ESTATICO_COMPILADO` |
| 43 | POST | `/api/clients/:id/photos` | Upload de foto para `StorageProvider` (sem Base64) | `ctx.clients`, `StorageProvider` | `barbershops/{id}/cutPhotos` | `requireAuth` (tenant) | `test:phase2` #4, `CT-158` | Firestore-only | `TESTADO_LOCALMENTE` |
| 44 | GET | `/api/clients/:id/photos/:photoId/file` | Serve bytes privados da foto | `StorageProvider` | `barbershops/{id}/cutPhotos` | `requireAuth` (tenant) | `test:phase2` #4 | Firestore-only | `TESTADO_LOCALMENTE` |
| 45 | DELETE | `/api/clients/:id/photos/:photoId` | Exclui foto e arquivo físico | `ctx.clients`, `StorageProvider` | `barbershops/{id}/cutPhotos` | `requireAuth` (tenant) | `test:phase2` #4 | Firestore-only | `TESTADO_LOCALMENTE` |
| 46 | GET | `/api/public/:slug` | Vitrine pública da barbearia | `ctx.barbershops`, `professionals`, `services` | `barbershops/{id}/*` | Público | `test:phase2` #5 | Firestore-only | `TESTADO_LOCALMENTE` |
| 47 | GET | `/api/public/:slug/availability` | Horários públicos disponíveis | `bookingOperations.ts` | `appointments`, `professionals`, `services` | Público | `test:phase2` #5 | Firestore-only | `TESTADO_LOCALMENTE` |
| 48 | GET | `/api/public/:slug/next-available` | Próximo horário livre público | `bookingOperations.ts` | `appointments`, `professionals`, `services` | Público | `test:unit` | Firestore-only | `ESTATICO_COMPILADO` |
| 49 | POST | `/api/public/:slug/appointments` | Agendamento público atômico | `bookingOperations.ts` | `appointments`, `slotReservations`, `clients` | Público (rate limit) | `test:phase2` #5, `CT-162` | Firestore-only | `TESTADO_LOCALMENTE` |
| 50 | POST | `/api/public/support` | Envia chamado de suporte | `ctx.support` | `supportMessages` | Público (rate limit) | `ESTATICO_COMPILADO` | Firestore-only | `ESTATICO_COMPILADO` |
| 51 | POST | `/api/subscription/checkout` | Inicia intenção de pagamento SaaS | `subscriptionOperations.ts` | `subscriptionPayments`, `barbershops` | `requireAuth` | `empty-firestore-e2e` #5 | Firestore-only | `BLOQUEADO_EXTERNO` (Mercado Pago real) |
| 52 | POST | `/api/webhooks/mercadopago` | Webhook idempotente e monotônico MP | `processMercadoPagoWebhookFirestoreAtomic` | `subscriptionPayments`, `webhookEvents`, `barbershops` | Assinatura HMAC MP | `test:phase2` #7, `CT-196`, `CT-197` | Firestore-only | `TESTADO_LOCALMENTE` (simulado) |
| 53 | GET | `/api/superadmin/overview` | Visão geral SaaS multi-tenant | `ctx.barbershops`, `users`, `subscriptions` | `barbershops`, `users`, `subscriptionPayments` | `requireSuperadmin` | `ESTATICO_COMPILADO` | Firestore-only | `ESTATICO_COMPILADO` |
| 54 | GET | `/api/superadmin/barbershops/:id` | Detalhe administrativo da loja | `ctx.barbershops` | `barbershops/{id}/*` | `requireSuperadmin` | `ESTATICO_COMPILADO` | Firestore-only | `ESTATICO_COMPILADO` |
| 55 | PATCH | `/api/superadmin/barbershops/:id` | Altera status/plano administrativo | `ctx.barbershops`, `ctx.audit` | `barbershops`, `auditLogs` | `requireSuperadmin` | `ESTATICO_COMPILADO` | Firestore-only | `ESTATICO_COMPILADO` |
| 56 | GET | `/api/storage/public/:shopSeg/:folder/:file` | Serve mídia pública (logo/capa) | `StorageProvider` | storage externo/local | Público | `test:phase2` #4 | Firestore-only | `TESTADO_LOCALMENTE` |
| 57 | GET | `/api/storage/private/:shopSeg/:folder/:file` | Serve mídia privada autenticada | `StorageProvider` | storage externo/local | `requireAuth` (tenant) | `test:phase2` #4 | Firestore-only | `TESTADO_LOCALMENTE` |

### 3.3 Financeiro, Caixa, PDV, Comissões, DRE e Metas (`src/server/financeRoutes.ts` — 42 rotas)

| # | Método | Endpoint | Funcionalidade | Repositório / Motor | Coleção Firestore | Autorização | Teste Associado | Status Impl. | Status Validação |
|---|---|---|---|---|---|---|---|---|---|
| 58 | GET | `/api/finance/overview` | Visão geral financeira | `erpOperations.ts` | `orders`, `cashRegisters`, `financialEntries`, `commissionPayouts` | `requireAuth` (RBAC) | `test:unit` | Firestore-only | `ESTATICO_COMPILADO` |
| 59 | GET | `/api/finance/kpis` | KPIs unificados em centavos | `erpOperations.ts` | `orders`, `appointments`, `products` | `requireAuth` (RBAC) | `test:unit` | Firestore-only | `ESTATICO_COMPILADO` |
| 60 | PATCH | `/api/finance/config` | Atualiza regras financeiras/taxas | `ctx.barbershops`, `ctx.audit` | `barbershops`, `auditLogs` | `requireAuth` (RBAC) | `empty-firestore-e2e` #4 | Firestore-only | `TESTADO_LOCALMENTE` |
| 61 | POST | `/api/finance/mark-link-shared` | Registra compartilhamento do link público | `ctx.barbershops` | `barbershops` | `requireAuth` | `ESTATICO_COMPILADO` | Firestore-only | `ESTATICO_COMPILADO` |
| 62 | GET | `/api/finance/audit` | Consulta trilha de auditoria | `ctx.audit` | `barbershops/{id}/auditLogs` | `requireAuth` (RBAC) | `test:unit` | Firestore-only | `ESTATICO_COMPILADO` |
| 63 | GET | `/api/team-members` | Lista membros e papéis RBAC | `ctx.team` | `barbershops/{id}/teamMembers` | `requireAuth` (RBAC) | `CT-145` | Firestore-only | `TESTADO_LOCALMENTE` |
| 64 | POST | `/api/team-members` | Cria membro de equipe | `ctx.team`, `ctx.users` | `teamMembers`, `users` | `requireAuth` (owner/admin) | `CT-145` | Firestore-only | `TESTADO_LOCALMENTE` |
| 65 | DELETE | `/api/team-members/:id` | Desativa membro da equipe | `ctx.team` | `barbershops/{id}/teamMembers` | `requireAuth` (owner/admin) | `CT-145` | Firestore-only | `ESTATICO_COMPILADO` |
| 66 | GET | `/api/cash-registers` | Histórico de caixas | `ctx.cashRegisters` | `barbershops/{id}/cashRegisters` | `requireAuth` (RBAC) | `CT-179`..`CT-183` | Firestore-only | `ESTATICO_COMPILADO` |
| 67 | GET | `/api/cash-registers/current` | Caixa aberto atual | `ctx.cashRegisters` | `barbershops/{id}/cashRegisters` | `requireAuth` (RBAC) | `CT-179` | Firestore-only | `ESTATICO_COMPILADO` |
| 68 | GET | `/api/cash-registers/:id/movements` | Movimentações do caixa | `ctx.cashRegisters` | `barbershops/{id}/cashMovements` | `requireAuth` (RBAC) | `CT-180`, `CT-181` | Firestore-only | `ESTATICO_COMPILADO` |
| 69 | POST | `/api/cash-registers/open` | Abertura atômica de caixa | `openCashRegisterFirestoreAtomic` | `cashRegisters`, `cashMovements` | `requireAuth` (RBAC) | `empty-firestore-e2e` #5, `CT-179` | Firestore-only | `TESTADO_LOCALMENTE` |
| 70 | POST | `/api/cash-registers/:id/movements` | Suprimento/sangria idempotente | `erpCashOperations.ts` | `cashRegisters`, `cashMovements` | `requireAuth` (RBAC) | `CT-180`, `CT-181` | Firestore-only | `TESTADO_LOCALMENTE` |
| 71 | POST | `/api/cash-registers/:id/close` | Fechamento cego/validado de caixa | `closeCashRegisterFirestoreAtomic` | `cashRegisters`, `auditLogs` | `requireAuth` (RBAC) | `empty-firestore-e2e` #5, `CT-182`, `CT-183` | Firestore-only | `TESTADO_LOCALMENTE` |
| 72 | POST | `/api/cash-registers/:id/adjust` | Ajuste auditado pós-fechamento | `erpCashOperations.ts` | `cashRegisters`, `auditLogs` | `requireAuth` (RBAC) | `ESTATICO_COMPILADO` | Firestore-only | `ESTATICO_COMPILADO` |
| 73 | GET | `/api/orders` | Lista comandas e vendas PDV | `erpHelpers.ts` (`fetchFullOrdersOp`) | `barbershops/{id}/orders` | `requireAuth` (RBAC) | `CT-173`..`CT-178` | Firestore-only | `ESTATICO_COMPILADO` |
| 74 | GET | `/api/orders/:id` | Detalhe da comanda/venda | `erpHelpers.ts` | `barbershops/{id}/orders` | `requireAuth` (RBAC) | `CT-173` | Firestore-only | `ESTATICO_COMPILADO` |
| 75 | POST | `/api/orders` | Cria venda/comanda atômica | `createPosOrderFirestoreAtomic` / `erpOrderOperations.ts` | `orders`, `orderItems`, `orderPayments`, `products`, `stockMovements` | `requireAuth` (RBAC) | `empty-firestore-e2e` #5, `test:phase2` #7, `CT-173`..`CT-178` | Firestore-only | `TESTADO_LOCALMENTE` |
| 76 | POST | `/api/orders/:id/items` | Adiciona item à comanda | `erpOrderOperations.ts` | `orders`, `orderItems`, `products` | `requireAuth` (RBAC) | `CT-178` | Firestore-only | `ESTATICO_COMPILADO` |
| 77 | DELETE | `/api/orders/:id/items/:itemId` | Remove item da comanda | `erpOrderOperations.ts` | `orders`, `orderItems`, `products` | `requireAuth` (RBAC) | `ESTATICO_COMPILADO` | Firestore-only | `ESTATICO_COMPILADO` |
| 78 | PATCH | `/api/orders/:id` | Atualiza desconto/acréscimo/status | `erpOrderOperations.ts` | `orders`, `auditLogs` | `requireAuth` (RBAC) | `CT-175`, `CT-176` | Firestore-only | `ESTATICO_COMPILADO` |
| 79 | POST | `/api/orders/:id/payments` | Registra split payment com troco | `erpOrderOperations.ts` | `orders`, `orderPayments`, `cashMovements` | `requireAuth` (RBAC) | `CT-174` | Firestore-only | `TESTADO_LOCALMENTE` |
| 80 | POST | `/api/orders/:id/cancel` | Cancela comanda e estorna estoque | `erpOrderOperations.ts` | `orders`, `products`, `stockMovements` | `requireAuth` (RBAC) | `test:unit` | Firestore-only | `ESTATICO_COMPILADO` |
| 81 | POST | `/api/orders/:id/refund` | Estorno parcial/total atômico | `refundOrderFirestoreAtomic` / `erpOrderOperations.ts` | `orders`, `orderPayments`, `products`, `stockMovements`, `cashMovements` | `requireAuth` (RBAC) | `test:phase2` #7, `CT-189`..`CT-192` | Firestore-only | `TESTADO_LOCALMENTE` |
| 82 | POST | `/api/finance/orders/diagnose-refunds` | Diagnostica integridade de estornos | `erpOrderOperations.ts` | `orders`, `orderPayments` | `requireAuth` (RBAC) | `test:unit` | Firestore-only | `ESTATICO_COMPILADO` |
| 83 | GET | `/api/finance/categories` | Lista categorias financeiras | `ctx.financial` | `barbershops/{id}/expenseCategories` | `requireAuth` (RBAC) | `CT-193` | Firestore-only | `ESTATICO_COMPILADO` |
| 84 | POST | `/api/finance/categories` | Cria categoria financeira | `ctx.financial` | `barbershops/{id}/expenseCategories` | `requireAuth` (RBAC) | `CT-193` | Firestore-only | `ESTATICO_COMPILADO` |
| 85 | GET | `/api/finance/entries` | Lista contas a pagar e receber | `ctx.financial` | `barbershops/{id}/financialEntries` | `requireAuth` (RBAC) | `CT-193` | Firestore-only | `TESTADO_LOCALMENTE` |
| 86 | POST | `/api/finance/entries` | Cria lançamento (com recorrência) | `ctx.financial` | `barbershops/{id}/financialEntries` | `requireAuth` (RBAC) | `CT-193` | Firestore-only | `TESTADO_LOCALMENTE` |
| 87 | POST | `/api/finance/entries/:id/pay` | Baixa lançamento financeiro | `ctx.financial`, `cashRegisters` | `financialEntries`, `cashMovements` | `requireAuth` (RBAC) | `CT-193` | Firestore-only | `ESTATICO_COMPILADO` |
| 88 | POST | `/api/finance/entries/:id/cancel` | Cancela lançamento financeiro | `ctx.financial` | `financialEntries`, `auditLogs` | `requireAuth` (RBAC) | `CT-193` | Firestore-only | `ESTATICO_COMPILADO` |
| 89 | GET | `/api/finance/commission-rules` | Lista regras de comissão | `ctx.commissions` | `barbershops/{id}/commissionRules` | `requireAuth` (RBAC) | `CT-184` | Firestore-only | `TESTADO_LOCALMENTE` |
| 90 | POST | `/api/finance/commission-rules` | Cria regra de comissão | `ctx.commissions` | `barbershops/{id}/commissionRules` | `requireAuth` (RBAC) | `CT-184` | Firestore-only | `TESTADO_LOCALMENTE` |
| 91 | DELETE | `/api/finance/commission-rules/:id` | Remove regra de comissão | `ctx.commissions` | `barbershops/{id}/commissionRules` | `requireAuth` (RBAC) | `CT-184` | Firestore-only | `ESTATICO_COMPILADO` |
| 92 | GET | `/api/finance/commissions/summary` | Resumo de comissões a pagar | `ctx.commissions`, `orders` | `commissionRules`, `commissionPayouts`, `orders` | `requireAuth` (RBAC) | `CT-188` | Firestore-only | `TESTADO_LOCALMENTE` |
| 93 | POST | `/api/finance/commissions/payouts` | Repasse atômico sem duplo pagamento | `closeCommissionPayoutFirestoreAtomic` | `commissionPayouts`, `commissionPayoutItems`, `cashMovements` | `requireAuth` (RBAC) | `empty-firestore-e2e` #5, `test:phase2` #7, `CT-185`..`CT-187` | Firestore-only | `TESTADO_LOCALMENTE` |
| 94 | GET | `/api/finance/goals` | Lista metas financeiras | `ctx.financial` | `barbershops/{id}/financialGoals` | `requireAuth` (RBAC) | `CT-194` | Firestore-only | `TESTADO_LOCALMENTE` |
| 95 | POST | `/api/finance/goals` | Salva meta financeira | `ctx.financial` | `barbershops/{id}/financialGoals` | `requireAuth` (RBAC) | `CT-194` | Firestore-only | `TESTADO_LOCALMENTE` |
| 96 | DELETE | `/api/finance/goals/:id` | Remove meta financeira | `ctx.financial` | `barbershops/{id}/financialGoals` | `requireAuth` (RBAC) | `CT-194` | Firestore-only | `ESTATICO_COMPILADO` |
| 97 | GET | `/api/finance/dre` | Demonstrativo de Resultados (DRE) | `erpHelpers.ts` + `computeDRE` | `orders`, `financialEntries`, `commissionPayouts` | `requireAuth` (RBAC) | `test:unit` | Firestore-only | `ESTATICO_COMPILADO` |
| 98 | GET | `/api/finance/gift-cards` | Lista vales-presente | `ctx.financial` | `barbershops/{id}/giftCards` | `requireAuth` (RBAC) | `CT-195` | Firestore-only | `TESTADO_LOCALMENTE` |
| 99 | POST | `/api/finance/gift-cards` | Emite vale-presente | `ctx.financial` | `barbershops/{id}/giftCards` | `requireAuth` (RBAC) | `CT-195` | Firestore-only | `TESTADO_LOCALMENTE` |

### 3.4 Auditoria, Integridade, Inteligência Determinística e Sandbox (`src/server/studio32Routes.ts` — 10 rotas)

| # | Método | Endpoint | Funcionalidade | Repositório / Motor | Coleção Firestore | Autorização | Teste Associado | Status Impl. | Status Validação |
|---|---|---|---|---|---|---|---|---|---|
| 100 | GET | `/api/audit-center` | Central de auditoria traduzida PT-BR | `ctx.audit` | `barbershops/{id}/auditLogs` | `requireAuth` (RBAC) | `test:unit` #48 | Firestore-only | `TESTADO_LOCALMENTE` |
| 101 | GET | `/api/finance/integrity` | Auditoria matemática de integridade | `erpHelpers.ts` | `orders`, `cashRegisters`, `products`, `commissionPayouts` | `requireAuth` (RBAC) | `test:unit` | Firestore-only | `ESTATICO_COMPILADO` |
| 102 | GET | `/api/finance/integrity/history` | Histórico de checagens de integridade | `ctx.integrity` | `barbershops/{id}/integrityChecks` | `requireAuth` (RBAC) | `ESTATICO_COMPILADO` | Firestore-only | `ESTATICO_COMPILADO` |
| 103 | GET | `/api/finance/intelligence` | Insights estatísticos determinísticos (sem IA/LLM) | `computeFinancialIntelligence` | `orders`, `financialEntries`, `appointments` | `requireAuth` (RBAC) | `IBARBEAR_AI_AUDIT.md` | Firestore-only | `ESTATICO_COMPILADO` |
| 104 | GET | `/api/sandbox/status` | Status do ambiente sandbox do usuário | `ctx.barbershops` | `barbershops`, `sandboxRuns` | `requireAuth` | `test:phase2` #6 | Firestore-only | `TESTADO_LOCALMENTE` |
| 105 | POST | `/api/sandbox/enter` | Ativa/cria loja sandbox isolada | `ctx.barbershops`, `ctx.sessions` | `barbershops`, `sessions` | `requireAuth` | `test:phase2` #6, `CT-154` | Firestore-only | `TESTADO_LOCALMENTE` |
| 106 | POST | `/api/sandbox/exit` | Retorna à loja principal | `ctx.sessions` | `sessions` | `requireAuth` | `test:phase2` #6 | Firestore-only | `TESTADO_LOCALMENTE` |
| 107 | POST | `/api/sandbox/seed` | Popula presets de teste no sandbox | `sandboxService.ts` | `barbershops/{sandboxId}/*` | `requireAuth` (sandbox) | `test:phase2` #6 | Firestore-only | `TESTADO_LOCALMENTE` |
| 108 | POST | `/api/sandbox/reset` | Limpa somente dados do sandbox | `sandboxService.ts` | `barbershops/{sandboxId}/*` | `requireAuth` (sandbox) | `test:phase2` #6 | Firestore-only | `TESTADO_LOCALMENTE` |
| 109 | POST | `/api/sandbox/run-regression` | Roda regressão interna no sandbox | `studio32Routes.ts` | `sandboxRuns` | `requireAuth` (sandbox) | `test:phase2` #6 | Firestore-only | `ESTATICO_COMPILADO` |

### 3.5 Saúde, Superadministrador, MFA e Cotas Firestore (`src/server/superadminHealthRoutes.ts` — 15 rotas)

| # | Método | Endpoint | Funcionalidade | Repositório / Motor | Coleção Firestore | Autorização | Teste Associado | Status Impl. | Status Validação |
|---|---|---|---|---|---|---|---|---|---|
| 110 | GET | `/api/health/live` | Liveness probe (`4.0.0-beta.8`) | Estático (processo) | Nenhuma | Público | `CASE_A`, `test:phase2` #1, preview live | Firestore-only | `TESTADO_LOCALMENTE` |
| 111 | GET | `/api/health/ready` | Readiness probe estrito Firestore | `checkFirestoreHealth` | `_health` (read-only ping) | Público | `CASE_A` (503), `CASE_D` (200), preview live (503) | Firestore-only | `TESTADO_LOCALMENTE` |
| 112 | GET | `/api/superadmin/status` | Status de bootstrap Super Admin | `ctx.superadmins` | `superadminAccounts` | Público (sem dados sensíveis) | `empty-firestore-e2e` #1 | Firestore-only | `TESTADO_LOCALMENTE` |
| 113 | POST | `/api/superadmin/claim` | **PERMANENTEMENTE DESABILITADO (403)** | Bloqueado (`PUBLIC_CLAIM_DISABLED`) | Nenhuma | Negado sempre | `empty-firestore-e2e` #1, `CASE_D` | Desabilitado | `TESTADO_LOCALMENTE` |
| 114 | POST | `/api/superadmin/login` | Login Super Admin com scrypt + MFA | `ctx.superadmins`, `ctx.sessions` | `superadminAccounts`, `sessions`, `rateLimits` | Público (rate limit) | `test:phase2` #8 | Firestore-only | `TESTADO_LOCALMENTE` |
| 115 | POST | `/api/superadmin/logout` | Encerra sessão Super Admin | `ctx.sessions` | `sessions` | `requireSuperadmin` | `test:phase2` #8 | Firestore-only | `TESTADO_LOCALMENTE` |
| 116 | POST | `/api/superadmin/sessions/revoke-all` | Revoga sessões Super Admin | `ctx.sessions` | `sessions` | `requireSuperadmin` | `CT-142` | Firestore-only | `ESTATICO_COMPILADO` |
| 117 | GET | `/api/superadmin/accounts` | Lista contas Super Admin (sem hashes) | `ctx.superadmins` | `superadminAccounts` | `requireSuperadmin` | `ESTATICO_COMPILADO` | Firestore-only | `ESTATICO_COMPILADO` |
| 118 | POST | `/api/superadmin/accounts` | Cria conta Super Admin adicional | `ctx.superadmins`, `ctx.audit` | `superadminAccounts`, `auditLogs` | `requireSuperadmin` | `ESTATICO_COMPILADO` | Firestore-only | `ESTATICO_COMPILADO` |
| 119 | POST | `/api/superadmin/mfa/setup` | Gera segredo TOTP AES-256-GCM | `ctx.superadmins` | `superadminAccounts` | `requireSuperadmin` | `CT-143` | Firestore-only | `TESTADO_LOCALMENTE` |
| 120 | POST | `/api/superadmin/mfa/verify` | Valida e ativa MFA + recovery codes | `ctx.superadmins` | `superadminAccounts` | `requireSuperadmin` | `CT-143` | Firestore-only | `TESTADO_LOCALMENTE` |
| 121 | GET | `/api/superadmin/system-health` | Saúde consolidada Firestore + métricas 24h | `checkFirestoreHealth`, `ctx.telemetry` | `systemLogs`, `apiLatency` | `requireSuperadmin` | `ESTATICO_COMPILADO` | Firestore-only | `ESTATICO_COMPILADO` |
| 122 | GET | `/api/superadmin/system-logs` | Consulta logs estruturados sem segredos | `ctx.telemetry` | `systemLogs` | `requireSuperadmin` | `ESTATICO_COMPILADO` | Firestore-only | `ESTATICO_COMPILADO` |
| 123 | GET | `/api/superadmin/firestore/quota` | Telemetria de leituras/escritas Spark/Blaze | `getQuotaTelemetry`, `inspectFirestoreEnvironment` | Memória + config | `requireSuperadmin` | `test:phase2` #8, `CT-200` | Firestore-only | `TESTADO_LOCALMENTE` |
| 124 | POST | `/api/superadmin/firestore/quota/reset` | Zera contadores locais de cota | `resetQuotaTelemetry` | Memória | `requireSuperadmin` | `test:phase2` #8 | Firestore-only | `TESTADO_LOCALMENTE` |

---

## 4. Resumo de Compatibilidade com Firestore Vazio

| Fluxo | Funciona em DB vazio? | Evidência |
|---|---|---|
| Boot sem `SQL_*` | **Sim** | `CASE_A`, `CASE_D`, `empty-firestore-e2e` #1 |
| Primeiro dono + primeira barbearia | **Sim** (sem virar Super Admin) | `empty-firestore-e2e` #2 |
| Segunda barbearia isolada | **Sim** | `empty-firestore-e2e` #3 |
| Profissionais, serviços, produtos, agenda | **Sim** | `empty-firestore-e2e` #4 |
| Caixa, PDV, estoque, comissão, webhook MP | **Sim** | `empty-firestore-e2e` #5 |
| Provisionamento exclusivo Super Admin CLI | **Sim** (`--confirm-owner` obrigatório) | `empty-firestore-e2e` #6 |
| Persistência após reinício (snapshot/reimport) | **Sim** | `empty-firestore-e2e` #7 |
