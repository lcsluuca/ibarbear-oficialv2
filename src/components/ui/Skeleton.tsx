import { BrandLogo } from './BrandLogo.tsx';
import { RefreshCw, WifiOff } from 'lucide-react';

export function SkeletonBlock({ className = '' }: { className?: string }) {
  return (
    <div
      className={`animate-pulse rounded-2xl bg-[var(--korte-surface-2)]/90 ${className}`}
      aria-hidden="true"
    />
  );
}

export function WorkspaceSkeleton() {
  return (
    <div className="min-h-screen bg-[var(--korte-bg)] text-[var(--korte-text)] px-4 sm:px-8 pt-6 pb-28">
      <div className="mx-auto max-w-6xl space-y-8">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <BrandLogo size="md" showWordmark />
          </div>
          <div className="flex items-center gap-2">
            <SkeletonBlock className="h-9 w-28 rounded-full" />
            <SkeletonBlock className="h-9 w-9 rounded-full" />
          </div>
        </div>

        <div className="space-y-3 pt-4">
          <SkeletonBlock className="h-4 w-36" />
          <SkeletonBlock className="h-10 w-80 max-w-full" />
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <SkeletonBlock className="h-28 rounded-3xl" />
          <SkeletonBlock className="h-28 rounded-3xl" />
          <SkeletonBlock className="h-28 rounded-3xl" />
          <SkeletonBlock className="h-28 rounded-3xl" />
        </div>

        <div className="grid gap-6 lg:grid-cols-3">
          <SkeletonBlock className="h-80 rounded-3xl lg:col-span-2" />
          <SkeletonBlock className="h-80 rounded-3xl" />
        </div>
      </div>
    </div>
  );
}

export function PublicPageSkeleton() {
  return (
    <div className="min-h-screen bg-[var(--korte-bg)] text-[var(--korte-text)]">
      <SkeletonBlock className="h-[58vh] min-h-[380px] w-full rounded-none" />
      <div className="mx-auto max-w-6xl px-5 py-10 space-y-8">
        <div className="space-y-3">
          <SkeletonBlock className="h-5 w-32" />
          <SkeletonBlock className="h-9 w-72 max-w-full" />
        </div>
        <div className="grid gap-5 md:grid-cols-3">
          <SkeletonBlock className="h-64 rounded-3xl" />
          <SkeletonBlock className="h-64 rounded-3xl" />
          <SkeletonBlock className="h-64 rounded-3xl" />
        </div>
      </div>
    </div>
  );
}

export function UnavailableState({
  title = 'Não foi possível conectar ao IBarbear',
  message = 'O servidor pode estar reiniciando ou sua conexão oscilou momentaneamente. Nenhum dado foi perdido.',
  onRetry,
  onHome,
}: {
  title?: string;
  message?: string;
  onRetry: () => void;
  onHome?: () => void;
}) {
  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-[var(--korte-bg)] text-[var(--korte-text)]">
      <div className="w-full max-w-md rounded-3xl border border-[var(--korte-border)] bg-[var(--korte-surface)] p-8 text-center shadow-[0_24px_60px_-30px_rgba(20,20,22,0.16)]">
        <div className="mx-auto mb-4 flex justify-center">
          <BrandLogo size="md" showWordmark={false} />
        </div>
        <div className="mx-auto mb-4 flex h-11 w-11 items-center justify-center rounded-2xl bg-[#6842FF]/10 text-[#6842FF]">
          <WifiOff className="h-5 w-5" strokeWidth={1.75} />
        </div>
        <h2 className="font-display text-2xl font-semibold tracking-tight">{title}</h2>
        <p className="mt-2 text-sm leading-relaxed text-[var(--korte-muted)]">{message}</p>
        <div className="mt-6 flex flex-col sm:flex-row gap-2.5 justify-center">
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center justify-center gap-2 rounded-full bg-[#141416] px-5 py-2.5 text-sm font-medium text-white transition hover:bg-[#6842FF] dark:bg-white dark:text-[#141416] dark:hover:bg-[#6842FF] dark:hover:text-white cursor-pointer"
          >
            <RefreshCw className="h-4 w-4" />
            Tentar novamente
          </button>
          {onHome && (
            <button
              type="button"
              onClick={onHome}
              className="inline-flex items-center justify-center rounded-full border border-[var(--korte-border)] px-5 py-2.5 text-sm font-medium text-[var(--korte-text)] transition hover:bg-[var(--korte-surface-2)] cursor-pointer"
            >
              Voltar ao início
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
