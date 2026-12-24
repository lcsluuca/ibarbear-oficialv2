import type {
  FinanceConfig,
  IntegrityCheckResult,
  IntegrityCheckSeverity,
} from '../types/index.ts';
import { classifyProductStockAlert, DEFAULT_FINANCE_CONFIG } from './erpFinance.ts';

export interface IntegrityDataset {
  barbershopId: number;
  todayKey: string;
  config?: FinanceConfig | null;
  publicCatalogCount?: number;
  kpisCheck?: {
    dashboardAvgTicketCents: number;
    financeAvgTicketCents: number;
    dashboardGrossCents?: number;
    financeGrossCents?: number;
  } | null;
  cashRegisters: Array<{
    id: number;
    barbershopId: number;
    code: string;
    status: string;
    openingBalanceCents: number;
    expectedCashCents: number;
    countedCashCents: number | null;
    divergenceCents: number | null;
    divergenceReason: string | null;
  }>;
  cashMovements: Array<{
    id: number;
    barbershopId: number;
    cashRegisterId: number;
    type: string;
    method: string;
    amountCents: number;
    netAmountCents: number;
    feeCents: number;
    settled: boolean;
    referenceType?: string | null;
    referenceId?: string | null;
  }>;
  orders: Array<{
    id: number;
    barbershopId: number;
    code: string;
    status: string;
    clientId?: number | null;
    appointmentId?: number | null;
    subtotalCents: number;
    discountCents: number;
    surchargeCents?: number;
    tipCents: number;
    taxCents: number;
    totalCents: number;
    paidCents: number;
    refundedCents?: number;
    balanceCents: number;
    discountApprovedByUserId?: number | null;
    discountApprovalJson?: unknown;
  }>;
  orderItems: Array<{
    id: number;
    barbershopId: number;
    orderId: number;
    itemType: string;
    productId: number | null;
    quantity: number;
    returnedQuantity?: number;
    restockedQuantity?: number;
    unitPriceCents: number;
    costCentsSnapshot: number;
    discountCents: number;
    totalCents: number;
    commissionCents: number;
  }>;
  orderPayments: Array<{
    id: number;
    barbershopId: number;
    orderId: number;
    cashRegisterId: number | null;
    method: string;
    amountCents: number;
    appliedPaymentCents?: number;
    tenderedCents?: number;
    changeCents?: number;
    refundedCents?: number;
    feeCents: number;
    netAmountCents: number;
    expectedSettlementDate: string | null;
    status: string;
    refundReason: string | null;
    idempotencyKey: string | null;
  }>;
  products: Array<{
    id: number;
    barbershopId: number;
    name: string;
    costCents: number;
    stockQuantity: number;
    minStock?: number;
    isActive?: boolean;
    showOnPublic?: boolean;
  }>;
  stockMovements?: Array<{
    id: number;
    barbershopId: number;
    productId: number;
    type: string;
    quantity: number;
    reason: string;
  }>;
  financialEntries: Array<{
    id: number;
    barbershopId: number;
    kind: string;
    description: string;
    amountCents: number;
    paidAmountCents: number;
    interestCents: number;
    fineCents: number;
    discountCents: number;
    dueDate: string;
    status: string;
    orderId?: number | null;
    appointmentId?: number | null;
    isSystemGenerated?: boolean;
    recurrenceGroupId: string | null;
    recurrenceSeq: number;
  }>;
  commissionPayouts: Array<{
    id: number;
    barbershopId: number;
    code: string;
    status: string;
    grossCents: number;
    cardFeeCents: number;
    advanceCents: number;
    commissionCents: number;
    netPayoutCents: number;
    financialEntryId: number | null;
    itemIdsJson: string[] | null;
  }>;
  appointments: Array<{
    id: number;
    barbershopId: number;
    code: string;
    date: string;
    status: string;
    priceCentsSnapshot?: number;
    paymentStatus?: string;
    anticipationReason: string | null;
  }>;
  clients: Array<{
    id: number;
    barbershopId: number;
    name: string;
    promoConsent: boolean;
    promoConsentAt: Date | string | null;
  }>;
  auditLogs?: Array<{
    id: number;
    barbershopId: number | null;
    action: string;
    entityType: string;
    entityId: string | null;
  }>;
}

interface RichCheckInput {
  id: string;
  category: IntegrityCheckResult['category'];
  title: string;
  description: string;
  ruleApplied: string;
  analyzedCount: number;
  affectedIds: Array<string | number>;
  evidences?: string[];
  financialImpactCents?: number | null;
  badSeverity: 'warning' | 'critical';
  explanationOk: string;
  explanationBad: string;
  explanationUnverifiable?: string;
  recommendation: string;
  executedAt: string;
  forceUnverifiable?: boolean;
}

function makeRichCheck(input: RichCheckInput): IntegrityCheckResult {
  const uniqueIds = Array.from(new Set(input.affectedIds));
  const count = uniqueIds.length;
  const isUnverifiable = Boolean(input.forceUnverifiable);

  const severity: IntegrityCheckSeverity = isUnverifiable
    ? 'unverifiable'
    : count === 0
      ? 'ok'
      : input.badSeverity;

  const explanation = isUnverifiable
    ? input.explanationUnverifiable ||
      'Dados históricos ou registros obrigatórios insuficientes para validar esta regra com segurança.'
    : count === 0
      ? input.explanationOk
      : input.explanationBad;

  const recommendation = isUnverifiable
    ? 'Execute operações compatíveis ou colete os registros necessários para habilitar esta auditoria.'
    : count === 0
      ? 'Nenhuma ação necessária.'
      : input.recommendation;

  return {
    id: input.id,
    category: input.category,
    title: input.title,
    description: input.description,
    severity,
    ruleApplied: input.ruleApplied,
    analyzedCount: input.analyzedCount,
    count: isUnverifiable ? 0 : count,
    affectedIds: isUnverifiable ? [] : uniqueIds.slice(0, 50),
    evidences: (input.evidences || []).slice(0, 20),
    financialImpactCents: input.financialImpactCents ?? 0,
    explanation,
    recommendation,
    executedAt: input.executedAt,
  };
}

/**
 * Executes all 40 deterministic financial integrity checks on the active tenant dataset.
 * Never fabricates OK when required source data is missing — marks as 'unverifiable'.
 */
export function runAll40IntegrityChecks(ds: IntegrityDataset): {
  checks: IntegrityCheckResult[];
  overallStatus: IntegrityCheckSeverity;
  okCount: number;
  warningCount: number;
  criticalCount: number;
  unverifiableCount: number;
} {
  const executedAt = new Date().toISOString();
  const shopId = ds.barbershopId;
  const config = ds.config || DEFAULT_FINANCE_CONFIG;
  const registerIds = new Set(ds.cashRegisters.map((r) => r.id));
  const orderIds = new Set(ds.orders.map((o) => o.id));
  const orderById = new Map(ds.orders.map((o) => [o.id, o]));
  const productById = new Map(ds.products.map((p) => [p.id, p]));
  const entryById = new Map(ds.financialEntries.map((e) => [e.id, e]));
  const itemById = new Map(ds.orderItems.map((i) => [i.id, i]));
  const stockMovs = ds.stockMovements || [];
  const auditLogs = ds.auditLogs || [];

  const checks: IntegrityCheckResult[] = [];

  // INT-01: Duplo caixa aberto
  const openRegisters = ds.cashRegisters.filter((r) => r.status === 'open');
  checks.push(
    makeRichCheck({
      id: 'INT-01',
      category: 'caixa',
      title: 'Duplo caixa aberto simultâneo',
      description: 'Garante que apenas um turno de caixa permaneça aberto por unidade.',
      ruleApplied: 'COUNT(cash_registers WHERE status = open) <= 1',
      analyzedCount: ds.cashRegisters.length,
      affectedIds: openRegisters.length > 1 ? openRegisters.map((r) => r.code || r.id) : [],
      evidences:
        openRegisters.length > 1 ? openRegisters.map((r) => `Caixa aberto: ${r.code}`) : [],
      badSeverity: 'critical',
      explanationOk: 'No máximo um caixa aberto para a unidade.',
      explanationBad: `Foram encontrados ${openRegisters.length} caixas abertos ao mesmo tempo.`,
      recommendation: 'Feche o caixa excedente e revise os movimentos vinculados.',
      executedAt,
    }),
  );

  // INT-02: Movimentos de caixa órfãos
  const orphanMovs = ds.cashMovements.filter((m) => !registerIds.has(m.cashRegisterId));
  checks.push(
    makeRichCheck({
      id: 'INT-02',
      category: 'caixa',
      title: 'Movimentos de caixa órfãos',
      description: 'Valida integridade referencial entre movimentações e sessões de caixa.',
      ruleApplied: 'cash_movements.cashRegisterId IN cash_registers.id',
      analyzedCount: ds.cashMovements.length,
      affectedIds: orphanMovs.map((m) => m.id),
      evidences: orphanMovs.map((m) => `Movimento #${m.id} aponta para caixa #${m.cashRegisterId}`),
      financialImpactCents: orphanMovs.reduce((a, m) => a + Math.abs(m.amountCents), 0),
      badSeverity: 'critical',
      explanationOk: 'Todos os movimentos de caixa apontam para um caixa válido.',
      explanationBad: 'Existem movimentos sem caixa correspondente nesta unidade.',
      recommendation: 'Reconcilie manualmente os movimentos órfãos ou restaure o vínculo do caixa.',
      executedAt,
    }),
  );

  // INT-03: Divergência entre saldo esperado em dinheiro e soma dos movimentos físicos
  const badCashBalances: Array<string | number> = [];
  const badCashEvidences: string[] = [];
  let badCashImpact = 0;
  for (const reg of ds.cashRegisters) {
    const movs = ds.cashMovements.filter((m) => m.cashRegisterId === reg.id && m.method === 'cash');
    const calcCash = movs.reduce((acc, m) => {
      if (m.type === 'opening' || m.type === 'sale_in' || m.type === 'manual_in' || m.type === 'supply') {
        return acc + Math.abs(m.netAmountCents);
      }
      if (m.type === 'manual_out' || m.type === 'bleed' || m.type === 'refund') {
        return acc - Math.abs(m.netAmountCents);
      }
      if (m.type === 'adjustment') {
        return acc + m.netAmountCents;
      }
      return acc;
    }, 0);
    const diff = Math.abs(calcCash - reg.expectedCashCents);
    if (movs.length > 0 && diff > 1) {
      badCashBalances.push(reg.code || reg.id);
      badCashEvidences.push(`${reg.code}: gravado ${reg.expectedCashCents}c vs soma ${calcCash}c`);
      badCashImpact += diff;
    }
  }
  checks.push(
    makeRichCheck({
      id: 'INT-03',
      category: 'caixa',
      title: 'Saldo esperado vs. soma de movimentos em dinheiro',
      description: 'Compara o saldo esperado armazenado no caixa com o somatório físico das movimentações.',
      ruleApplied: 'ABS(expectedCashCents - SUM(cash movements)) <= 1 cent',
      analyzedCount: ds.cashRegisters.length,
      affectedIds: badCashBalances,
      evidences: badCashEvidences,
      financialImpactCents: badCashImpact,
      badSeverity: 'warning',
      explanationOk: 'Saldo esperado de todos os caixas confere com os movimentos físicos.',
      explanationBad: 'Um ou mais caixas apresentam diferença entre saldo esperado gravado e soma dos movimentos.',
      recommendation: 'Recalcule o resumo de caixa e verifique ajustes manuais.',
      executedAt,
    }),
  );

  // INT-04: Caixa fechado com divergência sem justificativa
  const closedRegs = ds.cashRegisters.filter((r) => r.status === 'closed');
  const unexplainedDiv = closedRegs.filter(
    (r) => r.divergenceCents !== null && r.divergenceCents !== 0 && !(r.divergenceReason || '').trim(),
  );
  checks.push(
    makeRichCheck({
      id: 'INT-04',
      category: 'caixa',
      title: 'Divergência de fechamento sem justificativa',
      description: 'Verifica se quebras ou sobras de fechamento possuem justificativa formal.',
      ruleApplied: 'closed register divergenceCents != 0 => divergenceReason non-empty',
      analyzedCount: closedRegs.length,
      affectedIds: unexplainedDiv.map((r) => r.code || r.id),
      evidences: unexplainedDiv.map((r) => `${r.code}: divergência de ${r.divergenceCents}c sem motivo`),
      financialImpactCents: unexplainedDiv.reduce((a, r) => a + Math.abs(r.divergenceCents || 0), 0),
      badSeverity: 'warning',
      explanationOk: 'Todos os caixas fechados com quebra/sobra possuem justificativa.',
      explanationBad: 'Existem caixas fechados com divergência de valor sem motivo registrado.',
      recommendation: 'Solicite ao responsável a justificativa formal na auditoria.',
      executedAt,
    }),
  );

  // INT-05: Comandas com totalCents !== subtotal - discount + surcharge + tip + tax
  const badOrderTotals = ds.orders.filter((o) => {
    const expected = Math.max(
      0,
      o.subtotalCents - o.discountCents + (o.surchargeCents || 0) + o.tipCents + o.taxCents,
    );
    return o.totalCents !== expected;
  });
  checks.push(
    makeRichCheck({
      id: 'INT-05',
      category: 'comandas',
      title: 'Consistência matemática do total da comanda',
      description: 'Confere se subtotal - desconto + acréscimos + gorjeta + imposto equivale ao total.',
      ruleApplied: 'totalCents === max(0, subtotalCents - discountCents + surchargeCents + tipCents + taxCents)',
      analyzedCount: ds.orders.length,
      affectedIds: badOrderTotals.map((o) => o.code || o.id),
      evidences: badOrderTotals.map((o) => `${o.code}: gravado ${o.totalCents}c`),
      financialImpactCents: badOrderTotals.reduce(
        (a, o) =>
          a +
          Math.abs(
            o.totalCents -
              Math.max(0, o.subtotalCents - o.discountCents + (o.surchargeCents || 0) + o.tipCents + o.taxCents),
          ),
        0,
      ),
      badSeverity: 'critical',
      explanationOk: 'Todas as comandas atendem subtotal - desconto + acréscimos = total.',
      explanationBad: 'Existem comandas cujo total gravado diverge do cálculo de itens/descontos/acréscimos.',
      recommendation: 'Reabra a comanda para recálculo atômico ou corrija via ajuste auditado.',
      executedAt,
    }),
  );

  // INT-06: Comandas com paidCents !== soma(pagamentos ativos aplicados)
  const badOrderPaid: Array<string | number> = [];
  const badOrderPaidEv: string[] = [];
  let badOrderPaidImpact = 0;
  for (const order of ds.orders) {
    const activeSum = ds.orderPayments
      .filter((p) => p.orderId === order.id && p.status === 'active')
      .reduce((acc, p) => {
        const applied = p.appliedPaymentCents && p.appliedPaymentCents > 0 ? p.appliedPaymentCents : p.amountCents;
        return acc + Math.max(0, applied - (p.refundedCents || 0));
      }, 0);
    if (order.paidCents !== activeSum) {
      badOrderPaid.push(order.code || order.id);
      badOrderPaidEv.push(`${order.code}: paidCents=${order.paidCents}c vs soma ativa=${activeSum}c`);
      badOrderPaidImpact += Math.abs(order.paidCents - activeSum);
    }
  }
  checks.push(
    makeRichCheck({
      id: 'INT-06',
      category: 'comandas',
      title: 'Valor pago vs. soma de pagamentos ativos',
      description: 'Garante que o valor pago na comanda reflete exatamente os pagamentos ativos (sem troco).',
      ruleApplied: 'order.paidCents === SUM(active orderPayments.appliedPaymentCents)',
      analyzedCount: ds.orders.length,
      affectedIds: badOrderPaid,
      evidences: badOrderPaidEv,
      financialImpactCents: badOrderPaidImpact,
      badSeverity: 'critical',
      explanationOk: 'O valor pago em todas as comandas bate exatamente com os pagamentos ativos.',
      explanationBad: 'Há diferença entre o campo paidCents da comanda e a soma dos pagamentos ativos.',
      recommendation: 'Reconcilie os pagamentos e estornos vinculados à comanda.',
      executedAt,
    }),
  );

  // INT-07: DEF-012 Consistência do saldo devedor considerando estado de estorno/cancelamento
  const badBalances = ds.orders.filter((o) => {
    if (o.status === 'refunded' || o.status === 'canceled') {
      return o.balanceCents !== 0 || (o.status === 'refunded' && o.paidCents !== 0);
    }
    return o.balanceCents !== Math.max(0, o.totalCents - o.paidCents);
  });
  checks.push(
    makeRichCheck({
      id: 'INT-07',
      category: 'comandas',
      title: 'Consistência do saldo devedor por status da comanda (DEF-012)',
      description:
        'Valida balanceCents = max(0, total - pago) em comandas ativas/parciais e balanceCents = 0 / paidCents = 0 em comandas totalmente estornadas/canceladas.',
      ruleApplied:
        "IF status = 'refunded' THEN balanceCents = 0 AND paidCents = 0 ELSE IF status = 'canceled' THEN balanceCents = 0 ELSE balanceCents = max(0, totalCents - paidCents)",
      analyzedCount: ds.orders.length,
      affectedIds: badBalances.map((o) => o.code || o.id),
      evidences: badBalances.map(
        (o) => `${o.code} (${o.status}): total=${o.totalCents}c, pago=${o.paidCents}c, saldo=${o.balanceCents}c`,
      ),
      financialImpactCents: badBalances.reduce(
        (a, o) => a + Math.abs(o.balanceCents) + (o.status === 'refunded' ? Math.abs(o.paidCents) : 0),
        0,
      ),
      badSeverity: 'critical',
      explanationOk: 'Saldo pendente e valores pagos de todas as comandas respeitam o estado financeiro (inclusive estornos).',
      explanationBad: 'Uma ou mais comandas estão com balanceCents ou paidCents inconsistente para o seu status.',
      explanationUnverifiable: 'Ainda não existem comandas ou vendas registradas para verificar saldos e estornos.',
      recommendation: 'Execute o diagnóstico de reconciliação de estornos na Central de Integridade.',
      executedAt,
      forceUnverifiable: ds.orders.length === 0,
    }),
  );

  // INT-08: Comanda paga com saldo em aberto > 0
  const paidWithBalance = ds.orders.filter((o) => o.status === 'paid' && o.balanceCents > 0);
  checks.push(
    makeRichCheck({
      id: 'INT-08',
      category: 'comandas',
      title: 'Comanda marcada como paga com saldo pendente',
      description: 'Impede vendas marcadas como quitadas enquanto houver saldo em aberto.',
      ruleApplied: "status === 'paid' => balanceCents === 0",
      analyzedCount: ds.orders.filter((o) => o.status === 'paid').length,
      affectedIds: paidWithBalance.map((o) => o.code || o.id),
      evidences: paidWithBalance.map((o) => `${o.code}: saldo pendente=${o.balanceCents}c`),
      financialImpactCents: paidWithBalance.reduce((a, o) => a + o.balanceCents, 0),
      badSeverity: 'critical',
      explanationOk: 'Nenhuma comanda paga possui saldo em aberto.',
      explanationBad: 'Existem comandas com status paid mas ainda com valor em aberto.',
      recommendation: 'Registre o pagamento faltante ou altere o status para partial.',
      executedAt,
    }),
  );

  // INT-09: Comanda parcial sem nenhum pagamento ativo
  const partialOrders = ds.orders.filter((o) => o.status === 'partial');
  const partialWithoutPay = partialOrders.filter(
    (o) => !ds.orderPayments.some((p) => p.orderId === o.id && p.status === 'active'),
  );
  checks.push(
    makeRichCheck({
      id: 'INT-09',
      category: 'comandas',
      title: 'Comanda parcial sem pagamentos ativos',
      description: 'Confere se toda comanda parcial possui ao menos um recebimento ativo.',
      ruleApplied: "status === 'partial' => EXISTS(active orderPayments)",
      analyzedCount: partialOrders.length,
      affectedIds: partialWithoutPay.map((o) => o.code || o.id),
      badSeverity: 'warning',
      explanationOk: 'Todas as comandas parciais possuem ao menos um pagamento ativo.',
      explanationBad: 'Existem comandas em status partial sem pagamento correspondente.',
      recommendation: 'Verifique estornos recentes e atualize o status da comanda.',
      executedAt,
    }),
  );

  // INT-10: Pagamentos duplicados suspeitos
  const dupPayIds: Array<string | number> = [];
  const seenKeys = new Map<string, number>();
  for (const p of ds.orderPayments) {
    if (p.idempotencyKey) {
      const prev = seenKeys.get(p.idempotencyKey);
      if (prev) dupPayIds.push(prev, p.id);
      else seenKeys.set(p.idempotencyKey, p.id);
    }
  }
  const activeBySig = new Map<string, number[]>();
  for (const p of ds.orderPayments) {
    if (p.status !== 'active') continue;
    const sig = `${p.orderId}:${p.method}:${p.amountCents}`;
    const arr = activeBySig.get(sig) || [];
    arr.push(p.id);
    activeBySig.set(sig, arr);
  }
  for (const ids of activeBySig.values()) {
    if (ids.length > 2) dupPayIds.push(...ids);
  }
  checks.push(
    makeRichCheck({
      id: 'INT-10',
      category: 'pagamentos',
      title: 'Possíveis pagamentos em duplicidade',
      description: 'Detecta chaves idempotentes repetidas ou múltiplos pagamentos idênticos suspeitos.',
      ruleApplied: 'UNIQUE(idempotencyKey) AND COUNT(same order+method+amount) <= 2',
      analyzedCount: ds.orderPayments.length,
      affectedIds: dupPayIds,
      badSeverity: 'warning',
      explanationOk: 'Nenhuma duplicidade de chave ou pagamento suspeito detectada.',
      explanationBad: 'Foram identificados pagamentos com chave repetida ou múltiplas cobranças idênticas.',
      recommendation: 'Revise os recebimentos da comanda e estorne duplicidades se necessário.',
      executedAt,
    }),
  );

  // INT-11: Pagamento em cartão sem data prevista de liquidação
  const cardPays = ds.orderPayments.filter(
    (p) => (p.method === 'credit' || p.method === 'debit') && p.status === 'active',
  );
  const cardNoSettlement = cardPays.filter((p) => !(p.expectedSettlementDate || '').trim());
  checks.push(
    makeRichCheck({
      id: 'INT-11',
      category: 'pagamentos',
      title: 'Cartão sem previsão de liquidação (D+N)',
      description: 'Garante que transações de cartão tenham data prevista de recebimento.',
      ruleApplied: "method IN ('credit','debit') AND active => expectedSettlementDate non-empty",
      analyzedCount: cardPays.length,
      affectedIds: cardNoSettlement.map((p) => p.id),
      badSeverity: 'warning',
      explanationOk: 'Todos os pagamentos de cartão possuem data de liquidação prevista.',
      explanationBad: 'Existem recebimentos em cartão sem data D+N registrada.',
      recommendation: 'Configure as regras de taxa/prazo em Configurações Financeiras.',
      executedAt,
    }),
  );

  // INT-12: Pagamento com netAmountCents !== amountCents - feeCents
  const badNetPay = ds.orderPayments.filter((p) => p.netAmountCents !== p.amountCents - p.feeCents);
  checks.push(
    makeRichCheck({
      id: 'INT-12',
      category: 'pagamentos',
      title: 'Valor líquido de pagamento vs. taxa',
      description: 'Verifica se netAmountCents equivale exatamente ao bruto menos a taxa de adquirente.',
      ruleApplied: 'netAmountCents === amountCents - feeCents',
      analyzedCount: ds.orderPayments.length,
      affectedIds: badNetPay.map((p) => p.id),
      financialImpactCents: badNetPay.reduce((a, p) => a + Math.abs(p.netAmountCents - (p.amountCents - p.feeCents)), 0),
      badSeverity: 'critical',
      explanationOk: 'Todos os pagamentos atendem líquido = bruto - taxa.',
      explanationBad: 'Foram encontrados pagamentos com valor líquido divergente da taxa descontada.',
      recommendation: 'Verifique o cálculo de feeCents e netAmountCents nos pagamentos afetados.',
      executedAt,
    }),
  );

  // INT-13: Estornos sem motivo registrado
  const refundedPays = ds.orderPayments.filter((p) => p.status === 'refunded');
  const refundNoReason = refundedPays.filter((p) => !(p.refundReason || '').trim());
  checks.push(
    makeRichCheck({
      id: 'INT-13',
      category: 'pagamentos',
      title: 'Estornos sem justificativa',
      description: 'Audita se todo estorno financeiro possui motivo obrigatório documentado.',
      ruleApplied: "status === 'refunded' => refundReason non-empty",
      analyzedCount: refundedPays.length,
      affectedIds: refundNoReason.map((p) => p.id),
      badSeverity: 'warning',
      explanationOk: 'Todos os estornos possuem motivo registrado.',
      explanationBad: 'Há pagamentos estornados sem justificativa obrigatória.',
      recommendation: 'Documente o motivo do estorno na Central de Auditoria.',
      executedAt,
    }),
  );

  // INT-14: Produtos com estoque negativo
  const negStock = ds.products.filter((p) => p.stockQuantity < 0);
  checks.push(
    makeRichCheck({
      id: 'INT-14',
      category: 'estoque',
      title: 'Produtos com estoque negativo',
      description: 'Identifica itens de estoque com saldo físico inferior a zero.',
      ruleApplied: 'product.stockQuantity >= 0',
      analyzedCount: ds.products.length,
      affectedIds: negStock.map((p) => `${p.name} (#${p.id})`),
      badSeverity: 'warning',
      explanationOk: 'Nenhum produto está com saldo negativo em estoque.',
      explanationBad: 'Existem produtos com quantidade negativa no inventário.',
      recommendation: 'Realize inventário e registre ajuste de estoque com justificativa.',
      executedAt,
    }),
  );

  // INT-15: Itens de produto sem snapshot de custo quando produto possui custo > 0
  const prodOrderItems = ds.orderItems.filter((item) => item.itemType === 'product' && item.productId);
  const missingCostSnapshot = prodOrderItems.filter((item) => {
    const prod = productById.get(item.productId!);
    return Boolean(prod && prod.costCents > 0 && item.costCentsSnapshot <= 0);
  });
  checks.push(
    makeRichCheck({
      id: 'INT-15',
      category: 'estoque',
      title: 'Itens de produto sem snapshot de custo (CMV)',
      description: 'Garante cálculo correto de margem e CMV nas vendas de produtos.',
      ruleApplied: 'product.costCents > 0 => orderItem.costCentsSnapshot > 0',
      analyzedCount: prodOrderItems.length,
      affectedIds: missingCostSnapshot.map((i) => i.id),
      badSeverity: 'warning',
      explanationOk: 'Todos os itens de produto com custo cadastrado preservam o snapshot de CMV.',
      explanationBad: 'Existem vendas de produtos sem custo unitário capturado no momento da venda.',
      recommendation: 'Mantenha o custo preenchido em Produtos para garantir margem/CMV preciso no DRE.',
      executedAt,
    }),
  );

  // INT-16: Lançamentos vencidos ainda marcados como pending/partial
  const staleOverdue = ds.financialEntries.filter(
    (e) => (e.status === 'pending' || e.status === 'partial') && Boolean(e.dueDate) && e.dueDate < ds.todayKey,
  );
  checks.push(
    makeRichCheck({
      id: 'INT-16',
      category: 'lancamentos',
      title: 'Lançamentos vencidos com status desatualizado',
      description: 'Identifica títulos com vencimento anterior à data atual sem status overdue.',
      ruleApplied: "dueDate < today => status NOT IN ('pending','partial')",
      analyzedCount: ds.financialEntries.length,
      affectedIds: staleOverdue.map((e) => e.id),
      financialImpactCents: staleOverdue.reduce((a, e) => a + Math.max(0, e.amountCents - e.paidAmountCents), 0),
      badSeverity: 'warning',
      explanationOk: 'Todos os lançamentos em atraso estão classificados corretamente como overdue.',
      explanationBad: 'Há contas com vencimento passado ainda marcadas como pendente/parcial.',
      recommendation: 'Revise as contas a pagar/receber vencidas e atualize a baixa ou negociação.',
      executedAt,
    }),
  );

  // INT-17: Lançamentos com paidAmountCents negativo ou maior que total devido
  const badEntryPaid = ds.financialEntries.filter((e) => {
    const due = Math.max(0, e.amountCents + e.interestCents + e.fineCents - e.discountCents);
    return e.paidAmountCents < 0 || e.paidAmountCents > due + 1;
  });
  checks.push(
    makeRichCheck({
      id: 'INT-17',
      category: 'lancamentos',
      title: 'Valor baixado fora do limite do título',
      description: 'Confere que baixas financeiras não superam o valor líquido devido do título.',
      ruleApplied: '0 <= paidAmountCents <= amountCents + interestCents + fineCents - discountCents',
      analyzedCount: ds.financialEntries.length,
      affectedIds: badEntryPaid.map((e) => e.id),
      badSeverity: 'critical',
      explanationOk: 'Todos os títulos financeiros possuem baixa entre R$ 0,00 e o total devido.',
      explanationBad: 'Existem lançamentos com valor pago negativo ou superior ao valor devido.',
      recommendation: 'Audite o histórico de baixas e corrija o título.',
      executedAt,
    }),
  );

  // INT-18: Parcelas recorrentes com sequência duplicada
  const seqSeen = new Map<string, number>();
  const dupSeqIds: Array<string | number> = [];
  for (const e of ds.financialEntries) {
    if (!e.recurrenceGroupId) continue;
    const key = `${e.recurrenceGroupId}:${e.recurrenceSeq}`;
    const prev = seqSeen.get(key);
    if (prev) dupSeqIds.push(prev, e.id);
    else seqSeen.set(key, e.id);
  }
  checks.push(
    makeRichCheck({
      id: 'INT-18',
      category: 'lancamentos',
      title: 'Parcelas recorrentes duplicadas',
      description: 'Evita duplicidade de parcelas no mesmo grupo de recorrência.',
      ruleApplied: 'UNIQUE(recurrenceGroupId, recurrenceSeq)',
      analyzedCount: ds.financialEntries.filter((e) => Boolean(e.recurrenceGroupId)).length,
      affectedIds: dupSeqIds,
      badSeverity: 'critical',
      explanationOk: 'Nenhuma recorrência financeira possui sequência duplicada.',
      explanationBad: 'Foram encontradas parcelas duplicadas no mesmo grupo de recorrência.',
      recommendation: 'Cancele a parcela excedente para não distorcer o fluxo de caixa.',
      executedAt,
    }),
  );

  // INT-19: Comissões negativas ou acima de 100% do item
  const badCommItems = ds.orderItems.filter(
    (i) => i.commissionCents < 0 || (i.totalCents > 0 && i.commissionCents > i.totalCents),
  );
  checks.push(
    makeRichCheck({
      id: 'INT-19',
      category: 'comissoes',
      title: 'Comissões fora da faixa válida (0%–100%)',
      description: 'Garante que nenhuma comissão de item ultrapasse 100% ou seja negativa.',
      ruleApplied: '0 <= commissionCents <= item.totalCents',
      analyzedCount: ds.orderItems.length,
      affectedIds: badCommItems.map((i) => i.id),
      badSeverity: 'warning',
      explanationOk: 'Todas as comissões de itens estão dentro da faixa de 0% a 100% do valor.',
      explanationBad: 'Existem itens com comissão negativa ou superior ao valor líquido do item.',
      recommendation: 'Revise as regras de comissão e edite o lançamento se necessário.',
      executedAt,
    }),
  );

  // INT-20: Mesmo item de comissão pago em mais de um repasse ativo
  const itemPayoutMap = new Map<string, string[]>();
  const dupCommItemIds: Array<string | number> = [];
  for (const payout of ds.commissionPayouts) {
    if (payout.status === 'canceled') continue;
    for (const itemId of payout.itemIdsJson || []) {
      const arr = itemPayoutMap.get(String(itemId)) || [];
      arr.push(payout.code || String(payout.id));
      itemPayoutMap.set(String(itemId), arr);
    }
  }
  for (const [itemId, payoutCodes] of itemPayoutMap.entries()) {
    if (payoutCodes.length > 1) {
      dupCommItemIds.push(`item:${itemId} (${payoutCodes.join(',')})`);
    }
  }
  checks.push(
    makeRichCheck({
      id: 'INT-20',
      category: 'comissoes',
      title: 'Duplo pagamento de comissão por item',
      description: 'Bloqueia liquidação múltipla do mesmo item em diferentes repasses.',
      ruleApplied: 'COUNT(active commissionPayouts containing itemKey) <= 1',
      analyzedCount: ds.commissionPayouts.length,
      affectedIds: dupCommItemIds,
      badSeverity: 'critical',
      explanationOk: 'Nenhum item foi incluído em mais de um repasse ativo de comissão.',
      explanationBad: 'Foram encontrados itens liquidados em múltiplos repasses de comissão.',
      recommendation: 'Cancele o repasse duplicado imediatamente e reconcilie o contas a pagar.',
      executedAt,
    }),
  );

  // INT-21: Repasse de comissão sem lançamento financeiro ou valor líquido divergente
  const activePayouts = ds.commissionPayouts.filter((p) => p.status !== 'canceled');
  const badPayoutLinks: Array<string | number> = [];
  for (const p of activePayouts) {
    const expectedNet = Math.max(0, p.commissionCents - p.cardFeeCents - p.advanceCents);
    if (Math.abs(p.netPayoutCents - expectedNet) > 1) {
      badPayoutLinks.push(p.code || p.id);
      continue;
    }
    if (p.financialEntryId && !entryById.has(p.financialEntryId)) {
      badPayoutLinks.push(p.code || p.id);
    }
  }
  checks.push(
    makeRichCheck({
      id: 'INT-21',
      category: 'comissoes',
      title: 'Repasse de comissão e vínculo financeiro',
      description: 'Valida valor líquido do repasse e existência do título financeiro correspondente.',
      ruleApplied: 'netPayoutCents === max(0, commissionCents - cardFeeCents - advanceCents)',
      analyzedCount: activePayouts.length,
      affectedIds: badPayoutLinks,
      badSeverity: 'warning',
      explanationOk: 'Todos os repasses ativos possuem cálculo líquido consistente e vínculo válido.',
      explanationBad: 'Um ou mais repasses apresentam divergência no valor líquido ou título vinculado ausente.',
      recommendation: 'Confira os descontos de taxa/adiantamento e o título no Contas a Pagar.',
      executedAt,
    }),
  );

  // INT-22: Agendamento futuro concluído sem motivo de antecipação
  const futureCompleted = ds.appointments.filter(
    (a) => a.status === 'completed' && Boolean(a.date) && a.date > ds.todayKey,
  );
  const futureCompletedNoReason = futureCompleted.filter((a) => !(a.anticipationReason || '').trim());
  checks.push(
    makeRichCheck({
      id: 'INT-22',
      category: 'agenda',
      title: 'Conclusão antecipada sem justificativa (DEF-001)',
      description: 'Verifica se atendimentos com data futura concluídos possuem justificativa obrigatória.',
      ruleApplied: "status === 'completed' AND date > today => anticipationReason non-empty",
      analyzedCount: ds.appointments.length,
      affectedIds: futureCompletedNoReason.map((a) => a.code || a.id),
      badSeverity: 'warning',
      explanationOk: 'Nenhum agendamento futuro foi concluído sem motivo formal.',
      explanationBad: 'Existem agendamentos futuros marcados como concluídos sem justificativa.',
      recommendation: 'Revise os atendimentos na Agenda e registre a justificativa na auditoria.',
      executedAt,
    }),
  );

  // INT-23: Cliente com consentimento promocional sem data registrada
  const promoClients = ds.clients.filter((c) => c.promoConsent);
  const consentNoTs = promoClients.filter((c) => !c.promoConsentAt);
  checks.push(
    makeRichCheck({
      id: 'INT-23',
      category: 'crm',
      title: 'Consentimento LGPD sem carimbo de data',
      description: 'Assegura rastreabilidade temporal de opt-in promocional de clientes.',
      ruleApplied: 'client.promoConsent === true => promoConsentAt IS NOT NULL',
      analyzedCount: promoClients.length,
      affectedIds: consentNoTs.map((c) => `${c.name} (#${c.id})`),
      badSeverity: 'warning',
      explanationOk: 'Todos os clientes com opt-in promocional possuem data registrada.',
      explanationBad: 'Há clientes com autorização de promoções sem registro temporal.',
      recommendation: 'Revalide o consentimento na ficha do cliente para conformidade LGPD.',
      executedAt,
    }),
  );

  // INT-24: Isolamento cross-tenant entre registros relacionados
  const crossTenantIds: Array<string | number> = [];
  for (const r of ds.cashRegisters) if (r.barbershopId !== shopId) crossTenantIds.push(`reg:${r.id}`);
  for (const m of ds.cashMovements) if (m.barbershopId !== shopId) crossTenantIds.push(`mov:${m.id}`);
  for (const o of ds.orders) if (o.barbershopId !== shopId) crossTenantIds.push(`ord:${o.id}`);
  for (const i of ds.orderItems) {
    if (i.barbershopId !== shopId || !orderIds.has(i.orderId)) crossTenantIds.push(`item:${i.id}`);
  }
  for (const p of ds.orderPayments) {
    if (p.barbershopId !== shopId || !orderIds.has(p.orderId)) crossTenantIds.push(`pay:${p.id}`);
  }
  for (const e of ds.financialEntries) if (e.barbershopId !== shopId) crossTenantIds.push(`ent:${e.id}`);
  checks.push(
    makeRichCheck({
      id: 'INT-24',
      category: 'isolamento',
      title: 'Isolamento estrito de tenant (barbershopId)',
      description: 'Confirma que 100% dos registros consultados pertencem exclusivamente ao tenant ativo.',
      ruleApplied: 'ALL entities.barbershopId === activeBarbershopId',
      analyzedCount:
        ds.cashRegisters.length +
        ds.cashMovements.length +
        ds.orders.length +
        ds.orderItems.length +
        ds.orderPayments.length +
        ds.financialEntries.length,
      affectedIds: crossTenantIds,
      badSeverity: 'critical',
      explanationOk: '100% dos registros avaliados pertencem exclusivamente à unidade ativa.',
      explanationBad: 'Detectado registro com barbershopId divergente ou referência cruzada entre unidades.',
      recommendation: 'Bloqueie acesso externo e acione revisão imediata de integridade de banco.',
      executedAt,
    }),
  );

  // =========================================================================
  // NEW 3.2.1 INTEGRITY CHECKS: INT-025 .. INT-040 (TOTAL = 40 CHECKS)
  // =========================================================================

  // INT-025 (DEF-007): Pagamento em dinheiro onde appliedPaymentCents > tenderedCents ou amountCents > tenderedCents
  const cashPays = ds.orderPayments.filter((p) => p.method === 'cash' && p.status === 'active');
  const badCashTender = cashPays.filter((p) => {
    const applied = p.appliedPaymentCents && p.appliedPaymentCents > 0 ? p.appliedPaymentCents : p.amountCents;
    const tendered = p.tenderedCents ?? 0;
    return tendered <= 0 || applied > tendered || p.amountCents > tendered;
  });
  checks.push(
    makeRichCheck({
      id: 'INT-025',
      category: 'pagamentos',
      title: 'Pagamento em dinheiro superior ao valor entregue (DEF-007)',
      description:
        'Detecta pagamentos em dinheiro em que o valor aplicado/baixado supera o dinheiro físico entregue pelo cliente.',
      ruleApplied: "method === 'cash' => tenderedCents > 0 AND appliedPaymentCents <= tenderedCents",
      analyzedCount: cashPays.length,
      affectedIds: badCashTender.map((p) => {
        const ord = orderById.get(p.orderId);
        return ord ? `${ord.code} (pay#${p.id})` : `pay#${p.id}`;
      }),
      evidences: badCashTender.map((p) => {
        const ord = orderById.get(p.orderId);
        return `${ord?.code || p.orderId}: aplicado=${p.amountCents}c > entregue=${p.tenderedCents ?? 0}c`;
      }),
      financialImpactCents: badCashTender.reduce(
        (a, p) => a + Math.max(0, p.amountCents - (p.tenderedCents ?? 0)),
        0,
      ),
      badSeverity: 'critical',
      explanationOk: 'Todos os pagamentos em dinheiro têm valor entregue compatível com o valor aplicado.',
      explanationBad:
        'Foram detectados pagamentos em dinheiro com valor aplicado acima do valor entregue (risco de quitação indevida).',
      explanationUnverifiable: 'Ainda não há pagamentos em dinheiro ativos registrados para esta validação.',
      recommendation: 'Estorne o pagamento inconsistente e registre o valor entregue corretamente ou use pagamento parcial.',
      executedAt,
      forceUnverifiable: cashPays.length === 0,
    }),
  );

  // INT-026 (DEF-006): Desconto acima do limite sem autorização formal registrada
  const discountedOrders = ds.orders.filter((o) => o.discountCents > 0 && o.subtotalCents > 0 && o.status !== 'canceled');
  const maxPct = Math.max(0, Math.min(100, config.maxDiscountPercent ?? 20));
  const unauthorizedDiscounts = discountedOrders.filter((o) => {
    const itemDisc = ds.orderItems
      .filter((i) => i.orderId === o.id)
      .reduce((acc, i) => acc + i.discountCents, 0);
    const maxAllowed = Math.floor((o.subtotalCents * maxPct) / 100);
    const totalDisc = o.discountCents + itemDisc;
    if (totalDisc <= maxAllowed) return false;
    const hasApproval = Boolean(o.discountApprovedByUserId || o.discountApprovalJson);
    return !hasApproval;
  });
  checks.push(
    makeRichCheck({
      id: 'INT-026',
      category: 'comandas',
      title: 'Desconto acima do limite sem aprovação formal (DEF-006)',
      description: `Identifica vendas cujo desconto excede ${maxPct}% do subtotal sem registro de aprovação gerencial.`,
      ruleApplied: `totalDiscountCents > floor(subtotal * ${maxPct}%) => discountApprovalJson IS NOT NULL`,
      analyzedCount: discountedOrders.length,
      affectedIds: unauthorizedDiscounts.map((o) => o.code || o.id),
      evidences: unauthorizedDiscounts.map(
        (o) => `${o.code}: desconto=${o.discountCents}c de subtotal=${o.subtotalCents}c (limite ${maxPct}%)`,
      ),
      financialImpactCents: unauthorizedDiscounts.reduce(
        (a, o) => a + Math.max(0, o.discountCents - Math.floor((o.subtotalCents * maxPct) / 100)),
        0,
      ),
      badSeverity: 'critical',
      explanationOk: 'Todos os descontos acima do limite possuem autorização gerencial registrada.',
      explanationBad: 'Existem vendas com desconto superior ao limite padrão sem trilha de autorização.',
      explanationUnverifiable: 'Nenhuma venda com desconto aplicado foi encontrada neste histórico.',
      recommendation: 'Audite os descontos excessivos e exija autorização formal nas próximas operações.',
      executedAt,
      forceUnverifiable: discountedOrders.length === 0,
    }),
  );

  // INT-027 (DEF-012): Comanda totalmente estornada com saldo devedor ou valor pago residual
  const refundedOrders = ds.orders.filter((o) => o.status === 'refunded');
  const badRefundedOrders = refundedOrders.filter((o) => o.balanceCents > 0 || o.paidCents > 0);
  checks.push(
    makeRichCheck({
      id: 'INT-027',
      category: 'comandas',
      title: 'Venda estornada com dívida residual ou saldo ativo (DEF-012)',
      description: 'Garante que uma venda totalmente estornada não gere saldo a receber nem mantenha paidCents ativo.',
      ruleApplied: "status === 'refunded' => paidCents === 0 AND balanceCents === 0",
      analyzedCount: refundedOrders.length,
      affectedIds: badRefundedOrders.map((o) => o.code || o.id),
      evidences: badRefundedOrders.map(
        (o) => `${o.code}: status=refunded, paidCents=${o.paidCents}c, balanceCents=${o.balanceCents}c`,
      ),
      financialImpactCents: badRefundedOrders.reduce((a, o) => a + o.balanceCents + o.paidCents, 0),
      badSeverity: 'critical',
      explanationOk: 'Todas as vendas totalmente estornadas estão zeradas quanto a saldo pago e pendente.',
      explanationBad: 'Existem vendas estornadas mantendo valor pago ou saldo em aberto indevido.',
      explanationUnverifiable: 'Não há vendas estornadas no período para validar esta regra.',
      recommendation: 'Execute a reconciliação segura de estornos para regularizar o estado financeiro.',
      executedAt,
      forceUnverifiable: refundedOrders.length === 0,
    }),
  );

  // INT-028: Venda parcial sem cliente identificado ou sem título a receber gerado
  const partialWithBalance = ds.orders.filter((o) => o.status === 'partial' && o.balanceCents > 0);
  const badPartialReceivables = partialWithBalance.filter((o) => {
    const hasReceivable = ds.financialEntries.some(
      (e) => e.kind === 'receivable' && e.orderId === o.id && e.status !== 'canceled',
    );
    return !o.clientId || !hasReceivable;
  });
  checks.push(
    makeRichCheck({
      id: 'INT-028',
      category: 'lancamentos',
      title: 'Venda parcial sem título a receber ou cliente identificado',
      description: 'Verifica se todo saldo restante de venda parcial possui cliente vinculado e título a receber.',
      ruleApplied: "status === 'partial' AND balanceCents > 0 => clientId IS NOT NULL AND receivable EXISTS",
      analyzedCount: partialWithBalance.length,
      affectedIds: badPartialReceivables.map((o) => o.code || o.id),
      evidences: badPartialReceivables.map((o) => `${o.code}: saldo=${o.balanceCents}c sem título/cliente`),
      financialImpactCents: badPartialReceivables.reduce((a, o) => a + o.balanceCents, 0),
      badSeverity: 'warning',
      explanationOk: 'Todas as vendas parciais com saldo possuem cliente identificado e conta a receber.',
      explanationBad: 'Há vendas parciais com saldo aberto sem cliente ou título a receber correspondente.',
      explanationUnverifiable: 'Nenhuma venda parcial com saldo em aberto existe no momento.',
      recommendation: 'Vincule o cliente e gere o título correspondente no Contas a Receber.',
      executedAt,
      forceUnverifiable: partialWithBalance.length === 0,
    }),
  );

  // INT-029: Divergência entre pagamentos no caixa vs movimentos sale_in no caixa
  const linkedPayments = ds.orderPayments.filter((p) => p.cashRegisterId !== null && p.status === 'active');
  const movRefIds = new Set(
    ds.cashMovements
      .filter((m) => m.type === 'sale_in' && m.referenceType === 'order_payment' && m.referenceId)
      .map((m) => m.referenceId!),
  );
  const missingMovs = linkedPayments.filter((p) => !movRefIds.has(String(p.id)));
  checks.push(
    makeRichCheck({
      id: 'INT-029',
      category: 'caixa',
      title: 'Pagamentos vinculados a caixa sem movimento sale_in',
      description: 'Confirma que todo pagamento registrado com caixa aberto gerou movimentação física/eletrônica correspondente.',
      ruleApplied: 'active orderPayment with cashRegisterId => EXISTS(cashMovement type=sale_in)',
      analyzedCount: linkedPayments.length,
      affectedIds: missingMovs.map((p) => `pay#${p.id}`),
      financialImpactCents: missingMovs.reduce((a, p) => a + p.amountCents, 0),
      badSeverity: 'warning',
      explanationOk: 'Todos os pagamentos com caixa aberto possuem movimento sale_in correspondente.',
      explanationBad: 'Existem pagamentos associados a um caixa sem movimento sale_in correspondente.',
      explanationUnverifiable: 'Não há pagamentos ativos vinculados a sessões de caixa.',
      recommendation: 'Confira o histórico de movimentações do caixa e registre ajuste se houver divergência.',
      executedAt,
      forceUnverifiable: linkedPayments.length === 0,
    }),
  );

  // INT-030: Desconto negativo ou superior ao subtotal
  const impossibleDiscounts = ds.orders.filter(
    (o) => o.discountCents < 0 || (o.subtotalCents > 0 && o.discountCents > o.subtotalCents),
  );
  checks.push(
    makeRichCheck({
      id: 'INT-030',
      category: 'comandas',
      title: 'Desconto negativo ou superior ao subtotal',
      description: 'Garante limites matemáticos válidos nos descontos aplicados às comandas.',
      ruleApplied: '0 <= order.discountCents <= order.subtotalCents',
      analyzedCount: ds.orders.length,
      affectedIds: impossibleDiscounts.map((o) => o.code || o.id),
      financialImpactCents: impossibleDiscounts.reduce((a, o) => a + Math.max(0, o.discountCents - o.subtotalCents), 0),
      badSeverity: 'critical',
      explanationOk: 'Todos os descontos respeitam o intervalo de 0% a 100% do subtotal.',
      explanationBad: 'Existem comandas com desconto negativo ou maior que o subtotal dos itens.',
      recommendation: 'Corrija o desconto da comanda e recalcule o total.',
      executedAt,
    }),
  );

  // INT-031 (DEF-008): Consistência entre KPIs de Dashboard e Financeiro
  const kpiCheck = ds.kpisCheck;
  const kpiDiffs: Array<string | number> = [];
  const kpiEvidences: string[] = [];
  let kpiImpact = 0;
  if (kpiCheck) {
    const ticketDiff = Math.abs(kpiCheck.dashboardAvgTicketCents - kpiCheck.financeAvgTicketCents);
    if (ticketDiff > 1) {
      kpiDiffs.push('ticket_medio');
      kpiEvidences.push(
        `Ticket médio Dashboard=${kpiCheck.dashboardAvgTicketCents}c vs Financeiro=${kpiCheck.financeAvgTicketCents}c`,
      );
      kpiImpact += ticketDiff;
    }
    if (
      typeof kpiCheck.dashboardGrossCents === 'number' &&
      typeof kpiCheck.financeGrossCents === 'number' &&
      Math.abs(kpiCheck.dashboardGrossCents - kpiCheck.financeGrossCents) > 1
    ) {
      kpiDiffs.push('faturamento_bruto');
      kpiEvidences.push(
        `Faturamento Dashboard=${kpiCheck.dashboardGrossCents}c vs Financeiro=${kpiCheck.financeGrossCents}c`,
      );
      kpiImpact += Math.abs(kpiCheck.dashboardGrossCents - kpiCheck.financeGrossCents);
    }
  }
  checks.push(
    makeRichCheck({
      id: 'INT-031',
      category: 'indicadores',
      title: 'Divergência de indicadores equivalentes (Dashboard vs. Financeiro)',
      description: 'Verifica se Dashboard e Financeiro utilizam o mesmo motor centralizado para ticket médio e receita.',
      ruleApplied: 'ABS(dashboardMetric - financeMetric) <= 1 cent',
      analyzedCount: kpiCheck ? 2 : 0,
      affectedIds: kpiDiffs,
      evidences: kpiEvidences,
      financialImpactCents: kpiImpact,
      badSeverity: 'warning',
      explanationOk: 'Indicadores equivalentes entre Dashboard e Financeiro estão 100% unificados.',
      explanationBad: 'Detectada divergência entre os indicadores do Dashboard e do Financeiro.',
      explanationUnverifiable: 'Comparativo cruzado de KPIs não informado para esta execução.',
      recommendation: 'Utilize exclusivamente a função centralizada computeUnifiedKpis.',
      executedAt,
      forceUnverifiable: !kpiCheck,
    }),
  );

  // INT-032: Comissão liquidada para item devolvido integralmente
  const refundedItemPayouts: Array<string | number> = [];
  for (const payout of activePayouts) {
    for (const rawKey of payout.itemIdsJson || []) {
      if (!String(rawKey).startsWith('oi:')) continue;
      const itemId = Number(String(rawKey).slice(3));
      const it = itemById.get(itemId);
      if (it && it.returnedQuantity !== undefined && it.quantity - it.returnedQuantity <= 0) {
        refundedItemPayouts.push(`${payout.code}:oi:${itemId}`);
      }
    }
  }
  checks.push(
    makeRichCheck({
      id: 'INT-032',
      category: 'comissoes',
      title: 'Comissão paga para item integralmente devolvido',
      description: 'Garante que itens estornados/devolvidos não gerem repasse ativo de comissão.',
      ruleApplied: 'payout item netQty = quantity - returnedQuantity > 0',
      analyzedCount: activePayouts.length,
      affectedIds: refundedItemPayouts,
      badSeverity: 'warning',
      explanationOk: 'Nenhum repasse ativo inclui item integralmente devolvido.',
      explanationBad: 'Foram encontrados itens devolvidos incluídos em repasses de comissão ativos.',
      explanationUnverifiable: 'Não há repasses de comissão registrados para validação.',
      recommendation: 'Estorne ou compense o valor no próximo repasse do profissional.',
      executedAt,
      forceUnverifiable: activePayouts.length === 0,
    }),
  );

  // INT-033: Venda de produto paga/parcial sem movimentação de saída de estoque
  const paidProductOrders = ds.orders.filter(
    (o) => (o.status === 'paid' || o.status === 'partial') && ds.orderItems.some((i) => i.orderId === o.id && i.itemType === 'product'),
  );
  const missingStockOut = paidProductOrders.filter((o) => {
    return !stockMovs.some((m) => m.type === 'out' && m.reason.includes(o.code));
  });
  checks.push(
    makeRichCheck({
      id: 'INT-033',
      category: 'estoque',
      title: 'Venda de produto sem baixa correspondente no estoque',
      description: 'Confere que toda venda paga/parcial com produtos possui movimentação de saída no inventário.',
      ruleApplied: "paid/partial order with product => EXISTS(stock_movements type='out' referencing order.code)",
      analyzedCount: paidProductOrders.length,
      affectedIds: missingStockOut.map((o) => o.code || o.id),
      badSeverity: 'warning',
      explanationOk: 'Todas as vendas pagas com produtos registraram baixa de estoque.',
      explanationBad: 'Existem vendas de produtos sem movimentação de saída vinculada no estoque.',
      explanationUnverifiable: 'Nenhuma venda concluída contendo produtos foi encontrada para verificação.',
      recommendation: 'Verifique os movimentos em Produtos & Estoque e realize ajuste inventarial.',
      executedAt,
      forceUnverifiable: paidProductOrders.length === 0,
    }),
  );

  // INT-034: Reposição de estoque em duplicidade ou superior à quantidade vendida
  const prodItemsWithReturns = ds.orderItems.filter(
    (i) => i.itemType === 'product' && ((i.returnedQuantity || 0) > 0 || (i.restockedQuantity || 0) > 0),
  );
  const badRestock = prodItemsWithReturns.filter(
    (i) => (i.restockedQuantity || 0) > i.quantity || (i.returnedQuantity || 0) > i.quantity,
  );
  checks.push(
    makeRichCheck({
      id: 'INT-034',
      category: 'estoque',
      title: 'Devolução/reposição de estoque superior ao vendido',
      description: 'Bloqueia reposição duplicada ou acima da quantidade original vendida no estorno.',
      ruleApplied: 'restockedQuantity <= returnedQuantity <= quantity',
      analyzedCount: prodItemsWithReturns.length,
      affectedIds: badRestock.map((i) => `item#${i.id}`),
      badSeverity: 'critical',
      explanationOk: 'Todas as devoluções e reposições respeitam a quantidade vendida originalmente.',
      explanationBad: 'Detectada reposição ou devolução superior à quantidade vendida do item.',
      explanationUnverifiable: 'Não há devoluções de produtos registradas para auditar reposição.',
      recommendation: 'Ajuste o saldo físico do produto e audite a movimentação de devolução.',
      executedAt,
      forceUnverifiable: prodItemsWithReturns.length === 0,
    }),
  );

  // INT-035: Atendimento concluído com valor > 0 sem comanda vinculada quando há uso de comandas
  const completedAppts = ds.appointments.filter((a) => a.status === 'completed' && (a.priceCentsSnapshot || 0) > 0);
  const linkedApptIds = new Set(
    ds.orders.filter((o) => o.appointmentId && o.status !== 'canceled').map((o) => o.appointmentId!),
  );
  const unlinkedCompletedPaidAppts = completedAppts.filter((a) => !linkedApptIds.has(a.id));
  checks.push(
    makeRichCheck({
      id: 'INT-035',
      category: 'agenda',
      title: 'Atendimento concluído sem comanda vinculada',
      description: 'Monitora atendimentos concluídos com valor > 0 que ainda não possuem comanda vinculada.',
      ruleApplied: "completed appointment with price > 0 => order EXISTS (ou legado rastreado)",
      analyzedCount: completedAppts.length,
      affectedIds: ds.orders.length > 0 ? unlinkedCompletedPaidAppts.map((a) => a.code || a.id) : [],
      badSeverity: 'warning',
      explanationOk: 'Todos os atendimentos concluídos possuem comanda financeira vinculada.',
      explanationBad: `${unlinkedCompletedPaidAppts.length} atendimento(s) concluído(s) sem comanda vinculada (contabilizados como legado sem duplicação).`,
      explanationUnverifiable: 'Não há atendimentos concluídos para validar vínculo com comandas.',
      recommendation: 'Mantenha autoOpenTabOnStart ativo para unificar todos os atendimentos em comandas.',
      executedAt,
      forceUnverifiable: completedAppts.length === 0,
    }),
  );

  // INT-036: Agendamento vinculado a mais de uma comanda ativa
  const apptOrderMap = new Map<number, string[]>();
  const multiOrdersPerAppt: Array<string | number> = [];
  for (const o of ds.orders) {
    if (!o.appointmentId || o.status === 'canceled') continue;
    const arr = apptOrderMap.get(o.appointmentId) || [];
    arr.push(o.code);
    apptOrderMap.set(o.appointmentId, arr);
  }
  for (const [apptId, codes] of apptOrderMap.entries()) {
    if (codes.length > 1) {
      multiOrdersPerAppt.push(`AG#${apptId}: ${codes.join(', ')}`);
    }
  }
  checks.push(
    makeRichCheck({
      id: 'INT-036',
      category: 'agenda',
      title: 'Múltiplas comandas ativas para o mesmo agendamento',
      description: 'Impede duplicidade de cobrança causada por múltiplas comandas ativas ligadas ao mesmo agendamento.',
      ruleApplied: "COUNT(orders WHERE appointmentId = X AND status != 'canceled') <= 1",
      analyzedCount: apptOrderMap.size,
      affectedIds: multiOrdersPerAppt,
      badSeverity: 'critical',
      explanationOk: 'Cada agendamento possui no máximo uma comanda ativa.',
      explanationBad: 'Detectados agendamentos vinculados a múltiplas comandas simultâneas.',
      explanationUnverifiable: 'Não há comandas vinculadas a agendamentos para validar unicidade.',
      recommendation: 'Cancele a comanda duplicada antes de prosseguir com cobranças.',
      executedAt,
      forceUnverifiable: apptOrderMap.size === 0,
    }),
  );

  // INT-037 (DEF-010): Consistência entre produtos ocultos/inativos e alertas de vitrine
  const hiddenProducts = ds.products.filter((p) => p.isActive === false || p.showOnPublic === false);
  const wrongStorefrontAlert = hiddenProducts.filter((p) => {
    const cls = classifyProductStockAlert({
      name: p.name,
      isActive: p.isActive !== false,
      showOnPublic: Boolean(p.showOnPublic),
      stockQuantity: p.stockQuantity,
      minStock: p.minStock ?? 0,
    });
    return cls.scope === 'storefront';
  });
  checks.push(
    makeRichCheck({
      id: 'INT-037',
      category: 'indicadores',
      title: 'Classificação correta de produtos ocultos/inativos vs. vitrine (DEF-010)',
      description: 'Garante que produtos com showOnPublic=false ou isActive=false nunca disparem alertas de vitrine pública.',
      ruleApplied: '!isActive OR !showOnPublic => alert.scope != storefront',
      analyzedCount: hiddenProducts.length,
      affectedIds: wrongStorefrontAlert.map((p) => `${p.name} (#${p.id})`),
      badSeverity: 'warning',
      explanationOk: 'Nenhum produto oculto ou inativo gera alerta indevido de vitrine pública.',
      explanationBad: 'Existem produtos ocultos/inativos classificados erroneamente como alerta de vitrine.',
      explanationUnverifiable: 'Todos os produtos estão ativos e visíveis na vitrine pública.',
      recommendation: 'Utilize classifyProductStockAlert para separar alertas internos de vitrine.',
      executedAt,
      forceUnverifiable: hiddenProducts.length === 0,
    }),
  );

  // INT-038: Conta a receber marcada como paga com valor baixado zero
  const paidReceivables = ds.financialEntries.filter(
    (e) => e.kind === 'receivable' && e.status === 'paid',
  );
  const zeroPaidReceivables = paidReceivables.filter((e) => e.paidAmountCents <= 0 && e.amountCents > 0);
  checks.push(
    makeRichCheck({
      id: 'INT-038',
      category: 'lancamentos',
      title: 'Conta a receber quitada com valor recebido zerado',
      description: 'Detecta títulos a receber marcados como pagos sem baixa financeira efetiva.',
      ruleApplied: "kind === 'receivable' AND status === 'paid' => paidAmountCents > 0",
      analyzedCount: paidReceivables.length,
      affectedIds: zeroPaidReceivables.map((e) => e.id),
      financialImpactCents: zeroPaidReceivables.reduce((a, e) => a + e.amountCents, 0),
      badSeverity: 'critical',
      explanationOk: 'Todas as contas a receber quitadas possuem valor recebido registrado.',
      explanationBad: 'Há contas a receber marcadas como pagas com paidAmountCents igual a zero.',
      explanationUnverifiable: 'Ainda não existem contas a receber quitadas para verificar.',
      recommendation: 'Reabra o título e registre a baixa com o valor e meio de pagamento reais.',
      executedAt,
      forceUnverifiable: paidReceivables.length === 0,
    }),
  );

  // INT-039: Lançamento automático sem referência válida ou com valor inválido
  const sysEntries = ds.financialEntries.filter((e) => e.isSystemGenerated);
  const orphanSysEntries = sysEntries.filter(
    (e) =>
      e.amountCents <= 0 ||
      (!e.orderId && !e.appointmentId && !ds.commissionPayouts.some((p) => p.financialEntryId === e.id)),
  );
  checks.push(
    makeRichCheck({
      id: 'INT-039',
      category: 'lancamentos',
      title: 'Lançamentos automáticos sem referência de origem válida',
      description: 'Verifica se todo lançamento automático aponta para comanda, agendamento ou repasse existente.',
      ruleApplied: 'isSystemGenerated => amountCents > 0 AND (orderId OR appointmentId OR payoutLink)',
      analyzedCount: sysEntries.length,
      affectedIds: orphanSysEntries.map((e) => e.id),
      badSeverity: 'warning',
      explanationOk: 'Todos os lançamentos gerados automaticamente possuem origem rastreável.',
      explanationBad: 'Existem lançamentos automáticos sem origem vinculada ou com valor zerado.',
      explanationUnverifiable: 'Nenhum lançamento automático do sistema foi gerado até o momento.',
      recommendation: 'Audite os lançamentos sem origem e cancele duplicidades se necessário.',
      executedAt,
      forceUnverifiable: sysEntries.length === 0,
    }),
  );

  // INT-040: Operações críticas financeiras sem trilha correspondente na Central de Auditoria
  const criticalTargetIds: Array<{ label: string; entityType: string; entityId: string; actions: string[] }> = [];
  for (const o of ds.orders) {
    if (o.status === 'refunded') {
      criticalTargetIds.push({
        label: `Estorno ${o.code}`,
        entityType: 'order',
        entityId: String(o.id),
        actions: ['order.refunded'],
      });
    }
  }
  for (const r of closedRegs) {
    criticalTargetIds.push({
      label: `Fechamento ${r.code}`,
      entityType: 'cash_register',
      entityId: String(r.id),
      actions: ['cash_register.closed'],
    });
  }
  const missingAudit = criticalTargetIds.filter(
    (t) =>
      !auditLogs.some(
        (l) => l.entityType === t.entityType && String(l.entityId) === t.entityId && t.actions.includes(l.action),
      ),
  );
  checks.push(
    makeRichCheck({
      id: 'INT-040',
      category: 'auditoria',
      title: 'Operações críticas sem registro na Central de Auditoria',
      description: 'Garante que estornos e fechamentos de caixa possuam registro imutável na auditoria.',
      ruleApplied: 'CRITICAL operations (refund, register close) => EXISTS(audit_logs entry)',
      analyzedCount: criticalTargetIds.length,
      affectedIds: missingAudit.map((m) => m.label),
      badSeverity: 'warning',
      explanationOk: '100% das operações críticas auditáveis possuem registro na Central de Auditoria.',
      explanationBad: 'Existem operações críticas financeiras sem trilha de auditoria correspondente.',
      explanationUnverifiable: 'Ainda não há fechamentos de caixa ou estornos realizados para auditar.',
      recommendation: 'Assegure que todas as operações críticas passem pelas rotas oficiais da API.',
      executedAt,
      forceUnverifiable: criticalTargetIds.length === 0,
    }),
  );

  const okCount = checks.filter((c) => c.severity === 'ok').length;
  const warningCount = checks.filter((c) => c.severity === 'warning').length;
  const criticalCount = checks.filter((c) => c.severity === 'critical').length;
  const unverifiableCount = checks.filter((c) => c.severity === 'unverifiable').length;
  const overallStatus: IntegrityCheckSeverity =
    criticalCount > 0 ? 'critical' : warningCount > 0 ? 'warning' : 'ok';

  return { checks, overallStatus, okCount, warningCount, criticalCount, unverifiableCount };
}

/**
 * Legacy-compatible wrapper returning the original 24 integrity checks (INT-01..INT-24).
 */
export function runAll24IntegrityChecks(ds: IntegrityDataset): {
  checks: IntegrityCheckResult[];
  overallStatus: IntegrityCheckSeverity;
  okCount: number;
  warningCount: number;
  criticalCount: number;
} {
  const full = runAll40IntegrityChecks(ds);
  const first24 = full.checks.slice(0, 24);
  const okCount = first24.filter((c) => c.severity === 'ok').length;
  const warningCount = first24.filter((c) => c.severity === 'warning').length;
  const criticalCount = first24.filter((c) => c.severity === 'critical').length;
  const overallStatus: IntegrityCheckSeverity =
    criticalCount > 0 ? 'critical' : warningCount > 0 ? 'warning' : 'ok';
  return { checks: first24, overallStatus, okCount, warningCount, criticalCount };
}
