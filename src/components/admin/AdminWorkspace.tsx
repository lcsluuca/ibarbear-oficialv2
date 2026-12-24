import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import {
  Sparkles,
  CalendarDays,
  Users,
  Scissors,
  ShoppingBag,
  BarChart3,
  Globe,
  CreditCard,
  Search,
  Bell,
  Sun,
  Moon,
  LogOut,
  ExternalLink,
  Shield,
  Lock,
  CheckCircle2,
  CircleCheck,
  XCircle,
  Trash2,
  MessageCircle,
  CalendarClock,
  MailCheck,
  UserRound,
  AlertTriangle,
  FlaskConical,
  KeyRound,
  Laptop,
  ShieldCheck,
  RefreshCw,
} from 'lucide-react';
import { apiRequest, ApiError, setMemorySessionToken } from '../../lib/api.ts';
import {
  generateSmartInsights,
  isSubscriptionBlocked,
  type PeriodPreset,
} from '../../utils/finance.ts';
import {
  addDays,
  DEFAULT_TIMEZONE,
  evaluatePasswordStrength,
  formatCurrencyBRL,
  formatDateLongBR,
  formatPhoneBR,
  getProfessionalDisplayName,
  getTodayKeyInZone,
  minutesToTime,
  toDateKey,
  type SlotOption,
} from '../../utils/scheduling.ts';
import { isFutureAppointmentDate, PAYMENT_METHOD_LABELS, PAYMENT_METHODS } from '../../utils/erpFinance.ts';
import { buildWhatsappUrl } from '../../utils/media.ts';
import { Avatar } from '../ui/Avatar.tsx';
import { BrandLogo } from '../ui/BrandLogo.tsx';
import { Modal } from '../ui/Modal.tsx';
import { ConfirmDialog } from '../ui/ConfirmDialog.tsx';
import { AppointmentStatusText } from '../ui/StatusText.tsx';
import { PWAInstallButton } from '../ui/PWAInstallButton.tsx';
import { DashboardHoje } from './DashboardHoje.tsx';
import { AgendaView } from './AgendaView.tsx';
import { ClientesView } from './ClientesView.tsx';
import { EquipeView } from './EquipeView.tsx';
import { ServicosView } from './ServicosView.tsx';
import { ProdutosView } from './ProdutosView.tsx';
import { FinanceiroView } from './FinanceiroView.tsx';
import { MeuEspacoView } from './MeuEspacoView.tsx';
import { AssinaturaView } from './AssinaturaView.tsx';
import { CommandPalette } from './CommandPalette.tsx';
import type {
  AdminModule,
  Appointment,
  FinanceSection,
  PaymentMethod,
  ThemeMode,
  WorkspacePayload,
} from '../../types/index.ts';

interface AdminWorkspaceProps {
  workspace: WorkspacePayload;
  initialModule?: AdminModule;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onRefresh: () => Promise<void>;
  onLogout: () => Promise<void>;
  onNavigate: (to: string) => void;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}

const DOCK_ITEMS: { id: AdminModule; label: string; icon: ComponentType<{ className?: string }> }[] = [
  { id: 'hoje', label: 'Hoje', icon: Sparkles },
  { id: 'agenda', label: 'Agenda', icon: CalendarDays },
  { id: 'clientes', label: 'Clientes', icon: UserRound },
  { id: 'equipe', label: 'Equipe', icon: Users },
  { id: 'servicos', label: 'Serviços', icon: Scissors },
  { id: 'produtos', label: 'Produtos', icon: ShoppingBag },
  { id: 'financeiro', label: 'Financeiro', icon: BarChart3 },
  { id: 'espaco', label: 'Meu espaço', icon: Globe },
  { id: 'assinatura', label: 'Assinatura', icon: CreditCard },
];

const PERIOD_LABELS: Record<PeriodPreset, string> = {
  today: 'Hoje',
  '7d': '7 dias',
  '30d': '30 dias',
  month: 'Mês atual',
  custom: 'Personalizado',
};

export function AdminWorkspace({
  workspace,
  initialModule = 'hoje',
  theme,
  onToggleTheme,
  onRefresh,
  onLogout,
  onNavigate,
  onToast,
}: AdminWorkspaceProps) {
  const { user, barbershop, professionals, services, products, appointments } = workspace;
  const [activeModule, setActiveModule] = useState<AdminModule>(initialModule);
  const [financeSection, setFinanceSection] = useState<FinanceSection>('visao-geral');
  const [crmVersion, setCrmVersion] = useState(0);
  const [period, setPeriod] = useState<PeriodPreset>('7d');
  const [customStart, setCustomStart] = useState(() => addDays(toDateKey(new Date()), -6));
  const [customEnd, setCustomEnd] = useState(() => toDateKey(new Date()));

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const notifRef = useRef<HTMLDivElement>(null);
  const profileRef = useRef<HTMLDivElement>(null);

  // Email verification modal
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [verifyCode, setVerifyCode] = useState('');
  const [verifyLoading, setVerifyLoading] = useState(false);

  // Security & active sessions modal (3.2.2)
  const [securityOpen, setSecurityOpen] = useState(false);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [sessionsList, setSessionsList] = useState<
    {
      jti: string;
      kind: string;
      userAgent: string;
      ipMasked: string;
      isCurrent: boolean;
      isActive: boolean;
      revokedAt: string | null;
      revokeReason: string | null;
      lastSeenAt: string;
      expiresAt: string;
      createdAt: string;
    }[]
  >([]);
  const [revokingJti, setRevokingJti] = useState<string | null>(null);
  const [revokeAllBusy, setRevokeAllBusy] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [changePwdBusy, setChangePwdBusy] = useState(false);
  const [securityNotice, setSecurityNotice] = useState<{
    tone: 'success' | 'error';
    text: string;
  } | null>(null);

  // Appointment detail drawer
  const [selectedApptId, setSelectedApptId] = useState<number | null>(null);
  const selectedAppt = useMemo(
    () => appointments.find((a) => a.id === selectedApptId) ?? null,
    [appointments, selectedApptId],
  );
  const [apptBusy, setApptBusy] = useState(false);
  const [completeMethod, setCompleteMethod] = useState<PaymentMethod>('pix');
  const [anticipateOpen, setAnticipateOpen] = useState(false);
  const [anticipationReason, setAnticipationReason] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [rescheduleMode, setRescheduleMode] = useState(false);
  const [rescheduleDate, setRescheduleDate] = useState('');
  const [rescheduleProfId, setRescheduleProfId] = useState<number>(0);
  const [rescheduleSlots, setRescheduleSlots] = useState<SlotOption[]>([]);
  const [rescheduleStart, setRescheduleStart] = useState<number | null>(null);
  const [loadingRescheduleSlots, setLoadingRescheduleSlots] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);

  // New appointment modal
  const [newOpen, setNewOpen] = useState(false);
  const [newServiceId, setNewServiceId] = useState<number>(0);
  const [newProfId, setNewProfId] = useState<string>('any');
  const [newDate, setNewDate] = useState(() => toDateKey(new Date()));
  const [newSlots, setNewSlots] = useState<SlotOption[]>([]);
  const [newLoadingSlots, setNewLoadingSlots] = useState(false);
  const [newStart, setNewStart] = useState<number | null>(null);
  const [newClientName, setNewClientName] = useState('');
  const [newClientWhatsapp, setNewClientWhatsapp] = useState('');
  const [newNotes, setNewNotes] = useState('');
  const [newPayment, setNewPayment] = useState<PaymentMethod>('pix');
  const [newSaving, setNewSaving] = useState(false);

  const blocked = isSubscriptionBlocked(barbershop);
  const isDark = theme === 'dark';

  useEffect(() => {
    setActiveModule(initialModule);
  }, [initialModule]);

  // Global Ctrl+K / Cmd+K
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Close popovers on outside click
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) setNotifOpen(false);
      if (profileRef.current && !profileRef.current.contains(e.target as Node)) setProfileOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, []);

  const notifications = useMemo(
    () =>
      generateSmartInsights({
        barbershop,
        appointments,
        products,
        professionals,
        services,
      }),
    [barbershop, appointments, products, professionals, services],
  );

  const alertCount = useMemo(
    () => notifications.filter((n) => n.id !== 'all-clear' && n.id !== 'top-service').length,
    [notifications],
  );

  const todayInZone = useMemo(() => getTodayKeyInZone(DEFAULT_TIMEZONE), []);

  const handleRefreshAll = useCallback(async () => {
    await onRefresh();
    setCrmVersion((v) => v + 1);
  }, [onRefresh]);

  const handleCopyPublicLink = useCallback(async () => {
    const url = `${window.location.origin}/b/${barbershop.slug}`;
    try {
      await navigator.clipboard.writeText(url);
      onToast('success', 'Link público copiado.');
      try {
        await apiRequest('/api/finance/mark-link-shared', { method: 'POST', requireAuth: true });
        await onRefresh();
      } catch {
        // Non-blocking checklist update
      }
    } catch {
      onToast('error', 'Não foi possível copiar o link.');
    }
  }, [barbershop.slug, onToast, onRefresh]);

  const openAppointmentDrawer = useCallback((appt: Appointment) => {
    setSelectedApptId(appt.id);
    setCompleteMethod(appt.paymentMethod);
    setAnticipateOpen(false);
    setAnticipationReason('');
    setEditNotes(appt.notes || '');
    setRescheduleMode(false);
    setRescheduleDate(appt.date);
    setRescheduleProfId(appt.professionalId);
    setRescheduleStart(appt.startMinutes);
    setRescheduleSlots([]);
  }, []);

  const openNewAppointment = useCallback(
    (defaults?: {
      date?: string;
      professionalId?: number | null;
      clientName?: string;
      clientWhatsapp?: string;
    }) => {
      const firstSvc = services.find((s) => s.isActive);
      setNewServiceId(firstSvc?.id ?? 0);
      setNewProfId(defaults?.professionalId ? String(defaults.professionalId) : 'any');
      setNewDate(defaults?.date || toDateKey(new Date()));
      setNewStart(null);
      setNewClientName(defaults?.clientName || '');
      setNewClientWhatsapp(defaults?.clientWhatsapp || '');
      setNewNotes('');
      setNewPayment('pix');
      setNewSlots([]);
      setNewOpen(true);
    },
    [services],
  );

  // Fetch availability for New Appointment modal
  useEffect(() => {
    if (!newOpen || !newServiceId || !newDate) return;
    let active = true;
    setNewLoadingSlots(true);
    apiRequest<{ slots: SlotOption[] }>(
      `/api/appointments/availability?date=${encodeURIComponent(newDate)}&serviceId=${newServiceId}&professionalId=${encodeURIComponent(newProfId)}`,
      { requireAuth: true },
    )
      .then((res) => {
        if (!active) return;
        setNewSlots(res.slots);
        setNewStart((prev) =>
          prev !== null && res.slots.some((s) => s.startMinutes === prev) ? prev : null,
        );
      })
      .catch(() => {
        if (active) setNewSlots([]);
      })
      .finally(() => {
        if (active) setNewLoadingSlots(false);
      });
    return () => {
      active = false;
    };
  }, [newOpen, newServiceId, newDate, newProfId]);

  // Fetch availability for Reschedule
  useEffect(() => {
    if (!rescheduleMode || !selectedAppt || !rescheduleDate || !rescheduleProfId) return;
    let active = true;
    setLoadingRescheduleSlots(true);
    apiRequest<{ slots: SlotOption[] }>(
      `/api/appointments/availability?date=${encodeURIComponent(rescheduleDate)}&serviceId=${selectedAppt.serviceId}&professionalId=${rescheduleProfId}&ignoreId=${selectedAppt.id}`,
      { requireAuth: true },
    )
      .then((res) => {
        if (!active) return;
        setRescheduleSlots(res.slots);
        setRescheduleStart((prev) =>
          prev !== null && res.slots.some((s) => s.startMinutes === prev) ? prev : null,
        );
      })
      .catch(() => {
        if (active) setRescheduleSlots([]);
      })
      .finally(() => {
        if (active) setLoadingRescheduleSlots(false);
      });
    return () => {
      active = false;
    };
  }, [rescheduleMode, selectedAppt, rescheduleDate, rescheduleProfId]);

  const handlePatchAppointment = async (payload: Record<string, unknown>, message: string) => {
    if (!selectedAppt) return;
    setApptBusy(true);
    try {
      await apiRequest(`/api/appointments/${selectedAppt.id}`, {
        method: 'PATCH',
        requireAuth: true,
        body: JSON.stringify(payload),
      });
      await handleRefreshAll();
      onToast('success', message);
      setRescheduleMode(false);
      setAnticipateOpen(false);
      setAnticipationReason('');
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao atualizar agendamento.');
    } finally {
      setApptBusy(false);
    }
  };

  const handleOpenTabForAppointment = async () => {
    if (!selectedAppt) return;
    setApptBusy(true);
    try {
      await apiRequest('/api/orders', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          type: 'tab',
          appointmentId: selectedAppt.id,
          clientId: selectedAppt.clientId,
          clientName: selectedAppt.clientName,
          clientWhatsapp: selectedAppt.clientWhatsapp,
          professionalId: selectedAppt.professionalId,
        }),
      });
      await handleRefreshAll();
      setSelectedApptId(null);
      setFinanceSection('comandas');
      setActiveModule('financeiro');
      onToast('success', 'Comanda aberta e vinculada ao atendimento.');
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao abrir comanda.');
    } finally {
      setApptBusy(false);
    }
  };

  const handleQuickPatchById = useCallback(
    async (id: number, payload: Record<string, unknown>, message: string) => {
      try {
        await apiRequest(`/api/appointments/${id}`, {
          method: 'PATCH',
          requireAuth: true,
          body: JSON.stringify(payload),
        });
        await handleRefreshAll();
        onToast('success', message);
      } catch (err) {
        onToast('error', err instanceof ApiError ? err.message : 'Erro ao atualizar agendamento.');
      }
    },
    [handleRefreshAll, onToast],
  );

  const handleRescheduleDrop = useCallback(
    async (
      id: number,
      patch: { date: string; startMinutes: number; professionalId: number },
    ) => {
      try {
        await apiRequest(`/api/appointments/${id}`, {
          method: 'PATCH',
          requireAuth: true,
          body: JSON.stringify(patch),
        });
        await onRefresh();
        onToast('success', 'Horário reagendado com sucesso.');
      } catch (err) {
        onToast(
          'error',
          err instanceof ApiError ? err.message : 'Conflito de horário. Escolha outro intervalo.',
        );
      }
    },
    [onRefresh, onToast],
  );

  const handleDeleteAppointment = async () => {
    if (!selectedAppt) return;
    setApptBusy(true);
    try {
      await apiRequest(`/api/appointments/${selectedAppt.id}`, {
        method: 'DELETE',
        requireAuth: true,
      });
      await onRefresh();
      setDeleteConfirmOpen(false);
      setSelectedApptId(null);
      onToast('success', 'Agendamento removido.');
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao excluir agendamento.');
    } finally {
      setApptBusy(false);
    }
  };

  const handleCreateAppointment = async () => {
    if (!newServiceId) {
      onToast('error', 'Selecione um serviço.');
      return;
    }
    if (newStart === null) {
      onToast('error', 'Escolha um horário disponível.');
      return;
    }
    if (newClientName.trim().length < 2) {
      onToast('error', 'Informe o nome do cliente.');
      return;
    }
    if (newClientWhatsapp.replace(/\D/g, '').length < 10) {
      onToast('error', 'Informe um WhatsApp válido.');
      return;
    }
    setNewSaving(true);
    try {
      await apiRequest('/api/appointments', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          serviceId: newServiceId,
          professionalId: newProfId === 'any' ? null : Number(newProfId),
          date: newDate,
          startMinutes: newStart,
          clientName: newClientName.trim(),
          clientWhatsapp: newClientWhatsapp.trim(),
          notes: newNotes.trim(),
          paymentMethod: newPayment,
          status: 'confirmed',
        }),
      });
      await handleRefreshAll();
      setNewOpen(false);
      onToast('success', 'Agendamento registrado.');
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Não foi possível agendar.');
    } finally {
      setNewSaving(false);
    }
  };

  const handleVerifyEmail = async () => {
    if (verifyCode.trim().length < 4) {
      onToast('error', 'Informe o código de verificação.');
      return;
    }
    setVerifyLoading(true);
    try {
      await apiRequest('/api/auth/verify-email', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ code: verifyCode.trim() }),
      });
      await onRefresh();
      setVerifyOpen(false);
      setVerifyCode('');
      onToast('success', 'E-mail verificado com sucesso.');
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Código inválido.');
    } finally {
      setVerifyLoading(false);
    }
  };

  const handleResendCode = async () => {
    setVerifyLoading(true);
    try {
      const res = await apiRequest<{ ok?: boolean; message?: string }>(
        '/api/auth/resend-verification',
        {
          method: 'POST',
          requireAuth: true,
        },
      );
      onToast('info', res.message || 'Novo código enviado para seu e-mail.');
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao reenviar código.');
    } finally {
      setVerifyLoading(false);
    }
  };

  const loadSessions = useCallback(async () => {
    setSessionsLoading(true);
    try {
      const res = await apiRequest<{
        sessions: {
          jti: string;
          kind: string;
          userAgent: string;
          ipMasked: string;
          isCurrent: boolean;
          isActive: boolean;
          revokedAt: string | null;
          revokeReason: string | null;
          lastSeenAt: string;
          expiresAt: string;
          createdAt: string;
        }[];
      }>('/api/auth/sessions', { requireAuth: true });
      setSessionsList(res.sessions);
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao carregar sessões.');
    } finally {
      setSessionsLoading(false);
    }
  }, [onToast]);

  const handleRevokeSession = async (jti: string) => {
    setRevokingJti(jti);
    setSecurityNotice(null);
    try {
      const res = await apiRequest<{ ok: boolean; revokedCurrent?: boolean }>(
        `/api/auth/sessions/${encodeURIComponent(jti)}`,
        {
          method: 'DELETE',
          requireAuth: true,
        },
      );
      if (res.revokedCurrent) {
        setSecurityOpen(false);
        await onLogout();
        return;
      }
      await loadSessions();
      onToast('success', 'Sessão encerrada.');
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Não foi possível encerrar a sessão.');
    } finally {
      setRevokingJti(null);
    }
  };

  const handleRevokeAllSessions = async (keepCurrent: boolean) => {
    setRevokeAllBusy(true);
    setSecurityNotice(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        revokedCount: number;
        loggedOutCurrent?: boolean;
        token?: string;
      }>('/api/auth/sessions/revoke-all', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ keepCurrent }),
      });
      if (res.token) {
        setMemorySessionToken(res.token);
      }
      if (res.loggedOutCurrent) {
        setSecurityOpen(false);
        await onLogout();
        return;
      }
      await loadSessions();
      setSecurityNotice({
        tone: 'success',
        text: 'Todas as outras sessões foram encerradas com sucesso.',
      });
      onToast('success', 'Demais sessões encerradas.');
    } catch (err) {
      setSecurityNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Erro ao encerrar sessões.',
      });
    } finally {
      setRevokeAllBusy(false);
    }
  };

  const handleChangePassword = async () => {
    setSecurityNotice(null);
    if (!currentPassword) {
      setSecurityNotice({ tone: 'error', text: 'Informe sua senha atual.' });
      return;
    }
    if (!evaluatePasswordStrength(newPassword).valid) {
      setSecurityNotice({
        tone: 'error',
        text: 'A nova senha precisa de ao menos 8 caracteres, maiúscula, minúscula e número.',
      });
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setSecurityNotice({ tone: 'error', text: 'As novas senhas não conferem.' });
      return;
    }
    setChangePwdBusy(true);
    try {
      const res = await apiRequest<{ ok: boolean; token?: string; message?: string }>(
        '/api/auth/change-password',
        {
          method: 'POST',
          requireAuth: true,
          body: JSON.stringify({ currentPassword, newPassword }),
        },
      );
      if (res.token) {
        setMemorySessionToken(res.token);
      }
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      await loadSessions();
      setSecurityNotice({
        tone: 'success',
        text: res.message || 'Senha atualizada e outras sessões encerradas.',
      });
      onToast('success', 'Senha alterada com segurança.');
    } catch (err) {
      setSecurityNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Não foi possível alterar a senha.',
      });
    } finally {
      setChangePwdBusy(false);
    }
  };

  const activeServices = services.filter((s) => s.isActive);
  const activeProfs = professionals.filter((p) => p.isActive);

  return (
    <div className="min-h-dvh flex flex-col bg-[#FAFAF8] dark:bg-[#0E0E11] text-[#141416] dark:text-[#F5F5F7]">
      {/* Top Bar — clean, single-row, no permanent sidebar */}
      <header className="sticky top-0 z-40 bg-[#FAFAF8]/88 dark:bg-[#0E0E11]/88 backdrop-blur-xl border-b border-[#141416]/8 dark:border-white/8">
        <div className="max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-3">
          {/* Left: Barbershop identity */}
          <button
            type="button"
            onClick={() => setActiveModule('hoje')}
            className="flex items-center gap-3 min-w-0 text-left group"
          >
            {barbershop.logoUrl ? (
              <Avatar src={barbershop.logoUrl} name={barbershop.name} size="sm" rounded="xl" />
            ) : (
              <BrandLogo size="sm" showWordmark={false} accent={barbershop.accentColor} />
            )}
            <div className="min-w-0">
              <p className="font-display text-sm font-bold text-[#171821] dark:text-[#F3F4F8] truncate">
                {barbershop.isSandbox
                  ? `${barbershop.name.replace(/\s*\(Sandbox\)$/i, '')} — Homologação`
                  : barbershop.name}
              </p>
              <p className="text-[11px] text-[#646675] dark:text-[#9C9FB0] truncate">
                {barbershop.isSandbox
                  ? 'Ambiente Sandbox Isolado'
                  : barbershop.isDemo
                    ? 'Demonstração · Studio Navalha'
                    : `/b/${barbershop.slug}`}
              </p>
            </div>
          </button>

          {/* Center: Global Search (Ctrl+K) */}
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            aria-label="Abrir pesquisa rápida"
            className="hidden md:flex items-center justify-between gap-4 w-full max-w-sm px-3.5 py-2 rounded-xl bg-white dark:bg-[#14161F] border border-black/10 dark:border-white/10 text-xs text-[#646675] dark:text-[#9C9FB0] hover:border-black/20 dark:hover:border-white/20 transition-colors"
          >
            <span className="inline-flex items-center gap-2 truncate">
              <Search className="h-3.5 w-3.5 shrink-0" />
              Buscar módulo ou ação...
            </span>
            <kbd className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#ECEEF2] dark:bg-[#1B1E2A] text-[#646675] dark:text-[#9C9FB0] shrink-0">
              Ctrl K
            </kbd>
          </button>

          {/* Right: Period, Notifications, Theme, Profile */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              aria-label="Pesquisar"
              className="md:hidden h-9 w-9 inline-flex items-center justify-center rounded-xl text-[#646675] hover:text-[#171821] dark:text-[#9C9FB0] dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
            >
              <Search className="h-4 w-4" />
            </button>

            <select
              value={period}
              onChange={(e) => setPeriod(e.target.value as PeriodPreset)}
              aria-label="Período de análise"
              className="hidden sm:block korte-input rounded-xl px-3 py-1.5 text-xs font-medium cursor-pointer"
            >
              {(Object.keys(PERIOD_LABELS) as PeriodPreset[]).map((p) => (
                <option key={p} value={p}>
                  {PERIOD_LABELS[p]}
                </option>
              ))}
            </select>

            {/* Notifications popover */}
            <div className="relative" ref={notifRef}>
              <button
                type="button"
                onClick={() => setNotifOpen((v) => !v)}
                aria-label="Central de notificações"
                aria-expanded={notifOpen}
                className="relative h-9 w-9 inline-flex items-center justify-center rounded-xl text-[#646675] hover:text-[#171821] dark:text-[#9C9FB0] dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
              >
                <Bell className="h-4 w-4" />
                {alertCount > 0 && (
                  <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-[#6842FF]" />
                )}
              </button>

              {notifOpen && (
                <div className="absolute right-0 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-2xl bg-white dark:bg-[#14161F] border border-black/10 dark:border-white/12 shadow-xl overflow-hidden z-50">
                  <div className="px-4 py-3 border-b border-black/8 dark:border-white/8 flex items-center justify-between">
                    <span className="text-xs font-semibold text-[#171821] dark:text-[#F3F4F8]">
                      Central de avisos
                    </span>
                    <span className="text-[11px] text-[#646675] dark:text-[#9C9FB0] tabular-nums">
                      {notifications.length}
                    </span>
                  </div>
                  <div className="divide-y divide-black/8 dark:divide-white/8 max-h-80 overflow-y-auto">
                    {notifications.map((n) => (
                      <div key={n.id} className="p-4 space-y-1">
                        <p className="text-xs font-semibold text-[#171821] dark:text-[#F3F4F8]">
                          {n.title}
                        </p>
                        <p className="text-xs text-[#646675] dark:text-[#9C9FB0] leading-relaxed">
                          {n.detail}
                        </p>
                        {n.actionModule && n.actionLabel && (
                          <button
                            type="button"
                            onClick={() => {
                              setNotifOpen(false);
                              setActiveModule(n.actionModule!);
                            }}
                            className="mt-1 inline-block text-xs font-semibold text-[#5B45F6] dark:text-[#A99BFF] hover:underline"
                          >
                            {n.actionLabel}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={onToggleTheme}
              aria-label={isDark ? 'Ativar tema claro' : 'Ativar tema escuro'}
              className="h-9 w-9 inline-flex items-center justify-center rounded-xl text-[#646675] hover:text-[#171821] dark:text-[#9C9FB0] dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
            >
              {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>

            {/* Profile dropdown */}
            <div className="relative" ref={profileRef}>
              <button
                type="button"
                onClick={() => setProfileOpen((v) => !v)}
                aria-label="Menu do perfil"
                aria-expanded={profileOpen}
                className="inline-flex items-center gap-2 rounded-xl p-1 hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
              >
                <Avatar src={user.avatarUrl} name={user.name} size="xs" />
              </button>

              {profileOpen && (
                <div className="absolute right-0 mt-2 w-64 rounded-2xl bg-white dark:bg-[#14161F] border border-black/10 dark:border-white/12 shadow-xl overflow-hidden z-50">
                  <div className="px-4 py-3 border-b border-black/8 dark:border-white/8">
                    <p className="text-sm font-semibold text-[#171821] dark:text-[#F3F4F8] truncate">
                      {user.name}
                    </p>
                    <p className="text-xs text-[#646675] dark:text-[#9C9FB0] truncate">
                      {user.email}
                    </p>
                    <p className="mt-1 font-mono text-[10px] uppercase tracking-wider text-[#6842FF] dark:text-[#B5A0FF]">
                      iBarbear Studio 4.0.0-beta.1
                    </p>
                  </div>
                  <div className="p-1.5 space-y-0.5 text-sm">
                    <button
                      type="button"
                      onClick={() => {
                        setProfileOpen(false);
                        onNavigate(`/b/${barbershop.slug}`);
                      }}
                      className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-left text-[#171821] dark:text-[#F3F4F8] hover:bg-[#F5F6F8] dark:hover:bg-[#1B1E2A] transition-colors"
                    >
                      <ExternalLink className="h-4 w-4 text-[#646675]" />
                      Ver página pública
                    </button>
                    {!barbershop.isDemo && (
                      <button
                        type="button"
                        onClick={() => {
                          setProfileOpen(false);
                          setSecurityNotice(null);
                          setSecurityOpen(true);
                          void loadSessions();
                        }}
                        className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-left text-[#171821] dark:text-[#F3F4F8] hover:bg-[#F5F6F8] dark:hover:bg-[#1B1E2A] transition-colors"
                      >
                        <ShieldCheck className="h-4 w-4 text-[#646675]" />
                        Segurança e sessões
                      </button>
                    )}
                    {!user.emailVerified && !barbershop.isDemo && (
                      <button
                        type="button"
                        onClick={() => {
                          setProfileOpen(false);
                          setVerifyOpen(true);
                        }}
                        className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-left text-[#B4720A] dark:text-[#FBBF24] hover:bg-[#F5F6F8] dark:hover:bg-[#1B1E2A] transition-colors"
                      >
                        <MailCheck className="h-4 w-4" />
                        Verificar e-mail
                      </button>
                    )}
                    {user.role === 'superadmin' && (
                      <button
                        type="button"
                        onClick={() => {
                          setProfileOpen(false);
                          onNavigate('/admin');
                        }}
                        className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-left text-[#171821] dark:text-[#F3F4F8] hover:bg-[#F5F6F8] dark:hover:bg-[#1B1E2A] transition-colors"
                      >
                        <Shield className="h-4 w-4 text-[#646675]" />
                        Console superadmin
                      </button>
                    )}
                    <div className="px-1 py-1">
                      <PWAInstallButton className="w-full justify-start" />
                    </div>
                    <div className="my-1 border-t border-black/8 dark:border-white/8" />
                    <button
                      type="button"
                      onClick={() => {
                        setProfileOpen(false);
                        void onLogout();
                      }}
                      className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-left text-[#C9363B] dark:text-[#F87171] hover:bg-[#E5484D]/8 transition-colors"
                    >
                      <LogOut className="h-4 w-4" />
                      {barbershop.isDemo ? 'Sair da demonstração' : 'Sair da conta'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* Main Content Area — generous bottom padding so floating Dock never covers content */}
      <main className="flex-1 w-full max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 pt-6 sm:pt-8 pb-28 sm:pb-32">
        {/* Persistent Sandbox Isolation Banner (iBarbear Studio 3.2.2) */}
        {barbershop.isSandbox && (
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-[#F5A524]/18 border border-[#F5A524]/45 text-xs sm:text-sm">
            <span className="inline-flex items-center gap-2 font-semibold text-[#7A4B00] dark:text-[#FCD34D]">
              <FlaskConical className="h-4 w-4 shrink-0" />
              Você está em um ambiente de homologação. Todas as operações financeiras são simuladas. Cobranças e comunicações reais estão bloqueadas.
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setFinanceSection('sandbox');
                  setActiveModule('financeiro');
                }}
                className="px-3 py-1 rounded-lg bg-[#7A4B00]/10 hover:bg-[#7A4B00]/20 text-[#7A4B00] dark:text-[#FCD34D] text-xs font-semibold cursor-pointer"
              >
                Gerenciar Sandbox
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const res = await apiRequest<{ token: string }>('/api/sandbox/exit', {
                      method: 'POST',
                      requireAuth: true,
                    });
                    setMemorySessionToken(res.token);
                    await onRefresh();
                    onToast('info', 'Voltou ao ambiente de produção.');
                  } catch {
                    onToast('error', 'Erro ao sair do Sandbox.');
                  }
                }}
                className="px-3 py-1 rounded-lg bg-[#141416] text-white text-xs font-semibold hover:opacity-90 cursor-pointer"
              >
                Voltar à produção
              </button>
            </div>
          </div>
        )}

        {/* Email verification subtle notice */}
        {!user.emailVerified && !barbershop.isDemo && (
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-[#F5A524]/10 border border-[#F5A524]/25 text-xs sm:text-sm">
            <span className="inline-flex items-center gap-2 text-[#171821] dark:text-[#F3F4F8]">
              <MailCheck className="h-4 w-4 text-[#B4720A] dark:text-[#FBBF24] shrink-0" />
              Confirme seu e-mail para proteger o acesso da barbearia.
            </span>
            <button
              type="button"
              onClick={() => setVerifyOpen(true)}
              className="font-semibold text-[#5B45F6] dark:text-[#A99BFF] hover:underline whitespace-nowrap"
            >
              Inserir código
            </button>
          </div>
        )}

        {/* Custom period inputs when Financeiro is active and custom is selected */}
        {period === 'custom' && activeModule === 'financeiro' && (
          <div className="mb-6 flex flex-wrap items-center gap-3 text-xs text-[#646675] dark:text-[#9C9FB0]">
            <span>Intervalo personalizado:</span>
            <input
              type="date"
              aria-label="Data inicial"
              value={customStart}
              onChange={(e) => setCustomStart(e.target.value)}
              className="korte-input rounded-lg px-2.5 py-1.5 text-xs"
            />
            <span>até</span>
            <input
              type="date"
              aria-label="Data final"
              value={customEnd}
              onChange={(e) => setCustomEnd(e.target.value)}
              className="korte-input rounded-lg px-2.5 py-1.5 text-xs"
            />
          </div>
        )}

        {blocked && activeModule !== 'assinatura' ? (
          <section className="max-w-lg mx-auto my-16 korte-surface rounded-3xl p-8 text-center space-y-4">
            <div className="mx-auto h-12 w-12 rounded-2xl bg-[#E5484D]/12 text-[#E5484D] flex items-center justify-center">
              <Lock className="h-5 w-5" />
            </div>
            <h1 className="font-display text-xl font-bold text-[#171821] dark:text-[#F3F4F8]">
              Assinatura expirada
            </h1>
            <p className="text-sm text-[#646675] dark:text-[#9C9FB0] leading-relaxed">
              Para continuar gerenciando agenda, equipe e relatórios, regularize o plano na seção de Assinatura.
            </p>
            <button
              type="button"
              onClick={() => setActiveModule('assinatura')}
              className="mt-2 inline-flex items-center justify-center px-5 py-2.5 rounded-xl bg-[#5B45F6] hover:bg-[#4A34E3] text-white text-sm font-semibold transition-colors"
            >
              Ir para assinatura
            </button>
          </section>
        ) : activeModule === 'hoje' ? (
          <DashboardHoje
            workspace={workspace}
            period={period}
            onChangePeriod={setPeriod}
            customStart={customStart}
            customEnd={customEnd}
            onChangeCustomStart={setCustomStart}
            onChangeCustomEnd={setCustomEnd}
            onSelectAppointment={openAppointmentDrawer}
            onQuickPatchAppointment={handleQuickPatchById}
            onNewAppointment={() => openNewAppointment()}
            onNavigateModule={setActiveModule}
            onNavigateFinanceSection={(sec) => {
              setFinanceSection(sec);
              setActiveModule('financeiro');
            }}
            onCopyPublicLink={() => void handleCopyPublicLink()}
            isDark={isDark}
          />
        ) : activeModule === 'agenda' ? (
          <AgendaView
            workspace={workspace}
            onSelectAppointment={openAppointmentDrawer}
            onRescheduleAppointment={handleRescheduleDrop}
            onNewAppointment={openNewAppointment}
          />
        ) : activeModule === 'clientes' ? (
          <ClientesView
            workspace={workspace}
            crmVersion={crmVersion}
            onRefresh={handleRefreshAll}
            onNewAppointmentForClient={(client) =>
              openNewAppointment({
                clientName: client.name,
                clientWhatsapp: client.whatsapp,
              })
            }
            onToast={onToast}
          />
        ) : activeModule === 'equipe' ? (
          <EquipeView workspace={workspace} onRefresh={handleRefreshAll} onToast={onToast} />
        ) : activeModule === 'servicos' ? (
          <ServicosView workspace={workspace} onRefresh={handleRefreshAll} onToast={onToast} />
        ) : activeModule === 'produtos' ? (
          <ProdutosView workspace={workspace} onRefresh={handleRefreshAll} onToast={onToast} />
        ) : activeModule === 'financeiro' ? (
          <FinanceiroView
            workspace={workspace}
            period={period}
            customStart={customStart}
            customEnd={customEnd}
            isDark={isDark}
            initialSection={financeSection}
            onRefresh={handleRefreshAll}
            onSelectAppointment={openAppointmentDrawer}
            onToast={onToast}
          />
        ) : activeModule === 'espaco' ? (
          <MeuEspacoView
            workspace={workspace}
            onRefresh={handleRefreshAll}
            onNavigate={onNavigate}
            onToast={onToast}
          />
        ) : (
          <AssinaturaView workspace={workspace} onRefresh={handleRefreshAll} onToast={onToast} />
        )}
      </main>

      {/* Floating Bottom Dock — replaces permanent sidebar */}
      <nav
        aria-label="Navegação principal do painel"
        className="fixed bottom-3 sm:bottom-5 inset-x-0 z-40 flex justify-center px-3 pointer-events-none"
      >
        <div className="pointer-events-auto korte-float rounded-2xl px-1.5 py-1.5 flex items-center gap-0.5 sm:gap-1 max-w-full overflow-x-auto no-scrollbar">
          {DOCK_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeModule === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveModule(item.id)}
                aria-current={active ? 'page' : undefined}
                aria-label={item.label}
                className={`inline-flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-2 px-2.5 sm:px-3.5 py-1.5 sm:py-2 rounded-xl transition-colors shrink-0 whitespace-nowrap ${
                  active
                    ? 'bg-[#6842FF] text-white'
                    : 'text-[#5F5F68] dark:text-[#A0A0AA] hover:text-[#141416] dark:hover:text-white hover:bg-[#141416]/5 dark:hover:bg-white/6'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="text-[10px] sm:text-xs font-medium">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Command Palette */}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onNavigateModule={setActiveModule}
        onNewAppointment={() => openNewAppointment()}
        onCopyPublicLink={() => void handleCopyPublicLink()}
        onOpenPublicPage={() => onNavigate(`/b/${barbershop.slug}`)}
        theme={theme}
        onToggleTheme={onToggleTheme}
      />

      {/* Appointment Detail Drawer */}
      <Modal
        open={Boolean(selectedAppt)}
        onClose={() => setSelectedApptId(null)}
        variant="drawer"
        title={selectedAppt ? selectedAppt.serviceNameSnapshot : ''}
        description={
          selectedAppt
            ? `Código ${selectedAppt.code} · ${formatDateLongBR(selectedAppt.date)} às ${minutesToTime(selectedAppt.startMinutes)}`
            : undefined
        }
      >
        {selectedAppt && (
          <div className="space-y-6">
            <div className="flex items-center justify-between">
              <AppointmentStatusText status={selectedAppt.status} />
              <span className="font-display text-2xl font-bold tabular-nums text-[#171821] dark:text-[#F3F4F8]">
                {formatCurrencyBRL(selectedAppt.priceCentsSnapshot)}
              </span>
            </div>

            <div className="divide-y divide-black/8 dark:divide-white/8 text-sm">
              <div className="py-3 flex items-center justify-between gap-4">
                <span className="text-[#646675] dark:text-[#9C9FB0]">Cliente</span>
                <span className="font-medium text-[#171821] dark:text-[#F3F4F8] text-right">
                  {selectedAppt.clientName}
                </span>
              </div>
              <div className="py-3 flex items-center justify-between gap-4">
                <span className="text-[#646675] dark:text-[#9C9FB0]">WhatsApp</span>
                <a
                  href={buildWhatsappUrl(
                    selectedAppt.clientWhatsapp,
                    `Olá ${selectedAppt.clientName}, confirmando seu horário de ${selectedAppt.serviceNameSnapshot} em ${formatDateLongBR(selectedAppt.date)} às ${minutesToTime(selectedAppt.startMinutes)} na ${barbershop.name}.`,
                  )}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 font-medium text-[#11845B] dark:text-[#34D399] hover:underline tabular-nums"
                >
                  <MessageCircle className="h-3.5 w-3.5" />
                  {formatPhoneBR(selectedAppt.clientWhatsapp)}
                </a>
              </div>
              <div className="py-3 flex items-center justify-between gap-4">
                <span className="text-[#646675] dark:text-[#9C9FB0]">Profissional</span>
                <span className="inline-flex items-center gap-2 font-medium text-[#171821] dark:text-[#F3F4F8]">
                  <Avatar
                    src={selectedAppt.professionalPhoto}
                    name={selectedAppt.professionalName || 'Profissional'}
                    size="xs"
                  />
                  {selectedAppt.professionalName || 'Profissional'}
                </span>
              </div>
              <div className="py-3 flex items-center justify-between gap-4">
                <span className="text-[#646675] dark:text-[#9C9FB0]">Duração</span>
                <span className="tabular-nums text-[#171821] dark:text-[#F3F4F8]">
                  {selectedAppt.durationMinutesSnapshot} min
                </span>
              </div>
              {(() => {
                const linkedClient = selectedAppt.clientId
                  ? (workspace.clients || []).find((c) => c.id === selectedAppt.clientId)
                  : undefined;
                if (!linkedClient?.preferences) return null;
                return (
                  <div className="py-3 space-y-1">
                    <span className="text-xs font-semibold text-[#6842FF] dark:text-[#B5A0FF]">
                      Preferências do cliente
                    </span>
                    <p className="text-xs text-[#171821] dark:text-[#F3F4F8] leading-relaxed">
                      {linkedClient.preferences}
                    </p>
                  </div>
                );
              })()}
            </div>

            {/* Quick status actions — 7-stage lifecycle + DEF-001 guard */}
            {selectedAppt.status !== 'completed' &&
              selectedAppt.status !== 'canceled' &&
              selectedAppt.status !== 'no_show' && (() => {
                const isFuture = isFutureAppointmentDate(selectedAppt.date, todayInZone);
                return (
                  <div className="space-y-3 pt-2">
                    <div className="grid grid-cols-2 gap-2">
                      {selectedAppt.status === 'pending' && (
                        <button
                          type="button"
                          disabled={apptBusy}
                          onClick={() =>
                            void handlePatchAppointment(
                              { status: 'confirmed' },
                              'Agendamento confirmado.',
                            )
                          }
                          className="inline-flex items-center justify-center gap-1.5 py-2.5 rounded-xl bg-[#5B45F6] hover:bg-[#4A34E3] text-white text-xs font-semibold transition-colors disabled:opacity-60 cursor-pointer"
                        >
                          <CircleCheck className="h-3.5 w-3.5" />
                          Confirmar
                        </button>
                      )}
                      {(selectedAppt.status === 'pending' || selectedAppt.status === 'confirmed') && (
                        <button
                          type="button"
                          disabled={apptBusy}
                          onClick={() =>
                            void handlePatchAppointment(
                              { status: 'in_progress' },
                              'Atendimento iniciado. Comanda aberta automaticamente.',
                            )
                          }
                          className="inline-flex items-center justify-center gap-1.5 py-2.5 rounded-xl bg-[#6842FF] hover:bg-[#5732EB] text-white text-xs font-semibold transition-colors disabled:opacity-60 cursor-pointer"
                        >
                          Iniciar atendimento
                        </button>
                      )}
                      {selectedAppt.status === 'in_progress' && (
                        <button
                          type="button"
                          disabled={apptBusy}
                          onClick={() =>
                            void handlePatchAppointment(
                              { status: 'awaiting_payment' },
                              'Status atualizado para aguardando pagamento.',
                            )
                          }
                          className="inline-flex items-center justify-center gap-1.5 py-2.5 rounded-xl bg-[#D97706] hover:bg-[#B45309] text-white text-xs font-semibold transition-colors disabled:opacity-60 cursor-pointer"
                        >
                          Aguardar pagamento
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={apptBusy}
                        onClick={() => void handleOpenTabForAppointment()}
                        className="inline-flex items-center justify-center gap-1.5 py-2.5 rounded-xl border border-[#6842FF]/35 text-[#6842FF] dark:text-[#B5A0FF] hover:bg-[#6842FF]/10 text-xs font-semibold transition-colors disabled:opacity-60 cursor-pointer"
                      >
                        Abrir comanda
                      </button>
                    </div>

                    {isFuture ? (
                      <div className="p-3.5 rounded-2xl bg-[#F5A524]/10 border border-[#F5A524]/30 space-y-2.5">
                        <p className="text-xs font-semibold text-[#92400E] dark:text-[#FCD34D]">
                          Atendimento agendado para data futura ({selectedAppt.date})
                        </p>
                        <p className="text-[11px] text-[#5F5F68] dark:text-[#A0A0AA]">
                          A conclusão convencional é bloqueada para evitar baixa antecipada. Caso o cliente tenha comparecido antes da data, registre a antecipação autorizada com justificativa.
                        </p>
                        {!anticipateOpen ? (
                          <button
                            type="button"
                            onClick={() => setAnticipateOpen(true)}
                            className="w-full py-2 rounded-xl bg-[#141416] dark:bg-white text-white dark:text-[#141416] text-xs font-semibold cursor-pointer"
                          >
                            Antecipar e concluir com justificativa
                          </button>
                        ) : (
                          <div className="space-y-2">
                            <select
                              value={completeMethod}
                              onChange={(e) => setCompleteMethod(e.target.value as PaymentMethod)}
                              aria-label="Forma de pagamento da antecipação"
                              className="korte-input w-full rounded-xl px-3 py-2 text-xs"
                            >
                              {PAYMENT_METHODS.map((m) => (
                                <option key={m} value={m}>
                                  {PAYMENT_METHOD_LABELS[m]}
                                </option>
                              ))}
                            </select>
                            <textarea
                              rows={2}
                              value={anticipationReason}
                              onChange={(e) => setAnticipationReason(e.target.value)}
                              placeholder="Motivo obrigatório da conclusão antecipada (mín. 5 caracteres)..."
                              className="korte-input w-full rounded-xl px-3 py-2 text-xs resize-none"
                            />
                            <div className="flex gap-2">
                              <button
                                type="button"
                                onClick={() => setAnticipateOpen(false)}
                                className="flex-1 py-2 rounded-xl border border-black/12 dark:border-white/15 text-xs font-semibold cursor-pointer"
                              >
                                Cancelar
                              </button>
                              <button
                                type="button"
                                disabled={apptBusy || anticipationReason.trim().length < 5}
                                onClick={() =>
                                  void handlePatchAppointment(
                                    {
                                      status: 'completed',
                                      paymentMethod: completeMethod,
                                      anticipate: true,
                                      anticipationReason: anticipationReason.trim(),
                                    },
                                    'Atendimento antecipado e concluído com auditoria.',
                                  )
                                }
                                className="flex-1 py-2 rounded-xl bg-[#16A875] hover:bg-[#129164] text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
                              >
                                Confirmar antecipação
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        <select
                          value={completeMethod}
                          onChange={(e) => setCompleteMethod(e.target.value as PaymentMethod)}
                          aria-label="Forma de pagamento para conclusão"
                          className="korte-input rounded-xl px-3 py-2.5 text-sm"
                        >
                          {PAYMENT_METHODS.map((m) => (
                            <option key={m} value={m}>
                              {PAYMENT_METHOD_LABELS[m]}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={apptBusy}
                          onClick={() =>
                            void handlePatchAppointment(
                              { status: 'completed', paymentMethod: completeMethod },
                              'Atendimento concluído.',
                            )
                          }
                          className="flex-1 inline-flex items-center justify-center gap-2 py-2.5 rounded-xl bg-[#16A875] hover:bg-[#129164] text-white text-sm font-semibold transition-colors disabled:opacity-60 cursor-pointer"
                        >
                          <CheckCircle2 className="h-4 w-4" />
                          Concluir
                        </button>
                      </div>
                    )}

                    <div className="grid grid-cols-3 gap-2">
                      <button
                        type="button"
                        onClick={() => setRescheduleMode((v) => !v)}
                        className="inline-flex items-center justify-center gap-1 py-2.5 rounded-xl border border-black/12 dark:border-white/15 text-xs font-semibold text-[#171821] dark:text-[#F3F4F8] hover:bg-[#F5F6F8] dark:hover:bg-[#1B1E2A] cursor-pointer"
                      >
                        <CalendarClock className="h-3.5 w-3.5" />
                        Reagendar
                      </button>
                      <button
                        type="button"
                        disabled={apptBusy}
                        onClick={() =>
                          void handlePatchAppointment(
                            { status: 'no_show' },
                            'Atendimento marcado como não compareceu.',
                          )
                        }
                        className="inline-flex items-center justify-center gap-1 py-2.5 rounded-xl border border-[#F5A524]/40 text-xs font-semibold text-[#9A3412] dark:text-[#FB923C] hover:bg-[#F5A524]/10 cursor-pointer"
                      >
                        <AlertTriangle className="h-3.5 w-3.5" />
                        Não compareceu
                      </button>
                      <button
                        type="button"
                        disabled={apptBusy}
                        onClick={() =>
                          void handlePatchAppointment({ status: 'canceled' }, 'Agendamento cancelado.')
                        }
                        className="inline-flex items-center justify-center gap-1 py-2.5 rounded-xl border border-[#E5484D]/30 text-xs font-semibold text-[#C9363B] dark:text-[#F87171] hover:bg-[#E5484D]/8 cursor-pointer"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        Cancelar
                      </button>
                    </div>
                  </div>
                );
              })()}

            {/* Reschedule inline panel */}
            {rescheduleMode && (
              <div className="p-4 rounded-2xl bg-[#F5F6F8] dark:bg-[#0D0E14] space-y-3">
                <p className="text-xs font-semibold text-[#171821] dark:text-[#F3F4F8]">
                  Escolher novo horário
                </p>
                <div className="grid grid-cols-2 gap-2.5">
                  <input
                    type="date"
                    aria-label="Nova data"
                    value={rescheduleDate}
                    onChange={(e) => setRescheduleDate(e.target.value)}
                    className="korte-input rounded-xl px-3 py-2 text-xs"
                  />
                  <select
                    value={rescheduleProfId}
                    aria-label="Novo profissional"
                    onChange={(e) => setRescheduleProfId(Number(e.target.value))}
                    className="korte-input rounded-xl px-3 py-2 text-xs"
                  >
                    {activeProfs.map((p) => (
                      <option key={p.id} value={p.id}>
                        {getProfessionalDisplayName(p)}
                      </option>
                    ))}
                  </select>
                </div>
                {loadingRescheduleSlots ? (
                  <p className="text-xs text-[#646675]">Consultando horários...</p>
                ) : rescheduleSlots.length === 0 ? (
                  <p className="text-xs text-[#646675]">Sem horários livres nesta data.</p>
                ) : (
                  <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto">
                    {rescheduleSlots.map((slot) => (
                      <button
                        key={slot.startMinutes}
                        type="button"
                        onClick={() => setRescheduleStart(slot.startMinutes)}
                        className={`px-2.5 py-1.5 rounded-lg text-xs font-medium tabular-nums transition-colors ${
                          rescheduleStart === slot.startMinutes
                            ? 'bg-[#5B45F6] text-white'
                            : 'bg-white dark:bg-[#14161F] text-[#171821] dark:text-[#F3F4F8] border border-black/10 dark:border-white/10'
                        }`}
                      >
                        {slot.label}
                      </button>
                    ))}
                  </div>
                )}
                <button
                  type="button"
                  disabled={apptBusy || rescheduleStart === null}
                  onClick={() =>
                    void handlePatchAppointment(
                      {
                        date: rescheduleDate,
                        startMinutes: rescheduleStart,
                        professionalId: rescheduleProfId,
                      },
                      'Agendamento reagendado.',
                    )
                  }
                  className="w-full py-2 rounded-xl bg-[#171821] dark:bg-white text-white dark:text-[#171821] text-xs font-semibold disabled:opacity-50"
                >
                  Salvar novo horário
                </button>
              </div>
            )}

            {/* Notes */}
            <div className="space-y-2">
              <label className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0] block">
                Observações internas
                <textarea
                  rows={3}
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  placeholder="Preferências de corte, acabamento ou avisos..."
                  className="korte-input mt-1.5 w-full rounded-xl px-3 py-2 text-sm resize-none"
                />
              </label>
              {editNotes !== (selectedAppt.notes || '') && (
                <button
                  type="button"
                  disabled={apptBusy}
                  onClick={() =>
                    void handlePatchAppointment({ notes: editNotes }, 'Observação salva.')
                  }
                  className="text-xs font-semibold text-[#5B45F6] dark:text-[#A99BFF] hover:underline"
                >
                  Salvar observação
                </button>
              )}
            </div>

            <div className="pt-4 border-t border-black/8 dark:border-white/8">
              <button
                type="button"
                onClick={() => setDeleteConfirmOpen(true)}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#C9363B] dark:text-[#F87171] hover:underline"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Excluir registro permanentemente
              </button>
            </div>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={deleteConfirmOpen}
        title="Excluir agendamento"
        description="Esta ação remove o registro da agenda e dos relatórios financeiros. Deseja continuar?"
        confirmLabel="Excluir"
        danger
        loading={apptBusy}
        onConfirm={() => void handleDeleteAppointment()}
        onCancel={() => setDeleteConfirmOpen(false)}
      />

      {/* New Appointment Modal */}
      <Modal
        open={newOpen}
        onClose={() => setNewOpen(false)}
        title="Novo agendamento"
        description="Crie uma reserva manual validando conflitos em tempo real."
        maxWidth="lg"
      >
        {activeServices.length === 0 || activeProfs.length === 0 ? (
          <div className="py-6 text-center space-y-3">
            <p className="text-sm text-[#646675] dark:text-[#9C9FB0]">
              Cadastre ao menos um profissional e um serviço ativo antes de criar agendamentos.
            </p>
            <div className="flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setNewOpen(false);
                  setActiveModule('equipe');
                }}
                className="px-4 py-2 rounded-xl bg-[#5B45F6] text-white text-xs font-semibold"
              >
                Ir para equipe
              </button>
              <button
                type="button"
                onClick={() => {
                  setNewOpen(false);
                  setActiveModule('servicos');
                }}
                className="px-4 py-2 rounded-xl border border-black/12 dark:border-white/15 text-xs font-semibold"
              >
                Ir para serviços
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <label className="block">
                <span className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0]">
                  Serviço
                </span>
                <select
                  value={newServiceId}
                  onChange={(e) => setNewServiceId(Number(e.target.value))}
                  className="korte-input mt-1 w-full rounded-xl px-3 py-2.5 text-sm"
                >
                  {activeServices.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} · {formatCurrencyBRL(s.priceCents)} ({s.durationMinutes} min)
                    </option>
                  ))}
                </select>
              </label>

              <label className="block">
                <span className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0]">
                  Profissional
                </span>
                <select
                  value={newProfId}
                  onChange={(e) => setNewProfId(e.target.value)}
                  className="korte-input mt-1 w-full rounded-xl px-3 py-2.5 text-sm"
                >
                  <option value="any">Sem preferência (automático)</option>
                  {activeProfs.map((p) => (
                    <option key={p.id} value={String(p.id)}>
                      {getProfessionalDisplayName(p)}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <label className="block">
                <span className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0]">
                  Data
                </span>
                <input
                  type="date"
                  value={newDate}
                  min={toDateKey(new Date())}
                  onChange={(e) => setNewDate(e.target.value)}
                  className="korte-input mt-1 w-full rounded-xl px-3 py-2.5 text-sm"
                />
              </label>
              <label className="block">
                <span className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0]">
                  Pagamento previsto
                </span>
                <select
                  value={newPayment}
                  onChange={(e) => setNewPayment(e.target.value as PaymentMethod)}
                  className="korte-input mt-1 w-full rounded-xl px-3 py-2.5 text-sm"
                >
                  {PAYMENT_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {PAYMENT_METHOD_LABELS[m]}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div>
              <span className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0] block mb-1.5">
                Horários disponíveis
              </span>
              {newLoadingSlots ? (
                <p className="text-xs text-[#646675]">Carregando horários...</p>
              ) : newSlots.length === 0 ? (
                <p className="text-xs text-[#646675]">
                  Nenhum horário disponível para esta combinação.
                </p>
              ) : (
                <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto">
                  {newSlots.map((slot) => (
                    <button
                      key={slot.startMinutes}
                      type="button"
                      onClick={() => setNewStart(slot.startMinutes)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-medium tabular-nums transition-colors ${
                        newStart === slot.startMinutes
                          ? 'bg-[#5B45F6] text-white'
                          : 'bg-[#F5F6F8] dark:bg-[#1B1E2A] text-[#171821] dark:text-[#F3F4F8] hover:bg-[#ECEEF2] dark:hover:bg-[#232738]'
                      }`}
                    >
                      {slot.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <label className="block">
                <span className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0]">
                  Nome do cliente
                </span>
                <input
                  type="text"
                  value={newClientName}
                  onChange={(e) => setNewClientName(e.target.value)}
                  placeholder="Nome completo"
                  className="korte-input mt-1 w-full rounded-xl px-3 py-2.5 text-sm"
                />
              </label>
              <label className="block">
                <span className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0]">
                  WhatsApp
                </span>
                <input
                  type="tel"
                  value={newClientWhatsapp}
                  onChange={(e) => setNewClientWhatsapp(formatPhoneBR(e.target.value))}
                  placeholder="(11) 99999-9999"
                  className="korte-input mt-1 w-full rounded-xl px-3 py-2.5 text-sm"
                />
              </label>
            </div>

            <label className="block">
              <span className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0]">
                Observações (opcional)
              </span>
              <input
                type="text"
                value={newNotes}
                onChange={(e) => setNewNotes(e.target.value)}
                placeholder="Ex.: degradê baixo na navalha"
                className="korte-input mt-1 w-full rounded-xl px-3 py-2.5 text-sm"
              />
            </label>

            <div className="pt-2 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setNewOpen(false)}
                className="px-4 py-2.5 rounded-xl text-sm font-medium text-[#646675] hover:bg-[#F5F6F8] dark:hover:bg-[#1B1E2A]"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={newSaving}
                onClick={() => void handleCreateAppointment()}
                className="px-5 py-2.5 rounded-xl bg-[#5B45F6] hover:bg-[#4A34E3] text-white text-sm font-semibold transition-colors disabled:opacity-60"
              >
                {newSaving ? 'Agendando...' : 'Confirmar reserva'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Email Verification Modal */}
      <Modal
        open={verifyOpen}
        onClose={() => setVerifyOpen(false)}
        title="Verificar e-mail"
        description={`Informe o código enviado para ${user.email}.`}
        maxWidth="sm"
      >
        <div className="space-y-4">
          <input
            type="text"
            value={verifyCode}
            onChange={(e) => setVerifyCode(e.target.value.toUpperCase())}
            placeholder="Ex.: A1B2C3"
            aria-label="Código de verificação"
            className="korte-input w-full rounded-xl px-3.5 py-2.5 text-sm font-mono tracking-widest uppercase text-center"
          />
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              disabled={verifyLoading}
              onClick={() => void handleResendCode()}
              className="text-xs font-semibold text-[#646675] hover:text-[#171821] dark:hover:text-white"
            >
              Gerar novo código
            </button>
            <button
              type="button"
              disabled={verifyLoading}
              onClick={() => void handleVerifyEmail()}
              className="px-4 py-2 rounded-xl bg-[#5B45F6] hover:bg-[#4A34E3] text-white text-sm font-semibold disabled:opacity-60"
            >
              {verifyLoading ? 'Verificando...' : 'Confirmar'}
            </button>
          </div>
        </div>
      </Modal>

      {/* Security & Sessions Modal (iBarbear Studio 3.2.2) */}
      <Modal
        open={securityOpen}
        onClose={() => setSecurityOpen(false)}
        title="Segurança e sessões"
        description="Gerencie dispositivos conectados e atualize sua senha com revogação automática de tokens antigos."
        maxWidth="lg"
      >
        <div className="space-y-6">
          {securityNotice && (
            <div
              className={`rounded-xl px-3.5 py-2.5 text-xs font-medium border ${
                securityNotice.tone === 'success'
                  ? 'bg-[#16A875]/10 border-[#16A875]/30 text-[#11845B] dark:text-[#34D399]'
                  : 'bg-[#E5484D]/10 border-[#E5484D]/30 text-[#C9363B] dark:text-[#F87171]'
              }`}
            >
              {securityNotice.text}
            </div>
          )}

          {/* Active sessions */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Laptop className="h-4 w-4 text-[#6842FF]" />
                <h3 className="text-sm font-semibold text-[#171821] dark:text-[#F3F4F8]">
                  Sessões ativas e recentes
                </h3>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void loadSessions()}
                  disabled={sessionsLoading}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-black/10 dark:border-white/10 text-xs text-[#646675] dark:text-[#9C9FB0] hover:text-[#171821] dark:hover:text-white"
                >
                  <RefreshCw className={`h-3 w-3 ${sessionsLoading ? 'animate-spin' : ''}`} />
                  Atualizar
                </button>
              </div>
            </div>

            {sessionsLoading ? (
              <p className="text-xs text-[#646675] py-4 text-center">Carregando sessões...</p>
            ) : sessionsList.length === 0 ? (
              <p className="text-xs text-[#646675] py-4 text-center">
                Nenhuma sessão persistida encontrada para esta conta.
              </p>
            ) : (
              <div className="divide-y divide-black/8 dark:divide-white/8 rounded-2xl border border-black/10 dark:border-white/10 max-h-60 overflow-y-auto">
                {sessionsList.map((s) => (
                  <div
                    key={s.jti}
                    className="p-3 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <p className="font-medium text-[#171821] dark:text-[#F3F4F8] truncate">
                        {s.userAgent}
                        {s.isCurrent && (
                          <span className="ml-2 font-mono text-[10px] uppercase text-[#11845B] dark:text-[#34D399]">
                            Sessão atual
                          </span>
                        )}
                      </p>
                      <p className="text-[11px] text-[#646675] dark:text-[#9C9FB0] tabular-nums">
                        IP {s.ipMasked} · Último acesso{' '}
                        {new Intl.DateTimeFormat('pt-BR', {
                          dateStyle: 'short',
                          timeStyle: 'short',
                        }).format(new Date(s.lastSeenAt))}
                      </p>
                    </div>
                    {s.isActive ? (
                      <button
                        type="button"
                        disabled={revokingJti === s.jti}
                        onClick={() => void handleRevokeSession(s.jti)}
                        className="shrink-0 px-2.5 py-1 rounded-lg border border-[#E5484D]/30 text-[#C9363B] dark:text-[#F87171] hover:bg-[#E5484D]/10 font-semibold disabled:opacity-50"
                      >
                        {revokingJti === s.jti ? 'Encerrando...' : 'Encerrar'}
                      </button>
                    ) : (
                      <span className="shrink-0 font-mono text-[10px] text-[#646675]">
                        Encerrada
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={revokeAllBusy}
                onClick={() => void handleRevokeAllSessions(true)}
                className="flex-1 min-w-[180px] py-2 px-3 rounded-xl border border-black/12 dark:border-white/15 text-xs font-semibold text-[#171821] dark:text-[#F3F4F8] hover:bg-[#F5F6F8] dark:hover:bg-[#1B1E2A] disabled:opacity-50"
              >
                Encerrar outros dispositivos
              </button>
              <button
                type="button"
                disabled={revokeAllBusy}
                onClick={() => void handleRevokeAllSessions(false)}
                className="flex-1 min-w-[180px] py-2 px-3 rounded-xl border border-[#E5484D]/35 text-xs font-semibold text-[#C9363B] dark:text-[#F87171] hover:bg-[#E5484D]/10 disabled:opacity-50"
              >
                Encerrar todas as sessões
              </button>
            </div>
          </div>

          {/* Change Password */}
          <div className="pt-4 border-t border-black/8 dark:border-white/8 space-y-3">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-[#6842FF]" />
              <h3 className="text-sm font-semibold text-[#171821] dark:text-[#F3F4F8]">
                Alterar senha
              </h3>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <input
                type="password"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Senha atual"
                aria-label="Senha atual"
                className="korte-input rounded-xl px-3 py-2 text-xs"
              />
              <input
                type="password"
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Nova senha forte"
                aria-label="Nova senha"
                className="korte-input rounded-xl px-3 py-2 text-xs"
              />
              <input
                type="password"
                autoComplete="new-password"
                value={confirmNewPassword}
                onChange={(e) => setConfirmNewPassword(e.target.value)}
                placeholder="Confirmar nova senha"
                aria-label="Confirmar nova senha"
                className="korte-input rounded-xl px-3 py-2 text-xs"
              />
            </div>
            {newPassword && (
              <p className="text-[11px] text-[#646675] dark:text-[#9C9FB0]">
                Força: <strong className="text-[#171821] dark:text-white">{evaluatePasswordStrength(newPassword).label}</strong> (mín. 8 caracteres, maiúscula, minúscula e número)
              </p>
            )}
            <div className="flex justify-end">
              <button
                type="button"
                disabled={changePwdBusy}
                onClick={() => void handleChangePassword()}
                className="px-4 py-2 rounded-xl bg-[#5B45F6] hover:bg-[#4A34E3] text-white text-xs font-semibold disabled:opacity-50"
              >
                {changePwdBusy ? 'Atualizando...' : 'Alterar senha e renovar sessão'}
              </button>
            </div>
          </div>
        </div>
      </Modal>
    </div>
  );
}
