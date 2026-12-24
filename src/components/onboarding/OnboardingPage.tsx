import { useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Plus, Trash2 } from 'lucide-react';
import { BrandLogo } from '../ui/BrandLogo.tsx';
import { ScheduleEditor } from '../ui/ScheduleEditor.tsx';
import { SafeImage, Avatar } from '../ui/Avatar.tsx';
import { apiRequest } from '../../lib/api.ts';
import { formatCurrencyBRL, slugify } from '../../utils/scheduling.ts';
import type { Barbershop, Professional, ServiceItem, WorkspacePayload } from '../../types/index.ts';

interface OnboardingPageProps {
  workspace: WorkspacePayload;
  onUpdateWorkspace: (next: WorkspacePayload) => void;
  onFinish: () => void;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}

const ACCENT_PRESETS = ['#5B45F6', '#171821', '#16A875', '#2563EB', '#0F766E', '#6D28D9'];

const STEPS = [
  { num: 1, title: 'Identidade' },
  { num: 2, title: 'Horários' },
  { num: 3, title: 'Equipe e serviços' },
  { num: 4, title: 'Plano e publicação' },
];

export function OnboardingPage({
  workspace,
  onUpdateWorkspace,
  onFinish,
  onToast,
}: OnboardingPageProps) {
  const [step, setStep] = useState(Math.min(4, Math.max(1, workspace.barbershop.onboardingStep || 1)));
  const [shop, setShop] = useState<Barbershop>(workspace.barbershop);
  const [professionals, setProfessionals] = useState<Professional[]>(workspace.professionals);
  const [services, setServices] = useState<ServiceItem[]>(workspace.services);
  const [selectedPlan, setSelectedPlan] = useState<'trial' | 'monthly' | 'annual'>(
    workspace.barbershop.plan || 'trial',
  );
  const [saving, setSaving] = useState(false);

  // Quick add professional
  const [profName, setProfName] = useState('');
  const [profSpecialty, setProfSpecialty] = useState('');
  const [profComm, setProfComm] = useState(50);

  // Quick add service
  const [svcName, setSvcName] = useState('');
  const [svcPrice, setSvcPrice] = useState('60');
  const [svcDuration, setSvcDuration] = useState('40');

  const persistShop = async (patch: Partial<Barbershop>) => {
    const updated = await apiRequest<Barbershop>('/api/barbershop', {
      method: 'PATCH',
      requireAuth: true,
      body: JSON.stringify(patch),
    });
    setShop(updated);
    onUpdateWorkspace({ ...workspace, barbershop: updated, professionals, services });
    return updated;
  };

  const handleNext = async () => {
    setSaving(true);
    try {
      if (step === 1) {
        if (shop.name.trim().length < 2) {
          onToast('error', 'Informe o nome da sua barbearia.');
          return;
        }
        await persistShop({
          name: shop.name.trim(),
          slug: slugify(shop.slug || shop.name),
          description: shop.description,
          whatsapp: shop.whatsapp,
          address: shop.address,
          city: shop.city,
          state: shop.state,
          accentColor: shop.accentColor,
          onboardingStep: 2,
        });
        setStep(2);
      } else if (step === 2) {
        await persistShop({
          businessHoursJson: shop.businessHoursJson,
          onboardingStep: 3,
        });
        setStep(3);
      } else if (step === 3) {
        await persistShop({ onboardingStep: 4 });
        setStep(4);
      } else {
        await persistShop({
          plan: selectedPlan,
          onboardingStep: 4,
          onboardingCompleted: true,
          isPublished: true,
        });
        onToast('success', 'Barbearia configurada e página publicada!');
        onFinish();
      }
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Erro ao salvar progresso.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveAndLater = async () => {
    setSaving(true);
    try {
      await persistShop({
        name: shop.name,
        slug: slugify(shop.slug || shop.name),
        description: shop.description,
        whatsapp: shop.whatsapp,
        address: shop.address,
        city: shop.city,
        state: shop.state,
        accentColor: shop.accentColor,
        businessHoursJson: shop.businessHoursJson,
        onboardingStep: step,
        onboardingCompleted: true,
      });
      onToast('info', 'Progresso salvo. Você pode finalizar tudo em Meu espaço.');
      onFinish();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Erro ao salvar.');
    } finally {
      setSaving(false);
    }
  };

  const addProfessional = async () => {
    if (!profName.trim()) return;
    try {
      const created = await apiRequest<Professional>('/api/professionals', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          name: profName.trim(),
          specialty: profSpecialty.trim(),
          commissionRate: profComm,
        }),
      });
      const next = [...professionals, created];
      setProfessionals(next);
      onUpdateWorkspace({ ...workspace, barbershop: shop, professionals: next, services });
      setProfName('');
      setProfSpecialty('');
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Erro ao adicionar profissional.');
    }
  };

  const removeProfessional = async (id: number) => {
    await apiRequest(`/api/professionals/${id}`, { method: 'DELETE', requireAuth: true });
    const next = professionals.filter((p) => p.id !== id);
    setProfessionals(next);
    onUpdateWorkspace({ ...workspace, barbershop: shop, professionals: next, services });
  };

  const addService = async () => {
    if (!svcName.trim()) return;
    const priceCents = Math.round(Number(svcPrice.replace(',', '.')) * 100);
    const durationMinutes = Number(svcDuration);
    if (Number.isNaN(priceCents) || priceCents < 0 || Number.isNaN(durationMinutes) || durationMinutes < 5) {
      onToast('error', 'Informe preço e duração válidos.');
      return;
    }
    try {
      const created = await apiRequest<ServiceItem>('/api/services', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          name: svcName.trim(),
          priceCents,
          durationMinutes,
          category: 'Cabelo',
        }),
      });
      const next = [...services, created];
      setServices(next);
      onUpdateWorkspace({ ...workspace, barbershop: shop, professionals, services: next });
      setSvcName('');
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Erro ao adicionar serviço.');
    }
  };

  const removeService = async (id: number) => {
    await apiRequest(`/api/services/${id}`, { method: 'DELETE', requireAuth: true });
    const next = services.filter((s) => s.id !== id);
    setServices(next);
    onUpdateWorkspace({ ...workspace, barbershop: shop, professionals, services: next });
  };

  return (
    <div className="min-h-dvh bg-[#F5F6F8] dark:bg-[#0D0E14] text-[#171821] dark:text-[#F3F4F8] flex flex-col">
      {/* Top progress header */}
      <header className="px-6 py-4 bg-white dark:bg-[#14161F] border-b border-black/8 dark:border-white/8 flex items-center justify-between gap-4">
        <BrandLogo size="sm" />
        <div className="hidden md:flex items-center gap-6">
          {STEPS.map((s) => (
            <button
              key={s.num}
              type="button"
              onClick={() => s.num <= step && setStep(s.num)}
              className={`inline-flex items-center gap-2 text-xs font-semibold transition-colors ${
                step === s.num
                  ? 'text-[#5B45F6] dark:text-[#A99BFF]'
                  : step > s.num
                    ? 'text-[#16A875]'
                    : 'text-[#646675] dark:text-[#9C9FB0]'
              }`}
            >
              <span className="font-mono tabular-nums">
                {step > s.num ? <Check className="h-3.5 w-3.5" /> : `0${s.num}.`}
              </span>
              {s.title}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={handleSaveAndLater}
          disabled={saving}
          className="text-xs font-medium text-[#646675] hover:text-[#171821] dark:text-[#9C9FB0] dark:hover:text-white whitespace-nowrap"
        >
          Salvar e continuar depois
        </button>
      </header>

      <div className="flex-1 max-w-6xl w-full mx-auto px-5 sm:px-8 py-10 grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
        {/* Form column */}
        <div className="lg:col-span-7 space-y-6">
          <div>
            <p className="text-xs font-semibold text-[#5B45F6] dark:text-[#A99BFF] tabular-nums">
              Etapa {step} de 4
            </p>
            <h1 className="mt-1 font-display text-2xl sm:text-3xl font-bold tracking-tight">
              {step === 1 && 'Conte sobre a sua barbearia'}
              {step === 2 && 'Defina os horários de funcionamento'}
              {step === 3 && 'Cadastre os primeiros profissionais e serviços'}
              {step === 4 && 'Escolha seu plano e publique sua página'}
            </h1>
          </div>

          <div className="rounded-3xl bg-white dark:bg-[#14161F] border border-black/8 dark:border-white/10 p-6 sm:p-7 space-y-5">
            {step === 1 && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="ob-name" className="block text-xs font-medium mb-1.5">
                      Nome comercial
                    </label>
                    <input
                      id="ob-name"
                      type="text"
                      value={shop.name}
                      onChange={(e) =>
                        setShop((s) => ({
                          ...s,
                          name: e.target.value,
                          slug: slugify(e.target.value) || s.slug,
                        }))
                      }
                      className="korte-input w-full rounded-xl px-3.5 py-2.5 text-sm"
                    />
                  </div>
                  <div>
                    <label htmlFor="ob-slug" className="block text-xs font-medium mb-1.5">
                      Endereço da página pública
                    </label>
                    <div className="flex items-center korte-input rounded-xl overflow-hidden">
                      <span className="px-3 text-xs text-[#646675] dark:text-[#9C9FB0] bg-[#F5F6F8] dark:bg-[#1B1E2A] py-2.5 border-r border-black/8 dark:border-white/8">
                        /b/
                      </span>
                      <input
                        id="ob-slug"
                        type="text"
                        value={shop.slug}
                        onChange={(e) => setShop((s) => ({ ...s, slug: slugify(e.target.value) }))}
                        className="w-full px-3 py-2.5 text-sm bg-transparent focus:outline-none font-mono"
                      />
                    </div>
                  </div>
                </div>

                <div>
                  <label htmlFor="ob-desc" className="block text-xs font-medium mb-1.5">
                    Descrição breve
                  </label>
                  <textarea
                    id="ob-desc"
                    rows={2}
                    value={shop.description}
                    onChange={(e) => setShop((s) => ({ ...s, description: e.target.value }))}
                    placeholder="Ex.: Cortes modernos, barboterapia e atendimento com hora marcada."
                    className="korte-input w-full rounded-xl px-3.5 py-2.5 text-sm resize-none"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="ob-wa" className="block text-xs font-medium mb-1.5">
                      WhatsApp
                    </label>
                    <input
                      id="ob-wa"
                      type="text"
                      value={shop.whatsapp}
                      onChange={(e) => setShop((s) => ({ ...s, whatsapp: e.target.value }))}
                      placeholder="(11) 99999-0000"
                      className="korte-input w-full rounded-xl px-3.5 py-2.5 text-sm"
                    />
                  </div>
                  <div>
                    <label htmlFor="ob-addr" className="block text-xs font-medium mb-1.5">
                      Endereço
                    </label>
                    <input
                      id="ob-addr"
                      type="text"
                      value={shop.address}
                      onChange={(e) => setShop((s) => ({ ...s, address: e.target.value }))}
                      placeholder="Rua, número e bairro"
                      className="korte-input w-full rounded-xl px-3.5 py-2.5 text-sm"
                    />
                  </div>
                </div>

                <div>
                  <p className="text-xs font-medium mb-2">Cor de destaque da página</p>
                  <div className="flex items-center gap-2.5">
                    {ACCENT_PRESETS.map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        aria-label={`Selecionar cor ${hex}`}
                        onClick={() => setShop((s) => ({ ...s, accentColor: hex }))}
                        style={{ backgroundColor: hex }}
                        className={`h-8 w-8 rounded-full transition-transform ${
                          shop.accentColor.toUpperCase() === hex
                            ? 'ring-2 ring-offset-2 ring-[#171821] dark:ring-white dark:ring-offset-[#14161F] scale-110'
                            : 'hover:scale-105'
                        }`}
                      />
                    ))}
                  </div>
                </div>
              </>
            )}

            {step === 2 && (
              <ScheduleEditor
                value={shop.businessHoursJson}
                onChange={(next) => setShop((s) => ({ ...s, businessHoursJson: next }))}
              />
            )}

            {step === 3 && (
              <div className="space-y-6">
                <div>
                  <h2 className="font-display font-semibold text-base mb-3">Profissionais</h2>
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                    <input
                      type="text"
                      aria-label="Nome do profissional"
                      value={profName}
                      onChange={(e) => setProfName(e.target.value)}
                      placeholder="Nome (ex.: Lucas)"
                      className="korte-input sm:col-span-5 rounded-xl px-3 py-2 text-sm"
                    />
                    <input
                      type="text"
                      aria-label="Especialidade"
                      value={profSpecialty}
                      onChange={(e) => setProfSpecialty(e.target.value)}
                      placeholder="Especialidade"
                      className="korte-input sm:col-span-4 rounded-xl px-3 py-2 text-sm"
                    />
                    <input
                      type="number"
                      aria-label="Comissão percentual"
                      min={0}
                      max={100}
                      value={profComm}
                      onChange={(e) => setProfComm(Number(e.target.value))}
                      className="korte-input sm:col-span-2 rounded-xl px-3 py-2 text-sm tabular-nums"
                    />
                    <button
                      type="button"
                      onClick={addProfessional}
                      aria-label="Adicionar profissional"
                      className="sm:col-span-1 h-10 rounded-xl bg-[#5B45F6] text-white inline-flex items-center justify-center hover:bg-[#4A34E3]"
                    >
                      <Plus className="h-4 w-4" />
                    </button>
                  </div>
                  {professionals.length > 0 && (
                    <div className="mt-3 divide-y divide-black/6 dark:divide-white/6">
                      {professionals.map((p) => (
                        <div key={p.id} className="py-2.5 flex items-center justify-between text-sm">
                          <div className="flex items-center gap-2.5">
                            <Avatar name={p.name} size="xs" />
                            <span className="font-medium">{p.name}</span>
                            {p.specialty && (
                              <span className="text-xs text-[#646675] dark:text-[#9C9FB0]">
                                · {p.specialty}
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => void removeProfessional(p.id)}
                            aria-label={`Remover ${p.name}`}
                            className="text-[#646675] hover:text-[#E5484D]"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="pt-5 border-t border-black/8 dark:border-white/8">
                  <h2 className="font-display font-semibold text-base mb-3">Serviços</h2>
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                    <input
                      type="text"
                      aria-label="Nome do serviço"
                      value={svcName}
                      onChange={(e) => setSvcName(e.target.value)}
                      placeholder="Ex.: Corte Degradê"
                      className="korte-input sm:col-span-6 rounded-xl px-3 py-2 text-sm"
                    />
                    <input
                      type="number"
                      aria-label="Preço em reais"
                      min={0}
                      step="1"
                      value={svcPrice}
                      onChange={(e) => setSvcPrice(e.target.value)}
                      placeholder="R$"
                      className="korte-input sm:col-span-3 rounded-xl px-3 py-2 text-sm tabular-nums"
                    />
                    <input
                      type="number"
                      aria-label="Duração em minutos"
                      min={5}
                      step={5}
                      value={svcDuration}
                      onChange={(e) => setSvcDuration(e.target.value)}
                      placeholder="Min"
                      className="korte-input sm:col-span-2 rounded-xl px-3 py-2 text-sm tabular-nums"
                    />
                    <button
                      type="button"
                      onClick={addService}
                      aria-label="Adicionar serviço"
                      className="sm:col-span-1 h-10 rounded-xl bg-[#5B45F6] text-white inline-flex items-center justify-center hover:bg-[#4A34E3]"
                    >
                      <Plus className="h-4 w-4" />
                    </button>
                  </div>
                  {services.length > 0 && (
                    <div className="mt-3 divide-y divide-black/6 dark:divide-white/6">
                      {services.map((s) => (
                        <div key={s.id} className="py-2.5 flex items-center justify-between text-sm">
                          <span>
                            <strong className="font-medium">{s.name}</strong>{' '}
                            <span className="text-xs text-[#646675] dark:text-[#9C9FB0] tabular-nums">
                              · {s.durationMinutes} min · {formatCurrencyBRL(s.priceCents)}
                            </span>
                          </span>
                          <button
                            type="button"
                            onClick={() => void removeService(s.id)}
                            aria-label={`Remover ${s.name}`}
                            className="text-[#646675] hover:text-[#E5484D]"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {step === 4 && (
              <div className="space-y-4">
                <p className="text-sm text-[#646675] dark:text-[#9C9FB0]">
                  Sua conta já começa com <strong className="text-[#171821] dark:text-white">14 dias gratuitos</strong>. Se preferir, escolha o plano que deseja ativar depois em Assinatura via Mercado Pago.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {[
                    { id: 'trial' as const, title: 'Teste grátis', price: 'R$ 0', sub: '14 dias completos' },
                    { id: 'monthly' as const, title: 'Mensal', price: 'R$ 89/mês', sub: 'Acesso completo' },
                    { id: 'annual' as const, title: 'Anual', price: 'R$ 890/ano', sub: 'R$ 74,17 / mês' },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setSelectedPlan(opt.id)}
                      className={`p-4 rounded-2xl text-left border transition-colors ${
                        selectedPlan === opt.id
                          ? 'border-[#5B45F6] bg-[#5B45F6]/6 dark:bg-[#5B45F6]/15'
                          : 'border-black/8 dark:border-white/10 hover:bg-[#F5F6F8] dark:hover:bg-[#1B1E2A]'
                      }`}
                    >
                      <p className="text-xs font-semibold text-[#5B45F6] dark:text-[#A99BFF]">
                        {opt.title}
                      </p>
                      <p className="mt-1 font-display text-lg font-bold tabular-nums">{opt.price}</p>
                      <p className="text-[11px] text-[#646675] dark:text-[#9C9FB0] mt-0.5">{opt.sub}</p>
                    </button>
                  ))}
                </div>
                <p className="text-xs text-[#646675] dark:text-[#9C9FB0]">
                  Ao clicar em Publicar e acessar painel, sua página ficará disponível em{' '}
                  <span className="font-mono text-[#171821] dark:text-white">/b/{shop.slug}</span>.
                </p>
              </div>
            )}
          </div>

          <div className="flex items-center justify-between pt-2">
            {step > 1 ? (
              <button
                type="button"
                onClick={() => setStep((s) => s - 1)}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium hover:bg-black/5 dark:hover:bg-white/8"
              >
                <ArrowLeft className="h-4 w-4" />
                Voltar
              </button>
            ) : (
              <span />
            )}
            <button
              type="button"
              onClick={() => void handleNext()}
              disabled={saving}
              className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-[#5B45F6] hover:bg-[#4A34E3] text-white text-sm font-semibold transition-colors disabled:opacity-60"
            >
              {saving
                ? 'Salvando...'
                : step === 4
                  ? 'Publicar e acessar painel'
                  : 'Continuar'}
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Live mobile preview column */}
        <div className="lg:col-span-5 lg:sticky lg:top-8 flex flex-col items-center">
          <p className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0] mb-3">
            Prévia em tempo real para clientes
          </p>
          <div className="w-full max-w-[330px] rounded-[2rem] bg-white dark:bg-[#14161F] border border-black/10 dark:border-white/12 overflow-hidden shadow-xl">
            <div className="px-4 py-2 bg-[#F5F6F8] dark:bg-[#1B1E2A] text-[11px] font-mono text-center text-[#646675] dark:text-[#9C9FB0] truncate">
              /b/{shop.slug || 'sua-barbearia'}
            </div>
            <SafeImage
              src={shop.coverUrl}
              alt={shop.name || 'Capa'}
              fallbackLabel={shop.name || 'Sua barbearia'}
              className="w-full h-36 object-cover"
            />
            <div className="p-5 space-y-4">
              <div>
                <h2 className="font-display text-lg font-bold truncate">
                  {shop.name || 'Minha Barbearia'}
                </h2>
                <p className="text-xs text-[#646675] dark:text-[#9C9FB0] mt-0.5 line-clamp-2">
                  {shop.description || 'Sua descrição aparecerá aqui para os clientes.'}
                </p>
              </div>
              {professionals.length > 0 && (
                <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
                  {professionals.map((p) => (
                    <div key={p.id} className="flex flex-col items-center shrink-0">
                      <Avatar name={p.name} size="sm" />
                      <span className="text-[10px] mt-1 text-[#646675] dark:text-[#9C9FB0]">
                        {p.name.split(' ')[0]}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <div className="divide-y divide-black/6 dark:divide-white/6">
                {services.length === 0 ? (
                  <p className="py-3 text-xs text-[#646675] dark:text-[#9C9FB0]">
                    Os serviços cadastrados aparecerão aqui com botão de reserva rápida.
                  </p>
                ) : (
                  services.slice(0, 4).map((s) => (
                    <div key={s.id} className="py-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-semibold truncate">{s.name}</p>
                        <p className="text-[11px] text-[#646675] dark:text-[#9C9FB0] tabular-nums">
                          {s.durationMinutes} min · {formatCurrencyBRL(s.priceCents)}
                        </p>
                      </div>
                      <span
                        style={{ backgroundColor: shop.accentColor }}
                        className="px-2.5 py-1 rounded-lg text-[11px] font-semibold text-white shrink-0"
                      >
                        Agendar
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
