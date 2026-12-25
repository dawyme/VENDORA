'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';

// The platform console and merchant dashboard render their own navigation shell.
const APP_AREAS = ['/admin', '/dashboard'];

export function SiteChrome({ signedIn, children }: { signedIn: boolean; children: ReactNode }) {
  const pathname = usePathname() ?? '/';
  if (APP_AREAS.some((area) => pathname === area || pathname.startsWith(`${area}/`))) return <>{children}</>;
  return (
    <>
      <header className="header">
        <Link className="brand" href="/"><span className="brand-mark">V</span> VENDORA<span className="brand-dot">.</span></Link>
        <nav>
          <Link href="/#vision">Our vision</Link>
        <Link href="/themes">Themes</Link>
          {signedIn ? (
            <Link className="nav-cta" href="/dashboard">Dashboard <span>↗</span></Link>
          ) : (
            <>
              <Link href="/login">Sign in</Link>
              <Link className="nav-cta" href="/signup">Get started <span>↗</span></Link>
            </>
          )}
        </nav>
      </header>
      {children}
      <footer>
        <span className="brand footer-brand"><span className="brand-mark">V</span> VENDORA<span className="brand-dot">.</span></span>
        <span>Your Business. Your Store. Your World.</span>
        <span>© {new Date().getFullYear()} Vendora</span>
      </footer>
    </>
  );
}
