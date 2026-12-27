import { useCallback, useEffect, useRef, useState } from 'react';
import { MotionConfig } from 'motion/react';
import { onAuthStateChanged } from 'firebase/auth';
import { auth, firebaseLogOut } from './lib/firebase.ts';
import { apiRequest, setMemorySessionToken, setSuperadminToken, ApiError } from './lib/api.ts';
import { useTheme } from './hooks/useTheme.ts';
import { useRouter } from './hooks/useRouter.ts';
import { ToastContainer, type ToastMessage } from './components/ui/Toast.tsx';
import { OfflineIndicator } from './components/ui/PWAInstallButton.tsx';
import { UnavailableState, WorkspaceSkeleton } from './components/ui/Skeleton.tsx';
import { LandingPage } from './components/landing/LandingPage.tsx';
import { AuthPage } from './components/auth/AuthPage.tsx';
import { OnboardingPage } from './components/onboarding/OnboardingPage.tsx';
import { AdminWorkspace } from './components/admin/AdminWorkspace.tsx';
import { PublicBookingPage } from './components/public/PublicBookingPage.tsx';
import { SuperadminPage } from './components/superadmin/SuperadminPage.tsx';
import type { AdminModule, WorkspacePayload } from './types/index.ts';

const VALID_MODULES: AdminModule[] = [
  'hoje',
  'agenda',
  'clientes',
  'equipe',
  'servicos',
  'produtos',
  'financeiro',
  'espaco',
  'assinatura',
];

function parseModuleParam(value: string | null): AdminModule {
  if (value && VALID_MODULES.includes(value as AdminModule)) {
    return value as AdminModule;
  }
  return 'hoje';
}

export default function App() {
  const { theme, toggleTheme } = useTheme();
  const { route, navigate } = useRouter();

  const [workspace, setWorkspace] = useState<WorkspacePayload | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [workspaceUnavailable, setWorkspaceUnavailable] = useState<string | null>(null);
  const [demoLoading, setDemoLoading] = useState(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const restoredOnce = useRef(false);

  const pushToast = useCallback((tone: 'success' | 'error' | 'info', text: string) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { id, tone, text }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const refreshWorkspace = useCallback(async () => {
    const data = await apiRequest<WorkspacePayload>('/api/workspace', { requireAuth: true });
    setWorkspaceUnavailable(null);
    setWorkspace(data);
  }, []);

  const retryWorkspaceLoad = useCallback(async () => {
    setAuthReady(false);
    setWorkspaceUnavailable(null);
    try {
      const data = await apiRequest<WorkspacePayload>('/api/workspace', { requireAuth: true });
      setWorkspace(data);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 0 || err.status >= 500)) {
        setWorkspaceUnavailable(err.message);
      } else {
        setWorkspace(null);
        navigate('/auth', { replace: true });
      }
    } finally {
      setAuthReady(true);
    }
  }, [navigate]);

  // Restore session on startup: check HttpOnly cookie / in-memory token or Firebase Auth
  useEffect(() => {
    if (restoredOnce.current) return;
    restoredOnce.current = true;
    let mounted = true;

    if (!auth) {
      const currentPath = window.location.pathname.replace(/\/+$/, '') || '/';
      if (currentPath === '/app' || currentPath === '/onboarding') {
        apiRequest<WorkspacePayload>('/api/workspace', { requireAuth: true })
          .then((data) => {
            if (mounted) {
              setWorkspaceUnavailable(null);
              setWorkspace(data);
            }
          })
          .catch((err) => {
            if (mounted && err instanceof ApiError && (err.status === 0 || err.status >= 500)) {
              setWorkspaceUnavailable(err.message);
            }
          })
          .finally(() => {
            if (mounted) setAuthReady(true);
          });
      } else {
        setAuthReady(true);
      }
      return () => {
        mounted = false;
      };
    }

    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      try {
        if (fbUser) {
          const synced = await apiRequest<{ workspace: WorkspacePayload }>(
            '/api/auth/firebase-sync',
            { method: 'POST', requireAuth: true },
          );
          if (mounted) {
            setWorkspaceUnavailable(null);
            setWorkspace(synced.workspace);
          }
        } else {
          const currentPath = window.location.pathname.replace(/\/+$/, '') || '/';
          if (currentPath === '/app' || currentPath === '/onboarding') {
            const data = await apiRequest<WorkspacePayload>('/api/workspace', {
              requireAuth: true,
            });
            if (mounted) {
              setWorkspaceUnavailable(null);
              setWorkspace(data);
            }
          }
        }
      } catch (err) {
        if (mounted && err instanceof ApiError && (err.status === 0 || err.status >= 500)) {
          setWorkspaceUnavailable(err.message);
        }
      } finally {
        if (mounted) setAuthReady(true);
      }
    });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  const handleAuthenticated = useCallback(
    (next: WorkspacePayload) => {
      setWorkspaceUnavailable(null);
      setWorkspace(next);
      if (!next.barbershop.onboardingCompleted && !next.barbershop.isDemo) {
        navigate('/onboarding', { replace: true });
      } else {
        navigate('/app', { replace: true });
      }
    },
    [navigate],
  );

  const handleStartDemo = useCallback(async () => {
    if (demoLoading) return;
    setDemoLoading(true);
    try {
      const res = await apiRequest<{ token: string; workspace: WorkspacePayload }>(
        '/api/auth/demo',
        { method: 'POST' },
      );
      setMemorySessionToken(res.token);
      setWorkspaceUnavailable(null);
      setWorkspace(res.workspace);
      navigate('/app');
    } catch (err) {
      pushToast(
        'error',
        err instanceof ApiError ? err.message : 'Não foi possível abrir a demonstração.',
      );
    } finally {
      setDemoLoading(false);
    }
  }, [demoLoading, navigate, pushToast]);

  const handleLogout = useCallback(async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore logout network error
    }
    try {
      if (auth?.currentUser) await firebaseLogOut();
    } catch {
      // Ignore Firebase sign-out error
    }
    setMemorySessionToken(null);
    setSuperadminToken(null);
    setWorkspaceUnavailable(null);
    setWorkspace(null);
    navigate('/');
    pushToast('info', 'Sessão encerrada.');
  }, [navigate, pushToast]);

  const pathname = route.pathname.replace(/\/+$/, '') || '/';
  const publicMatch = /^\/b\/([^/]+)$/.exec(pathname);

  // Redirect unauthenticated visits to /app or /onboarding once auth check finishes (unless server is temporarily unavailable)
  useEffect(() => {
    if (!authReady || workspaceUnavailable) return;
    if ((pathname === '/app' || pathname === '/onboarding') && !workspace) {
      navigate('/auth', { replace: true });
    }
  }, [authReady, pathname, workspace, workspaceUnavailable, navigate]);

  const renderContent = () => {
    if (publicMatch) {
      const slug = decodeURIComponent(publicMatch[1]);
      return (
        <PublicBookingPage
          slug={slug}
          theme={theme}
          onToggleTheme={toggleTheme}
          onNavigate={navigate}
        />
      );
    }

    if (pathname === '/admin') {
      return (
        <SuperadminPage
          currentUser={workspace?.user ?? null}
          theme={theme}
          onToggleTheme={toggleTheme}
          onNavigate={navigate}
          onToast={pushToast}
        />
      );
    }

    if (pathname === '/auth' || pathname === '/reset-password') {
      if (workspace && pathname !== '/reset-password') {
        if (!workspace.barbershop.onboardingCompleted && !workspace.barbershop.isDemo) {
          return (
            <OnboardingPage
              workspace={workspace}
              onUpdateWorkspace={setWorkspace}
              onFinish={() => navigate('/app', { replace: true })}
              onToast={pushToast}
            />
          );
        }
        return (
          <AdminWorkspace
            workspace={workspace}
            theme={theme}
            onToggleTheme={toggleTheme}
            onRefresh={refreshWorkspace}
            onLogout={handleLogout}
            onNavigate={navigate}
            onToast={pushToast}
          />
        );
      }
      const rawMode = route.params.get('mode');
      const tokenParam = route.params.get('token') || '';
      const initialMode =
        pathname === '/reset-password' || rawMode === 'reset'
          ? 'reset'
          : rawMode === 'confirm-email'
            ? 'confirm-email'
            : rawMode === 'register'
              ? 'register'
              : 'login';
      return (
        <AuthPage
          initialMode={initialMode}
          initialToken={tokenParam}
          onAuthenticated={handleAuthenticated}
          onStartDemo={handleStartDemo}
          onNavigate={navigate}
        />
      );
    }

    if (pathname === '/onboarding' || pathname === '/app') {
      if (workspaceUnavailable) {
        return (
          <UnavailableState
            message={workspaceUnavailable}
            onRetry={retryWorkspaceLoad}
            onHome={() => navigate('/', { replace: true })}
          />
        );
      }
      if (!authReady || !workspace) {
        return <WorkspaceSkeleton />;
      }
      if (pathname === '/onboarding') {
        return (
          <OnboardingPage
            workspace={workspace}
            onUpdateWorkspace={setWorkspace}
            onFinish={() => navigate('/app', { replace: true })}
            onToast={pushToast}
          />
        );
      }
      return (
        <AdminWorkspace
          workspace={workspace}
          initialModule={parseModuleParam(route.params.get('module'))}
          theme={theme}
          onToggleTheme={toggleTheme}
          onRefresh={refreshWorkspace}
          onLogout={handleLogout}
          onNavigate={navigate}
          onToast={pushToast}
        />
      );
    }

    return (
      <LandingPage
        theme={theme}
        onToggleTheme={toggleTheme}
        onNavigate={navigate}
        onStartDemo={handleStartDemo}
        demoLoading={demoLoading}
      />
    );
  };

  return (
    <MotionConfig reducedMotion="user">
      {renderContent()}
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
      <OfflineIndicator />
    </MotionConfig>
  );
}
