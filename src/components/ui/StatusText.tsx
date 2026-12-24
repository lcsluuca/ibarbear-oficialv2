import { CheckCircle2, Clock3, CircleCheck, XCircle, AlertTriangle, Scissors, Wallet } from 'lucide-react';
import type { AppointmentStatus, SubscriptionStatus } from '../../types/index.ts';

export function AppointmentStatusText({
  status,
  className = '',
}: {
  status: AppointmentStatus;
  className?: string;
}) {
  if (status === 'completed') {
    return (
      <span
        className={`inline-flex items-center gap-1.5 text-xs font-medium text-[#11845B] dark:text-[#34D399] whitespace-nowrap ${className}`}
      >
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Concluído
      </span>
    );
  }
  if (status === 'in_progress') {
    return (
      <span
        className={`inline-flex items-center gap-1.5 text-xs font-medium text-[#6842FF] dark:text-[#B5A0FF] whitespace-nowrap ${className}`}
      >
        <Scissors className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Em atendimento
      </span>
    );
  }
  if (status === 'awaiting_payment') {
    return (
      <span
        className={`inline-flex items-center gap-1.5 text-xs font-medium text-[#D97706] dark:text-[#FBBF24] whitespace-nowrap ${className}`}
      >
        <Wallet className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Aguardando pagamento
      </span>
    );
  }
  if (status === 'confirmed') {
    return (
      <span
        className={`inline-flex items-center gap-1.5 text-xs font-medium text-[#5B45F6] dark:text-[#A99BFF] whitespace-nowrap ${className}`}
      >
        <CircleCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Confirmado
      </span>
    );
  }
  if (status === 'canceled') {
    return (
      <span
        className={`inline-flex items-center gap-1.5 text-xs font-medium text-[#C9363B] dark:text-[#F87171] whitespace-nowrap ${className}`}
      >
        <XCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Cancelado
      </span>
    );
  }
  if (status === 'no_show') {
    return (
      <span
        className={`inline-flex items-center gap-1.5 text-xs font-medium text-[#9A3412] dark:text-[#FB923C] whitespace-nowrap ${className}`}
      >
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Não compareceu
      </span>
    );
  }
  return (
    <span
      className={`inline-flex items-center gap-1.5 text-xs font-medium text-[#B4720A] dark:text-[#FBBF24] whitespace-nowrap ${className}`}
    >
      <Clock3 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      Pendente
    </span>
  );
}

export function SubscriptionStatusText({ status }: { status: SubscriptionStatus }) {
  switch (status) {
    case 'active':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#11845B] dark:text-[#34D399]">
          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
          Ativa
        </span>
      );
    case 'trialing':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#5B45F6] dark:text-[#A99BFF]">
          <Clock3 className="h-3.5 w-3.5" aria-hidden="true" />
          Período de teste
        </span>
      );
    case 'pending':
    case 'past_due':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#B4720A] dark:text-[#FBBF24]">
          <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
          Pendente
        </span>
      );
    case 'expired':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#C9363B] dark:text-[#F87171]">
          <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
          Vencida
        </span>
      );
    case 'canceled':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#646675] dark:text-[#9C9FB0]">
          <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
          Cancelada
        </span>
      );
  }
}
