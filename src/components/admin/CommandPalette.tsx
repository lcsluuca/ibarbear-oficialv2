import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import {
  Search,
  Sparkles,
  CalendarDays,
  Users,
  Scissors,
  ShoppingBag,
  BarChart3,
  Globe,
  CreditCard,
  Plus,
  Copy,
  ExternalLink,
  Sun,
  Moon,
  ArrowRight,
  UserRound,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { AdminModule, ThemeMode } from '../../types/index.ts';

interface CommandItem {
  id: string;
  group: 'Ações rápidas' | 'Navegação';
  label: string;
  hint?: string;
  icon: ComponentType<{ className?: string }>;
  keywords: string;
  onSelect: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onNavigateModule: (mod: AdminModule) => void;
  onNewAppointment: () => void;
  onCopyPublicLink: () => void;
  onOpenPublicPage: () => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
}

export function CommandPalette({
  open,
  onClose,
  onNavigateModule,
  onNewAppointment,
  onCopyPublicLink,
  onOpenPublicPage,
  theme,
  onToggleTheme,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const items = useMemo<CommandItem[]>(
    () => [
      {
        id: 'new-appt',
        group: 'Ações rápidas',
        label: 'Novo agendamento',
        hint: 'Reservar horário',
        icon: Plus,
        keywords: 'novo agendamento reservar horario cliente',
        onSelect: onNewAppointment,
      },
      {
        id: 'copy-link',
        group: 'Ações rápidas',
        label: 'Copiar link de agendamento',
        hint: 'Área de transferência',
        icon: Copy,
        keywords: 'copiar link compartilhar pagina publica url',
        onSelect: onCopyPublicLink,
      },
      {
        id: 'open-public',
        group: 'Ações rápidas',
        label: 'Abrir página do cliente',
        hint: 'Visualização pública',
        icon: ExternalLink,
        keywords: 'abrir pagina cliente vitrine link',
        onSelect: onOpenPublicPage,
      },
      {
        id: 'toggle-theme',
        group: 'Ações rápidas',
        label: theme === 'dark' ? 'Mudar para tema claro' : 'Mudar para tema escuro',
        icon: theme === 'dark' ? Sun : Moon,
        keywords: 'tema claro escuro aparencia dark light',
        onSelect: onToggleTheme,
      },
      {
        id: 'mod-hoje',
        group: 'Navegação',
        label: 'Hoje',
        hint: 'Painel executivo',
        icon: Sparkles,
        keywords: 'hoje inicio dashboard resumo indicadores',
        onSelect: () => onNavigateModule('hoje'),
      },
      {
        id: 'mod-agenda',
        group: 'Navegação',
        label: 'Agenda',
        hint: 'Dia, semana, mês e linha do tempo',
        icon: CalendarDays,
        keywords: 'agenda calendario horarios atendimentos',
        onSelect: () => onNavigateModule('agenda'),
      },
      {
        id: 'mod-clientes',
        group: 'Navegação',
        label: 'Clientes',
        hint: 'CRM, recorrência, histórico e galeria',
        icon: UserRound,
        keywords: 'clientes crm historico recorrencia aniversariantes whatsapp',
        onSelect: () => onNavigateModule('clientes'),
      },
      {
        id: 'mod-equipe',
        group: 'Navegação',
        label: 'Equipe',
        hint: 'Cadastrar e gerenciar profissionais',
        icon: Users,
        keywords: 'equipe profissionais barbeiros cadastrar comissao',
        onSelect: () => onNavigateModule('equipe'),
      },
      {
        id: 'mod-servicos',
        group: 'Navegação',
        label: 'Serviços',
        hint: 'Criar serviço, preços e durações',
        icon: Scissors,
        keywords: 'servicos cortes barba precos criar catalogo',
        onSelect: () => onNavigateModule('servicos'),
      },
      {
        id: 'mod-produtos',
        group: 'Navegação',
        label: 'Produtos',
        hint: 'Adicionar produto e controlar estoque',
        icon: ShoppingBag,
        keywords: 'produtos estoque pomada adicionar vitrine',
        onSelect: () => onNavigateModule('produtos'),
      },
      {
        id: 'mod-financeiro',
        group: 'Navegação',
        label: 'Financeiro',
        hint: 'Receitas, comissões e relatórios',
        icon: BarChart3,
        keywords: 'financeiro faturamento comissoes relatorios pdf excel',
        onSelect: () => onNavigateModule('financeiro'),
      },
      {
        id: 'mod-espaco',
        group: 'Navegação',
        label: 'Meu espaço',
        hint: 'Identidade, horários e QR Code',
        icon: Globe,
        keywords: 'meu espaco pagina qr code horarios configuracoes',
        onSelect: () => onNavigateModule('espaco'),
      },
      {
        id: 'mod-assinatura',
        group: 'Navegação',
        label: 'Assinatura',
        hint: 'Plano e histórico de cobranças',
        icon: CreditCard,
        keywords: 'assinatura plano pagamento mercado pago mensal anual',
        onSelect: () => onNavigateModule('assinatura'),
      },
    ],
    [
      onNavigateModule,
      onNewAppointment,
      onCopyPublicLink,
      onOpenPublicPage,
      onToggleTheme,
      theme,
    ],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.keywords.includes(q) ||
        (item.hint?.toLowerCase().includes(q) ?? false),
    );
  }, [items, query]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelectedIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((i) => (filtered.length ? (i + 1) % filtered.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
      } else if (e.key === 'Enter' && filtered[selectedIndex]) {
        e.preventDefault();
        const item = filtered[selectedIndex];
        onClose();
        item.onSelect();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, filtered, selectedIndex, onClose]);

  const groups: ('Ações rápidas' | 'Navegação')[] = ['Ações rápidas', 'Navegação'];

  return (
    <AnimatePresence>
      {open && (
        <div
          className="fixed inset-0 z-[65] flex items-start justify-center pt-[14vh] px-4"
          role="dialog"
          aria-modal="true"
          aria-label="Pesquisa rápida de comandos"
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14 }}
            onClick={onClose}
            className="fixed inset-0 bg-[#171821]/45 dark:bg-black/65 backdrop-blur-[2px]"
          />

          <motion.div
            initial={{ opacity: 0, y: -10, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.98 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            className="relative z-10 w-full max-w-lg rounded-2xl bg-white dark:bg-[#14161F] border border-black/10 dark:border-white/12 shadow-2xl overflow-hidden"
          >
            <div className="flex items-center gap-3 px-4 py-3.5 border-b border-black/8 dark:border-white/8">
              <Search className="h-4 w-4 text-[#646675] dark:text-[#9C9FB0] shrink-0" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Ir para módulo ou executar ação..."
                aria-label="Buscar módulo ou ação"
                className="flex-1 bg-transparent text-sm text-[#171821] dark:text-[#F3F4F8] placeholder:text-[#646675] focus:outline-none"
              />
              <kbd className="hidden sm:inline-block px-1.5 py-0.5 text-[10px] font-mono rounded-md bg-[#ECEEF2] dark:bg-[#1B1E2A] text-[#646675] dark:text-[#9C9FB0]">
                ESC
              </kbd>
            </div>

            <div className="max-h-[360px] overflow-y-auto p-2">
              {filtered.length === 0 ? (
                <p className="py-10 text-center text-sm text-[#646675] dark:text-[#9C9FB0]">
                  Nenhum comando encontrado para "{query}".
                </p>
              ) : (
                groups.map((group) => {
                  const groupItems = filtered.filter((i) => i.group === group);
                  if (groupItems.length === 0) return null;
                  return (
                    <div key={group} className="mb-2 last:mb-0">
                      <p className="px-3 py-1.5 text-[11px] font-semibold text-[#646675] dark:text-[#9C9FB0]">
                        {group}
                      </p>
                      {groupItems.map((item) => {
                        const globalIdx = filtered.indexOf(item);
                        const active = globalIdx === selectedIndex;
                        const Icon = item.icon;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onMouseEnter={() => setSelectedIndex(globalIdx)}
                            onClick={() => {
                              onClose();
                              item.onSelect();
                            }}
                            className={`w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl text-left transition-colors ${
                              active
                                ? 'bg-[#5B45F6]/10 text-[#5B45F6] dark:bg-[#5B45F6]/20 dark:text-[#A99BFF]'
                                : 'text-[#171821] dark:text-[#F3F4F8]'
                            }`}
                          >
                            <span className="inline-flex items-center gap-3 min-w-0">
                              <Icon className="h-4 w-4 shrink-0" />
                              <span className="text-sm font-medium truncate">{item.label}</span>
                            </span>
                            <span className="inline-flex items-center gap-2 shrink-0">
                              {item.hint && (
                                <span className="text-xs text-[#646675] dark:text-[#9C9FB0] hidden sm:inline">
                                  {item.hint}
                                </span>
                              )}
                              {active && <ArrowRight className="h-3.5 w-3.5" />}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  );
                })
              )}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
