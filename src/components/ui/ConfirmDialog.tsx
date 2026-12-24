import { Modal } from './Modal.tsx';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  danger?: boolean;
  loading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'Confirmar',
  danger = false,
  loading = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <Modal open={open} onClose={onCancel} title={title} maxWidth="sm">
      <p className="text-sm text-[#646675] dark:text-[#9C9FB0] leading-relaxed">{description}</p>
      <div className="mt-6 flex items-center justify-end gap-3">
        <button
          type="button"
          onClick={onCancel}
          disabled={loading}
          className="px-4 py-2.5 text-sm font-medium rounded-xl text-[#171821] dark:text-[#F3F4F8] hover:bg-[#F5F6F8] dark:hover:bg-[#1B1E2A] transition-colors whitespace-nowrap"
        >
          Cancelar
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={loading}
          className={`px-4 py-2.5 text-sm font-semibold rounded-xl text-white transition-colors whitespace-nowrap disabled:opacity-60 ${
            danger
              ? 'bg-[#E5484D] hover:bg-[#CC393E]'
              : 'bg-[#5B45F6] hover:bg-[#4A34E3]'
          }`}
        >
          {loading ? 'Processando...' : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
