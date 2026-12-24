import { useState } from 'react';
import {
  Check,
  CreditCard,
  ExternalLink,
  AlertTriangle,
  ShieldCheck,
  Clock,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api.ts';
import { getSubscriptionDaysRemaining, isSubscriptionBlocked } from '../../utils/finance.ts';
import { formatCurrencyBRL } from '../../utils/scheduling.ts';
import { sanitizeExternalHref } from '../../utils/media.ts';
import { SubscriptionStatusText } from '../ui/StatusText.tsx';
import type { WorkspacePayload } from '../../types/index.ts';

interface AssinaturaViewProps {
  workspace: WorkspacePayload;
  onRefresh: () => Promise<void>;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}

const PLAN_FEATURES = [
  'Agenda inteligente por profissional e linha do tempo',
  'Página pública exclusiva com link personalizado e QR Code',
  'Profissionais, serviços e agendamentos ilimitados',
  'Controle financeiro, comissões e relatórios PDF/Excel',
  'Catálogo de produtos e gestão de estoque',
  'Aplicativo instalável (PWA) e temas claro e escuro',
];

interface CheckoutResponse {
  configured: boolean;
  checkoutUrl?: string;
  paymentId: number;
  status: string;
  message?: string;
}

export function AssinaturaView({ workspace, onRefresh, onToast }: AssinaturaViewProps) {
  const { barbershop, payments } = workspace;
  const [loadingPlan, setLoadingPlan] = useState<'monthly' | 'annual' | null>(null);
  const [checkoutInfo, setCheckoutInfo] = useState<{
    plan: 'monthly' | 'annual';
    configured: boolean;
    checkoutUrl?: string;
    message?: string;
  } | null>(null);

  const daysLeft = getSubscriptionDaysRemaining(barbershop.subscriptionExpiresAt);
  const blocked = isSubscriptionBlocked(barbershop);
  const expiresLabel = new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  }).format(new Date(barbershop.subscriptionExpiresAt));

  const handleCheckout = async (plan: 'monthly' | 'annual') => {
    setLoadingPlan(plan);
    try {
      const res = await apiRequest<CheckoutResponse>('/api/subscription/checkout', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ plan }),
      });
      setCheckoutInfo({
        plan,
        configured: res.configured,
        checkoutUrl: res.checkoutUrl,
        message: res.message,
      });
      await onRefresh();
      if (res.configured && res.checkoutUrl) {
        onToast('success', 'Link de pagamento gerado via Mercado Pago.');
      } else {
        onToast('info', 'Solicitação registrada como pendente.');
      }
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao iniciar assinatura.');
    } finally {
      setLoadingPlan(null);
    }
  };

  const safeCheckoutHref = sanitizeExternalHref(checkoutInfo?.checkoutUrl);

  return (
    <div className="space-y-8 max-w-5xl">
      <div>
        <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#171821] dark:text-[#F3F4F8]">
          Assinatura
        </h1>
        <p className="mt-1 text-sm text-[#646675] dark:text-[#9C9FB0]">
          Gerencie seu plano e acompanhe o histórico de cobranças processadas pelo Mercado Pago.
        </p>
      </div>

      {/* Warning / Blocked banner */}
      {blocked ? (
        <div className="rounded-3xl bg-[#E5484D]/10 border border-[#E5484D]/25 p-5 flex items-start gap-3.5">
          <AlertTriangle className="h-5 w-5 text-[#C9363B] dark:text-[#F87171] shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-semibold text-[#171821] dark:text-[#F3F4F8]">
              Sua assinatura está vencida
            </p>
            <p className="mt-0.5 text-xs sm:text-sm text-[#646675] dark:text-[#9C9FB0]">
              Os módulos operacionais e novos agendamentos estão pausados até a confirmação do pagamento. Escolha um plano abaixo para reativar automaticamente.
            </p>
          </div>
        </div>
      ) : daysLeft <= 3 && !barbershop.isDemo ? (
        <div className="rounded-3xl bg-[#F5A524]/12 border border-[#F5A524]/30 p-5 flex items-start gap-3.5">
          <Clock className="h-5 w-5 text-[#B4720A] dark:text-[#FBBF24] shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-semibold text-[#171821] dark:text-[#F3F4F8]">
              Sua assinatura vencerá em {daysLeft} {daysLeft === 1 ? 'dia' : 'dias'}
            </p>
            <p className="mt-0.5 text-xs sm:text-sm text-[#646675] dark:text-[#9C9FB0]">
              Renove com antecedência para manter a página de agendamento e a agenda disponíveis sem interrupções.
            </p>
          </div>
        </div>
      ) : null}

      {/* Current Subscription Summary */}
      <section className="korte-surface rounded-3xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-6">
        <div className="space-y-1.5">
          <div className="flex items-center gap-3">
            <h2 className="font-display text-lg font-bold text-[#171821] dark:text-[#F3F4F8]">
              {barbershop.plan === 'annual'
                ? 'IBarbear Profissional · Anual'
                : barbershop.plan === 'monthly'
                  ? 'IBarbear Profissional · Mensal'
                  : 'Período de avaliação'}
            </h2>
            <SubscriptionStatusText status={barbershop.subscriptionStatus} />
          </div>
          <p className="text-sm text-[#646675] dark:text-[#9C9FB0]">
            {blocked
              ? `Venceu em ${expiresLabel}`
              : `Vigência até ${expiresLabel} (${Math.max(0, daysLeft)} ${daysLeft === 1 ? 'dia restante' : 'dias restantes'})`}
          </p>
        </div>

        <div className="inline-flex items-center gap-2 text-xs text-[#646675] dark:text-[#9C9FB0]">
          <ShieldCheck className="h-4 w-4 text-[#16A875]" />
          Liberação confirmada exclusivamente via webhook oficial
        </div>
      </section>

      {/* Pending checkout feedback */}
      {checkoutInfo && (
        <section className="rounded-3xl bg-[#5B45F6]/8 border border-[#5B45F6]/20 p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <p className="text-sm font-semibold text-[#171821] dark:text-[#F3F4F8]">
              {checkoutInfo.configured
                ? `Checkout pronto · Plano ${checkoutInfo.plan === 'annual' ? 'Anual' : 'Mensal'}`
                : 'Cobrança registrada como pendente'}
            </p>
            <p className="text-xs sm:text-sm text-[#646675] dark:text-[#9C9FB0] max-w-2xl">
              {checkoutInfo.configured
                ? 'Conclua o pagamento no ambiente seguro do Mercado Pago. Assim que aprovado, o status da barbearia será atualizado automaticamente.'
                : checkoutInfo.message ||
                  'A assinatura permanece pendente até a configuração da chave do Mercado Pago no servidor e a confirmação oficial do pagamento.'}
            </p>
          </div>
          {safeCheckoutHref && (
            <a
              href={safeCheckoutHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#5B45F6] hover:bg-[#4A34E3] text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              Pagar no Mercado Pago
              <ExternalLink className="h-4 w-4" />
            </a>
          )}
        </section>
      )}

      {/* Plans */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="korte-surface rounded-3xl p-7 flex flex-col justify-between gap-6">
          <div>
            <p className="text-sm font-semibold text-[#646675] dark:text-[#9C9FB0]">Plano Mensal</p>
            <div className="mt-3 flex items-baseline gap-1.5">
              <span className="font-display text-4xl font-extrabold tracking-tight tabular-nums text-[#171821] dark:text-[#F3F4F8]">
                R$ 89
              </span>
              <span className="text-sm text-[#646675] dark:text-[#9C9FB0]">/mês</span>
            </div>
            <p className="mt-2 text-xs text-[#646675] dark:text-[#9C9FB0]">
              Flexibilidade total com renovação mensal e cancelamento a qualquer momento.
            </p>

            <ul className="mt-6 space-y-2.5 text-sm text-[#171821] dark:text-[#F3F4F8]">
              {PLAN_FEATURES.map((feat) => (
                <li key={feat} className="flex items-start gap-2.5">
                  <Check className="h-4 w-4 text-[#16A875] mt-0.5 shrink-0" />
                  <span>{feat}</span>
                </li>
              ))}
            </ul>
          </div>

          <button
            type="button"
            disabled={loadingPlan !== null || barbershop.isDemo}
            onClick={() => void handleCheckout('monthly')}
            className="w-full py-3 rounded-xl border border-black/14 dark:border-white/15 text-sm font-semibold text-[#171821] dark:text-[#F3F4F8] hover:bg-[#F5F6F8] dark:hover:bg-[#1B1E2A] transition-colors disabled:opacity-50"
          >
            {barbershop.isDemo
              ? 'Indisponível na demonstração'
              : loadingPlan === 'monthly'
                ? 'Gerando cobrança...'
                : 'Assinar plano mensal'}
          </button>
        </div>

        <div className="rounded-3xl bg-[#171821] dark:bg-[#1B1E2A] text-white p-7 flex flex-col justify-between gap-6 border border-[#5B45F6]/40">
          <div>
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-semibold text-[#A99BFF]">Plano Anual</p>
              <span className="text-xs font-semibold text-[#34D399]">2 meses de economia</span>
            </div>
            <div className="mt-3 flex items-baseline gap-1.5">
              <span className="font-display text-4xl font-extrabold tracking-tight tabular-nums">
                R$ 74,17
              </span>
              <span className="text-sm text-white/70">/mês</span>
            </div>
            <p className="mt-2 text-xs text-white/70 tabular-nums">
              Cobrança única anual de R$ 890,00 (economia de R$ 178,00 no ano).
            </p>

            <ul className="mt-6 space-y-2.5 text-sm text-white/90">
              {PLAN_FEATURES.map((feat) => (
                <li key={feat} className="flex items-start gap-2.5">
                  <Check className="h-4 w-4 text-[#A99BFF] mt-0.5 shrink-0" />
                  <span>{feat}</span>
                </li>
              ))}
            </ul>
          </div>

          <button
            type="button"
            disabled={loadingPlan !== null || barbershop.isDemo}
            onClick={() => void handleCheckout('annual')}
            className="w-full py-3 rounded-xl bg-[#5B45F6] hover:bg-[#4A34E3] text-white text-sm font-semibold transition-colors disabled:opacity-50"
          >
            {barbershop.isDemo
              ? 'Indisponível na demonstração'
              : loadingPlan === 'annual'
                ? 'Gerando cobrança...'
                : 'Assinar plano anual'}
          </button>
        </div>
      </div>

      {/* Billing history */}
      <section className="korte-surface rounded-3xl overflow-hidden">
        <div className="px-6 py-5 border-b border-black/8 dark:border-white/8 flex items-center gap-2">
          <CreditCard className="h-4 w-4 text-[#646675] dark:text-[#9C9FB0]" />
          <h2 className="font-display text-base font-bold text-[#171821] dark:text-[#F3F4F8]">
            Histórico de cobranças
          </h2>
        </div>

        {payments.length === 0 ? (
          <div className="px-6 py-10 text-center text-sm text-[#646675] dark:text-[#9C9FB0]">
            Nenhuma cobrança registrada até o momento.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[600px]">
              <thead>
                <tr className="border-b border-black/8 dark:border-white/8 text-[11px] font-semibold uppercase tracking-wider text-[#646675] dark:text-[#9C9FB0]">
                  <th className="px-6 py-3">Data</th>
                  <th className="px-4 py-3">Plano</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Valor</th>
                  <th className="px-6 py-3 text-right">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/8 dark:divide-white/8 text-sm">
                {payments.map((p) => {
                  const link = sanitizeExternalHref(p.checkoutUrl);
                  return (
                    <tr key={p.id}>
                      <td className="px-6 py-3.5 tabular-nums text-[#646675] dark:text-[#9C9FB0]">
                        {new Intl.DateTimeFormat('pt-BR').format(new Date(p.createdAt))}
                      </td>
                      <td className="px-4 py-3.5 font-medium text-[#171821] dark:text-[#F3F4F8]">
                        {p.plan === 'annual' ? 'Anual' : 'Mensal'}
                      </td>
                      <td className="px-4 py-3.5">
                        <span
                          className={`text-xs font-semibold ${
                            p.status === 'approved'
                              ? 'text-[#11845B] dark:text-[#34D399]'
                              : p.status === 'pending'
                                ? 'text-[#B4720A] dark:text-[#FBBF24]'
                                : 'text-[#C9363B] dark:text-[#F87171]'
                          }`}
                        >
                          {p.status === 'approved'
                            ? 'Aprovado'
                            : p.status === 'pending'
                              ? 'Pendente'
                              : p.status === 'refunded'
                                ? 'Reembolsado'
                                : 'Cancelado'}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 text-right tabular-nums font-semibold text-[#171821] dark:text-[#F3F4F8]">
                        {formatCurrencyBRL(p.amountCents)}
                      </td>
                      <td className="px-6 py-3.5 text-right">
                        {p.status === 'pending' && link ? (
                          <a
                            href={link}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-xs font-semibold text-[#5B45F6] dark:text-[#A99BFF] hover:underline"
                          >
                            Continuar <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : (
                          <span className="text-xs text-[#646675] dark:text-[#9C9FB0]">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
