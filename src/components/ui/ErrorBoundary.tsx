import { Component, type ErrorInfo, type ReactNode } from 'react';
import { RefreshCw, Home, AlertTriangle } from 'lucide-react';
import { BrandLogo } from './BrandLogo.tsx';

interface ErrorBoundaryProps {
  children: ReactNode;
  fallbackTitle?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export function reportClientError(payload: {
  message: string;
  stack?: string;
  route?: string;
  severity?: 'warn' | 'error' | 'critical';
}) {
  try {
    const body = JSON.stringify({
      message: String(payload.message || 'Erro desconhecido').slice(0, 500),
      stack: String(payload.stack || '').slice(0, 2000),
      route: String(payload.route || (typeof window !== 'undefined' ? window.location.pathname : '')).slice(0, 200),
      severity: payload.severity || 'error',
    });
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([body], { type: 'application/json' });
      navigator.sendBeacon('/api/diagnostics/client-error', blob);
    } else {
      void fetch('/api/diagnostics/client-error', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'KorteSPA',
        },
        body,
        keepalive: true,
      }).catch(() => {
        // Never break user flow on diagnostic logging failure
      });
    }
  } catch {
    // Silent fallback
  }
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, errorMessage: '' };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Ocorreu uma falha inesperada na interface.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    reportClientError({
      message: error?.message || 'Erro de renderização',
      stack: `${error?.stack || ''}\n${info?.componentStack || ''}`,
      severity: 'critical',
    });
  }

  handleReload = () => {
    this.setState({ hasError: false, errorMessage: '' });
    if (typeof window !== 'undefined') window.location.reload();
  };

  handleGoHome = () => {
    this.setState({ hasError: false, errorMessage: '' });
    if (typeof window !== 'undefined') {
      window.history.pushState({}, '', '/');
      window.dispatchEvent(new PopStateEvent('popstate'));
      window.location.reload();
    }
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="min-h-screen flex items-center justify-center p-6 bg-[var(--korte-bg)] text-[var(--korte-text)]">
        <div className="w-full max-w-md rounded-3xl border border-[var(--korte-border)] bg-[var(--korte-surface)] p-8 text-center shadow-[0_24px_60px_-30px_rgba(20,20,22,0.18)]">
          <div className="mx-auto mb-5 flex justify-center">
            <BrandLogo size="md" showWordmark={false} />
          </div>
          <div className="mx-auto mb-4 flex h-11 w-11 items-center justify-center rounded-2xl bg-[#E5484D]/10 text-[#E5484D]">
            <AlertTriangle className="h-5 w-5" strokeWidth={1.75} />
          </div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">
            {this.props.fallbackTitle || 'Algo saiu do esperado'}
          </h1>
          <p className="mt-2.5 text-sm leading-relaxed text-[var(--korte-muted)]">
            A tela encontrou uma instabilidade temporária. Seus dados continuam seguros — tente
            recarregar a página para continuar.
          </p>
          <div className="mt-6 flex flex-col sm:flex-row gap-2.5 justify-center">
            <button
              type="button"
              onClick={this.handleReload}
              className="inline-flex items-center justify-center gap-2 rounded-full bg-[#141416] px-5 py-2.5 text-sm font-medium text-white transition hover:bg-[#6842FF] dark:bg-white dark:text-[#141416] dark:hover:bg-[#6842FF] dark:hover:text-white cursor-pointer"
            >
              <RefreshCw className="h-4 w-4" />
              Recarregar página
            </button>
            <button
              type="button"
              onClick={this.handleGoHome}
              className="inline-flex items-center justify-center gap-2 rounded-full border border-[var(--korte-border)] px-5 py-2.5 text-sm font-medium text-[var(--korte-text)] transition hover:bg-[var(--korte-surface-2)] cursor-pointer"
            >
              <Home className="h-4 w-4" />
              Ir para o início
            </button>
          </div>
        </div>
      </div>
    );
  }
}
