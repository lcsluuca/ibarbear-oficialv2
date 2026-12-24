import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  HelpCircle,
  History,
  Play,
  ShieldAlert,
  Wrench,
  XCircle,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../../lib/api.ts';
import { formatCurrencyBRL } from '../../../utils/scheduling.ts';
import type {
  IntegrityCheckResult,
  IntegrityCheckSeverity,
  IntegrityReportRecord,
} from '../../../types/index.ts';

interface IntegridadeTabProps {
  barbershopName: string;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}

interface RunResponse {
  id: number | null;
  runByName: string;
  overallStatus: IntegrityCheckSeverity;
  okCount: number;
  warningCount: number;
  criticalCount: number;
  unverifiableCount?: number;
  checks: IntegrityCheckResult[];
  totalChecks: number;
  createdAt: string;
}

interface RefundDiagnosticRow {
  orderId: number;
  code: string;
  clientName: string;
  totalCents: number;
  currentPaidCents: number;
  currentBalanceCents: number;
  currentRefundedCents: number;
  proposedPaidCents: number;
  proposedBalanceCents: number;
  proposedRefundedCents: number;
}

interface RefundDiagnoseResponse {
  simulate: boolean;
  impactedCount: number;
  impacted: RefundDiagnosticRow[];
}

const SEVERITY_META: Record<
  IntegrityCheckSeverity,
  { label: string; colorClass: string; icon: typeof CheckCircle2 }
> = {
  ok: {
    label: 'OK',
    colorClass: 'text-[#11845B] dark:text-[#34D399] bg-[#11845B]/10',
    icon: CheckCircle2,
  },
  warning: {
    label: 'Atenção',
    colorClass: 'text-[#B4720A] dark:text-[#FBBF24] bg-[#F5A524]/12',
    icon: AlertTriangle,
  },
  critical: {
    label: 'Crítico',
    colorClass: 'text-[#C9363B] dark:text-[#F87171] bg-[#E5484D]/12',
    icon: XCircle,
  },
  unverifiable: {
    label: 'Não verificável',
    colorClass: 'text-[#646675] dark:text-[#9C9FB0] bg-black/8 dark:bg-white/10',
    icon: HelpCircle,
  },
};

export function IntegridadeTab({ barbershopName, onToast }: IntegridadeTabProps) {
  const [report, setReport] = useState<RunResponse | null>(null);
  const [history, setHistory] = useState<IntegrityReportRecord[]>([]);
  const [running, setRunning] = useState(false);
  const [filterSeverity, setFilterSeverity] = useState<'all' | IntegrityCheckSeverity>('all');
  const [refundDiag, setRefundDiag] = useState<RefundDiagnoseResponse | null>(null);
  const [diagBusy, setDiagBusy] = useState(false);

  const loadHistory = useCallback(async () => {
    try {
      const res = await apiRequest<{ reports: IntegrityReportRecord[] }>(
        '/api/finance/integrity/history',
        { requireAuth: true },
      );
      setHistory(res.reports || []);
    } catch {
      // Optional permission
    }
  }, []);

  const runChecks = useCallback(
    async (persist = true) => {
      setRunning(true);
      try {
        const res = await apiRequest<RunResponse>(
          `/api/finance/integrity?persist=${persist ? 'true' : 'false'}`,
          { requireAuth: true },
        );
        setReport(res);
        if (persist) {
          const unv = res.unverifiableCount ?? res.checks.filter((c) => c.severity === 'unverifiable').length;
          onToast(
            res.criticalCount > 0 ? 'error' : res.warningCount > 0 ? 'info' : 'success',
            `${res.totalChecks} verificações concluídas: ${res.okCount} OK · ${res.warningCount} atenção · ${res.criticalCount} crítico(s) · ${unv} não verificável(is).`,
          );
          void loadHistory();
        }
      } catch (err) {
        onToast('error', err instanceof ApiError ? err.message : 'Erro ao executar verificações.');
      } finally {
        setRunning(false);
      }
    },
    [loadHistory, onToast],
  );

  useEffect(() => {
    void runChecks(false);
    void loadHistory();
  }, [runChecks, loadHistory]);

  const handleDiagnoseRefunds = async (simulate: boolean) => {
    setDiagBusy(true);
    try {
      const res = await apiRequest<RefundDiagnoseResponse>('/api/finance/orders/diagnose-refunds', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ simulate }),
      });
      setRefundDiag(res);
      if (simulate) {
        onToast(
          res.impactedCount > 0 ? 'info' : 'success',
          res.impactedCount > 0
            ? `Simulação identificou ${res.impactedCount} comanda(s) estornada(s) com divergência.`
            : 'Nenhuma inconsistência encontrada em comandas estornadas.',
        );
      } else {
        onToast('success', 'Reconciliação auditada aplicada aos registros afetados.');
        await runChecks(true);
      }
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao diagnosticar estornos.');
    } finally {
      setDiagBusy(false);
    }
  };

  const handleExportPDF = async () => {
    if (!report) return;
    try {
      const [{ jsPDF }, { default: autoTable }] = await Promise.all([
        import('jspdf'),
        import('jspdf-autotable'),
      ]);
      const doc = new jsPDF({ orientation: 'landscape' });
      doc.setFontSize(14);
      doc.text(`${barbershopName} — Central de Integridade Financeira (${report.totalChecks} Verificações)`, 14, 15);
      doc.setFontSize(9);
      const unv = report.unverifiableCount ?? report.checks.filter((c) => c.severity === 'unverifiable').length;
      doc.text(
        `Gerado em ${new Date(report.createdAt).toLocaleString('pt-BR')} · OK: ${report.okCount} | Atenção: ${report.warningCount} | Crítico: ${report.criticalCount} | Não verificável: ${unv}`,
        14,
        21,
      );
      autoTable(doc, {
        startY: 26,
        head: [['Código', 'Categoria', 'Verificação', 'Status', 'Analisados', 'Afetados', 'Diagnóstico']],
        body: report.checks.map((c) => [
          c.id,
          c.category,
          c.title,
          SEVERITY_META[c.severity]?.label || c.severity,
          String(c.analyzedCount ?? '-'),
          String(c.count),
          c.explanation,
        ]),
        styles: { fontSize: 7 },
        headStyles: { fillColor: [20, 20, 22] },
      });
      doc.save(`integridade-financeira-${new Date().toISOString().slice(0, 10)}.pdf`);
      onToast('success', 'Relatório de integridade exportado em PDF.');
    } catch {
      onToast('error', 'Não foi possível gerar o PDF.');
    }
  };

  const unverifiableCount =
    report?.unverifiableCount ??
    (report?.checks.filter((c) => c.severity === 'unverifiable').length || 0);

  const visibleChecks = (report?.checks || []).filter((c) =>
    filterSeverity === 'all' ? true : c.severity === filterSeverity,
  );

  return (
    <div className="space-y-6">
      <section className="korte-surface rounded-3xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <span className="h-10 w-10 rounded-2xl bg-[#6842FF]/12 text-[#6842FF] dark:text-[#B5A0FF] flex items-center justify-center shrink-0">
            <ShieldAlert className="h-5 w-5" />
          </span>
          <div>
            <h2 className="font-display text-lg font-bold">
              Central de Integridade Financeira ({report?.totalChecks ?? 40} Verificações)
            </h2>
            <p className="text-xs text-[#646675] dark:text-[#9C9FB0]">
              Diagnóstico real sobre registros PostgreSQL: caixa, comandas, pagamentos, estornos, descontos, estoque, recorrências, comissões, indicadores, auditoria e isolamento multi-tenant. Sem dados suficientes, reporta "Não verificável".
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleDiagnoseRefunds(true)}
            disabled={diagBusy}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-black/10 dark:border-white/12 text-xs font-semibold hover:bg-black/5 dark:hover:bg-white/5 disabled:opacity-50 cursor-pointer"
          >
            <Wrench className="h-3.5 w-3.5" /> Diagnosticar estornos
          </button>
          <button
            type="button"
            onClick={() => void handleExportPDF()}
            disabled={!report}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-black/10 dark:border-white/12 text-xs font-semibold hover:bg-black/5 dark:hover:bg-white/5 disabled:opacity-50 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" /> PDF
          </button>
          <button
            type="button"
            onClick={() => void runChecks(true)}
            disabled={running}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#6842FF] text-white text-xs font-semibold hover:bg-[#5734E6] disabled:opacity-60 cursor-pointer"
          >
            <Play className="h-3.5 w-3.5" /> {running ? 'Verificando...' : 'Executar e salvar snapshot'}
          </button>
        </div>
      </section>

      {/* Refund Diagnostic Simulation Panel (DEF-012) */}
      {refundDiag && (
        <section className="korte-surface rounded-3xl p-5 space-y-3 border border-[#6842FF]/25">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-sm font-bold">
                Diagnóstico de Estornos Históricos (DEF-012)
              </h3>
              <p className="text-xs text-[#646675]">
                {refundDiag.impactedCount === 0
                  ? 'Todas as comandas estornadas estão consistentes (paid=0, balance=0, refunded registrado).'
                  : `${refundDiag.impactedCount} comanda(s) estornada(s) encontrada(s) com saldo/pago divergente.`}
              </p>
            </div>
            {refundDiag.impactedCount > 0 && refundDiag.simulate && (
              <button
                type="button"
                disabled={diagBusy}
                onClick={() => void handleDiagnoseRefunds(false)}
                className="px-4 py-2 rounded-xl bg-[#11845B] text-white text-xs font-semibold cursor-pointer"
              >
                Aplicar reconciliação auditada ({refundDiag.impactedCount})
              </button>
            )}
          </div>
          {refundDiag.impacted.length > 0 && (
            <div className="divide-y divide-black/8 dark:divide-white/8 text-xs">
              {refundDiag.impacted.map((row) => (
                <div key={row.orderId} className="py-2 flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <strong>{row.code}</strong> · {row.clientName}
                  </span>
                  <span className="tabular-nums text-[#646675]">
                    Atual (pago {formatCurrencyBRL(row.currentPaidCents)} / saldo{' '}
                    {formatCurrencyBRL(row.currentBalanceCents)}) → Proposto (pago R$ 0,00 / saldo R$ 0,00 / estornado{' '}
                    {formatCurrencyBRL(row.proposedRefundedCents)})
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {report && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <button
            type="button"
            onClick={() => setFilterSeverity(filterSeverity === 'ok' ? 'all' : 'ok')}
            className="korte-surface rounded-2xl p-5 text-left hover:ring-1 hover:ring-[#11845B]/40 cursor-pointer"
          >
            <p className="text-xs text-[#646675]">Verificações OK</p>
            <p className="mt-1 font-display text-3xl font-extrabold text-[#11845B] dark:text-[#34D399] tabular-nums">
              {report.okCount}
              <span className="text-sm font-medium text-[#646675]"> / {report.totalChecks}</span>
            </p>
          </button>
          <button
            type="button"
            onClick={() => setFilterSeverity(filterSeverity === 'warning' ? 'all' : 'warning')}
            className="korte-surface rounded-2xl p-5 text-left hover:ring-1 hover:ring-[#F5A524]/40 cursor-pointer"
          >
            <p className="text-xs text-[#646675]">Alertas (Atenção)</p>
            <p className="mt-1 font-display text-3xl font-extrabold text-[#B4720A] dark:text-[#FBBF24] tabular-nums">
              {report.warningCount}
            </p>
          </button>
          <button
            type="button"
            onClick={() => setFilterSeverity(filterSeverity === 'critical' ? 'all' : 'critical')}
            className="korte-surface rounded-2xl p-5 text-left hover:ring-1 hover:ring-[#E5484D]/40 cursor-pointer"
          >
            <p className="text-xs text-[#646675]">Inconsistências Críticas</p>
            <p className="mt-1 font-display text-3xl font-extrabold text-[#C9363B] dark:text-[#F87171] tabular-nums">
              {report.criticalCount}
            </p>
          </button>
          <button
            type="button"
            onClick={() => setFilterSeverity(filterSeverity === 'unverifiable' ? 'all' : 'unverifiable')}
            className="korte-surface rounded-2xl p-5 text-left hover:ring-1 hover:ring-black/20 dark:hover:ring-white/25 cursor-pointer"
          >
            <p className="text-xs text-[#646675]">Não verificável</p>
            <p className="mt-1 font-display text-3xl font-extrabold text-[#646675] dark:text-[#9C9FB0] tabular-nums">
              {unverifiableCount}
            </p>
          </button>
        </div>
      )}

      <section className="korte-surface rounded-3xl overflow-hidden">
        <div className="px-6 py-4 border-b border-black/8 dark:border-white/8 flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-display text-sm font-bold">
            Resultado detalhado ({visibleChecks.length} checks)
          </h3>
          {filterSeverity !== 'all' && (
            <button
              type="button"
              onClick={() => setFilterSeverity('all')}
              className="text-xs font-semibold text-[#6842FF] hover:underline cursor-pointer"
            >
              Mostrar todas ({report?.totalChecks ?? 40})
            </button>
          )}
        </div>
        <div className="divide-y divide-black/8 dark:divide-white/8">
          {visibleChecks.map((check) => {
            const meta = SEVERITY_META[check.severity] || SEVERITY_META.unverifiable;
            const Icon = meta.icon;
            return (
              <div key={check.id} className="p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[11px] font-bold text-[#646675]">{check.id}</span>
                    <span className="text-[10px] uppercase tracking-wider font-semibold text-[#6842FF] dark:text-[#B5A0FF]">
                      {check.category}
                    </span>
                    <h4 className="text-sm font-bold">{check.title}</h4>
                  </div>
                  {check.description && (
                    <p className="text-[11px] text-[#646675] dark:text-[#9C9FB0]">{check.description}</p>
                  )}
                  <p className="text-xs text-[#141416] dark:text-[#E4E4E7]">{check.explanation}</p>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#646675] dark:text-[#9C9FB0] tabular-nums">
                    {typeof check.analyzedCount === 'number' && (
                      <span>Registros analisados: <strong>{check.analyzedCount}</strong></span>
                    )}
                    <span>Afetados: <strong>{check.count}</strong></span>
                    {typeof check.financialImpactCents === 'number' && check.financialImpactCents > 0 && (
                      <span className="text-[#C9363B] font-semibold">
                        Impacto financeiro: {formatCurrencyBRL(check.financialImpactCents)}
                      </span>
                    )}
                    {check.ruleApplied && <span>Regra: {check.ruleApplied}</span>}
                  </div>
                  {check.evidences && check.evidences.length > 0 && (
                    <p className="text-[11px] font-mono text-[#646675] break-all">
                      Evidências: {check.evidences.slice(0, 6).join(' | ')}
                    </p>
                  )}
                  {check.count > 0 && (
                    <div className="pt-1 space-y-1 text-xs">
                      <p className="font-medium text-[#141416] dark:text-[#F3F4F8]">
                        Ação recomendada: {check.recommendation}
                      </p>
                      <p className="font-mono text-[11px] text-[#646675] break-all">
                        IDs afetados ({check.count}): {check.affectedIds.slice(0, 12).join(', ')}
                        {check.count > 12 ? '...' : ''}
                      </p>
                    </div>
                  )}
                </div>
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold shrink-0 self-start ${meta.colorClass}`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {meta.label}
                  {check.count > 0 ? ` (${check.count})` : ''}
                </span>
              </div>
            );
          })}
        </div>
      </section>

      {history.length > 0 && (
        <section className="korte-surface rounded-3xl overflow-hidden">
          <div className="px-6 py-4 border-b border-black/8 dark:border-white/8 flex items-center gap-2">
            <History className="h-4 w-4 text-[#6842FF]" />
            <h3 className="font-display text-sm font-bold">Histórico de snapshots salvos</h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[560px] text-xs">
              <thead>
                <tr className="border-b border-black/8 dark:border-white/8 text-[11px] uppercase text-[#646675]">
                  <th className="px-6 py-2.5">Data</th>
                  <th className="px-4 py-2.5">Responsável</th>
                  <th className="px-4 py-2.5">OK</th>
                  <th className="px-4 py-2.5">Atenção</th>
                  <th className="px-4 py-2.5">Crítico</th>
                  <th className="px-6 py-2.5 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/8 dark:divide-white/8">
                {history.map((h) => (
                  <tr key={h.id}>
                    <td className="px-6 py-2.5 tabular-nums">{new Date(h.createdAt).toLocaleString('pt-BR')}</td>
                    <td className="px-4 py-2.5">{h.runByName}</td>
                    <td className="px-4 py-2.5 tabular-nums text-[#11845B] font-semibold">{h.okCount}</td>
                    <td className="px-4 py-2.5 tabular-nums text-[#B4720A] font-semibold">{h.warningCount}</td>
                    <td className="px-4 py-2.5 tabular-nums text-[#C9363B] font-semibold">{h.criticalCount}</td>
                    <td className="px-6 py-2.5 text-right font-semibold uppercase text-[11px]">
                      {SEVERITY_META[h.overallStatus]?.label || h.overallStatus}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
