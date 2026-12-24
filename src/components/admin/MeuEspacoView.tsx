import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Monitor,
  Smartphone,
  MapPin,
  Clock,
  Globe,
  Save,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api.ts';
import { DEMO_IMAGES } from '../../utils/media.ts';
import { formatCurrencyBRL, formatPhoneBR, isShopOpenNow, slugify } from '../../utils/scheduling.ts';
import { Avatar, SafeImage } from '../ui/Avatar.tsx';
import { ScheduleEditor } from '../ui/ScheduleEditor.tsx';
import type { Barbershop, WorkspacePayload } from '../../types/index.ts';

interface MeuEspacoViewProps {
  workspace: WorkspacePayload;
  onRefresh: () => Promise<void>;
  onNavigate: (to: string) => void;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}

const ACCENT_PRESETS = ['#5B45F6', '#171821', '#16A875', '#2563EB', '#0F766E', '#6D28D9'];
const COVER_PRESETS = [
  { label: 'Salão principal', url: DEMO_IMAGES.studioCover },
  { label: 'Detalhe arquitetônico', url: DEMO_IMAGES.studioDetail },
];

export function MeuEspacoView({
  workspace,
  onRefresh,
  onNavigate,
  onToast,
}: MeuEspacoViewProps) {
  const { barbershop, services, professionals } = workspace;

  const [form, setForm] = useState({
    name: barbershop.name,
    slug: barbershop.slug,
    description: barbershop.description,
    logoUrl: barbershop.logoUrl || '',
    coverUrl: barbershop.coverUrl || '',
    accentColor: barbershop.accentColor || '#5B45F6',
    themeStyle: barbershop.themeStyle || ('minimal' as Barbershop['themeStyle']),
    phone: formatPhoneBR(barbershop.phone),
    whatsapp: formatPhoneBR(barbershop.whatsapp),
    email: barbershop.email,
    instagram: barbershop.instagram,
    address: barbershop.address,
    city: barbershop.city,
    state: barbershop.state,
    businessHoursJson: barbershop.businessHoursJson,
    showProducts: barbershop.showProducts,
    isPublished: barbershop.isPublished,
  });

  const [slugStatus, setSlugStatus] = useState<'idle' | 'checking' | 'available' | 'taken'>('idle');
  const [saving, setSaving] = useState(false);
  const [previewDevice, setPreviewDevice] = useState<'desktop' | 'mobile'>('mobile');
  const [copied, setCopied] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const publicUrl = `${origin}/b/${barbershop.slug}`;

  useEffect(() => {
    setForm({
      name: barbershop.name,
      slug: barbershop.slug,
      description: barbershop.description,
      logoUrl: barbershop.logoUrl || '',
      coverUrl: barbershop.coverUrl || '',
      accentColor: barbershop.accentColor || '#5B45F6',
      themeStyle: barbershop.themeStyle || 'minimal',
      phone: formatPhoneBR(barbershop.phone),
      whatsapp: formatPhoneBR(barbershop.whatsapp),
      email: barbershop.email,
      instagram: barbershop.instagram,
      address: barbershop.address,
      city: barbershop.city,
      state: barbershop.state,
      businessHoursJson: barbershop.businessHoursJson,
      showProducts: barbershop.showProducts,
      isPublished: barbershop.isPublished,
    });
    setSlugStatus('idle');
  }, [barbershop]);

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(publicUrl, {
      width: 240,
      margin: 2,
      color: { dark: '#171821', light: '#FFFFFF' },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        // Ignore QR generation errors
      });
    return () => {
      active = false;
    };
  }, [publicUrl]);

  useEffect(() => {
    if (barbershop.isDemo) return;
    const normalized = slugify(form.slug);
    if (!normalized || normalized === barbershop.slug || normalized.length < 3) {
      setSlugStatus('idle');
      return;
    }
    const timer = window.setTimeout(async () => {
      setSlugStatus('checking');
      try {
        const res = await apiRequest<{ available: boolean; slug: string }>(
          `/api/barbershop/check-slug?slug=${encodeURIComponent(normalized)}`,
          { requireAuth: true },
        );
        setSlugStatus(res.available ? 'available' : 'taken');
      } catch {
        setSlugStatus('idle');
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [form.slug, barbershop.slug, barbershop.isDemo]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(publicUrl);
      setCopied(true);
      onToast('success', 'Link de agendamento copiado.');
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      onToast('error', 'Não foi possível copiar o link.');
    }
  };

  const handleSave = async () => {
    if (form.name.trim().length < 2) {
      onToast('error', 'Informe o nome da barbearia.');
      return;
    }
    if (!barbershop.isDemo && slugStatus === 'taken') {
      onToast('error', 'O endereço escolhido já está em uso.');
      return;
    }
    setSaving(true);
    try {
      await apiRequest('/api/barbershop', {
        method: 'PATCH',
        requireAuth: true,
        body: JSON.stringify({
          name: form.name.trim(),
          slug: barbershop.isDemo ? barbershop.slug : slugify(form.slug),
          description: form.description,
          logoUrl: form.logoUrl.trim() || null,
          coverUrl: form.coverUrl.trim() || null,
          accentColor: form.accentColor,
          themeStyle: form.themeStyle,
          phone: form.phone,
          whatsapp: form.whatsapp,
          email: form.email,
          instagram: form.instagram,
          address: form.address,
          city: form.city,
          state: form.state,
          businessHoursJson: form.businessHoursJson,
          showProducts: form.showProducts,
          isPublished: form.isPublished,
        }),
      });
      await onRefresh();
      onToast('success', 'Página pública atualizada.');
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao salvar alterações.');
    } finally {
      setSaving(false);
    }
  };

  const openState = isShopOpenNow(form.businessHoursJson);
  const previewServices = services.filter((s) => s.isActive).slice(0, 3);
  const previewProfs = professionals.filter((p) => p.isActive).slice(0, 4);

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#171821] dark:text-[#F3F4F8]">
            Meu espaço
          </h1>
          <p className="mt-1 text-sm text-[#646675] dark:text-[#9C9FB0]">
            Personalize a página exclusiva onde seus clientes escolhem serviços e reservam horários.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => onNavigate(`/b/${barbershop.slug}`)}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-black/12 dark:border-white/15 text-xs sm:text-sm font-semibold text-[#171821] dark:text-[#F3F4F8] hover:bg-[#ECEEF2] dark:hover:bg-[#1B1E2A] transition-colors whitespace-nowrap"
          >
            <ExternalLink className="h-4 w-4" />
            Abrir página
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#5B45F6] hover:bg-[#4A34E3] text-white text-xs sm:text-sm font-semibold transition-colors disabled:opacity-60 whitespace-nowrap"
          >
            <Save className="h-4 w-4" />
            {saving ? 'Salvando...' : 'Salvar alterações'}
          </button>
        </div>
      </div>

      {/* Asymmetric Split: Editor (7) + Sticky Live Preview & QR (5) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-8 items-start">
        <div className="xl:col-span-7 space-y-6">
          {/* Identity */}
          <section className="korte-surface rounded-3xl p-6 space-y-5">
            <h2 className="font-display text-base font-bold text-[#171821] dark:text-[#F3F4F8]">
              Identidade e endereço
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block">
                <span className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0]">
                  Nome da barbearia
                </span>
                <input
                  type="text"
                  value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                  className="korte-input mt-1.5 w-full rounded-xl px-3.5 py-2.5 text-sm"
                />
              </label>

              <label className="block">
                <span className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0]">
                  Link personalizado
                </span>
                <div className="mt-1.5 flex items-center rounded-xl border border-black/14 dark:border-white/15 bg-white dark:bg-[#14161F] overflow-hidden focus-within:border-[#5B45F6]">
                  <span className="pl-3 pr-1 text-xs font-mono text-[#646675] dark:text-[#9C9FB0] select-none">
                    /b/
                  </span>
                  <input
                    type="text"
                    disabled={barbershop.isDemo}
                    value={form.slug}
                    onChange={(e) => setForm((f) => ({ ...f, slug: slugify(e.target.value) }))}
                    className="flex-1 bg-transparent py-2.5 pr-3 text-sm font-mono text-[#171821] dark:text-[#F3F4F8] focus:outline-none disabled:opacity-60"
                  />
                </div>
                {barbershop.isDemo ? (
                  <span className="mt-1 block text-[11px] text-[#646675] dark:text-[#9C9FB0]">
                    Fixo no ambiente de demonstração.
                  </span>
                ) : slugStatus === 'checking' ? (
                  <span className="mt-1 block text-[11px] text-[#646675]">Verificando...</span>
                ) : slugStatus === 'available' ? (
                  <span className="mt-1 block text-[11px] text-[#11845B] dark:text-[#34D399]">
                    Endereço disponível.
                  </span>
                ) : slugStatus === 'taken' ? (
                  <span className="mt-1 block text-[11px] text-[#C9363B] dark:text-[#F87171]">
                    Este endereço já está em uso.
                  </span>
                ) : null}
              </label>
            </div>

            <label className="block">
              <span className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0]">
                Apresentação
              </span>
              <textarea
                rows={3}
                value={form.description}
                onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                placeholder="Descreva o ambiente, o estilo dos cortes e a experiência oferecida."
                className="korte-input mt-1.5 w-full rounded-xl px-3.5 py-2.5 text-sm resize-none"
              />
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block">
                <span className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0]">
                  URL do logotipo
                </span>
                <input
                  type="url"
                  value={form.logoUrl}
                  onChange={(e) => setForm((f) => ({ ...f, logoUrl: e.target.value }))}
                  placeholder="https://..."
                  className="korte-input mt-1.5 w-full rounded-xl px-3.5 py-2.5 text-sm"
                />
              </label>

              <div>
                <span className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0]">
                  URL da foto de capa
                </span>
                <input
                  type="url"
                  value={form.coverUrl}
                  onChange={(e) => setForm((f) => ({ ...f, coverUrl: e.target.value }))}
                  placeholder="https://..."
                  className="korte-input mt-1.5 w-full rounded-xl px-3.5 py-2.5 text-sm"
                />
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {COVER_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => setForm((f) => ({ ...f, coverUrl: preset.url }))}
                      className="text-[11px] font-medium text-[#5B45F6] dark:text-[#A99BFF] hover:underline"
                    >
                      Usar: {preset.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5 pt-2">
              <div>
                <span className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0]">
                  Cor de destaque
                </span>
                <div className="mt-2 flex items-center gap-2.5">
                  {ACCENT_PRESETS.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      aria-label={`Selecionar cor ${hex}`}
                      onClick={() => setForm((f) => ({ ...f, accentColor: hex }))}
                      className={`h-8 w-8 rounded-full transition-transform ${
                        form.accentColor.toLowerCase() === hex.toLowerCase()
                          ? 'ring-2 ring-offset-2 ring-[#5B45F6] dark:ring-offset-[#14161F] scale-105'
                          : 'hover:scale-105'
                      }`}
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                  <input
                    type="color"
                    aria-label="Cor personalizada"
                    value={form.accentColor}
                    onChange={(e) => setForm((f) => ({ ...f, accentColor: e.target.value }))}
                    className="h-8 w-8 rounded-full overflow-hidden border border-black/15 cursor-pointer bg-transparent"
                  />
                </div>
              </div>

              <div>
                <span className="block text-xs font-medium text-[#646675] dark:text-[#9C9FB0]">
                  Estilo visual
                </span>
                <div className="mt-2 inline-flex items-center gap-1 p-1 rounded-xl bg-[#ECEEF2] dark:bg-[#1B1E2A]">
                  {(
                    [
                      { id: 'minimal', label: 'Minimalista' },
                      { id: 'editorial', label: 'Editorial' },
                      { id: 'contrast', label: 'Contraste' },
                    ] as const
                  ).map((st) => (
                    <button
                      key={st.id}
                      type="button"
                      onClick={() => setForm((f) => ({ ...f, themeStyle: st.id }))}
                      className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                        form.themeStyle === st.id
                          ? 'bg-white dark:bg-[#14161F] text-[#171821] dark:text-white shadow-xs'
                          : 'text-[#646675] dark:text-[#9C9FB0]'
                      }`}
                    >
                      {st.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </section>

          {/* Contact & Location */}
          <section className="korte-surface rounded-3xl p-6 space-y-4">
            <h2 className="font-display text-base font-bold text-[#171821] dark:text-[#F3F4F8]">
              Contato e localização
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block">
                <span className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0]">
                  WhatsApp
                </span>
                <input
                  type="tel"
                  value={form.whatsapp}
                  onChange={(e) => setForm((f) => ({ ...f, whatsapp: formatPhoneBR(e.target.value) }))}
                  placeholder="(11) 99999-9999"
                  className="korte-input mt-1.5 w-full rounded-xl px-3.5 py-2.5 text-sm"
                />
              </label>
              <label className="block">
                <span className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0]">
                  Telefone
                </span>
                <input
                  type="tel"
                  value={form.phone}
                  onChange={(e) => setForm((f) => ({ ...f, phone: formatPhoneBR(e.target.value) }))}
                  placeholder="(11) 3000-0000"
                  className="korte-input mt-1.5 w-full rounded-xl px-3.5 py-2.5 text-sm"
                />
              </label>
              <label className="block">
                <span className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0]">
                  E-mail público
                </span>
                <input
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                  placeholder="contato@barbearia.com.br"
                  className="korte-input mt-1.5 w-full rounded-xl px-3.5 py-2.5 text-sm"
                />
              </label>
              <label className="block">
                <span className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0]">
                  Instagram
                </span>
                <input
                  type="text"
                  value={form.instagram}
                  onChange={(e) => setForm((f) => ({ ...f, instagram: e.target.value }))}
                  placeholder="@suabarbearia"
                  className="korte-input mt-1.5 w-full rounded-xl px-3.5 py-2.5 text-sm"
                />
              </label>
            </div>
            <label className="block">
              <span className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0]">
                Endereço completo
              </span>
              <input
                type="text"
                value={form.address}
                onChange={(e) => setForm((f) => ({ ...f, address: e.target.value }))}
                placeholder="Rua, número e bairro"
                className="korte-input mt-1.5 w-full rounded-xl px-3.5 py-2.5 text-sm"
              />
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <label className="block sm:col-span-2">
                <span className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0]">
                  Cidade
                </span>
                <input
                  type="text"
                  value={form.city}
                  onChange={(e) => setForm((f) => ({ ...f, city: e.target.value }))}
                  className="korte-input mt-1.5 w-full rounded-xl px-3.5 py-2.5 text-sm"
                />
              </label>
              <label className="block">
                <span className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0]">
                  Estado
                </span>
                <input
                  type="text"
                  maxLength={2}
                  value={form.state}
                  onChange={(e) => setForm((f) => ({ ...f, state: e.target.value.toUpperCase() }))}
                  placeholder="SP"
                  className="korte-input mt-1.5 w-full rounded-xl px-3.5 py-2.5 text-sm uppercase"
                />
              </label>
            </div>
          </section>

          {/* Hours */}
          <section className="korte-surface rounded-3xl p-6 space-y-4">
            <h2 className="font-display text-base font-bold text-[#171821] dark:text-[#F3F4F8]">
              Horário de funcionamento
            </h2>
            <ScheduleEditor
              value={form.businessHoursJson}
              onChange={(next) => setForm((f) => ({ ...f, businessHoursJson: next }))}
            />
          </section>

          {/* Visibility */}
          <section className="korte-surface rounded-3xl p-6 divide-y divide-black/8 dark:divide-white/8">
            <label className="pb-4 flex items-center justify-between gap-4 cursor-pointer">
              <div>
                <p className="text-sm font-semibold text-[#171821] dark:text-[#F3F4F8]">
                  Página publicada para agendamentos
                </p>
                <p className="text-xs text-[#646675] dark:text-[#9C9FB0]">
                  Desative temporariamente caso deseje pausar reservas online.
                </p>
              </div>
              <input
                type="checkbox"
                checked={form.isPublished}
                onChange={(e) => setForm((f) => ({ ...f, isPublished: e.target.checked }))}
                className="h-5 w-5 accent-[#5B45F6] shrink-0"
              />
            </label>
            <label className="pt-4 flex items-center justify-between gap-4 cursor-pointer">
              <div>
                <p className="text-sm font-semibold text-[#171821] dark:text-[#F3F4F8]">
                  Exibir catálogo de produtos
                </p>
                <p className="text-xs text-[#646675] dark:text-[#9C9FB0]">
                  Mostra os itens marcados como públicos na página da barbearia.
                </p>
              </div>
              <input
                type="checkbox"
                checked={form.showProducts}
                onChange={(e) => setForm((f) => ({ ...f, showProducts: e.target.checked }))}
                className="h-5 w-5 accent-[#5B45F6] shrink-0"
              />
            </label>
          </section>
        </div>

        {/* Right sticky column: Share Link + QR Code + Live Preview */}
        <div className="xl:col-span-5 xl:sticky xl:top-24 space-y-6">
          <section className="korte-surface rounded-3xl p-6 space-y-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-base font-bold text-[#171821] dark:text-[#F3F4F8] inline-flex items-center gap-2">
                <Globe className="h-4 w-4 text-[#5B45F6]" />
                Compartilhar link e QR Code
              </h2>
            </div>

            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={publicUrl}
                aria-label="Endereço público da barbearia"
                className="korte-input flex-1 rounded-xl px-3 py-2 text-xs font-mono truncate"
              />
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#171821] dark:bg-white text-white dark:text-[#171821] text-xs font-semibold hover:opacity-90 shrink-0"
              >
                {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? 'Copiado' : 'Copiar'}
              </button>
            </div>

            <div className="flex items-center gap-5 pt-2">
              <div className="h-28 w-28 rounded-2xl bg-white p-2 border border-black/8 shrink-0 flex items-center justify-center">
                {qrDataUrl ? (
                  <img
                    src={qrDataUrl}
                    alt={`QR Code de ${barbershop.name}`}
                    className="h-full w-full object-contain"
                  />
                ) : (
                  <span className="text-[11px] text-[#646675]">Gerando...</span>
                )}
              </div>
              <div className="space-y-2">
                <p className="text-xs text-[#646675] dark:text-[#9C9FB0] leading-relaxed">
                  Imprima para a recepção ou espelhos. O cliente aponta a câmera e reserva em segundos.
                </p>
                {qrDataUrl && (
                  <a
                    href={qrDataUrl}
                    download={`qrcode-${barbershop.slug}.png`}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#5B45F6] dark:text-[#A99BFF] hover:underline"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Baixar QR Code em PNG
                  </a>
                )}
              </div>
            </div>
          </section>

          <section className="korte-surface rounded-3xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#646675] dark:text-[#9C9FB0]">
                Prévia em tempo real
              </span>
              <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#ECEEF2] dark:bg-[#1B1E2A]">
                <button
                  type="button"
                  aria-label="Visualizar prévia mobile"
                  onClick={() => setPreviewDevice('mobile')}
                  className={`p-1.5 rounded-lg transition-colors ${
                    previewDevice === 'mobile'
                      ? 'bg-white dark:bg-[#14161F] text-[#171821] dark:text-white'
                      : 'text-[#646675]'
                  }`}
                >
                  <Smartphone className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Visualizar prévia desktop"
                  onClick={() => setPreviewDevice('desktop')}
                  className={`p-1.5 rounded-lg transition-colors ${
                    previewDevice === 'desktop'
                      ? 'bg-white dark:bg-[#14161F] text-[#171821] dark:text-white'
                      : 'text-[#646675]'
                  }`}
                >
                  <Monitor className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div
              className={`mx-auto rounded-2xl overflow-hidden bg-[#F5F6F8] dark:bg-[#0D0E14] transition-all ${
                previewDevice === 'mobile' ? 'max-w-[300px]' : 'w-full'
              }`}
            >
              <div className="relative h-32 bg-[#ECEEF2] dark:bg-[#1B1E2A]">
                <SafeImage
                  src={form.coverUrl || DEMO_IMAGES.studioCover}
                  alt={form.name}
                  className="h-full w-full object-cover"
                />
              </div>
              <div className="p-4 space-y-4">
                <div className="flex items-start gap-3">
                  <Avatar
                    src={form.logoUrl}
                    name={form.name || 'Barbearia'}
                    size="md"
                    rounded="xl"
                    className="relative z-10 -mt-8 ring-4 ring-[#F5F6F8] dark:ring-[#0D0E14]"
                  />
                  <div className="min-w-0">
                    <p className="font-display text-sm font-bold text-[#171821] dark:text-[#F3F4F8] truncate">
                      {form.name || 'Sua barbearia'}
                    </p>
                    <p className="text-[11px] text-[#646675] dark:text-[#9C9FB0] inline-flex items-center gap-1 truncate max-w-full">
                      <MapPin className="h-3 w-3 shrink-0" />
                      {[form.city, form.state].filter(Boolean).join(', ') || 'Endereço não informado'}
                    </p>
                  </div>
                </div>

                <p className="text-[11px] font-medium text-[#11845B] dark:text-[#34D399] inline-flex items-center gap-1">
                  <Clock className="h-3 w-3" />
                  {openState.label}
                </p>

                {previewServices.length > 0 && (
                  <div className="divide-y divide-black/8 dark:divide-white/8">
                    {previewServices.map((s) => (
                      <div key={s.id} className="py-2 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-xs font-medium text-[#171821] dark:text-[#F3F4F8] truncate">
                            {s.name}
                          </p>
                          <p className="text-[10px] text-[#646675] tabular-nums">
                            {s.durationMinutes} min · {formatCurrencyBRL(s.priceCents)}
                          </p>
                        </div>
                        <span
                          className="px-2.5 py-1 rounded-lg text-[10px] font-semibold text-white shrink-0"
                          style={{ backgroundColor: form.accentColor }}
                        >
                          Reservar
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {previewProfs.length > 0 && (
                  <div className="flex items-center gap-2 pt-1">
                    {previewProfs.map((p) => (
                      <Avatar key={p.id} src={p.photoUrl} name={p.name} size="xs" />
                    ))}
                    <span className="text-[10px] text-[#646675] dark:text-[#9C9FB0]">
                      {previewProfs.length}{' '}
                      {previewProfs.length === 1 ? 'profissional ativo' : 'profissionais ativos'}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
