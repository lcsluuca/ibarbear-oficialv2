# iBarbear Studio 4.0.0-beta.8 — Guia Final de Implantação na Hostinger (Node.js 22)

Este guia descreve exatamente como publicar e operar o **iBarbear Studio `4.0.0-beta.8`** na hospedagem Node.js da **Hostinger**, utilizando **exclusivamente Firebase Cloud Firestore** (zero PostgreSQL).

---

## 1. Parâmetros do Painel Hostinger

| Campo | Valor |
|---|---|
| Framework | **Express** |
| Branch | `main` |
| Versão do Node.js | **22.x** |
| Runtime | **Node.js** |
| Diretório raiz | `./` |
| Gerenciador de pacotes | **npm** |
| Comando de instalação (se houver conflito de peer) | `npm ci --legacy-peer-deps` |
| Comando de build | `npm run build` |
| Comando de start | `npm start` (`node server.js`) |
| Entry file | **`server.js`** |
| Saída do frontend | **`dist/`** (sem `.map` — `MAPS=0`) |

> **Observação sobre dependências**: enquanto `vite@8.4.4` e `esbuild@0.25.x` coexistirem no lockfile, utilize `npm ci --legacy-peer-deps` (ou `npm install --legacy-peer-deps`) se a instalação padrão acusar `ERESOLVE`.

---

## 2. Pré-requisito de Segurança: Conta de Serviço Dedicada (`roles/datastore.user`)

1. No **Google Cloud Console** do projeto **`ibarbear`** (nunca `continual-quill-37cdj` / Korte ou ELECE):
   - Acesse **IAM e administração → Contas de serviço → Criar conta de serviço**.
   - Nome sugerido: `ibarbear-hostinger-backend`.
   - Conceda **exclusivamente** o papel mínimo: **`Cloud Datastore User` (`roles/datastore.user`)**.
   - **Nunca** conceda `Owner`, `Editor`, `Project IAM Admin` ou acesso à conta compartilhada `ais-sandbox`.
2. Gere uma chave JSON e **nunca** a envie para o GitHub nem para o chat.
3. Extraia os dois campos para as variáveis de ambiente seguras da Hostinger:
   - `FIREBASE_CLIENT_EMAIL`
   - `FIREBASE_PRIVATE_KEY` (mantenha as quebras de linha `\n` escapadas exatamente como no JSON).

---

## 3. Variáveis de Ambiente na Hostinger (Modelo Sem Segredos)

Use como base o arquivo `/.env.hostinger.firestore.example`.

### 3.1 Fase 1 — Homologação Oficial (`hml.ibarbear.com`)

```env
NODE_ENV=production
APP_ENV=homologation
PORT=3000
APP_URL=https://hml.ibarbear.com
ALLOWED_ORIGINS=https://hml.ibarbear.com
COOKIE_SAMESITE=lax
SERVE_STATIC=true

DATABASE_PROVIDER=firestore
FIREBASE_PROJECT_ID=ibarbear
FIRESTORE_DATABASE_ID=(default)
FIREBASE_PLAN_MODE=spark
FIREBASE_EDITION=standard
FIREBASE_REGION=southamerica-east1
FIREBASE_CLIENT_EMAIL=<preencher_no_painel_hostinger>
FIREBASE_PRIVATE_KEY=<preencher_no_painel_hostinger>

# Trava obrigatória mantida false durante homologação:
ALLOW_PRODUCTION_FIRESTORE=false
ALLOW_REAL_FIREBASE_SMOKE_TEST=false

# Segredo único >= 32 bytes (gere com: openssl rand -hex 32)
SESSION_SIGNING_SECRET=<preencher_no_painel_hostinger>
STRICT_ENV_VALIDATION=true
RATE_LIMIT_STORE=firestore
STORAGE_PROVIDER=local
STORAGE_LOCAL_DIR=./storage/uploads
```

### 3.2 Fase 2 — Liberação para Produção (`ibarbear.com`)

Altere **somente após** concluir integralmente a homologação oficial e aprovar os testes reais no projeto `ibarbear`:

```env
APP_ENV=production
APP_URL=https://ibarbear.com
ALLOWED_ORIGINS=https://ibarbear.com
ALLOW_PRODUCTION_FIRESTORE=true
```

Sem `ALLOW_PRODUCTION_FIRESTORE=true`, o servidor **recusa iniciar** em `APP_ENV=production` por segurança.

### 3.3 Variáveis Opcionais Recomendadas

| Grupo | Variáveis | Finalidade |
|---|---|---|
| **Login Google (Frontend — públicas)** | `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID` | Habilitam o botão "Entrar com Google" (definir **antes** de `npm run build`). Sem elas, o login por e-mail/senha continua 100% funcional. |
| **E-mail Transacional (SMTP)** | `EMAIL_PROVIDER=smtp`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM_NAME`, `SMTP_FROM_EMAIL` | Verificação de e-mail e recuperação de senha reais. |
| **Pagamentos (Mercado Pago)** | `MERCADOPAGO_ACCESS_TOKEN`, `MERCADOPAGO_WEBHOOK_SECRET`, `MERCADOPAGO_COLLECTOR_ID`, `MERCADOPAGO_WEBHOOK_TOLERANCE_SECONDS` | Checkout e webhook de assinaturas reais. |
| **MFA Admin** | `ADMIN_MFA_ENCRYPTION_KEY` | Chave dedicada AES-256-GCM para cifrar segredos TOTP de administradores. |
| **Alertas Spark** | `SPARK_DAILY_READ_LIMIT=50000`, `SPARK_DAILY_WRITE_LIMIT=20000`, `SPARK_DAILY_DELETE_LIMIT=20000` | Limites do painel interno de cotas (50/70/85/95%). |

> **Variáveis proibidas / removidas**: nenhuma variável `SQL_*` é necessária ou utilizada na versão `4.0.0-beta.8`. `GEMINI_API_KEY` também não é utilizada (o app não realiza chamadas LLM).

---

## 4. Publicação das Regras `firestore.rules`

No computador local autenticado no projeto `ibarbear`:

```bash
firebase deploy --only firestore:rules --project ibarbear
```

As regras aplicam política **default-deny** para acesso direto pelo navegador/SDK cliente — toda leitura e gravação passa exclusivamente pelo backend Express via Firebase Admin SDK.

---

## 5. Verificação Pós-Deploy na Hostinger

1. **`GET https://hml.ibarbear.com/api/health/live`** → esperado HTTP `200`:
   ```json
   { "status": "ok", "app": "iBarbear Studio", "version": "4.0.0-beta.8" }
   ```
2. **`GET https://hml.ibarbear.com/api/health/ready`** → esperado HTTP `200` (após configurar a conta de serviço válida):
   ```json
   {
     "status": "ready",
     "app": "iBarbear Studio",
     "version": "4.0.0-beta.8",
     "databaseProvider": "firestore",
     "checks": { "database": "ok", "schema": "ok", "configuration": "ok" }
   }
   ```
   *(Se alguma credencial estiver ausente ou inválida, retorna honestamente HTTP `503` com `database: "unavailable"`.)*
3. **`POST https://hml.ibarbear.com/api/superadmin/claim`** → esperado HTTP **`403`** (`PUBLIC_CLAIM_DISABLED`).
4. Acesse `/` e `/auth`, crie a primeira conta de barbearia e confirme que ela **não** recebe privilégios de Super Admin.

---

## 6. Persistência de Uploads de Imagem

Na Hostinger, configure `STORAGE_LOCAL_DIR` para um diretório persistente fora do build efêmero (ou configure `STORAGE_PROVIDER=external` / `firebase` posteriormente caso deseje migrar imagens para bucket dedicado). **Nenhuma imagem Base64 bruta é gravada no Firestore**.
