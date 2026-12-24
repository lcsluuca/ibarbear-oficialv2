import { useRef, useState } from 'react';
import { motion, useScroll, useTransform } from 'motion/react';
import {
  ArrowRight,
  CalendarCheck,
  Check,
  ChevronDown,
  Menu,
  Moon,
  Sun,
  X,
} from 'lucide-react';
import { BrandLogo } from '../ui/BrandLogo.tsx';
import { SafeImage } from '../ui/Avatar.tsx';
import { IntelligenceOrb } from '../ui/IntelligenceOrb.tsx';
import { Modal } from '../ui/Modal.tsx';
import { EditorialReveal, EDITORIAL_EASE } from '../ui/MotionPrimitives.tsx';
import { LandingProductStage } from './LandingProductStage.tsx';
import { DayTimelineSection } from './DayTimelineSection.tsx';
import { ClientPhoneDemo } from './ClientPhoneDemo.tsx';
import { PlansSimulatorSection } from './PlansSimulatorSection.tsx';
import { DEMO_IMAGES } from '../../utils/media.ts';
import type { ThemeMode } from '../../types/index.ts';

interface LandingPageProps {
  theme: ThemeMode;
  onToggleTheme: () => void;
  onNavigate: (to: string) => void;
  onStartDemo: () => Promise<void>;
  demoLoading: boolean;
}

const FAQS = [
  {
    q: 'O cliente precisa baixar aplicativo ou criar conta para agendar?',
    a: 'Não. O cliente acessa o link exclusivo da sua barbearia pelo navegador do celular ou computador, escolhe o serviço, o profissional e o horário, e conclui a reserva em segundos sem cadastro.',
  },
  {
    q: 'Como funciona a proteção contra dois clientes reservarem o mesmo horário?',
    a: 'Cada reserva é validada dentro de uma transação atômica no banco de dados PostgreSQL com bloqueio por dia e estabelecimento. Se duas pessoas tentarem o mesmo instante, apenas a primeira é confirmada.',
  },
  {
    q: 'Se eu alterar o preço de um serviço, meus relatórios antigos mudam?',
    a: 'Não. Cada agendamento salva o valor, a duração e a taxa de comissão vigentes no momento em que foi registrado, mantendo seu histórico financeiro intacto.',
  },
  {
    q: 'O que é o IBarbear Intelligence?',
    a: 'É a camada inteligente que analisa agenda, faturamento, estoque e operação em tempo real sobre seus dados reais para destacar horários ociosos, produtos acabando e evolução semanal.',
  },
  {
    q: 'Como são processadas as assinaturas?',
    a: 'As cobranças mensais e anuais são integradas ao Mercado Pago com conciliação via webhook no servidor. O sistema avisa antes do vencimento e nunca cobra taxas extras por profissional.',
  },
  {
    q: 'Funciona bem no celular da equipe?',
    a: 'Sim. O IBarbear foi projetado como PWA instalável, com navegação inferior dedicada, painéis deslizantes e calendário adaptado para uso com uma mão.',
  },
];

const INTEL_DOMAINS = [
  {
    title: 'Inteligência de agenda',
    items: [
      'Identificação automática de horários ociosos e janelas aproveitáveis',
      'Distribuição equilibrada entre profissionais disponíveis',
      'Detecção transacional de conflitos e horários mais procurados',
    ],
  },
  {
    title: 'Inteligência financeira',
    items: [
      'Comparativo de receita entre períodos e evolução do ticket médio',
      'Previsão de faturamento com base nas reservas confirmadas',
      'Detecção de quedas no volume de atendimentos',
    ],
  },
  {
    title: 'Inteligência de estoque',
    items: [
      'Alertas de reposição antes do esgotamento na vitrine',
      'Identificação de produtos com maior saída recente',
      'Estimativa de duração do estoque pelos registros reais',
    ],
  },
  {
    title: 'Inteligência operacional',
    items: [
      'Ranking de profissionais com maior disponibilidade',
      'Taxa de ocupação real calculada por jornada individual',
      'Ações contextuais diretas para WhatsApp, estoque e agenda',
    ],
  },
];

export function LandingPage({
  theme,
  onToggleTheme,
  onNavigate,
  onStartDemo,
  demoLoading,
}: LandingPageProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [cookiesOpen, setCookiesOpen] = useState(false);
  const [cursorOffset, setCursorOffset] = useState({ x: 0, y: 0 });

  const [cookiePrefs, setCookiePrefs] = useState(() => {
    try {
      const saved =
        window.localStorage.getItem('ibarbear_cookies') ||
        window.localStorage.getItem('korte_cookies');
      if (saved) return JSON.parse(saved) as { analytics: boolean; preferences: boolean };
    } catch {
      // ignore
    }
    return { analytics: false, preferences: true };
  });

  const heroRef = useRef<HTMLElement>(null);
  const { scrollYProgress } = useScroll({
    target: heroRef,
    offset: ['start start', 'end start'],
  });

  const leftColY = useTransform(scrollYProgress, [0, 1], [0, -48]);
  const leftColX = useTransform(scrollYProgress, [0, 1], [0, -32]);
  const rightColY = useTransform(scrollYProgress, [0, 1], [0, -64]);
  const rightColX = useTransform(scrollYProgress, [0, 1], [0, 32]);
  const stageScale = useTransform(scrollYProgress, [0, 1], [0.95, 1]);

  const handleHeroMouseMove = (e: React.MouseEvent<HTMLElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width - 0.5;
    const ny = (e.clientY - rect.top) / rect.height - 0.5;
    setCursorOffset({ x: nx, y: ny });
  };

  const scrollToSection = (id: string) => {
    setMobileMenuOpen(false);
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth' });
  };

  const saveCookies = () => {
    try {
      window.localStorage.setItem('ibarbear_cookies', JSON.stringify(cookiePrefs));
    } catch {
      // ignore
    }
    setCookiesOpen(false);
  };

  return (
    <div className="min-h-dvh bg-[#FAFAF8] dark:bg-[#0E0E11] text-[#141416] dark:text-[#F5F5F7]">
      {/* Minimal floating centered navigation bar (3-zone contract) */}
      <div className="fixed top-4 inset-x-0 z-40 px-4 pointer-events-none">
        <header className="pointer-events-auto max-w-5xl mx-auto h-14 px-4 sm:px-5 rounded-full korte-float flex items-center justify-between gap-6">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#6842FF] rounded-full"
          >
            <BrandLogo size="sm" />
          </a>

          <nav
            aria-label="Navegação principal"
            className="hidden md:flex items-center gap-7 text-sm font-medium text-[#5F5F68] dark:text-[#A0A0AA]"
          >
            <a
              href="#produto"
              onClick={(e) => {
                e.preventDefault();
                scrollToSection('produto');
              }}
              className="hover:text-[#141416] dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Produto
            </a>
            <a
              href="#experiencia"
              onClick={(e) => {
                e.preventDefault();
                scrollToSection('experiencia');
              }}
              className="hover:text-[#141416] dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Experiência
            </a>
            <a
              href="#intelligence"
              onClick={(e) => {
                e.preventDefault();
                scrollToSection('intelligence');
              }}
              className="hover:text-[#141416] dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Intelligence
            </a>
            <a
              href="#planos"
              onClick={(e) => {
                e.preventDefault();
                scrollToSection('planos');
              }}
              className="hover:text-[#141416] dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Planos
            </a>
          </nav>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('/auth?mode=login')}
              className="hidden sm:inline-flex px-3 py-1.5 text-sm font-medium text-[#141416] dark:text-[#F5F5F7] hover:text-[#6842FF] transition-colors whitespace-nowrap shrink-0"
            >
              Entrar
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/auth?mode=register')}
              className="px-4 py-2 text-xs sm:text-sm font-bold rounded-full bg-[#141416] dark:bg-[#6842FF] hover:opacity-90 text-white transition-opacity whitespace-nowrap shrink-0"
            >
              Começar agora
            </button>
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label={mobileMenuOpen ? 'Fechar menu' : 'Abrir menu'}
              aria-expanded={mobileMenuOpen}
              className="md:hidden h-9 w-9 inline-flex items-center justify-center rounded-full text-[#141416] dark:text-white hover:bg-black/5 dark:hover:bg-white/10"
            >
              {mobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            </button>
          </div>
        </header>

        {mobileMenuOpen && (
          <div className="pointer-events-auto md:hidden mt-2 max-w-5xl mx-auto rounded-3xl korte-float p-4 flex flex-col gap-1">
            {[
              { id: 'produto', label: 'Produto' },
              { id: 'experiencia', label: 'Experiência' },
              { id: 'intelligence', label: 'Intelligence' },
              { id: 'planos', label: 'Planos' },
              { id: 'ajuda', label: 'Perguntas frequentes' },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => scrollToSection(item.id)}
                className="w-full text-left px-3 py-2.5 rounded-xl text-sm font-medium text-[#141416] dark:text-white hover:bg-black/5 dark:hover:bg-white/8"
              >
                {item.label}
              </button>
            ))}
            <div className="mt-2 pt-2 border-t border-black/8 dark:border-white/8 flex items-center justify-between">
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onNavigate('/auth?mode=login');
                }}
                className="px-3 py-2 text-sm font-medium"
              >
                Entrar
              </button>
              <button
                type="button"
                onClick={onToggleTheme}
                aria-label="Alternar tema"
                className="h-9 w-9 inline-flex items-center justify-center rounded-xl text-[#5F5F68] dark:text-[#A0A0AA]"
              >
                {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </button>
            </div>
          </div>
        )}
      </div>

      <main>
        {/* SECTION 01 — Cinematic centered editorial hero surrounded by asymmetric photography */}
        <section
          ref={heroRef}
          onMouseMove={handleHeroMouseMove}
          className="relative min-h-[95dvh] pt-28 pb-16 sm:pt-32 sm:pb-20 px-5 sm:px-8 overflow-x-clip flex items-center blade-grid-bg"
        >
          <div className="max-w-[1380px] mx-auto w-full relative">
            {/* Desktop surrounding asymmetrical photo gallery */}
            <div className="hidden lg:block pointer-events-none select-none" aria-hidden="true">
              {/* Top-left: fade closeup */}
              <motion.div
                style={{
                  x: leftColX,
                  y: leftColY,
                  translateX: cursorOffset.x * -16,
                  translateY: cursorOffset.y * -12,
                }}
                initial={{ opacity: 0, scale: 0.94 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ duration: 0.85, ease: EDITORIAL_EASE }}
                className="absolute left-0 top-2 w-[210px] xl:w-[240px]"
              >
                <div className="rounded-[24px] overflow-hidden shadow-[0_24px_60px_-20px_rgba(20,20,22,0.22)]">
                  <SafeImage
                    src={DEMO_IMAGES.fadeCloseup}
                    alt="Close editorial de corte degradê"
                    className="w-full aspect-[3/4] object-cover"
                  />
                </div>
                <div className="mt-3 ml-4 inline-flex items-center gap-2 px-3.5 py-2 rounded-2xl bg-white/95 dark:bg-[#141416]/95 border border-[#141416]/8 dark:border-white/10 shadow-md text-[11px] font-semibold">
                  <Check className="h-3.5 w-3.5 text-[#16A875]" />
                  <span>Agendamento confirmado · demo</span>
                </div>
              </motion.div>

              {/* Bottom-left: minimalist tools */}
              <motion.div
                style={{
                  x: leftColX,
                  translateX: cursorOffset.x * -24,
                  translateY: cursorOffset.y * 16,
                }}
                initial={{ opacity: 0, y: 26 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.9, delay: 0.14, ease: EDITORIAL_EASE }}
                className="absolute left-12 xl:left-24 bottom-0 w-[205px] xl:w-[235px]"
              >
                <div className="mb-3 mr-auto inline-flex items-center gap-2 px-3.5 py-2 rounded-2xl bg-[#141416] text-white dark:bg-[#EAE5FF] dark:text-[#141416] shadow-md text-[11px] font-mono font-semibold tabular-nums">
                  <span className="h-2 w-2 rounded-full bg-[#B8F36B]" />
                  <span>14h30 · Disponível</span>
                </div>
                <div className="rounded-[22px] overflow-hidden shadow-[0_24px_56px_-22px_rgba(20,20,22,0.22)]">
                  <SafeImage
                    src={DEMO_IMAGES.toolsDetail}
                    alt="Equipamentos minimalistas de barbearia"
                    className="w-full aspect-[4/3] object-cover"
                  />
                </div>
              </motion.div>

              {/* Top-right: barber working */}
              <motion.div
                style={{
                  x: rightColX,
                  y: rightColY,
                  translateX: cursorOffset.x * 18,
                  translateY: cursorOffset.y * -14,
                }}
                initial={{ opacity: 0, scale: 0.94 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ duration: 0.85, delay: 0.08, ease: EDITORIAL_EASE }}
                className="absolute right-0 top-0 w-[215px] xl:w-[248px]"
              >
                <div className="mb-3 ml-auto w-fit px-3.5 py-2 rounded-2xl bg-[#B8F36B] text-[#141416] shadow-md text-[11px] font-mono font-bold tabular-nums">
                  + R$ 85,00 · demo
                </div>
                <div className="rounded-[24px] overflow-hidden shadow-[0_24px_60px_-20px_rgba(20,20,22,0.22)]">
                  <SafeImage
                    src={DEMO_IMAGES.barberWorking}
                    alt="Barbeiro trabalhando com tesoura em estúdio contemporâneo"
                    className="w-full aspect-[3/4] object-cover"
                  />
                </div>
              </motion.div>

              {/* Bottom-right: client mirror + products */}
              <motion.div
                style={{
                  x: rightColX,
                  translateX: cursorOffset.x * 22,
                  translateY: cursorOffset.y * 14,
                }}
                initial={{ opacity: 0, y: 26 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.9, delay: 0.2, ease: EDITORIAL_EASE }}
                className="absolute right-10 xl:right-20 -bottom-2 w-[210px] xl:w-[235px]"
              >
                <div className="rounded-[22px] overflow-hidden shadow-[0_24px_56px_-22px_rgba(20,20,22,0.22)]">
                  <SafeImage
                    src={DEMO_IMAGES.mirrorClient}
                    alt="Cliente observando corte no espelho"
                    className="w-full aspect-[4/3] object-cover"
                  />
                </div>
                <div className="mt-3 ml-auto w-fit inline-flex items-center gap-2 px-3.5 py-2 rounded-2xl bg-white/95 dark:bg-[#141416]/95 border border-[#141416]/8 dark:border-white/10 shadow-md text-[11px] font-mono font-semibold tabular-nums">
                  <CalendarCheck className="h-3.5 w-3.5 text-[#6842FF]" />
                  <span>92% ocupação · demo</span>
                </div>
              </motion.div>
            </div>

            {/* Centered editorial hero core */}
            <div className="relative z-10 max-w-2xl mx-auto text-center py-8 sm:py-16 lg:py-24 space-y-8">
              <motion.h1
                initial={{ opacity: 0, y: 22 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.75, ease: EDITORIAL_EASE }}
                className="font-display text-[clamp(2.85rem,6vw,5.25rem)] font-extrabold leading-[1.02] tracking-[-0.04em] text-balance text-[#141416] dark:text-[#FAFAF8]"
              >
                Menos tempo
                <br />
                organizando.
                <br />
                Mais tempo{' '}
                <span className="relative inline-block text-[#6842FF]">
                  criando.
                  <span
                    aria-hidden="true"
                    className="creating-underline block absolute left-0 right-0 -bottom-1 h-[5px] sm:h-[7px] rounded-full bg-[#B8F36B]/85"
                  />
                </span>
              </motion.h1>

              <motion.p
                initial={{ opacity: 0, y: 18 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.75, delay: 0.12, ease: EDITORIAL_EASE }}
                className="text-base sm:text-lg text-[#5F5F68] dark:text-[#A0A0AA] leading-relaxed max-w-xl mx-auto"
              >
                A plataforma inteligente que organiza sua barbearia, conecta seus clientes e acompanha o crescimento do seu negócio.
              </motion.p>

              <motion.div
                initial={{ opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.7, delay: 0.22, ease: EDITORIAL_EASE }}
                className="flex flex-wrap items-center justify-center gap-3 pt-1"
              >
                <button
                  type="button"
                  onClick={() => scrollToSection('produto')}
                  className="inline-flex items-center gap-2 px-7 py-4 rounded-2xl bg-[#6842FF] hover:bg-[#5631F0] text-white text-sm font-bold shadow-[0_14px_34px_-12px_rgba(104,66,255,0.55)] transition-colors whitespace-nowrap"
                >
                  Conhecer o IBarbear
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => void onStartDemo()}
                  disabled={demoLoading}
                  className="inline-flex items-center gap-2 px-6 py-4 rounded-2xl bg-white dark:bg-[#141416] border border-[#141416]/12 dark:border-white/15 hover:bg-[#F0F0F2] dark:hover:bg-[#1D1D22] text-[#141416] dark:text-white text-sm font-bold transition-colors whitespace-nowrap disabled:opacity-60"
                >
                  {demoLoading ? 'Abrindo demonstração...' : 'Explorar demonstração'}
                </button>
              </motion.div>

              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.7, delay: 0.32 }}
                className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-xs text-[#5F5F68] dark:text-[#A0A0AA]"
              >
                <span>14 dias grátis para testar</span>
                <span aria-hidden="true">·</span>
                <span>Reserva sem criar conta</span>
                <span aria-hidden="true">·</span>
                <span>Valores de capa demonstrativos</span>
              </motion.div>
            </div>

            {/* Mobile & tablet editorial gallery strip */}
            <div className="lg:hidden mt-8 grid grid-cols-2 sm:grid-cols-3 gap-3">
              <div className="rounded-2xl overflow-hidden aspect-[3/4]">
                <SafeImage
                  src={DEMO_IMAGES.fadeCloseup}
                  alt="Corte degradê contemporâneo"
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="rounded-2xl overflow-hidden aspect-[3/4]">
                <SafeImage
                  src={DEMO_IMAGES.barberWorking}
                  alt="Barbeiro em atendimento"
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="hidden sm:block rounded-2xl overflow-hidden aspect-[3/4]">
                <SafeImage
                  src={DEMO_IMAGES.mirrorClient}
                  alt="Cliente observando resultado"
                  className="w-full h-full object-cover"
                />
              </div>
            </div>
          </div>
        </section>

        {/* SECTION 02 — Product Comes Alive (Scroll-linked browser frame) */}
        <section
          id="produto"
          className="py-20 sm:py-28 px-5 sm:px-8 border-t border-[#141416]/8 dark:border-white/8"
        >
          <div className="max-w-6xl mx-auto space-y-12">
            <EditorialReveal className="max-w-2xl space-y-3">
              <p className="text-xs font-semibold text-[#6842FF]">O produto ganha vida</p>
              <h2 className="font-display text-3xl sm:text-5xl font-extrabold tracking-[-0.03em] text-balance">
                Toda a sua barbearia dentro de um espaço silencioso e rápido.
              </h2>
              <p className="text-base text-[#5F5F68] dark:text-[#A0A0AA]">
                Navegue entre os módulos reais abaixo ou simule um novo agendamento para ver ocupação e receita atualizarem na hora.
              </p>
            </EditorialReveal>

            <motion.div style={{ scale: stageScale }} className="origin-top">
              <LandingProductStage onExploreRealDemo={() => onNavigate('/b/studio-navalha')} />
            </motion.div>
          </div>
        </section>

        {/* SECTION 03 — A Day with IBarbear */}
        <DayTimelineSection />

        {/* SECTION 04 — Interactive Client Experience (Graphite + Lavender + 3D Phone) */}
        <ClientPhoneDemo />

        {/* SECTION 05 — IBarbear Intelligence */}
        <section
          id="intelligence"
          className="py-24 sm:py-32 px-5 sm:px-8 border-t border-[#141416]/8 dark:border-white/8"
        >
          <div className="max-w-6xl mx-auto space-y-16">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-center">
              <div className="lg:col-span-6 space-y-6">
                <p className="text-xs font-semibold text-[#6842FF]">IBarbear Intelligence</p>
                <h2 className="font-display text-3xl sm:text-5xl font-extrabold tracking-[-0.03em] text-balance">
                  Decisões claras baseadas nos dados reais da sua operação.
                </h2>
                <p className="text-base text-[#5F5F68] dark:text-[#A0A0AA] leading-relaxed">
                  Todos os dias, a plataforma analisa sua agenda, estoque e histórico financeiro para apontar oportunidades concretas — sem achismos e sem números inventados.
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 pt-4">
                  {INTEL_DOMAINS.map((domain) => (
                    <div key={domain.title} className="space-y-2">
                      <h3 className="font-display text-sm font-bold text-[#141416] dark:text-white">
                        {domain.title}
                      </h3>
                      <ul className="space-y-1.5 text-xs text-[#5F5F68] dark:text-[#A0A0AA] leading-relaxed">
                        {domain.items.map((it) => (
                          <li key={it}>· {it}</li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </div>

              <div className="lg:col-span-6 flex flex-col items-center gap-6">
                <IntelligenceOrb size={184} />

                <div className="w-full rounded-[28px] bg-white dark:bg-[#141416] border border-[#141416]/10 dark:border-white/10 p-6 sm:p-8 space-y-5 shadow-[0_24px_60px_-28px_rgba(104,66,255,0.2)]">
                  <div className="flex items-center justify-between gap-2 pb-4 border-b border-[#141416]/8 dark:border-white/8">
                    <div>
                      <p className="text-xs font-bold text-[#6842FF]">IBarbear Intelligence</p>
                      <p className="font-display text-lg font-extrabold mt-0.5">
                        Boa tarde, Lucas.
                      </p>
                    </div>
                    <span className="text-[11px] font-mono text-[#777780]">Exemplo</span>
                  </div>

                  <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA]">
                    Identificamos três oportunidades para melhorar sua operação hoje.
                  </p>

                  <div className="divide-y divide-[#141416]/8 dark:divide-white/8 text-sm">
                    <div className="py-3.5 space-y-1">
                      <p className="font-bold">
                        <span className="font-mono text-xs text-[#6842FF] mr-2">01</span>
                        Aproveite um horário disponível
                      </p>
                      <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA]">
                        Rafael possui uma janela de 60 minutos às 15h com quatro serviços compatíveis.
                      </p>
                    </div>
                    <div className="py-3.5 space-y-1">
                      <p className="font-bold">
                        <span className="font-mono text-xs text-[#E09210] mr-2">02</span>
                        Atenção ao estoque
                      </p>
                      <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA]">
                        Restam duas unidades da Pomada Matte. Pelo ritmo recente, pode durar cerca de 3 dias.
                      </p>
                    </div>
                    <div className="py-3.5 space-y-1">
                      <p className="font-bold">
                        <span className="font-mono text-xs text-[#16A875] mr-2">03</span>
                        Desempenho da semana
                      </p>
                      <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA]">
                        O valor dos atendimentos concluídos cresceu 18% frente à semana anterior.
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* SECTION 06 — Interactive Plans & Cost-per-Booking Simulator */}
        <PlansSimulatorSection
          onSelectPlan={(plan) => onNavigate(`/auth?mode=register&plan=${plan}`)}
        />

        {/* SECTION 07 — Clean centered FAQ */}
        <section
          id="ajuda"
          className="py-24 sm:py-28 px-5 sm:px-8 border-t border-[#141416]/8 dark:border-white/8"
        >
          <div className="max-w-3xl mx-auto">
            <p className="text-xs font-semibold text-[#6842FF]">Perguntas frequentes</p>
            <h2 className="mt-2 font-display text-3xl sm:text-4xl font-extrabold tracking-tight">
              Dúvidas comuns antes de começar.
            </h2>

            <div className="mt-8 divide-y divide-[#141416]/8 dark:divide-white/8 border-y border-[#141416]/8 dark:border-white/8">
              {FAQS.map((item, idx) => {
                const open = openFaq === idx;
                return (
                  <div key={item.q}>
                    <button
                      type="button"
                      onClick={() => setOpenFaq(open ? null : idx)}
                      aria-expanded={open}
                      className="w-full py-5 flex items-center justify-between gap-4 text-left"
                    >
                      <span className="font-display font-semibold text-base text-[#141416] dark:text-white">
                        {item.q}
                      </span>
                      <ChevronDown
                        className={`h-4 w-4 text-[#5F5F68] shrink-0 transition-transform duration-200 ${
                          open ? 'rotate-180' : ''
                        }`}
                        aria-hidden="true"
                      />
                    </button>
                    {open && (
                      <p className="pb-5 text-sm text-[#5F5F68] dark:text-[#A0A0AA] leading-relaxed pr-6">
                        {item.a}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      </main>

      {/* Quiet institutional footer (preserving previous user cleanup) */}
      <footer className="py-12 px-5 sm:px-8 border-t border-[#141416]/8 dark:border-white/8">
        <div className="max-w-6xl mx-auto flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-2">
            <BrandLogo size="sm" />
            <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA]">
              © {new Date().getFullYear()} IBarbear Tecnologia. Todos os direitos reservados.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs font-medium text-[#5F5F68] dark:text-[#A0A0AA]">
            <button
              type="button"
              onClick={() => setPrivacyOpen(true)}
              className="hover:text-[#141416] dark:hover:text-white transition-colors"
            >
              Política de privacidade
            </button>
            <button
              type="button"
              onClick={() => setCookiesOpen(true)}
              className="hover:text-[#141416] dark:hover:text-white transition-colors"
            >
              Preferências de cookies
            </button>
          </div>
        </div>
      </footer>

      {/* Privacy Policy Modal */}
      <Modal
        open={privacyOpen}
        onClose={() => setPrivacyOpen(false)}
        title="Política de privacidade"
        maxWidth="lg"
      >
        <div className="space-y-4 text-sm text-[#5F5F68] dark:text-[#A0A0AA] leading-relaxed">
          <p>
            A <strong className="text-[#141416] dark:text-white">IBarbear</strong> trata os dados de proprietários, profissionais e clientes finais em conformidade com a Lei Geral de Proteção de Dados (LGPD).
          </p>
          <p>
            <strong className="text-[#141416] dark:text-white">Isolamento multi-tenant:</strong> cada barbearia acessa exclusivamente seus próprios agendamentos, serviços, produtos e registros financeiros.
          </p>
          <p>
            <strong className="text-[#141416] dark:text-white">Agendamento público:</strong> coletamos apenas nome, WhatsApp e e-mail opcional para identificar a reserva e permitir contato direto da barbearia escolhida.
          </p>
          <p>
            <strong className="text-[#141416] dark:text-white">Pagamentos:</strong> dados de cartão nunca passam pelos servidores do IBarbear; todo o processamento ocorre diretamente no ambiente criptografado do Mercado Pago.
          </p>
        </div>
      </Modal>

      {/* Cookie Preferences Modal */}
      <Modal
        open={cookiesOpen}
        onClose={() => setCookiesOpen(false)}
        title="Preferências de cookies"
        maxWidth="sm"
      >
        <div className="space-y-4 text-sm">
          <div className="flex items-start justify-between gap-4 py-2 border-b border-black/8 dark:border-white/8">
            <div>
              <p className="font-semibold">Cookies essenciais</p>
              <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA]">
                Necessários para autenticação segura e proteção contra fraudes.
              </p>
            </div>
            <span className="text-xs font-medium text-[#16A875] shrink-0">Sempre ativo</span>
          </div>
          <label className="flex items-start justify-between gap-4 py-2 cursor-pointer">
            <div>
              <p className="font-semibold">Preferências de interface</p>
              <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA]">
                Lembra sua escolha entre tema claro e escuro.
              </p>
            </div>
            <input
              type="checkbox"
              checked={cookiePrefs.preferences}
              onChange={(e) => setCookiePrefs((p) => ({ ...p, preferences: e.target.checked }))}
              className="mt-1 h-4 w-4 accent-[#6842FF]"
            />
          </label>
          <label className="flex items-start justify-between gap-4 py-2 cursor-pointer">
            <div>
              <p className="font-semibold">Métricas anônimas</p>
              <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA]">
                Ajuda a identificar melhorias de desempenho e navegação.
              </p>
            </div>
            <input
              type="checkbox"
              checked={cookiePrefs.analytics}
              onChange={(e) => setCookiePrefs((p) => ({ ...p, analytics: e.target.checked }))}
              className="mt-1 h-4 w-4 accent-[#6842FF]"
            />
          </label>
          <button
            type="button"
            onClick={saveCookies}
            className="w-full py-2.5 rounded-xl bg-[#6842FF] hover:bg-[#5631F0] text-white text-sm font-semibold transition-colors"
          >
            Salvar preferências
          </button>
        </div>
      </Modal>
    </div>
  );
}
