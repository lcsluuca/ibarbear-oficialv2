# iBarbear Studio 4.0.0-beta.8 — Documento de Segurança

Este documento consolida as proteções ativas da arquitetura exclusiva **Firebase Firestore** na versão `4.0.0-beta.8`.

---

## 1. Controles de Autenticação, Sessões e Privilégios

- **Sem claim público de Super Admin**: `POST /api/superadmin/claim` retorna permanentemente HTTP **`403`** (`PUBLIC_CLAIM_DISABLED`). O código legado de promoção pública foi removido.
- **CLI exclusiva do proprietário (`scripts/provision-admin.ts`)**:
  - Exige `--confirm-owner`, `--email`, `--name` e senha forte (sem senha padrão).
  - Impede criação de administradores adicionais sem `--allow-additional`.
  - Nunca eleva automaticamente um dono comum de barbearia.
  - Suporta **MFA TOTP cifrado com AES-256-GCM** e códigos de recuperação.
  - Registra auditoria imutável em `auditLogs`.
- **Senhas e sessões**:
  - Hash **scrypt** com salt individual (`crypto.scrypt` / comparação timing-safe).
  - Sessões persistidas na coleção `sessions` com `jti` único, expiração e revogação individual ou global.
  - Cookie `HttpOnly`, `SameSite=lax` (configurável), `Secure` em produção e token de sessão comum mantido apenas em memória no frontend.
- **Rate limiting distribuído no Firestore**:
  - `src/middleware/rateLimit.ts` usa exclusivamente a coleção `rateLimits` em homologação e produção (fallback em memória é bloqueado fora de `APP_ENV=test` + `RATE_LIMIT_STORE=memory`).

---

## 2. Isolamento Multi-Tenant e Autorização

- Todas as coleções de domínio vivem sob `barbershops/{barbershopId}/*`.
- `assertTenantOwnership()` bloqueia qualquer tentativa de acesso ou spoofing cross-tenant (`TenantIsolationError`).
- Verificações RBAC por papel (`owner`, `manager`, `financial`, `auditor`, `reception`, `barber`) em todas as rotas financeiras, de equipe, estoque e auditoria.
- Ambiente **Sandbox** isolado em `barbershopId` distinto, sem jamais alterar registros da loja real.

---

## 3. Integridade Financeira e Concorrência

- **Centavos inteiros obrigatórios** (`assertIntegerCents`) em preços, comissões, descontos, pagamentos, trocos, estornos e saldo de vale-presente.
- **Transações atômicas Firestore** (`runTransaction`):
  - Agendamentos (`slotReservations` impede double-booking concorrente).
  - Baixa e ajuste de estoque (nunca permite saldo negativo).
  - Caixa (impede dois caixas abertos simultaneamente; exige justificativa em divergência).
  - PDV com `idempotencyKey` (impede cobrança duplicada).
  - Repasse de comissões (bloqueia duplo pagamento de um mesmo item).
  - Webhook Mercado Pago (idempotente + guarda monotônica — `pending` nunca regride `approved`).
- **Auditoria imutável**: alterações críticas (admin, caixa, desconto, estorno, comissão) geram registro em `auditLogs`.

---

## 4. Segurança do Firestore, Regras e Segredos

- **`firestore.rules` default-deny**: todas as coleções canônicas bloqueiam leitura/escrita direta por clientes não privilegiados; o acesso ocorre exclusivamente pelo backend Express autenticado. Validação estática `npm run rules:lint` aprovada.
- **Menor privilégio**: a conta de serviço dedicada na Hostinger deve possuir apenas **`roles/datastore.user`**. Nunca usar `Owner`, `Editor` ou contas compartilhadas.
- **Desacoplamento de Korte/ELECE/AI Studio**: `src/lib/firebase-admin.ts` e `src/lib/firebase.ts` não carregam mais `firebase-applet-config.json`.
- **Bloqueio de Base64 no Firestore**: `assertNoRawBase64Image()` exige uso de `StorageProvider`.
- **Trava de produção**: `APP_ENV=production` não sobe sem `ALLOW_PRODUCTION_FIRESTORE=true`.
- **Higiene de segredos e frontend**:
  - `.env.example` e `.env.hostinger.firestore.example` contêm apenas placeholders vazios.
  - Build do frontend gera **`0` source maps** (`MAPS=0`).
  - Nenhuma chamada LLM ou exposição de `GEMINI_API_KEY`.
- **Auditoria de dependências (`npm audit --omit=dev --audit-level=high`)**:
  - **0 vulnerabilidades altas ou críticas** em dependências de produção (4 moderadas transitivas associadas a `minimatch`/`vite-plugin-pwa`).

---

## 5. Riscos Residuais e Recomendações Pré-Produção

1. **Testes no emulador oficial e no Firestore real**: ainda pendentes (requer Java JDK 25+ via GitHub Actions `.github/workflows/firebase-tests.yml` e conta de serviço dedicada em `ibarbear`).
2. **Assinatura de webhook Mercado Pago e SMTP**: precisam de credenciais reais na Hostinger antes da abertura comercial.
3. **Chaves públicas `VITE_FIREBASE_*`**: se desejar Login com Google, configure-as no painel antes do build e habilite o provedor + domínios autorizados no Firebase Console.
4. **Backups externos**: agende exportação periódica com hash SHA-256 fora do servidor da Hostinger.
