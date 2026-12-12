interface VerbatimLogoProps {
  size?: number;
}

export function VerbatimLogo({ size = 26 }: VerbatimLogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 28 28"
      fill="none"
      aria-hidden="true"
      className="brand-svg"
    >
      <rect width="28" height="28" rx="7" fill="#111827" />
      <path
        d="M7.25 8.75L13 20.25L18.75 8.75"
        stroke="#FFFFFF"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M17.25 19.75L21.25 11.75"
        stroke="#9CA3AF"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
    </svg>
  );
}
