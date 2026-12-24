# Security Specification — iBarbear Studio 4.0.0-beta.1 (Firestore Rules)

## 1. Arquitetura Zero-Trust (Backend-Authoritative)
No modelo **iBarbear Studio 4.0.0-beta.1**, o frontend **não** lê nem grava coleções privadas diretamente no Cloud Firestore.
- Toda operação de negócio, agendamento público, leitura de CRM, PDV/comandas, caixa, financeiro, sessões e console administrativo passa exclusivamente pelo servidor **Node.js + Express** utilizando o **Firebase Admin SDK** com validação explícita de identidade, vínculo de barbearia (`barbershopId`), perfil e permissão granular.
- Consequentemente, `firestore.rules` aplica **negação explícita padrão (`allow read, write: if false;`)** para todas as coleções e subcoleções declaradas no `firebase-blueprint.json`, bloqueando qualquer tentativa de acesso direto via SDK cliente ou REST API pública do Firestore.

## 2. Invariantes de Segurança
1. **Isolamento Multi-Tenant**: Nenhum usuário autenticado no cliente pode listar `barbershops`, `clients`, `orders`, `payments`, `auditLogs` ou `cashRegisters` diretamente.
2. **Proteção de PII e Fotos Privadas**: Dados pessoais de clientes e referências de fotos de corte ficam inacessíveis ao cliente Firestore direto.
3. **Imutabilidade Financeira e Auditoria**: `auditLogs`, `cashMovements`, `payments`, `stockMovements` e `integrityChecks` não aceitam criação, alteração ou exclusão direta via cliente.
4. **Proteção de Sessões, Tokens e Superadmin**: `sessions`, `authTokens`, `rateLimitBuckets`, `platformAdmins`, `platformSettings` e `systemLogs` permanecem estritamente privados no servidor.

## 3. "Dirty Dozen" — 12 Payloads Adversariais Bloqueados
1. Leitura direta de `users/{userId}` por outro usuário autenticado → `PERMISSION_DENIED`.
2. Criação direta de usuário em `users/{userId}` auto-atribuindo `role: "superadmin"` → `PERMISSION_DENIED`.
3. Listagem irrestrita (`list`) de `/barbershops` por visitante anônimo ou autenticado → `PERMISSION_DENIED`.
4. Escrita direta em `/barbershops/{barbershopId}/orders/{orderId}` com `status: "paid"` e `paidCents: 0` → `PERMISSION_DENIED`.
5. Escrita direta em `/barbershops/{barbershopId}/clients/{clientId}` tentando vazar PII ou alterar `creditBalanceCents` → `PERMISSION_DENIED`.
6. Alteração direta em `/barbershops/{barbershopId}/auditLogs/{auditId}` tentando apagar rastro financeiro → `PERMISSION_DENIED`.
7. Criação direta em `/barbershops/{barbershopId}/payments/{paymentId}` com valor negativo ou campo fantasma `isVerified: true` → `PERMISSION_DENIED`.
8. Leitura ou escrita direta em `/sessions/{jti}` tentando sequestrar ou des-revogar sessão → `PERMISSION_DENIED`.
9. Leitura direta em `/authTokens/{tokenHash}` tentando enumerar tokens de redefinição de senha → `PERMISSION_DENIED`.
10. Escrita direta em `/platformAdmins/{adminId}` tentando escalonar privilégio `global_admin` → `PERMISSION_DENIED`.
11. Escrita direta em `/subscriptionPayments/{paymentId}` simulando `status: "approved"` sem webhook Mercado Pago → `PERMISSION_DENIED`.
12. Tentativa de injeção de ID inválido/gigante (`> 128` chars) ou campo extra em qualquer documento → `PERMISSION_DENIED`.
