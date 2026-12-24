import type {
  Appointment,
  CashRegister,
  FinancialEntry,
  OrderRecord,
  ProductItem,
  VerifiableInsight,
} from '../types/index.ts';
import { addDays } from './scheduling.ts';

const fmtBRL = (cents: number) =>
  `R$ ${(cents / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Deterministic verifiable intelligence engine.
 * Every insight discloses exact formula, calculation period, source record count/IDs,
 * and confidence level ('high' | 'medium' | 'insufficient').
 * Never hallucinates projections without sufficient history.
 */
export function computeVerifiableInsights(params: {
  todayKey: string;
  orders: OrderRecord[];
  entries: FinancialEntry[];
  appointments: Appointment[];
  products: ProductItem[];
  cashRegisters: CashRegister[];
}): {
  generatedAt: string;
  periodStart: string;
  periodEnd: string;
  historyDaysObserved: number;
  insights: VerifiableInsight[];
} {
  const { todayKey, orders, entries, appointments, products, cashRegisters } = params;
  const periodStart = addDays(todayKey, -29);
  const periodEnd = todayKey;

  const paidOrders = orders.filter(
    (o) =>
      (o.status === 'paid' || o.status === 'partial') &&
      o.effectiveDate >= periodStart &&
      o.effectiveDate <= periodEnd,
  );
  const distinctOrderDates = new Set(paidOrders.map((o) => o.effectiveDate));
  const historyDaysObserved = distinctOrderDates.size;

  const insights: VerifiableInsight[] = [];

  // 1. Projeção de receita (guarda contra histórico insuficiente)
  const totalPaidCents = paidOrders.reduce((acc, o) => acc + o.paidCents, 0);
  if (paidOrders.length < 5 || historyDaysObserved < 3) {
    insights.push({
      id: 'VER-01-PROJECTION',
      title: 'Projeção de faturamento bloqueada por histórico insuficiente',
      severity: 'info',
      metricLabel: 'Receita liquidada (30d)',
      metricValue: fmtBRL(totalPaidCents),
      formula: 'Requer >= 5 comandas pagas e >= 3 dias distintos com movimento nos últimos 30 dias',
      period: `${periodStart} a ${periodEnd}`,
      sourceRecordCount: paidOrders.length,
      sourceIds: paidOrders.slice(0, 15).map((o) => o.code || o.id),
      confidence: 'insufficient',
      confidenceReason: `Apenas ${paidOrders.length} comanda(s) em ${historyDaysObserved} dia(s) distinto(s). O sistema recusa inventar projeções.`,
      detail: 'Continue registrando vendas pelo PDV ou comandas para habilitar projeções confiáveis de 30 dias.',
      recommendation: 'Registre ao menos 5 vendas distribuídas em 3 dias diferentes.',
      actionSection: 'pdv',
    });
  } else {
    const avgDaily = Math.round(totalPaidCents / Math.max(1, historyDaysObserved));
    const projected30d = avgDaily * 26; // ~26 dias úteis de barbearia
    const conf = paidOrders.length >= 20 && historyDaysObserved >= 10 ? 'high' : 'medium';
    insights.push({
      id: 'VER-01-PROJECTION',
      title: 'Projeção conservadora de faturamento (26 dias úteis)',
      severity: 'success',
      metricLabel: 'Projeção mensal estimada',
      metricValue: fmtBRL(projected30d),
      formula: `(soma paidCents / dias distintos) × 26 = (${fmtBRL(totalPaidCents)} / ${historyDaysObserved}) × 26`,
      period: `${periodStart} a ${periodEnd}`,
      sourceRecordCount: paidOrders.length,
      sourceIds: paidOrders.slice(0, 15).map((o) => o.code || o.id),
      confidence: conf,
      confidenceReason: `Baseado em ${paidOrders.length} comanda(s) reais em ${historyDaysObserved} dia(s) com movimento.`,
      detail: `Média diária verificada: ${fmtBRL(avgDaily)} por dia ativo.`,
      recommendation: 'Compare esta projeção com sua meta mensal para ajustar campanhas de retorno.',
      actionSection: 'metas',
    });
  }

  // 2. Ticket médio real
  if (paidOrders.length > 0) {
    const avgTicketCents = Math.round(totalPaidCents / paidOrders.length);
    insights.push({
      id: 'VER-02-TICKET',
      title: 'Ticket médio por comanda liquidada',
      severity: 'info',
      metricLabel: 'Ticket médio',
      metricValue: fmtBRL(avgTicketCents),
      formula: `soma(paidCents) / count(comandas) = ${fmtBRL(totalPaidCents)} / ${paidOrders.length}`,
      period: `${periodStart} a ${periodEnd}`,
      sourceRecordCount: paidOrders.length,
      sourceIds: paidOrders.slice(0, 15).map((o) => o.code || o.id),
      confidence: paidOrders.length >= 15 ? 'high' : paidOrders.length >= 5 ? 'medium' : 'insufficient',
      confidenceReason: `Calculado diretamente sobre ${paidOrders.length} comanda(s) pagas/parciais.`,
      detail: 'A venda adicional de produtos na comanda costuma elevar este indicador sem aumentar custo fixo.',
      recommendation: 'Treine a equipe para oferecer finalizadores e óleos no fechamento da comanda.',
      actionSection: 'comandas',
    });
  }

  // 3. Contas a pagar vencidas
  const overduePayables = entries.filter(
    (e) =>
      e.kind === 'payable' &&
      (e.status === 'overdue' || ((e.status === 'pending' || e.status === 'partial') && e.dueDate < todayKey)),
  );
  const overdueTotalCents = overduePayables.reduce((acc, e) => {
    const due = Math.max(0, e.amountCents + e.interestCents + e.fineCents - e.discountCents);
    return acc + Math.max(0, due - e.paidAmountCents);
  }, 0);
  if (overduePayables.length > 0) {
    insights.push({
      id: 'VER-03-OVERDUE',
      title: 'Pressão de caixa: contas a pagar em atraso',
      severity: 'danger',
      metricLabel: 'Saldo vencido',
      metricValue: fmtBRL(overdueTotalCents),
      formula: 'soma(max(0, amount + juros + multa - desconto - pago)) para kind=payable com dueDate < hoje',
      period: `Posição em ${todayKey}`,
      sourceRecordCount: overduePayables.length,
      sourceIds: overduePayables.slice(0, 15).map((e) => e.id),
      confidence: 'high',
      confidenceReason: 'Valor exato dos títulos vencidos e não liquidados no banco de dados.',
      detail: `${overduePayables.length} título(s) vencido(s) exigindo atenção imediata para evitar juros.`,
      recommendation: 'Priorize a quitação ou renegociação no módulo Contas a Pagar.',
      actionSection: 'contas-pagar',
    });
  }

  // 4. Taxa de não comparecimento (No-Show)
  const relevantAppts = appointments.filter((a) => a.date >= periodStart && a.date <= periodEnd);
  const noShowAppts = relevantAppts.filter((a) => a.status === 'no_show');
  if (relevantAppts.length >= 5) {
    const rate = Math.round((noShowAppts.length / relevantAppts.length) * 1000) / 10;
    const lostCents = noShowAppts.reduce((acc, a) => acc + a.priceCentsSnapshot, 0);
    insights.push({
      id: 'VER-04-NOSHOW',
      title: rate > 10 ? 'Alerta de faltas (No-Show) acima de 10%' : 'Taxa de faltas controlada',
      severity: rate > 10 ? 'warning' : 'success',
      metricLabel: 'Taxa de No-Show',
      metricValue: `${rate.toFixed(1).replace('.', ',')}%`,
      formula: `(count(no_show) / count(agendamentos)) × 100 = (${noShowAppts.length} / ${relevantAppts.length}) × 100`,
      period: `${periodStart} a ${periodEnd}`,
      sourceRecordCount: relevantAppts.length,
      sourceIds: noShowAppts.slice(0, 15).map((a) => a.code || a.id),
      confidence: relevantAppts.length >= 20 ? 'high' : 'medium',
      confidenceReason: `Calculado sobre ${relevantAppts.length} agendamento(s) no período.`,
      detail: `Receita não realizada estimada por faltas: ${fmtBRL(lostCents)}.`,
      recommendation: 'Confirme agendamentos com antecedência via WhatsApp para reduzir ausências.',
      actionSection: 'visao-geral',
    });
  }

  // 5. Divergências acumuladas em fechamentos de caixa
  const closedWithDiv = cashRegisters.filter(
    (r) => r.status === 'closed' && r.divergenceCents !== null && r.divergenceCents !== 0,
  );
  if (closedWithDiv.length > 0) {
    const netDivCents = closedWithDiv.reduce((acc, r) => acc + (r.divergenceCents || 0), 0);
    insights.push({
      id: 'VER-05-CASHDIV',
      title: 'Divergências históricas em fechamentos de caixa',
      severity: netDivCents < -2000 ? 'warning' : 'info',
      metricLabel: 'Saldo de divergências',
      metricValue: fmtBRL(netDivCents),
      formula: 'soma(countedCashCents - expectedCashCents) nos caixas fechados com divergência != 0',
      period: 'Histórico de caixas fechados',
      sourceRecordCount: closedWithDiv.length,
      sourceIds: closedWithDiv.slice(0, 15).map((r) => r.code || r.id),
      confidence: 'high',
      confidenceReason: 'Apurado diretamente nos registros auditáveis de fechamento de caixa.',
      detail: `${closedWithDiv.length} fechamento(s) apresentaram diferença entre esperado e contado.`,
      recommendation: 'Ative contagem cega no fechamento de caixa para reforçar precisão operacional.',
      actionSection: 'caixa',
    });
  }

  // 6. Capital em estoque crítico
  const lowStock = products.filter((p) => p.stockQuantity <= 2);
  if (lowStock.length > 0) {
    const stockValueCents = products.reduce(
      (acc, p) => acc + Math.max(0, p.stockQuantity) * Math.max(0, p.costCents),
      0,
    );
    insights.push({
      id: 'VER-06-LOWSTOCK',
      title: `${lowStock.length} produto(s) com risco de ruptura`,
      severity: 'warning',
      metricLabel: 'Capital em estoque',
      metricValue: fmtBRL(stockValueCents),
      formula: 'count(stockQuantity <= 2); capital = soma(max(0, stockQuantity) × costCents)',
      period: `Posição em ${todayKey}`,
      sourceRecordCount: products.length,
      sourceIds: lowStock.slice(0, 15).map((p) => p.id),
      confidence: 'high',
      confidenceReason: 'Baseado diretamente no saldo atual de inventário cadastrado.',
      detail: 'Produtos com estoque zerado ou baixo reduzem a chance de venda adicional no balcão.',
      recommendation: 'Planeje reposição dos itens críticos antes do próximo pico de fim de semana.',
      actionSection: 'pdv',
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    periodStart,
    periodEnd,
    historyDaysObserved,
    insights,
  };
}
