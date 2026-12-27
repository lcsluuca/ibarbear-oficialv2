# iBarbear Studio 4.0.0-beta.3 — Adequação ao Modelo AI Shared Quota (Firestore Enterprise)

**Data**: 27/12/2026  
**Banco alvo**: `ai-studio-korte-cf37b7b1-e44f-453a-bb35-e1de46622a07` (`continual-quill-37cdj`, `us-west1`, `Enterprise`, `Native`)

---

## 1. Comparativo Oficial de Limites Gratuitos

Os valores abaixo foram verificados na documentação oficial do Google Cloud Firestore Enterprise Edition:

| Recurso | Spark Convencional (Standard) | AI Shared Quota (Enterprise Native) | Unidade / Regra |
| :--- | :---: | :---: | :--- |
| **Leitura diária** | 50.000 leituras | **50.000 read units** | Tranches de **4 KiB** (Enterprise) |
| **Gravação diária** | 20.000 gravações | **40.000 write units** | Tranches de **1 KiB** (Enterprise) |
| **Atualização em tempo real** | N/A (conta como leitura) | **50.000 real-time update units** | Tranches de **4 KiB** (Native Mode) |
| **Exclusões (referência local)** | 20.000 deletes | Contabilizadas como write units | 1 write unit mínimo por delete |
| **Armazenamento** | 1 GiB | **1 GiB compartilhado** | Elegível ao 1º banco gratuito do projeto |
| **Transferência de saída (Egress)** | 10 GiB / mês | **10 GiB / mês** | Reset/ciclo mensal |

*Observação importante*: recursos como TTL deletes, PITR, backups gerenciados, restores e clones **não** possuem faixa gratuita na edição Enterprise e exigem faturamento ativo — por isso o backup lógico da aplicação (`scripts/backup-cli.ts`) permanece disponível sem depender desses recursos pagos.

---

## 2. Separação Clara de Fontes no Painel Superadmin

No painel **Saúde do Sistema → Cota Firestore** (`src/components/superadmin/SuperadminPage.tsx`), o iBarbear Studio agora separa explicitamente:

1. **Consumo exibido (`estimated_app_local`)**: estimativa local contabilizada pelo `QuotaTracker` interno da aplicação (atualizado para `measurementMode: 'estimated'`, corrigindo o rótulo anterior `'measured'`).
2. **Cota oficial Google Cloud (`unavailable_no_iam_monitoring`)**: indisponível no momento porque a aplicação não possui permissão IAM de Cloud Monitoring no projeto `continual-quill-37cdj`.
3. **Agregado do grupo compartilhado (`not_accessible_isolated_app`)**: não consultado. O iBarbear Studio **nunca** acessa dados ou métricas de outros aplicativos (como `ELECE`).

---

## 3. Alertas Internos Configurados

O `QuotaTracker` (`src/database/providers/firestore/client.ts`) avalia automaticamente os percentuais locais contra os limites da **AI Shared Quota** nos seguintes limiares internos:

- **50%** — severidade `info` (amarelo)
- **70%** — severidade `warning` (âmbar)
- **85%** — severidade `high` (laranja — muda status geral para `Atenção`)
- **95%** — severidade `critical` (vermelho)

**Garantia operacional**: todos os alertas possuem `externalNotificationSent: false`. Nenhum e-mail, webhook ou notificação externa é disparado.

---

## 4. Atualização de Defaults no Código (`4.0.0-beta.3`)

- `SPARK_DAILY_WRITE_LIMIT` ajustado de `20.000` (Standard) para `40.000` (Enterprise AI Shared Quota).
- Adicionado `AI_SHARED_DAILY_REALTIME_LIMIT=50000`.
- `realtimeUpdateUnits` reportado como `0` no backend porque o servidor utiliza exclusivamente leituras pontuais (`get()`), sem listeners `onSnapshot` persistentes.
- Endpoint `GET /api/superadmin/firestore/quota` agora retorna também `databaseId`, `region`, `edition`, `databaseMode` e `quotaModel`.
