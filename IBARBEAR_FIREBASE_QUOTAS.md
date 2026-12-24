# iBarbear Studio 4.0.0-beta.1 — Gestão de Cotas Firebase Spark

## 1. Limites Oficiais do Plano Spark (Gratuito)

| Recurso Spark | Limite Gratuito | Proteção Implementada no iBarbear 4.0 |
| :--- | :--- | :--- |
| Leituras diárias | **50.000 / dia** | `financialSummaries/{YYYY-MM-DD}`, `items[]`/`payments[]` embutidos em `orders`, paginação por cursor |
| Escritas diárias | **20.000 / dia** | Locks em documento único (`slotReservations/{profId}_{date}` e `settings/activeCashRegister`) |
| Exclusões diárias | **20.000 / dia** | Arquivamento lógico (`isActive: false`, `status: 'canceled'`) em vez de deleção em massa |
| Armazenamento de dados | **1 GiB** | Proibição de Base64 bruto no Firestore (`StorageProvider` local/externo obrigatório) |
| Tráfego de saída | **10 GiB / mês** | Paginação com `limit` máximo 200 e projeção agregada para dashboards |

> **Observação sobre Cloud Functions e Cloud Storage**: esta Fase 1 **não depende de Cloud Functions nem de Firebase Storage pago**, operando inteiramente no plano gratuito Spark com Node.js (Hostinger / servidor próprio) executando o Express e o `LocalPersistentStorageProvider`.

---

## 2. Telemetria Real (`QuotaTracker`) — Dados Medidos vs. Estimativas

O componente `QuotaTracker` (`src/database/providers/firestore/client.ts`) contabiliza leituras, escritas, exclusões, retentativas de transação e bytes por operação e por `barbershopId`, com campo explícito `measurementMode: 'measured'`.

### 2.1 Valores Medidos em Execução Real (Homologação Local)
- **Venda PDV completa (`CT-139` — `createPosOrderFirestoreAtomic`)**:
  - Leituras medidas: **7 leituras**
  - Escritas medidas: **12 escritas**
  - Retentativas: **0**
- **Migração da base dev completa (`CT-132` + `CT-134`)**:
  - `704` linhas no PostgreSQL dev -> `286` documentos escritos no Firestore Engine (`625` escritas estimadas na análise completa incluindo registros auxiliares) = **~1,43% da cota diária de escrita (20.000)** em uma carga inicial única.

### 2.2 Estimativas de Operação Diária por Porte (Baseadas nos Custos Medidos)

> **Transparência**: os números abaixo são **projeções operacionais estimadas** a partir do custo real medido por transação no `QuotaTracker`, não medições de tráfego real em produção.

| Cenário Estimado | Agendamentos/dia | Vendas PDV/dia | Leituras Estimadas/dia (% Spark 50k) | Escritas Estimadas/dia (% Spark 20k) |
| :--- | :---: | :---: | :---: | :---: |
| **1 Barbearia** (média) | 25 | 25 | ~1.400 (`2,8%`) | ~650 (`3,25%`) |
| **5 Barbearias** | 125 | 125 | ~7.000 (`14,0%`) | ~3.250 (`16,25%`) |
| **20 Barbearias** | 500 | 500 | ~28.000 (`56,0%`) | ~13.000 (`65,0%`) |

*Conclusão de capacidade Spark*: para homologação e operação piloto inicial (até ~15–20 barbearias ativas com paginação rigorosa), o plano Spark mantém folga operacional. Acima de 20 barbearias ou em picos com geração massiva de logs/rate-limits, recomenda-se manter PostgreSQL em produção ou planejar upgrade controlado somente mediante decisão explícita do proprietário.

---

## 3. Alertas e Exposição Segura de Cota

O `QuotaTracker` emite resumo com percentuais de consumo (`readsPct`, `writesPct`, `deletesPct`) no endpoint administrativo `/api/superadmin/system-health` (protegido por sessão Super Admin), permitindo monitorar aproximaçāo de `80%` da cota diária antes de qualquer saturação.
