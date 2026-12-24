interface BrandLogoProps {
  size?: 'sm' | 'md' | 'lg';
  showWordmark?: boolean;
  variant?: 'default' | 'mono' | 'light';
  accent?: string;
  className?: string;
}

/**
 * Exclusive IBarbear monogram built around a razor-sliced geometric "B"
 * with diagonal blade cuts — designed to be recognizable without the wordmark
 * and free of any generic rounded-square container.
 */
export function BrandMark({
  size = 28,
  variant = 'default',
  accent = '#6842FF',
  className = '',
}: {
  size?: number;
  variant?: 'default' | 'mono' | 'light';
  accent?: string;
  className?: string;
}) {
  const primaryFill =
    variant === 'light'
      ? '#FFFFFF'
      : variant === 'mono'
        ? 'currentColor'
        : undefined;

  const secondaryFill =
    variant === 'light'
      ? '#B8F36B'
      : variant === 'mono'
        ? 'currentColor'
        : accent;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      {/* Left precision stem carved with diagonal top & bottom blade chamfers */}
      <path
        d="M11 10L23 5V28.5L11 33.5V10Z"
        fill={primaryFill ?? 'currentColor'}
      />
      <path
        d="M11 38.5L23 33.5V54L11 59V38.5Z"
        fill={primaryFill ?? 'currentColor'}
      />
      {/* Upper blade-cut counter bowl */}
      <path
        d="M27.5 8H40.5C47.4 8 52 12.2 52 18.2C52 22.8 49.4 26.2 44.8 27.9L27.5 31.8V21.5H39.4C41.2 21.5 42.3 20.4 42.3 18.8C42.3 17.2 41.2 16.2 39.4 16.2H27.5V8Z"
        fill={primaryFill ?? 'currentColor'}
      />
      {/* Lower bowl sliced diagonally in electric violet (brand signature cut) */}
      <path
        d="M27.5 36.2L45.8 32.1C51.4 33.6 54.5 37.8 54.5 43.4C54.5 50.8 48.8 56 40.4 56H27.5V46.6H39.8C42.6 46.6 44.4 45.1 44.4 42.8C44.4 40.7 42.8 39.4 40.1 39.4H27.5V36.2Z"
        fill={secondaryFill}
      />
    </svg>
  );
}

export function BrandLogo({
  size = 'md',
  showWordmark = true,
  variant = 'default',
  accent = '#6842FF',
  className = '',
}: BrandLogoProps) {
  const dim = size === 'sm' ? 24 : size === 'lg' ? 36 : 28;
  const textClass =
    size === 'sm'
      ? 'text-[16px] font-bold tracking-[-0.03em]'
      : size === 'lg'
        ? 'text-[26px] font-extrabold tracking-[-0.035em]'
        : 'text-[19px] font-bold tracking-[-0.03em]';

  const colorClass =
    variant === 'light'
      ? 'text-white'
      : 'text-[#141416] dark:text-[#F5F5F7]';

  return (
    <span className={`inline-flex items-center gap-2 whitespace-nowrap shrink-0 ${colorClass} ${className}`}>
      <BrandMark size={dim} variant={variant} accent={accent} />
      {showWordmark && (
        <span className={`font-display ${textClass}`}>
          IBarbear
        </span>
      )}
    </span>
  );
}

export function BrandLoader({ label = 'Carregando seu espaço...' }: { label?: string }) {
  return (
    <div className="min-h-dvh flex flex-col items-center justify-center gap-5 bg-[#FAFAF8] dark:bg-[#0E0E11] px-6">
      <BrandLogo size="lg" />
      <div className="relative h-0.5 w-32 rounded-full bg-[#141416]/10 dark:bg-white/10 overflow-hidden blade-loader-bar" />
      <p className="text-xs font-medium text-[#5F5F68] dark:text-[#A0A0AA]">{label}</p>
    </div>
  );
}

export function ConsoleLogo() {
  return (
    <span className="inline-flex items-center gap-2.5 whitespace-nowrap shrink-0 text-[#141416] dark:text-[#F5F5F7]">
      <BrandMark size={24} variant="mono" />
      <span className="font-mono text-sm font-semibold tracking-tight">
        IBarbear Console
      </span>
    </span>
  );
}
