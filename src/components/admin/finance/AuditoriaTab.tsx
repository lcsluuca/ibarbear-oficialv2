import { useCallback, useEffect, useState } from 'react';
import {
  AlertOctagon,
  ChevronDown,
  Download,
  Eye,
  FileText,
  Lock,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../../lib/api.ts';
import {
  buildFriendlyAuditSummary,
  getAuditActionLabel,
  isRejectedAuditAction,
} from '../../../utils/auditLabels.ts';
import type { AuditLogEntry } from '../../../types/index.ts';

interface AuditoriaTabProps {
  barbershopName: string;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}

const MODULES = [
  { value: '', label: 'Todos os módulos' },
  { value: 'pdv', label: 'PDV' },
  { value: 'caixa', label: 'Caixa' },
  { value: 'comandas', label: 'Comandas' },
  { value: 'financeiro', label: 'Financeiro' },
  { value: 'integridade', label: 'Integridade' },
  { value: 'configuracoes', label: 'Configurações / RBAC' },
  { value: 'sandbox', label: 'Sandbox' },
  { value: 'geral', label: 'Geral' },
];

export function AuditoriaTab({ barbershopName, onToast }: AuditoriaTabProps) {
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [moduleFilter, setModuleFilter] = useState('');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<AuditLogEntry | null>(null);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (startDate) qs.set('startDate', startDate);
      if (endDate) qs.set('endDate', endDate);
      if (moduleFilter) qs.set('module', moduleFilter);
      if (search.trim()) qs.set('search', search.trim());
      qs.set('limit', '150');
      const res = await apiRequest<{ logs: AuditLogEntry[] }>(
        `/api/audit-center?${qs.toString()}`,
        { requireAuth: true },
      );
      setLogs(res.logs || []);
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao carregar Central de Auditoria.');
    } finally {
      setLoading(false);
    }
  }, [startDate, endDate, moduleFilter, search, onToast]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  const handleExportCSV = () => {
    const header = ['ID', 'Data/Hora', 'Ator', 'Perfil', 'Módulo', 'Evento', 'Ação técnica', 'Entidade', 'ID Entidade', 'Motivo', 'Sandbox'];
    const escape = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = logs.map((l) => [
      l.id,
      new Date(l.createdAt).toLocaleString('pt-BR'),
      l.actorName || (l.userId ? `Usuário #${l.userId}` : 'Sistema'),
      l.actorRole || 'system',
      l.module || l.entityType,
      getAuditActionLabel(l.action),
      l.action,
      l.entityType,
      l.entityId || '',
      l.reason || '',
      l.isSandbox ? 'Sim' : 'Não',
    ]);
    const csv = [header, ...rows].map((r) => r.map(escape).join(';')).join('\n');
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `auditoria-ibarbear-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    onToast('success', 'Trilha de auditoria exportada em CSV.');
  };

  const handleExportPDF = async () => {
    try {
      const [{ jsPDF }, { default: autoTable }] = await Promise.all([
        import('jspdf'),
        import('jspdf-autotable'),
      ]);
      const doc = new jsPDF({ orientation: 'landscape' });
      doc.setFontSize(14);
      doc.text(`${barbershopName} — Central de Auditoria (Imutável)`, 14, 15);
      doc.setFontSize(9);
      doc.text(`Exportado em ${new Date().toLocaleString('pt-BR')} · ${logs.length} registros`, 14, 21);
      autoTable(doc, {
        startY: 26,
        head: [['Data/Hora', 'Ator', 'Módulo', 'Evento', 'Entidade', 'Motivo']],
        body: logs.map((l) => [
          new Date(l.createdAt).toLocaleString('pt-BR'),
          `${l.actorName || 'Sistema'} (${l.actorRole || '-'})`,
          l.module || l.entityType,
          getAuditActionLabel(l.action),
          `${l.entityType}${l.entityId ? ` #${l.entityId}` : ''}`,
          l.reason || '—',
        ]),
        styles: { fontSize: 7.5 },
        headStyles: { fillColor: [20, 20, 22] },
      });
      doc.save(`auditoria-ibarbear-${new Date().toISOString().slice(0, 10)}.pdf`);
      onToast('success', 'Relatório de auditoria em PDF gerado.');
    } catch {
      onToast('error', 'Não foi possível gerar o PDF de auditoria.');
    }
  };

  const friendlySelected = selected ? buildFriendlyAuditSummary(selected) : null;

  return (
    <div className="space-y-6">
      <section className="korte-surface rounded-3xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <span className="h-10 w-10 rounded-2xl bg-[#6842FF]/12 text-[#6842FF] dark:text-[#B5A0FF] flex items-center justify-center shrink-0">
              <ShieldCheck className="h-5 w-5" />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-lg font-bold">Central de Auditoria</h2>
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-[#11845B]/12 text-[#11845B] dark:text-[#34D399] text-[11px] font-semibold">
                  <Lock className="h-3 w-3" /> Imutável
                </span>
              </div>
              <p className="text-xs text-[#646675] dark:text-[#9C9FB0] mt-0.5">
                Registro somente leitura em português de operações concluídas, tentativas recusadas, alterações de estado e responsáveis. Sem rotas de edição ou exclusão.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExportCSV}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-black/10 dark:border-white/12 text-xs font-semibold hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" /> CSV
            </button>
            <button
              type="button"
              onClick={() => void handleExportPDF()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-black/10 dark:border-white/12 text-xs font-semibold hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
            >
              <FileText className="h-3.5 w-3.5" /> PDF
            </button>
            <button
              type="button"
              onClick={() => void loadLogs()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#141416] dark:bg-[#6842FF] text-white text-xs font-semibold cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Atualizar
            </button>
          </div>
        </div>

        {/* Filters */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-black/8 dark:border-white/8">
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-[#646675] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar evento, entidade, ator..."
              className="korte-input w-full rounded-xl pl-8 pr-3 py-2 text-xs"
            />
          </div>
          <select
            value={moduleFilter}
            onChange={(e) => setModuleFilter(e.target.value)}
            className="korte-input w-full rounded-xl px-3 py-2 text-xs"
          >
            {MODULES.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
          <input
            type="date"
            aria-label="Data inicial auditoria"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            className="korte-input w-full rounded-xl px-3 py-2 text-xs"
          />
          <input
            type="date"
            aria-label="Data final auditoria"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            className="korte-input w-full rounded-xl px-3 py-2 text-xs"
          />
        </div>
      </section>

      <section className="korte-surface rounded-3xl overflow-hidden">
        {loading ? (
          <div className="p-10 text-center text-sm text-[#646675]">Carregando trilha de auditoria...</div>
        ) : logs.length === 0 ? (
          <div className="p-10 text-center text-sm text-[#646675]">
            Nenhum evento de auditoria encontrado para os filtros aplicados.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[780px] text-xs">
              <thead>
                <tr className="border-b border-black/8 dark:border-white/8 text-[11px] uppercase tracking-wider text-[#646675] dark:text-[#9C9FB0]">
                  <th className="px-5 py-3">Data / Hora</th>
                  <th className="px-4 py-3">Responsável</th>
                  <th className="px-4 py-3">Módulo</th>
                  <th className="px-4 py-3">Evento</th>
                  <th className="px-4 py-3">Entidade</th>
                  <th className="px-4 py-3">Motivo / Resumo</th>
                  <th className="px-5 py-3 text-right">Detalhes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/8 dark:divide-white/8">
                {logs.map((l) => {
                  const rejected = isRejectedAuditAction(l.action);
                  const ptLabel = getAuditActionLabel(l.action);
                  return (
                    <tr key={l.id} className="hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
                      <td className="px-5 py-3 tabular-nums text-[#646675] dark:text-[#9C9FB0] whitespace-nowrap">
                        {new Date(l.createdAt).toLocaleString('pt-BR')}
                      </td>
                      <td className="px-4 py-3">
                        <span className="font-semibold text-[#141416] dark:text-[#F3F4F8]">
                          {l.actorName || 'Sistema'}
                        </span>
                        <span className="block text-[11px] text-[#646675]">{l.actorRole || 'system'}</span>
                      </td>
                      <td className="px-4 py-3 uppercase text-[11px] font-semibold text-[#6842FF] dark:text-[#B5A0FF]">
                        {l.module || l.entityType}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1.5">
                          {rejected && <AlertOctagon className="h-3.5 w-3.5 text-[#C9363B] shrink-0" />}
                          <span
                            className={`font-semibold ${
                              rejected ? 'text-[#C9363B] dark:text-[#F87171]' : 'text-[#141416] dark:text-[#F3F4F8]'
                            }`}
                          >
                            {ptLabel}
                          </span>
                        </div>
                        <span className="block font-mono text-[10px] text-[#646675]">{l.action}</span>
                      </td>
                      <td className="px-4 py-3">
                        {l.entityType}
                        {l.entityId ? ` #${l.entityId}` : ''}
                      </td>
                      <td className="px-4 py-3 text-[#646675] max-w-[220px] truncate">{l.reason || '—'}</td>
                      <td className="px-5 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => setSelected(l)}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-[#6842FF] hover:underline cursor-pointer"
                        >
                          <Eye className="h-3.5 w-3.5" /> Detalhes
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {selected && friendlySelected && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="korte-surface w-full max-w-2xl rounded-3xl p-6 space-y-4 max-h-[85vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-display text-lg font-bold">{friendlySelected.headline}</h3>
                  {isRejectedAuditAction(selected.action) && (
                    <span className="px-2 py-0.5 rounded-lg bg-[#E5484D]/12 text-[#C9363B] text-[11px] font-bold">
                      Operação recusada
                    </span>
                  )}
                </div>
                <p className="text-xs text-[#646675]">
                  #{selected.id} · {friendlySelected.subtitle}
                </p>
              </div>
              <button
                type="button"
                aria-label="Fechar detalhes"
                onClick={() => setSelected(null)}
                className="p-1.5 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Structured Friendly Card */}
            <div className="rounded-2xl border border-black/10 dark:border-white/10 divide-y divide-black/8 dark:divide-white/8 text-xs">
              {friendlySelected.lines.map((line, i) => (
                <div key={i} className="px-4 py-2.5 flex items-center justify-between gap-4">
                  <span className="text-[#646675] dark:text-[#9C9FB0] font-medium">{line.label}</span>
                  <span
                    className={`font-semibold text-right ${
                      line.highlight === 'danger'
                        ? 'text-[#C9363B] dark:text-[#F87171]'
                        : line.highlight === 'warning'
                          ? 'text-[#B4720A] dark:text-[#FBBF24]'
                          : line.highlight === 'success'
                            ? 'text-[#11845B] dark:text-[#34D399]'
                            : ''
                    }`}
                  >
                    {line.value}
                  </span>
                </div>
              ))}
            </div>

            {/* Collapsible Raw JSON Accordion */}
            <details className="rounded-2xl border border-black/10 dark:border-white/10 p-3 text-xs">
              <summary className="cursor-pointer font-semibold text-[#646675] flex items-center justify-between select-none">
                <span>Ver dados técnicos originais (JSON)</span>
                <ChevronDown className="h-4 w-4" />
              </summary>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-3">
                <div className="rounded-xl bg-black/[0.03] dark:bg-white/[0.04] p-3 space-y-1">
                  <p className="font-semibold text-[#646675] uppercase text-[10px]">Estado Anterior (Before)</p>
                  <pre className="text-[11px] font-mono overflow-x-auto whitespace-pre-wrap break-all max-h-52">
                    {selected.beforeJson
                      ? JSON.stringify(selected.beforeJson, null, 2)
                      : 'Informação não registrada na operação original.'}
                  </pre>
                </div>
                <div className="rounded-xl bg-black/[0.03] dark:bg-white/[0.04] p-3 space-y-1">
                  <p className="font-semibold text-[#646675] uppercase text-[10px]">Estado Novo (After)</p>
                  <pre className="text-[11px] font-mono overflow-x-auto whitespace-pre-wrap break-all max-h-52">
                    {selected.afterJson
                      ? JSON.stringify(selected.afterJson, null, 2)
                      : selected.detailsJson
                        ? JSON.stringify(selected.detailsJson, null, 2)
                        : 'Informação não registrada na operação original.'}
                  </pre>
                </div>
              </div>
            </details>
          </div>
        </div>
      )}
    </div>
  );
}
