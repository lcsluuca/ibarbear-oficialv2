# Auditoria Completa de Inteligência Artificial — iBarbear Studio 4.0.0-beta.7

**Data da auditoria:** 27/12/2026  
**Escopo:** `server.ts`, `src/`, `scripts/`, `vite.config.ts`, `package.json`  
**Objetivo:** Distinguir com rigor técnico recursos que utilizam **IA generativa real (LLM)** daqueles baseados em **algoritmos determinísticos**, **estatística descritiva**, **visualizações simuladas** ou **recursos não implementados**.

---

## 1. Resumo Executivo

- **IA generativa real (LLM / Gemini / OpenAI / Anthropic):** **0 integrações ativas**.
- **SDK `@google/genai`:** presente em `package.json` (dependência do template base), porém com **0 imports e 0 chamadas** em `server.ts`, `src/` e `scripts/`.
- **`GEMINI_API_KEY`:** declarada apenas no schema Zod em `src/config/env.ts` (linha 89), **nunca lida nem invocada**.
- **`VITE_GEMINI_API_KEY` e `GOOGLE_API_KEY`:** **0 ocorrências** no código-fonte. **Não configurar no frontend nem na Hostinger.**
- **Recursos rotulados como "Inteligência":** são **100% determinísticos e/ou estatísticos**, operando diretamente sobre registros reais do banco de dados (com fórmulas explícitas, sem alucinação e sem custo de API externa).

---

## 2. Classificações Adotadas

| Classificação | Definição |
|---|---|
| `IA_GENERATIVA_REAL` | Chamada real a modelo LLM/generativo via SDK/API externa. |
| `ESTATISTICA_REAL` | Cálculo estatístico real sobre dados persistidos do tenant (média, projeção linear, taxa percentual). |
| `ALGORITMO_DETERMINISTICO` | Regras de negócio, heurísticas ou alertas determinísticos sem modelo estatístico ou LLM. |
| `SIMULACAO` | Dados ou cartões ilustrativos estáticos usados exclusivamente para demonstração visual na landing page. |
| `NAO_IMPLEMENTADO` | Funcionalidade inexistente ou apenas prevista em variável de ambiente sem código consumidor. |

---

## 3. Inventário Técnico Detalhado

| Nome | Tela / Componente | Endpoint | Implementação | Origem dos dados | Provedor IA | Classificação |
|---|---|---|---|---|---|---|
| Projeção mensal de faturamento (`VER-01-PROJECTION`) | Financeiro → Inteligência (`InteligenciaTab.tsx`) | `GET /api/finance/intelligence` | `src/utils/verifiableIntelligence.ts` (projeção linear em 26 dias úteis com trava de histórico mínimo) | Registros reais de comandas/pagamentos do tenant | Nenhum | `ESTATISTICA_REAL` |
| Ticket médio (`VER-02-TICKET`) | Financeiro → Inteligência (`InteligenciaTab.tsx`) | `GET /api/finance/intelligence` | `src/utils/verifiableIntelligence.ts` (média aritmética de comandas pagas) | Comandas pagas do tenant | Nenhum | `ESTATISTICA_REAL` |
| Contas a pagar vencidas (`VER-03-OVERDUE`) | Financeiro → Inteligência (`InteligenciaTab.tsx`) | `GET /api/finance/intelligence` | `src/utils/verifiableIntelligence.ts` (soma determinística de títulos vencidos) | Contas a pagar do tenant | Nenhum | `ALGORITMO_DETERMINISTICO` |
| Taxa de não comparecimento (`VER-04-NOSHOW`) | Financeiro → Inteligência (`InteligenciaTab.tsx`) | `GET /api/finance/intelligence` | `src/utils/verifiableIntelligence.ts` (percentual `no_show / total`) | Agendamentos do tenant | Nenhum | `ESTATISTICA_REAL` |
| Divergência líquida de caixa (`VER-05-CASHDIV`) | Financeiro → Inteligência (`InteligenciaTab.tsx`) | `GET /api/finance/intelligence` | `src/utils/verifiableIntelligence.ts` (diferença esperado vs. conferido) | Sessões de caixa do tenant | Nenhum | `ALGORITMO_DETERMINISTICO` |
| Estoque crítico (`VER-06-LOWSTOCK`) | Financeiro → Inteligência (`InteligenciaTab.tsx`) | `GET /api/finance/intelligence` | `src/utils/verifiableIntelligence.ts` (itens com quantidade `<= 2` e custo total) | Produtos e estoque do tenant | Nenhum | `ALGORITMO_DETERMINISTICO` |
| Insights financeiros da visão geral | Financeiro → Visão Geral (`FinanceOverviewTab.tsx`) | `GET /api/finance/overview` | `computeFinancialIntelligence()` em `src/utils/erpFinance.ts` (contas vencidas, gap de caixa 7d, taxa cartão > 4%, produtos parados 45d, margem >= 25%) | Registros financeiros e de estoque do tenant | Nenhum | `ALGORITMO_DETERMINISTICO` |
| Resumo e previsão "Hoje" | Dashboard Hoje (`DashboardHoje.tsx`) | Endpoints de workspace/dashboard | `computeSmartInsights()` em `src/utils/intelligence.ts` e curvas `concluido`/`previsto` em `src/utils/finance.ts` | Agendamentos e pedidos reais do tenant | Nenhum | `ESTATISTICA_REAL` / `ALGORITMO_DETERMINISTICO` |
| Sugestão de horários e escolha de profissional | Agendamento (`BookingDrawer.tsx`) | Endpoints de disponibilidade/agendamento | `computeAvailableSlots()`, `pickBestProfessional()` (profissional menos ocupado) e `findNextAvailableSlot()` em `src/utils/scheduling.ts` | Grade de horários e agendamentos reais | Nenhum | `ALGORITMO_DETERMINISTICO` |
| Retorno previsto de clientes (CRM) | Clientes (`ClientesView.tsx`) | Endpoints de clientes | Regras `return_soon` em `src/utils/crm.ts` baseadas no intervalo de visitas | Histórico real de agendamentos do cliente | Nenhum | `ALGORITMO_DETERMINISTICO` |
| Alertas de fechamento de caixa | Financeiro → Caixa (`CaixaTab.tsx`) | Endpoints de caixa | Regras de verificação (comandas abertas, divergência e sangria incomum) | Sessão de caixa e comandas abertas | Nenhum | `ALGORITMO_DETERMINISTICO` |
| Prévias visuais da página inicial | Landing Page (`LandingPage.tsx`, `DayTimelineSection.tsx`, `LandingProductStage.tsx`) | Nenhum (estático) | Componentes de demonstração visual | Dados ilustrativos estáticos de apresentação | Nenhum | `SIMULACAO` |
| Chamada Gemini / Assistente / Chat IA / Copy automática LLM | — | Nenhum | Apenas variável `GEMINI_API_KEY` declarada sem uso em `src/config/env.ts` | — | `@google/genai` (não importado) | `NAO_IMPLEMENTADO` |

---

## 4. Recomendações de Segurança e Governança

1. **Não provisionar `GEMINI_API_KEY` na Hostinger enquanto não houver feature LLM ativa.** Manter a variável ausente/vazia evita exposição desnecessária de credenciais e cobranças inesperadas.
2. **Nunca criar `VITE_GEMINI_API_KEY`.** Caso IA generativa real seja implementada em versão futura, todas as chamadas deverão passar exclusivamente por rotas backend (`/api/*`) com autenticação, rate limiting, controle de custo e sanitização de dados PII/LGPD.
3. **Transparência comercial:** comunicar aos clientes que a "Inteligência Verificável" atual é **determinística e auditável** (fórmulas e evidências verificáveis), sem prometer modelos generativos ou chat IA antes da implementação real.
