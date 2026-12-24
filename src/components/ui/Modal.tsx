import { useEffect, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  description?: string;
  children: ReactNode;
  maxWidth?: 'sm' | 'md' | 'lg' | 'xl' | '2xl';
  variant?: 'center' | 'drawer';
}

const WIDTHS = {
  sm: 'max-w-sm',
  md: 'max-w-md',
  lg: 'max-w-lg',
  xl: 'max-w-xl',
  '2xl': 'max-w-2xl',
};

export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  maxWidth = 'lg',
  variant = 'center',
}: ModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <div
          className={`fixed inset-0 z-50 flex ${
            variant === 'drawer'
              ? 'items-end md:items-stretch md:justify-end'
              : 'items-end sm:items-center justify-center sm:p-4'
          }`}
          role="dialog"
          aria-modal="true"
          aria-label={title || 'Diálogo'}
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={onClose}
            className="fixed inset-0 bg-[#171821]/45 dark:bg-black/65 backdrop-blur-[2px]"
          />

          {variant === 'drawer' ? (
            <motion.div
              initial={{ x: 0, y: 40, opacity: 0 }}
              animate={{ x: 0, y: 0, opacity: 1 }}
              exit={{ x: 0, y: 40, opacity: 0 }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              className="relative z-10 w-full md:w-[460px] max-h-[92dvh] md:max-h-dvh flex flex-col bg-white dark:bg-[#14161F] rounded-t-3xl md:rounded-none md:border-l border-black/8 dark:border-white/10 shadow-2xl"
            >
              <div className="md:hidden flex justify-center pt-2.5 pb-1">
                <span className="h-1 w-10 rounded-full bg-black/15 dark:bg-white/20" />
              </div>
              {(title || description) && (
                <div className="flex items-start justify-between gap-4 px-6 py-5 border-b border-black/8 dark:border-white/8">
                  <div className="min-w-0">
                    {title && (
                      <h2 className="font-display text-lg font-bold text-[#171821] dark:text-[#F3F4F8] truncate">
                        {title}
                      </h2>
                    )}
                    {description && (
                      <p className="mt-0.5 text-sm text-[#646675] dark:text-[#9C9FB0]">
                        {description}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={onClose}
                    aria-label="Fechar painel"
                    className="h-9 w-9 inline-flex items-center justify-center rounded-xl text-[#646675] hover:text-[#171821] hover:bg-[#F5F6F8] dark:text-[#9C9FB0] dark:hover:text-white dark:hover:bg-[#1B1E2A] transition-colors shrink-0"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              )}
              <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>
            </motion.div>
          ) : (
            <motion.div
              initial={{ opacity: 0, y: 18, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 12, scale: 0.98 }}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
              className={`relative z-10 w-full ${WIDTHS[maxWidth]} max-h-[92dvh] flex flex-col bg-white dark:bg-[#14161F] rounded-t-3xl sm:rounded-2xl border border-black/8 dark:border-white/10 shadow-2xl`}
            >
              {(title || description) && (
                <div className="flex items-start justify-between gap-4 px-6 py-5 border-b border-black/8 dark:border-white/8">
                  <div className="min-w-0">
                    {title && (
                      <h2 className="font-display text-lg font-bold text-[#171821] dark:text-[#F3F4F8]">
                        {title}
                      </h2>
                    )}
                    {description && (
                      <p className="mt-0.5 text-sm text-[#646675] dark:text-[#9C9FB0]">
                        {description}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={onClose}
                    aria-label="Fechar janela"
                    className="h-9 w-9 inline-flex items-center justify-center rounded-xl text-[#646675] hover:text-[#171821] hover:bg-[#F5F6F8] dark:text-[#9C9FB0] dark:hover:text-white dark:hover:bg-[#1B1E2A] transition-colors shrink-0"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              )}
              <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>
            </motion.div>
          )}
        </div>
      )}
    </AnimatePresence>
  );
}
