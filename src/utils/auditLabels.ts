import type { AuditLogEntry } from '../types/index.ts';

export const AUDIT_ACTION_LABELS: Record<string, string> = {
  'order.created': 'Venda criada',
  'order.item_added': 'Item adicionado à venda',
  'order.item_removed': 'Item removido da venda',
  'order.updated': 'Venda atualizada',
  'order.payment_recorded': 'Pagamento registrado',
  'order.payment_rejected': 'Pagamento insuficiente / recusado',
  'order.discount_approved': 'Desconto excepcional autorizado',
  'order.discount_rejected': 'Desconto acima do limite recusado',
  'order.canceled': 'Venda cancelada',
  'order.refunded': 'Venda estornada / devolvida',
  'cash_register.opened': 'Caixa aberto',
  'cash_register.closed': 'Caixa fechado',
  'cash_register.movement_added': 'Movimento de caixa registrado',
  'cash_register.closed_edit_rejected': 'Alteração de caixa encerrado recusada',
  'finance.config_updated': 'Configurações financeiras atualizadas',
  'finance.entry_created': 'Lançamento financeiro criado',
  'finance.entry_paid': 'Baixa de título registrada',
  'finance.goal_created': 'Meta financeira criada',
  'finance.goal_deleted': 'Meta financeira removida',
  'finance.commission_payout_created': 'Repasse de comissão fechado',
  'finance.integrity_checked': 'Verificação de integridade executada',
  'sandbox.entered': 'Acesso ao ambiente Sandbox',
  'sandbox.exited': 'Retorno ao ambiente de produção',
  'sandbox.seeded': 'Dados de homologação gerados',
  'sandbox.reset': 'Ambiente Sandbox resetado',
  'sandbox.regression_executed': 'Regressões automatizadas no Sandbox',
  'team.member_added': 'Membro de equipe adicionado',
  'team.member_removed': 'Membro de equipe removido',
  'appointment.created': 'Agendamento criado',
  'appointment.updated': 'Agendamento atualizado',
  'appointment.anticipated_completion': 'Conclusão antecipada autorizada',
  'client.created': 'Cliente cadastrado',
  'client.updated': 'Cliente atualizado',
  'client.deleted': 'Cliente excluído',
  'client.note_added': 'Anotação adicionada ao cliente',
  'product.created': 'Produto cadastrado',
  'product.updated': 'Produto atualizado',
  'product.stock_adjusted': 'Estoque ajustado',
  'auth.permission_denied': 'Operação sem permissão recusada',
};

export function getAuditActionLabel(action: string): string {
  return AUDIT_ACTION_LABELS[action] || action;
}

export function isRejectedAuditAction(action: string): boolean {
  return action.includes('rejected') || action.includes('denied');
}

export function formatFriendlyAuditField(value: unknown, kind: 'currency' | 'text' = 'text'): string {
  if (value === null || value === undefined || value === '') {
    return 'Informação não registrada na operação original.';
  }
  if (kind === 'currency' && typeof value === 'number' && Number.isFinite(value)) {
    return `R$ ${(value / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  return String(value);
}

export interface FriendlyAuditLine {
  label: string;
  value: string;
  highlight?: 'danger' | 'success' | 'warning';
}

export function buildFriendlyAuditSummary(entry: AuditLogEntry): {
  headline: string;
  subtitle: string;
  lines: FriendlyAuditLine[];
} {
  const src = entry.afterJson || entry.detailsJson || {};
  const label = getAuditActionLabel(entry.action);
  const code = typeof src['code'] === 'string' ? src['code'] : entry.entityId ? `#${entry.entityId}` : '';
  const headline = code ? `${label} · ${code}` : label;
  const subtitle = `${entry.actorName || 'Sistema'} (${entry.actorRole || 'system'}) · ${new Date(
    entry.createdAt,
  ).toLocaleString('pt-BR')}`;

  const lines: FriendlyAuditLine[] = [];

  if (src['clientName']) lines.push({ label: 'Cliente', value: String(src['clientName']) });
  if (src['method']) lines.push({ label: 'Forma de pagamento', value: String(src['method']) });
  if (typeof src['totalCents'] === 'number') {
    lines.push({ label: 'Total da venda', value: formatFriendlyAuditField(src['totalCents'], 'currency') });
  }
  if (typeof src['subtotalCents'] === 'number') {
    lines.push({ label: 'Subtotal', value: formatFriendlyAuditField(src['subtotalCents'], 'currency') });
  }
  if (typeof src['tenderedCents'] === 'number') {
    lines.push({ label: 'Dinheiro entregue', value: formatFriendlyAuditField(src['tenderedCents'], 'currency') });
  }
  if (typeof src['appliedPaymentCents'] === 'number') {
    lines.push({ label: 'Valor aplicado', value: formatFriendlyAuditField(src['appliedPaymentCents'], 'currency') });
  } else if (typeof src['paidCents'] === 'number') {
    lines.push({ label: 'Valor registrado', value: formatFriendlyAuditField(src['paidCents'], 'currency') });
  }
  if (typeof src['changeCents'] === 'number' && src['changeCents'] > 0) {
    lines.push({ label: 'Troco', value: formatFriendlyAuditField(src['changeCents'], 'currency') });
  }
  if (typeof src['refundedCents'] === 'number' && src['refundedCents'] > 0) {
    lines.push({ label: 'Valor devolvido', value: formatFriendlyAuditField(src['refundedCents'], 'currency'), highlight: 'warning' });
  }
  if (typeof src['differenceCents'] === 'number' && src['differenceCents'] !== 0) {
    lines.push({ label: 'Diferença', value: formatFriendlyAuditField(src['differenceCents'], 'currency'), highlight: 'danger' });
  }
  if (typeof src['requestedDiscountCents'] === 'number') {
    lines.push({ label: 'Desconto solicitado', value: formatFriendlyAuditField(src['requestedDiscountCents'], 'currency'), highlight: 'warning' });
  }
  if (typeof src['maxAllowedCents'] === 'number') {
    lines.push({ label: 'Limite permitido', value: formatFriendlyAuditField(src['maxAllowedCents'], 'currency') });
  }
  if (typeof src['allowedPercent'] === 'number') {
    lines.push({ label: 'Percentual permitido', value: `${src['allowedPercent']}%` });
  }
  if (src['approverName']) {
    lines.push({ label: 'Aprovador', value: String(src['approverName']), highlight: 'success' });
  }
  if (src['status']) {
    lines.push({ label: 'Situação', value: String(src['status']), highlight: isRejectedAuditAction(entry.action) ? 'danger' : undefined });
  }
  if (entry.reason) {
    lines.push({ label: 'Motivo / Justificativa', value: entry.reason });
  }
  if (lines.length === 0) {
    lines.push({ label: 'Detalhes', value: 'Informação não registrada na operação original.' });
  }

  return { headline, subtitle, lines };
}
