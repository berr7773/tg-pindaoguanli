import { useId } from 'react';

type Props = {
  className?: string;
  size?: number;
};

export default function BrandLogo({ className = 'brand-mark', size = 34 }: Props) {
  const gradientId = `brand-logo-bg-${useId().replace(/:/g, '')}`;
  return (
    <span className={className} aria-hidden>
      <svg viewBox="0 0 64 64" width={size} height={size} fill="none">
        <defs>
          <linearGradient id={gradientId} x1="14" y1="6" x2="50" y2="58" gradientUnits="userSpaceOnUse">
            <stop stopColor="#4EA3FF" />
            <stop offset="1" stopColor="#1A4ED6" />
          </linearGradient>
        </defs>
        <rect width="64" height="64" rx="16" fill={`url(#${gradientId})`} />
        <path d="M27.5 17.5c7.2-1.6 15.2 2 18.8 8.2" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" />
        <path d="M30 22.2c4.6-1 9.7 1.4 12 5.4" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" />
        <path fill="#fff" d="M16.8 35.2 50.2 20.6c.85-.38 1.7.55 1.22 1.35L35.4 48.2c-.38.64-1.32.52-1.52-.2L31.4 36.4 16.8 35.2Z" />
        <path fill="#D6E8FF" d="M31.4 36.4 51.4 21.9 29.6 38.2 31.4 36.4Z" />
        <path fill="#F4F8FF" d="M16.8 35.2 31.4 36.4 28.2 47.8 16.8 35.2Z" />
      </svg>
    </span>
  );
}
