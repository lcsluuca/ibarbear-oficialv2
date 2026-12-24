import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  Calendar,
  Check,
  Clock3,
  Instagram,
  MapPin,
  MessageCircle,
  Moon,
  Share2,
  Sun,
} from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import { Avatar, SafeImage } from '../ui/Avatar.tsx';
import { BrandLoader, BrandLogo } from '../ui/BrandLogo.tsx';
import { Modal } from '../ui/Modal.tsx';
import { EditorialReveal } from '../ui/MotionPrimitives.tsx';
import { BookingDrawer } from './BookingDrawer.tsx';
import {
  buildInstagramUrl,
  buildWhatsappUrl,
  DEMO_IMAGES,
  getPortfolioByBarberIndex,
  getServiceVisual,
} from '../../utils/media.ts';
import {
  DAY_KEYS,
  DAY_LABELS,
  DEFAULT_TIMEZONE,
  formatCurrencyBRL,
  getProfessionalDisplayName,
  getZonedDateParts,
  isShopOpenNow,
} from '../../utils/scheduling.ts';
import type { ProductItem, Professional, ServiceItem, ThemeMode, WeeklySchedule } from '../../types/index.ts';

interface PublicBarbershop {
  id: number;
  name: string;
  slug: string;
  description: string;
  logoUrl: string | null;
  coverUrl: string | null;
  galleryJson: string[];
  accentColor: string;
  themeStyle: 'minimal' | 'editorial' | 'contrast';
  phone: string;
  whatsapp: string;
  email: string;
  instagram: string;
  address: string;
  city: string;
  state: string;
  businessHoursJson: WeeklySchedule;
  showProducts: boolean;
  isDemo: boolean;
  acceptingBookings: boolean;
}

interface PublicBookingPageProps {
  slug: string;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onNavigate: (to: string) => void;
}

const DEFAULT_SERVICE_CATEGORIES = ['Todos', 'Cabelo', 'Barba', 'Combos', 'Tratamentos', 'Acabamentos'];

function normalizeCategoryLabel(raw: string): string {
  const s = (raw || '').trim();
  if (!s) return 'Cabelo';
  const low = s.toLowerCase();
  if (low.includes('combo')) return 'Combos';
  if (low.includes('barba')) return 'Barba';
  if (low.includes('trat') || low.includes('spa') || low.includes('hidrata')) return 'Tratamentos';
  if (low.includes('acab') || low.includes('pezinho') || low.includes('sobrancelha')) return 'Acabamentos';
  if (low.includes('corte') || low.includes('cabelo')) return 'Cabelo';
  return s;
}

export function PublicBookingPage({
  slug,
  theme,
  onToggleTheme,
  onNavigate,
}: PublicBookingPageProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [shop, setShop] = useState<PublicBarbershop | null>(null);
  const [professionals, setProfessionals] = useState<Professional[]>([]);
  const [services, setServices] = useState<ServiceItem[]>([]);
  const [products, setProducts] = useState<ProductItem[]>([]);

  const [serviceCategory, setServiceCategory] = useState<string>('Todos');
  const [productCategory, setProductCategory] = useState<string>('Todos');
  const [shareCopied, setShareCopied] = useState(false);

  // Booking drawer state
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [initialServiceId, setInitialServiceId] = useState<number | null>(null);
  const [initialProfId, setInitialProfId] = useState<number | null>(null);

  // Lightbox previews
  const [lightboxImage, setLightboxImage] = useState<{ src: string; caption: string } | null>(null);
  const [previewProduct, setPreviewProduct] = useState<ProductItem | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    apiRequest<{
      barbershop: PublicBarbershop;
      professionals: Professional[];
      services: ServiceItem[];
      products: ProductItem[];
    }>(`/api/public/${encodeURIComponent(slug)}`)
      .then((data) => {
        if (!active) return;
        setShop(data.barbershop);
        setProfessionals(data.professionals);
        setServices(data.services);
        setProducts(data.products);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Página não encontrada.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [slug]);

  const serviceCategories = useMemo(() => {
    const present = new Set<string>(['Todos']);
    for (const s of services) {
      present.add(normalizeCategoryLabel(s.category));
    }
    const ordered = DEFAULT_SERVICE_CATEGORIES.filter((c) => present.has(c));
    for (const c of present) {
      if (!ordered.includes(c)) ordered.push(c);
    }
    return ordered;
  }, [services]);

  const filteredServices = useMemo(() => {
    if (serviceCategory === 'Todos') return services;
    return services.filter((s) => normalizeCategoryLabel(s.category) === serviceCategory);
  }, [services, serviceCategory]);

  const productCategories = useMemo(() => {
    const set = new Set<string>(['Todos']);
    for (const p of products) {
      if (p.category?.trim()) set.add(p.category.trim());
    }
    return Array.from(set);
  }, [products]);

  const filteredProducts = useMemo(() => {
    if (productCategory === 'Todos') return products;
    return products.filter((p) => (p.category || '').trim() === productCategory);
  }, [products, productCategory]);

  const openBooking = (serviceId: number | null = null, profId: number | null = null) => {
    const fallbackSvc = serviceId ?? services[0]?.id ?? null;
    setInitialServiceId(fallbackSvc);
    setInitialProfId(profId);
    setDrawerOpen(true);
  };

  const handleShare = async () => {
    const url = window.location.href;
    try {
      await navigator.clipboard.writeText(url);
      setShareCopied(true);
      window.setTimeout(() => setShareCopied(false), 2200);
    } catch {
      setShareCopied(false);
    }
  };

  if (loading) {
    return <BrandLoader label="Abrindo experiência da barbearia..." />;
  }

  if (error || !shop) {
    return (
      <div className="min-h-dvh bg-[#FAFAF8] dark:bg-[#0E0E11] text-[#141416] dark:text-[#F5F5F7] flex flex-col items-center justify-center p-6 text-center space-y-5">
        <BrandLogo size="lg" />
        <h1 className="font-display text-2xl font-bold">Página não encontrada</h1>
        <p className="text-sm text-[#5F5F68] dark:text-[#A0A0AA] max-w-sm">
          {error || 'Verifique o endereço da barbearia e tente novamente.'}
        </p>
        <button
          type="button"
          onClick={() => onNavigate('/')}
          className="px-6 py-3 rounded-2xl bg-[#6842FF] hover:bg-[#5732EB] text-white text-sm font-semibold transition-colors"
        >
          Voltar para o IBarbear
        </button>
      </div>
    );
  }

  const openState = isShopOpenNow(shop.businessHoursJson, new Date(), DEFAULT_TIMEZONE);
  const shopTodayDayKey = getZonedDateParts(new Date(), DEFAULT_TIMEZONE).dayKey;
  const fullAddress = [shop.address, shop.city, shop.state].filter(Boolean).join(' · ');
  const instagramUrl = buildInstagramUrl(shop.instagram);
  const coverSrc = shop.coverUrl || shop.galleryJson?.[0] || DEMO_IMAGES.studioCover;
  const canBook = shop.acceptingBookings && services.length > 0 && professionals.length > 0;
  const accent = shop.accentColor || '#6842FF';

  return (
    <div className="min-h-dvh bg-[#FAFAF8] dark:bg-[#0E0E11] text-[#141416] dark:text-[#F5F5F7] pb-24">
      {/* Editorial minimalist sticky header */}
      <header className="sticky top-0 z-30 bg-[#FAFAF8]/88 dark:bg-[#0E0E11]/88 backdrop-blur-xl border-b border-[#141416]/8 dark:border-white/8">
        <div className="max-w-6xl mx-auto px-5 h-16 flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={() => onNavigate('/')}
            className="inline-flex items-center gap-2 text-xs font-semibold text-[#5F5F68] hover:text-[#141416] dark:text-[#A0A0AA] dark:hover:text-white transition-colors whitespace-nowrap"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">IBarbear</span>
          </button>

          <nav aria-label="Navegação da página" className="hidden md:flex items-center gap-7 text-xs font-semibold text-[#5F5F68] dark:text-[#A0A0AA]">
            <a href="#servicos" className="hover:text-[#141416] dark:hover:text-white transition-colors">Serviços</a>
            <a href="#equipe" className="hover:text-[#141416] dark:hover:text-white transition-colors">Profissionais</a>
            {shop.showProducts && products.length > 0 && (
              <a href="#boutique" className="hover:text-[#141416] dark:hover:text-white transition-colors">Produtos</a>
            )}
            <a href="#sobre" className="hover:text-[#141416] dark:hover:text-white transition-colors">Horários</a>
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onToggleTheme}
              aria-label="Alternar tema"
              className="h-9 w-9 inline-flex items-center justify-center rounded-xl text-[#5F5F68] hover:text-[#141416] dark:text-[#A0A0AA] dark:hover:text-white transition-colors"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <button
              type="button"
              disabled={!canBook}
              onClick={() => openBooking()}
              style={{ backgroundColor: accent }}
              className="px-4 py-2 rounded-xl text-white text-xs font-semibold hover:opacity-90 transition-opacity whitespace-nowrap disabled:opacity-40"
            >
              Agendar
            </button>
          </div>
        </div>
      </header>

      {shop.isDemo && (
        <div className="bg-[#141416] text-white">
          <div className="max-w-6xl mx-auto px-5 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
            <span className="text-white/80">
              Experiência pública de demonstração · Você pode testar uma reserva real e gerar o bilhete digital.
            </span>
            <button
              type="button"
              onClick={() => onNavigate('/auth?mode=register')}
              className="font-semibold text-[#B8F36B] hover:underline whitespace-nowrap"
            >
              Criar minha página
            </button>
          </div>
        </div>
      )}

      {/* PANORAMIC EDITORIAL HERO */}
      <section className="relative overflow-hidden bg-[#141416] text-white">
        <div className="relative h-[460px] sm:h-[520px] lg:h-[560px] w-full">
          <SafeImage
            src={coverSrc}
            alt={shop.name}
            fallbackLabel={shop.name}
            className="absolute inset-0 w-full h-full object-cover"
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-t from-[#141416] via-[#141416]/70 to-[#141416]/32"
          />
          <div className="relative z-10 max-w-6xl mx-auto px-5 h-full flex flex-col justify-end pb-10 sm:pb-14">
            <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-8">
              <div className="space-y-4 max-w-2xl">
                <div className="flex items-center gap-3.5">
                  <Avatar
                    src={shop.logoUrl}
                    name={shop.name}
                    size="md"
                    rounded="2xl"
                    className="ring-2 ring-white/20"
                  />
                  <div className="space-y-0.5">
                    <span className="inline-flex items-center gap-2 text-xs font-semibold">
                      <span
                        className={`h-2 w-2 rounded-full ${
                          openState.open ? 'bg-[#B8F36B]' : 'bg-white/45'
                        }`}
                      />
                      <span className={openState.open ? 'text-[#B8F36B]' : 'text-white/75'}>
                        {openState.label}
                      </span>
                    </span>
                    {fullAddress && (
                      <p className="text-xs text-white/70 flex items-center gap-1.5">
                        <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>{fullAddress}</span>
                      </p>
                    )}
                  </div>
                </div>

                <h1 className="font-display text-4xl sm:text-5xl lg:text-6xl font-extrabold tracking-[-0.04em] leading-[1.02] text-balance">
                  {shop.name}
                </h1>

                {shop.description && (
                  <p className="text-sm sm:text-base text-white/80 leading-relaxed max-w-xl">
                    {shop.description}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-2.5 pt-2">
                  <button
                    type="button"
                    disabled={!canBook}
                    onClick={() => openBooking()}
                    className="inline-flex items-center gap-2 px-6 py-3.5 rounded-2xl bg-[#B8F36B] hover:bg-[#A9E956] text-[#141416] text-sm font-bold transition-colors whitespace-nowrap disabled:opacity-45"
                  >
                    <Calendar className="h-4 w-4" aria-hidden="true" />
                    Agendar agora
                  </button>
                  {shop.whatsapp && (
                    <a
                      href={buildWhatsappUrl(
                        shop.whatsapp,
                        `Olá! Vi a página da ${shop.name} e gostaria de tirar uma dúvida.`,
                      )}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-2 px-4 py-3.5 rounded-2xl bg-white/12 hover:bg-white/20 backdrop-blur-md text-white text-sm font-semibold transition-colors whitespace-nowrap"
                    >
                      <MessageCircle className="h-4 w-4 text-[#B8F36B]" aria-hidden="true" />
                      WhatsApp
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleShare()}
                    className="inline-flex items-center gap-2 px-4 py-3.5 rounded-2xl bg-white/12 hover:bg-white/20 backdrop-blur-md text-white text-sm font-semibold transition-colors whitespace-nowrap"
                  >
                    {shareCopied ? (
                      <>
                        <Check className="h-4 w-4 text-[#B8F36B]" aria-hidden="true" />
                        Link copiado
                      </>
                    ) : (
                      <>
                        <Share2 className="h-4 w-4" aria-hidden="true" />
                        Compartilhar
                      </>
                    )}
                  </button>
                  {instagramUrl && (
                    <a
                      href={instagramUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Instagram ${shop.instagram}`}
                      className="h-12 w-12 inline-flex items-center justify-center rounded-2xl bg-white/12 hover:bg-white/20 backdrop-blur-md text-white transition-colors"
                    >
                      <Instagram className="h-4 w-4" aria-hidden="true" />
                    </a>
                  )}
                </div>
              </div>

              <div className="hidden lg:flex flex-col items-end gap-1.5 text-right shrink-0">
                <span className="text-[11px] font-mono uppercase tracking-[0.14em] text-white/55">
                  Catálogo ativo
                </span>
                <p className="font-mono text-2xl font-semibold text-white tabular-nums">
                  {services.length} serviços
                </p>
                <p className="text-xs text-white/65">
                  {professionals.length} {professionals.length === 1 ? 'especialista disponível' : 'especialistas disponíveis'}
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      <main className="max-w-6xl mx-auto px-5 space-y-24 pt-16 sm:pt-20">
        {/* VISUAL PHOTOGRAPHIC SERVICE CATALOG */}
        <section id="servicos" className="scroll-mt-24 space-y-8">
          <EditorialReveal className="flex flex-col md:flex-row md:items-end justify-between gap-6">
            <div className="space-y-2">
              <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#6842FF] dark:text-[#B5A0FF]">
                Menu de serviços
              </p>
              <h2 className="font-display text-3xl sm:text-4xl font-extrabold tracking-[-0.03em] text-balance">
                Escolha o seu ritual.
              </h2>
            </div>

            {serviceCategories.length > 1 && (
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
                {serviceCategories.map((cat) => {
                  const active = serviceCategory === cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setServiceCategory(cat)}
                      aria-pressed={active}
                      className={`px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition-colors shrink-0 ${
                        active
                          ? 'bg-[#141416] text-white dark:bg-[#B8F36B] dark:text-[#141416]'
                          : 'bg-[#F0F0F2] dark:bg-[#19191E] text-[#5F5F68] dark:text-[#A0A0AA] hover:text-[#141416] dark:hover:text-white'
                      }`}
                    >
                      {cat}
                    </button>
                  );
                })}
              </div>
            )}
          </EditorialReveal>

          {filteredServices.length === 0 ? (
            <p className="py-12 text-center text-sm text-[#5F5F68] dark:text-[#A0A0AA]">
              Nenhum serviço encontrado nesta categoria.
            </p>
          ) : (
            <div className="flex overflow-x-auto snap-x snap-mandatory gap-5 pb-2 -mx-5 px-5 sm:mx-0 sm:px-0 sm:grid sm:grid-cols-2 lg:grid-cols-3 sm:overflow-visible">
              {filteredServices.map((svc, idx) => {
                const imgSrc = getServiceVisual(svc.name, svc.category);
                return (
                  <EditorialReveal
                    key={svc.id}
                    delay={Math.min(idx * 0.05, 0.25)}
                    className="w-[82vw] max-w-[330px] sm:w-auto sm:max-w-none shrink-0 snap-start flex flex-col justify-between group rounded-3xl bg-white dark:bg-[#17171C] border border-[#141416]/8 dark:border-white/8 overflow-hidden transition-shadow hover:shadow-xl"
                  >
                    <div>
                      <div className="relative aspect-[4/3] overflow-hidden bg-[#F0F0F2] dark:bg-[#1F1F26]">
                        <SafeImage
                          src={imgSrc}
                          alt={svc.name}
                          fallbackLabel={svc.name}
                          className="w-full h-full object-cover transition-transform duration-700 ease-out group-hover:scale-105"
                        />
                        <div className="absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-[#141416]/55 to-transparent pointer-events-none" />
                        <div className="absolute bottom-3 left-4 right-4 flex items-center justify-between text-[11px] font-medium text-white">
                          <span>{normalizeCategoryLabel(svc.category)}</span>
                          <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                            <Clock3 className="h-3 w-3" aria-hidden="true" />
                            {svc.durationMinutes} min
                          </span>
                        </div>
                      </div>

                      <div className="p-5 sm:p-6 space-y-2">
                        <h3 className="font-display text-xl font-bold tracking-[-0.02em] leading-snug">
                          {svc.name}
                        </h3>
                        {svc.description && (
                          <p className="text-sm text-[#5F5F68] dark:text-[#A0A0AA] leading-relaxed line-clamp-2">
                            {svc.description}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="px-5 sm:px-6 pb-5 sm:pb-6 pt-2 flex items-center justify-between gap-4 border-t border-[#141416]/6 dark:border-white/6">
                      <div>
                        <p className="text-[11px] text-[#5F5F68] dark:text-[#A0A0AA]">Valor</p>
                        <p className="font-mono text-lg font-semibold tabular-nums">
                          {formatCurrencyBRL(svc.priceCents)}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={!canBook}
                        onClick={() => openBooking(svc.id)}
                        style={{ backgroundColor: accent }}
                        aria-label={`Reservar ${svc.name}`}
                        className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-white text-xs sm:text-sm font-semibold hover:opacity-90 transition-opacity whitespace-nowrap disabled:opacity-40"
                      >
                        Reservar
                        <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </EditorialReveal>
                );
              })}
            </div>
          )}
        </section>

        {/* PROFESSIONALS EDITORIAL SECTION */}
        <section id="equipe" className="scroll-mt-24 space-y-10">
          <EditorialReveal className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-t border-[#141416]/8 dark:border-white/8 pt-16">
            <div className="space-y-2 max-w-xl">
              <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#6842FF] dark:text-[#B5A0FF]">
                Equipe & assinatura
              </p>
              <h2 className="font-display text-3xl sm:text-4xl font-extrabold tracking-[-0.03em] text-balance">
                Conheça quem cuida do seu estilo.
              </h2>
            </div>
            <p className="text-sm text-[#5F5F68] dark:text-[#A0A0AA] max-w-sm">
              Escolha seu profissional preferido ou deixe o sistema indicar o primeiro horário livre.
            </p>
          </EditorialReveal>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-7">
            {professionals.map((prof, idx) => {
              const portfolio = getPortfolioByBarberIndex(idx);
              return (
                <EditorialReveal
                  key={prof.id}
                  delay={Math.min(idx * 0.08, 0.24)}
                  className="flex flex-col justify-between gap-5 group"
                >
                  <div className="space-y-4">
                    <div className="relative aspect-[3/4] overflow-hidden rounded-3xl bg-[#F0F0F2] dark:bg-[#19191E]">
                      <SafeImage
                        src={prof.photoUrl || (idx === 0 ? DEMO_IMAGES.barberLucas : idx === 1 ? DEMO_IMAGES.barberRafael : DEMO_IMAGES.barberMateus)}
                        alt={getProfessionalDisplayName(prof)}
                        fallbackLabel={getProfessionalDisplayName(prof)}
                        className="w-full h-full object-cover object-top transition-transform duration-700 ease-out group-hover:scale-[1.03]"
                      />
                      <div className="absolute inset-x-0 bottom-0 h-32 bg-gradient-to-t from-[#141416]/85 via-[#141416]/35 to-transparent pointer-events-none" />
                      <div className="absolute bottom-5 left-5 right-5 text-white">
                        <p className="font-display text-2xl font-bold tracking-[-0.02em]">
                          {getProfessionalDisplayName(prof)}
                        </p>
                        {prof.specialty && (
                          <p className="text-xs font-medium text-[#B8F36B] mt-0.5">
                            {prof.specialty}
                          </p>
                        )}
                      </div>
                    </div>

                    {prof.bio && (
                      <p className="text-sm text-[#5F5F68] dark:text-[#A0A0AA] leading-relaxed">
                        {prof.bio}
                      </p>
                    )}

                    {/* Work portfolio thumbnail strip */}
                    <div className="space-y-2">
                      <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#5F5F68] dark:text-[#A0A0AA]">
                        Trabalhos recentes
                      </p>
                      <div className="grid grid-cols-3 gap-2">
                        {portfolio.map((img, pIdx) => (
                          <button
                            key={`${prof.id}-pf-${pIdx}`}
                            type="button"
                            onClick={() =>
                              setLightboxImage({
                                src: img,
                                caption: `Trabalho de ${prof.name}`,
                              })
                            }
                            aria-label={`Ampliar trabalho ${pIdx + 1} de ${prof.name}`}
                            className="aspect-square overflow-hidden rounded-2xl bg-[#F0F0F2] dark:bg-[#19191E] group/img focus-visible:outline-2 focus-visible:outline-[#6842FF]"
                          >
                            <SafeImage
                              src={img}
                              alt={`Portfólio ${pIdx + 1} de ${prof.name}`}
                              className="w-full h-full object-cover transition-transform duration-500 group-hover/img:scale-108"
                            />
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={!canBook}
                    onClick={() => openBooking(services[0]?.id ?? null, prof.id)}
                    className="w-full py-3.5 rounded-2xl bg-[#141416] dark:bg-white text-white dark:text-[#141416] text-xs sm:text-sm font-semibold hover:bg-[#6842FF] dark:hover:bg-[#B8F36B] transition-colors disabled:opacity-40"
                  >
                    Agendar com {getProfessionalDisplayName(prof).split(' ')[0]}
                  </button>
                </EditorialReveal>
              );
            })}
          </div>
        </section>

        {/* PREMIUM PRODUCT BOUTIQUE */}
        {shop.showProducts && products.length > 0 && (
          <section id="boutique" className="scroll-mt-24 space-y-8 border-t border-[#141416]/8 dark:border-white/8 pt-16">
            <EditorialReveal className="flex flex-col md:flex-row md:items-end justify-between gap-6">
              <div className="space-y-2">
                <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#6842FF] dark:text-[#B5A0FF]">
                  Boutique
                </p>
                <h2 className="font-display text-3xl sm:text-4xl font-extrabold tracking-[-0.03em] text-balance">
                  Curadoria para manter em casa.
                </h2>
              </div>

              {productCategories.length > 1 && (
                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
                  {productCategories.map((cat) => {
                    const active = productCategory === cat;
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setProductCategory(cat)}
                        aria-pressed={active}
                        className={`px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition-colors shrink-0 ${
                          active
                            ? 'bg-[#141416] text-white dark:bg-[#B8F36B] dark:text-[#141416]'
                            : 'bg-[#F0F0F2] dark:bg-[#19191E] text-[#5F5F68] dark:text-[#A0A0AA] hover:text-[#141416] dark:hover:text-white'
                        }`}
                      >
                        {cat}
                      </button>
                    );
                  })}
                </div>
              )}
            </EditorialReveal>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
              {filteredProducts.map((prod) => {
                const outOfStock = prod.stockQuantity <= 0;
                return (
                  <div
                    key={prod.id}
                    className={`rounded-3xl bg-[#F0F0F2] dark:bg-[#19191E] overflow-hidden flex flex-col justify-between transition-transform duration-300 hover:-translate-y-0.5 ${
                      outOfStock ? 'opacity-70' : ''
                    }`}
                  >
                    <div>
                      <button
                        type="button"
                        onClick={() => setPreviewProduct(prod)}
                        className="block w-full aspect-[4/3] overflow-hidden bg-[#E7E7EC] dark:bg-[#23232A] group"
                        aria-label={`Ampliar ${prod.name}`}
                      >
                        <SafeImage
                          src={prod.photoUrl || DEMO_IMAGES.productCollection}
                          alt={prod.name}
                          fallbackLabel={prod.category}
                          className="w-full h-full object-cover transition-transform duration-700 group-hover:scale-105"
                        />
                      </button>
                      <div className="p-5 sm:p-6 space-y-1.5">
                        <div className="flex items-center justify-between text-[11px] font-medium text-[#5F5F68] dark:text-[#A0A0AA]">
                          <span>{prod.category}</span>
                          <span className={outOfStock ? 'text-[#C9363B] dark:text-[#F87171]' : 'text-[#11845B] dark:text-[#B8F36B]'}>
                            {outOfStock ? 'Esgotado' : 'Em estoque'}
                          </span>
                        </div>
                        <h3 className="font-display text-lg font-bold tracking-[-0.01em]">
                          {prod.name}
                        </h3>
                        {prod.description && (
                          <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA] leading-relaxed line-clamp-2">
                            {prod.description}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="px-5 sm:px-6 pb-5 sm:pb-6 flex items-center justify-between gap-3">
                      <span className="font-mono text-lg font-semibold tabular-nums">
                        {formatCurrencyBRL(prod.priceCents)}
                      </span>
                      {outOfStock ? (
                        <span className="text-xs font-semibold text-[#C9363B] dark:text-[#F87171]">
                          Indisponível
                        </span>
                      ) : shop.whatsapp ? (
                        <a
                          href={buildWhatsappUrl(
                            shop.whatsapp,
                            `Olá! Gostaria de reservar o produto *${prod.name}* (${formatCurrencyBRL(prod.priceCents)}) na ${shop.name}.`,
                          )}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#141416] dark:bg-white text-white dark:text-[#141416] text-xs font-semibold hover:bg-[#16A875] dark:hover:bg-[#B8F36B] transition-colors whitespace-nowrap"
                        >
                          <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
                          Reservar
                        </a>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* ABOUT & HOURS */}
        <section id="sobre" className="scroll-mt-24 border-t border-[#141416]/8 dark:border-white/8 pt-16 grid grid-cols-1 md:grid-cols-12 gap-12">
          <div className="md:col-span-7 space-y-5">
            <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#6842FF] dark:text-[#B5A0FF]">
              Horários
            </p>
            <h2 className="font-display text-2xl sm:text-3xl font-extrabold tracking-[-0.03em]">
              Quando encontrar as portas abertas.
            </h2>
            <div className="divide-y divide-[#141416]/8 dark:divide-white/8 text-sm">
              {DAY_KEYS.map((k) => {
                const d = shop.businessHoursJson[k];
                const isToday = shopTodayDayKey === k;
                return (
                  <div
                    key={k}
                    className={`py-3.5 flex items-center justify-between ${
                      isToday ? 'font-bold text-[#141416] dark:text-white' : ''
                    }`}
                  >
                    <span className="inline-flex items-center gap-2">
                      {DAY_LABELS[k].full}
                      {isToday && (
                        <span className="text-[10px] font-mono uppercase tracking-wider text-[#6842FF] dark:text-[#B8F36B]">
                          Hoje
                        </span>
                      )}
                    </span>
                    <span className="font-mono text-xs sm:text-sm text-[#5F5F68] dark:text-[#A0A0AA] tabular-nums">
                      {d?.enabled ? `${d.open} – ${d.close}` : 'Fechado'}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="md:col-span-5 space-y-5">
            <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#6842FF] dark:text-[#B5A0FF]">
              Endereço e contato
            </p>
            <div className="rounded-3xl bg-[#F0F0F2] dark:bg-[#19191E] p-7 space-y-4 text-sm">
              {fullAddress && (
                <p className="font-medium leading-relaxed">{fullAddress}</p>
              )}
              {shop.phone && (
                <p className="text-[#5F5F68] dark:text-[#A0A0AA]">
                  Telefone: <span className="font-mono text-[#141416] dark:text-white">{shop.phone}</span>
                </p>
              )}
              {shop.email && (
                <p className="text-[#5F5F68] dark:text-[#A0A0AA]">
                  E-mail: <span className="text-[#141416] dark:text-white">{shop.email}</span>
                </p>
              )}
              {fullAddress && (
                <a
                  href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(fullAddress)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 pt-2 text-xs font-semibold text-[#6842FF] dark:text-[#B8F36B] hover:underline"
                >
                  <MapPin className="h-4 w-4" aria-hidden="true" />
                  Abrir rota no Google Maps
                </a>
              )}
            </div>
          </div>
        </section>
      </main>

      {/* Quiet branded footer */}
      <footer className="mt-24 border-t border-[#141416]/8 dark:border-white/8">
        <div className="max-w-6xl mx-auto px-5 py-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-[#5F5F68] dark:text-[#A0A0AA]">
          <span>© {new Date().getFullYear()} {shop.name}</span>
          <button
            type="button"
            onClick={() => onNavigate('/')}
            className="inline-flex items-center gap-2 hover:text-[#141416] dark:hover:text-white transition-colors"
          >
            <span>Agendamento por</span>
            <BrandLogo size="sm" />
          </button>
        </div>
      </footer>

      {/* Mobile sticky quick-book CTA */}
      {canBook && !drawerOpen && (
        <div className="sm:hidden fixed bottom-4 inset-x-4 z-30">
          <button
            type="button"
            onClick={() => openBooking()}
            className="w-full py-3.5 rounded-2xl bg-[#141416] dark:bg-[#B8F36B] text-white dark:text-[#141416] text-sm font-bold shadow-2xl inline-flex items-center justify-center gap-2"
          >
            <Calendar className="h-4 w-4" aria-hidden="true" />
            Agendar horário
          </button>
        </div>
      )}

      {/* Progressive Booking Drawer */}
      <BookingDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        shop={{
          name: shop.name,
          slug: shop.slug,
          logoUrl: shop.logoUrl,
          accentColor: accent,
          whatsapp: shop.whatsapp,
          address: shop.address,
          city: shop.city,
          state: shop.state,
          businessHoursJson: shop.businessHoursJson,
        }}
        professionals={professionals}
        services={services}
        initialServiceId={initialServiceId}
        initialProfId={initialProfId}
      />

      {/* Portfolio lightbox */}
      <Modal
        open={Boolean(lightboxImage)}
        onClose={() => setLightboxImage(null)}
        title={lightboxImage?.caption || 'Portfólio'}
        maxWidth="lg"
      >
        {lightboxImage && (
          <div className="overflow-hidden rounded-2xl bg-[#F0F0F2] dark:bg-[#19191E]">
            <SafeImage
              src={lightboxImage.src}
              alt={lightboxImage.caption}
              className="w-full max-h-[70vh] object-cover"
            />
          </div>
        )}
      </Modal>

      {/* Product enlarged preview */}
      <Modal
        open={Boolean(previewProduct)}
        onClose={() => setPreviewProduct(null)}
        title={previewProduct?.name || 'Produto'}
        description={previewProduct?.category}
        maxWidth="md"
      >
        {previewProduct && (
          <div className="space-y-4">
            <div className="overflow-hidden rounded-2xl bg-[#F0F0F2] dark:bg-[#19191E] aspect-[4/3]">
              <SafeImage
                src={previewProduct.photoUrl || DEMO_IMAGES.productCollection}
                alt={previewProduct.name}
                className="w-full h-full object-cover"
              />
            </div>
            {previewProduct.description && (
              <p className="text-sm text-[#5F5F68] dark:text-[#A0A0AA] leading-relaxed">
                {previewProduct.description}
              </p>
            )}
            <div className="flex items-center justify-between pt-2">
              <span className="font-mono text-2xl font-bold tabular-nums">
                {formatCurrencyBRL(previewProduct.priceCents)}
              </span>
              {previewProduct.stockQuantity > 0 && shop.whatsapp ? (
                <a
                  href={buildWhatsappUrl(
                    shop.whatsapp,
                    `Olá! Gostaria de reservar o produto *${previewProduct.name}* (${formatCurrencyBRL(previewProduct.priceCents)}) na ${shop.name}.`,
                  )}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-[#16A875] text-white text-sm font-semibold hover:opacity-90 transition-opacity"
                >
                  <MessageCircle className="h-4 w-4" aria-hidden="true" />
                  Reservar no WhatsApp
                </a>
              ) : (
                <span className="text-xs font-semibold text-[#C9363B] dark:text-[#F87171]">
                  {previewProduct.stockQuantity <= 0 ? 'Esgotado' : 'Disponível no local'}
                </span>
              )}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
