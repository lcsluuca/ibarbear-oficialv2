# iBarbear Studio 4.0.0-beta.1 — Segurança, Security Rules e LGPD

## 1. Modelo de Segurança em Camadas

O acesso aos dados no Firebase Edition segue três barreiras independentes:

1. **Backend Autorizado via Admin SDK**: o Express continua sendo a única camada autorizada a ler/gravar dados operacionais sensíveis, sessões, webhooks Mercado Pago e auditorias.
2. **Cloud Firestore Security Rules (`firestore.rules`) — Negação por Padrão (`Default Deny`)**:
   - Qualquer caminho não declarado explicitamente é negado (`allow read, write: if false`).
   - Regras validadas oficialmente com `npx eslint firestore.rules` (`@firebase/eslint-plugin-security-rules`) com **0 erros e 0 avisos** (`CT-130`).
3. **Bloqueio Fail-Closed em Produção**: qualquer tentativa de iniciar ou escrever no Firestore com `APP_ENV=production` ou `NODE_ENV=production` falha imediatamente (`CT-102`, `CT-103`).

---

## 2. Regras por Coleção (`firestore.rules` + `security_spec.md`)

| Coleção / Caminho | Leitura | Criação | Atualização / Exclusão |
| :--- | :--- | :--- | :--- |
| `users/{userId}` | Próprio usuário (`uid == userId`) | Próprio usuário sem escalar `role` | Permitido apenas alterando campos não privilegiados; `delete: false` |
| `barbershops/{shopId}` | Membro/Owner do tenant (ou público somente se `isPublished == true && isSandbox != true`) | Apenas servidor / owner verificado | Apenas owner/gerente sem alterar `plan`, `subscriptionStatus` ou `isSandbox` |
| `barbershops/{shopId}/auditLogs/{id}` | Owner/Gerente ou `platformAdmin` | Apenas via backend (Admin SDK) | **`update: false`, `delete: false` (imutável)** |
| `barbershops/{shopId}/stockMovements/{id}` | Membro ativo do tenant | Apenas transação de servidor | **Imutável (`update/delete: false`)** |
| `barbershops/{shopId}/cashMovements/{id}` | Equipe financeira do tenant | Apenas transação de servidor | **Imutável (`update/delete: false`)** |
| `barbershops/{shopId}/cutPhotos/{id}` | Membro ativo do tenant | Exige `consentGranted == true` e `storagePath` (sem Base64) | Apenas remoção LGPD pelo tenant/owner |
| `sessions/*`, `rateLimits/*`, `platformAdmins/*`, `uniqueConstraints/*`, `system/*` | **`false` para clientes** | **`false` para clientes** | **`false` para clientes** (somente Admin SDK) |

---

## 3. Proteção de Segredos e Dados Sensíveis

- **Exclusão na migração (`SENSITIVE_EXCLUDED_FIELDS`)**: `passwordHash`, `verificationToken`, `resetToken`, `mfaSecretEnc`, `mfaRecoveryHashesJson`, `userSessions` e `authTokens` **nunca são exportados do PostgreSQL para o Firestore**.
- **Credenciais Firebase**: restritas a variáveis de servidor (`FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`, `FIREBASE_SERVICE_ACCOUNT_PATH`). Nenhuma variável usa prefixo `VITE_`.
- **Sanitização em Logs e Endpoints**: `/api/health/ready`, `/api/superadmin/system-health` e os logs JSON estruturados mascaram credenciais e nunca exibem e-mails completos, tokens ou chaves privadas (`CT-099`, `CT-140`).
- **Armazenamento de Mídia e LGPD**:
  - Arquivos privados (`clients/*`, `cut_photos/*`) são servidos exclusivamente por `/api/storage/private/:shopSeg/:folder/:file` atrás de `requireAuth` + `resolveTenant(req, res)`.
  - Uploads de `cut_photos` exigem `consentGranted === true` (`CT-131`), bloqueando armazenamento sem consentimento explícito do cliente.

---

## 4. Deploy das Regras (Manual e Auditado)

As regras **não são implantadas automaticamente** pelo servidor Node.js. A publicação no projeto Firebase de homologação exige execução manual autenticada:

```bash
npm run rules:lint
firebase deploy --only firestore:rules,firestore:indexes --project <homolog-project-id>
```
