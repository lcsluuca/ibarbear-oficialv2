interface IntelligenceOrbProps {
  size?: number;
  className?: string;
  subtle?: boolean;
}

/**
 * Exclusive abstract orbital sphere representing IBarbear Intelligence.
 * Pure compositor-friendly SVG rings with calm continuous rotation (respects prefers-reduced-motion).
 */
export function IntelligenceOrb({ size = 180, className = '', subtle = false }: IntelligenceOrbProps) {
  return (
    <div
      style={{ width: size, height: size }}
      className={`relative inline-flex items-center justify-center shrink-0 select-none ${className}`}
      aria-hidden="true"
    >
      <div
        className={`absolute inset-2 rounded-full blur-2xl ${
          subtle ? 'bg-[#6842FF]/15' : 'bg-[#6842FF]/28'
        }`}
      />
      <svg
        viewBox="0 0 200 200"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="relative w-full h-full"
      >
        <defs>
          <radialGradient id="ibOrbCore" cx="38%" cy="32%" r="65%">
            <stop offset="0%" stopColor="#EAE5FF" stopOpacity="0.95" />
            <stop offset="48%" stopColor="#6842FF" stopOpacity="0.88" />
            <stop offset="100%" stopColor="#141416" stopOpacity="0.92" />
          </radialGradient>
        </defs>

        <circle cx="100" cy="100" r="64" fill="url(#ibOrbCore)" />

        <g className="orb-ring-a">
          <ellipse
            cx="100"
            cy="100"
            rx="84"
            ry="32"
            stroke="#EAE5FF"
            strokeOpacity="0.7"
            strokeWidth="1.2"
            transform="rotate(-24 100 100)"
          />
          <circle cx="172" cy="70" r="3.5" fill="#B8F36B" />
        </g>

        <g className="orb-ring-b">
          <ellipse
            cx="100"
            cy="100"
            rx="88"
            ry="42"
            stroke="#6842FF"
            strokeOpacity="0.65"
            strokeWidth="1.2"
            strokeDasharray="4 6"
            transform="rotate(34 100 100)"
          />
          <circle cx="32" cy="130" r="2.8" fill="#EAE5FF" />
        </g>

        <ellipse
          cx="100"
          cy="100"
          rx="62"
          ry="20"
          stroke="#FFFFFF"
          strokeOpacity="0.28"
          strokeWidth="1"
          transform="rotate(-6 100 100)"
        />
        <ellipse
          cx="100"
          cy="100"
          rx="62"
          ry="44"
          stroke="#FFFFFF"
          strokeOpacity="0.16"
          strokeWidth="0.8"
          transform="rotate(78 100 100)"
        />
      </svg>
    </div>
  );
}
