# RESULTADOS — iBarbear Studio `4.0.0-beta.9`

Data da execução: **2026-12-27**  
Ambiente local de validação: **Node.js `v22.24.0`**, **npm `10.9.9`**, **Linux**, **sem Java JDK** (`java: not found`), **sem repositório Git local** dentro de `/app/applet` (versionamento externo).

> **Aviso de transparência sobre Node.js:** o `package.json` exige `>=24.12.0 <25` porque os pacotes `@firebase/*` instalados requerem `>=24.12.0`. Neste container de execução está disponível apenas Node.js `v22.24.0`, por isso `npm ci` emite avisos `EBADENGINE`. A validação oficial em Node.js `24.24.0` + Java Temurin `25` está configurada em `.github/workflows/firebase-tests.yml`.

## Matriz de Status por Categoria

| Status | Significado |
| :--- | :--- |
| `IMPLEMENTADO` | Alteração concluída no código/configuração do repositório |
| `TESTADO_LOCALMENTE` | Executado com sucesso neste container (sem emulador Java e sem Firestore real) |
| `TESTADO_EMULADOR_OFICIAL` | Executado contra Firebase Emulator Suite oficial (Java JDK + `firebase-tools`) |
| `TESTADO_FIRESTORE_REAL` | Executado contra `projects/ibarbear/databases/(default)` com credenciais reais |
| `BLOQUEADO` | Não pôde ser executado por dependência externa ausente no ambiente |
| `NAO_EXECUTADO` | Preparado no projeto, mas não disparado nesta etapa por regra de segurança |

## Resultados Executados

| Verificação | Comando / Escopo | Resultado | Status |
| :--- | :--- | :--- | :--- |
| Instalação limpa | `npm ci --no-audit --no-fund` | Exit `0`, **825 pacotes** instalados em 32s, **zero `--force`**, **zero `--legacy-peer-deps`** (apenas avisos `EBADENGINE` de Node `22.24.0` vs `>=24.12.0 <25`) | `TESTADO_LOCALMENTE` |
| TypeScript (`6.0.3`) | `npm run lint` (`tsc --noEmit`) | Exit `0`, **0 erros** | `TESTADO_LOCALMENTE` |
| ESLint Regras Firestore | `npm run rules:lint` (`eslint firestore.rules`) | Exit `0`, **0 erros** | `TESTADO_LOCALMENTE` |
| Build frontend (Vite `8.4.4`) | `npx vite build` | Exit `0`, construído em `1.98s`, PWA `v2.0.0` (`dist/sw.js`, 25 entradas, `3134.09 KiB`) | `TESTADO_LOCALMENTE` |
| Build backend (`esbuild 0.28.2`) | `npm run build:server` | Exit `0`, `server.js` = **`790.7kb`** em `62ms` | `TESTADO_LOCALMENTE` |
| Source maps em produção | `find dist -name '*.map' \| wc -l` | **`0`** | `TESTADO_LOCALMENTE` |
| Testes unitários | `npm run test:unit` | **51 pass / 0 fail** | `TESTADO_LOCALMENTE` |
| Regressão de queries transacionais | `npm run test:admin-query` | **5 pass / 0 fail** (`adminTx.get(nativeQuery)`, read-before-write, 0 leituras externas pós-write) | `TESTADO_LOCALMENTE` |
| Regressão de trava de produção | `npm run test:production-gate` | **5 pass / 0 fail** (bloqueio com `STRICT_ENV_VALIDATION=false`, allowlist `ibarbear/(default)` e `demo-ibarbear/(default)`, chaves MFA/sessão) | `TESTADO_LOCALMENTE` |
| Integração HTTP Firestore | `npm run test:phase2` | **8 pass / 0 fail** (`version: 4.0.0-beta.9`, sem vazamento de segredos) | `TESTADO_LOCALMENTE` |
| Ciclo de vida Firestore vazio | `npm run test:empty-firestore` | **7 pass / 0 fail** (sem variáveis `SQL_*`) | `TESTADO_LOCALMENTE` |
| Bateria CT-141..CT-200 | `npm run test:ct141-200` | `TOTAL=60 \| PASSED_EMULATOR=0 \| EXECUTED_LOCAL_ACID=58 \| FAILED=0 \| BLOCKED=1 (CT-156) \| LEGACY_OPTIONAL=1 (CT-199)` | `TESTADO_LOCALMENTE` |
| `node server.js` homologação s/ credenciais | `NODE_ENV=production APP_ENV=homologation` (sem `SQL_*`) | `/api/health/live` = **`200`** (`4.0.0-beta.9`), `/api/health/ready` = **`503`** (`database: "unavailable"`, `configuration: "incomplete"`) | `TESTADO_LOCALMENTE` |
| `node server.js` fallback JSON 404 | `GET /api/does-not-exist` | **`404`**, `application/json; charset=utf-8`, `{"error":"Endpoint de API não encontrado."}` | `TESTADO_LOCALMENTE` |
| `node server.js` modo teste em memória | `APP_ENV=test ALLOW_IN_MEMORY_FIRESTORE_TEST=true RATE_LIMIT_STORE=memory` | `/api/health/live` = **`200`**, `/api/health/ready` = **`200`** (`ready`) | `TESTADO_LOCALMENTE` |
| `node server.js` trava de produção | `APP_ENV=production ALLOW_PRODUCTION_FIRESTORE=false STRICT_ENV_VALIDATION=false` | **Exit code `1`** imediato com erro de bloqueio de segurança | `TESTADO_LOCALMENTE` |
| Preservação de arquivo crítico | `src/database/storage/storageProvider.ts` | Presente (`12.104 bytes`), `.gitignore` ancorado em `/storage/` | `TESTADO_LOCALMENTE` |
| Auditoria de índices compostos | `firestore.indexes.json` | **`25` índices compostos** (18 existentes + 7 novos, 0 duplicados) | `IMPLEMENTADO` |
| Auditoria de segredos em exemplos | `.env.example`, `.env.hostinger.firestore.example` | Nenhuma chave real encontrada | `TESTADO_LOCALMENTE` |
| Firebase Emulator Suite oficial | `firebase emulators:exec` (`demo-ibarbear`) / `CT-156` / `verify-emulator-server.mjs` | **Não executado localmente: Java JDK ausente no container** (`NO_JAVA`). Workflow preparado em `.github/workflows/firebase-tests.yml` (Node `24.24.0`, Java `25`, `firebase-tools@15.39.0`) | `BLOQUEADO` |
| Firestore real `ibarbear/(default)` | Smoke test / leitura real / deploy de regras e índices | **Não executado** (sem Service Account dedicada e bloqueado por segurança até aprovação manual) | `NAO_EXECUTADO` |

## Auditoria de Dependências de Produção (`npm audit --omit=dev`)

| Severidade | Quantidade | Pacotes afetados |
| :--- | :---: | :--- |
| Critical | **0** | — |
| High | **0** | — |
| Moderate | **4** | `vite-plugin-pwa` (direto, build-time) → `workbox-build` → `glob` → `minimatch` |
| Low / Info | **0** | — |

Correção automática indicada pelo npm requer atualização *semver-major* (`vite-plugin-pwa@1.1.0`), mantida pendente para validação específica de PWA antes do lançamento comercial.

## Tamanho do Bundle Frontend (`dist/`)

- `dist/assets/index-sCEd5tC9.js`: **`2.148,47 kB`** bruto / **`541,44 kB`** gzip (acima do limiar de aviso de `500 kB` do Vite — recomendado code-splitting pós-beta.9)
- `dist/assets/jspdf.es.min-BsnTWUT-.js`: `392,46 kB` bruto / `126,24 kB` gzip
- `dist/assets/html2canvas-BpOphUX7.js`: `198,81 kB` bruto / `46,36 kB` gzip
- `dist/assets/index.es-BfE1YL31.js`: `151,28 kB` bruto / `48,80 kB` gzip
- `dist/assets/index-BC7V5vhq.css`: `108,19 kB` bruto / `17,62 kB` gzip
- `server.js`: `790,7 kB` (ESM bundle com pacotes externos)

## Correções Estruturais Realizadas na `4.0.0-beta.9`

1. **`package.json` / `package-lock.json`**: `name: "ibarbear-studio"`, `version: "4.0.0-beta.9"`, `engines.node: ">=24.12.0 <25"`, `esbuild: "0.28.2"`, `typescript: "6.0.3"`; lockfile regenerado sem conflitos.
2. **Transações Firestore reais (`src/database/providers/firestore/client.ts`)**: `WeakMap<QueryLike, AdminQuery>` + `adminTx.get(nativeQuery)`, rejeição de queries externas e reforço estrito de *read-before-write*.
3. **Leitura pós-escrita removida (`src/database/services/bookingOperations.ts`)**: eliminada chamada externa `ctx.appointments.findById` após `tx.update`; retorno construído a partir do snapshot transacional pré-escrita com datas normalizadas.
4. **Gate de produção e allowlist (`src/config/env.ts`, `src/database/providers/firestore/connection.ts`, `src/lib/firebase-admin.ts`)**: `STRICT_ENV_VALIDATION=false` não contorna mais o bloqueio de produção; corrigido bug da beta.8 que rejeitava `ibarbear/(default)` mesmo com `ALLOW_PRODUCTION_FIRESTORE=true`.
5. **Segredos independentes**: `ADMIN_MFA_ENCRYPTION_KEY` (>= 32 chars) validada como distinta de `SESSION_SIGNING_SECRET`.
6. **Limpeza de versão e referências**: `4.0.0-beta.9` aplicada nos arquivos de código/UI/testes/exemplos; `.firebaserc` aponta para `demo-ibarbear`; `scripts/firebase-smoke-test.ts` direcionado a `ibarbear/(default)` (mantendo trava dupla de segurança).
