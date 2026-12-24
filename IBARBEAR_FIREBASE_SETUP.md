# iBarbear Studio 4.0.0-beta.1 — Guia de Configuração (Firebase Spark, Emulator e Hostinger)

## 1. Visão Geral das Variáveis de Ambiente (`.env.example`)

Nenhuma credencial real é armazenada no código-fonte. As variáveis suportadas na versão `4.0.0-beta.1` incluem:

```env
# Provedor de persistência
# Em produção, mantenha obrigatoriamente 'postgres' na Fase 1.
DATABASE_PROVIDER=postgres

# Firebase Admin / Firestore (somente backend; NUNCA usar prefixo VITE_)
FIREBASE_PROJECT_ID=
FIREBASE_CLIENT_EMAIL=
FIREBASE_PRIVATE_KEY=
# Opcional: caminho alternativo para JSON da Service Account no servidor
FIREBASE_SERVICE_ACCOUNT_PATH=

# Emulador local Firestore (somente dev/test)
FIRESTORE_EMULATOR_HOST=

# Armazenamento de mídia compatível com plano Spark (sem Blaze obrigatório)
STORAGE_PROVIDER=local_persistent
STORAGE_LOCAL_DIR=.storage/ibarbear
```

> **Regra de Segurança**: jamais exponha `FIREBASE_PRIVATE_KEY`, `FIREBASE_CLIENT_EMAIL` ou `FIREBASE_SERVICE_ACCOUNT_PATH` com prefixo `VITE_`, no frontend ou em logs HTTP.

---

## 2. Configuração de Homologação no Firebase Console (Plano Spark Gratuito)

1. Crie um projeto dedicado de homologação no Firebase Console (ex.: `ibarbear-homolog`) mantendo o plano **Spark (Gratuito)**.
2. Ative **Cloud Firestore** no modo Produção em região próxima (`southamerica-east1` ou `us-east1`, dentro da cota gratuita).
3. **Não ative Cloud Storage pago (Blaze)** caso queira permanecer 100% no plano Spark; mantenha `STORAGE_PROVIDER=local_persistent` no servidor Node.js.
4. No painel do projeto -> **Configurações do Projeto -> Contas de Serviço**, gere uma nova chave privada JSON e extraia apenas no ambiente do servidor:
   - `FIREBASE_PROJECT_ID`
   - `FIREBASE_CLIENT_EMAIL`
   - `FIREBASE_PRIVATE_KEY` (preservando `\n` entre linhas)
5. Para publicar manualmente as regras de segurança (nunca automatizado pelo backend):
   ```bash
   npm run rules:lint
   firebase deploy --only firestore:rules,firestore:indexes --project <seu-projeto-homolog>
   ```

---

## 3. Uso do Firebase Firestore Emulator Local

Para executar testes locais sem consumir cota Spark nem acessar nuvem:

1. **Pré-requisito obrigatório**: instalar **Java Runtime Environment (JRE 17 ou 21)** no sistema operacional onde o emulador rodará.
   - *Observação do ambiente atual*: o contêiner de desenvolvimento atual não possui `java` instalado, motivo pelo qual `CT-101` foi honestamente classificado como `BLOCKED` localmente (enquanto `CT-102`..`CT-140` rodaram no `TransactionalFirestoreEngine` ACID em Node.js).
2. Com Java instalado:
   ```bash
   firebase emulators:start --only firestore --project ibarbear-homolog-local
   ```
3. Em outro terminal:
   ```bash
   export APP_ENV=homologation
   export DATABASE_PROVIDER=firestore
   export FIRESTORE_EMULATOR_HOST=127.0.0.1:8080
   export FIREBASE_PROJECT_ID=ibarbear-homolog-local
   npm run test:400
   ```

---

## 4. Implantação em VPS/Node.js na Hostinger

O iBarbear Studio `4.0.0-beta.1` é compatível com execução independente na Hostinger (VPS Linux com Node.js 20+ / PM2 / Nginx):

1. **Build da aplicação**:
   ```bash
   npm ci
   npm run build
   ```
   O script `build` compila o frontend React para `dist/` com Vite.
2. **Inicialização em produção (`package.json`)**:
   ```bash
   APP_ENV=production NODE_ENV=production PORT=3000 DATABASE_PROVIDER=postgres npm start
   ```
   - `server.ts` respeita `process.env.PORT` (`3000` por padrão), escuta em `0.0.0.0` e serve o bundle `dist/index.html` automaticamente quando `NODE_ENV=production`.
   - Os arquivos enviados para `STORAGE_LOCAL_DIR` (padrão `.storage/ibarbear` ou um volume persistente fora do diretório de build, ex. `/var/data/ibarbear-storage`) são servidos de modo controlado por `/api/storage/public/...` e `/api/storage/private/...` (com verificação de sessão e tenant).
3. **Verificação de Saúde Pós-Deploy**:
   - `GET /api/health/live` -> HTTP `200` com `{ "status": "ok", "version": "4.0.0-beta.1" }`
   - `GET /api/health/ready` -> HTTP `200` com `database`, `schema`, `configuration` e `databaseProvider`.

---

## 5. Checklist Rápido antes de Ativar `DATABASE_PROVIDER=firestore` em Homologação

- [ ] `APP_ENV` configurado como `homologation` (nunca `production`)
- [ ] `npm run rules:lint` aprovado com 0 avisos
- [ ] `npm run migration:analyze` revisado
- [ ] `npm run migration:dry-run` aprovado
- [ ] `npm run migration:test -- --confirm-nonprod` executado em projeto/emulador de homologação
- [ ] `npm run migration:validate` retornando 0 diferenças nas 15 métricas financeiras
- [ ] Backup inicial gerado via `npm run backup:export`
