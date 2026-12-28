import Link from 'next/link';

export function Logo({ home = false }: { home?: boolean }) {
  return (
    <Link className={home ? 'brand' : 'logo'} href={home ? '#top' : '/'} aria-label={home ? '顺手，回到顶部' : '顺手，回首页'}>
      <Signature />
    </Link>
  );
}

export function Signature() {
  return (
    <>
      <svg viewBox="0 0 32 32" width="28" height="28" aria-hidden="true">
        <circle cx="16" cy="9" r="4.6" fill="#ffc48c" />
        <path d="M3.5 17.5c2.6 6.4 7 9.6 12.5 9.6s9.9-3.2 12.5-9.6" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" />
      </svg>
      顺手
    </>
  );
}
