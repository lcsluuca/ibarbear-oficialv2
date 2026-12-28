/**
 * Exclusive Pre-Launch & Private Homologation Page for iBarbear Studio (APP_ENV=homologation).
 *
 * Visual identity matches iBarbear's Porcelain / Graphite / Electric Violet (#6842FF) /
 * Lime Pulse (#B8F36B) design system with official BrandMark monogram, Plus Jakarta Sans &
 * Manrope typography, discrete animations, and locally served barbershop photography.
 *
 * Security guarantees:
 * - Zero secrets, passwords, or app bundles are referenced or served.
 * - Search engine indexing is disabled (`noindex, nofollow, noarchive`).
 * - Clears any stale PWA Service Worker / CacheStorage while unauthenticated.
 */
export function renderPrelaunchHtml(options?: { passwordConfigured?: boolean }): string {
  const passwordConfigured = options?.passwordConfigured ?? true;
  return `<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <meta name="robots" content="noindex, nofollow, noarchive" />
    <meta name="googlebot" content="noindex, nofollow, noarchive" />
    <title>IBarbear — Em breve</title>
    <meta name="description" content="Estamos preparando uma nova experiência para administrar sua barbearia." />
    <meta name="theme-color" content="#6842FF" />
    <link rel="icon" type="image/svg+xml" href="/icon.svg" />
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link
      href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600&family=Manrope:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@600;700;800&display=swap"
      rel="stylesheet"
    />
    <style>
      :root {
        color-scheme: light;
        --bg: #FAFAF8;
        --surface: #FFFFFF;
        --ink: #141416;
        --muted: #5F5F68;
        --brand: #6842FF;
        --brand-hover: #5631F0;
        --brand-soft: #EAE5FF;
        --lime: #B8F36B;
        --border: rgba(20, 20, 22, 0.09);
        --border-strong: rgba(20, 20, 22, 0.16);
        --shadow: 0 24px 64px -24px rgba(20, 20, 22, 0.22), 0 4px 14px -4px rgba(20, 20, 22, 0.06);
        --grid-line: rgba(104, 66, 255, 0.045);
      }

      @media (prefers-color-scheme: dark) {
        :root {
          color-scheme: dark;
          --bg: #0E0E11;
          --surface: #141416;
          --ink: #F5F5F7;
          --muted: #A0A0AA;
          --brand: #7C5BFF;
          --brand-hover: #6842FF;
          --brand-soft: rgba(234, 229, 255, 0.12);
          --lime: #B8F36B;
          --border: rgba(255, 255, 255, 0.09);
          --border-strong: rgba(255, 255, 255, 0.16);
          --shadow: 0 28px 72px -22px rgba(0, 0, 0, 0.72), 0 2px 10px rgba(0, 0, 0, 0.35);
          --grid-line: rgba(234, 229, 255, 0.035);
        }
      }

      * {
        box-sizing: border-box;
      }

      html,
      body {
        margin: 0;
        padding: 0;
        min-height: 100dvh;
        background-color: var(--bg);
        color: var(--ink);
        font-family: "Manrope", ui-sans-serif, system-ui, sans-serif;
        -webkit-font-smoothing: antialiased;
        overflow-x: clip;
      }

      .blade-bg {
        background-image: linear-gradient(
          115deg,
          transparent 49.5%,
          var(--grid-line) 49.5%,
          var(--grid-line) 50.5%,
          transparent 50.5%
        );
        background-size: 96px 96px;
      }

      .page-shell {
        min-height: 100dvh;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        position: relative;
      }

      .ambient-glow {
        position: fixed;
        inset: 0;
        pointer-events: none;
        overflow: hidden;
        z-index: 0;
      }

      .ambient-glow::before {
        content: "";
        position: absolute;
        top: -18%;
        right: -10%;
        width: 540px;
        height: 540px;
        border-radius: 9999px;
        background: radial-gradient(circle, rgba(104, 66, 255, 0.14), transparent 68%);
        filter: blur(24px);
      }

      .ambient-glow::after {
        content: "";
        position: absolute;
        bottom: -22%;
        left: -12%;
        width: 480px;
        height: 480px;
        border-radius: 9999px;
        background: radial-gradient(circle, rgba(184, 243, 107, 0.12), transparent 68%);
        filter: blur(28px);
      }

      .container {
        width: 100%;
        max-width: 1180px;
        margin: 0 auto;
        padding: 0 24px;
        position: relative;
        z-index: 1;
      }

      header.topbar {
        padding: 24px 0 12px;
      }

      .topbar-inner {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
      }

      .brand {
        display: inline-flex;
        align-items: center;
        gap: 10px;
        text-decoration: none;
        color: var(--ink);
      }

      .brand-wordmark {
        font-family: "Plus Jakarta Sans", "Manrope", sans-serif;
        font-weight: 800;
        font-size: 20px;
        letter-spacing: -0.035em;
      }

      .btn-restricted {
        appearance: none;
        background: transparent;
        border: 1px solid var(--border-strong);
        color: var(--muted);
        border-radius: 9999px;
        padding: 8px 15px;
        font-family: "Manrope", sans-serif;
        font-size: 12px;
        font-weight: 600;
        letter-spacing: 0.01em;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 7px;
        transition: color 180ms ease, border-color 180ms ease, background-color 180ms ease, transform 180ms ease;
      }

      .btn-restricted:hover,
      .btn-restricted:focus-visible {
        color: var(--ink);
        border-color: var(--brand);
        background-color: var(--surface);
        outline: none;
      }

      .btn-restricted:active {
        transform: scale(0.98);
      }

      main.hero {
        flex: 1;
        display: flex;
        align-items: center;
        padding: 28px 0 44px;
      }

      .hero-grid {
        display: grid;
        grid-template-columns: 1fr;
        gap: 36px;
        align-items: center;
      }

      @media (min-width: 920px) {
        .hero-grid {
          grid-template-columns: 1.08fr 0.92fr;
          gap: 56px;
        }
      }

      .soon-indicator {
        display: inline-flex;
        align-items: center;
        gap: 9px;
        padding: 6px 13px;
        border-radius: 9999px;
        border: 1px solid var(--border);
        background-color: var(--surface);
        font-family: "JetBrains Mono", monospace;
        font-size: 11px;
        font-weight: 600;
        letter-spacing: 0.14em;
        text-transform: uppercase;
        color: var(--brand);
        margin-bottom: 22px;
        animation: fadeUp 0.65s cubic-bezier(0.16, 1, 0.3, 1) both;
      }

      .soon-dot {
        width: 7px;
        height: 7px;
        border-radius: 9999px;
        background-color: var(--lime);
        box-shadow: 0 0 0 4px rgba(184, 243, 107, 0.28);
        animation: pulseDot 2.6s ease-in-out infinite;
      }

      h1.hero-title {
        font-family: "Plus Jakarta Sans", "Manrope", sans-serif;
        font-weight: 800;
        font-size: clamp(2.25rem, 4.7vw, 3.85rem);
        line-height: 1.04;
        letter-spacing: -0.04em;
        margin: 0 0 20px;
        color: var(--ink);
        animation: fadeUp 0.72s cubic-bezier(0.16, 1, 0.3, 1) 0.06s both;
      }

      .title-accent {
        position: relative;
        display: inline-block;
        color: var(--brand);
      }

      .title-accent::after {
        content: "";
        position: absolute;
        left: 0;
        right: 0;
        bottom: -4px;
        height: 5px;
        border-radius: 9999px;
        background: rgba(184, 243, 107, 0.9);
        transform-origin: left center;
        animation: underlineGrow 0.85s cubic-bezier(0.16, 1, 0.3, 1) 0.3s both;
      }

      p.hero-subtitle {
        font-size: clamp(1rem, 1.55vw, 1.18rem);
        line-height: 1.65;
        color: var(--muted);
        margin: 0 0 28px;
        max-width: 34rem;
        animation: fadeUp 0.75s cubic-bezier(0.16, 1, 0.3, 1) 0.14s both;
      }

      .hero-meta {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 14px;
        animation: fadeUp 0.78s cubic-bezier(0.16, 1, 0.3, 1) 0.2s both;
      }

      .domain-tag {
        font-family: "JetBrains Mono", monospace;
        font-size: 12px;
        color: var(--muted);
        letter-spacing: 0.02em;
      }

      .photo-frame {
        position: relative;
        border-radius: 28px;
        overflow: hidden;
        border: 1px solid var(--border);
        background-color: var(--surface);
        box-shadow: var(--shadow);
        animation: fadeScale 0.85s cubic-bezier(0.16, 1, 0.3, 1) 0.12s both;
      }

      .photo-frame::after {
        content: "";
        position: absolute;
        inset: 0;
        background: linear-gradient(180deg, rgba(20, 20, 22, 0.02) 45%, rgba(20, 20, 22, 0.38) 100%);
        pointer-events: none;
      }

      .photo-img {
        display: block;
        width: 100%;
        aspect-ratio: 4 / 5;
        max-height: 540px;
        object-fit: cover;
        object-position: center top;
        transition: transform 0.9s cubic-bezier(0.16, 1, 0.3, 1);
      }

      .photo-frame:hover .photo-img {
        transform: scale(1.025);
      }

      .photo-caption {
        position: absolute;
        left: 20px;
        right: 20px;
        bottom: 18px;
        z-index: 2;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        color: #FFFFFF;
        font-size: 12px;
        font-weight: 600;
      }

      .photo-pill {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        padding: 7px 12px;
        border-radius: 9999px;
        background: rgba(20, 20, 22, 0.68);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        border: 1px solid rgba(255, 255, 255, 0.16);
      }

      footer.foot {
        padding: 18px 0 26px;
        border-top: 1px solid var(--border);
        font-size: 12px;
        color: var(--muted);
      }

      .foot-inner {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
      }

      /* Access Modal */
      .modal-backdrop {
        position: fixed;
        inset: 0;
        z-index: 50;
        display: none;
        align-items: center;
        justify-content: center;
        padding: 20px;
        background: rgba(14, 14, 17, 0.56);
        backdrop-filter: blur(10px);
        -webkit-backdrop-filter: blur(10px);
      }

      .modal-backdrop[data-open="true"] {
        display: flex;
        animation: fadeIn 0.2s ease both;
      }

      .modal-card {
        width: 100%;
        max-width: 420px;
        background-color: var(--surface);
        border: 1px solid var(--border-strong);
        border-radius: 24px;
        padding: 28px;
        box-shadow: var(--shadow);
        animation: fadeUp 0.24s cubic-bezier(0.16, 1, 0.3, 1) both;
      }

      .modal-head {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 16px;
        margin-bottom: 18px;
      }

      .modal-title {
        font-family: "Plus Jakarta Sans", "Manrope", sans-serif;
        font-size: 19px;
        font-weight: 700;
        letter-spacing: -0.025em;
        margin: 0 0 4px;
      }

      .modal-desc {
        margin: 0;
        font-size: 13px;
        color: var(--muted);
        line-height: 1.5;
      }

      .btn-close {
        appearance: none;
        background: transparent;
        border: 1px solid var(--border);
        color: var(--muted);
        width: 32px;
        height: 32px;
        border-radius: 9999px;
        cursor: pointer;
        font-size: 18px;
        line-height: 1;
        display: grid;
        place-items: center;
        flex-shrink: 0;
      }

      .btn-close:hover {
        color: var(--ink);
        border-color: var(--border-strong);
      }

      .field-label {
        display: block;
        font-size: 12px;
        font-weight: 600;
        color: var(--muted);
        margin-bottom: 8px;
      }

      .field-input {
        width: 100%;
        padding: 12px 14px;
        border-radius: 14px;
        border: 1px solid var(--border-strong);
        background-color: var(--bg);
        color: var(--ink);
        font-family: "Manrope", sans-serif;
        font-size: 14px;
        transition: border-color 160ms ease, box-shadow 160ms ease;
      }

      .field-input:focus {
        outline: none;
        border-color: var(--brand);
        box-shadow: 0 0 0 3px rgba(104, 66, 255, 0.2);
      }

      .error-box {
        display: none;
        margin-top: 12px;
        padding: 10px 12px;
        border-radius: 12px;
        font-size: 12.5px;
        line-height: 1.45;
        background: rgba(229, 72, 77, 0.12);
        border: 1px solid rgba(229, 72, 77, 0.28);
        color: #E5484D;
      }

      .error-box[data-visible="true"] {
        display: block;
      }

      .modal-actions {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 10px;
        margin-top: 20px;
      }

      .btn-secondary {
        appearance: none;
        background: transparent;
        border: 1px solid var(--border-strong);
        color: var(--ink);
        border-radius: 14px;
        padding: 10px 16px;
        font-family: "Manrope", sans-serif;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
      }

      .btn-primary {
        appearance: none;
        background-color: var(--brand);
        color: #FFFFFF;
        border: none;
        border-radius: 14px;
        padding: 10px 18px;
        font-family: "Manrope", sans-serif;
        font-size: 13px;
        font-weight: 700;
        cursor: pointer;
        transition: background-color 160ms ease, opacity 160ms ease;
      }

      .btn-primary:hover {
        background-color: var(--brand-hover);
      }

      .btn-primary:disabled {
        opacity: 0.55;
        cursor: not-allowed;
      }

      @keyframes fadeUp {
        from { opacity: 0; transform: translateY(14px); }
        to { opacity: 1; transform: translateY(0); }
      }

      @keyframes fadeScale {
        from { opacity: 0; transform: scale(0.96); }
        to { opacity: 1; transform: scale(1); }
      }

      @keyframes fadeIn {
        from { opacity: 0; }
        to { opacity: 1; }
      }

      @keyframes underlineGrow {
        from { transform: scaleX(0); opacity: 0.4; }
        to { transform: scaleX(1); opacity: 1; }
      }

      @keyframes pulseDot {
        0%, 100% { transform: scale(1); opacity: 1; }
        50% { transform: scale(1.18); opacity: 0.78; }
      }

      @media (prefers-reduced-motion: reduce) {
        *, *::before, *::after {
          animation-duration: 0.01ms !important;
          animation-iteration-count: 1 !important;
          transition-duration: 0.01ms !important;
        }
      }
    </style>
  </head>
  <body class="blade-bg">
    <div class="ambient-glow" aria-hidden="true"></div>
    <div class="page-shell">
      <header class="topbar">
        <div class="container topbar-inner">
          <div class="brand" aria-label="IBarbear">
            <svg width="28" height="28" viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
              <path d="M11 10L23 5V28.5L11 33.5V10Z" fill="currentColor" />
              <path d="M11 38.5L23 33.5V54L11 59V38.5Z" fill="currentColor" />
              <path d="M27.5 8H40.5C47.4 8 52 12.2 52 18.2C52 22.8 49.4 26.2 44.8 27.9L27.5 31.8V21.5H39.4C41.2 21.5 42.3 20.4 42.3 18.8C42.3 17.2 41.2 16.2 39.4 16.2H27.5V8Z" fill="currentColor" />
              <path d="M27.5 36.2L45.8 32.1C51.4 33.6 54.5 37.8 54.5 43.4C54.5 50.8 48.8 56 40.4 56H27.5V46.6H39.8C42.6 46.6 44.4 45.1 44.4 42.8C44.4 40.7 42.8 39.4 40.1 39.4H27.5V36.2Z" fill="#6842FF" />
            </svg>
            <span class="brand-wordmark">IBarbear</span>
          </div>

          <button type="button" id="open-restricted-btn" class="btn-restricted">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
              <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
            </svg>
            <span>Acesso restrito</span>
          </button>
        </div>
      </header>

      <main class="hero">
        <div class="container hero-grid">
          <div>
            <div class="soon-indicator">
              <span class="soon-dot" aria-hidden="true"></span>
              <span>Em breve</span>
            </div>

            <h1 class="hero-title">
              Estamos preparando uma nova <span class="title-accent">experiência.</span>
            </h1>

            <p class="hero-subtitle">
              Uma nova forma de administrar sua barbearia está chegando.
            </p>

            <div class="hero-meta">
              <span class="domain-tag">ibarbear.com</span>
            </div>
          </div>

          <div class="photo-frame">
            <img
              src="/prelaunch/barbershop-hero.jpg"
              alt="Barbeiro em atendimento em barbearia contemporânea"
              class="photo-img"
              loading="eager"
              decoding="async"
            />
            <div class="photo-caption">
              <span class="photo-pill">
                <span class="soon-dot" aria-hidden="true"></span>
                <span>iBarbear Studio</span>
              </span>
            </div>
          </div>
        </div>
      </main>

      <footer class="foot">
        <div class="container foot-inner">
          <span>IBarbear · Ambiente em preparação</span>
          <span>Acesso exclusivo para equipe autorizada</span>
        </div>
      </footer>
    </div>

    <div
      id="restricted-modal"
      class="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="restricted-modal-title"
      data-open="false"
    >
      <div class="modal-card">
        <div class="modal-head">
          <div>
            <h2 id="restricted-modal-title" class="modal-title">Acesso restrito</h2>
            <p class="modal-desc">Informe a senha de homologação para liberar o acesso privado ao sistema.</p>
          </div>
          <button type="button" id="close-restricted-btn" class="btn-close" aria-label="Fechar">×</button>
        </div>

        <form id="homolog-auth-form" autocomplete="off">
          <label for="homolog-password-input" class="field-label">Senha de homologação</label>
          <input
            id="homolog-password-input"
            name="password"
            type="password"
            class="field-input"
            placeholder="Digite a senha de acesso"
            autocomplete="current-password"
            required
            ${passwordConfigured ? '' : 'disabled'}
          />

          <div id="homolog-error-box" class="error-box" role="alert" data-visible="${passwordConfigured ? 'false' : 'true'}">
            ${
              passwordConfigured
                ? ''
                : 'Acesso restrito indisponível no momento. Contate o administrador.'
            }
          </div>

          <div class="modal-actions">
            <button type="button" id="cancel-restricted-btn" class="btn-secondary">Cancelar</button>
            <button
              type="submit"
              id="submit-restricted-btn"
              class="btn-primary"
              ${passwordConfigured ? '' : 'disabled'}
            >
              Entrar
            </button>
          </div>
        </form>
      </div>
    </div>

    <script>
      (function () {
        // Guarantee no previously registered PWA service worker or CacheStorage can serve protected views
        try {
          if ('serviceWorker' in navigator) {
            navigator.serviceWorker.getRegistrations().then(function (regs) {
              for (var i = 0; i < regs.length; i++) {
                regs[i].unregister().catch(function () {});
              }
            }).catch(function () {});
          }
          if ('caches' in window) {
            caches.keys().then(function (keys) {
              for (var j = 0; j < keys.length; j++) {
                caches.delete(keys[j]).catch(function () {});
              }
            }).catch(function () {});
          }
        } catch (_) {}

        var modal = document.getElementById('restricted-modal');
        var openBtn = document.getElementById('open-restricted-btn');
        var closeBtn = document.getElementById('close-restricted-btn');
        var cancelBtn = document.getElementById('cancel-restricted-btn');
        var form = document.getElementById('homolog-auth-form');
        var input = document.getElementById('homolog-password-input');
        var submitBtn = document.getElementById('submit-restricted-btn');
        var errorBox = document.getElementById('homolog-error-box');

        function setError(msg) {
          if (!errorBox) return;
          if (!msg) {
            errorBox.textContent = '';
            errorBox.setAttribute('data-visible', 'false');
            return;
          }
          errorBox.textContent = msg;
          errorBox.setAttribute('data-visible', 'true');
        }

        function openModal() {
          if (!modal) return;
          modal.setAttribute('data-open', 'true');
          if (input && !input.disabled) {
            setError('');
            setTimeout(function () {
              input.focus();
            }, 40);
          }
        }

        function closeModal() {
          if (!modal) return;
          modal.setAttribute('data-open', 'false');
          if (input) input.value = '';
        }

        if (openBtn) openBtn.addEventListener('click', openModal);
        if (closeBtn) closeBtn.addEventListener('click', closeModal);
        if (cancelBtn) cancelBtn.addEventListener('click', closeModal);
        if (modal) {
          modal.addEventListener('click', function (ev) {
            if (ev.target === modal) closeModal();
          });
        }
        document.addEventListener('keydown', function (ev) {
          if (ev.key === 'Escape' && modal && modal.getAttribute('data-open') === 'true') {
            closeModal();
          }
        });

        if (form) {
          form.addEventListener('submit', async function (ev) {
            ev.preventDefault();
            if (!input || input.disabled || !submitBtn) return;
            var password = input.value || '';
            if (!password.trim()) {
              setError('Informe a senha de homologação.');
              return;
            }
            submitBtn.disabled = true;
            submitBtn.textContent = 'Validando...';
            setError('');
            try {
              var res = await fetch('/api/homologation/login', {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                  'Content-Type': 'application/json',
                  'X-Requested-With': 'KorteSPA'
                },
                body: JSON.stringify({ password: password })
              });
              var data = null;
              try {
                data = await res.json();
              } catch (_) {}
              if (!res.ok) {
                setError((data && data.error) || 'Não foi possível validar o acesso.');
                input.value = '';
                input.focus();
                return;
              }
              input.value = '';
              window.location.reload();
            } catch (_) {
              setError('Erro de conexão ao validar a senha. Tente novamente.');
            } finally {
              submitBtn.disabled = false;
              submitBtn.textContent = 'Entrar';
            }
          });
        }
      })();
    </script>
  </body>
</html>`;
}
