import { useCallback, useEffect, useState } from 'react';
import { Save, Shield, History, Plus, Trash2 } from 'lucide-react';
import { apiRequest, ApiError } from '../../../lib/api.ts';
import {
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  PERMISSION_LABELS,
  TEAM_ROLE_LABELS,
} from '../../../utils/erpFinance.ts';
import { getAuditActionLabel } from '../../../utils/auditLabels.ts';
import type {
  AuditLogEntry,
  CardFeeRule,
  FinanceConfig,
  PermissionMatrix,
  TeamMemberRecord,
  TeamRole,
} from '../../../types/index.ts';

interface FinanceSettingsTabProps {
  config: FinanceConfig;
  onRefresh: () => Promise<void>;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}

const EDITABLE_ROLES: Exclude<TeamRole, 'owner'>[] = [
  'manager',
  'financial',
  'auditor',
  'reception',
  'barber',
];

export function FinanceSettingsTab({ config, onRefresh, onToast }: FinanceSettingsTabProps) {
  const [draft, setDraft] = useState<FinanceConfig>(config);
  const [members, setMembers] = useState<TeamMemberRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [saving, setSaving] = useState(false);

  // Add member
  const [mName, setMName] = useState('');
  const [mEmail, setMEmail] = useState('');
  const [mRole, setMRole] = useState<Exclude<TeamRole, 'owner'>>('reception');

  const loadExtras = useCallback(async () => {
    try {
      const [mRes, aRes] = await Promise.all([
        apiRequest<{ members: TeamMemberRecord[] }>('/api/team-members', { requireAuth: true }),
        apiRequest<{ logs: AuditLogEntry[] }>('/api/finance/audit', { requireAuth: true }),
      ]);
      setMembers(mRes.members || []);
      setAuditLogs(aRes.logs || []);
    } catch {
      // Non-critical if user lacks full audit permission
    }
  }, []);

  useEffect(() => {
    setDraft(config);
  }, [config]);

  useEffect(() => {
    void loadExtras();
  }, [loadExtras]);

  const handleSaveConfig = async () => {
    setSaving(true);
    try {
      await apiRequest('/api/finance/config', {
        method: 'PATCH',
        requireAuth: true,
        body: JSON.stringify(draft),
      });
      await onRefresh();
      onToast('success', 'Configurações financeiras salvas.');
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao salvar configurações.');
    } finally {
      setSaving(false);
    }
  };

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/team-members', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ name: mName.trim(), email: mEmail.trim(), role: mRole }),
      });
      setMName('');
      setMEmail('');
      await loadExtras();
      onToast('success', 'Acesso adicionado à equipe.');
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao adicionar membro.');
    }
  };

  const handleDeleteMember = async (id: number) => {
    try {
      await apiRequest(`/api/team-members/${id}`, { method: 'DELETE', requireAuth: true });
      await loadExtras();
      onToast('success', 'Membro removido.');
    } catch {
      onToast('error', 'Erro ao remover membro.');
    }
  };

  const updateFeeRule = (idx: number, patch: Partial<CardFeeRule>) => {
    setDraft((prev) => ({
      ...prev,
      cardFeeRules: prev.cardFeeRules.map((r, i) => (i === idx ? { ...r, ...patch } : r)),
    }));
  };

  return (
    <div className="space-y-8">
      {/* Payment Methods */}
      <section className="korte-surface rounded-3xl p-6 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-bold">Formas de pagamento habilitadas</h3>
            <p className="text-xs text-[#646675]">Ative ou desative individualmente os meios aceitos no PDV e comandas.</p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSaveConfig()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#6842FF] text-white text-xs font-semibold disabled:opacity-60"
          >
            <Save className="h-3.5 w-3.5" /> {saving ? 'Salvando...' : 'Salvar configurações'}
          </button>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {PAYMENT_METHODS.map((m) => (
            <label
              key={m}
              className="flex items-center gap-2.5 rounded-xl border border-black/10 dark:border-white/10 px-3 py-2.5 text-xs font-medium cursor-pointer"
            >
              <input
                type="checkbox"
                checked={draft.enabledPaymentMethods[m]}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    enabledPaymentMethods: { ...prev.enabledPaymentMethods, [m]: e.target.checked },
                  }))
                }
                className="accent-[#6842FF]"
              />
              {PAYMENT_METHOD_LABELS[m]}
            </label>
          ))}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-3 border-t border-black/8 dark:border-white/8">
          <div>
            <label className="block text-xs font-semibold mb-1">Desconto máximo permitido (%)</label>
            <input
              type="number"
              min={0}
              max={100}
              value={draft.maxDiscountPercent}
              onChange={(e) => setDraft((prev) => ({ ...prev, maxDiscountPercent: Number(e.target.value) || 0 }))}
              className="korte-input w-full rounded-xl px-3 py-2 text-xs tabular-nums"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold mb-1">Limite excepcional máximo (%)</label>
            <input
              type="number"
              min={0}
              max={100}
              value={draft.maxExceptionalDiscountPercent ?? 50}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  maxExceptionalDiscountPercent: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                }))
              }
              className="korte-input w-full rounded-xl px-3 py-2 text-xs tabular-nums"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold mb-1">Comissão padrão de produtos (%)</label>
            <input
              type="number"
              min={0}
              max={100}
              value={draft.defaultProductCommissionRate}
              onChange={(e) => setDraft((prev) => ({ ...prev, defaultProductCommissionRate: Number(e.target.value) || 0 }))}
              className="korte-input w-full rounded-xl px-3 py-2 text-xs tabular-nums"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 text-xs">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.autoOpenTabOnStart}
              onChange={(e) => setDraft((prev) => ({ ...prev, autoOpenTabOnStart: e.target.checked }))}
              className="accent-[#6842FF]"
            />
            Abrir comanda ao iniciar atendimento
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.requireCashOpenForPos}
              onChange={(e) => setDraft((prev) => ({ ...prev, requireCashOpenForPos: e.target.checked }))}
              className="accent-[#6842FF]"
            />
            Exigir caixa aberto para vender no PDV
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.allowExceptionalDiscounts !== false}
              onChange={(e) => setDraft((prev) => ({ ...prev, allowExceptionalDiscounts: e.target.checked }))}
              className="accent-[#6842FF]"
            />
            Permitir desconto excepcional sob aprovação
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.requireDiscountReason !== false}
              onChange={(e) => setDraft((prev) => ({ ...prev, requireDiscountReason: e.target.checked }))}
              className="accent-[#6842FF]"
            />
            Exigir justificativa em desconto excepcional
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.allowOwnerDiscountOverride !== false}
              onChange={(e) => setDraft((prev) => ({ ...prev, allowOwnerDiscountOverride: e.target.checked }))}
              className="accent-[#6842FF]"
            />
            Permitir liberação imediata pelo proprietário
          </label>
        </div>
      </section>

      {/* Card Fee Rules */}
      <section className="korte-surface rounded-3xl p-6 space-y-4">
        <h3 className="font-display text-base font-bold">Taxas de cartão e prazos de recebimento (D+N)</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[640px] text-xs">
            <thead>
              <tr className="border-b border-black/8 dark:border-white/8 text-[11px] uppercase text-[#646675]">
                <th className="py-2 pr-3">Modalidade</th>
                <th className="py-2 px-2">Parcelas</th>
                <th className="py-2 px-2">Taxa (%)</th>
                <th className="py-2 px-2">Prazo (dias)</th>
                <th className="py-2 px-2">Antecipação (%)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/8 dark:divide-white/8">
              {draft.cardFeeRules.map((rule, idx) => (
                <tr key={rule.id}>
                  <td className="py-2.5 pr-3 font-semibold">{rule.modality === 'debit' ? 'Débito' : 'Crédito'}</td>
                  <td className="py-2.5 px-2 tabular-nums">{rule.installments}x</td>
                  <td className="py-2.5 px-2">
                    <input
                      type="number"
                      step="0.01"
                      value={(rule.feeRateBps / 100).toFixed(2)}
                      onChange={(e) => updateFeeRule(idx, { feeRateBps: Math.round(Number(e.target.value) * 100) })}
                      className="korte-input w-20 rounded-lg px-2 py-1 tabular-nums"
                    />
                  </td>
                  <td className="py-2.5 px-2">
                    <input
                      type="number"
                      min={0}
                      max={365}
                      value={rule.settlementDays}
                      onChange={(e) => updateFeeRule(idx, { settlementDays: Math.max(0, Number(e.target.value) || 0) })}
                      className="korte-input w-20 rounded-lg px-2 py-1 tabular-nums"
                    />
                  </td>
                  <td className="py-2.5 px-2">
                    <input
                      type="number"
                      step="0.01"
                      value={(rule.anticipationFeeBps / 100).toFixed(2)}
                      onChange={(e) => updateFeeRule(idx, { anticipationFeeBps: Math.round(Number(e.target.value) * 100) })}
                      className="korte-input w-20 rounded-lg px-2 py-1 tabular-nums"
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* RBAC Matrix */}
      <section className="korte-surface rounded-3xl p-6 space-y-4">
        <div className="flex items-center gap-2">
          <Shield className="h-4 w-4 text-[#6842FF]" />
          <h3 className="font-display text-base font-bold">Permissões por perfil (RBAC)</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[720px] text-xs">
            <thead>
              <tr className="border-b border-black/8 dark:border-white/8 text-[11px] uppercase text-[#646675]">
                <th className="py-2 pr-3">Permissão granular</th>
                {EDITABLE_ROLES.map((role) => (
                  <th key={role} className="py-2 text-center px-2">
                    {TEAM_ROLE_LABELS[role].split(' ')[0]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-black/8 dark:divide-white/8">
              {(Object.keys(PERMISSION_LABELS) as (keyof PermissionMatrix)[]).map((perm) => (
                <tr key={perm}>
                  <td className="py-2.5 pr-3 font-medium">{PERMISSION_LABELS[perm]}</td>
                  {EDITABLE_ROLES.map((role) => (
                    <td key={role} className="py-2.5 text-center px-2">
                      <input
                        type="checkbox"
                        checked={Boolean(draft.rolePermissions[role]?.[perm])}
                        onChange={(e) =>
                          setDraft((prev) => ({
                            ...prev,
                            rolePermissions: {
                              ...prev.rolePermissions,
                              [role]: { ...prev.rolePermissions[role], [perm]: e.target.checked },
                            },
                          }))
                        }
                        className="accent-[#6842FF]"
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <form onSubmit={(e) => void handleAddMember(e)} className="grid grid-cols-1 sm:grid-cols-12 gap-2 pt-3 border-t border-black/8 dark:border-white/8">
          <input required value={mName} onChange={(e) => setMName(e.target.value)} placeholder="Nome" className="korte-input sm:col-span-4 rounded-xl px-3 py-2 text-xs" />
          <input required type="email" value={mEmail} onChange={(e) => setMEmail(e.target.value)} placeholder="E-mail" className="korte-input sm:col-span-4 rounded-xl px-3 py-2 text-xs" />
          <select value={mRole} onChange={(e) => setMRole(e.target.value as Exclude<TeamRole, 'owner'>)} className="korte-input sm:col-span-2 rounded-xl px-2 py-2 text-xs">
            <option value="manager">Gerente</option>
            <option value="financial">Financeiro</option>
            <option value="auditor">Auditor</option>
            <option value="reception">Recepção</option>
            <option value="barber">Barbeiro</option>
          </select>
          <button type="submit" className="sm:col-span-2 inline-flex items-center justify-center gap-1 rounded-xl bg-[#141416] dark:bg-white text-white dark:text-[#141416] text-xs font-semibold py-2 cursor-pointer">
            <Plus className="h-3.5 w-3.5" /> Adicionar
          </button>
        </form>
        {members.length > 0 && (
          <div className="divide-y divide-black/8 dark:divide-white/8 text-xs">
            {members.map((m) => (
              <div key={m.id} className="py-2 flex items-center justify-between">
                <span>
                  <strong>{m.name}</strong> ({m.email}) — {TEAM_ROLE_LABELS[m.role] || m.role}
                </span>
                <button type="button" onClick={() => void handleDeleteMember(m.id)} className="p-1 text-[#C9363B] cursor-pointer">
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Immutable Audit Trail */}
      <section className="korte-surface rounded-3xl p-6 space-y-3">
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-[#6842FF]" />
          <h3 className="font-display text-base font-bold">Histórico de auditoria (imutável)</h3>
        </div>
        {auditLogs.length === 0 ? (
          <p className="text-xs text-[#646675]">Nenhum evento auditado ainda.</p>
        ) : (
          <div className="max-h-64 overflow-y-auto divide-y divide-black/8 dark:divide-white/8 text-xs">
            {auditLogs.map((l) => (
              <div key={l.id} className="py-2 flex items-center justify-between gap-4">
                <span className="truncate">
                  <strong className="text-[#141416] dark:text-[#F3F4F8]">{getAuditActionLabel(l.action)}</strong> · {l.entityType}
                  {l.entityId ? ` #${l.entityId}` : ''}
                </span>
                <span className="text-[#646675] tabular-nums shrink-0">
                  {new Date(l.createdAt).toLocaleString('pt-BR')}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
