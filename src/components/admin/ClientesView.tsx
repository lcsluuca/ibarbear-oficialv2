import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Search,
  UserPlus,
  SlidersHorizontal,
  MessageCircle,
  ChevronRight,
  Users,
  Sparkles,
  Repeat,
  UserX,
  Cake,
  CalendarClock,
  TrendingUp,
  Receipt,
  AlertTriangle,
} from 'lucide-react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from 'recharts';
import { apiRequest, ApiError } from '../../lib/api.ts';
import {
  buildClientSummaries,
  computeCrmDashboard,
  resolveCrmConfig,
  SEGMENT_LABELS,
} from '../../utils/crm.ts';
import {
  formatCurrencyBRL,
  formatDateShortBR,
  formatPhoneBR,
} from '../../utils/scheduling.ts';
import { Avatar } from '../ui/Avatar.tsx';
import { Modal } from '../ui/Modal.tsx';
import { ClientProfileView } from './ClientProfileView.tsx';
import { WhatsAppComposerModal } from './WhatsAppComposerModal.tsx';
import type {
  ClientSegment,
  ClientSummary,
  CrmConfig,
  WorkspacePayload,
} from '../../types/index.ts';

interface ClientesViewProps {
  workspace: WorkspacePayload;
  crmVersion?: number;
  onRefresh: () => Promise<void>;
  onNewAppointmentForClient: (client: {
    name: string;
    whatsapp: string;
    email?: string | null;
  }) => void;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}

const SEGMENT_FILTER_ORDER: ClientSegment[] = [
  'new',
  'recurring',
  'vip',
  'return_soon',
  'at_risk',
  'inactive',
  'birthday',
];

const PIE_COLORS = ['#6842FF', '#A99BFF'];

export function ClientesView({
  workspace,
  crmVersion = 0,
  onRefresh,
  onNewAppointmentForClient,
  onToast,
}: ClientesViewProps) {
  const crmConfig = useMemo(
    () => resolveCrmConfig(workspace.barbershop.crmConfigJson),
    [workspace.barbershop.crmConfigJson],
  );

  const summaries = useMemo(
    () =>
      buildClientSummaries({
        clients: workspace.clients || [],
        appointments: workspace.appointments,
        professionals: workspace.professionals,
        config: crmConfig,
      }),
    [workspace.clients, workspace.appointments, workspace.professionals, crmConfig],
  );

  const dashboard = useMemo(() => computeCrmDashboard(summaries), [summaries]);

  const [selectedClientId, setSelectedClientId] = useState<number | null>(null);
  const [search, setSearch] = useState('');
  const [segmentFilter, setSegmentFilter] = useState<'all' | ClientSegment>('all');
  const [profFilter, setProfFilter] = useState<'all' | number>('all');
  const [consentFilter, setConsentFilter] = useState<'all' | 'yes' | 'no'>('all');
  const [tagFilter, setTagFilter] = useState('');

  const [createOpen, setCreateOpen] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [waClient, setWaClient] = useState<ClientSummary | null>(null);

  const [createForm, setCreateForm] = useState({
    name: '',
    whatsapp: '',
    email: '',
    birthDate: '',
    preferences: '',
    appointmentRemindersConsent: true,
    promoConsent: false,
    photoConsent: false,
    tagsText: '',
  });
  const [creating, setCreating] = useState(false);

  // DEF-003: sync CRM immediately whenever external mutations bump crmVersion
  useEffect(() => {
    if (crmVersion > 0) {
      void onRefresh();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [crmVersion]);

  const [cfgForm, setCfgForm] = useState<CrmConfig>(crmConfig);
  const [savingCfg, setSavingCfg] = useState(false);

  const allTags = useMemo(() => {
    const set = new Set<string>(crmConfig.customTags);
    for (const c of summaries) {
      for (const t of c.tagsJson) set.add(t);
    }
    return [...set].sort();
  }, [crmConfig.customTags, summaries]);

  const filteredClients = useMemo(() => {
    const q = search.trim().toLowerCase();
    const digits = q.replace(/\D/g, '');
    return summaries.filter((c) => {
      if (q) {
        const matchesName = c.name.toLowerCase().includes(q);
        const matchesPhone = digits.length >= 2 && c.normalizedPhone.includes(digits);
        const matchesEmail = c.email?.toLowerCase().includes(q) ?? false;
        const matchesTag = c.tagsJson.some((t) => t.toLowerCase().includes(q));
        if (!matchesName && !matchesPhone && !matchesEmail && !matchesTag) return false;
      }
      if (segmentFilter !== 'all' && !c.segments.includes(segmentFilter)) return false;
      if (profFilter !== 'all' && c.favoriteProfessionalId !== profFilter) return false;
      if (consentFilter === 'yes' && !c.promoConsent) return false;
      if (consentFilter === 'no' && c.promoConsent) return false;
      if (tagFilter && !c.tagsJson.includes(tagFilter)) return false;
      return true;
    });
  }, [summaries, search, segmentFilter, profFilter, consentFilter, tagFilter]);

  const selectedSummary =
    selectedClientId !== null ? summaries.find((c) => c.id === selectedClientId) ?? null : null;

  if (selectedSummary) {
    return (
      <ClientProfileView
        summary={selectedSummary}
        crmVersion={crmVersion}
        barbershop={workspace.barbershop}
        crmConfig={crmConfig}
        professionals={workspace.professionals}
        onBack={() => setSelectedClientId(null)}
        onClientUpdated={onRefresh}
        onClientDeleted={onRefresh}
        onNewAppointment={onNewAppointmentForClient}
        onToast={onToast}
      />
    );
  }

  const handleCreateClient = async (e: FormEvent) => {
    e.preventDefault();
    setCreating(true);
    try {
      const tags = createForm.tagsText
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 20);
      await apiRequest('/api/clients', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          name: createForm.name,
          whatsapp: createForm.whatsapp,
          email: createForm.email || null,
          birthDate: createForm.birthDate || null,
          preferences: createForm.preferences,
          appointmentRemindersConsent: createForm.appointmentRemindersConsent,
          promoConsent: createForm.promoConsent,
          photoConsent: createForm.photoConsent,
          consentSource: 'admin_create',
          tagsJson: tags,
        }),
      });
      setCreateOpen(false);
      setCreateForm({
        name: '',
        whatsapp: '',
        email: '',
        birthDate: '',
        preferences: '',
        appointmentRemindersConsent: true,
        promoConsent: false,
        photoConsent: false,
        tagsText: '',
      });
      onToast('success', 'Cliente cadastrado.');
      await onRefresh();
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao cadastrar cliente.');
    } finally {
      setCreating(false);
    }
  };

  const handleSaveConfig = async (e: FormEvent) => {
    e.preventDefault();
    setSavingCfg(true);
    try {
      await apiRequest('/api/clients/config', {
        method: 'PATCH',
        requireAuth: true,
        body: JSON.stringify(cfgForm),
      });
      setConfigOpen(false);
      onToast('success', 'Regras e modelos de WhatsApp atualizados.');
      await onRefresh();
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao salvar configurações.');
    } finally {
      setSavingCfg(false);
    }
  };

  const kpis = [
    { label: 'Total de clientes', value: String(dashboard.totalClients), icon: Users },
    { label: 'Novos no mês', value: String(dashboard.newThisMonth), icon: Sparkles },
    { label: 'Recorrentes', value: String(dashboard.recurringCount), icon: Repeat },
    { label: 'Inativos', value: String(dashboard.inactiveCount), icon: UserX },
    { label: 'Aniversariantes do mês', value: String(dashboard.birthdaysThisMonth), icon: Cake },
    { label: 'Próximos do retorno', value: String(dashboard.returnSoonCount), icon: CalendarClock },
    { label: 'Taxa de retenção', value: `${dashboard.retentionRate}%`, icon: TrendingUp },
    {
      label: 'Ticket médio / cliente',
      value: formatCurrencyBRL(dashboard.averageTicketPerClientCents),
      icon: Receipt,
    },
  ];

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.08em] text-[#6842FF]">
            CRM inteligente
          </p>
          <h1 className="font-display text-3xl font-bold tracking-tight mt-1">Clientes</h1>
          <p className="text-sm text-[var(--korte-muted)] mt-1">
            Relacionamento, frequência de retorno, histórico completo e mensagens personalizadas.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              setCfgForm(crmConfig);
              setConfigOpen(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--korte-border)] bg-[var(--korte-surface)] px-4 py-2 text-xs font-semibold hover:bg-[var(--korte-surface-2)] cursor-pointer"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Regras e modelos
          </button>
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-full bg-[#141416] dark:bg-white text-white dark:text-[#141416] px-4 py-2 text-xs font-semibold hover:bg-[#6842FF] hover:text-white transition-colors cursor-pointer"
          >
            <UserPlus className="h-3.5 w-3.5" />
            Novo cliente
          </button>
        </div>
      </div>

      {/* 8 Real KPIs */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3.5">
        {kpis.map((kpi) => {
          const Icon = kpi.icon;
          return (
            <div
              key={kpi.label}
              className="rounded-3xl border border-[var(--korte-border)] bg-[var(--korte-surface)] p-5 flex flex-col justify-between gap-3"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[var(--korte-muted)]">{kpi.label}</span>
                <Icon className="h-4 w-4 text-[#6842FF] shrink-0" strokeWidth={1.75} />
              </div>
              <p className="font-display text-2xl font-bold tabular-nums tracking-tight">
                {kpi.value}
              </p>
            </div>
          );
        })}
      </div>

      {/* 3 Interactive Charts */}
      <div className="grid gap-5 lg:grid-cols-3">
        <div className="rounded-3xl border border-[var(--korte-border)] bg-[var(--korte-surface)] p-5 space-y-3">
          <div>
            <h3 className="font-display text-sm font-bold">Crescimento da base</h3>
            <p className="text-xs text-[var(--korte-muted)]">Evolução acumulada nos últimos 6 meses</p>
          </div>
          <div className="h-48 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={dashboard.growthSeries} margin={{ top: 6, right: 8, left: -24, bottom: 0 }}>
                <defs>
                  <linearGradient id="ibarbearCrmGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#6842FF" stopOpacity={0.28} />
                    <stop offset="95%" stopColor="#6842FF" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.15} vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} axisLine={false} tickLine={false} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} axisLine={false} tickLine={false} />
                <Tooltip
                  contentStyle={{
                    borderRadius: '14px',
                    border: '1px solid rgba(20,20,22,0.08)',
                    fontSize: '12px',
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="total"
                  name="Total"
                  stroke="#6842FF"
                  strokeWidth={2.2}
                  fill="url(#ibarbearCrmGrad)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-3xl border border-[var(--korte-border)] bg-[var(--korte-surface)] p-5 space-y-3">
          <div>
            <h3 className="font-display text-sm font-bold">Frequência de retorno</h3>
            <p className="text-xs text-[var(--korte-muted)]">Intervalo médio entre atendimentos concluídos</p>
          </div>
          <div className="h-48 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={dashboard.frequencyDistribution} margin={{ top: 6, right: 8, left: -24, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.15} vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 10 }} axisLine={false} tickLine={false} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} axisLine={false} tickLine={false} />
                <Tooltip
                  contentStyle={{
                    borderRadius: '14px',
                    border: '1px solid rgba(20,20,22,0.08)',
                    fontSize: '12px',
                  }}
                />
                <Bar dataKey="count" name="Clientes" fill="#6842FF" radius={[8, 8, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-3xl border border-[var(--korte-border)] bg-[var(--korte-surface)] p-5 space-y-3">
          <div>
            <h3 className="font-display text-sm font-bold">Novos x recorrentes</h3>
            <p className="text-xs text-[var(--korte-muted)]">Proporção entre 1 visita e retorno confirmado</p>
          </div>
          <div className="h-48 w-full flex items-center">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={dashboard.newVsRecurring}
                  dataKey="value"
                  nameKey="label"
                  innerRadius={48}
                  outerRadius={72}
                  paddingAngle={4}
                >
                  {dashboard.newVsRecurring.map((_, i) => (
                    <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip
                  contentStyle={{
                    borderRadius: '14px',
                    border: '1px solid rgba(20,20,22,0.08)',
                    fontSize: '12px',
                  }}
                />
              </PieChart>
            </ResponsiveContainer>
            <div className="space-y-2 pr-2 shrink-0 text-xs">
              {dashboard.newVsRecurring.map((item, i) => (
                <div key={item.label} className="flex items-center gap-2">
                  <span
                    className="h-2.5 w-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: PIE_COLORS[i % PIE_COLORS.length] }}
                  />
                  <div>
                    <p className="font-semibold tabular-nums">{item.value}</p>
                    <p className="text-[10px] text-[var(--korte-muted)]">{item.label.split(' (')[0]}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Filters + Search */}
      <div className="space-y-3">
        <div className="flex flex-col md:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="h-4 w-4 text-[var(--korte-muted)] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar por nome, telefone, e-mail ou tag..."
              className="korte-input w-full rounded-full pl-10 pr-4 py-2.5 text-sm"
            />
          </div>
          <select
            aria-label="Filtrar por profissional"
            value={profFilter}
            onChange={(e) => setProfFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))}
            className="korte-input rounded-full px-4 py-2.5 text-xs font-semibold"
          >
            <option value="all">Todos os profissionais</option>
            {workspace.professionals.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <select
            aria-label="Filtrar por consentimento"
            value={consentFilter}
            onChange={(e) => setConsentFilter(e.target.value as 'all' | 'yes' | 'no')}
            className="korte-input rounded-full px-4 py-2.5 text-xs font-semibold"
          >
            <option value="all">Todos os consentimentos</option>
            <option value="yes">Aceita WhatsApp</option>
            <option value="no">Sem consentimento promo</option>
          </select>
          {allTags.length > 0 && (
            <select
              aria-label="Filtrar por tag"
              value={tagFilter}
              onChange={(e) => setTagFilter(e.target.value)}
              className="korte-input rounded-full px-4 py-2.5 text-xs font-semibold"
            >
              <option value="">Todas as tags</option>
              {allTags.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
          <button
            type="button"
            onClick={() => setSegmentFilter('all')}
            className={`rounded-full px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
              segmentFilter === 'all'
                ? 'bg-[#141416] text-white dark:bg-white dark:text-[#141416]'
                : 'bg-[var(--korte-surface-2)] text-[var(--korte-muted)] hover:text-[var(--korte-text)]'
            }`}
          >
            Todos ({summaries.length})
          </button>
          {SEGMENT_FILTER_ORDER.map((seg) => {
            const count = summaries.filter((c) => c.segments.includes(seg)).length;
            const active = segmentFilter === seg;
            return (
              <button
                key={seg}
                type="button"
                onClick={() => setSegmentFilter(seg)}
                className={`rounded-full px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#6842FF] text-white'
                    : 'bg-[var(--korte-surface-2)] text-[var(--korte-muted)] hover:text-[var(--korte-text)]'
                }`}
              >
                {SEGMENT_LABELS[seg]} ({count})
              </button>
            );
          })}
        </div>
      </div>

      {/* Client Table / List */}
      <div className="rounded-3xl border border-[var(--korte-border)] bg-[var(--korte-surface)] overflow-hidden">
        {filteredClients.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <p className="font-display text-base font-bold">Nenhum cliente encontrado</p>
            <p className="text-xs text-[var(--korte-muted)]">
              Ajuste os filtros ou cadastre um novo cliente. Reservas públicas e internas criam o
              cadastro automaticamente.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[740px]">
              <thead>
                <tr className="border-b border-[var(--korte-border)] text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--korte-muted)]">
                  <th className="py-3.5 px-5">Cliente</th>
                  <th className="py-3.5 px-4">Segmentos</th>
                  <th className="py-3.5 px-4">Última visita</th>
                  <th className="py-3.5 px-4">Frequência</th>
                  <th className="py-3.5 px-4 text-right">Concluídos</th>
                  <th className="py-3.5 px-4 text-right">Total gasto</th>
                  <th className="py-3.5 px-5 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--korte-border)] text-sm">
                {filteredClients.map((c) => (
                  <tr
                    key={c.id}
                    onClick={() => setSelectedClientId(c.id)}
                    className="hover:bg-[var(--korte-surface-2)]/60 transition-colors cursor-pointer"
                  >
                    <td className="py-3.5 px-5">
                      <div className="flex items-center gap-3">
                        <Avatar src={c.photoUrl} name={c.name} size="sm" rounded="full" />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <p className="font-semibold truncate">{c.name}</p>
                            {c.sharedPhoneFlag && (
                              <span title="Telefone compartilhado">
                                <AlertTriangle className="h-3.5 w-3.5 text-[#F5A524]" />
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-[var(--korte-muted)] tabular-nums">
                            {formatPhoneBR(c.whatsapp)}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="flex flex-wrap gap-1">
                        {c.segments.slice(0, 2).map((seg) => (
                          <span
                            key={seg}
                            className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[#EAE5FF] text-[#6842FF] dark:bg-[#6842FF]/20 dark:text-[#C4B5FD]"
                          >
                            {SEGMENT_LABELS[seg]}
                          </span>
                        ))}
                        {c.segments.length > 2 && (
                          <span className="text-[10px] font-semibold text-[var(--korte-muted)]">
                            +{c.segments.length - 2}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-xs tabular-nums">
                      {c.lastVisitDate ? formatDateShortBR(c.lastVisitDate) : '—'}
                    </td>
                    <td className="py-3.5 px-4 text-xs tabular-nums">
                      {c.averageFrequencyDays ? `${c.averageFrequencyDays}d` : '—'}
                    </td>
                    <td className="py-3.5 px-4 text-right text-xs font-semibold tabular-nums">
                      {c.completedCount}
                    </td>
                    <td className="py-3.5 px-4 text-right text-xs font-bold tabular-nums">
                      {formatCurrencyBRL(c.totalSpentCents)}
                    </td>
                    <td
                      className="py-3.5 px-5 text-right"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          aria-label={`Enviar WhatsApp para ${c.name}`}
                          onClick={() => setWaClient(c)}
                          className="p-2 rounded-full text-[#16A875] hover:bg-[#16A875]/10 transition-colors cursor-pointer"
                        >
                          <MessageCircle className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Abrir perfil de ${c.name}`}
                          onClick={() => setSelectedClientId(c.id)}
                          className="p-2 rounded-full text-[var(--korte-muted)] hover:text-[var(--korte-text)] hover:bg-[var(--korte-surface-2)] cursor-pointer"
                        >
                          <ChevronRight className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create Client Modal */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Novo cliente"
        description="Cadastre manualmente um cliente. Novos agendamentos também criam o perfil automaticamente."
      >
        <form onSubmit={handleCreateClient} className="space-y-4">
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-semibold text-[var(--korte-muted)]">Nome completo</label>
              <input
                required
                value={createForm.name}
                onChange={(e) => setCreateForm((f) => ({ ...f, name: e.target.value }))}
                className="korte-input w-full rounded-xl px-3.5 py-2 text-sm mt-1"
              />
            </div>
            <div>
              <label className="text-xs font-semibold text-[var(--korte-muted)]">WhatsApp</label>
              <input
                required
                value={createForm.whatsapp}
                onChange={(e) => setCreateForm((f) => ({ ...f, whatsapp: e.target.value }))}
                placeholder="(11) 99999-0000"
                className="korte-input w-full rounded-xl px-3.5 py-2 text-sm mt-1"
              />
            </div>
            <div>
              <label className="text-xs font-semibold text-[var(--korte-muted)]">E-mail (opcional)</label>
              <input
                type="email"
                value={createForm.email}
                onChange={(e) => setCreateForm((f) => ({ ...f, email: e.target.value }))}
                className="korte-input w-full rounded-xl px-3.5 py-2 text-sm mt-1"
              />
            </div>
            <div>
              <label className="text-xs font-semibold text-[var(--korte-muted)]">Aniversário (opcional)</label>
              <input
                type="date"
                value={createForm.birthDate}
                onChange={(e) => setCreateForm((f) => ({ ...f, birthDate: e.target.value }))}
                className="korte-input w-full rounded-xl px-3.5 py-2 text-sm mt-1"
              />
            </div>
          </div>
          <div>
            <label className="text-xs font-semibold text-[var(--korte-muted)]">Preferências</label>
            <textarea
              rows={2}
              value={createForm.preferences}
              onChange={(e) => setCreateForm((f) => ({ ...f, preferences: e.target.value }))}
              placeholder="Ex.: Corte degradê, prefere horários pela manhã."
              className="korte-input w-full rounded-xl px-3.5 py-2 text-sm mt-1"
            />
          </div>
          <div>
            <label className="text-xs font-semibold text-[var(--korte-muted)]">Tags (vírgula)</label>
            <input
              value={createForm.tagsText}
              onChange={(e) => setCreateForm((f) => ({ ...f, tagsText: e.target.value }))}
              placeholder="Ex.: VIP, Barba cheia"
              className="korte-input w-full rounded-xl px-3.5 py-2 text-sm mt-1"
            />
          </div>
          <div className="space-y-2 rounded-2xl bg-[#F0F0F2]/60 dark:bg-white/5 p-3.5 text-xs">
            <p className="font-semibold text-[var(--korte-muted)] uppercase tracking-wider text-[10px]">
              Consentimentos independentes (LGPD)
            </p>
            <label className="flex items-center gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={createForm.appointmentRemindersConsent}
                onChange={(e) =>
                  setCreateForm((f) => ({ ...f, appointmentRemindersConsent: e.target.checked }))
                }
                className="accent-[#6842FF]"
              />
              Lembretes de agendamento
            </label>
            <label className="flex items-center gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={createForm.promoConsent}
                onChange={(e) => setCreateForm((f) => ({ ...f, promoConsent: e.target.checked }))}
                className="accent-[#6842FF]"
              />
              Comunicações promocionais (padrão desmarcado)
            </label>
            <label className="flex items-center gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={createForm.photoConsent}
                onChange={(e) => setCreateForm((f) => ({ ...f, photoConsent: e.target.checked }))}
                className="accent-[#6842FF]"
              />
              Registro e uso de fotos do corte
            </label>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="rounded-full border border-[var(--korte-border)] px-4 py-2 text-xs font-semibold cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={creating}
              className="rounded-full bg-[#6842FF] text-white px-5 py-2 text-xs font-semibold cursor-pointer"
            >
              {creating ? 'Salvando...' : 'Cadastrar cliente'}
            </button>
          </div>
        </form>
      </Modal>

      {/* CRM Config & WhatsApp Templates Modal */}
      <Modal
        open={configOpen}
        onClose={() => setConfigOpen(false)}
        title="Regras e modelos de WhatsApp"
        description="Ajuste a segmentação automática e personalize os textos com {nome_cliente}, {barbearia}, {link_agendamento}, {profissional}, {data} e {horario}."
      >
        <form onSubmit={handleSaveConfig} className="space-y-4">
          <div className="grid grid-cols-2 gap-3 text-xs">
            <label className="space-y-1">
              <span className="font-semibold text-[var(--korte-muted)]">Visitas p/ Recorrente</span>
              <input
                type="number"
                min={2}
                max={20}
                value={cfgForm.recurringMinVisits}
                onChange={(e) =>
                  setCfgForm((f) => ({ ...f, recurringMinVisits: Number(e.target.value) }))
                }
                className="korte-input w-full rounded-xl px-3 py-2 text-sm"
              />
            </label>
            <label className="space-y-1">
              <span className="font-semibold text-[var(--korte-muted)]">Janela Recorrente (dias)</span>
              <input
                type="number"
                min={15}
                max={365}
                value={cfgForm.recurringWindowDays}
                onChange={(e) =>
                  setCfgForm((f) => ({ ...f, recurringWindowDays: Number(e.target.value) }))
                }
                className="korte-input w-full rounded-xl px-3 py-2 text-sm"
              />
            </label>
            <label className="space-y-1">
              <span className="font-semibold text-[var(--korte-muted)]">Dias p/ Inativo</span>
              <input
                type="number"
                min={15}
                max={365}
                value={cfgForm.inactiveDays}
                onChange={(e) =>
                  setCfgForm((f) => ({ ...f, inactiveDays: Number(e.target.value) }))
                }
                className="korte-input w-full rounded-xl px-3 py-2 text-sm"
              />
            </label>
            <label className="space-y-1">
              <span className="font-semibold text-[var(--korte-muted)]">Antecedência Retorno (dias)</span>
              <input
                type="number"
                min={1}
                max={30}
                value={cfgForm.returnSoonWindowDays}
                onChange={(e) =>
                  setCfgForm((f) => ({ ...f, returnSoonWindowDays: Number(e.target.value) }))
                }
                className="korte-input w-full rounded-xl px-3 py-2 text-sm"
              />
            </label>
          </div>

          <div className="space-y-3 pt-2 border-t border-[var(--korte-border)]">
            <div>
              <label className="text-xs font-semibold text-[var(--korte-muted)]">
                Modelo — Lembrete de retorno
              </label>
              <textarea
                rows={4}
                value={cfgForm.templates.returnReminder}
                onChange={(e) =>
                  setCfgForm((f) => ({
                    ...f,
                    templates: { ...f.templates, returnReminder: e.target.value },
                  }))
                }
                className="korte-input w-full rounded-xl p-3 text-xs mt-1"
              />
            </div>
            <div>
              <label className="text-xs font-semibold text-[var(--korte-muted)]">
                Modelo — Aniversário
              </label>
              <textarea
                rows={3}
                value={cfgForm.templates.birthday}
                onChange={(e) =>
                  setCfgForm((f) => ({
                    ...f,
                    templates: { ...f.templates, birthday: e.target.value },
                  }))
                }
                className="korte-input w-full rounded-xl p-3 text-xs mt-1"
              />
            </div>
            <div>
              <label className="text-xs font-semibold text-[var(--korte-muted)]">
                Modelo — Horário disponível
              </label>
              <textarea
                rows={3}
                value={cfgForm.templates.availableSlot}
                onChange={(e) =>
                  setCfgForm((f) => ({
                    ...f,
                    templates: { ...f.templates, availableSlot: e.target.value },
                  }))
                }
                className="korte-input w-full rounded-xl p-3 text-xs mt-1"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setConfigOpen(false)}
              className="rounded-full border border-[var(--korte-border)] px-4 py-2 text-xs font-semibold cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={savingCfg}
              className="rounded-full bg-[#6842FF] text-white px-5 py-2 text-xs font-semibold cursor-pointer"
            >
              {savingCfg ? 'Salvando...' : 'Salvar configurações'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Quick WhatsApp composer from table row */}
      {waClient && (
        <WhatsAppComposerModal
          open={Boolean(waClient)}
          onClose={() => setWaClient(null)}
          clientName={waClient.name}
          clientWhatsapp={waClient.whatsapp}
          promoConsent={waClient.promoConsent}
          barbershopName={workspace.barbershop.name}
          barbershopSlug={workspace.barbershop.slug}
          templates={crmConfig.templates}
          professionalName={waClient.favoriteProfessionalName}
        />
      )}
    </div>
  );
}
