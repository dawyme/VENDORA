'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { signOut } from '@/app/actions';

type IconName = 'overview' | 'products' | 'collections' | 'orders' | 'customers' | 'inventory' | 'store' | 'themes' | 'pages' | 'links' | 'marketing' | 'promotions' | 'analytics' | 'suppliers' | 'integrations' | 'fulfilment' | 'settings' | 'team' | 'billing';
type Item = { label: string; href?: string; icon: IconName; available?: boolean; note?: string };
const groups: Array<{ title: string; items: Item[] }> = [
  { title: 'COMMERCE', items: [
    { label: 'Overview', href: '/dashboard', icon: 'overview', available: true },
    { label: 'Products', href: '/dashboard/products', icon: 'products', available: true },
    { label: 'Collections', href: '/dashboard/collections', icon: 'collections', available: true },
    { label: 'Orders', href: '/dashboard/orders', icon: 'orders', available: true },
    { label: 'Payments', href: '/dashboard/payments', icon: 'billing', available: true },
    { label: 'Refunds', href: '/dashboard/refunds', icon: 'orders', available: true },
    { label: 'Customers', href: '/dashboard/customers', icon: 'customers', available: true },
    { label: 'Inventory', href: '/dashboard/inventory', icon: 'inventory', available: true },
  ] },
  { title: 'STORE', items: [
    { label: 'Store builder', href: '/dashboard/stores', icon: 'store', available: true },
    { label: 'Themes', href: '/dashboard/themes', icon: 'themes', available: true },
    { label: 'Pages', href: '/dashboard/pages', icon: 'pages', available: true },
    { label: 'Navigation', href: '/dashboard/navigation', icon: 'links', available: true },
    { label: 'Domains', href: '/dashboard/domains', icon: 'integrations', available: true },
  ] },
  { title: 'GROWTH', items: [
    { label: 'Marketing', href: '/dashboard/marketing', icon: 'marketing', available: true },
    { label: 'Promotions', href: '/dashboard/promotions', icon: 'promotions', available: true },
    { label: 'Analytics', href: '/dashboard/analytics', icon: 'analytics', available: true },
  ] },
  { title: 'OPERATIONS', items: [
    { label: 'Fulfilment', href: '/dashboard/fulfilment', icon: 'fulfilment', available: true },
    { label: 'Shipping', href: '/dashboard/shipping', icon: 'store', available: true },
    { label: 'Suppliers', href: '/dashboard/suppliers', icon: 'suppliers', available: true },
    { label: 'Integrations', href: '/dashboard/integrations', icon: 'integrations', available: true },
  ] },
  { title: 'BUSINESS', items: [
    { label: 'Finance', href: '/dashboard/finance', icon: 'analytics', available: true },
    { label: 'Settings', href: '/dashboard/settings', icon: 'settings', available: true },
    { label: 'Team', href: '/dashboard/team', icon: 'team', available: true },
    { label: 'Plan & usage', href: '/dashboard/plan', icon: 'billing', available: true },
  ] },
];
const searchable = groups.flatMap((group) => group.items).filter((item): item is Item & { href: string } => Boolean(item.href));
const iconPaths: Record<IconName, string> = {
  overview: 'M3 3h7v7H3z M14 3h7v4h-7z M14 10h7v11h-7z M3 14h7v7H3z',
  products: 'M4 5.5 12 2l8 3.5v13L12 22l-8-3.5z M4 5.5 12 9l8-3.5 M12 9v13',
  collections: 'M4 4h16v16H4z M8 8h8 M8 12h8 M8 16h5', orders: 'M5 3h14v18H5z M8 7h8 M8 11h8 M8 15h5',
  customers: 'M16 20v-1.5a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4V20 M9.5 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7 M16 4.2a3.5 3.5 0 0 1 0 6.7 M17 14.5a4 4 0 0 1 4 4V20',
  inventory: 'M3 7h18v14H3z M7 7V4h10v3 M3 12h18 M10 12v3h4v-3', store: 'M3 10 5 3h14l2 7 M4 10v11h16V10 M3 10a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0 M10 21v-6h4v6',
  themes: 'M12 3a9 9 0 1 0 0 18h1.5a2 2 0 0 0 1.4-3.4 1.7 1.7 0 0 1 1.2-2.9H18a3 3 0 0 0 3-3 9 9 0 0 0-9-8.7z M7.5 12h.01 M9 7.5h.01 M14 7.5h.01',
  pages: 'M5 3h10l4 4v14H5z M14 3v5h5 M8 12h8 M8 16h8', links: 'M10 13a5 5 0 0 0 7.1 0l2-2a5 5 0 0 0-7.1-7.1l-1.1 1.1 M14 11a5 5 0 0 0-7.1 0l-2 2a5 5 0 0 0 7.1 7.1l1.1-1.1',
  marketing: 'M3 11v2h4l10 5V6L7 11z M7 13l2 7h4l-2-5 M20 9v6', promotions: 'M4 5h16v14H4z M8 9h8 M8 13h5 M16 3v4 M8 3v4', analytics: 'M4 19V5 M4 19h17 M8 15l3-4 3 2 5-7',
  suppliers: 'M3 8h18v13H3z M7 8V5h10v3 M3 12h18 M9 12v3h6v-3', integrations: 'M8 4H5a2 2 0 0 0-2 2v3h5v6H3v3a2 2 0 0 0 2 2h3v-5h6v5h3a2 2 0 0 0 2-2v-3h-5V9h5V6a2 2 0 0 0-2-2h-3v5H8z',
  fulfilment: 'M3 6h11v12H3z M14 10h4l3 3v5h-7z M7 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4 M18 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4', settings: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-1.6 2.8-.2-.1a1.7 1.7 0 0 0-1.8.2l-.2.1h-3.2l-.1-.2a1.7 1.7 0 0 0-1.5-1H11l-2.8-1.6.1-.2a1.7 1.7 0 0 0-.2-1.8l-.1-.2v-3.2l.2-.1a1.7 1.7 0 0 0 1-1.5V10l1.6-2.8.2.1a1.7 1.7 0 0 0 1.8-.2l.2-.1h3.2l.1.2a1.7 1.7 0 0 0 1.5 1h.2l2.8 1.6-.1.2a1.7 1.7 0 0 0 .2 1.8l.1.2v3.2l-.2.1a1.7 1.7 0 0 0-1 1.5z',
  team: 'M16 21v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2 M9.5 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M20 8v6 M23 11h-6', billing: 'M3 5h18v14H3z M3 10h18 M7 15h4',
};
function Icon({ name, size = 17 }: { name: IconName; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d={iconPaths[name]} /></svg>;
}

export function DashboardShell({ children, organizationName, userEmail, pageTitle }: { children: React.ReactNode; organizationName: string; userEmail?: string; pageTitle?: string }) {
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const results = useMemo(() => {
    const query = search.trim().toLowerCase();
    return (query ? searchable.filter((item) => item.label.toLowerCase().includes(query)) : searchable).slice(0, 5);
  }, [search]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); searchRef.current?.focus(); setSearchOpen(true); }
      if (event.key === '/' && !['INPUT', 'TEXTAREA'].includes((event.target as HTMLElement)?.tagName)) { event.preventDefault(); searchRef.current?.focus(); setSearchOpen(true); }
      if (event.key === 'Escape') { setSearchOpen(false); setNotificationsOpen(false); setMenuOpen(false); searchRef.current?.blur(); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return <div className="workspace-frame">
    <a className="skip-link" href="#workspace-content">Skip to main content</a>
    {menuOpen && <button className="workspace-scrim" aria-label="Close navigation" onClick={() => setMenuOpen(false)} />}
    <aside className={`workspace-sidebar ${menuOpen ? 'is-open' : ''}`} aria-label="Workspace navigation">
      <Link href="/dashboard" className="workspace-brand"><span className="vendora-mark">V</span><span>VENDORA<span className="brand-period">.</span></span><span className="brand-edition">MERCHANT</span></Link>
      <Link href="/dashboard/stores" className="workspace-switcher" aria-label="Switch or manage your storefronts"><span className="workspace-avatar">{organizationName.slice(0, 1).toUpperCase()}</span><span className="workspace-switch-copy"><small>YOUR WORKSPACE</small><strong>{organizationName}</strong></span><span className="switch-chevron">⌄</span></Link>
      <nav className="workspace-nav" aria-label="Main">
        {groups.map((group) => <section className="nav-group" key={group.title}><h2>{group.title}</h2>{group.items.map((item) => {
          const active = Boolean(item.href && (pathname === item.href || (item.href !== '/dashboard' && pathname.startsWith(`${item.href}/`))));
          return item.href ? <Link className={`nav-item ${active ? 'is-active' : ''}`} href={item.href} key={item.label} aria-current={active ? 'page' : undefined} onClick={() => setMenuOpen(false)}><Icon name={item.icon} /><span>{item.label}</span>{active && <i className="nav-active-indicator" />}</Link> : <div className="nav-item nav-disabled" key={item.label} aria-disabled="true" title={item.note}><Icon name={item.icon} /><span>{item.label}</span><small>{item.note}</small></div>;
        })}</section>)}
      </nav>
      <Link href="/dashboard/settings" className="sidebar-footer"><div className="sidebar-help-icon">?</div><div><strong>Need a hand?</strong><span>Review your workspace settings</span></div><span>↗</span></Link>
      <div className="sidebar-account"><span className="account-avatar">{(userEmail?.[0] ?? organizationName[0] ?? 'V').toUpperCase()}</span><span className="sidebar-account-copy"><strong>{userEmail ?? organizationName}</strong><small>Merchant account</small></span><form action={signOut} className="signout-form"><button type="submit" className="signout-link">Sign out</button></form></div>
    </aside>
    <div className="workspace-main">
      <header className="workspace-topbar">
        <button className="mobile-menu-button" aria-label={menuOpen ? 'Close navigation' : 'Open navigation'} aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}><span></span><span></span></button>
        <div className="topbar-context"><span className="context-dot" />{pageTitle ?? 'Workspace'}<span className="context-separator">/</span><span className="context-muted">{organizationName}</span></div>
        <div className="topbar-tools">
          <button className="mobile-search-trigger" type="button" aria-label="Open workspace search" aria-expanded={searchOpen} onClick={() => { searchRef.current?.focus(); setSearchOpen(true); }}><svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"><circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 5 5"/></svg></button>
          <div className={`global-search ${searchOpen ? 'is-focused' : ''}`}><svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"><circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 5 5"/></svg><input ref={searchRef} aria-label="Find a workspace page" aria-controls="workspace-search-results" placeholder="Find a workspace page" value={search} onChange={(event) => { setSearch(event.target.value); setSearchOpen(true); }} onFocus={() => setSearchOpen(true)} onBlur={() => window.setTimeout(() => setSearchOpen(false), 140)} /><kbd>⌘ K</kbd>
            {searchOpen && <div id="workspace-search-results" className="search-results" role="listbox" aria-label="Workspace destinations"><span className="search-heading">{search.trim() ? 'MATCHING DESTINATIONS' : 'QUICK JUMP'}</span>{results.length ? results.map((item) => <Link href={item.href} role="option" key={item.href} onMouseDown={(event) => event.preventDefault()} onClick={() => { setSearch(''); setSearchOpen(false); }}><Icon name={item.icon} size={15} /><span>{item.label}</span><span className="result-arrow">↗</span></Link>) : <p>No available destination matches “{search}”.</p>}</div>}
          </div>
          <div className="notification-wrap"><button className={`topbar-icon-button ${notificationsOpen ? 'selected' : ''}`} aria-label="Notifications" aria-expanded={notificationsOpen} onClick={() => { setNotificationsOpen((open) => !open); setSearchOpen(false); }}><svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/></svg></button>{notificationsOpen && <div className="notification-popover"><span className="search-heading">NOTIFICATIONS</span><strong>You’re all caught up.</strong><p>Important store and supplier updates will appear here.</p></div>}</div>
          <form action={signOut} className="signout-form"><button type="submit" className="signout-link">Sign out</button></form><span className="topbar-avatar" aria-hidden="true">{(userEmail?.[0] ?? organizationName[0] ?? 'V').toUpperCase()}</span>
        </div>
      </header>
      <main id="workspace-content" className="workspace-content">{children}</main>
      <div className="workspace-statusbar"><span><i /> Vendora workspace</span><span>Independent commerce, built around you.</span></div>
    </div>
  </div>;
}
