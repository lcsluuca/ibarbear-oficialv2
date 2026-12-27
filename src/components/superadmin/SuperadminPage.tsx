import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import {
  ArrowLeft,
  Eye,
  EyeOff,
  Lock,
  LogOut,
  RefreshCw,
  Search,
  Sun,
  Moon,
  ArrowUpDown,
  ExternalLink,
  Save,
  Activity,
  FileWarning,
  ShieldCheck,
  UserPlus,
  AlertTriangle,
  CheckCircle2,
  XCircle,
} from 'lucide-react';
import {
  apiRequest,
  ApiError,
  getSuperadminToken,
  setSuperadminToken,
} from '../../lib/api.ts';
import { calculateSaaSMetrics, getSubscriptionDaysRemaining } from '../../utils/finance.ts';
import { formatCurrencyBRL } from '../../utils/scheduling.ts';
import { ConsoleLogo } from '../ui/BrandLogo.tsx';
import { Modal } from '../ui/Modal.tsx';
import type {
  Barbershop,
  PlanType,
  SubscriptionStatus,
  SuperadminBarbershopRow,
  ThemeMode,
  UserProfile,
} from '../../types/index.ts';

interface SupportTicketRow {
  id: number;
  name: string;
  email: string;
  subject: string;
  message: string;
  status: string;
  createdAt: string;
}

interface AuditLogRow {
  id: number;
  barbershopId: number | null;
  userId: number | null;
  action: string;
  entityType: string;
  entityId: string | null;
  detailsJson: Record<string, unknown> | null;
  createdAt: string;
}

interface OverviewPayload {
  barbershops: SuperadminBarbershopRow[];
  supportTickets: SupportTicketRow[];
  auditLogs: AuditLogRow[];
}

interface DetailPayload {
  barbershop: Barbershop;
  owner?: { name: string; email: string; emailVerified: boolean };
  payments: {
    id: number;
    plan: string;
    amountCents: number;
    status: string;
    paymentMethod: string;
    createdAt: string;
    paidAt: string | null;
  }[];
}

interface SuperadminPageProps {
  currentUser: UserProfile | null;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onNavigate: (to: string) => void;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}

type ConsoleTab = 'barbershops' | 'tickets' | 'audit' | 'health' | 'logs';
type SortKey = 'createdAt' | 'name' | 'appointmentCount' | 'completedRevenueCents' | 'subscriptionExpiresAt';

interface SystemHealthPayload {
  appVersion: string;
  appEnv: string;
  checkedAt: string;
  uptimeSeconds: number;
  database: {
    status: string;
    latencyMs: number;
    schemaOk: boolean;
    missingTables: string[];
  };
  integrations: {
    emailMode: string;
    smtpConfigured: boolean;
    mercadoPagoCheckout: boolean;
    mercadoPagoWebhookSecret: boolean;
    mercadoPagoCollectorCheck: boolean;
    sessionSecretConfigured: boolean;
    publicClaimBlocked: boolean;
  };
  readiness: {
    productionReady: boolean;
    missingRequired: string[];
    warnings: string[];
  };
  metrics: {
    errors24h: number;
    systemErrors24h: number;
    clientErrors24h: number;
    criticalLastHour: number;
    activeSessions: number;
    totalBarbershops: number;
  };
}

interface FirestoreQuotaPayload {
  provider: string;
  mode: string;
  firebaseProjectId: string;
  databaseId?: string;
  region?: string;
  edition?: string;
  databaseMode?: string;
  quotaModel?: string;
  usesEmulator: boolean;
  quota: {
    quotaModel?: string;
    quotaLabel?: string;
    edition?: string;
    reads: number;
    writes: number;
    deletes: number;
    realtimeUpdateUnits?: number;
    transactionRetries: number;
    measurementMode: string;
    cacheHits: number;
    cacheMisses: number;
    cacheHitRatePct: number;
    duplicateQueries: number;
    activeListeners: number;
    estimatedPayloadBytes: number;
    estimatedStorageBytes?: number;
    estimatedEgressBytes?: number;
    monthlyProjection?: {
      estimatedMonthlyReads: number;
      estimatedMonthlyWrites: number;
      estimatedMonthlyDeletes: number;
      estimatedMonthlyEgressBytes: number;
      estimatedMonthlyStorageBytes: number;
      withinFreeTier: boolean;
    };
    activeDailyLimits?: {
      reads: number;
      writes: number;
      deletes: number;
      realtimeUpdates: number;
      storageBytes: number;
      monthlyEgressBytes: number;
    };
    sparkDailyLimits: {
      reads: number;
      writes: number;
      deletes: number;
      realtimeUpdates?: number;
      storageBytes: number;
      monthlyEgressBytes: number;
    };
    sparkStandardDailyLimits?: {
      reads: number;
      writes: number;
      deletes: number;
      storageBytes: number;
      monthlyEgressBytes: number;
    };
    aiSharedQuotaDailyLimits?: {
      readUnits: number;
      writeUnits: number;
      realtimeUpdateUnits: number;
      deletes: number;
      sharedStorageBytes: number;
      monthlyEgressBytes: number;
      readUnitTrancheBytes: number;
      writeUnitTrancheBytes: number;
    };
    sparkUsagePercent: {
      reads: number;
      writes: number;
      deletes: number;
      storage?: number;
      egress?: number;
    };
    aiSharedUsagePercent?: {
      readUnits: number;
      writeUnits: number;
      realtimeUpdateUnits: number;
      deletes: number;
    };
    telemetrySources?: {
      appLocalConsumption: string;
      officialCloudQuota: string;
      sharedGroupAggregate: string;
    };
    alerts?: {
      metric: string;
      thresholdPct: number;
      currentPct: number;
      severity: string;
      message: string;
      externalNotificationSent: boolean;
    }[];
    highestAlertThresholdPct?: number | null;
    sparkSafeForHomolog: boolean;
    byTenant?: Record<string, { reads: number; writes: number; deletes: number; transactionRetries: number }>;
    lastResetAt: string;
  };
  projections: {
    shopCount: number;
    estimatedDailyReads: number;
    estimatedDailyWrites: number;
    estimatedDailyDeletes: number;
    estimatedDailyEgressBytes: number;
    readUsagePctOfSpark: number;
    writeUsagePctOfSpark: number;
    withinSparkFreeTier: boolean;
    limitingFactor: string;
    recommendation: string;
  }[];
}

interface AdminAccountRow {
  id: number;
  email: string;
  name: string;
  role: string;
  mfaEnabled: boolean;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

interface SystemLogsPayload {
  page: number;
  pageSize: number;
  total: number;
  logs: {
    id: number;
    level: string;
    category: string;
    correlationId: string | null;
    route: string | null;
    method: string | null;
    statusCode: number | null;
    message: string;
    detailsJson: Record<string, unknown> | null;
    createdAt: string;
  }[];
  clientErrors: {
    id: number;
    severity: string;
    correlationId: string | null;
    route: string | null;
    message: string;
    createdAt: string;
  }[];
  alerts: {
    id: number;
    level: string;
    category: string;
    message: string;
    route: string | null;
    createdAt: string;
  }[];
}

const STATUS_LABEL: Record<SubscriptionStatus, string> = {
  active: 'Ativa',
  trialing: 'Teste',
  pending: 'Pendente',
  past_due: 'Em atraso',
  expired: 'Vencida',
  canceled: 'Cancelada',
};

const PLAN_LABEL: Record<PlanType, string> = {
  trial: 'Avaliação',
  monthly: 'Mensal',
  annual: 'Anual',
};

export function SuperadminPage({
  currentUser,
  theme,
  onToggleTheme,
  onNavigate,
  onToast,
}: SuperadminPageProps) {
  const isDark = theme === 'dark';
  const [statusLoading, setStatusLoading] = useState(true);
  const [configured, setConfigured] = useState(true);
  const [hasIndividualAdmins, setHasIndividualAdmins] = useState(false);
  const [viaEnv, setViaEnv] = useState(false);
  const [allowPublicClaim, setAllowPublicClaim] = useState(false);
  const [appEnvLabel, setAppEnvLabel] = useState('development');

  const [authed, setAuthed] = useState(() => Boolean(getSuperadminToken()));
  const [authMethod, setAuthMethod] = useState<'account' | 'passcode'>('account');
  const [adminEmail, setAdminEmail] = useState('');
  const [adminName, setAdminName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [mfaRequired, setMfaRequired] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [tab, setTab] = useState<ConsoleTab>('barbershops');

  // Health & Accounts & MFA state (3.2.2)
  const [healthData, setHealthData] = useState<SystemHealthPayload | null>(null);
  const [firestoreQuota, setFirestoreQuota] = useState<FirestoreQuotaPayload | null>(null);
  const [resettingQuota, setResettingQuota] = useState(false);
  const [healthLoading, setHealthLoading] = useState(false);
  const [adminAccountsList, setAdminAccountsList] = useState<AdminAccountRow[]>([]);
  const [currentAdminProfile, setCurrentAdminProfile] = useState<{
    id: number;
    email: string;
    name: string;
    role: string;
    mfaEnabled: boolean;
  } | null>(null);
  const [mfaSetupData, setMfaSetupData] = useState<{
    qrDataUrl: string;
    manualSecret: string;
  } | null>(null);
  const [mfaConfirmCode, setMfaConfirmCode] = useState('');
  const [mfaRecoveryCodes, setMfaRecoveryCodes] = useState<string[] | null>(null);
  const [mfaBusy, setMfaBusy] = useState(false);
  const [newAdminName, setNewAdminName] = useState('');
  const [newAdminEmail, setNewAdminEmail] = useState('');
  const [newAdminPass, setNewAdminPass] = useState('');
  const [newAdminRole, setNewAdminRole] = useState<'global_admin' | 'support_ops'>('support_ops');
  const [creatingAdmin, setCreatingAdmin] = useState(false);

  // System logs state (3.2.2)
  const [logsPayload, setLogsPayload] = useState<SystemLogsPayload | null>(null);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logLevelFilter, setLogLevelFilter] = useState('all');
  const [logCategoryFilter, setLogCategoryFilter] = useState('all');
  const [logSearch, setLogSearch] = useState('');
  const [logPage, setLogPage] = useState(1);

  // Table filters & sorting
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | SubscriptionStatus>('all');
  const [planFilter, setPlanFilter] = useState<'all' | PlanType>('all');
  const [hideDemo, setHideDemo] = useState(false);
  const [sortKey, setSortKey] = useState<SortKey>('createdAt');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  // Detail drawer
  const [detailId, setDetailId] = useState<number | null>(null);
  const [detail, setDetail] = useState<DetailPayload | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [editPlan, setEditPlan] = useState<PlanType>('trial');
  const [editStatus, setEditStatus] = useState<SubscriptionStatus>('trialing');
  const [editPublished, setEditPublished] = useState(true);
  const [extendDays, setExtendDays] = useState('');
  const [savingDetail, setSavingDetail] = useState(false);

  const loadOverview = useCallback(async () => {
    setLoadingOverview(true);
    try {
      const data = await apiRequest<OverviewPayload>('/api/superadmin/overview', {
        useSuperadmin: true,
      });
      setOverview(data);
      setAuthed(true);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        setSuperadminToken(null);
        setAuthed(false);
      } else {
        onToast('error', 'Não foi possível carregar os dados globais.');
      }
    } finally {
      setLoadingOverview(false);
    }
  }, [onToast]);

  const loadHealthAndAccounts = useCallback(async () => {
    setHealthLoading(true);
    try {
      const [h, acc, q] = await Promise.all([
        apiRequest<SystemHealthPayload>('/api/superadmin/system-health', { useSuperadmin: true }),
        apiRequest<{
          currentAdmin: {
            id: number;
            email: string;
            name: string;
            role: string;
            mfaEnabled: boolean;
          } | null;
          accounts: AdminAccountRow[];
        }>('/api/superadmin/accounts', { useSuperadmin: true }),
        apiRequest<FirestoreQuotaPayload>('/api/superadmin/firestore/quota', {
          useSuperadmin: true,
        }).catch(() => null),
      ]);
      setHealthData(h);
      setCurrentAdminProfile(acc.currentAdmin);
      setAdminAccountsList(acc.accounts);
      setFirestoreQuota(q);
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao carregar saúde do sistema.');
    } finally {
      setHealthLoading(false);
    }
  }, [onToast]);

  const handleResetFirestoreQuota = useCallback(async () => {
    setResettingQuota(true);
    try {
      await apiRequest('/api/superadmin/firestore/quota/reset', {
        method: 'POST',
        useSuperadmin: true,
      });
      await loadHealthAndAccounts();
      onToast('success', 'Contadores de cota Firestore zerados.');
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao zerar contadores.');
    } finally {
      setResettingQuota(false);
    }
  }, [loadHealthAndAccounts, onToast]);

  const loadSystemLogs = useCallback(async () => {
    setLogsLoading(true);
    try {
      const qs = new URLSearchParams({
        level: logLevelFilter,
        category: logCategoryFilter,
        search: logSearch.trim(),
        page: String(logPage),
        pageSize: '20',
      });
      const data = await apiRequest<SystemLogsPayload>(
        `/api/superadmin/system-logs?${qs.toString()}`,
        { useSuperadmin: true },
      );
      setLogsPayload(data);
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao carregar logs do sistema.');
    } finally {
      setLogsLoading(false);
    }
  }, [logLevelFilter, logCategoryFilter, logSearch, logPage, onToast]);

  useEffect(() => {
    let active = true;
    setStatusLoading(true);
    apiRequest<{
      configured: boolean;
      hasIndividualAdmins?: boolean;
      viaEnv: boolean;
      allowPublicClaim?: boolean;
      appEnv?: string;
    }>('/api/superadmin/status')
      .then((res) => {
        if (!active) return;
        setConfigured(res.configured);
        setHasIndividualAdmins(Boolean(res.hasIndividualAdmins));
        setViaEnv(res.viaEnv);
        setAllowPublicClaim(Boolean(res.allowPublicClaim));
        if (res.appEnv) setAppEnvLabel(res.appEnv);
        if (res.viaEnv && !res.hasIndividualAdmins) {
          setAuthMethod('passcode');
        }
      })
      .catch(() => {
        // Leave default
      })
      .finally(() => {
        if (active) setStatusLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (getSuperadminToken() || currentUser?.role === 'superadmin') {
      void loadOverview();
    }
  }, [currentUser?.role, loadOverview]);

  useEffect(() => {
    if (authed && tab === 'health') {
      void loadHealthAndAccounts();
    }
  }, [authed, tab, loadHealthAndAccounts]);

  useEffect(() => {
    if (authed && tab === 'logs') {
      void loadSystemLogs();
    }
  }, [authed, tab, loadSystemLogs]);

  const handleAuthSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    if (!configured && allowPublicClaim) {
      if (password.length < 8) {
        setAuthError('Defina uma senha com pelo menos 8 caracteres.');
        return;
      }
      if (password !== confirmPassword) {
        setAuthError('As senhas informadas não conferem.');
        return;
      }
    } else if (authMethod === 'account') {
      if (!adminEmail.trim() || !password) {
        setAuthError('Informe o e-mail administrativo e a senha.');
        return;
      }
    } else if (!password) {
      setAuthError('Informe a chave administrativa.');
      return;
    }

    setAuthSubmitting(true);
    try {
      const isClaim = !configured && allowPublicClaim;
      const endpoint = isClaim ? '/api/superadmin/claim' : '/api/superadmin/login';
      const bodyPayload = isClaim
        ? {
            name: adminName.trim() || 'Administrador Principal',
            email: adminEmail.trim() || undefined,
            password,
          }
        : authMethod === 'account'
          ? {
              email: adminEmail.trim(),
              password,
              ...(totpCode.trim() ? { totpCode: totpCode.trim() } : {}),
            }
          : { password };

      const res = await apiRequest<{ token?: string; mfaRequired?: boolean; message?: string }>(
        endpoint,
        {
          method: 'POST',
          body: JSON.stringify(bodyPayload),
        },
      );

      if (res.mfaRequired) {
        setMfaRequired(true);
        onToast('info', res.message || 'Informe o código MFA de 6 dígitos.');
        return;
      }

      if (!res.token) {
        setAuthError('Resposta de autenticação inválida.');
        return;
      }

      setSuperadminToken(res.token);
      setConfigured(true);
      setPassword('');
      setConfirmPassword('');
      setTotpCode('');
      setMfaRequired(false);
      await loadOverview();
      onToast('success', 'Acesso administrativo autorizado.');
    } catch (err) {
      setAuthError(err instanceof ApiError ? err.message : 'Falha ao autenticar.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLock = () => {
    if (getSuperadminToken()) {
      void apiRequest('/api/superadmin/logout', {
        method: 'POST',
        useSuperadmin: true,
      }).catch(() => undefined);
    }
    setSuperadminToken(null);
    setAuthed(false);
    setOverview(null);
    setHealthData(null);
    setLogsPayload(null);
    setDetailId(null);
    setDetail(null);
  };

  const handleStartMfaSetup = async () => {
    setMfaBusy(true);
    try {
      const data = await apiRequest<{ qrDataUrl: string; manualSecret: string }>(
        '/api/superadmin/mfa/setup',
        {
          method: 'POST',
          useSuperadmin: true,
        },
      );
      setMfaSetupData(data);
      setMfaRecoveryCodes(null);
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao iniciar configuração MFA.');
    } finally {
      setMfaBusy(false);
    }
  };

  const handleConfirmMfa = async () => {
    if (!/^\d{6}$/.test(mfaConfirmCode.trim())) {
      onToast('error', 'Informe o código TOTP de 6 dígitos.');
      return;
    }
    setMfaBusy(true);
    try {
      const res = await apiRequest<{ ok: boolean; recoveryCodes: string[] }>(
        '/api/superadmin/mfa/verify',
        {
          method: 'POST',
          useSuperadmin: true,
          body: JSON.stringify({ code: mfaConfirmCode.trim() }),
        },
      );
      setMfaSetupData(null);
      setMfaConfirmCode('');
      setMfaRecoveryCodes(res.recoveryCodes);
      await loadHealthAndAccounts();
      onToast('success', 'MFA TOTP ativado com sucesso. Guarde os códigos de recuperação.');
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Código TOTP incorreto.');
    } finally {
      setMfaBusy(false);
    }
  };

  const handleRevokeAllAdminSessions = async () => {
    setMfaBusy(true);
    try {
      await apiRequest('/api/superadmin/sessions/revoke-all', {
        method: 'POST',
        useSuperadmin: true,
      });
      onToast('info', 'Todas as sessões administrativas foram encerradas.');
      handleLock();
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao revogar sessões.');
    } finally {
      setMfaBusy(false);
    }
  };

  const handleCreateAdminAccount = async (e: FormEvent) => {
    e.preventDefault();
    setCreatingAdmin(true);
    try {
      await apiRequest('/api/superadmin/accounts', {
        method: 'POST',
        useSuperadmin: true,
        body: JSON.stringify({
          name: newAdminName.trim(),
          email: newAdminEmail.trim(),
          password: newAdminPass,
          role: newAdminRole,
        }),
      });
      setNewAdminName('');
      setNewAdminEmail('');
      setNewAdminPass('');
      await loadHealthAndAccounts();
      onToast('success', 'Conta administrativa criada com sucesso.');
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao criar conta administrativa.');
    } finally {
      setCreatingAdmin(false);
    }
  };

  const openDetail = async (id: number) => {
    setDetailId(id);
    setDetail(null);
    setLoadingDetail(true);
    setExtendDays('');
    try {
      const data = await apiRequest<DetailPayload>(`/api/superadmin/barbershops/${id}`, {
        useSuperadmin: true,
      });
      setDetail(data);
      setEditPlan(data.barbershop.plan);
      setEditStatus(data.barbershop.subscriptionStatus);
      setEditPublished(data.barbershop.isPublished);
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao carregar detalhes.');
      setDetailId(null);
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleSaveDetail = async () => {
    if (!detail) return;
    const payload: Record<string, unknown> = {
      plan: editPlan,
      subscriptionStatus: editStatus,
      isPublished: editPublished,
    };
    const days = Number(extendDays);
    if (extendDays.trim() !== '') {
      if (!Number.isInteger(days) || days < 1 || days > 365) {
        onToast('error', 'Informe entre 1 e 365 dias para estender a vigência.');
        return;
      }
      payload.extendDays = days;
    }
    setSavingDetail(true);
    try {
      await apiRequest(`/api/superadmin/barbershops/${detail.barbershop.id}`, {
        method: 'PATCH',
        useSuperadmin: true,
        body: JSON.stringify(payload),
      });
      await Promise.all([loadOverview(), openDetail(detail.barbershop.id)]);
      onToast('success', 'Estabelecimento atualizado.');
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao atualizar estabelecimento.');
    } finally {
      setSavingDetail(false);
    }
  };

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'name' ? 'asc' : 'desc');
    }
  };

  const rows = overview?.barbershops ?? [];
  const metrics = useMemo(() => calculateSaaSMetrics(rows), [rows]);
  const payingCount = useMemo(
    () => rows.filter((r) => r.subscriptionStatus === 'active' && r.plan !== 'trial').length,
    [rows],
  );

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = rows.filter((r) => {
      if (hideDemo && r.isDemo) return false;
      if (statusFilter !== 'all' && r.subscriptionStatus !== statusFilter) return false;
      if (planFilter !== 'all' && r.plan !== planFilter) return false;
      if (q) {
        const hay = `${r.name} ${r.slug} ${r.ownerName} ${r.ownerEmail} ${r.city}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const mult = sortDir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      if (sortKey === 'name') return a.name.localeCompare(b.name) * mult;
      if (sortKey === 'appointmentCount') return (a.appointmentCount - b.appointmentCount) * mult;
      if (sortKey === 'completedRevenueCents') {
        return (a.completedRevenueCents - b.completedRevenueCents) * mult;
      }
      return a[sortKey].localeCompare(b[sortKey]) * mult;
    });
  }, [rows, hideDemo, statusFilter, planFilter, search, sortKey, sortDir]);

  const distributionData = useMemo(
    () => [
      { label: 'Ativas', total: metrics.active },
      { label: 'Pendentes', total: metrics.pending },
      { label: 'A vencer', total: metrics.expiringSoon },
      { label: 'Vencidas', total: metrics.expired },
      { label: 'Canceladas', total: metrics.canceled },
    ],
    [metrics],
  );

  // Auth Gate — Monochrome graphite/zinc aesthetic, completely distinct from tenant app
  if (!authed) {
    return (
      <div className="min-h-dvh bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 flex flex-col">
        <header className="h-16 px-6 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
          <ConsoleLogo />
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onToggleTheme}
              aria-label={isDark ? 'Ativar tema claro' : 'Ativar tema escuro'}
              className="h-9 w-9 inline-flex items-center justify-center rounded-lg text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors"
            >
              {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white transition-colors"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Voltar ao site
            </button>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center px-4 py-12">
          <div className="w-full max-w-sm bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-7 shadow-sm space-y-6">
            <div className="space-y-2">
              <div className="h-10 w-10 rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 flex items-center justify-center">
                <Lock className="h-4 w-4" />
              </div>
              <h1 className="font-mono text-lg font-semibold tracking-tight">
                {statusLoading
                  ? 'Verificando acesso...'
                  : !configured && !allowPublicClaim
                    ? 'Provisionamento restrito'
                    : configured
                      ? 'Acesso restrito'
                      : 'Configurar superadmin'}
              </h1>
              <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
                {statusLoading
                  ? 'Consultando estado do console operacional.'
                  : !configured && !allowPublicClaim
                    ? `Ambiente ${appEnvLabel}: o bootstrap público está bloqueado. Provisione um administrador individual via CLI seguro antes de entrar.`
                    : configured
                      ? authMethod === 'account'
                        ? 'Autentique-se com sua conta administrativa individual (e TOTP MFA quando ativo).'
                        : viaEnv
                          ? 'Autentique-se com a chave mestra de emergência definida no ambiente.'
                          : 'Informe a chave administrativa configurada.'
                      : 'Primeiro acesso em desenvolvimento detectado. Crie a conta administrativa inicial.'}
              </p>
            </div>

            {!statusLoading && (
              <form onSubmit={handleAuthSubmit} className="space-y-4">
                {!configured && !allowPublicClaim && (
                  <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3 text-[11px] font-mono text-amber-800 dark:text-amber-300 space-y-1">
                    <p className="font-semibold">Bootstrap público desabilitado</p>
                    <p>Execute no servidor: npm run admin:provision</p>
                  </div>
                )}

                {!configured && allowPublicClaim && (
                  <>
                    <label className="block">
                      <span className="text-xs font-mono text-zinc-600 dark:text-zinc-400">
                        Nome do administrador
                      </span>
                      <input
                        type="text"
                        value={adminName}
                        onChange={(e) => setAdminName(e.target.value)}
                        placeholder="Administrador Principal"
                        className="mt-1.5 w-full rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 px-3.5 py-2.5 text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-900 dark:focus:border-zinc-300"
                      />
                    </label>
                    <label className="block">
                      <span className="text-xs font-mono text-zinc-600 dark:text-zinc-400">
                        E-mail administrativo
                      </span>
                      <input
                        type="email"
                        value={adminEmail}
                        onChange={(e) => setAdminEmail(e.target.value)}
                        placeholder="admin@ibarbear.com.br"
                        className="mt-1.5 w-full rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 px-3.5 py-2.5 text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-900 dark:focus:border-zinc-300"
                      />
                    </label>
                  </>
                )}

                {(configured || !allowPublicClaim) && authMethod === 'account' && (
                  <label className="block">
                    <span className="text-xs font-mono text-zinc-600 dark:text-zinc-400">
                      E-mail administrativo
                    </span>
                    <input
                      type="email"
                      autoComplete="username"
                      value={adminEmail}
                      onChange={(e) => {
                        setAdminEmail(e.target.value);
                        setMfaRequired(false);
                      }}
                      placeholder="operador@ibarbear.com.br"
                      className="mt-1.5 w-full rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 px-3.5 py-2.5 text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-900 dark:focus:border-zinc-300"
                    />
                  </label>
                )}

                <label className="block">
                  <span className="text-xs font-mono text-zinc-600 dark:text-zinc-400">
                    {!configured && allowPublicClaim
                      ? 'Nova senha forte'
                      : authMethod === 'account'
                        ? 'Senha'
                        : 'Chave mestra'}
                  </span>
                  <div className="relative mt-1.5">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      autoComplete={configured ? 'current-password' : 'new-password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={configured ? '••••••••' : 'Mínimo 8 caracteres'}
                      className="w-full rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 px-3.5 py-2.5 pr-10 text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-900 dark:focus:border-zinc-300"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </label>

                {mfaRequired && authMethod === 'account' && (
                  <label className="block">
                    <span className="text-xs font-mono text-zinc-600 dark:text-zinc-400">
                      Código MFA (6 dígitos ou código de recuperação)
                    </span>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={totpCode}
                      onChange={(e) => setTotpCode(e.target.value)}
                      placeholder="000000"
                      className="mt-1.5 w-full rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 px-3.5 py-2.5 font-mono text-center tracking-widest text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-900 dark:focus:border-zinc-300"
                    />
                  </label>
                )}

                {!configured && allowPublicClaim && (
                  <label className="block">
                    <span className="text-xs font-mono text-zinc-600 dark:text-zinc-400">
                      Confirmar senha
                    </span>
                    <input
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Repita a senha"
                      className="mt-1.5 w-full rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 px-3.5 py-2.5 text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-900 dark:focus:border-zinc-300"
                    />
                  </label>
                )}

                {authError && (
                  <p className="text-xs font-medium text-red-600 dark:text-red-400">{authError}</p>
                )}

                <button
                  type="submit"
                  disabled={authSubmitting}
                  className="w-full py-2.5 rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 text-sm font-semibold hover:opacity-90 transition-opacity disabled:opacity-50"
                >
                  {authSubmitting
                    ? 'Validando...'
                    : !configured && allowPublicClaim
                      ? 'Provisionar e entrar'
                      : mfaRequired
                        ? 'Confirmar MFA e entrar'
                        : 'Entrar no console'}
                </button>

                {(configured || !allowPublicClaim) && (
                  <button
                    type="button"
                    onClick={() => {
                      setAuthError(null);
                      setMfaRequired(false);
                      setAuthMethod((m) => (m === 'account' ? 'passcode' : 'account'));
                    }}
                    className="w-full text-center text-[11px] font-mono text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200 transition-colors"
                  >
                    {authMethod === 'account'
                      ? hasIndividualAdmins || !viaEnv
                        ? 'Usar chave mestra de emergência'
                        : 'Usar chave mestra de ambiente'
                      : 'Entrar com conta individual (e-mail + MFA)'}
                  </button>
                )}

                {currentUser?.role === 'superadmin' && (
                  <button
                    type="button"
                    onClick={() => void loadOverview()}
                    className="w-full py-2 rounded-xl border border-zinc-300 dark:border-zinc-700 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                  >
                    Continuar com conta {currentUser.email}
                  </button>
                )}
              </form>
            )}
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-dvh bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 flex flex-col">
      {/* Independent horizontal top bar */}
      <header className="sticky top-0 z-40 h-16 bg-white/90 dark:bg-zinc-950/90 backdrop-blur border-b border-zinc-200 dark:border-zinc-800">
        <div className="max-w-[1440px] mx-auto h-full px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-6 min-w-0">
            <ConsoleLogo />
            <nav aria-label="Abas do console" className="hidden lg:flex items-center gap-1">
              {(
                [
                  { id: 'barbershops', label: `Barbearias (${rows.length})` },
                  { id: 'tickets', label: `Suporte (${overview?.supportTickets.length ?? 0})` },
                  { id: 'audit', label: `Auditoria (${overview?.auditLogs.length ?? 0})` },
                  { id: 'health', label: 'Saúde do Sistema' },
                  { id: 'logs', label: 'Logs & Alertas' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-mono transition-colors ${
                    tab === item.id
                      ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 font-semibold'
                      : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </nav>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                void loadOverview();
                if (tab === 'health') void loadHealthAndAccounts();
                if (tab === 'logs') void loadSystemLogs();
              }}
              disabled={loadingOverview || healthLoading || logsLoading}
              aria-label="Atualizar dados"
              className="h-9 w-9 inline-flex items-center justify-center rounded-lg border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white transition-colors"
            >
              <RefreshCw
                className={`h-4 w-4 ${loadingOverview || healthLoading || logsLoading ? 'animate-spin' : ''}`}
              />
            </button>
            <button
              type="button"
              onClick={onToggleTheme}
              aria-label={isDark ? 'Ativar tema claro' : 'Ativar tema escuro'}
              className="h-9 w-9 inline-flex items-center justify-center rounded-lg border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white transition-colors"
            >
              {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={handleLock}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 text-xs font-mono text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-900 transition-colors"
            >
              <LogOut className="h-3.5 w-3.5" />
              Bloquear
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
        {/* Mobile & Tablet tabs */}
        <div className="flex lg:hidden items-center gap-1.5 overflow-x-auto no-scrollbar">
          {(
            [
              { id: 'barbershops', label: 'Barbearias' },
              { id: 'tickets', label: 'Suporte' },
              { id: 'audit', label: 'Auditoria' },
              { id: 'health', label: 'Saúde' },
              { id: 'logs', label: 'Logs & Alertas' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-mono whitespace-nowrap ${
                tab === item.id
                  ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 font-semibold'
                  : 'border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {/* 10 SaaS KPIs in crisp monochrome matrix */}
        <section className="grid grid-cols-2 sm:grid-cols-5 border border-zinc-200 dark:border-zinc-800 rounded-2xl bg-white dark:bg-zinc-900 divide-y sm:divide-y divide-x divide-zinc-200 dark:divide-zinc-800 overflow-hidden">
          {[
            { label: 'Barbearias', value: String(metrics.totalBarbershops) },
            { label: 'Ativas', value: String(metrics.active) },
            { label: 'Pagantes', value: String(payingCount) },
            { label: 'Pendentes', value: String(metrics.pending) },
            { label: 'A vencer', value: String(metrics.expiringSoon) },
            { label: 'Vencidas', value: String(metrics.expired) },
            { label: 'Canceladas', value: String(metrics.canceled) },
            { label: 'MRR estimado', value: formatCurrencyBRL(metrics.mrrCents) },
            { label: 'ARR estimado', value: formatCurrencyBRL(metrics.arrCents) },
            { label: 'Agendamentos', value: metrics.totalAppointments.toLocaleString('pt-BR') },
          ].map((kpi) => (
            <div key={kpi.label} className="p-4 sm:p-5">
              <p className="text-[11px] font-mono uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                {kpi.label}
              </p>
              <p className="mt-2 font-mono text-xl sm:text-2xl font-semibold tabular-nums text-zinc-950 dark:text-zinc-50 truncate">
                {kpi.value}
              </p>
            </div>
          ))}
        </section>

        {tab === 'barbershops' && (
          <div className="space-y-6">
            {/* Distribution Chart */}
            <section className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-6">
              <div className="flex items-center justify-between mb-4">
                <h2 className="font-mono text-xs uppercase tracking-wider text-zinc-600 dark:text-zinc-400">
                  Distribuição de assinaturas
                </h2>
                <span className="font-mono text-xs text-zinc-500 tabular-nums">
                  {rows.length} contas
                </span>
              </div>
              <div className="h-52 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={distributionData} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
                    <CartesianGrid
                      strokeDasharray="3 3"
                      stroke={isDark ? '#27272a' : '#e4e4e7'}
                      vertical={false}
                    />
                    <XAxis
                      dataKey="label"
                      tick={{ fill: isDark ? '#a1a1aa' : '#52525b', fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      allowDecimals={false}
                      tick={{ fill: isDark ? '#a1a1aa' : '#52525b', fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: isDark ? '#18181b' : '#18181b',
                        border: '1px solid #3f3f46',
                        borderRadius: '10px',
                        color: '#fafafa',
                        fontSize: '12px',
                      }}
                    />
                    <Bar
                      dataKey="total"
                      name="Contas"
                      fill={isDark ? '#e4e4e7' : '#18181b'}
                      radius={[6, 6, 0, 0]}
                      maxBarSize={48}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </section>

            {/* Searchable / Filterable Table */}
            <section className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl overflow-hidden">
              <div className="p-4 sm:p-5 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5 flex-1">
                  <div className="relative flex-1 min-w-[200px] max-w-xs">
                    <Search className="h-4 w-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Buscar nome, slug ou e-mail"
                      aria-label="Buscar barbearias"
                      className="w-full rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 pl-9 pr-3 py-2 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-500"
                    />
                  </div>
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value as 'all' | SubscriptionStatus)}
                    aria-label="Filtrar por status da assinatura"
                    className="rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 px-3 py-2 text-xs text-zinc-900 dark:text-zinc-100"
                  >
                    <option value="all">Todos os status</option>
                    <option value="active">Ativa</option>
                    <option value="trialing">Teste</option>
                    <option value="pending">Pendente</option>
                    <option value="past_due">Em atraso</option>
                    <option value="expired">Vencida</option>
                    <option value="canceled">Cancelada</option>
                  </select>
                  <select
                    value={planFilter}
                    onChange={(e) => setPlanFilter(e.target.value as 'all' | PlanType)}
                    aria-label="Filtrar por plano"
                    className="rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 px-3 py-2 text-xs text-zinc-900 dark:text-zinc-100"
                  >
                    <option value="all">Todos os planos</option>
                    <option value="trial">Avaliação</option>
                    <option value="monthly">Mensal</option>
                    <option value="annual">Anual</option>
                  </select>
                </div>
                <label className="inline-flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-400 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={hideDemo}
                    onChange={(e) => setHideDemo(e.target.checked)}
                    className="accent-zinc-900 dark:accent-zinc-100"
                  />
                  Ocultar demonstração
                </label>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse min-w-[880px]">
                  <thead>
                    <tr className="border-b border-zinc-200 dark:border-zinc-800 font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                      <th className="px-5 py-3">
                        <button
                          type="button"
                          onClick={() => toggleSort('name')}
                          className="inline-flex items-center gap-1 hover:text-zinc-900 dark:hover:text-white"
                        >
                          Estabelecimento <ArrowUpDown className="h-3 w-3" />
                        </button>
                      </th>
                      <th className="px-4 py-3">Proprietário</th>
                      <th className="px-4 py-3">Plano</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => toggleSort('subscriptionExpiresAt')}
                          className="inline-flex items-center gap-1 hover:text-zinc-900 dark:hover:text-white"
                        >
                          Vigência <ArrowUpDown className="h-3 w-3" />
                        </button>
                      </th>
                      <th className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => toggleSort('appointmentCount')}
                          className="inline-flex items-center gap-1 hover:text-zinc-900 dark:hover:text-white"
                        >
                          Reservas <ArrowUpDown className="h-3 w-3" />
                        </button>
                      </th>
                      <th className="px-5 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => toggleSort('completedRevenueCents')}
                          className="inline-flex items-center gap-1 hover:text-zinc-900 dark:hover:text-white"
                        >
                          GMV <ArrowUpDown className="h-3 w-3" />
                        </button>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800 text-xs sm:text-sm">
                    {filteredRows.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-5 py-10 text-center text-zinc-500">
                          Nenhum estabelecimento encontrado.
                        </td>
                      </tr>
                    ) : (
                      filteredRows.map((r) => {
                        const days = getSubscriptionDaysRemaining(r.subscriptionExpiresAt);
                        return (
                          <tr
                            key={r.id}
                            onClick={() => void openDetail(r.id)}
                            className="hover:bg-zinc-50 dark:hover:bg-zinc-800/50 cursor-pointer transition-colors"
                          >
                            <td className="px-5 py-3.5">
                              <p className="font-semibold text-zinc-900 dark:text-zinc-100">
                                {r.name}
                                {r.isDemo && (
                                  <span className="ml-2 font-mono text-[10px] text-zinc-500">
                                    DEMO
                                  </span>
                                )}
                              </p>
                              <p className="font-mono text-[11px] text-zinc-500">/{r.slug}</p>
                            </td>
                            <td className="px-4 py-3.5">
                              <p className="text-zinc-800 dark:text-zinc-200">{r.ownerName}</p>
                              <p className="text-xs text-zinc-500">{r.ownerEmail}</p>
                            </td>
                            <td className="px-4 py-3.5 font-mono text-xs text-zinc-700 dark:text-zinc-300">
                              {PLAN_LABEL[r.plan]}
                            </td>
                            <td className="px-4 py-3.5 font-mono text-xs">
                              <span
                                className={
                                  r.subscriptionStatus === 'active'
                                    ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                                    : r.subscriptionStatus === 'trialing'
                                      ? 'text-zinc-700 dark:text-zinc-300'
                                      : r.subscriptionStatus === 'expired' ||
                                          r.subscriptionStatus === 'past_due'
                                        ? 'text-red-600 dark:text-red-400 font-semibold'
                                        : 'text-amber-600 dark:text-amber-400'
                                }
                              >
                                {STATUS_LABEL[r.subscriptionStatus]}
                              </span>
                            </td>
                            <td className="px-4 py-3.5 font-mono text-xs tabular-nums text-zinc-600 dark:text-zinc-400">
                              {new Intl.DateTimeFormat('pt-BR').format(
                                new Date(r.subscriptionExpiresAt),
                              )}{' '}
                              <span className="text-[10px]">
                                ({days >= 0 ? `${days}d` : `${days}d`})
                              </span>
                            </td>
                            <td className="px-4 py-3.5 text-right font-mono tabular-nums text-zinc-800 dark:text-zinc-200">
                              {r.appointmentCount}
                            </td>
                            <td className="px-5 py-3.5 text-right font-mono tabular-nums font-semibold text-zinc-900 dark:text-zinc-100">
                              {formatCurrencyBRL(r.completedRevenueCents)}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}

        {tab === 'tickets' && (
          <section className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800">
              <h2 className="font-mono text-xs uppercase tracking-wider text-zinc-500">
                Chamados enviados pela central de suporte
              </h2>
            </div>
            {(overview?.supportTickets.length ?? 0) === 0 ? (
              <p className="px-5 py-12 text-center text-sm text-zinc-500">
                Nenhum chamado de suporte registrado.
              </p>
            ) : (
              <div className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {overview!.supportTickets.map((t) => (
                  <div key={t.id} className="p-5 space-y-1.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <p className="font-semibold text-sm text-zinc-900 dark:text-zinc-100">
                        {t.subject}
                      </p>
                      <span className="font-mono text-[11px] text-zinc-500 tabular-nums">
                        {new Intl.DateTimeFormat('pt-BR', {
                          dateStyle: 'short',
                          timeStyle: 'short',
                        }).format(new Date(t.createdAt))}
                      </span>
                    </div>
                    <p className="text-xs font-mono text-zinc-500">
                      {t.name} · {t.email}
                    </p>
                    <p className="text-sm text-zinc-700 dark:text-zinc-300 leading-relaxed pt-1">
                      {t.message}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {tab === 'audit' && (
          <section className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800">
              <h2 className="font-mono text-xs uppercase tracking-wider text-zinc-500">
                Registros recentes de auditoria
              </h2>
            </div>
            {(overview?.auditLogs.length ?? 0) === 0 ? (
              <p className="px-5 py-12 text-center text-sm text-zinc-500">
                Nenhum evento de auditoria registrado ainda.
              </p>
            ) : (
              <div className="divide-y divide-zinc-200 dark:divide-zinc-800 font-mono text-xs">
                {overview!.auditLogs.map((l) => (
                  <div
                    key={l.id}
                    className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <p className="font-semibold text-zinc-900 dark:text-zinc-100">
                        {l.action}{' '}
                        <span className="font-normal text-zinc-500">
                          [{l.entityType}#{l.entityId ?? '—'}]
                        </span>
                      </p>
                      {l.barbershopId && (
                        <p className="text-[11px] text-zinc-500">tenant #{l.barbershopId}</p>
                      )}
                    </div>
                    <span className="text-[11px] text-zinc-500 tabular-nums shrink-0">
                      {new Intl.DateTimeFormat('pt-BR', {
                        dateStyle: 'short',
                        timeStyle: 'medium',
                      }).format(new Date(l.createdAt))}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {tab === 'health' && (
          <div className="space-y-6">
            {healthLoading && !healthData ? (
              <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-10 text-center text-sm text-zinc-500">
                Coletando diagnóstico operacional...
              </div>
            ) : healthData ? (
              <>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                        Aplicação
                      </span>
                      <Activity className="h-4 w-4 text-zinc-500" />
                    </div>
                    <p className="font-mono text-lg font-semibold">{healthData.appVersion}</p>
                    <p className="font-mono text-xs text-zinc-500">
                      Ambiente: {healthData.appEnv} · Uptime {healthData.uptimeSeconds}s
                    </p>
                  </div>

                  <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                        PostgreSQL & Schema
                      </span>
                      {healthData.database.status === 'online' ? (
                        <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                      ) : (
                        <XCircle className="h-4 w-4 text-red-500" />
                      )}
                    </div>
                    <p className="font-mono text-lg font-semibold">
                      {healthData.database.status === 'online' ? 'Online' : 'Indisponível'} (
                      {healthData.database.latencyMs}ms)
                    </p>
                    <p className="font-mono text-xs text-zinc-500">
                      {healthData.database.schemaOk
                        ? 'Schema íntegro e sincronizado'
                        : `Tabelas pendentes: ${healthData.database.missingTables.join(', ')}`}
                    </p>
                  </div>

                  <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                        Atividade & Erros (24h)
                      </span>
                      <FileWarning className="h-4 w-4 text-zinc-500" />
                    </div>
                    <p className="font-mono text-lg font-semibold tabular-nums">
                      {healthData.metrics.activeSessions} sessões ativas
                    </p>
                    <p className="font-mono text-xs text-zinc-500 tabular-nums">
                      Erros 24h: {healthData.metrics.errors24h} · Críticos (1h):{' '}
                      {healthData.metrics.criticalLastHour}
                    </p>
                  </div>
                </div>

                {/* Integrations Readiness */}
                <section className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="font-mono text-xs uppercase tracking-wider text-zinc-500">
                      Prontidão das integrações e variáveis de segurança
                    </h2>
                    <span className="font-mono text-xs text-zinc-500">
                      {healthData.readiness.productionReady
                        ? 'Pronto para produção'
                        : 'Ajustes externos pendentes para produção'}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs font-mono">
                    {[
                      {
                        label: 'Chave persistente de sessão',
                        ok: healthData.integrations.sessionSecretConfigured,
                        detail: healthData.integrations.sessionSecretConfigured
                          ? 'Configurada'
                          : 'Efêmera (dev/test)',
                      },
                      {
                        label: 'E-mail transacional',
                        ok: healthData.integrations.smtpConfigured,
                        detail: healthData.integrations.emailMode,
                      },
                      {
                        label: 'Segredo Webhook Mercado Pago',
                        ok: healthData.integrations.mercadoPagoWebhookSecret,
                        detail: healthData.integrations.mercadoPagoWebhookSecret
                          ? 'Configurado (HMAC)'
                          : 'Pendente para produção',
                      },
                      {
                        label: 'Checkout Mercado Pago',
                        ok: healthData.integrations.mercadoPagoCheckout,
                        detail: healthData.integrations.mercadoPagoCheckout
                          ? 'Access Token ativo'
                          : 'Não configurado',
                      },
                      {
                        label: 'Claim público bloqueado',
                        ok: healthData.integrations.publicClaimBlocked,
                        detail: healthData.integrations.publicClaimBlocked
                          ? 'Bloqueado (seguro)'
                          : 'Permitido em não-produção',
                      },
                      {
                        label: 'Validação Collector ID MP',
                        ok: healthData.integrations.mercadoPagoCollectorCheck,
                        detail: healthData.integrations.mercadoPagoCollectorCheck
                          ? 'Ativa'
                          : 'Opcional não definido',
                      },
                    ].map((item) => (
                      <div
                        key={item.label}
                        className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 flex items-start justify-between gap-2"
                      >
                        <div>
                          <p className="font-semibold text-zinc-900 dark:text-zinc-100">
                            {item.label}
                          </p>
                          <p className="text-[11px] text-zinc-500 mt-0.5">{item.detail}</p>
                        </div>
                        <span
                          className={`text-[11px] font-semibold ${item.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}
                        >
                          {item.ok ? 'OK' : 'AVISO'}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>

                {/* Firestore Adaptive Quota & Cost Control (4.0.0-beta.9) */}
                {firestoreQuota && (
                  <section className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="space-y-0.5">
                        <h2 className="font-mono text-xs uppercase tracking-wider text-zinc-500">
                          Cota Firestore — Modelo Detectado: {firestoreQuota.quota.quotaLabel || firestoreQuota.quotaModel || 'AI Shared Quota'} ({firestoreQuota.quota.edition || firestoreQuota.edition || 'Enterprise'})
                        </h2>
                        <p className="font-mono text-[11px] text-zinc-500">
                          Provedor ativo: <strong className="text-zinc-900 dark:text-zinc-100">{firestoreQuota.provider}</strong>
                          {' · '}Driver: <strong className="text-zinc-900 dark:text-zinc-100">{firestoreQuota.mode}</strong>
                          {' · '}Projeto: <strong className="text-zinc-900 dark:text-zinc-100">{firestoreQuota.firebaseProjectId}</strong>
                          {firestoreQuota.databaseId ? (
                            <>
                              {' · '}Banco: <strong className="text-zinc-900 dark:text-zinc-100">{firestoreQuota.databaseId}</strong>
                            </>
                          ) : null}
                          {firestoreQuota.region ? ` (${firestoreQuota.region} · ${firestoreQuota.edition || 'Enterprise'} ${firestoreQuota.databaseMode || 'Native'})` : ''}
                          {firestoreQuota.usesEmulator ? ' [emulador]' : ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={resettingQuota}
                        onClick={() => void handleResetFirestoreQuota()}
                        className="px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 text-[11px] font-mono text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50"
                      >
                        {resettingQuota ? 'Zerando...' : 'Zerar contadores locais'}
                      </button>
                    </div>

                    {/* Provenance / honest separation notice */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-[11px] font-mono">
                      <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 px-3 py-2 bg-zinc-50 dark:bg-zinc-950/40">
                        <span className="text-zinc-500 block">Consumo exibido abaixo</span>
                        <strong className="text-zinc-900 dark:text-zinc-100">Estimativa local da aplicação</strong>
                      </div>
                      <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 px-3 py-2 bg-zinc-50 dark:bg-zinc-950/40">
                        <span className="text-zinc-500 block">Cota oficial Google Cloud</span>
                        <strong className="text-amber-700 dark:text-amber-400">Indisponível (sem IAM Monitoring)</strong>
                      </div>
                      <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 px-3 py-2 bg-zinc-50 dark:bg-zinc-950/40">
                        <span className="text-zinc-500 block">Modelo de plano ativo</span>
                        <strong className="text-zinc-700 dark:text-zinc-300">
                          {firestoreQuota.quota.quotaLabel || 'AI Shared Quota'} · sem serviços pagos ativados
                        </strong>
                      </div>
                    </div>

                    {/* Internal threshold alerts (50%, 70%, 85%, 95%) */}
                    {firestoreQuota.quota.alerts && firestoreQuota.quota.alerts.length > 0 && (
                      <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 space-y-1 text-[11px] font-mono text-amber-800 dark:text-amber-300">
                        <p className="font-semibold">
                          Alertas internos ativos (limiar máximo: {firestoreQuota.quota.highestAlertThresholdPct}%) — sem notificações externas
                        </p>
                        {firestoreQuota.quota.alerts.map((al) => (
                          <p key={al.metric}>• {al.message}</p>
                        ))}
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs font-mono">
                      {[
                        {
                          label: 'Leituras/dia',
                          value: firestoreQuota.quota.reads.toLocaleString('pt-BR'),
                          limit: (
                            firestoreQuota.quota.activeDailyLimits?.reads ??
                            firestoreQuota.quota.sparkDailyLimits.reads
                          ).toLocaleString('pt-BR'),
                          pct: firestoreQuota.quota.sparkUsagePercent.reads,
                        },
                        {
                          label: 'Gravações/dia',
                          value: firestoreQuota.quota.writes.toLocaleString('pt-BR'),
                          limit: (
                            firestoreQuota.quota.activeDailyLimits?.writes ??
                            firestoreQuota.quota.sparkDailyLimits.writes
                          ).toLocaleString('pt-BR'),
                          pct: firestoreQuota.quota.sparkUsagePercent.writes,
                        },
                        {
                          label: 'Exclusões/dia',
                          value: firestoreQuota.quota.deletes.toLocaleString('pt-BR'),
                          limit: (
                            firestoreQuota.quota.activeDailyLimits?.deletes ??
                            firestoreQuota.quota.sparkDailyLimits.deletes
                          ).toLocaleString('pt-BR'),
                          pct: firestoreQuota.quota.sparkUsagePercent.deletes,
                        },
                        {
                          label: 'Armazenamento est.',
                          value: `${((firestoreQuota.quota.estimatedStorageBytes ?? 0) / 1024).toFixed(1)} KB`,
                          limit: '1 GiB',
                          pct: firestoreQuota.quota.sparkUsagePercent.storage ?? 0,
                        },
                        {
                          label: 'Transferência (egress)',
                          value: `${((firestoreQuota.quota.estimatedEgressBytes ?? 0) / 1024).toFixed(1)} KB`,
                          limit: '10 GiB/mês',
                          pct: firestoreQuota.quota.sparkUsagePercent.egress ?? 0,
                        },
                      ].map((meter) => {
                        const clamped = Math.min(100, Math.max(0, meter.pct));
                        const barColor =
                          meter.pct >= 95
                            ? 'bg-red-600'
                            : meter.pct >= 85
                              ? 'bg-orange-500'
                              : meter.pct >= 70
                                ? 'bg-amber-500'
                                : meter.pct >= 50
                                  ? 'bg-yellow-500'
                                  : 'bg-emerald-500';
                        return (
                          <div
                            key={meter.label}
                            className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 space-y-2"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-zinc-500">{meter.label}</span>
                              <span className="font-semibold tabular-nums">
                                {meter.pct.toFixed(2)}%
                              </span>
                            </div>
                            <p className="text-sm font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                              {meter.value}{' '}
                              <span className="text-[11px] font-normal text-zinc-500">
                                / {meter.limit}
                              </span>
                            </p>
                            <div className="h-1.5 w-full rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
                              <div className={`h-full ${barColor}`} style={{ width: `${clamped}%` }} />
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* Side-by-side reference: Spark Standard vs Blaze vs AI Shared Quota */}
                    <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 text-[11px] font-mono text-zinc-600 dark:text-zinc-400 space-y-1">
                      <p className="font-semibold text-zinc-900 dark:text-zinc-100">
                        Comparativo de planos (estimativas locais vs limites oficiais)
                      </p>
                      <p>
                        <strong>Spark Convencional (Standard gratuito):</strong> 50.000 reads/dia · 20.000 writes/dia · 20.000 deletes/dia · 1 GiB armazenamento · 10 GiB egresso/mês
                      </p>
                      <p>
                        <strong>Blaze (Pay-as-you-go — não ativado):</strong> inclui a mesma cota gratuita diária do Spark e cobra apenas excedentes por operação/armazenamento/rede.
                      </p>
                      <p>
                        <strong>AI Shared Quota (Enterprise Native — Referência Legada):</strong> 50.000 read units/dia · 40.000 write units/dia · 50.000 real-time update units/dia · 1 GiB compartilhado · 10 GiB egresso/mês
                      </p>
                      <p>
                        <strong>Limiares de alerta interno:</strong> 50% (info) · 70% (aviso) · 85% (alto) · 95% (crítico)
                      </p>
                    </div>

                    {/* Monthly projection & per-barbershop consumption */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-[11px] font-mono">
                      <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 px-3 py-2">
                        <span className="text-zinc-500 block">Projeção mensal (leituras)</span>
                        <strong className="text-sm tabular-nums text-zinc-900 dark:text-zinc-100">
                          {(firestoreQuota.quota.monthlyProjection?.estimatedMonthlyReads ?? firestoreQuota.quota.reads * 30).toLocaleString('pt-BR')}
                        </strong>
                      </div>
                      <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 px-3 py-2">
                        <span className="text-zinc-500 block">Projeção mensal (gravações)</span>
                        <strong className="text-sm tabular-nums text-zinc-900 dark:text-zinc-100">
                          {(firestoreQuota.quota.monthlyProjection?.estimatedMonthlyWrites ?? firestoreQuota.quota.writes * 30).toLocaleString('pt-BR')}
                        </strong>
                      </div>
                      <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 px-3 py-2">
                        <span className="text-zinc-500 block">Cache hit rate</span>
                        <strong className="text-sm tabular-nums text-zinc-900 dark:text-zinc-100">
                          {firestoreQuota.quota.cacheHitRatePct.toFixed(1)}%
                        </strong>
                      </div>
                      <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 px-3 py-2">
                        <span className="text-zinc-500 block">Status local (85%)</span>
                        <strong
                          className={`text-sm ${
                            firestoreQuota.quota.sparkSafeForHomolog
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-red-600 dark:text-red-400'
                          }`}
                        >
                          {firestoreQuota.quota.sparkSafeForHomolog ? 'Seguro (<85%)' : 'Atenção'}
                        </strong>
                      </div>
                    </div>

                    {firestoreQuota.quota.byTenant && Object.keys(firestoreQuota.quota.byTenant).length > 0 && (
                      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 space-y-2">
                        <p className="font-mono text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                          Consumo estimado por barbearia (tenant)
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 font-mono text-[11px]">
                          {Object.entries(firestoreQuota.quota.byTenant).slice(0, 9).map(([tenantKey, counts]) => (
                            <div
                              key={tenantKey}
                              className="rounded-lg border border-zinc-200 dark:border-zinc-800 px-3 py-1.5 flex items-center justify-between gap-2"
                            >
                              <span className="font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                                {tenantKey}
                              </span>
                              <span className="text-zinc-500 tabular-nums shrink-0">
                                R:{counts.reads} · W:{counts.writes} · D:{counts.deletes}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse min-w-[640px] font-mono text-[11px]">
                        <thead>
                          <tr className="border-b border-zinc-200 dark:border-zinc-800 uppercase tracking-wider text-zinc-500">
                            <th className="py-2 pr-3">Barbearias</th>
                            <th className="py-2 px-3 text-right">Reads/dia</th>
                            <th className="py-2 px-3 text-right">% Spark R</th>
                            <th className="py-2 px-3 text-right">Writes/dia</th>
                            <th className="py-2 px-3 text-right">% Spark W</th>
                            <th className="py-2 pl-3">Spark Gratuito</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                          {firestoreQuota.projections.map((row) => (
                            <tr key={row.shopCount}>
                              <td className="py-2 pr-3 font-semibold tabular-nums">
                                {row.shopCount}
                              </td>
                              <td className="py-2 px-3 text-right tabular-nums">
                                {row.estimatedDailyReads.toLocaleString('pt-BR')}
                              </td>
                              <td className="py-2 px-3 text-right tabular-nums">
                                {row.readUsagePctOfSpark.toFixed(1)}%
                              </td>
                              <td className="py-2 px-3 text-right tabular-nums">
                                {row.estimatedDailyWrites.toLocaleString('pt-BR')}
                              </td>
                              <td className="py-2 px-3 text-right tabular-nums">
                                {row.writeUsagePctOfSpark.toFixed(1)}%
                              </td>
                              <td className="py-2 pl-3">
                                <span
                                  className={
                                    row.withinSparkFreeTier
                                      ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                                      : 'text-amber-600 dark:text-amber-400 font-semibold'
                                  }
                                >
                                  {row.withinSparkFreeTier ? 'Dentro do limite' : `Excede (${row.limitingFactor})`}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                )}

                {/* Superadmin MFA & Individual Accounts */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <section className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-4">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <ShieldCheck className="h-4 w-4 text-zinc-700 dark:text-zinc-300" />
                        <h2 className="font-mono text-xs uppercase tracking-wider text-zinc-500">
                          MFA TOTP & Sessão Administrativa
                        </h2>
                      </div>
                      <button
                        type="button"
                        disabled={mfaBusy}
                        onClick={() => void handleRevokeAllAdminSessions()}
                        className="px-2.5 py-1 rounded-lg border border-red-500/30 text-[11px] font-mono text-red-600 dark:text-red-400 hover:bg-red-500/10"
                      >
                        Encerrar sessões
                      </button>
                    </div>

                    {currentAdminProfile ? (
                      <div className="space-y-3 text-xs">
                        <p className="text-zinc-600 dark:text-zinc-400">
                          Operador atual:{' '}
                          <strong className="text-zinc-900 dark:text-zinc-100">
                            {currentAdminProfile.name}
                          </strong>{' '}
                          ({currentAdminProfile.email}) · MFA{' '}
                          <strong
                            className={
                              currentAdminProfile.mfaEnabled
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-amber-600 dark:text-amber-400'
                            }
                          >
                            {currentAdminProfile.mfaEnabled ? 'Ativo' : 'Desativado'}
                          </strong>
                        </p>

                        {!currentAdminProfile.mfaEnabled && !mfaSetupData && (
                          <button
                            type="button"
                            disabled={mfaBusy}
                            onClick={() => void handleStartMfaSetup()}
                            className="px-4 py-2 rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 font-semibold"
                          >
                            Ativar MFA TOTP (Autenticador)
                          </button>
                        )}

                        {mfaSetupData && (
                          <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 space-y-3">
                            <p className="font-semibold">
                              1. Escaneie o QR Code no aplicativo autenticador:
                            </p>
                            <img
                              src={mfaSetupData.qrDataUrl}
                              alt="QR Code MFA TOTP"
                              className="w-36 h-36 rounded-lg border border-zinc-200 bg-white p-1"
                            />
                            <p className="font-mono text-[11px] text-zinc-500 break-all">
                              Chave manual: {mfaSetupData.manualSecret}
                            </p>
                            <div className="flex items-center gap-2">
                              <input
                                type="text"
                                inputMode="numeric"
                                value={mfaConfirmCode}
                                onChange={(e) => setMfaConfirmCode(e.target.value)}
                                placeholder="Código 6 dígitos"
                                className="flex-1 rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 px-3 py-2 font-mono text-xs"
                              />
                              <button
                                type="button"
                                disabled={mfaBusy}
                                onClick={() => void handleConfirmMfa()}
                                className="px-4 py-2 rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 text-xs font-semibold"
                              >
                                Confirmar MFA
                              </button>
                            </div>
                          </div>
                        )}

                        {mfaRecoveryCodes && (
                          <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 space-y-2">
                            <p className="font-semibold text-amber-800 dark:text-amber-300">
                              Códigos de recuperação (exibidos apenas uma vez):
                            </p>
                            <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px]">
                              {mfaRecoveryCodes.map((rc) => (
                                <span
                                  key={rc}
                                  className="px-2 py-1 rounded bg-white/80 dark:bg-zinc-950/70 border border-zinc-200 dark:border-zinc-800"
                                >
                                  {rc}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    ) : (
                      <p className="text-xs text-zinc-500">
                        Sessão via chave mestra de emergência. Provisione e entre com uma conta
                        administrativa individual para ativar MFA TOTP por operador.
                      </p>
                    )}
                  </section>

                  <section className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-4">
                    <div className="flex items-center gap-2">
                      <UserPlus className="h-4 w-4 text-zinc-700 dark:text-zinc-300" />
                      <h2 className="font-mono text-xs uppercase tracking-wider text-zinc-500">
                        Contas Administrativas Individuais ({adminAccountsList.length})
                      </h2>
                    </div>

                    <div className="divide-y divide-zinc-200 dark:divide-zinc-800 text-xs max-h-44 overflow-y-auto">
                      {adminAccountsList.length === 0 ? (
                        <p className="py-3 text-zinc-500">Nenhuma conta individual cadastrada.</p>
                      ) : (
                        adminAccountsList.map((a) => (
                          <div key={a.id} className="py-2 flex items-center justify-between gap-2">
                            <div>
                              <p className="font-semibold text-zinc-900 dark:text-zinc-100">
                                {a.name} ({a.role})
                              </p>
                              <p className="font-mono text-[11px] text-zinc-500">{a.email}</p>
                            </div>
                            <span
                              className={`font-mono text-[11px] ${
                                a.mfaEnabled
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-amber-600 dark:text-amber-400'
                              }`}
                            >
                              {a.mfaEnabled ? 'MFA ativo' : 'Sem MFA'}
                            </span>
                          </div>
                        ))
                      )}
                    </div>

                    <form
                      onSubmit={handleCreateAdminAccount}
                      className="pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-2.5 text-xs"
                    >
                      <p className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                        Novo operador administrativo
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                          type="text"
                          required
                          value={newAdminName}
                          onChange={(e) => setNewAdminName(e.target.value)}
                          placeholder="Nome completo"
                          className="rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 px-3 py-2"
                        />
                        <input
                          type="email"
                          required
                          value={newAdminEmail}
                          onChange={(e) => setNewAdminEmail(e.target.value)}
                          placeholder="E-mail"
                          className="rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 px-3 py-2"
                        />
                        <input
                          type="password"
                          required
                          value={newAdminPass}
                          onChange={(e) => setNewAdminPass(e.target.value)}
                          placeholder="Senha forte"
                          className="rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 px-3 py-2"
                        />
                        <select
                          value={newAdminRole}
                          onChange={(e) =>
                            setNewAdminRole(e.target.value as 'global_admin' | 'support_ops')
                          }
                          aria-label="Papel do operador"
                          className="rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 px-3 py-2"
                        >
                          <option value="support_ops">Operações & Suporte</option>
                          <option value="global_admin">Administrador Global</option>
                        </select>
                      </div>
                      <button
                        type="submit"
                        disabled={creatingAdmin}
                        className="px-4 py-2 rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 font-semibold disabled:opacity-50"
                      >
                        {creatingAdmin ? 'Criando...' : 'Criar conta administrativa'}
                      </button>
                    </form>
                  </section>
                </div>
              </>
            ) : null}
          </div>
        )}

        {tab === 'logs' && (
          <div className="space-y-6">
            {logsPayload && logsPayload.alerts.length > 0 && (
              <section className="rounded-2xl border border-red-500/30 bg-red-500/8 p-4 space-y-2">
                <div className="flex items-center gap-2 text-xs font-mono font-semibold text-red-700 dark:text-red-400">
                  <AlertTriangle className="h-4 w-4" />
                  Alertas recentes (error/critical nas últimas 24h)
                </div>
                <div className="space-y-1 text-xs font-mono">
                  {logsPayload.alerts.slice(0, 5).map((a) => (
                    <p key={a.id} className="text-zinc-800 dark:text-zinc-200 truncate">
                      [{a.level.toUpperCase()}] {a.category}: {a.message}{' '}
                      {a.route ? `(${a.route})` : ''}
                    </p>
                  ))}
                </div>
              </section>
            )}

            <section className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl overflow-hidden">
              <div className="p-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-2 flex-1">
                  <input
                    type="text"
                    value={logSearch}
                    onChange={(e) => {
                      setLogSearch(e.target.value);
                      setLogPage(1);
                    }}
                    placeholder="Buscar por mensagem, rota ou correlationId"
                    aria-label="Buscar nos logs"
                    className="flex-1 min-w-[200px] max-w-xs rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 px-3 py-2 text-xs"
                  />
                  <select
                    value={logLevelFilter}
                    onChange={(e) => {
                      setLogLevelFilter(e.target.value);
                      setLogPage(1);
                    }}
                    aria-label="Filtrar por severidade"
                    className="rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 px-3 py-2 text-xs"
                  >
                    <option value="all">Todas severidades</option>
                    <option value="critical">Critical</option>
                    <option value="error">Error</option>
                    <option value="warn">Warn</option>
                    <option value="info">Info</option>
                  </select>
                  <select
                    value={logCategoryFilter}
                    onChange={(e) => {
                      setLogCategoryFilter(e.target.value);
                      setLogPage(1);
                    }}
                    aria-label="Filtrar por categoria"
                    className="rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 px-3 py-2 text-xs"
                  >
                    <option value="all">Todas categorias</option>
                    <option value="auth">Auth</option>
                    <option value="webhook">Webhook</option>
                    <option value="billing">Billing</option>
                    <option value="email">Email</option>
                    <option value="superadmin">Superadmin</option>
                    <option value="http">HTTP</option>
                    <option value="system">System</option>
                  </select>
                </div>
                <span className="font-mono text-[11px] text-zinc-500 tabular-nums">
                  {logsPayload ? `${logsPayload.total} registros` : '—'}
                </span>
              </div>

              {logsLoading && !logsPayload ? (
                <p className="p-8 text-center text-sm text-zinc-500">Carregando logs...</p>
              ) : !logsPayload || logsPayload.logs.length === 0 ? (
                <p className="p-8 text-center text-sm text-zinc-500">
                  Nenhum evento encontrado para os filtros aplicados.
                </p>
              ) : (
                <div className="divide-y divide-zinc-200 dark:divide-zinc-800 font-mono text-xs">
                  {logsPayload.logs.map((l) => (
                    <div key={l.id} className="px-4 py-3 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span
                          className={`font-semibold ${
                            l.level === 'critical' || l.level === 'error'
                              ? 'text-red-600 dark:text-red-400'
                              : l.level === 'warn'
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-zinc-800 dark:text-zinc-200'
                          }`}
                        >
                          [{l.level.toUpperCase()}] {l.category}
                          {l.route ? ` · ${l.method || 'REQ'} ${l.route}` : ''}
                          {l.statusCode ? ` (${l.statusCode})` : ''}
                        </span>
                        <span className="text-[11px] text-zinc-500 tabular-nums">
                          {new Intl.DateTimeFormat('pt-BR', {
                            dateStyle: 'short',
                            timeStyle: 'medium',
                          }).format(new Date(l.createdAt))}
                        </span>
                      </div>
                      <p className="text-zinc-700 dark:text-zinc-300">{l.message}</p>
                      {l.correlationId && (
                        <p className="text-[10px] text-zinc-500">correlationId: {l.correlationId}</p>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {logsPayload && logsPayload.total > logsPayload.pageSize && (
                <div className="px-4 py-3 border-t border-zinc-200 dark:border-zinc-800 flex items-center justify-between text-xs font-mono">
                  <button
                    type="button"
                    disabled={logPage <= 1}
                    onClick={() => setLogPage((p) => Math.max(1, p - 1))}
                    className="px-3 py-1 rounded-lg border border-zinc-200 dark:border-zinc-800 disabled:opacity-40"
                  >
                    Anterior
                  </button>
                  <span>
                    Página {logsPayload.page} de{' '}
                    {Math.max(1, Math.ceil(logsPayload.total / logsPayload.pageSize))}
                  </span>
                  <button
                    type="button"
                    disabled={logPage * logsPayload.pageSize >= logsPayload.total}
                    onClick={() => setLogPage((p) => p + 1)}
                    className="px-3 py-1 rounded-lg border border-zinc-200 dark:border-zinc-800 disabled:opacity-40"
                  >
                    Próxima
                  </button>
                </div>
              )}
            </section>

            {/* Client Errors */}
            {logsPayload && logsPayload.clientErrors.length > 0 && (
              <section className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl overflow-hidden">
                <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800">
                  <h3 className="font-mono text-xs uppercase tracking-wider text-zinc-500">
                    Erros recentes reportados pelo frontend ({logsPayload.clientErrors.length})
                  </h3>
                </div>
                <div className="divide-y divide-zinc-200 dark:divide-zinc-800 font-mono text-xs">
                  {logsPayload.clientErrors.slice(0, 10).map((c) => (
                    <div key={c.id} className="px-4 py-2.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                          [{c.severity.toUpperCase()}] {c.message}
                        </p>
                        <p className="text-[11px] text-zinc-500">
                          {c.route || '/'} {c.correlationId ? `· ${c.correlationId}` : ''}
                        </p>
                      </div>
                      <span className="text-[11px] text-zinc-500 tabular-nums shrink-0">
                        {new Intl.DateTimeFormat('pt-BR', {
                          dateStyle: 'short',
                          timeStyle: 'short',
                        }).format(new Date(c.createdAt))}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}
      </main>

      {/* Tenant Detail Drawer */}
      <Modal
        open={detailId !== null}
        onClose={() => {
          setDetailId(null);
          setDetail(null);
        }}
        variant="drawer"
        title={detail?.barbershop.name || 'Detalhes do estabelecimento'}
        description={detail ? `/b/${detail.barbershop.slug}` : undefined}
      >
        {loadingDetail || !detail ? (
          <p className="py-10 text-center text-sm text-zinc-500">Carregando...</p>
        ) : (
          <div className="space-y-6">
            <div className="divide-y divide-zinc-200 dark:divide-zinc-800 text-sm">
              <div className="py-2.5 flex justify-between gap-4">
                <span className="text-zinc-500">Proprietário</span>
                <span className="font-medium text-right">{detail.owner?.name || '—'}</span>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <span className="text-zinc-500">E-mail</span>
                <span className="font-mono text-xs text-right">{detail.owner?.email || '—'}</span>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <span className="text-zinc-500">Cidade</span>
                <span className="text-right">
                  {[detail.barbershop.city, detail.barbershop.state].filter(Boolean).join(', ') || '—'}
                </span>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <span className="text-zinc-500">Página pública</span>
                <button
                  type="button"
                  onClick={() => onNavigate(`/b/${detail.barbershop.slug}`)}
                  className="inline-flex items-center gap-1 font-mono text-xs text-zinc-900 dark:text-zinc-100 hover:underline"
                >
                  Abrir <ExternalLink className="h-3 w-3" />
                </button>
              </div>
            </div>

            <div className="space-y-4 pt-2 border-t border-zinc-200 dark:border-zinc-800">
              <h3 className="font-mono text-xs uppercase tracking-wider text-zinc-500">
                Gerenciar assinatura
              </h3>
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-xs text-zinc-500">Plano</span>
                  <select
                    value={editPlan}
                    onChange={(e) => setEditPlan(e.target.value as PlanType)}
                    className="korte-input mt-1 w-full rounded-xl px-3 py-2 text-xs"
                  >
                    <option value="trial">Avaliação</option>
                    <option value="monthly">Mensal</option>
                    <option value="annual">Anual</option>
                  </select>
                </label>
                <label className="block">
                  <span className="text-xs text-zinc-500">Status</span>
                  <select
                    value={editStatus}
                    onChange={(e) => setEditStatus(e.target.value as SubscriptionStatus)}
                    className="korte-input mt-1 w-full rounded-xl px-3 py-2 text-xs"
                  >
                    <option value="active">Ativa</option>
                    <option value="trialing">Teste</option>
                    <option value="pending">Pendente</option>
                    <option value="past_due">Em atraso</option>
                    <option value="expired">Vencida</option>
                    <option value="canceled">Cancelada</option>
                  </select>
                </label>
              </div>
              <label className="block">
                <span className="text-xs text-zinc-500">Estender vigência (dias, opcional)</span>
                <input
                  type="number"
                  min={1}
                  max={365}
                  value={extendDays}
                  onChange={(e) => setExtendDays(e.target.value)}
                  placeholder="Ex.: 30"
                  className="korte-input mt-1 w-full rounded-xl px-3 py-2 text-xs tabular-nums"
                />
              </label>
              <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={editPublished}
                  onChange={(e) => setEditPublished(e.target.checked)}
                  className="accent-zinc-900 dark:accent-zinc-100"
                />
                Página pública visível
              </label>
              <button
                type="button"
                disabled={savingDetail}
                onClick={() => void handleSaveDetail()}
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 text-xs font-semibold hover:opacity-90 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                {savingDetail ? 'Salvando...' : 'Salvar alterações'}
              </button>
            </div>

            <div className="space-y-2 pt-2 border-t border-zinc-200 dark:border-zinc-800">
              <h3 className="font-mono text-xs uppercase tracking-wider text-zinc-500">
                Cobranças ({detail.payments.length})
              </h3>
              {detail.payments.length === 0 ? (
                <p className="text-xs text-zinc-500">Sem pagamentos registrados.</p>
              ) : (
                <div className="divide-y divide-zinc-200 dark:divide-zinc-800 font-mono text-xs">
                  {detail.payments.map((p) => (
                    <div key={p.id} className="py-2 flex items-center justify-between gap-2">
                      <span>
                        {new Intl.DateTimeFormat('pt-BR').format(new Date(p.createdAt))} ·{' '}
                        {p.plan === 'annual' ? 'anual' : 'mensal'}
                      </span>
                      <span className="tabular-nums">
                        {p.status} · {formatCurrencyBRL(p.amountCents)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
