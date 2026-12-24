import { AnimatePresence, motion } from 'motion/react';
import { CheckCircle2, AlertCircle, Info, X } from 'lucide-react';

export interface ToastMessage {
  id: string;
  tone: 'success' | 'error' | 'info';
  text: string;
}

export function ToastContainer({
  toasts,
  onDismiss,
}: {
  toasts: ToastMessage[];
  onDismiss: (id: string) => void;
}) {
  return (
    <div
      className="fixed top-5 right-5 z-[70] flex flex-col gap-2 max-w-sm w-[calc(100vw-2.5rem)] pointer-events-none"
      aria-live="polite"
    >
      <AnimatePresence>
        {toasts.map((t) => (
          <motion.div
            key={t.id}
            initial={{ opacity: 0, y: -12, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.96 }}
            transition={{ duration: 0.18 }}
            className="pointer-events-auto flex items-start gap-3 px-4 py-3 rounded-2xl bg-[#171821] text-white dark:bg-[#232738] border border-white/10 shadow-xl text-sm"
          >
            {t.tone === 'success' && (
              <CheckCircle2 className="h-4 w-4 text-[#16A875] mt-0.5 shrink-0" />
            )}
            {t.tone === 'error' && (
              <AlertCircle className="h-4 w-4 text-[#E5484D] mt-0.5 shrink-0" />
            )}
            {t.tone === 'info' && <Info className="h-4 w-4 text-[#A99BFF] mt-0.5 shrink-0" />}
            <span className="flex-1 leading-snug">{t.text}</span>
            <button
              type="button"
              onClick={() => onDismiss(t.id)}
              aria-label="Fechar aviso"
              className="text-white/60 hover:text-white transition-colors shrink-0"
            >
              <X className="h-4 w-4" />
            </button>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}
