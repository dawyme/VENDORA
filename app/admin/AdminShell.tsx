'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import { signOut } from '@/app/actions';
import type { PlatformRole } from '@/lib/platform-admin';

const adminNav = [
  { section: 'CONTROL ROOM', items: [
    { label: 'Overview', href: '/admin', icon: '◫' },
    { label: 'Merchants', href: '/admin/tenants', icon: '▦' },
    { label: 'Users', href: '/admin/users', icon: '♙' },
    { label: 'Marketplace', href: '/admin/capabilities/marketplace', icon: '◇' },
    { label: 'Products', href: '/admin/products', icon: '▣' },
    { label: 'Themes', href: '/admin/themes', icon: '▧' },
    { label: 'Orders', href: '/admin/finance', icon: '▤' },
    { label: 'Customers', href: '/admin/capabilities/customers', icon: '♧' },
  ] },
  { section: 'MONEY & COMMERCE', items: [
    { label: 'Payments', href: '/admin/finance', icon: '＄' },
    { label: 'Provider directory', href: '/admin/providers', icon: '◈' },
    { label: 'Transactions', href: '/admin/finance', icon: '⇄' },
    { label: 'Unmatched payments', href: '/admin/finance/unmatched-payments', icon: '!' },
    { label: 'Financial audit', href: '/admin/finance/audit', icon: '≋' },
    { label: 'Commissions', href: '/admin/capabilities/commissions', icon: '%' },
    { label: 'Payouts', href: '/admin/capabilities/payouts', icon: '↗' },
    { label: 'Plans', href: '/admin/plans', icon: '◇' },
    { label: 'Subscriptions', href: '/admin/subscriptions', icon: '↻' },
  ] },
  { section: 'PLATFORM SERVICES', items: [
    { label: 'Domains', href: '/admin/domains', icon: '◎' },
    { label: 'Suppliers', href: '/admin/capabilities/suppliers', icon: '▧' },
    { label: 'Integrations', href: '/admin/integrations', icon: '⌘' },
    { label: 'Analytics', href: '/admin/capabilities/analytics', icon: '⌁' },
    { label: 'Reports', href: '/admin/capabilities/reports', icon: '▤' },
    { label: 'Support', href: '/admin/capabilities/support', icon: '♡' },
    { label: 'Disputes', href: '/admin/capabilities/disputes', icon: '⚖' },
  ] },
  { section: 'GOVERNANCE & HEALTH', items: [
    { label: 'Feature flags', href: '/admin/features', icon: '⚑' },
    { label: 'System health', href: '/admin/system', icon: '◉' },
    { label: 'Audit logs', href: '/admin/audit', icon: '≋' },
    { label: 'Platform settings', href: '/admin/capabilities/settings', icon: '⚙' },
    { label: 'Admin roles', href: '/admin/access', icon: '◈' },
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
        const active = item.href === '/admin' ? pathname === item.href : pathname === item.href || pathname.startsWith(`${item.href}/`);
        return <Link key={item.href} href={item.href} className={active ? 'active' : ''} aria-current={active ? 'page' : undefined} onClick={() => setOpen(false)}><span>{item.icon}</span>{item.label}{active && <i/>}</Link>;
      })}</section>)}</nav>
      <div className="admin-guardrail"><span>✓</span><p>Platform actions are permission-checked and recorded in the audit trail.</p></div>
      <div className="admin-account"><span className="admin-avatar">{email.slice(0,1).toUpperCase()}</span><span className="admin-account-copy"><strong>{email}</strong><small>{role === 'SUPER_ADMIN' ? 'SUPER_ADMIN · BUSINESS ID NULL' : 'PLATFORM_ADMIN'}</small></span><form action={signOut} className="signout-form"><button type="submit" className="signout-link">Sign out</button></form></div>
    </aside>
    <main className="admin-main"><header className="admin-topbar"><button className="admin-menu-toggle" aria-expanded={open} aria-controls="platform-navigation" aria-label="Toggle administration menu" onClick={() => setOpen((value) => !value)}><span/><span/></button><div className="admin-breadcrumb"><span className="admin-live-dot"/> PLATFORM CONTROL <i>/</i> <strong>{pathname === '/admin/search' ? 'Global search' : adminNav.flatMap((g) => g.items).find((item) => item.href === pathname || (item.href !== '/admin' && pathname.startsWith(item.href)))?.label ?? 'Platform overview'}</strong></div><form action="/admin/search" method="get" className="admin-global-search"><label className="sr-only" htmlFor="admin-global-query">Search platform records</label><span aria-hidden="true">⌕</span><input id="admin-global-query" name="q" type="search" maxLength={100} placeholder="Search merchants, users, products…"/><kbd>↵</kbd></form><div className="admin-topbar-right"><span className="admin-safety-label">PRIVILEGED SESSION</span><form action={signOut} className="signout-form"><button type="submit" className="signout-link">Sign out</button></form><span className="admin-avatar">{email.slice(0,1).toUpperCase()}</span></div></header><div className="admin-content">{children}</div><footer className="admin-footer"><span><i/> Privileged control plane</span><span>All times are displayed in your browser’s local timezone.</span></footer></main>
  </div>;
}
