import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  ArrowLeft,
  CalendarPlus,
  MessageCircle,
  Pencil,
  StickyNote,
  History,
  ImagePlus,
  Trash2,
  ShieldCheck,
  Columns2,
  AlertTriangle,
  Plus,
  Tag,
} from 'lucide-react';
import { apiRequest, getActiveBearerToken, ApiError } from '../../lib/api.ts';
import { SEGMENT_LABELS } from '../../utils/crm.ts';
import {
  formatCurrencyBRL,
  formatDateShortBR,
  formatPhoneBR,
  minutesToTime,
} from '../../utils/scheduling.ts';
import { Avatar } from '../ui/Avatar.tsx';
import { AppointmentStatusText } from '../ui/StatusText.tsx';
import { Modal } from '../ui/Modal.tsx';
import { WhatsAppComposerModal } from './WhatsAppComposerModal.tsx';
import type {
  Appointment,
  Barbershop,
  ClientActivityNote,
  ClientCutPhoto,
  ClientRecord,
  ClientSummary,
  CrmConfig,
  Professional,
} from '../../types/index.ts';

interface ClientProfileViewProps {
  summary: ClientSummary;
  crmVersion?: number;
  barbershop: Barbershop;
  crmConfig: CrmConfig;
  professionals: Professional[];
  onBack: () => void;
  onClientUpdated: () => Promise<void>;
  onClientDeleted: () => Promise<void>;
  onNewAppointment: (client: { name: string; whatsapp: string; email?: string | null }) => void;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}

type ProfileTab = 'overview' | 'history' | 'preferences' | 'gallery';

/**
 * Loads private cut photos through the authenticated tenant-checked endpoint
 * and revokes Object URLs on unmount so binary data works with both HttpOnly
 * cookies and in-memory Bearer session tokens.
 */
function AuthCutPhoto({
  clientId,
  photo,
  className = '',
}: {
  clientId: number;
  photo: ClientCutPhoto;
  className?: string;
}) {
  const [src, setSrc] = useState<string | null>(photo.imageUrl || null);

  useEffect(() => {
    if (!photo.hasBinaryData) {
      setSrc(photo.imageUrl || null);
      return;
    }
    let active = true;
    let objectUrl: string | null = null;

    (async () => {
      try {
        const headers: HeadersInit = { 'X-Requested-With': 'KorteSPA' };
        const token = await getActiveBearerToken();
        if (token) headers['Authorization'] = `Bearer ${token}`;
        const res = await fetch(`/api/clients/${clientId}/photos/${photo.id}/file`, {
          headers,
          credentials: 'include',
        });
        if (!res.ok) return;
        const blob = await res.blob();
        objectUrl = URL.createObjectURL(blob);
        if (active) setSrc(objectUrl);
      } catch {
        // Silent fallback placeholder
      }
    })();

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [clientId, photo.id, photo.hasBinaryData, photo.imageUrl]);

  if (!src) {
    return (
      <div className={`bg-[var(--korte-surface-2)] flex items-center justify-center text-xs text-[var(--korte-muted)] ${className}`}>
        Foto privada
      </div>
    );
  }
  return <img src={src} alt={photo.caption || 'Registro do corte'} className={`object-cover ${className}`} />;
}

async function compressImageToBase64(file: File): Promise<{ base64: string; mime: 'image/jpeg' | 'image/webp' }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Não foi possível ler o arquivo.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Formato de imagem não suportado.'));
      img.onload = () => {
        const maxDim = 1200;
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          const ratio = Math.min(maxDim / width, maxDim / height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error('Falha ao processar imagem.'));
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
        const base64 = dataUrl.split(',')[1] || '';
        resolve({ base64, mime: 'image/jpeg' });
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export function ClientProfileView({
  summary,
  crmVersion = 0,
  barbershop,
  crmConfig,
  professionals,
  onBack,
  onClientUpdated,
  onClientDeleted,
  onNewAppointment,
  onToast,
}: ClientProfileViewProps) {
  const [tab, setTab] = useState<ProfileTab>('overview');
  const [loading, setLoading] = useState(true);
  const [client, setClient] = useState<ClientRecord>(summary);
  const [appts, setAppts] = useState<Appointment[]>([]);
  const [notesList, setNotesList] = useState<ClientActivityNote[]>([]);
  const [photos, setPhotos] = useState<ClientCutPhoto[]>([]);

  const [waOpen, setWaOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [photoModalOpen, setPhotoModalOpen] = useState(false);
  const [compareIds, setCompareIds] = useState<number[]>([]);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const [newNoteText, setNewNoteText] = useState('');
  const [savingNote, setSavingNote] = useState(false);

  const [editForm, setEditForm] = useState({
    name: summary.name,
    whatsapp: summary.whatsapp,
    email: summary.email || '',
    birthDate: summary.birthDate || '',
    notes: summary.notes || '',
    preferences: summary.preferences || '',
    preferredProfessionalId: summary.preferredProfessionalId ? String(summary.preferredProfessionalId) : '',
    appointmentRemindersConsent: summary.appointmentRemindersConsent ?? true,
    promoConsent: summary.promoConsent,
    photoConsent: summary.photoConsent ?? false,
    status: summary.status,
    tagsText: summary.tagsJson.join(', '),
  });
  const [savingEdit, setSavingEdit] = useState(false);

  const [photoForm, setPhotoForm] = useState<{
    base64: string;
    mime: 'image/jpeg' | 'image/webp' | 'image/png' | null;
    preview: string | null;
    caption: string;
    professionalId: string;
    takenAt: string;
    consentGranted: boolean;
  }>({
    base64: '',
    mime: null,
    preview: null,
    caption: '',
    professionalId: summary.favoriteProfessionalId ? String(summary.favoriteProfessionalId) : '',
    takenAt: new Date().toISOString().slice(0, 10),
    consentGranted: false,
  });
  const [uploadingPhoto, setUploadingPhoto] = useState(false);

  const loadDetail = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiRequest<{
        client: ClientRecord;
        appointments: Appointment[];
        notes: ClientActivityNote[];
        photos: ClientCutPhoto[];
      }>(`/api/clients/${summary.id}`, { requireAuth: true });
      setClient(data.client);
      setAppts(data.appointments);
      setNotesList(data.notes);
      setPhotos(data.photos);
      setEditForm({
        name: data.client.name,
        whatsapp: data.client.whatsapp,
        email: data.client.email || '',
        birthDate: data.client.birthDate || '',
        notes: data.client.notes || '',
        preferences: data.client.preferences || '',
        preferredProfessionalId: data.client.preferredProfessionalId
          ? String(data.client.preferredProfessionalId)
          : '',
        appointmentRemindersConsent: data.client.appointmentRemindersConsent ?? true,
        promoConsent: data.client.promoConsent,
        photoConsent: data.client.photoConsent ?? false,
        status: data.client.status,
        tagsText: data.client.tagsJson.join(', '),
      });
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao carregar histórico do cliente.');
    } finally {
      setLoading(false);
    }
  }, [summary.id, onToast]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail, crmVersion]);

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    setSavingEdit(true);
    try {
      const tags = editForm.tagsText
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 20);
      await apiRequest(`/api/clients/${client.id}`, {
        method: 'PATCH',
        requireAuth: true,
        body: JSON.stringify({
          name: editForm.name,
          whatsapp: editForm.whatsapp,
          email: editForm.email || null,
          birthDate: editForm.birthDate || null,
          notes: editForm.notes,
          preferences: editForm.preferences,
          preferredProfessionalId: editForm.preferredProfessionalId
            ? Number(editForm.preferredProfessionalId)
            : null,
          appointmentRemindersConsent: editForm.appointmentRemindersConsent,
          promoConsent: editForm.promoConsent,
          photoConsent: editForm.photoConsent,
          consentSource: 'admin_profile',
          status: editForm.status,
          tagsJson: tags,
        }),
      });
      setEditOpen(false);
      onToast('success', 'Cadastro atualizado.');
      await Promise.all([loadDetail(), onClientUpdated()]);
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Não foi possível salvar.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleAddNote = async (e: FormEvent) => {
    e.preventDefault();
    if (!newNoteText.trim()) return;
    setSavingNote(true);
    try {
      await apiRequest(`/api/clients/${client.id}/notes`, {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ content: newNoteText.trim() }),
      });
      setNewNoteText('');
      setNoteOpen(false);
      onToast('success', 'Observação adicionada.');
      await loadDetail();
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao adicionar observação.');
    } finally {
      setSavingNote(false);
    }
  };

  const handlePhotoFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const { base64, mime } = await compressImageToBase64(file);
      const preview = `data:${mime};base64,${base64}`;
      setPhotoForm((prev) => ({ ...prev, base64, mime, preview }));
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Falha ao ler foto.');
    }
  };

  const handleUploadPhoto = async (e: FormEvent) => {
    e.preventDefault();
    if (!photoForm.base64 || !photoForm.mime) {
      onToast('error', 'Selecione uma imagem primeiro.');
      return;
    }
    if (!photoForm.consentGranted) {
      onToast('error', 'Confirme o consentimento do cliente para salvar a foto.');
      return;
    }
    setUploadingPhoto(true);
    try {
      await apiRequest(`/api/clients/${client.id}/photos`, {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          imageBase64: photoForm.base64,
          imageMimeType: photoForm.mime,
          caption: photoForm.caption,
          professionalId: photoForm.professionalId ? Number(photoForm.professionalId) : null,
          takenAt: photoForm.takenAt,
          consentGranted: true,
          isPrivate: true,
        }),
      });
      setPhotoModalOpen(false);
      setPhotoForm({
        base64: '',
        mime: null,
        preview: null,
        caption: '',
        professionalId: summary.favoriteProfessionalId ? String(summary.favoriteProfessionalId) : '',
        takenAt: new Date().toISOString().slice(0, 10),
        consentGranted: false,
      });
      onToast('success', 'Foto adicionada à galeria privada.');
      await loadDetail();
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao enviar foto.');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleDeletePhoto = async (photoId: number) => {
    try {
      await apiRequest(`/api/clients/${client.id}/photos/${photoId}`, {
        method: 'DELETE',
        requireAuth: true,
      });
      setCompareIds((prev) => prev.filter((id) => id !== photoId));
      onToast('success', 'Foto removida.');
      await loadDetail();
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao remover foto.');
    }
  };

  const handleDeleteClient = async () => {
    try {
      await apiRequest(`/api/clients/${client.id}`, {
        method: 'DELETE',
        requireAuth: true,
      });
      onToast('success', 'Cadastro removido. Histórico financeiro foi preservado.');
      setConfirmDeleteOpen(false);
      await onClientDeleted();
      onBack();
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao remover cadastro.');
    }
  };

  const toggleCompare = (photoId: number) => {
    setCompareIds((prev) => {
      if (prev.includes(photoId)) return prev.filter((id) => id !== photoId);
      if (prev.length >= 2) return [prev[1], photoId];
      return [...prev, photoId];
    });
  };

  const comparePhotos = compareIds
    .map((id) => photos.find((p) => p.id === id))
    .filter((p): p is ClientCutPhoto => Boolean(p));

  return (
    <div className="space-y-6">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--korte-muted)] hover:text-[var(--korte-text)] transition-colors cursor-pointer"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        Voltar para clientes
      </button>

      {/* Profile Header */}
      <div className="rounded-3xl border border-[var(--korte-border)] bg-[var(--korte-surface)] p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
        <div className="flex items-start sm:items-center gap-4 min-w-0">
          <Avatar src={client.photoUrl} name={client.name} size="lg" rounded="full" />
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-2xl font-bold tracking-tight truncate">
                {client.name}
              </h2>
              {summary.segments.map((seg) => (
                <span
                  key={seg}
                  className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-[#EAE5FF] text-[#6842FF] dark:bg-[#6842FF]/20 dark:text-[#C4B5FD]"
                >
                  {SEGMENT_LABELS[seg]}
                </span>
              ))}
              {client.status === 'blocked' && (
                <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-[#E5484D]/12 text-[#E5484D]">
                  Bloqueado
                </span>
              )}
            </div>
            <p className="text-sm text-[var(--korte-muted)] tabular-nums">
              {formatPhoneBR(client.whatsapp)}
              {client.email ? ` · ${client.email}` : ''}
              {client.birthDate ? ` · Aniversário ${client.birthDate.slice(8, 10)}/${client.birthDate.slice(5, 7)}` : ''}
            </p>
            {client.sharedPhoneFlag && (
              <p className="inline-flex items-center gap-1.5 text-xs font-medium text-[#B4720A] dark:text-[#FBBF24]">
                <AlertTriangle className="h-3.5 w-3.5" />
                Telefone compartilhado com outro nome em agendamentos anteriores. Revise se necessário.
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() =>
              onNewAppointment({
                name: client.name,
                whatsapp: client.whatsapp,
                email: client.email,
              })
            }
            className="inline-flex items-center gap-1.5 rounded-full bg-[#141416] dark:bg-white text-white dark:text-[#141416] px-4 py-2 text-xs font-semibold hover:bg-[#6842FF] hover:text-white transition-colors cursor-pointer"
          >
            <CalendarPlus className="h-3.5 w-3.5" />
            Novo agendamento
          </button>
          <button
            type="button"
            onClick={() => setWaOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-full bg-[#16A875] text-white px-4 py-2 text-xs font-semibold hover:opacity-90 transition-opacity cursor-pointer"
          >
            <MessageCircle className="h-3.5 w-3.5" />
            Enviar WhatsApp
          </button>
          <button
            type="button"
            onClick={() => setEditOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--korte-border)] px-3.5 py-2 text-xs font-semibold hover:bg-[var(--korte-surface-2)] cursor-pointer"
          >
            <Pencil className="h-3.5 w-3.5" />
            Editar
          </button>
          <button
            type="button"
            onClick={() => setNoteOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--korte-border)] px-3.5 py-2 text-xs font-semibold hover:bg-[var(--korte-surface-2)] cursor-pointer"
          >
            <StickyNote className="h-3.5 w-3.5" />
            Observação
          </button>
          <button
            type="button"
            onClick={() => setTab('history')}
            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--korte-border)] px-3.5 py-2 text-xs font-semibold hover:bg-[var(--korte-surface-2)] cursor-pointer"
          >
            <History className="h-3.5 w-3.5" />
            Histórico
          </button>
        </div>
      </div>

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {[
          { label: 'Total gasto', value: formatCurrencyBRL(summary.totalSpentCents) },
          { label: 'Ticket médio', value: formatCurrencyBRL(summary.averageTicketCents) },
          { label: 'Concluídos', value: String(summary.completedCount) },
          {
            label: 'Frequência média',
            value: summary.averageFrequencyDays ? `${summary.averageFrequencyDays} dias` : '—',
          },
          {
            label: 'Cancelamentos',
            value: String(summary.canceledCount),
          },
          {
            label: 'Faltas',
            value: String(summary.noShowCount),
          },
        ].map((item) => (
          <div
            key={item.label}
            className="rounded-2xl border border-[var(--korte-border)] bg-[var(--korte-surface)] p-4"
          >
            <p className="text-[11px] font-medium text-[var(--korte-muted)]">{item.label}</p>
            <p className="font-display text-lg font-bold tabular-nums mt-1">{item.value}</p>
          </div>
        ))}
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1 border-b border-[var(--korte-border)] overflow-x-auto no-scrollbar">
        {[
          { id: 'overview' as const, label: 'Visão geral' },
          { id: 'history' as const, label: `Histórico (${appts.length})` },
          { id: 'preferences' as const, label: 'Preferências' },
          { id: 'gallery' as const, label: `Galeria de cortes (${photos.length})` },
        ].map((t) => {
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`px-4 py-3 text-sm font-semibold whitespace-nowrap border-b-2 transition-colors cursor-pointer ${
                active
                  ? 'border-[#6842FF] text-[#6842FF]'
                  : 'border-transparent text-[var(--korte-muted)] hover:text-[var(--korte-text)]'
              }`}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      {loading ? (
        <div className="h-44 rounded-3xl bg-[var(--korte-surface-2)]/70 animate-pulse" />
      ) : tab === 'overview' ? (
        <div className="grid gap-5 lg:grid-cols-3">
          <div className="lg:col-span-2 rounded-3xl border border-[var(--korte-border)] bg-[var(--korte-surface)] p-6 space-y-4">
            <h3 className="font-display text-base font-bold">Resumo do relacionamento</h3>
            <dl className="grid sm:grid-cols-2 gap-4 text-sm">
              <div>
                <dt className="text-xs text-[var(--korte-muted)]">Profissional preferido</dt>
                <dd className="font-semibold mt-0.5">{summary.favoriteProfessionalName || 'Sem preferência'}</dd>
              </div>
              <div>
                <dt className="text-xs text-[var(--korte-muted)]">Serviço favorito</dt>
                <dd className="font-semibold mt-0.5">{summary.favoriteServiceName || '—'}</dd>
              </div>
              <div>
                <dt className="text-xs text-[var(--korte-muted)]">Última visita concluída</dt>
                <dd className="font-semibold mt-0.5">
                  {summary.lastVisitDate ? formatDateShortBR(summary.lastVisitDate) : 'Ainda sem visita concluída'}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-[var(--korte-muted)]">Próximo agendamento</dt>
                <dd className="font-semibold mt-0.5">
                  {summary.nextAppointmentDate
                    ? `${formatDateShortBR(summary.nextAppointmentDate)} às ${minutesToTime(summary.nextAppointmentMinutes || 0)}`
                    : 'Nenhum marcado'}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-[var(--korte-muted)]">Consentimento promocional</dt>
                <dd className="font-semibold mt-0.5">
                  {client.promoConsent ? 'Autorizado' : 'Não autorizado'}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-[var(--korte-muted)]">Tags</dt>
                <dd className="flex flex-wrap gap-1.5 mt-1">
                  {client.tagsJson.length > 0 ? (
                    client.tagsJson.map((tag) => (
                      <span
                        key={tag}
                        className="inline-flex items-center gap-1 rounded-full bg-[var(--korte-surface-2)] px-2.5 py-0.5 text-[11px] font-medium"
                      >
                        <Tag className="h-3 w-3" />
                        {tag}
                      </span>
                    ))
                  ) : (
                    <span className="text-xs text-[var(--korte-muted)]">Nenhuma tag</span>
                  )}
                </dd>
              </div>
            </dl>
          </div>

          <div className="rounded-3xl border border-[var(--korte-border)] bg-[var(--korte-surface)] p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold">Observações recentes</h3>
              <button
                type="button"
                onClick={() => setNoteOpen(true)}
                className="text-xs font-semibold text-[#6842FF] hover:underline cursor-pointer"
              >
                + Adicionar
              </button>
            </div>
            {notesList.length === 0 ? (
              <p className="text-xs text-[var(--korte-muted)] leading-relaxed">
                {client.notes || 'Registre preferências de corte, conversa ou lembretes internos da equipe.'}
              </p>
            ) : (
              <div className="space-y-3">
                {notesList.slice(0, 4).map((n) => (
                  <div key={n.id} className="rounded-2xl bg-[var(--korte-surface-2)] p-3 text-xs space-y-1">
                    <p className="text-[var(--korte-text)] leading-relaxed">{n.content}</p>
                    <p className="text-[10px] text-[var(--korte-muted)]">
                      {n.authorName} · {new Date(n.createdAt).toLocaleDateString('pt-BR')}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : tab === 'history' ? (
        <div className="space-y-4">
          {appts.length === 0 ? (
            <div className="rounded-3xl border border-dashed border-[var(--korte-border)] p-10 text-center text-sm text-[var(--korte-muted)]">
              Este cliente ainda não possui agendamentos registrados.
            </div>
          ) : (
            <div className="rounded-3xl border border-[var(--korte-border)] bg-[var(--korte-surface)] divide-y divide-[var(--korte-border)]">
              {appts.map((a) => (
                <div key={a.id} className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-bold tabular-nums">
                        {formatDateShortBR(a.date)} · {minutesToTime(a.startMinutes)}
                      </span>
                      <AppointmentStatusText status={a.status} />
                    </div>
                    <p className="text-sm font-semibold">
                      {a.serviceNameSnapshot}{' '}
                      <span className="font-normal text-[var(--korte-muted)]">
                        com {a.professionalName || 'Profissional'}
                      </span>
                    </p>
                    {a.notes && <p className="text-xs text-[var(--korte-muted)]">{a.notes}</p>}
                  </div>
                  <div className="text-left sm:text-right shrink-0">
                    <p className="font-display font-bold tabular-nums">
                      {formatCurrencyBRL(a.priceCentsSnapshot)}
                    </p>
                    <p className="text-[11px] font-mono text-[var(--korte-muted)]">{a.code}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : tab === 'preferences' ? (
        <div className="rounded-3xl border border-[var(--korte-border)] bg-[var(--korte-surface)] p-6 space-y-5">
          <div className="flex items-center justify-between gap-3">
            <h3 className="font-display text-base font-bold">Preferências de atendimento</h3>
            <button
              type="button"
              onClick={() => setEditOpen(true)}
              className="rounded-full border border-[var(--korte-border)] px-3.5 py-1.5 text-xs font-semibold hover:bg-[var(--korte-surface-2)] cursor-pointer"
            >
              Editar preferências
            </button>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <div className="rounded-2xl bg-[var(--korte-surface-2)] p-4">
              <p className="text-xs font-semibold text-[var(--korte-muted)]">Estilo / observações de corte</p>
              <p className="text-sm mt-2 leading-relaxed whitespace-pre-line">
                {client.preferences || 'Nenhuma preferência de corte cadastrada ainda.'}
              </p>
            </div>
            <div className="rounded-2xl bg-[var(--korte-surface-2)] p-4">
              <p className="text-xs font-semibold text-[var(--korte-muted)]">Notas internas</p>
              <p className="text-sm mt-2 leading-relaxed whitespace-pre-line">
                {client.notes || 'Sem observações internas adicionais.'}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-4 pt-3 border-t border-[var(--korte-border)]">
            <div className="text-xs text-[var(--korte-muted)]">
              Lembretes e promoções por WhatsApp:{' '}
              <strong className="text-[var(--korte-text)]">
                {client.promoConsent ? 'Consentimento ativo' : 'Opt-out respeitado'}
              </strong>
            </div>
            <button
              type="button"
              onClick={() => setConfirmDeleteOpen(true)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#E5484D] hover:underline cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Excluir dados pessoais do cliente
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs text-[var(--korte-muted)]">
              <ShieldCheck className="h-4 w-4 text-[#16A875]" />
              <span>Fotos privadas por padrão, visíveis apenas para sua barbearia.</span>
            </div>
            <button
              type="button"
              onClick={() => setPhotoModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#141416] dark:bg-white text-white dark:text-[#141416] px-4 py-2 text-xs font-semibold hover:bg-[#6842FF] hover:text-white transition-colors cursor-pointer"
            >
              <ImagePlus className="h-3.5 w-3.5" />
              Adicionar foto do corte
            </button>
          </div>

          {comparePhotos.length === 2 && (
            <div className="rounded-3xl border border-[#6842FF]/30 bg-[#EAE5FF]/35 dark:bg-[#6842FF]/10 p-5 space-y-3">
              <div className="flex items-center justify-between">
                <p className="inline-flex items-center gap-2 text-xs font-bold text-[#6842FF]">
                  <Columns2 className="h-4 w-4" />
                  Comparação lado a lado
                </p>
                <button
                  type="button"
                  onClick={() => setCompareIds([])}
                  className="text-xs font-semibold hover:underline cursor-pointer"
                >
                  Fechar comparação
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {comparePhotos.map((p) => (
                  <div key={p.id} className="space-y-1.5">
                    <AuthCutPhoto clientId={client.id} photo={p} className="w-full h-64 rounded-2xl" />
                    <p className="text-xs font-semibold">
                      {formatDateShortBR(p.takenAt)}
                      {p.caption ? ` — ${p.caption}` : ''}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {photos.length === 0 ? (
            <div className="rounded-3xl border border-dashed border-[var(--korte-border)] p-10 text-center space-y-3">
              <p className="text-sm text-[var(--korte-muted)]">
                Nenhuma foto de corte salva ainda. Use a galeria com autorização do cliente para
                registrar evolução do estilo.
              </p>
              <button
                type="button"
                onClick={() => setPhotoModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--korte-border)] px-4 py-2 text-xs font-semibold hover:bg-[var(--korte-surface-2)] cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                Registrar primeira foto
              </button>
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {photos.map((p) => {
                const selected = compareIds.includes(p.id);
                return (
                  <div
                    key={p.id}
                    className={`rounded-3xl border overflow-hidden bg-[var(--korte-surface)] transition-colors ${
                      selected ? 'border-[#6842FF]' : 'border-[var(--korte-border)]'
                    }`}
                  >
                    <AuthCutPhoto clientId={client.id} photo={p} className="w-full h-56" />
                    <div className="p-4 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-xs font-bold tabular-nums">{formatDateShortBR(p.takenAt)}</p>
                          <p className="text-xs text-[var(--korte-muted)] truncate">
                            {p.professionalName || 'Equipe'}
                            {p.caption ? ` · ${p.caption}` : ''}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDeletePhoto(p.id)}
                          aria-label="Remover foto"
                          className="p-1.5 rounded-lg text-[var(--korte-muted)] hover:text-[#E5484D] hover:bg-[#E5484D]/10 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleCompare(p.id)}
                        className={`w-full rounded-full py-1.5 text-[11px] font-semibold transition-colors cursor-pointer ${
                          selected
                            ? 'bg-[#6842FF] text-white'
                            : 'bg-[var(--korte-surface-2)] hover:bg-[#EAE5FF] hover:text-[#6842FF]'
                        }`}
                      >
                        {selected ? 'Selecionada para comparar' : 'Comparar lado a lado'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* WhatsApp Composer Modal */}
      <WhatsAppComposerModal
        open={waOpen}
        onClose={() => setWaOpen(false)}
        clientName={client.name}
        clientWhatsapp={client.whatsapp}
        promoConsent={client.promoConsent}
        barbershopName={barbershop.name}
        barbershopSlug={barbershop.slug}
        templates={crmConfig.templates}
        professionalName={summary.favoriteProfessionalName}
      />

      {/* Edit Client Modal */}
      <Modal
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title="Editar cadastro"
        description="Atualize dados de contato, preferências e tags."
      >
        <form onSubmit={handleSaveEdit} className="space-y-4">
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-semibold text-[var(--korte-muted)]">Nome</label>
              <input
                required
                value={editForm.name}
                onChange={(e) => setEditForm((f) => ({ ...f, name: e.target.value }))}
                className="korte-input w-full rounded-xl px-3.5 py-2 text-sm mt-1"
              />
            </div>
            <div>
              <label className="text-xs font-semibold text-[var(--korte-muted)]">WhatsApp</label>
              <input
                required
                value={editForm.whatsapp}
                onChange={(e) => setEditForm((f) => ({ ...f, whatsapp: e.target.value }))}
                className="korte-input w-full rounded-xl px-3.5 py-2 text-sm mt-1"
              />
            </div>
            <div>
              <label className="text-xs font-semibold text-[var(--korte-muted)]">E-mail (opcional)</label>
              <input
                type="email"
                value={editForm.email}
                onChange={(e) => setEditForm((f) => ({ ...f, email: e.target.value }))}
                className="korte-input w-full rounded-xl px-3.5 py-2 text-sm mt-1"
              />
            </div>
            <div>
              <label className="text-xs font-semibold text-[var(--korte-muted)]">Aniversário (opcional)</label>
              <input
                type="date"
                value={editForm.birthDate}
                onChange={(e) => setEditForm((f) => ({ ...f, birthDate: e.target.value }))}
                className="korte-input w-full rounded-xl px-3.5 py-2 text-sm mt-1"
              />
            </div>
            <div>
              <label className="text-xs font-semibold text-[var(--korte-muted)]">Profissional preferido</label>
              <select
                value={editForm.preferredProfessionalId}
                onChange={(e) =>
                  setEditForm((f) => ({ ...f, preferredProfessionalId: e.target.value }))
                }
                className="korte-input w-full rounded-xl px-3.5 py-2 text-sm mt-1"
              >
                <option value="">Sem preferência</option>
                {professionals.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-xs font-semibold text-[var(--korte-muted)]">Status</label>
              <select
                value={editForm.status}
                onChange={(e) =>
                  setEditForm((f) => ({ ...f, status: e.target.value as ClientRecord['status'] }))
                }
                className="korte-input w-full rounded-xl px-3.5 py-2 text-sm mt-1"
              >
                <option value="active">Ativo</option>
                <option value="inactive">Inativo</option>
                <option value="blocked">Bloqueado</option>
              </select>
            </div>
          </div>

          <div>
            <label className="text-xs font-semibold text-[var(--korte-muted)]">
              Tags personalizadas (separadas por vírgula)
            </label>
            <input
              value={editForm.tagsText}
              onChange={(e) => setEditForm((f) => ({ ...f, tagsText: e.target.value }))}
              placeholder="Ex.: Degradê baixo, Barba alinhada, Manhã"
              className="korte-input w-full rounded-xl px-3.5 py-2 text-sm mt-1"
            />
          </div>

          <div>
            <label className="text-xs font-semibold text-[var(--korte-muted)]">
              Preferências de atendimento
            </label>
            <textarea
              rows={2}
              value={editForm.preferences}
              onChange={(e) => setEditForm((f) => ({ ...f, preferences: e.target.value }))}
              className="korte-input w-full rounded-xl px-3.5 py-2 text-sm mt-1"
            />
          </div>

          <div>
            <label className="text-xs font-semibold text-[var(--korte-muted)]">Observações internas</label>
            <textarea
              rows={2}
              value={editForm.notes}
              onChange={(e) => setEditForm((f) => ({ ...f, notes: e.target.value }))}
              className="korte-input w-full rounded-xl px-3.5 py-2 text-sm mt-1"
            />
          </div>

          <div className="space-y-2 rounded-2xl bg-[#F0F0F2]/60 dark:bg-white/5 p-3.5 text-xs">
            <p className="font-semibold text-[var(--korte-muted)] uppercase tracking-wider text-[10px]">
              Consentimentos independentes (LGPD)
            </p>
            <label className="flex items-center gap-2.5 font-medium cursor-pointer">
              <input
                type="checkbox"
                checked={editForm.appointmentRemindersConsent}
                onChange={(e) =>
                  setEditForm((f) => ({ ...f, appointmentRemindersConsent: e.target.checked }))
                }
                className="rounded accent-[#6842FF]"
              />
              Lembretes de agendamento
            </label>
            <label className="flex items-center gap-2.5 font-medium cursor-pointer">
              <input
                type="checkbox"
                checked={editForm.promoConsent}
                onChange={(e) => setEditForm((f) => ({ ...f, promoConsent: e.target.checked }))}
                className="rounded accent-[#6842FF]"
              />
              Comunicações promocionais via WhatsApp
            </label>
            <label className="flex items-center gap-2.5 font-medium cursor-pointer">
              <input
                type="checkbox"
                checked={editForm.photoConsent}
                onChange={(e) => setEditForm((f) => ({ ...f, photoConsent: e.target.checked }))}
                className="rounded accent-[#6842FF]"
              />
              Registro e uso de fotos do corte
            </label>
            {(client.promoConsentAt || client.promoConsentSource || client.photoConsentAt) && (
              <p className="pt-1 text-[11px] text-[var(--korte-muted)]">
                Promoções:{' '}
                {client.promoConsentAt
                  ? new Date(client.promoConsentAt).toLocaleString('pt-BR')
                  : '—'}
                {client.promoConsentSource ? ` · origem: ${client.promoConsentSource}` : ''}
                {client.promoConsentBy ? ` · usuário #${client.promoConsentBy}` : ''}
                {client.photoConsentAt
                  ? ` · Fotos: ${new Date(client.photoConsentAt).toLocaleString('pt-BR')}`
                  : ''}
              </p>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setEditOpen(false)}
              className="rounded-full border border-[var(--korte-border)] px-4 py-2 text-xs font-semibold cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={savingEdit}
              className="rounded-full bg-[#6842FF] text-white px-5 py-2 text-xs font-semibold hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {savingEdit ? 'Salvando...' : 'Salvar alterações'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Add Note Modal */}
      <Modal
        open={noteOpen}
        onClose={() => setNoteOpen(false)}
        title="Adicionar observação"
        description="Anotações visíveis apenas para a equipe da barbearia."
      >
        <form onSubmit={handleAddNote} className="space-y-4">
          <textarea
            required
            rows={4}
            value={newNoteText}
            onChange={(e) => setNewNoteText(e.target.value)}
            placeholder="Ex.: Prefere máquina 1.5 na lateral e finalização matte."
            className="korte-input w-full rounded-2xl p-3.5 text-sm"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setNoteOpen(false)}
              className="rounded-full border border-[var(--korte-border)] px-4 py-2 text-xs font-semibold cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={savingNote}
              className="rounded-full bg-[#6842FF] text-white px-5 py-2 text-xs font-semibold cursor-pointer"
            >
              {savingNote ? 'Salvando...' : 'Salvar observação'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Upload Cut Photo Modal */}
      <Modal
        open={photoModalOpen}
        onClose={() => setPhotoModalOpen(false)}
        title="Adicionar foto à galeria privada"
        description="Exige consentimento explícito do cliente. A foto nunca é exibida publicamente."
      >
        <form onSubmit={handleUploadPhoto} className="space-y-4">
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={handlePhotoFile}
            className="block w-full text-xs file:mr-3 file:rounded-full file:border-0 file:bg-[#EAE5FF] file:px-4 file:py-2 file:text-xs file:font-semibold file:text-[#6842FF] hover:file:opacity-90 cursor-pointer"
          />
          {photoForm.preview && (
            <img
              src={photoForm.preview}
              alt="Pré-visualização"
              className="w-full h-48 object-cover rounded-2xl border border-[var(--korte-border)]"
            />
          )}
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-semibold text-[var(--korte-muted)]">Data do corte</label>
              <input
                type="date"
                value={photoForm.takenAt}
                onChange={(e) => setPhotoForm((f) => ({ ...f, takenAt: e.target.value }))}
                className="korte-input w-full rounded-xl px-3.5 py-2 text-sm mt-1"
              />
            </div>
            <div>
              <label className="text-xs font-semibold text-[var(--korte-muted)]">Profissional</label>
              <select
                value={photoForm.professionalId}
                onChange={(e) => setPhotoForm((f) => ({ ...f, professionalId: e.target.value }))}
                className="korte-input w-full rounded-xl px-3.5 py-2 text-sm mt-1"
              >
                <option value="">Selecionar...</option>
                {professionals.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className="text-xs font-semibold text-[var(--korte-muted)]">Legenda / observação</label>
            <input
              value={photoForm.caption}
              onChange={(e) => setPhotoForm((f) => ({ ...f, caption: e.target.value }))}
              placeholder="Ex.: Taper fade + barba alinhada"
              className="korte-input w-full rounded-xl px-3.5 py-2 text-sm mt-1"
            />
          </div>
          <label className="flex items-start gap-2.5 rounded-2xl bg-[var(--korte-surface-2)] p-3 text-xs leading-relaxed cursor-pointer">
            <input
              type="checkbox"
              checked={photoForm.consentGranted}
              onChange={(e) => setPhotoForm((f) => ({ ...f, consentGranted: e.target.checked }))}
              className="mt-0.5 accent-[#6842FF]"
            />
            <span>
              Confirmo que o cliente autorizou o armazenamento privado desta foto para referência em
              atendimentos futuros.
            </span>
          </label>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setPhotoModalOpen(false)}
              className="rounded-full border border-[var(--korte-border)] px-4 py-2 text-xs font-semibold cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={uploadingPhoto || !photoForm.consentGranted || !photoForm.base64}
              className="rounded-full bg-[#6842FF] text-white px-5 py-2 text-xs font-semibold disabled:opacity-45 cursor-pointer"
            >
              {uploadingPhoto ? 'Enviando...' : 'Salvar foto privada'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        open={confirmDeleteOpen}
        onClose={() => setConfirmDeleteOpen(false)}
        title="Excluir dados pessoais"
        description="As informações de contato, observações e fotos serão removidas. O histórico financeiro dos atendimentos concluídos será preservado."
      >
        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={() => setConfirmDeleteOpen(false)}
            className="rounded-full border border-[var(--korte-border)] px-4 py-2 text-xs font-semibold cursor-pointer"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={handleDeleteClient}
            className="rounded-full bg-[#E5484D] text-white px-5 py-2 text-xs font-semibold hover:opacity-90 cursor-pointer"
          >
            Confirmar exclusão
          </button>
        </div>
      </Modal>
    </div>
  );
}
