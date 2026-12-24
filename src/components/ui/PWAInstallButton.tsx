import { useState } from 'react';
import { Download, Share, WifiOff } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../../hooks/usePWAInstall.ts';
import { Modal } from './Modal.tsx';

export function PWAInstallButton({
  className = '',
  alwaysShowHint = false,
}: {
  className?: string;
  alwaysShowHint?: boolean;
}) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-xl border border-black/12 dark:border-white/15 text-[#171821] dark:text-[#F3F4F8] hover:bg-[#ECEEF2] dark:hover:bg-[#1B1E2A] transition-colors whitespace-nowrap shrink-0 ${className}`}
      >
        <Download className="h-3.5 w-3.5" aria-hidden="true" />
        Instalar aplicativo
      </button>
    );
  }

  if (isIOS || alwaysShowHint) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowGuide(true)}
          className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-xl text-[#646675] dark:text-[#9C9FB0] hover:text-[#171821] dark:hover:text-white transition-colors whitespace-nowrap shrink-0 ${className}`}
        >
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          Instalar aplicativo
        </button>
        <Modal
          open={showGuide}
          onClose={() => setShowGuide(false)}
          title="Instalar o IBarbear no seu dispositivo"
          maxWidth="sm"
        >
          <div className="space-y-4 text-sm text-[#646675] dark:text-[#9C9FB0]">
            {isIOS ? (
              <ol className="list-decimal pl-5 space-y-2">
                <li>
                  Toque no botão <strong className="text-[#171821] dark:text-white inline-flex items-center gap-1"><Share className="h-3.5 w-3.5" /> Compartilhar</strong> na barra do Safari.
                </li>
                <li>
                  Role para baixo e escolha <strong className="text-[#171821] dark:text-white">Adicionar à Tela de Início</strong>.
                </li>
                <li>Confirme tocando em <strong className="text-[#171821] dark:text-white">Adicionar</strong>.</li>
              </ol>
            ) : (
              <p>
                No Chrome, Edge ou navegador do celular, abra o menu do navegador e selecione{' '}
                <strong className="text-[#171821] dark:text-white">Instalar aplicativo</strong> ou{' '}
                <strong className="text-[#171821] dark:text-white">Adicionar à tela inicial</strong> para usar o IBarbear em tela cheia como um app nativo.
              </p>
            )}
            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="w-full py-2.5 rounded-xl bg-[#5B45F6] text-white font-semibold hover:bg-[#4A34E3] transition-colors"
            >
              Entendi
            </button>
          </div>
        </Modal>
      </>
    );
  }

  return null;
}

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;
  return (
    <div
      role="status"
      className="fixed bottom-24 md:bottom-5 left-5 z-[60] inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-[#F5A524] text-[#171821] text-xs font-semibold shadow-lg"
    >
      <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
      Sem conexão — exibindo dados em cache
    </div>
  );
}
