# iBarbear Studio 4.0.0-beta.3 — Diagnóstico de Conexão Real com Firestore (Korte)

**Data do diagnóstico**: 27/12/2026  
**Status oficial**: `PERMISSION_DENIED` (código gRPC `7`)  
**Escritas executadas no banco real**: `0` (diagnóstico 100% somente leitura)

---

## 1. Infraestrutura Oficial Identificada

| Propriedade | Valor |
| :--- | :--- |
| **Project ID** | `continual-quill-37cdj` |
| **Firestore Database ID** | `ai-studio-korte-cf37b7b1-e44f-453a-bb35-e1de46622a07` |
| **Região** | `us-west1` |
| **Edição** | `Enterprise` |
| **Modo** | `Native` |
| **Modelo de Cota** | `AI Shared Quota` |
| **Banco `(default)`** | **Proibido / bloqueado pela validação** |
| **Banco `ELECE` / outros apps** | **Nunca acessado** |

---

## 2. Auditoria de SDKs Instalados e Inicialização

| Pacote | Versão Instalada | Função |
| :--- | :---: | :--- |
| `firebase-admin` | `14.7.0` | SDK administrativo server-side (`initializeApp`, `getFirestore(app, databaseId)`) |
| `@google-cloud/firestore` | `9.4.1` | Cliente subjacente com suporte a bancos nomeados e Enterprise Native Mode |
| `firebase` | `13.5.1` | SDK cliente web (utilizado exclusivamente para Google Sign-In em `src/lib/firebase.ts`) |
| `google-auth-library` | `10.9.1` | Resolução ADC (Application Default Credentials) |
| `pg` | `8.23.1` | Driver PostgreSQL (provedor padrão em produção preservado) |
| `drizzle-orm` | `0.45.4` | ORM PostgreSQL (preservado) |

### Camada Centralizada (`src/database/providers/firestore/connection.ts`)
- Sempre passa o `databaseId` explicitamente: `getFirestore(app, target.databaseId)`.
- Rejeita `databaseId` ausente, vazio ou igual a `(default)` com erro controlado `FirestoreConnectionConfigError('DATABASE_ID_MISMATCH', ...)`.
- Nenhuma credencial administrativa é exposta no frontend (`src/lib/firebase.ts` mantém apenas configuração pública do cliente Auth).
- Nenhum arquivo de chave privada foi gerado ou gravado no repositório.
- `src/database/providers/firestore/client.ts` delega a inicialização do Admin SDK ao módulo centralizado `connection.ts`.

---

## 3. Presença de Variáveis de Ambiente (sem valores secretos)

| Variável | Estado no ambiente atual |
| :--- | :--- |
| `DATABASE_PROVIDER` | Não definida → padrão seguro `postgres` |
| `FIREBASE_PROJECT_ID` | Ausente (`false`) |
| `FIRESTORE_DATABASE_ID` | Ausente (`false`) |
| `FIREBASE_DATABASE_ID` | Ausente (`false`) |
| `FIREBASE_CLIENT_EMAIL` | Ausente (`false`) |
| `FIREBASE_PRIVATE_KEY` | Ausente (`false`) |
| `GOOGLE_APPLICATION_CREDENTIALS` | Ausente (`false`) |
| `FIRESTORE_EMULATOR_HOST` | Ausente (`false`) |
| `SQL_HOST` / `SQL_DB_NAME` / `SQL_USER` / `SQL_PASSWORD` | Presentes (PostgreSQL ativo) |

---

## 4. Resultado do Comando Oficial `npm run firebase:diagnose`

Execução realizada diretamente contra o serviço oficial do Google Cloud Firestore usando **ADC gerenciado** do contêiner de preview, sem emulador e sem fallback para simulação:

```json
{
  "status": "PERMISSION_DENIED",
  "projectId": "continual-quill-37cdj",
  "databaseId": "ai-studio-korte-cf37b7b1-e44f-453a-bb35-e1de46622a07",
  "region": "us-west1",
  "edition": "Enterprise",
  "mode": "Native",
  "quotaModel": "AI Shared Quota",
  "authSource": "managed_adc",
  "usesEmulator": false,
  "sdkCompatible": true,
  "latencyMs": null,
  "collectionsCount": null,
  "collectionIds": [],
  "writesPerformed": 0,
  "errorCode": "7",
  "errorSummary": "O serviço oficial do Firestore respondeu, mas negou acesso (PERMISSION_DENIED). A identidade atual não possui permissão IAM neste banco/projeto."
}
```

### Evidência técnica da causa raiz
- A identidade de execução do contêiner de preview é: `ais-sandbox@ais-us-east1-93a87e175b0f47148.iam.gserviceaccount.com`.
- O endpoint oficial respondeu `7 PERMISSION_DENIED: Missing or insufficient permissions.` — comprovando que o SDK é compatível e que a rede alcança o serviço oficial, mas esta conta de serviço não possui permissão IAM no projeto `continual-quill-37cdj`.

---

## 5. Origem Real dos 8 Testes E2E Anteriores (`scripts/firestore-phase2.test.ts`)

**Resposta objetiva: simulação local ACID em memória (`TransactionalFirestoreEngine`).**

Evidências verificáveis no código:
1. `scripts/firestore-phase2.test.ts` (linhas 14–15 e 64–65) chama diretamente `getSharedTransactionalFirestoreEngine()` em memória e limpa o estado antes da suíte.
2. O script executou sem `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` ou `FIRESTORE_EMULATOR_HOST`.
3. Nessas condições, `getHomologFirestoreDriver()` (`src/database/providers/firestore/client.ts`) retorna o `TransactionalFirestoreEngine` local — **não** o Firestore real nem o emulador oficial baseado em Java.
4. Da mesma forma, `scripts/verify-400.ts` (`CT-102`..`CT-139`) utilizou `new TransactionalFirestoreEngine()`, enquanto `CT-101` permaneceu `BLOCKED` por ausência de Java Runtime (`JRE`).

---

## 6. Passos Manuais Necessários para Conectar de Verdade

A escolha depende de quem é o proprietário do projeto `continual-quill-37cdj`:

1. **Se for projeto gerenciado pelo Google AI Studio (Starter Tier sem Cloud Billing):**
   - Operações server-side do Firebase Admin SDK que exigem IAM **não estão disponíveis** nesse modo.
   - Opção A: manter o projeto como está e usar apenas o SDK cliente com `firestore.rules`.
   - Opção B: realizar o *Upgrade* ("grow out") do projeto no Google Cloud Console (vinculando uma conta de faturamento — ação que não foi executada automaticamente).
2. **Se for projeto padrão do Google Cloud sob sua propriedade/controle IAM:**
   - Conceder exclusivamente `roles/datastore.viewer` (para diagnóstico read-only) ou `roles/datastore.user` (para homologação controlada) à conta `ais-sandbox@ais-us-east1-93a87e175b0f47148.iam.gserviceaccount.com`.
   - Nunca conceder `Owner` ou `Editor`.
   - Configurar no ambiente de execução:
     - `FIREBASE_PROJECT_ID=continual-quill-37cdj`
     - `FIRESTORE_DATABASE_ID=ai-studio-korte-cf37b7b1-e44f-453a-bb35-e1de46622a07`
   - Executar novamente `npm run firebase:diagnose` até obter `CONNECTED_REAL_FIRESTORE`.
   - Somente após isso, se desejar autorizar a homologação controlada com criação e remoção automática de dados fictícios:
     `ALLOW_REAL_FIREBASE_SMOKE_TEST=true npm run firebase:smoke-test -- --authorize-real-write`
   - *Atenção*: a conta de serviço de preview é compartilhada entre seus previews no AI Studio; uma role de Firestore em nível de projeto cobre todos os bancos Firestore daquele projeto. Em produção publicada (Cloud Run), valide a service account do serviço publicado.
