import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { applyThemeClass, getInitialTheme } from './hooks/useTheme.ts';
import { ErrorBoundary, reportClientError } from './components/ui/ErrorBoundary.tsx';
import App from './App.tsx';
import './index.css';

// Prevent flash of unstyled theme before hydration
applyThemeClass(getInitialTheme());

// Capture unexpected runtime errors and unhandled promise rejections safely
if (typeof window !== 'undefined') {
  window.addEventListener('error', (event) => {
    const msg = event.message || '';
    if (!msg || msg.includes('WebSocket') || msg.includes('ResizeObserver')) return;
    reportClientError({
      message: msg,
      stack: event.error instanceof Error ? event.error.stack : `${event.filename}:${event.lineno}`,
    });
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    const msg = reason instanceof Error ? reason.message : String(reason || '');
    if (!msg || msg.includes('WebSocket') || msg.includes('AbortError')) return;
    reportClientError({
      message: `UnhandledRejection: ${msg}`,
      stack: reason instanceof Error ? reason.stack : '',
    });
  });
}

// Register PWA service worker cleanly (never blocks render)
try {
  registerSW({ immediate: true });
} catch {
  // Ignore registration errors in unsupported contexts
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
);
