# IBARBEAR STUDIO 4.0.0-beta.2 — Auditoria Completa de Dependências de Banco e Rotas

**Data da Auditoria Inicial (Pré-Alteração):** 2026-12-24  
**Versão Base Auditada:** `4.0.0-beta.1` -> Alvo `4.0.0-beta.2`  
**Escopo:** Mapeamento integral de todos os **122 endpoints HTTP**, middlewares, helpers de infraestrutura, esquemas PostgreSQL (33 tabelas), repositórios (`src/database/`), storage, regras (`firestore.rules`) e índices (`firestore.indexes.json`) antes de qualquer modificação de código da Fase 2.

---

## 1. Sumário Executivo da Auditoria Pré-Fase 2

| Camada | Quantidade | Situação na `4.0.0-beta.1` | Alvo na `4.0.0-beta.2` |
|---|---:|---|---|
| Rotas em `server.ts` | 41 | 100% acopladas a `db` (Drizzle/PostgreSQL), exceto `/api/storage/*` | Dual-provider (`postgres` / `firestore`) sem fallback silencioso |
| Rotas em `src/server/financeRoutes.ts` | 42 | 100% acopladas a `db` (Drizzle/PostgreSQL) | Dual-provider com transações ACID oficiais Firestore |
| Rotas em `src/server/authSecurityRoutes.ts` | 16 | 100% acopladas a `db` (Drizzle/PostgreSQL) | Dual-provider + continuidade de contas sem cópia de segredos |
| Rotas em `src/server/superadminHealthRoutes.ts` | 13 | 100% acopladas a `db` (Drizzle/PostgreSQL) | Dual-provider + Health/Telemetria Firebase Spark |
| Rotas em `src/server/studio32Routes.ts` | 10 | 100% acopladas a `db` (Drizzle/PostgreSQL) | Dual-provider (40 verificações, auditoria, sandbox, IA) |
| **Total de Endpoints HTTP** | **122** | **2 compatíveis (`/api/storage/*`, `/api/health/live` parcial) / 119 PG-only** | **122 compatíveis em `DATABASE_PROVIDER=firestore`** |
| Middlewares & Core (`auth.ts`, `rateLimit.ts`, `logger.ts`, `demo-seed.ts`) | 4 | `rateLimit.ts` tinha suporte Firestore com fallback em memória; `auth.ts`, `logger.ts` e `demo-seed.ts` 100% PG | 100% compatíveis com Firestore + guarda explícita contra consulta PG acidental |
| Tabelas PostgreSQL (`src/db/schema.ts`) | 33 | 19 interfaces de repositório + 5 motores transacionais já implementados | Cobertura total das 33 tabelas (diretas + subestruturas) |

---

## 2. Inventário Completo dos 122 Endpoints

### 2.1 `server.ts` (41 Endpoints)

| # | Arquivo | Endpoint | Método | Funcionalidade | Dependência Atual (`beta.1`) | Repositório Correspondente | Compatibilidade Firestore (`beta.1`) | Risco |
|---:|---|---|---|---|---|---|---|---|
| 1 | `server.ts` | `/api/workspace` | `GET` | Carrega contexto completo da barbearia autenticada | Drizzle `db` direto (`barbershops`, `professionals`, `services`, `products`, `appointments`, `clients`, `payments`) | `barbershops`, `professionals`, `services`, `products`, `appointments`, `clients`, `subscriptions` | Incompatível (PG direto) | Alto |
| 2 | `server.ts` | `/api/barbershop/check-slug` | `GET` | Verifica disponibilidade de slug público | Drizzle `db.select(barbershops)` | `barbershops.findBySlug` | Incompatível (PG direto) | Baixo |
| 3 | `server.ts` | `/api/barbershop` | `PATCH` | Atualiza perfil, horários, tema e imagens (offload Storage) | Drizzle `db.update(barbershops)` + `recordAudit` | `barbershops.update`, `audit.append` | Incompatível (PG direto) | Médio |
| 4 | `server.ts` | `/api/professionals` | `POST` | Cadastra profissional | Drizzle `db.insert(professionals)` | `professionals.create` | Incompatível (PG direto) | Médio |
| 5 | `server.ts` | `/api/professionals/:id` | `PATCH` | Edita profissional | Drizzle `db.update(professionals)` | `professionals.update` | Incompatível (PG direto) | Médio |
| 6 | `server.ts` | `/api/professionals/:id` | `DELETE` | Remove/desativa profissional | Drizzle `db.delete(professionals)` / `appointments` | `professionals.remove` (novo método) | Incompatível (PG direto) | Alto |
| 7 | `server.ts` | `/api/services` | `POST` | Cadastra serviço | Drizzle `db.insert(services)` | `services.create` | Incompatível (PG direto) | Baixo |
| 8 | `server.ts` | `/api/services/:id` | `PATCH` | Edita serviço | Drizzle `db.update(services)` | `services.update` | Incompatível (PG direto) | Baixo |
| 9 | `server.ts` | `/api/services/:id` | `DELETE` | Remove serviço | Drizzle `db.delete(services)` | `services.remove` | Incompatível (PG direto) | Baixo |
| 10 | `server.ts` | `/api/products` | `GET` | Lista produtos e histórico recente de movimentações | Drizzle `db.select(products, stockMovements)` | `products.listByShop`, `inventory.listMovements` | Incompatível (PG direto) | Baixo |
| 11 | `server.ts` | `/api/products` | `POST` | Cadastra produto + imagem offload + estoque inicial | Drizzle `db.transaction` (`products`, `stockMovements`) | `products.create`, `inventory.adjustStockAtomic` | Incompatível (PG direto) | Médio |
| 12 | `server.ts` | `/api/products/:id` | `PATCH` | Edita produto | Drizzle `db.update(products)` | `products.update` | Incompatível (PG direto) | Médio |
| 13 | `server.ts` | `/api/products/:id` | `DELETE` | Exclui/desativa produto | Drizzle `db.delete(products)` | `products.remove` | Incompatível (PG direto) | Médio |
| 14 | `server.ts` | `/api/products/:id/stock` | `POST` | Ajusta estoque com movimentação atômica | Drizzle `db.transaction(products, stockMovements)` | `inventory.adjustStockAtomic` | Incompatível (PG direto) | Alto |
| 15 | `server.ts` | `/api/appointments/availability` | `GET` | Calcula horários disponíveis na agenda | Drizzle `db.select(professionals, services, appointments)` | `professionals`, `services`, `appointments` | Incompatível (PG direto) | Médio |
| 16 | `server.ts` | `/api/appointments` | `POST` | Cria agendamento com trava anti-conflito + CRM + comanda | Drizzle `db.transaction` + advisory lock PG | `appointments.createAtomic`, `clients`, `createOrderForAppointment` | Incompatível (PG direto) | Crítico |
| 17 | `server.ts` | `/api/appointments/:id` | `PATCH` | Reagenda, antecipa ou altera status (gera/atualiza comanda) | Drizzle `db.transaction` + advisory lock PG | `appointments.rescheduleAtomic`, `updateStatus`, `orders` | Incompatível (PG direto) | Crítico |
| 18 | `server.ts` | `/api/appointments/:id` | `DELETE` | Exclui agendamento | Drizzle `db.delete(appointments)` | `appointments.remove` (novo método) | Incompatível (PG direto) | Médio |
| 19 | `server.ts` | `/api/diagnostics/client-error` | `POST` | Registra erro de frontend | Drizzle `db.insert(clientErrorLogs)` | `telemetry.recordClientError` (novo) | Incompatível (PG direto) | Baixo |
| 20 | `server.ts` | `/api/clients` | `GET` | Lista clientes CRM com métricas calculadas | Drizzle `db.select(clients, appointments, cutPhotos, notes)` | `clients.listByShop`, `appointments`, `crm` (novo) | Incompatível (PG direto) | Médio |
| 21 | `server.ts` | `/api/clients` | `POST` | Cria cliente com normalização de telefone e LGPD | Drizzle `db.insert(clients)` | `clients.create` | Incompatível (PG direto) | Médio |
| 22 | `server.ts` | `/api/crm/config` | `PATCH` | Atualiza regras CRM do estabelecimento | Drizzle `db.update(barbershops)` | `barbershops.update` | Incompatível (PG direto) | Baixo |
| 23 | `server.ts` | `/api/clients/:id` | `GET` | Detalhe completo do cliente, histórico, fotos e notas | Drizzle `db.select` | `clients.findById`, `crm`, `appointments` | Incompatível (PG direto) | Médio |
| 24 | `server.ts` | `/api/clients/:id` | `PATCH` | Atualiza cadastro e consentimentos LGPD | Drizzle `db.update(clients)` | `clients.update` | Incompatível (PG direto) | Médio |
| 25 | `server.ts` | `/api/clients/:id` | `DELETE` | Remove cliente CRM e desvincular histórico | Drizzle `db.delete(clients)` | `clients.remove` (novo) | Incompatível (PG direto) | Médio |
| 26 | `server.ts` | `/api/clients/:id/notes` | `POST` | Adiciona anotação CRM ao cliente | Drizzle `db.insert(clientActivityNotes)` | `crm.addNote` (novo) | Incompatível (PG direto) | Baixo |
| 27 | `server.ts` | `/api/clients/:id/photos` | `POST` | Upload seguro de foto de corte (LGPD + Storage) | Drizzle `db.insert(clientCutPhotos)` | `crm.addPhoto` (novo) + `StorageProvider` | Incompatível (PG direto) | Médio |
| 28 | `server.ts` | `/api/clients/:id/photos/:photoId/file` | `GET` | Entrega binário protegido de foto de corte | Drizzle `db.select(clientCutPhotos)` + `StorageProvider` | `crm.findPhoto` (novo) + `StorageProvider` | Incompatível (PG direto) | Médio |
| 29 | `server.ts` | `/api/clients/:id/photos/:photoId` | `DELETE` | Exclui foto de corte do Storage e banco | Drizzle `db.delete(clientCutPhotos)` | `crm.deletePhoto` (novo) + `StorageProvider` | Incompatível (PG direto) | Médio |
| 30 | `server.ts` | `/api/public/barbershop/:slug` | `GET` | Página pública de agendamento da barbearia | Drizzle `db.select(barbershops, professionals, services, products)` | `barbershops.findBySlug`, `professionals`, `services`, `products` | Incompatível (PG direto) | Alto |
| 31 | `server.ts` | `/api/public/barbershop/:slug/availability` | `GET` | Slots públicos disponíveis por profissional/data | Drizzle `db.select(appointments)` | `appointments.listByShop` | Incompatível (PG direto) | Alto |
| 32 | `server.ts` | `/api/public/barbershop/:slug/next-available` | `GET` | Busca próximo horário livre em horizonte configurado | Drizzle `db.select(appointments)` | `appointments.listByShop` | Incompatível (PG direto) | Médio |
| 33 | `server.ts` | `/api/public/barbershop/:slug/appointments` | `POST` | Reserva pública com rate limit + atomicidade anti-duplicidade | Drizzle `db.transaction` + advisory lock PG | `appointments.createAtomic`, `clients` | Incompatível (PG direto) | Crítico |
| 34 | `server.ts` | `/api/support` | `POST` | Registra ticket de suporte | Drizzle `db.insert(supportTickets)` | `support.createTicket` (novo) | Incompatível (PG direto) | Baixo |
| 35 | `server.ts` | `/api/subscription/checkout` | `POST` | Gera intenção e preferência Mercado Pago | Drizzle `db.insert/update(subscriptionPayments)` | `subscriptions.createPaymentIntent`, `updatePayment` | Incompatível (PG direto) | Alto |
| 36 | `server.ts` | `/api/webhooks/mercadopago` | `POST` | Webhook HMAC-SHA256 + ativação idempotente de assinatura | Drizzle `db.transaction(subscriptionPayments, barbershops, auditLogs)` | `subscriptions.processWebhookAtomic` (novo) | Incompatível (PG direto) | Crítico |
| 37 | `server.ts` | `/api/superadmin/overview` | `GET` | Lista global de barbearias, tickets e auditoria | Drizzle `db.select` agregado | `superadmin`, `barbershops`, `support`, `audit` | Incompatível (PG direto) | Alto |
| 38 | `server.ts` | `/api/superadmin/barbershops/:id` | `GET` | Detalhe global do tenant + cobranças | Drizzle `db.select(barbershops, users, subscriptionPayments)` | `barbershops`, `users`, `subscriptions` | Incompatível (PG direto) | Alto |
| 39 | `server.ts` | `/api/superadmin/barbershops/:id` | `PATCH` | Altera plano, status ou vigência do tenant | Drizzle `db.update(barbershops)` | `barbershops.update`, `audit.append` | Incompatível (PG direto) | Alto |
| 40 | `server.ts` | `/api/storage/public/:shopSeg/:folder/:file` | `GET` | Serve imagens públicas offloaded do Storage | `StorageProvider.readObject` | `StorageProvider` | Compatível (independente de PG) | Baixo |
| 41 | `server.ts` | `/api/storage/private/:shopSeg/:folder/:file` | `GET` | Serve imagens privadas com validação de tenant | `resolveTenant` (Drizzle) + `StorageProvider` | `authorizeTenantOperation` + `StorageProvider` | Parcial (tenant via PG) | Alto |

---

### 2.2 `src/server/authSecurityRoutes.ts` (16 Endpoints)

| # | Arquivo | Endpoint | Método | Funcionalidade | Dependência Atual (`beta.1`) | Repositório Correspondente | Compatibilidade Firestore (`beta.1`) | Risco |
|---:|---|---|---|---|---|---|---|---|
| 42 | `authSecurityRoutes.ts` | `/api/auth/register` | `POST` | Cadastro de conta + token verificação de e-mail | Drizzle `db` (`users`, `authTokens`, `userSessions`) | `users`, `authTokens` (novo), `sessions` | Incompatível (PG direto) | Crítico |
| 43 | `authSecurityRoutes.ts` | `/api/auth/login` | `POST` | Login por senha com lockout + sessão persistente | Drizzle `db` (`users`, `userSessions`) | `users`, `sessions` | Incompatível (PG direto) | Crítico |
| 44 | `authSecurityRoutes.ts` | `/api/auth/firebase-sync` | `POST` | Sincroniza sessão HTTP cookie após Firebase Sign-In | Drizzle `db` (`barbershops`, `userSessions`) | `barbershops`, `sessions` | Incompatível (PG direto) | Alto |
| 45 | `authSecurityRoutes.ts` | `/api/auth/demo` | `POST` | Entra na barbearia demo isolada | `ensureDemoTenant()` (PG direto) + `sessions` | `ensureDemoTenant` dual-provider + `sessions` | Incompatível (PG direto) | Médio |
| 46 | `authSecurityRoutes.ts` | `/api/auth/logout` | `POST` | Encerra sessão e revoga JTI | `revokeSessionByJti` (Drizzle) | `sessions.revokeByJti` | Incompatível (PG direto) | Médio |
| 47 | `authSecurityRoutes.ts` | `/api/auth/sessions` | `GET` | Lista sessões ativas do usuário | Drizzle `db.select(userSessions)` | `sessions.listActiveByUser` | Incompatível (PG direto) | Médio |
| 48 | `authSecurityRoutes.ts` | `/api/auth/sessions/:jti` | `DELETE` | Revoga sessão específica do usuário | Drizzle `db.update(userSessions)` | `sessions.revokeByJti` | Incompatível (PG direto) | Médio |
| 49 | `authSecurityRoutes.ts` | `/api/auth/sessions/revoke-all` | `POST` | Revoga todas as sessões do usuário (`tokenVersion++`) | Drizzle `db` (`users`, `userSessions`) | `sessions.revokeAllForUser` | Incompatível (PG direto) | Alto |
| 50 | `authSecurityRoutes.ts` | `/api/auth/verify-email` | `POST` | Confirma código de verificação de e-mail | `verifyAndConsumeHashedAuthToken` + `users` | `authTokens.consume` + `users.update` | Incompatível (PG direto) | Alto |
| 51 | `authSecurityRoutes.ts` | `/api/auth/resend-verification` | `POST` | Reenvia token de verificação | `users` + `issueHashedAuthToken` | `users.findByEmail`, `authTokens.issue` | Incompatível (PG direto) | Médio |
| 52 | `authSecurityRoutes.ts` | `/api/auth/forgot-password` | `POST` | Gera código temporário de recuperação de senha | `users` + `issueHashedAuthToken` | `users.findByEmail`, `authTokens.issue` | Incompatível (PG direto) | Alto |
| 53 | `authSecurityRoutes.ts` | `/api/auth/reset-password` | `POST` | Redefine senha e revoga sessões anteriores | `verifyAndConsumeHashedAuthToken` + `users` + `sessions` | `authTokens.consume`, `users.update`, `sessions` | Incompatível (PG direto) | Crítico |
| 54 | `authSecurityRoutes.ts` | `/api/auth/change-password` | `POST` | Troca senha autenticado e revoga outras sessões | Drizzle `db` (`users`, `userSessions`) | `users`, `sessions` | Incompatível (PG direto) | Alto |
| 55 | `authSecurityRoutes.ts` | `/api/auth/request-email-change` | `POST` | Inicia troca de e-mail com token protegido | Drizzle `db` (`users`, `authTokens`) | `users`, `authTokens.issue` | Incompatível (PG direto) | Alto |
| 56 | `authSecurityRoutes.ts` | `/api/auth/confirm-email-change` | `POST` | Confirma troca de e-mail e revoga sessões | Drizzle `db` (`users`, `authTokens`, `userSessions`) | `authTokens.consume`, `users`, `sessions` | Incompatível (PG direto) | Alto |
| 57 | `authSecurityRoutes.ts` | `/api/sandbox/email-outbox` | `GET` | Consulta caixa de saída simulada de e-mails em não-produção | Memória local + auth middleware (PG) | `requireAuth` dual-provider | Parcial (auth via PG) | Baixo |

---

### 2.3 `src/server/superadminHealthRoutes.ts` (13 Endpoints)

| # | Arquivo | Endpoint | Método | Funcionalidade | Dependência Atual (`beta.1`) | Repositório Correspondente | Compatibilidade Firestore (`beta.1`) | Risco |
|---:|---|---|---|---|---|---|---|---|
| 58 | `superadminHealthRoutes.ts` | `/api/health/live` | `GET` | Liveness check (`status`, `version`, `provider`) | Config de ambiente | `env` | Compatível | Baixo |
| 59 | `superadminHealthRoutes.ts` | `/api/health/ready` | `GET` | Readiness DB/schema/config + provider ativo | Drizzle `db.execute(select 1)` + tables | `dbHealthCheck` dual-provider | Parcial (checa PG apenas) | Alto |
| 60 | `superadminHealthRoutes.ts` | `/api/superadmin/status` | `GET` | Estado de provisionamento do Super Admin | Drizzle `db` (`platformConfig`, `adminAccounts`) | `platformConfig` (novo), `superadmin` | Incompatível (PG direto) | Alto |
| 61 | `superadminHealthRoutes.ts` | `/api/superadmin/claim` | `POST` | Primeiro provisionamento em não-produção | Drizzle `db` (`adminAccounts`, `platformConfig`, `userSessions`) | `superadmin`, `platformConfig`, `sessions` | Incompatível (PG direto) | Alto |
| 62 | `superadminHealthRoutes.ts` | `/api/superadmin/login` | `POST` | Login Super Admin com conta individual + TOTP MFA + fallback chave mestra | Drizzle `db` (`adminAccounts`, `platformConfig`, `userSessions`) | `superadmin`, `platformConfig`, `sessions` | Incompatível (PG direto) | Crítico |
| 63 | `superadminHealthRoutes.ts` | `/api/superadmin/logout` | `POST` | Encerra sessão administrativa | `revokeSessionByJti` (Drizzle) | `sessions.revokeByJti` | Incompatível (PG direto) | Médio |
| 64 | `superadminHealthRoutes.ts` | `/api/superadmin/sessions/revoke-all` | `POST` | Revoga todas as sessões de admin | `revokeAllAdminSessions` (Drizzle) | `sessions.revokeAllForAdmin` | Incompatível (PG direto) | Alto |
| 65 | `superadminHealthRoutes.ts` | `/api/superadmin/accounts` | `GET` | Lista operadores administrativos | Drizzle `db.select(adminAccounts)` | `superadmin.listAccounts` | Incompatível (PG direto) | Médio |
| 66 | `superadminHealthRoutes.ts` | `/api/superadmin/accounts` | `POST` | Cria novo operador administrativo | Drizzle `db.insert(adminAccounts)` | `superadmin.createAccount` | Incompatível (PG direto) | Alto |
| 67 | `superadminHealthRoutes.ts` | `/api/superadmin/mfa/setup` | `POST` | Inicia QR Code TOTP MFA do admin | `generateTotpSecret` + Drizzle `db.update(adminAccounts)` | `superadmin.updateAccount` | Incompatível (PG direto) | Alto |
| 68 | `superadminHealthRoutes.ts` | `/api/superadmin/mfa/verify` | `POST` | Ativa MFA TOTP e gera códigos de recuperação | Drizzle `db.update(adminAccounts)` | `superadmin.updateAccount` | Incompatível (PG direto) | Alto |
| 69 | `superadminHealthRoutes.ts` | `/api/superadmin/system-health` | `GET` | Diagnóstico completo do sistema + cota Firebase Spark | Drizzle `db` (`systemLogs`, `clientErrorLogs`, `userSessions`, `barbershops`) | `telemetry` (novo), `sessions`, `barbershops`, `QuotaTracker` | Incompatível (PG direto) | Alto |
| 70 | `superadminHealthRoutes.ts` | `/api/superadmin/system-logs` | `GET` | Consulta paginada de logs e alertas | Drizzle `db.select(systemLogs, clientErrorLogs)` | `telemetry` (novo) | Incompatível (PG direto) | Médio |

---

### 2.4 `src/server/financeRoutes.ts` (42 Endpoints)

| # | Arquivo | Endpoint | Método | Funcionalidade | Dependência Atual (`beta.1`) | Repositório Correspondente | Compatibilidade Firestore (`beta.1`) | Risco |
|---:|---|---|---|---|---|---|---|---|
| 71 | `financeRoutes.ts` | `/api/finance/overview` | `GET` | Painel financeiro completo (DRE, KPIs, caixa, metas, comissões, insights) | Drizzle `db` (10 tabelas) | `orders`, `financial`, `appointments`, `products`, `cashRegisters`, `commissions` | Incompatível (PG direto) | Crítico |
| 72 | `financeRoutes.ts` | `/api/finance/kpis` | `GET` | KPIs padronizados por período | Drizzle `db` | `orders`, `financial`, `appointments` | Incompatível (PG direto) | Médio |
| 73 | `financeRoutes.ts` | `/api/finance/config` | `PATCH` | Salva regras financeiras e matriz de permissões por perfil | Drizzle `db.update(barbershops)` | `barbershops.update`, `audit.append` | Incompatível (PG direto) | Alto |
| 74 | `financeRoutes.ts` | `/api/finance/mark-link-shared` | `POST` | Marca compartilhamento do link público | Drizzle `db.update(barbershops)` | `barbershops.update` | Incompatível (PG direto) | Baixo |
| 75 | `financeRoutes.ts` | `/api/finance/audit` | `GET` | Lista trilha de auditoria financeira | Drizzle `db.select(auditLogs)` | `audit.listByShop` | Incompatível (PG direto) | Médio |
| 76 | `financeRoutes.ts` | `/api/team-members` | `GET` | Lista membros da equipe e matriz granular | Drizzle `db.select(teamMembers)` | `team.listByShop` | Incompatível (PG direto) | Médio |
| 77 | `financeRoutes.ts` | `/api/team-members` | `POST` | Adiciona/vincula membro com perfil e permissões | Drizzle `db.insert(teamMembers)` | `team.create` | Incompatível (PG direto) | Alto |
| 78 | `financeRoutes.ts` | `/api/team-members/:id` | `DELETE` | Remove membro da equipe | Drizzle `db.delete(teamMembers)` | `team.deactivate` | Incompatível (PG direto) | Médio |
| 79 | `financeRoutes.ts` | `/api/cash-registers` | `GET` | Lista histórico de caixas | Drizzle `db.select(cashRegisters)` | `cashRegisters.listByShop` | Incompatível (PG direto) | Médio |
| 80 | `financeRoutes.ts` | `/api/cash-registers/current` | `GET` | Retorna caixa aberto e totais em tempo real | Drizzle `db.select(cashRegisters, cashMovements)` | `cashRegisters.findOpen`, `listMovements` | Incompatível (PG direto) | Alto |
| 81 | `financeRoutes.ts` | `/api/cash-registers/:id/movements` | `GET` | Lista movimentações de um caixa | Drizzle `db.select` | `cashRegisters.findById`, `listMovements` | Incompatível (PG direto) | Médio |
| 82 | `financeRoutes.ts` | `/api/cash-registers/open` | `POST` | Abertura atômica de caixa impedindo caixa duplo aberto | Drizzle `db.transaction` | `CashRegisterTransactionEngine.openRegister` | Incompatível (PG direto) | Crítico |
| 83 | `financeRoutes.ts` | `/api/cash-registers/:id/movements` | `POST` | Registra sangria, suprimento ou reforço com idempotência | Drizzle `db.transaction` | `CashRegisterTransactionEngine.recordMovement` | Incompatível (PG direto) | Crítico |
| 84 | `financeRoutes.ts` | `/api/cash-registers/:id/close` | `POST` | Fechamento cego/inteligente com alertas e auditoria | Drizzle `db.transaction` | `CashRegisterTransactionEngine.closeRegister` | Incompatível (PG direto) | Crítico |
| 85 | `financeRoutes.ts` | `/api/cash-registers/:id/adjust` | `POST` | Ajuste pós-conferência de caixa | Drizzle `db.transaction` | `CashRegisterTransactionEngine.adjustRegister` | Incompatível (PG direto) | Alto |
| 86 | `financeRoutes.ts` | `/api/orders` | `GET` | Lista comandas e vendas PDV | Drizzle `db` | `orders.listByShop` | Incompatível (PG direto) | Alto |
| 87 | `financeRoutes.ts` | `/api/orders/:id` | `GET` | Detalha uma comanda/venda específica | Drizzle `db` | `orders.findById` | Incompatível (PG direto) | Médio |
| 88 | `financeRoutes.ts` | `/api/orders` | `POST` | Cria comanda/PDV com estoque, comissão e desconto validado | Drizzle `db.transaction` | `OrderTransactionEngine.createOrder` | Incompatível (PG direto) | Crítico |
| 89 | `financeRoutes.ts` | `/api/orders/:id/items` | `POST` | Adiciona item e invalida aprovação anterior de desconto | Drizzle `db.transaction` | `OrderTransactionEngine.addOrderItem` | Incompatível (PG direto) | Crítico |
| 90 | `financeRoutes.ts` | `/api/orders/:id/items/:itemId` | `DELETE` | Remove item recalculando subtotal e limite de desconto | Drizzle `db.transaction` | `OrderTransactionEngine.removeOrderItem` | Incompatível (PG direto) | Alto |
| 91 | `financeRoutes.ts` | `/api/orders/:id` | `PATCH` | Atualiza descontos, gorjeta, cliente ou status | Drizzle `db.transaction` | `OrderTransactionEngine.updateOrder` | Incompatível (PG direto) | Alto |
| 92 | `financeRoutes.ts` | `/api/orders/:id/payments` | `POST` | Recebimento dividido/parcial/troco + baixa estoque + caixa + AR | Drizzle `db.transaction` | `OrderTransactionEngine.recordPayments` | Incompatível (PG direto) | Crítico |
| 93 | `financeRoutes.ts` | `/api/orders/:id/cancel` | `POST` | Cancela comanda aberta com justificativa | Drizzle `db.transaction` | `OrderTransactionEngine.cancelOrder` | Incompatível (PG direto) | Alto |
| 94 | `financeRoutes.ts` | `/api/orders/:id/refund` | `POST` | Estorno integral/parcial/somente pagamento + devolução estoque + caixa | Drizzle `db.transaction` | `RefundTransactionEngine.executeRefund` | Incompatível (PG direto) | Crítico |
| 95 | `financeRoutes.ts` | `/api/finance/orders/diagnose-refunds` | `POST` | Simula/repara estornos históricos inconsistentes (DEF-012) | Drizzle `db` | `orders.listByShop` + `orders.reconcileRefunds` | Incompatível (PG direto) | Médio |
| 96 | `financeRoutes.ts` | `/api/finance/categories` | `GET` | Lista categorias financeiras | Drizzle `db.select(expenseCategories)` | `financial.listCategories` | Incompatível (PG direto) | Baixo |
| 97 | `financeRoutes.ts` | `/api/finance/categories` | `POST` | Cria categoria personalizada | Drizzle `db.insert(expenseCategories)` | `financial.createCategory` | Incompatível (PG direto) | Baixo |
| 98 | `financeRoutes.ts` | `/api/finance/entries` | `GET` | Lista contas a pagar e a receber | Drizzle `db.select(financialEntries)` | `financial.listEntries` | Incompatível (PG direto) | Alto |
| 99 | `financeRoutes.ts` | `/api/finance/entries` | `POST` | Cria lançamentos recorrentes ou únicos com idempotência | Drizzle `db.transaction` | `financial.createEntry` | Incompatível (PG direto) | Alto |
| 100 | `financeRoutes.ts` | `/api/finance/entries/:id/pay` | `POST` | Baixa total ou parcial de título com impacto no caixa | Drizzle `db.transaction` | `financial.payEntryAtomic` (novo) | Incompatível (PG direto) | Crítico |
| 101 | `financeRoutes.ts` | `/api/finance/entries/:id/cancel` | `POST` | Cancela título financeiro | Drizzle `db.update(financialEntries)` | `financial.updateEntry` | Incompatível (PG direto) | Médio |
| 102 | `financeRoutes.ts` | `/api/finance/commission-rules` | `GET` | Lista regras de comissão | Drizzle `db.select(commissionRules)` | `commissions.listRules` | Incompatível (PG direto) | Médio |
| 103 | `financeRoutes.ts` | `/api/finance/commission-rules` | `POST` | Cria regra percentual, fixa ou progressiva | Drizzle `db.insert(commissionRules)` | `commissions.createRule` | Incompatível (PG direto) | Médio |
| 104 | `financeRoutes.ts` | `/api/finance/commission-rules/:id` | `DELETE` | Remove regra de comissão | Drizzle `db.delete(commissionRules)` | `commissions.deleteRule` | Incompatível (PG direto) | Baixo |
| 105 | `financeRoutes.ts` | `/api/finance/commissions/summary` | `GET` | Consolida comissões pagas e pendentes por profissional | Drizzle `db.select` | `commissions`, `orders`, `appointments`, `professionals` | Incompatível (PG direto) | Alto |
| 106 | `financeRoutes.ts` | `/api/finance/commissions/payouts` | `POST` | Fecha lote de repasse evitando duplicidade entre lotes | Drizzle `db.transaction` | `CommissionTransactionEngine.createPayout` | Incompatível (PG direto) | Crítico |
| 107 | `financeRoutes.ts` | `/api/finance/goals` | `GET` | Calcula progresso real de metas por loja/profissional | Drizzle `db.select` | `financial.listGoals`, `orders`, `clients`, `appointments` | Incompatível (PG direto) | Médio |
| 108 | `financeRoutes.ts` | `/api/finance/goals` | `POST` | Cria ou atualiza meta financeira | Drizzle `db.insert(financialGoals)` | `financial.createGoal` | Incompatível (PG direto) | Baixo |
| 109 | `financeRoutes.ts` | `/api/finance/goals/:id` | `DELETE` | Remove meta | Drizzle `db.delete(financialGoals)` | `financial.deleteGoal` | Incompatível (PG direto) | Baixo |
| 110 | `financeRoutes.ts` | `/api/finance/dre` | `GET` | Demonstração de Resultado do Exercício (caixa/competência) | Drizzle `db` | `orders`, `appointments`, `financial` | Incompatível (PG direto) | Alto |
| 111 | `financeRoutes.ts` | `/api/finance/gift-cards` | `GET` | Lista vales-presente | Drizzle `db.select(giftCards)` | `financial.listGiftCards` | Incompatível (PG direto) | Baixo |
| 112 | `financeRoutes.ts` | `/api/finance/gift-cards` | `POST` | Emite vale-presente | Drizzle `db.insert(giftCards)` | `financial.createGiftCard` | Incompatível (PG direto) | Médio |

---

### 2.5 `src/server/studio32Routes.ts` (10 Endpoints)

| # | Arquivo | Endpoint | Método | Funcionalidade | Dependência Atual (`beta.1`) | Repositório Correspondente | Compatibilidade Firestore (`beta.1`) | Risco |
|---:|---|---|---|---|---|---|---|---|
| 113 | `studio32Routes.ts` | `/api/audit-center` | `GET` | Central de auditoria com filtros por módulo/usuário/data/busca | Drizzle `db.select(auditLogs)` | `audit.listByShop` | Incompatível (PG direto) | Médio |
| 114 | `studio32Routes.ts` | `/api/finance/integrity` | `GET` | Executa 40 verificações de integridade financeira e persiste relatório | Drizzle `db` + `evaluateIntegrityChecks` | `integrity`, `orders`, `cashRegisters`, `financial`, `products`, `appointments` | Incompatível (PG direto) | Crítico |
| 115 | `studio32Routes.ts` | `/api/finance/integrity/history` | `GET` | Histórico de auditorias de integridade | Drizzle `db.select(integrityReports)` | `integrity.listReports` | Incompatível (PG direto) | Baixo |
| 116 | `studio32Routes.ts` | `/api/finance/intelligence` | `GET` | Inteligência financeira verificável com base real | Drizzle `db` | `orders`, `financial`, `products`, `professionals`, `appointments`, `clients` | Incompatível (PG direto) | Médio |
| 117 | `studio32Routes.ts` | `/api/sandbox/status` | `GET` | Status do ambiente Sandbox isolado do tenant | Drizzle `db.select(barbershops, orders, appointments, products, auditLogs)` | `barbershops`, `orders`, `appointments`, `products`, `audit` | Incompatível (PG direto) | Médio |
| 118 | `studio32Routes.ts` | `/api/sandbox/enter` | `POST` | Cria ou entra em tenant Sandbox isolado espelhando catálogo base | Drizzle `db.transaction` | `sandbox` / `barbershops` + repositórios de domínio | Incompatível (PG direto) | Alto |
| 119 | `studio32Routes.ts` | `/api/sandbox/exit` | `POST` | Retorna da barbearia Sandbox para a matriz de produção | Drizzle `db.select(barbershops)` | `barbershops.findById` | Incompatível (PG direto) | Baixo |
| 120 | `studio32Routes.ts` | `/api/sandbox/seed` | `POST` | Popula massa realista de homologação financeira no Sandbox | Drizzle `db` | Repositórios de domínio no contexto ativo | Incompatível (PG direto) | Alto |
| 121 | `studio32Routes.ts` | `/api/sandbox/reset` | `POST` | Limpa e reinicializa exclusivamente o tenant Sandbox | Drizzle `db` (delete por `barbershopId`) | `sandbox.purgeShopData` (novo) | Incompatível (PG direto) | Alto |
| 122 | `studio32Routes.ts` | `/api/sandbox/run-regression` | `POST` | Executa bateria automatizada CT-023..CT-060 no Sandbox | HTTP loop sobre rotas Express + Drizzle `db` | Automático ao migrar todas as rotas | Incompatível (PG direto) | Alto |

---

## 3. Middlewares, Helpers e Infraestrutura Auditados

| Módulo | Arquivo | Dependência Atual | Pendência para Fase 2 | Risco |
|---|---|---|---|---|
| Middleware Auth | `src/middleware/auth.ts` | Consulta direta PG (`users`, `adminAccounts`, `userSessions`, `authTokens`) em `createPersistedSession`, `revokeSessionByJti`, `revokeAllUserSessions`, `revokeAllAdminSessions`, `issueHashedAuthToken`, `verifyAndConsumeHashedAuthToken`, `resolveUserFromToken`, `touchSessionIfActive` | Migrar 100% para `getDatabaseContext()` mantendo assinatura de cookies e Firebase ID token sem cópia de senhas | Crítico |
| Autorização Multi-Tenant | Inexistente de forma centralizada (`resolveTenant` em `server.ts`) | Cada rota faz checks parciais (`shop.ownerId === req.authUser.id`) e `resolveCallerRoleAndPerms` retorna fallback `owner` se não achar membro | Criar `src/middleware/tenantAuth.ts` (`authorizeTenantOperation`) validando identidade, vínculo explícito ao tenant, status ativo, perfil (`owner/gerente/recepcionista/barbeiro/cliente/superadmin`), permissão granular, ownership do recurso e assinatura | Crítico |
| Rate Limit | `src/middleware/rateLimit.ts` | Já suporta Firestore, mas faz fallback silencioso em memória em erro e não respeita fail-fast quando esperado | Remover fallback silencioso incorreto em homologação Firestore ou contabilizar via `QuotaTracker` / driver | Médio |
| Logger Estruturado | `src/lib/logger.ts` | `db.insert(systemLogs)` direto quando `persist: true` | Roteamento dual-provider (`postgres` / `firestore`) sem tocar em PG quando `DATABASE_PROVIDER=firestore` | Alto |
| Demo Seed | `src/db/demo-seed.ts` | `db.transaction` direto para criar `studio-navalha` | Dual-provider (`postgres` / `firestore`) idempotente | Alto |
| Database Index / Guarda PG | `src/db/index.ts` | Exporta `db` e `pool` livremente sem guarda de provedor ativo | Adicionar proteção explícita que bloqueia qualquer query PG acidental quando `DATABASE_PROVIDER=firestore` | Crítico |
| Storage Provider | `src/database/storage/storageProvider.ts` | Valida apenas header Base64 + tamanho 5 MB + `resolveSafePath` básico | Validar magic bytes binários reais, compatibilidade MIME/extensão, path traversal rigoroso (`path.relative`), segregação public/private e proteção XSS em SVG | Alto |
| Regras & Índices Firestore | `firestore.rules`, `firestore.indexes.json` | 48 linhas em `firestore.rules` (passando ESLint), índices básicos | Verificar índices compostos para todas as novas queries paginadas/ordenadas e cobrir novas coleções (`authTokens`, `supportTickets`, `systemLogs`, `clientErrorLogs`, `platformConfig`, `outboxEvents`, `clientNotes`, `cutPhotos`) | Alto |
| Scripts de Migração / Rollback | `postgresToFirestore.ts`, `reconciler.ts`, `backupRestore.ts` | Divergência explicada entre `215` e `286` docs; rollback apenas esqueleto sem delta pós-migração nem reconciliação reversa `Firestore -> Postgres` | Separar contadores `entityDocumentsPrepared` vs `auxiliaryDocumentsPrepared`, validar por barbearia + relacionamento, implementar delta tracking + reconciliação reversa + trava de escrita | Crítico |

---

## 4. Plano de Correção Arquitetural (Fase 2)

1. Instanciar uma guarda explícita em `src/db/index.ts` (`assertPostgresAllowed()`) impedindo que qualquer consulta PostgreSQL execute silenciosamente com `DATABASE_PROVIDER=firestore`.
2. Expandir `src/database/interfaces/repositories.ts`, `postgres/index.ts` e `firestore/repositories.ts` com os novos sub-repositórios e transações atômicas faltantes (`authTokens`, `crm`, `support`, `platformConfig`, `telemetry`, `sandbox`, `orders` item/payment/refund/update/cancel, `cashRegisters` open/movement/close/adjust, `commissions` payout, `subscriptions` webhook, `financial` payEntry).
3. Implementar `src/middleware/tenantAuth.ts` para autorizar centralizadamente todas as rotas autenticadas.
4. Refatorar os 5 arquivos de rota (`server.ts`, `financeRoutes.ts`, `authSecurityRoutes.ts`, `superadminHealthRoutes.ts`, `studio32Routes.ts`) para consumirem exclusivamente `getDatabaseContext()` + motores transacionais + `StorageProvider`.
5. Instrumentar `QuotaTracker` completo em `src/database/providers/firestore/client.ts` e expor a telemetria Spark no `/api/superadmin/system-health` e na aba **Saúde do Sistema** do Super Admin sem alterar o layout/identidade visual.
6. Configurar suíte oficial de Emuladores Firebase (`demo-ibarbear`), `@firebase/rules-unit-testing`, scripts Linux/CI/PowerShell e executar bateria de homologação `CT-141` a `CT-200`.
