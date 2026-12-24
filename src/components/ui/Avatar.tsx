import { useState } from 'react';
import { getInitials } from '../../utils/scheduling.ts';
import { sanitizeImageUrl } from '../../utils/media.ts';

interface AvatarProps {
  src?: string | null;
  name: string;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  rounded?: 'full' | 'xl' | '2xl';
  className?: string;
}

const SIZE_MAP = {
  xs: 'h-7 w-7 text-[11px]',
  sm: 'h-9 w-9 text-xs',
  md: 'h-11 w-11 text-sm',
  lg: 'h-14 w-14 text-base',
  xl: 'h-20 w-20 text-xl',
};

const ROUND_MAP = {
  full: 'rounded-full',
  xl: 'rounded-xl',
  '2xl': 'rounded-2xl',
};

export function Avatar({ src, name, size = 'md', rounded = 'full', className = '' }: AvatarProps) {
  const [failed, setFailed] = useState(false);
  const safe = sanitizeImageUrl(src);

  if (safe && !failed) {
    return (
      <img
        src={safe}
        alt={name}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={`${SIZE_MAP[size]} ${ROUND_MAP[rounded]} object-cover shrink-0 bg-[#ECEEF2] dark:bg-[#1B1E2A] ${className}`}
      />
    );
  }

  return (
    <span
      aria-label={name}
      className={`${SIZE_MAP[size]} ${ROUND_MAP[rounded]} inline-flex items-center justify-center font-display font-semibold shrink-0 bg-[#ECEEF2] text-[#171821] dark:bg-[#232738] dark:text-[#F3F4F8] ${className}`}
    >
      {getInitials(name) || 'K'}
    </span>
  );
}

interface SafeImageProps {
  src?: string | null;
  alt: string;
  className?: string;
  fallbackLabel?: string;
}

export function SafeImage({ src, alt, className = '', fallbackLabel }: SafeImageProps) {
  const [failed, setFailed] = useState(false);
  const safe = sanitizeImageUrl(src);

  if (safe && !failed) {
    return (
      <img
        src={safe}
        alt={alt}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={className}
      />
    );
  }

  return (
    <div
      role="img"
      aria-label={alt}
      className={`flex items-center justify-center bg-[#ECEEF2] dark:bg-[#1B1E2A] text-[#646675] dark:text-[#9C9FB0] font-display text-sm font-medium ${className}`}
    >
      <span className="px-4 text-center">{fallbackLabel || alt}</span>
    </div>
  );
}
