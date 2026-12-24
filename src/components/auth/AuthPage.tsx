import { useEffect, useState } from 'react';
import { ArrowLeft, Check, Eye, EyeOff, KeyRound, MailCheck } from 'lucide-react';
import { BrandLogo } from '../ui/BrandLogo.tsx';
import { apiRequest, setMemorySessionToken } from '../../lib/api.ts';
import { signInWithGoogle } from '../../lib/firebase.ts';
import { evaluatePasswordStrength } from '../../utils/scheduling.ts';
import type { WorkspacePayload } from '../../types/index.ts';

type AuthMode = 'login' | 'register' | 'forgot' | 'verify' | 'reset' | 'confirm-email';

interface AuthPageProps {
  initialMode?: 'login' | 'register' | 'reset' | 'confirm-email';
  initialToken?: string;
  onAuthenticated: (workspace: WorkspacePayload) => void;
  onStartDemo: () => Promise<void>;
  onNavigate: (to: string) => void;
}

export function AuthPage({
  initialMode = 'login',
  initialToken = '',
  onAuthenticated,
  onStartDemo,
  onNavigate,
}: AuthPageProps) {
  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [name, setName] = useState('');
  const [barbershopName, setBarbershopName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [resetToken, setResetToken] = useState(initialToken);
  const [showPassword, setShowPassword] = useState(false);
  const [verifyCode, setVerifyCode] = useState('');
  const [pendingWorkspace, setPendingWorkspace] = useState<WorkspacePayload | null>(null);

  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  useEffect(() => {
    setMode(initialMode);
    if (initialToken) setResetToken(initialToken);
  }, [initialMode, initialToken]);

  useEffect(() => {
    if (mode !== 'confirm-email' || !resetToken) return;
    let active = true;
    setLoading(true);
    setError(null);
    apiRequest<{ ok: boolean; email?: string }>('/api/auth/confirm-email-change', {
      method: 'POST',
      body: JSON.stringify({ token: resetToken }),
    })
      .then((res) => {
        if (!active) return;
        setInfo(
          `E-mail atualizado para ${res.email || 'o novo endereço'} com sucesso. Entre novamente para continuar.`,
        );
        setMode('login');
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Link de confirmação inválido ou expirado.');
        setMode('login');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [mode, resetToken]);

  const strength = evaluatePasswordStrength(password);

  const handleGoogle = async () => {
    setError(null);
    setGoogleLoading(true);
    try {
      await signInWithGoogle();
      setMemorySessionToken(null);
      const data = await apiRequest<{ workspace: WorkspacePayload }>('/api/auth/firebase-sync', {
        method: 'POST',
        requireAuth: true,
      });
      onAuthenticated(data.workspace);
    } catch (err) {
      const msg =
        err instanceof Error && err.message.includes('popup-closed-by-user')
          ? 'Login com Google cancelado.'
          : err instanceof Error
            ? err.message
            : 'Não foi possível entrar com o Google.';
      setError(msg);
    } finally {
      setGoogleLoading(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const data = await apiRequest<{ token: string; workspace: WorkspacePayload }>(
        '/api/auth/login',
        {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        },
      );
      setMemorySessionToken(data.token);
      onAuthenticated(data.workspace);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'E-mail ou senha inválidos.');
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!strength.valid) {
      setError('A senha deve cumprir todos os requisitos mínimos abaixo.');
      return;
    }
    setLoading(true);
    try {
      const data = await apiRequest<{
        token: string;
        workspace: WorkspacePayload;
        verificationSent?: boolean;
      }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({ name, barbershopName, email, password }),
      });
      setMemorySessionToken(data.token);
      setPendingWorkspace(data.workspace);
      setInfo('Enviamos o código de confirmação para seu e-mail.');
      setMode('verify');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível concluir o cadastro.');
    } finally {
      setLoading(false);
    }
  };

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await apiRequest('/api/auth/verify-email', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ code: verifyCode }),
      });
      if (pendingWorkspace) {
        onAuthenticated({
          ...pendingWorkspace,
          user: { ...pendingWorkspace.user, emailVerified: true },
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Código inválido.');
    } finally {
      setLoading(false);
    }
  };

  const handleResend = async () => {
    setError(null);
    try {
      const res = await apiRequest<{ message?: string }>('/api/auth/resend-verification', {
        method: 'POST',
        requireAuth: true,
      });
      setInfo(res.message || 'Solicitamos o envio de um novo código para seu e-mail.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível reenviar.');
    }
  };

  const handleForgot = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setLoading(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      setInfo(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao solicitar recuperação.');
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    if (!resetToken.trim()) {
      setError('Token de recuperação ausente ou inválido.');
      return;
    }
    if (!strength.valid) {
      setError('A nova senha deve cumprir todos os requisitos mínimos.');
      return;
    }
    if (password !== confirmPassword) {
      setError('As senhas informadas não conferem.');
      return;
    }
    setLoading(true);
    try {
      await apiRequest('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ token: resetToken.trim(), password }),
      });
      setPassword('');
      setConfirmPassword('');
      setMode('login');
      setInfo('Senha redefinida com sucesso. Todas as sessões anteriores foram encerradas. Faça login novamente.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Link de recuperação inválido ou expirado.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-dvh grid grid-cols-1 lg:grid-cols-12 bg-[#F5F6F8] dark:bg-[#0D0E14]">
      {/* Left editorial panel */}
      <div className="hidden lg:flex lg:col-span-5 flex-col justify-between p-12 bg-[#171821] text-white relative overflow-hidden">
        <div className="relative z-10">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              onNavigate('/');
            }}
            className="inline-flex items-center gap-2.5"
          >
            <BrandLogo size="md" showWordmark={false} />
            <span className="font-display text-lg font-bold tracking-tight text-white">IBarbear</span>
          </a>
        </div>

        <div className="relative z-10 space-y-6 max-w-sm">
          <h1 className="font-display text-3xl font-bold leading-tight text-balance">
            Menos tempo respondendo mensagens. Mais foco em cada cliente.
          </h1>
          <p className="text-sm text-white/70 leading-relaxed">
            Configure sua barbearia em poucos minutos com horários, equipe, serviços e página própria pronta para receber reservas online.
          </p>
          <div className="pt-4 border-t border-white/10 space-y-2.5 text-xs text-white/75">
            <p>14 dias gratuitos para configurar e testar</p>
            <p>Ambiente isolado exclusivo para seu negócio</p>
            <p>Acesso via navegador ou aplicativo PWA</p>
          </div>
        </div>

        <p className="relative z-10 text-xs text-white/45">
          IBarbear Tecnologia · Gestão para barbearias
        </p>

        {/* Subtle geometric accent */}
        <svg
          aria-hidden="true"
          viewBox="0 0 400 400"
          className="absolute -bottom-24 -right-24 w-96 h-96 opacity-15 pointer-events-none"
        >
          <circle cx="200" cy="200" r="180" stroke="#A99BFF" strokeWidth="1" fill="none" />
          <circle cx="200" cy="200" r="120" stroke="#5B45F6" strokeWidth="1" fill="none" />
          <line x1="60" y1="340" x2="340" y2="60" stroke="#A99BFF" strokeWidth="1" />
        </svg>
      </div>

      {/* Right form panel */}
      <div className="lg:col-span-7 flex flex-col justify-between p-6 sm:p-10">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => onNavigate('/')}
            className="inline-flex items-center gap-2 text-sm font-medium text-[#646675] hover:text-[#171821] dark:text-[#9C9FB0] dark:hover:text-white transition-colors"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Voltar ao início
          </button>
          <div className="lg:hidden">
            <BrandLogo size="sm" />
          </div>
        </div>

        <div className="w-full max-w-md mx-auto my-auto py-10">
          {mode === 'verify' ? (
            <div className="space-y-6">
              <div className="h-12 w-12 rounded-2xl bg-[#5B45F6]/10 text-[#5B45F6] dark:text-[#A99BFF] inline-flex items-center justify-center">
                <MailCheck className="h-6 w-6" aria-hidden="true" />
              </div>
              <div>
                <h2 className="font-display text-2xl font-bold">Verifique seu e-mail</h2>
                <p className="mt-1.5 text-sm text-[#646675] dark:text-[#9C9FB0]">
                  Digite o código de 6 caracteres enviado para{' '}
                  <strong className="text-[#171821] dark:text-white">{email}</strong>.
                </p>
              </div>
              <form onSubmit={handleVerify} className="space-y-4">
                <div>
                  <label htmlFor="verify-code" className="block text-xs font-medium mb-1.5">
                    Código de verificação
                  </label>
                  <input
                    id="verify-code"
                    type="text"
                    required
                    maxLength={12}
                    value={verifyCode}
                    onChange={(e) => setVerifyCode(e.target.value.toUpperCase())}
                    placeholder="EX.: A1B2C3"
                    className="korte-input w-full rounded-xl px-4 py-3 text-base font-mono tracking-widest uppercase"
                  />
                </div>
                {error && <p className="text-xs font-medium text-[#E5484D]">{error}</p>}
                {info && <p className="text-xs font-medium text-[#16A875]">{info}</p>}
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-3 rounded-xl bg-[#5B45F6] hover:bg-[#4A34E3] text-white text-sm font-semibold transition-colors disabled:opacity-60"
                >
                  {loading ? 'Verificando...' : 'Confirmar e continuar'}
                </button>
              </form>
              <div className="flex items-center justify-between text-xs text-[#646675] dark:text-[#9C9FB0]">
                <button type="button" onClick={handleResend} className="hover:underline">
                  Reenviar código
                </button>
                {pendingWorkspace && (
                  <button
                    type="button"
                    onClick={() => onAuthenticated(pendingWorkspace)}
                    className="hover:underline"
                  >
                    Verificar depois
                  </button>
                )}
              </div>
            </div>
          ) : mode === 'reset' ? (
            <div className="space-y-6">
              <div className="h-12 w-12 rounded-2xl bg-[#5B45F6]/10 text-[#5B45F6] dark:text-[#A99BFF] inline-flex items-center justify-center">
                <KeyRound className="h-6 w-6" aria-hidden="true" />
              </div>
              <div>
                <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight">
                  Definir nova senha
                </h2>
                <p className="mt-1.5 text-sm text-[#646675] dark:text-[#9C9FB0]">
                  Escolha uma senha forte. Ao confirmar, todas as sessões anteriores serão revogadas.
                </p>
              </div>
              <form onSubmit={handleResetPassword} className="space-y-4">
                <div>
                  <label htmlFor="reset-password" className="block text-xs font-medium mb-1.5">
                    Nova senha
                  </label>
                  <div className="relative">
                    <input
                      id="reset-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      autoComplete="new-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Mínimo 8 caracteres"
                      className="korte-input w-full rounded-xl pl-3.5 pr-11 py-2.5 text-sm"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 h-8 w-8 inline-flex items-center justify-center rounded-lg text-[#646675] hover:text-[#171821] dark:text-[#9C9FB0] dark:hover:text-white"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                  {password.length > 0 && (
                    <div className="mt-2.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-[#646675] dark:text-[#9C9FB0]">
                      <span className={strength.checks.length ? 'text-[#11845B] dark:text-[#34D399]' : ''}>
                        {strength.checks.length && <Check className="inline h-3 w-3 mr-0.5" />}
                        8+ caracteres
                      </span>
                      <span className={strength.checks.upper ? 'text-[#11845B] dark:text-[#34D399]' : ''}>
                        {strength.checks.upper && <Check className="inline h-3 w-3 mr-0.5" />}
                        Maiúscula
                      </span>
                      <span className={strength.checks.lower ? 'text-[#11845B] dark:text-[#34D399]' : ''}>
                        {strength.checks.lower && <Check className="inline h-3 w-3 mr-0.5" />}
                        Minúscula
                      </span>
                      <span className={strength.checks.number ? 'text-[#11845B] dark:text-[#34D399]' : ''}>
                        {strength.checks.number && <Check className="inline h-3 w-3 mr-0.5" />}
                        Número
                      </span>
                    </div>
                  )}
                </div>
                <div>
                  <label htmlFor="reset-confirm" className="block text-xs font-medium mb-1.5">
                    Confirmar nova senha
                  </label>
                  <input
                    id="reset-confirm"
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Repita a nova senha"
                    className="korte-input w-full rounded-xl px-3.5 py-2.5 text-sm"
                  />
                </div>
                {error && (
                  <p role="alert" className="text-xs font-medium text-[#C9363B] dark:text-[#F87171]">
                    {error}
                  </p>
                )}
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-3 rounded-xl bg-[#5B45F6] hover:bg-[#4A34E3] text-white text-sm font-semibold transition-colors disabled:opacity-60"
                >
                  {loading ? 'Atualizando...' : 'Salvar nova senha'}
                </button>
              </form>
              <p className="text-center text-xs text-[#646675]">
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError(null);
                  }}
                  className="font-semibold text-[#5B45F6] dark:text-[#A99BFF] hover:underline"
                >
                  Voltar ao login
                </button>
              </p>
            </div>
          ) : (
            <div className="space-y-6">
              <div>
                <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight">
                  {mode === 'login'
                    ? 'Entrar na sua conta'
                    : mode === 'register'
                      ? 'Criar conta da barbearia'
                      : 'Recuperar senha'}
                </h2>
                <p className="mt-1.5 text-sm text-[#646675] dark:text-[#9C9FB0]">
                  {mode === 'login'
                    ? 'Acesse sua agenda, equipe e resultados.'
                    : mode === 'register'
                      ? 'Comece com 14 dias gratuitos e publique sua página hoje.'
                      : 'Informe seu e-mail cadastrado para solicitar a redefinição.'}
                </p>
              </div>

              {mode !== 'forgot' && (
                <>
                  <button
                    type="button"
                    onClick={handleGoogle}
                    disabled={googleLoading}
                    className="w-full py-3 px-4 rounded-xl bg-white dark:bg-[#14161F] border border-black/12 dark:border-white/15 hover:bg-[#ECEEF2] dark:hover:bg-[#1B1E2A] text-sm font-semibold inline-flex items-center justify-center gap-3 transition-colors disabled:opacity-60"
                  >
                    <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                      <path
                        fill="#4285F4"
                        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"
                      />
                      <path
                        fill="#34A853"
                        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14z"
                      />
                      <path
                        fill="#EA4335"
                        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96z"
                      />
                    </svg>
                    {googleLoading ? 'Conectando...' : 'Continuar com Google'}
                  </button>

                  <div className="flex items-center gap-3 text-xs text-[#646675] dark:text-[#9C9FB0]">
                    <span className="flex-1 h-px bg-black/8 dark:bg-white/8" />
                    <span>ou com e-mail e senha</span>
                    <span className="flex-1 h-px bg-black/8 dark:bg-white/8" />
                  </div>
                </>
              )}

              <form
                onSubmit={
                  mode === 'login'
                    ? handleLogin
                    : mode === 'register'
                      ? handleRegister
                      : handleForgot
                }
                className="space-y-4"
              >
                {mode === 'register' && (
                  <>
                    <div>
                      <label htmlFor="auth-name" className="block text-xs font-medium mb-1.5">
                        Seu nome completo
                      </label>
                      <input
                        id="auth-name"
                        type="text"
                        required
                        autoComplete="name"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="Ex.: Lucas Andrade"
                        className="korte-input w-full rounded-xl px-3.5 py-2.5 text-sm"
                      />
                    </div>
                    <div>
                      <label htmlFor="auth-shop" className="block text-xs font-medium mb-1.5">
                        Nome da barbearia
                      </label>
                      <input
                        id="auth-shop"
                        type="text"
                        value={barbershopName}
                        onChange={(e) => setBarbershopName(e.target.value)}
                        placeholder="Ex.: Barbearia Central"
                        className="korte-input w-full rounded-xl px-3.5 py-2.5 text-sm"
                      />
                    </div>
                  </>
                )}

                <div>
                  <label htmlFor="auth-email" className="block text-xs font-medium mb-1.5">
                    E-mail
                  </label>
                  <input
                    id="auth-email"
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="voce@barbearia.com"
                    className="korte-input w-full rounded-xl px-3.5 py-2.5 text-sm"
                  />
                </div>

                {mode !== 'forgot' && (
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label htmlFor="auth-password" className="text-xs font-medium">
                        Senha
                      </label>
                      {mode === 'login' && (
                        <button
                          type="button"
                          onClick={() => {
                            setMode('forgot');
                            setError(null);
                            setInfo(null);
                          }}
                          className="text-xs font-medium text-[#5B45F6] dark:text-[#A99BFF] hover:underline"
                        >
                          Esqueci minha senha
                        </button>
                      )}
                    </div>
                    <div className="relative">
                      <input
                        id="auth-password"
                        type={showPassword ? 'text' : 'password'}
                        required
                        autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder={mode === 'register' ? 'Mínimo 8 caracteres' : 'Sua senha'}
                        className="korte-input w-full rounded-xl pl-3.5 pr-11 py-2.5 text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 h-8 w-8 inline-flex items-center justify-center rounded-lg text-[#646675] hover:text-[#171821] dark:text-[#9C9FB0] dark:hover:text-white"
                      >
                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>

                    {mode === 'register' && password.length > 0 && (
                      <div className="mt-3 space-y-2">
                        <div className="grid grid-cols-4 gap-1.5">
                          {[0, 1, 2, 3].map((i) => (
                            <span
                              key={i}
                              className={`h-1 rounded-full transition-colors ${
                                i < strength.score
                                  ? strength.score <= 2
                                    ? 'bg-[#F5A524]'
                                    : 'bg-[#16A875]'
                                  : 'bg-black/10 dark:bg-white/10'
                              }`}
                            />
                          ))}
                        </div>
                        <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-[#646675] dark:text-[#9C9FB0]">
                          <span className={strength.checks.length ? 'text-[#11845B] dark:text-[#34D399]' : ''}>
                            {strength.checks.length && <Check className="inline h-3 w-3 mr-0.5" />}
                            8+ caracteres
                          </span>
                          <span className={strength.checks.upper ? 'text-[#11845B] dark:text-[#34D399]' : ''}>
                            {strength.checks.upper && <Check className="inline h-3 w-3 mr-0.5" />}
                            Maiúscula
                          </span>
                          <span className={strength.checks.lower ? 'text-[#11845B] dark:text-[#34D399]' : ''}>
                            {strength.checks.lower && <Check className="inline h-3 w-3 mr-0.5" />}
                            Minúscula
                          </span>
                          <span className={strength.checks.number ? 'text-[#11845B] dark:text-[#34D399]' : ''}>
                            {strength.checks.number && <Check className="inline h-3 w-3 mr-0.5" />}
                            Número
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {error && (
                  <p role="alert" className="text-xs font-medium text-[#C9363B] dark:text-[#F87171]">
                    {error}
                  </p>
                )}
                {info && (
                  <p role="status" className="text-xs font-medium text-[#11845B] dark:text-[#34D399]">
                    {info}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-3 rounded-xl bg-[#5B45F6] hover:bg-[#4A34E3] text-white text-sm font-semibold transition-colors disabled:opacity-60"
                >
                  {loading
                    ? 'Aguarde...'
                    : mode === 'login'
                      ? 'Entrar'
                      : mode === 'register'
                        ? 'Criar minha conta'
                        : 'Enviar instruções'}
                </button>
              </form>

              <div className="text-center text-sm text-[#646675] dark:text-[#9C9FB0] space-y-2">
                {mode === 'login' ? (
                  <p>
                    Ainda não tem conta?{' '}
                    <button
                      type="button"
                      onClick={() => {
                        setMode('register');
                        setError(null);
                        setInfo(null);
                      }}
                      className="font-semibold text-[#5B45F6] dark:text-[#A99BFF] hover:underline"
                    >
                      Criar conta grátis
                    </button>
                  </p>
                ) : (
                  <p>
                    Já possui cadastro?{' '}
                    <button
                      type="button"
                      onClick={() => {
                        setMode('login');
                        setError(null);
                        setInfo(null);
                      }}
                      className="font-semibold text-[#5B45F6] dark:text-[#A99BFF] hover:underline"
                    >
                      Fazer login
                    </button>
                  </p>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="text-center">
          <button
            type="button"
            onClick={() => void onStartDemo()}
            className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0] hover:text-[#171821] dark:hover:text-white transition-colors"
          >
            Quer conhecer antes de cadastrar? Abrir demonstração interativa
          </button>
        </div>
      </div>
    </div>
  );
}
