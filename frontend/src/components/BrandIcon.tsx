interface BrandIconProps {
  className?: string;
}

export function BrandIcon({ className }: BrandIconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <defs>
        <linearGradient id="colab-gui-bg" x1="32" y1="0" x2="32" y2="64" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#273140" />
          <stop offset="100%" stopColor="#11151b" />
        </linearGradient>
        <linearGradient id="colab-gui-rim" x1="32" y1="0" x2="32" y2="64" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.26" />
          <stop offset="45%" stopColor="#ffffff" stopOpacity="0.06" />
          <stop offset="100%" stopColor="#000000" stopOpacity="0.28" />
        </linearGradient>
        <linearGradient id="colab-gui-ring-left" x1="8" y1="16" x2="38" y2="48" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fbbf24" />
          <stop offset="50%" stopColor="#f59e0b" />
          <stop offset="100%" stopColor="#d9580a" />
        </linearGradient>
        <linearGradient id="colab-gui-ring-right" x1="56" y1="16" x2="26" y2="48" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fcd34d" />
          <stop offset="45%" stopColor="#f59e0b" />
          <stop offset="100%" stopColor="#cf4f08" />
        </linearGradient>
        <linearGradient id="colab-gui-cavity" x1="32" y1="21" x2="32" y2="43" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#171e28" />
          <stop offset="100%" stopColor="#10151c" />
        </linearGradient>
        <filter id="colab-gui-drop" x="-25%" y="-25%" width="150%" height="150%" filterUnits="userSpaceOnUse">
          <feDropShadow dx="0" dy="1.4" stdDeviation="1.6" floodColor="#000000" floodOpacity="0.48" />
        </filter>
      </defs>

      <rect x="0.6" y="0.6" width="62.8" height="62.8" rx="15" fill="url(#colab-gui-bg)" />
      <rect x="0.6" y="0.6" width="62.8" height="62.8" rx="15" stroke="url(#colab-gui-rim)" strokeWidth="1.2" />

      <g filter="url(#colab-gui-drop)">
        <circle cx="23.5" cy="32" r="13.5" stroke="url(#colab-gui-ring-left)" strokeWidth="6.8" />
        <circle cx="40.5" cy="32" r="13.5" stroke="url(#colab-gui-ring-right)" strokeWidth="6.8" />
      </g>

      <rect x="14.5" y="21.4" width="35" height="21.2" rx="10.6" fill="url(#colab-gui-cavity)" />

      <path
        d="M 22.8 26.8 L 29.4 32 L 22.8 37.2"
        stroke="#f1f5f9"
        strokeWidth="3.2"
        strokeLinecap="square"
        strokeLinejoin="miter"
      />
      <rect x="31.2" y="34.9" width="11" height="3.1" rx="1.2" fill="#2dd4bf" />
    </svg>
  );
}
