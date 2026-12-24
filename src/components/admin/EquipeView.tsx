import { useMemo, useState } from 'react';
import { LayoutGrid, List, Pencil, Plus, Trash2 } from 'lucide-react';
import { Avatar } from '../ui/Avatar.tsx';
import { Modal } from '../ui/Modal.tsx';
import { ConfirmDialog } from '../ui/ConfirmDialog.tsx';
import { ScheduleEditor } from '../ui/ScheduleEditor.tsx';
import { apiRequest } from '../../lib/api.ts';
import { DEMO_IMAGES } from '../../utils/media.ts';
import { formatCurrencyBRL, getProfessionalDisplayName, toDateKey } from '../../utils/scheduling.ts';
import type { Professional, WeeklySchedule, WorkspacePayload } from '../../types/index.ts';

interface EquipeViewProps {
  workspace: WorkspacePayload;
  onRefresh: () => Promise<void>;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}

const PORTRAIT_PRESETS = [
  DEMO_IMAGES.barberLucas,
  DEMO_IMAGES.barberRafael,
  DEMO_IMAGES.barberMateus,
];

export function EquipeView({ workspace, onRefresh, onToast }: EquipeViewProps) {
  const { professionals, appointments, barbershop } = workspace;
  const [layout, setLayout] = useState<'grid' | 'list'>('grid');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Professional | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Professional | null>(null);
  const [saving, setSaving] = useState(false);

  const [name, setName] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [specialty, setSpecialty] = useState('');
  const [bio, setBio] = useState('');
  const [phone, setPhone] = useState('');
  const [photoUrl, setPhotoUrl] = useState('');
  const [commissionRate, setCommissionRate] = useState(50);
  const [cardFeePercent, setCardFeePercent] = useState('2.5');
  const [deductCardFee, setDeductCardFee] = useState(false);
  const [isActive, setIsActive] = useState(true);
  const [workHours, setWorkHours] = useState<WeeklySchedule>(barbershop.businessHoursJson);

  const todayKey = toDateKey(new Date());

  const statsByProf = useMemo(() => {
    const map = new Map<number, { upcoming: number; completed: number; revenue: number }>();
    for (const p of professionals) {
      map.set(p.id, { upcoming: 0, completed: 0, revenue: 0 });
    }
    for (const a of appointments) {
      const s = map.get(a.professionalId);
      if (!s) continue;
      if (a.status === 'completed') {
        s.completed++;
        s.revenue += a.priceCentsSnapshot;
      } else if ((a.status === 'confirmed' || a.status === 'pending') && a.date >= todayKey) {
        s.upcoming++;
      }
    }
    return map;
  }, [professionals, appointments, todayKey]);

  const openCreate = () => {
    setEditing(null);
    setName('');
    setDisplayName('');
    setSpecialty('');
    setBio('');
    setPhone('');
    setPhotoUrl('');
    setCommissionRate(50);
    setCardFeePercent('2.5');
    setDeductCardFee(false);
    setIsActive(true);
    setWorkHours(barbershop.businessHoursJson);
    setModalOpen(true);
  };

  const openEdit = (p: Professional) => {
    setEditing(p);
    setName(p.name);
    setDisplayName(p.displayName || '');
    setSpecialty(p.specialty);
    setBio(p.bio);
    setPhone(p.phone);
    setPhotoUrl(p.photoUrl || '');
    setCommissionRate(p.commissionRate);
    setCardFeePercent(String((p.cardFeeRate || 0) / 100));
    setDeductCardFee(p.deductCardFee);
    setIsActive(p.isActive);
    setWorkHours(p.workHoursJson || barbershop.businessHoursJson);
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (name.trim().length < 2) {
      onToast('error', 'Informe o nome do profissional.');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        displayName: displayName.trim() || null,
        specialty: specialty.trim(),
        bio: bio.trim(),
        phone: phone.trim(),
        photoUrl: photoUrl.trim() || null,
        commissionRate: Math.max(0, Math.min(100, Math.round(commissionRate))),
        cardFeeRate: Math.max(0, Math.round(Number(cardFeePercent.replace(',', '.') || 0) * 100)),
        deductCardFee,
        isActive,
        workHoursJson: workHours,
      };
      if (editing) {
        await apiRequest(`/api/professionals/${editing.id}`, {
          method: 'PATCH',
          requireAuth: true,
          body: JSON.stringify(payload),
        });
        onToast('success', 'Profissional atualizado.');
      } else {
        await apiRequest('/api/professionals', {
          method: 'POST',
          requireAuth: true,
          body: JSON.stringify(payload),
        });
        onToast('success', 'Profissional cadastrado.');
      }
      setModalOpen(false);
      await onRefresh();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Erro ao salvar profissional.');
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async (p: Professional) => {
    try {
      await apiRequest(`/api/professionals/${p.id}`, {
        method: 'PATCH',
        requireAuth: true,
        body: JSON.stringify({ isActive: !p.isActive }),
      });
      await onRefresh();
      onToast('info', p.isActive ? `${p.name} desativado.` : `${p.name} ativado.`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Erro ao alterar status.');
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setSaving(true);
    try {
      await apiRequest(`/api/professionals/${deleteTarget.id}`, {
        method: 'DELETE',
        requireAuth: true,
      });
      setDeleteTarget(null);
      await onRefresh();
      onToast('success', 'Profissional removido.');
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Erro ao remover.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight">Equipe</h1>
          <p className="text-sm text-[#646675] dark:text-[#9C9FB0] tabular-nums">
            {professionals.filter((p) => p.isActive).length} ativos de {professionals.length}{' '}
            cadastrados
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <div className="inline-flex items-center p-1 rounded-xl bg-white dark:bg-[#14161F] border border-black/8 dark:border-white/10">
            <button
              type="button"
              onClick={() => setLayout('grid')}
              aria-label="Visualização em galeria"
              aria-pressed={layout === 'grid'}
              className={`h-8 w-8 inline-flex items-center justify-center rounded-lg ${
                layout === 'grid'
                  ? 'bg-[#171821] text-white dark:bg-[#5B45F6]'
                  : 'text-[#646675] dark:text-[#9C9FB0]'
              }`}
            >
              <LayoutGrid className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setLayout('list')}
              aria-label="Visualização em lista"
              aria-pressed={layout === 'list'}
              className={`h-8 w-8 inline-flex items-center justify-center rounded-lg ${
                layout === 'list'
                  ? 'bg-[#171821] text-white dark:bg-[#5B45F6]'
                  : 'text-[#646675] dark:text-[#9C9FB0]'
              }`}
            >
              <List className="h-4 w-4" />
            </button>
          </div>
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#5B45F6] hover:bg-[#4A34E3] text-white text-xs font-semibold whitespace-nowrap"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Cadastrar profissional
          </button>
        </div>
      </div>

      {professionals.length === 0 ? (
        <div className="rounded-3xl bg-white dark:bg-[#14161F] border border-black/8 dark:border-white/10 p-12 text-center space-y-3">
          <p className="font-display text-lg font-bold">Nenhum profissional cadastrado</p>
          <p className="text-sm text-[#646675] dark:text-[#9C9FB0]">
            Adicione você mesmo ou sua equipe para liberar a agenda e os repasses de comissão.
          </p>
          <button
            type="button"
            onClick={openCreate}
            className="px-4 py-2.5 rounded-xl bg-[#5B45F6] text-white text-xs font-semibold"
          >
            Adicionar primeiro profissional
          </button>
        </div>
      ) : layout === 'grid' ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {professionals.map((p) => {
            const st = statsByProf.get(p.id) || { upcoming: 0, completed: 0, revenue: 0 };
            return (
              <div
                key={p.id}
                className={`rounded-3xl bg-white dark:bg-[#14161F] border border-black/8 dark:border-white/10 p-6 space-y-5 ${
                  !p.isActive ? 'opacity-65' : ''
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3.5 min-w-0">
                    <Avatar src={p.photoUrl} name={p.name} size="lg" rounded="2xl" />
                    <div className="min-w-0">
                      <p
                        className={`text-[11px] font-semibold ${
                          p.isActive
                            ? 'text-[#11845B] dark:text-[#34D399]'
                            : 'text-[#646675] dark:text-[#9C9FB0]'
                        }`}
                      >
                        {p.isActive ? 'Ativo' : 'Inativo'} · Comissão {p.commissionRate}%
                      </p>
                      <h2 className="font-display text-base font-bold truncate">
                        {getProfessionalDisplayName(p)}
                      </h2>
                      <p className="text-xs text-[#646675] dark:text-[#9C9FB0] truncate">
                        {p.displayName ? `${p.name} · ` : ''}
                        {p.specialty || 'Barbeiro'}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-3 pt-4 border-t border-black/6 dark:border-white/6 text-xs tabular-nums">
                  <div>
                    <span className="text-[#646675] dark:text-[#9C9FB0]">Próximos</span>
                    <p className="font-mono text-sm font-semibold mt-0.5">{st.upcoming}</p>
                  </div>
                  <div>
                    <span className="text-[#646675] dark:text-[#9C9FB0]">Concluídos</span>
                    <p className="font-mono text-sm font-semibold mt-0.5">{st.completed}</p>
                  </div>
                  <div>
                    <span className="text-[#646675] dark:text-[#9C9FB0]">Gerado</span>
                    <p className="font-mono text-sm font-semibold mt-0.5">
                      {formatCurrencyBRL(st.revenue)}
                    </p>
                  </div>
                </div>

                <div className="flex items-center justify-between pt-2 text-xs">
                  <button
                    type="button"
                    onClick={() => void toggleActive(p)}
                    className="font-medium text-[#646675] hover:text-[#171821] dark:text-[#9C9FB0] dark:hover:text-white"
                  >
                    {p.isActive ? 'Desativar' : 'Ativar'}
                  </button>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openEdit(p)}
                      aria-label={`Editar ${p.name}`}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#F5F6F8] dark:bg-[#1B1E2A] font-semibold hover:bg-[#ECEEF2] dark:hover:bg-[#232738]"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      Editar
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(p)}
                      aria-label={`Excluir ${p.name}`}
                      className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-[#646675] hover:text-[#E5484D] hover:bg-[#E5484D]/10"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-3xl bg-white dark:bg-[#14161F] border border-black/8 dark:border-white/10">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-black/8 dark:border-white/8 text-xs text-[#646675] dark:text-[#9C9FB0]">
                <th className="py-3.5 px-5 font-medium">Profissional</th>
                <th className="py-3.5 px-4 font-medium">Situação</th>
                <th className="py-3.5 px-4 font-medium text-right">Comissão</th>
                <th className="py-3.5 px-4 font-medium text-right">Concluídos</th>
                <th className="py-3.5 px-4 font-medium text-right">Faturamento</th>
                <th className="py-3.5 px-5 font-medium text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/6 dark:divide-white/6">
              {professionals.map((p) => {
                const st = statsByProf.get(p.id) || { upcoming: 0, completed: 0, revenue: 0 };
                return (
                  <tr key={p.id}>
                    <td className="py-3.5 px-5">
                      <div className="flex items-center gap-3">
                        <Avatar src={p.photoUrl} name={p.name} size="sm" />
                        <div>
                          <p className="font-semibold">{getProfessionalDisplayName(p)}</p>
                          <p className="text-xs text-[#646675] dark:text-[#9C9FB0]">
                            {p.specialty} {p.phone ? `· ${p.phone}` : ''}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-xs font-semibold">
                      <span className={p.isActive ? 'text-[#11845B] dark:text-[#34D399]' : 'text-[#646675]'}>
                        {p.isActive ? 'Ativo' : 'Inativo'}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums">
                      {p.commissionRate}%
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums">
                      {st.completed}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono font-semibold tabular-nums">
                      {formatCurrencyBRL(st.revenue)}
                    </td>
                    <td className="py-3.5 px-5 text-right">
                      <button
                        type="button"
                        onClick={() => openEdit(p)}
                        className="text-xs font-semibold text-[#5B45F6] dark:text-[#A99BFF] hover:underline mr-3"
                      >
                        Editar
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(p)}
                        className="text-xs font-semibold text-[#C9363B] hover:underline"
                      >
                        Excluir
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Create / Edit modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? 'Editar profissional' : 'Novo profissional'}
        maxWidth="2xl"
      >
        <form onSubmit={handleSave} className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="pf-name" className="block text-xs font-medium mb-1">Nome completo</label>
              <input id="pf-name" required value={name} onChange={(e) => setName(e.target.value)} className="korte-input w-full rounded-xl px-3.5 py-2 text-sm" />
            </div>
            <div>
              <label htmlFor="pf-display" className="block text-xs font-medium mb-1">
                Nome público de exibição (opcional)
              </label>
              <input
                id="pf-display"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Ex.: Lucas Barber"
                className="korte-input w-full rounded-xl px-3.5 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="pf-spec" className="block text-xs font-medium mb-1">Especialidade</label>
              <input id="pf-spec" value={specialty} onChange={(e) => setSpecialty(e.target.value)} placeholder="Ex.: Degradê e Barba" className="korte-input w-full rounded-xl px-3.5 py-2 text-sm" />
            </div>
            <div>
              <label htmlFor="pf-phone" className="block text-xs font-medium mb-1">Telefone</label>
              <input id="pf-phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="(11) 99999-0000" className="korte-input w-full rounded-xl px-3.5 py-2 text-sm" />
            </div>
            <div>
              <label htmlFor="pf-photo" className="block text-xs font-medium mb-1">URL da foto (opcional)</label>
              <input id="pf-photo" value={photoUrl} onChange={(e) => setPhotoUrl(e.target.value)} placeholder="https://..." className="korte-input w-full rounded-xl px-3.5 py-2 text-sm" />
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs text-[#646675] dark:text-[#9C9FB0]">
            <span>Retratos prontos:</span>
            {PORTRAIT_PRESETS.map((url, idx) => (
              <button
                key={url}
                type="button"
                onClick={() => setPhotoUrl(url)}
                aria-label={`Usar retrato ${idx + 1}`}
                className="rounded-full overflow-hidden ring-2 ring-transparent hover:ring-[#5B45F6]"
              >
                <Avatar src={url} name={`P${idx + 1}`} size="xs" />
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-black/8 dark:border-white/8">
            <div>
              <label htmlFor="pf-comm" className="block text-xs font-medium mb-1">Comissão (%)</label>
              <input id="pf-comm" type="number" min={0} max={100} value={commissionRate} onChange={(e) => setCommissionRate(Number(e.target.value))} className="korte-input w-full rounded-xl px-3.5 py-2 text-sm tabular-nums" />
            </div>
            <div>
              <label htmlFor="pf-fee" className="block text-xs font-medium mb-1">Taxa cartão (%)</label>
              <input id="pf-fee" type="number" min={0} max={20} step="0.1" value={cardFeePercent} onChange={(e) => setCardFeePercent(e.target.value)} className="korte-input w-full rounded-xl px-3.5 py-2 text-sm tabular-nums" />
            </div>
            <label className="flex items-center gap-2 text-xs font-medium pt-5 cursor-pointer">
              <input type="checkbox" checked={deductCardFee} onChange={(e) => setDeductCardFee(e.target.checked)} className="h-4 w-4 accent-[#5B45F6]" />
              Descontar taxa de cartão
            </label>
          </div>

          <div className="pt-2 border-t border-black/8 dark:border-white/8">
            <p className="text-xs font-semibold mb-2">Jornada de trabalho individual</p>
            <ScheduleEditor value={workHours} onChange={setWorkHours} compact />
          </div>

          <div className="flex justify-end gap-3 pt-2">
            <button type="button" onClick={() => setModalOpen(false)} className="px-4 py-2.5 rounded-xl text-sm font-medium hover:bg-[#F5F6F8] dark:hover:bg-[#1B1E2A]">Cancelar</button>
            <button type="submit" disabled={saving} className="px-5 py-2.5 rounded-xl bg-[#5B45F6] hover:bg-[#4A34E3] text-white text-sm font-semibold disabled:opacity-60">
              {saving ? 'Salvando...' : 'Salvar profissional'}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Excluir profissional"
        description={`Tem certeza que deseja remover ${deleteTarget?.name}? Os agendamentos vinculados a este profissional também serão removidos.`}
        confirmLabel="Excluir"
        danger
        loading={saving}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
