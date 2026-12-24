import { useMemo, useState } from 'react';
import { Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { Modal } from '../ui/Modal.tsx';
import { ConfirmDialog } from '../ui/ConfirmDialog.tsx';
import { apiRequest } from '../../lib/api.ts';
import { formatCurrencyBRL } from '../../utils/scheduling.ts';
import type { ServiceItem, WorkspacePayload } from '../../types/index.ts';

interface ServicosViewProps {
  workspace: WorkspacePayload;
  onRefresh: () => Promise<void>;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}

export function ServicosView({ workspace, onRefresh, onToast }: ServicosViewProps) {
  const { services, appointments } = workspace;
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ServiceItem | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ServiceItem | null>(null);
  const [saving, setSaving] = useState(false);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('Cabelo');
  const [price, setPrice] = useState('60');
  const [duration, setDuration] = useState('40');
  const [defaultCommissionRate, setDefaultCommissionRate] = useState('');
  const [isActive, setIsActive] = useState(true);

  const statsByService = useMemo(() => {
    const map = new Map<number, { count: number; revenue: number }>();
    for (const a of appointments) {
      if (a.status === 'canceled') continue;
      const cur = map.get(a.serviceId) || { count: 0, revenue: 0 };
      cur.count += 1;
      cur.revenue += a.priceCentsSnapshot;
      map.set(a.serviceId, cur);
    }
    return map;
  }, [appointments]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return services;
    return services.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.category.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q),
    );
  }, [services, search]);

  const openCreate = () => {
    setEditing(null);
    setName('');
    setDescription('');
    setCategory('Cabelo');
    setPrice('60');
    setDuration('40');
    setDefaultCommissionRate('');
    setIsActive(true);
    setModalOpen(true);
  };

  const openEdit = (s: ServiceItem) => {
    setEditing(s);
    setName(s.name);
    setDescription(s.description);
    setCategory(s.category);
    setPrice(String((s.priceCents / 100).toFixed(2)));
    setDuration(String(s.durationMinutes));
    setDefaultCommissionRate(
      s.defaultCommissionRate !== null && s.defaultCommissionRate !== undefined
        ? String(s.defaultCommissionRate)
        : '',
    );
    setIsActive(s.isActive);
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const priceCents = Math.round(Number(price.replace(',', '.')) * 100);
    const durationMinutes = Math.round(Number(duration));
    if (name.trim().length < 2 || Number.isNaN(priceCents) || priceCents < 0 || durationMinutes < 5) {
      onToast('error', 'Verifique nome, preço e duração (mínimo 5 min).');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        description: description.trim(),
        category: category.trim() || 'Cabelo',
        priceCents,
        durationMinutes,
        defaultCommissionRate:
          defaultCommissionRate.trim() !== ''
            ? Math.max(0, Math.min(100, Math.round(Number(defaultCommissionRate))))
            : null,
        isActive,
      };
      if (editing) {
        await apiRequest(`/api/services/${editing.id}`, {
          method: 'PATCH',
          requireAuth: true,
          body: JSON.stringify(payload),
        });
        onToast('success', 'Serviço atualizado. Valores de agendamentos antigos foram preservados.');
      } else {
        await apiRequest('/api/services', {
          method: 'POST',
          requireAuth: true,
          body: JSON.stringify(payload),
        });
        onToast('success', 'Serviço cadastrado.');
      }
      setModalOpen(false);
      await onRefresh();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Erro ao salvar serviço.');
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async (s: ServiceItem) => {
    try {
      await apiRequest(`/api/services/${s.id}`, {
        method: 'PATCH',
        requireAuth: true,
        body: JSON.stringify({ isActive: !s.isActive }),
      });
      await onRefresh();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Erro ao alterar status.');
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setSaving(true);
    try {
      await apiRequest(`/api/services/${deleteTarget.id}`, {
        method: 'DELETE',
        requireAuth: true,
      });
      setDeleteTarget(null);
      await onRefresh();
      onToast('success', 'Serviço excluído.');
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Não foi possível excluir.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight">
            Serviços
          </h1>
          <p className="text-sm text-[#646675] dark:text-[#9C9FB0]">
            Alterações de preço valem apenas para novas reservas e preservam seu histórico.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#5B45F6] hover:bg-[#4A34E3] text-white text-xs font-semibold whitespace-nowrap self-start sm:self-auto"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          Criar serviço
        </button>
      </div>

      <div className="relative max-w-sm">
        <Search className="h-4 w-4 text-[#646675] absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
        <input
          type="search"
          aria-label="Pesquisar serviço"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Buscar por nome ou categoria..."
          className="korte-input w-full rounded-xl pl-9 pr-3 py-2 text-xs"
        />
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-3xl bg-white dark:bg-[#14161F] border border-black/8 dark:border-white/10 p-12 text-center text-sm text-[#646675] dark:text-[#9C9FB0]">
          Nenhum serviço encontrado.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-3xl bg-white dark:bg-[#14161F] border border-black/8 dark:border-white/10">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-black/8 dark:border-white/8 text-xs text-[#646675] dark:text-[#9C9FB0]">
                <th className="py-3.5 px-5 font-medium">Serviço</th>
                <th className="py-3.5 px-4 font-medium text-right">Duração</th>
                <th className="py-3.5 px-4 font-medium text-right">Preço</th>
                <th className="py-3.5 px-4 font-medium text-right">Reservas</th>
                <th className="py-3.5 px-4 font-medium text-right">Faturamento</th>
                <th className="py-3.5 px-4 font-medium">Status</th>
                <th className="py-3.5 px-5 font-medium text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/6 dark:divide-white/6">
              {filtered.map((s) => {
                const st = statsByService.get(s.id) || { count: 0, revenue: 0 };
                return (
                  <tr key={s.id} className={!s.isActive ? 'opacity-60' : ''}>
                    <td className="py-4 px-5">
                      <p className="font-semibold">{s.name}</p>
                      <p className="text-xs text-[#646675] dark:text-[#9C9FB0] max-w-md truncate">
                        {s.category}
                        {s.description ? ` · ${s.description}` : ''}
                      </p>
                    </td>
                    <td className="py-4 px-4 text-right font-mono text-xs tabular-nums">
                      {s.durationMinutes} min
                    </td>
                    <td className="py-4 px-4 text-right font-mono font-semibold tabular-nums">
                      {formatCurrencyBRL(s.priceCents)}
                    </td>
                    <td className="py-4 px-4 text-right font-mono tabular-nums">{st.count}</td>
                    <td className="py-4 px-4 text-right font-mono tabular-nums">
                      {formatCurrencyBRL(st.revenue)}
                    </td>
                    <td className="py-4 px-4">
                      <button
                        type="button"
                        onClick={() => void toggleActive(s)}
                        className={`text-xs font-semibold ${
                          s.isActive
                            ? 'text-[#11845B] dark:text-[#34D399]'
                            : 'text-[#646675] dark:text-[#9C9FB0]'
                        }`}
                      >
                        {s.isActive ? 'Disponível' : 'Desativado'}
                      </button>
                    </td>
                    <td className="py-4 px-5 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => openEdit(s)}
                        aria-label={`Editar ${s.name}`}
                        className="inline-flex items-center justify-center h-8 w-8 rounded-lg text-[#646675] hover:text-[#171821] hover:bg-[#F5F6F8] dark:hover:text-white dark:hover:bg-[#1B1E2A] mr-1"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(s)}
                        aria-label={`Excluir ${s.name}`}
                        className="inline-flex items-center justify-center h-8 w-8 rounded-lg text-[#646675] hover:text-[#E5484D] hover:bg-[#E5484D]/10"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? 'Editar serviço' : 'Novo serviço'}
        maxWidth="md"
      >
        <form onSubmit={handleSave} className="space-y-4">
          <div>
            <label htmlFor="sv-name" className="block text-xs font-medium mb-1">Nome do serviço</label>
            <input id="sv-name" required value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Corte Degradê" className="korte-input w-full rounded-xl px-3.5 py-2 text-sm" />
          </div>
          <div>
            <label htmlFor="sv-desc" className="block text-xs font-medium mb-1">Descrição</label>
            <textarea id="sv-desc" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} className="korte-input w-full rounded-xl px-3.5 py-2 text-sm resize-none" />
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label htmlFor="sv-cat" className="block text-xs font-medium mb-1">Categoria</label>
              <input id="sv-cat" value={category} onChange={(e) => setCategory(e.target.value)} className="korte-input w-full rounded-xl px-3 py-2 text-sm" />
            </div>
            <div>
              <label htmlFor="sv-price" className="block text-xs font-medium mb-1">Preço (R$)</label>
              <input id="sv-price" type="number" step="0.5" min={0} required value={price} onChange={(e) => setPrice(e.target.value)} className="korte-input w-full rounded-xl px-3 py-2 text-sm tabular-nums" />
            </div>
            <div>
              <label htmlFor="sv-dur" className="block text-xs font-medium mb-1">Duração (min)</label>
              <input id="sv-dur" type="number" step={5} min={5} required value={duration} onChange={(e) => setDuration(e.target.value)} className="korte-input w-full rounded-xl px-3 py-2 text-sm tabular-nums" />
            </div>
            <div>
              <label htmlFor="sv-comm" className="block text-xs font-medium mb-1">Comissão padrão %</label>
              <input id="sv-comm" type="number" min={0} max={100} value={defaultCommissionRate} onChange={(e) => setDefaultCommissionRate(e.target.value)} placeholder="Opcional" className="korte-input w-full rounded-xl px-3 py-2 text-sm tabular-nums" />
            </div>
          </div>
          <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
            <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} className="h-4 w-4 accent-[#5B45F6]" />
            Disponível para agendamento
          </label>
          <div className="flex justify-end gap-3 pt-2">
            <button type="button" onClick={() => setModalOpen(false)} className="px-4 py-2 rounded-xl text-sm font-medium hover:bg-[#F5F6F8] dark:hover:bg-[#1B1E2A]">Cancelar</button>
            <button type="submit" disabled={saving} className="px-5 py-2 rounded-xl bg-[#5B45F6] hover:bg-[#4A34E3] text-white text-sm font-semibold disabled:opacity-60">
              {saving ? 'Salvando...' : 'Salvar serviço'}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Excluir serviço"
        description={`Deseja excluir "${deleteTarget?.name}"? Caso já tenha agendamentos no histórico, o sistema impedirá a exclusão e você poderá apenas desativá-lo.`}
        confirmLabel="Excluir"
        danger
        loading={saving}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
