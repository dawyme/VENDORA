'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import { signOut } from '@/app/actions';
import type { PlatformRole } from '@/lib/platform-admin';

const adminNav = [
  { section: 'CONTROL ROOM', items: [
    { label: 'Platform overview', href: '/admin', icon: '◫' },
    { label: 'Tenant directory', href: '/admin/tenants', icon: '▦' },
    { label: 'User access', href: '/admin/users', icon: '♙' },
    { label: 'Admin roles', href: '/admin/access', icon: '◈' },
    { label: 'Feature flags', href: '/admin/features', icon: '⚑' },
    { label: 'Domain centre', href: '/admin/domains', icon: '◎' },
  ] },
  { section: 'COMMERCE SYSTEMS', items: [
    { label: 'Plans & billing', href: '/admin/plans', icon: '◇' },
    { label: 'Integrations', href: '/admin/integrations', icon: '⌘' },
  ] },
  { section: 'SECURITY & HEALTH', items: [
    { label: 'Audit history', href: '/admin/audit', icon: '≋' },
    { label: 'System health', href: '/admin/system', icon: '◉' },
  ] },
];
export function AdminShell({ children, email, role }: { children: React.ReactNode; email: string; role: PlatformRole }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  return <div className="admin-frame">
    {open && <button className="admin-scrim" aria-label="Close platform navigation" onClick={() => setOpen(false)} />}
    <aside id="platform-navigation" className={`admin-sidebar ${open ? 'open' : ''}`} aria-label="Platform administration">
      <Link href="/admin" className="admin-brand"><span className="admin-brand-mark">V</span><span>VENDORA<span>.</span><small>PLATFORM CONTROL</small></span></Link>
      <div className="admin-context"><span className="context-orbit">◈</span><span><small>SECURE CONSOLE</small><strong>Platform operations</strong></span><i>↗</i></div>
      <nav className="admin-nav" aria-label="Admin console navigation">{adminNav.map((group) => <section key={group.section}><h2>{group.section}</h2>{group.items.map((item) => {
        const active = item.href === '/admin' ? pathname === item.href : pathname.startsWith(item.href);
        return <Link key={item.href} href={item.href} className={active ? 'active' : ''} aria-current={active ? 'page' : undefined} onClick={() => setOpen(false)}><span>{item.icon}</span>{item.label}{active && <i/>}</Link>;
      })}</section>)}</nav>
      <div className="admin-guardrail"><span>✓</span><p>Platform actions are permission-checked and recorded in the audit trail.</p></div>
      <div className="admin-account"><span className="admin-avatar">{email.slice(0,1).toUpperCase()}</span><span className="admin-account-copy"><strong>{email}</strong><small>{role === 'SUPER_ADMIN' ? 'SUPER_ADMIN · BUSINESS ID NULL' : 'PLATFORM_ADMIN'}</small></span><form action={signOut}><button aria-label="Sign out" title="Sign out">↗</button></form></div>
    </aside>
    <main className="admin-main"><header className="admin-topbar"><button className="admin-menu-toggle" aria-expanded={open} aria-controls="platform-navigation" aria-label="Toggle administration menu" onClick={() => setOpen((value) => !value)}><span/><span/></button><div className="admin-breadcrumb"><span className="admin-live-dot"/> PLATFORM CONTROL <i>/</i> <strong>{adminNav.flatMap((g) => g.items).find((item) => item.href === pathname || (item.href !== '/admin' && pathname.startsWith(item.href)))?.label ?? 'Platform overview'}</strong></div><div className="admin-topbar-right"><span className="admin-safety-label">PRIVILEGED SESSION</span><span className="admin-avatar">{email.slice(0,1).toUpperCase()}</span></div></header><div className="admin-content">{children}</div><footer className="admin-footer"><span><i/> Privileged control plane</span><span>All times are displayed in your browser’s local timezone.</span></footer></main>
  </div>;
}
