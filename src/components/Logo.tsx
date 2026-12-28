import Link from 'next/link';

export function Logo() {
  return (
    <Link className="logo" href="/" aria-label="顺手，回首页">
      <svg viewBox="0 0 34 16" width="34" height="16" aria-hidden="true">
        <path d="M0 3h30v10H0z" fill="var(--tape)" />
        <path d="M5 3v5M11 3v3.5M17 3v5M23 3v3.5" stroke="var(--ink)" strokeWidth="1.5" />
        <path d="M31.5 0v16" stroke="var(--ink)" strokeWidth="3" />
      </svg>
      顺手
    </Link>
  );
}
