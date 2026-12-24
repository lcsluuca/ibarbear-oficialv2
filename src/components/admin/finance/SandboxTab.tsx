import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Database,
  FlaskConical,
  LogOut,
  PlayCircle,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { apiRequest, ApiError, setMemorySessionToken } from '../../../lib/api.ts';
import type { SandboxStatus, WorkspacePayload } from '../../../types/index.ts';

interface SandboxTabProps {
  onRefreshParent: () => Promise<void>;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}

type SandboxPreset =
  | 'normal'
  | 'critical_stock'
  | 'high_demand'
  | 'low_demand'
  | 'delinquency'
  | 'multi_pro'
  | 'history_90d'
  | 'compact'
  | 'full';

const PRESET_OPTIONS: Array<{ id: SandboxPreset; label: string; desc: string }> = [
  { id: 'normal', label: 'Operação normal', desc: 'Fluxo padrão de atendimentos, vendas e caixa' },
  { id: 'critical_stock', label: 'Estoque crítico', desc: 'Produtos visíveis e ocultos zerados / abaixo do mínimo' },
  { id: 'high_demand', label: 'Alta demanda', desc: 'Volume elevado de vendas e atendimentos recentes' },
  { id: 'low_demand', label: 'Baixa demanda (sem vendas)', desc: 'Testa KPIs e comparativos zerados sem falsos +100%' },
  { id: 'delinquency', label: 'Inadimplência', desc: 'Títulos vencidos e saldo pendente em aberto' },
  { id: 'multi_pro', label: 'Múltiplos profissionais', desc: '4 barbeiros ativos com regras de comissão' },
  { id: 'history_90d', label: 'Histórico 90 dias', desc: 'Série longa para análise de confiança da IA' },
  { id: 'compact', label: 'Compacto', desc: 'Cenário enxuto para testes rápidos' },
  { id: 'full', label: 'Completo (30 dias)', desc: 'Conjunto padrão de homologação 30d' },
];

interface RegressionResult {
  executedAt: string;
  passedCount: number;
  totalCount: number;
  scenarios: Array<{ code: string; name: string; passed: boolean; evidence: string }>;
}

export function SandboxTab({ onRefreshParent, onToast }: SandboxTabProps) {
  const [status, setStatus] = useState<SandboxStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [regression, setRegression] = useState<RegressionResult | null>(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<SandboxStatus>('/api/sandbox/status', { requireAuth: true });
      setStatus(res);
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao consultar status do Sandbox.');
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleEnterSandbox = async () => {
    setBusy(true);
    try {
      const res = await apiRequest<{ token: string; workspace: WorkspacePayload }>(
        '/api/sandbox/enter',
        { method: 'POST', requireAuth: true },
      );
      setMemorySessionToken(res.token);
      await onRefreshParent();
      await loadStatus();
      onToast('success', 'Você entrou no ambiente de homologação (Sandbox isolado). Produção preservada.');
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao entrar no Sandbox.');
    } finally {
      setBusy(false);
    }
  };

  const handleExitSandbox = async () => {
    setBusy(true);
    try {
      const res = await apiRequest<{ token: string; workspace: WorkspacePayload }>(
        '/api/sandbox/exit',
        { method: 'POST', requireAuth: true },
      );
      setMemorySessionToken(res.token);
      await onRefreshParent();
      await loadStatus();
      onToast('info', 'Retornou ao ambiente de produção.');
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao sair do Sandbox.');
    } finally {
      setBusy(false);
    }
  };

  const handleSeed = async (preset: SandboxPreset) => {
    setBusy(true);
    try {
      await apiRequest('/api/sandbox/seed', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ preset }),
      });
      await Promise.all([onRefreshParent(), loadStatus()]);
      onToast('success', `Cenário "${preset}" gerado exclusivamente no ambiente de homologação.`);
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao gerar dados de homologação.');
    } finally {
      setBusy(false);
    }
  };

  const handleRunRegression = async () => {
    setBusy(true);
    try {
      const res = await apiRequest<RegressionResult>('/api/sandbox/run-regression', {
        method: 'POST',
        requireAuth: true,
      });
      setRegression(res);
      onToast(
        res.passedCount === res.totalCount ? 'success' : 'error',
        `Suíte controlada: ${res.passedCount}/${res.totalCount} cenários aprovados.`,
      );
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao executar suíte de regressão.');
    } finally {
      setBusy(false);
    }
  };

  const handleReset = async () => {
    setBusy(true);
    try {
      await apiRequest('/api/sandbox/reset', {
        method: 'POST',
        requireAuth: true,
      });
      setConfirmReset(false);
      setRegression(null);
      await Promise.all([onRefreshParent(), loadStatus()]);
      onToast('success', 'Sandbox resetado com sucesso. Nenhum dado de produção foi alterado.');
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao resetar Sandbox.');
    } finally {
      setBusy(false);
    }
  };

  if (loading && !status) {
    return (
      <div className="korte-surface rounded-3xl p-10 text-center text-sm text-[#646675]">
        Carregando ambiente de homologação...
      </div>
    );
  }

  const isSandbox = Boolean(status?.isSandbox);

  return (
    <div className="space-y-6">
      <section className="korte-surface rounded-3xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <span
              className={`h-11 w-11 rounded-2xl flex items-center justify-center shrink-0 ${
                isSandbox
                  ? 'bg-[#F5A524]/18 text-[#B4720A] dark:text-[#FBBF24]'
                  : 'bg-[#6842FF]/12 text-[#6842FF] dark:text-[#B5A0FF]'
              }`}
            >
              <FlaskConical className="h-5 w-5" />
            </span>
            <div>
              <h2 className="font-display text-lg font-bold">
                {isSandbox ? 'Ambiente de Homologação (Sandbox Ativo)' : 'Ambiente de Produção Ativo'}
              </h2>
              <p className="text-xs text-[#646675] dark:text-[#9C9FB0] mt-0.5 max-w-2xl">
                {isSandbox
                  ? 'Você está em um ambiente de homologação. Todas as operações financeiras são simuladas. Cobranças e comunicações reais estão bloqueadas.'
                  : 'Entre no ambiente de homologação isolado para testar PDV, caixa, comandas, descontos, estornos, integridade e auditoria sem alterar os dados reais de produção.'}
              </p>
            </div>
          </div>

          {!isSandbox ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleEnterSandbox()}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#6842FF] text-white text-xs font-semibold hover:bg-[#5734E6] disabled:opacity-60 cursor-pointer self-start sm:self-auto"
            >
              <FlaskConical className="h-4 w-4" />
              {busy ? 'Abrindo...' : 'Entrar no Sandbox isolado'}
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleExitSandbox()}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#141416] dark:bg-white text-white dark:text-[#141416] text-xs font-semibold hover:opacity-90 disabled:opacity-60 cursor-pointer self-start sm:self-auto"
            >
              <LogOut className="h-4 w-4" />
              Voltar à Produção
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2 border-t border-black/8 dark:border-white/8 text-xs">
          <div className="rounded-2xl bg-black/[0.03] dark:bg-white/[0.04] p-4 space-y-1">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#11845B] dark:text-[#34D399]">
              <ShieldCheck className="h-3.5 w-3.5" /> Isolamento multi-tenant
            </span>
            <p className="text-[#646675]">Unidade isolada exclusiva, nunca mistura dados com a loja de produção.</p>
          </div>
          <div className="rounded-2xl bg-black/[0.03] dark:bg-white/[0.04] p-4 space-y-1">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#6842FF] dark:text-[#B5A0FF]">
              <Database className="h-3.5 w-3.5" /> Cobranças reais bloqueadas
            </span>
            <p className="text-[#646675]">Gateways de pagamento e envios externos reais retornam 403 no Sandbox.</p>
          </div>
          <div className="rounded-2xl bg-black/[0.03] dark:bg-white/[0.04] p-4 space-y-1">
            <span className="font-semibold">Último reset do Sandbox</span>
            <p className="text-[#646675] tabular-nums">
              {status?.sandboxLastResetAt
                ? new Date(status.sandboxLastResetAt).toLocaleString('pt-BR')
                : 'Nunca resetado'}
            </p>
          </div>
        </div>
      </section>

      {isSandbox && (
        <>
          <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="korte-surface rounded-3xl p-6 space-y-4">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-[#6842FF]" />
                <h3 className="font-display text-base font-bold">Gerador de Cenários de Homologação (9 presets)</h3>
              </div>
              <p className="text-xs text-[#646675]">
                Selecione o perfil de dados para testar estoque crítico, baixa demanda, alta demanda, inadimplência, múltiplos barbeiros ou histórico de 90 dias.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {PRESET_OPTIONS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSeed(p.id)}
                    className="rounded-xl border border-black/10 dark:border-white/12 p-3 text-left hover:border-[#6842FF]/50 hover:bg-[#6842FF]/4 disabled:opacity-60 cursor-pointer transition-colors"
                  >
                    <p className="text-xs font-semibold">{p.label}</p>
                    <p className="text-[11px] text-[#646675] mt-0.5">{p.desc}</p>
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-6">
              <div className="korte-surface rounded-3xl p-6 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <PlayCircle className="h-4 w-4 text-[#11845B]" />
                    <h3 className="font-display text-base font-bold">Suíte de Regressão Controlada</h3>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRunRegression()}
                    className="px-4 py-2 rounded-xl bg-[#6842FF] text-white text-xs font-semibold hover:bg-[#5734E6] disabled:opacity-60 cursor-pointer"
                  >
                    Executar suíte de regressão
                  </button>
                </div>
                <p className="text-xs text-[#646675]">
                  Valida automaticamente no Sandbox os cenários críticos DEF-006, DEF-007 (A, B, D, E), DEF-009 e DEF-010, gravando evidência auditável.
                </p>
                {regression && (
                  <div className="space-y-2 pt-2 border-t border-black/8 dark:border-white/8 text-xs">
                    <p className="font-semibold">
                      Resultado: {regression.passedCount}/{regression.totalCount} aprovados (
                      {new Date(regression.executedAt).toLocaleString('pt-BR')})
                    </p>
                    <div className="divide-y divide-black/8 dark:divide-white/8">
                      {regression.scenarios.map((s) => (
                        <div key={s.code} className="py-2 flex items-start justify-between gap-2">
                          <div>
                            <p className="font-semibold">
                              {s.code} · {s.name}
                            </p>
                            <p className="text-[11px] text-[#646675]">{s.evidence}</p>
                          </div>
                          {s.passed ? (
                            <span className="inline-flex items-center gap-1 text-[#11845B] font-semibold shrink-0">
                              <CheckCircle2 className="h-3.5 w-3.5" /> PASS
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[#C9363B] font-semibold shrink-0">
                              <XCircle className="h-3.5 w-3.5" /> FAIL
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="korte-surface rounded-3xl p-6 space-y-4">
                <div className="flex items-center gap-2">
                  <RotateCcw className="h-4 w-4 text-[#C9363B]" />
                  <h3 className="font-display text-base font-bold">Reset rápido do Sandbox</h3>
                </div>
                <p className="text-xs text-[#646675]">
                  Remove exclusivamente os registros criados neste Sandbox isolado. Sua barbearia de produção permanece 100% intacta.
                </p>
                {status?.counts && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                    <div className="rounded-xl bg-black/[0.03] dark:bg-white/[0.04] p-2.5">
                      <span className="text-[#646675] block">Clientes</span>
                      <strong className="text-sm tabular-nums">{status.counts.clients}</strong>
                    </div>
                    <div className="rounded-xl bg-black/[0.03] dark:bg-white/[0.04] p-2.5">
                      <span className="text-[#646675] block">Comandas</span>
                      <strong className="text-sm tabular-nums">{status.counts.orders}</strong>
                    </div>
                    <div className="rounded-xl bg-black/[0.03] dark:bg-white/[0.04] p-2.5">
                      <span className="text-[#646675] block">Agend.</span>
                      <strong className="text-sm tabular-nums">{status.counts.appointments}</strong>
                    </div>
                    <div className="rounded-xl bg-black/[0.03] dark:bg-white/[0.04] p-2.5">
                      <span className="text-[#646675] block">Lançam.</span>
                      <strong className="text-sm tabular-nums">{status.counts.financialEntries}</strong>
                    </div>
                  </div>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmReset(true)}
                  className="px-4 py-2 rounded-xl bg-[#E5484D]/12 text-[#C9363B] dark:text-[#F87171] text-xs font-semibold hover:bg-[#E5484D]/20 cursor-pointer"
                >
                  Limpar todos os dados do Sandbox
                </button>
              </div>
            </div>
          </section>
        </>
      )}

      {confirmReset && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="korte-surface w-full max-w-md rounded-3xl p-6 space-y-4">
            <h3 className="font-display text-lg font-bold">Confirmar reset do Sandbox?</h3>
            <p className="text-xs text-[#646675]">
              Esta ação apaga apenas os registros de homologação deste ambiente Sandbox isolado. A loja de produção não será afetada.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-[#646675] cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleReset()}
                className="px-4 py-2 rounded-xl bg-[#C9363B] text-white text-xs font-semibold cursor-pointer"
              >
                {busy ? 'Resetando...' : 'Confirmar reset'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
