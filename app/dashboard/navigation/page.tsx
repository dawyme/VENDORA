export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../DashboardShell';
import { FlashMessages, EmptyState } from '../WorkspacePrimitives';
import { deleteNavigationLinkAction, deleteNavigationMenuAction, saveNavigationLinkAction, saveNavigationMenuAction, setNavigationMenuStatusAction } from '../content-actions';

type Store = { id: string; name: string; slug: string };
type Menu = { id: string; store_id: string; handle: string; title: string; is_default: boolean; status: 'draft' | 'published' };
type NavigationLink = { id: string; menu_id: string; parent_id: string | null; label: string; href: string; position: number; status: 'draft' | 'published' };
type Search = { message?: string; saved?: string };

function LinkForm({ menu, links, link }: { menu: Menu; links: NavigationLink[]; link?: NavigationLink }) {
  return <form action={saveNavigationLinkAction} className="phase4-form-grid workspace-nav-link-form">
    <input type="hidden" name="menu_id" value={menu.id} />{link && <input type="hidden" name="link_id" value={link.id} />}
    <label>Label<input name="label" required maxLength={60} defaultValue={link?.label ?? ''} placeholder="Our story" /></label>
    <label>Link<input name="href" required maxLength={500} defaultValue={link?.href ?? '/'} placeholder="/s/my-store/pages/our-story or https://…" /></label>
    <label>Parent<select name="parent_id" defaultValue={link?.parent_id ?? ''}><option value="">Top level</option>{links.filter((entry) => entry.id !== link?.id).map((entry) => <option value={entry.id} key={entry.id}>{entry.label}</option>)}</select></label>
    <label>Position<input name="position" type="number" min={0} defaultValue={link?.position ?? links.length} /></label>
    <label>Status<select name="status" defaultValue={link?.status ?? 'published'}><option value="published">Published</option><option value="draft">Draft</option></select></label>
    <button className="button-primary" type="submit">{link ? 'Save link' : 'Add link'} <span>＋</span></button>
  </form>;
}

export default async function NavigationPage({ searchParams }: { searchParams: Promise<Search> }) {
  const [{ client, organizationName, user, role }, query] = await Promise.all([requireMerchant(), searchParams]);
  const canManage = role === 'owner' || role === 'admin';
  const [storesResult, menusResult, linksResult] = await Promise.all([
    client.from('stores').select('id,name,slug').order('name'),
    client.from('navigation_menus').select('id,store_id,handle,title,is_default,status').order('created_at'),
    client.from('navigation_links').select('id,menu_id,parent_id,label,href,position,status').order('position').order('created_at'),
  ]);
  if (storesResult.error || menusResult.error || linksResult.error) throw new Error('Unable to load navigation.');
  const stores = (storesResult.data ?? []) as Store[];
  const menus = (menusResult.data ?? []) as Menu[];
  const links = (linksResult.data ?? []) as NavigationLink[];
  const storeMap = new Map(stores.map((store) => [store.id, store]));
  const depthFor = (link: NavigationLink, menuLinks: NavigationLink[]): number => {
    const byId = new Map(menuLinks.map((entry) => [entry.id, entry]));
    let depth = 0; let current = link; const seen = new Set<string>();
    while (current.parent_id && !seen.has(current.id)) { seen.add(current.id); depth += 1; current = byId.get(current.parent_id) ?? { ...current, parent_id: null }; }
    return Math.min(depth, 3);
  };

  return <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="Navigation">
    <section className="page-intro"><div><span className="eyebrow-label">STOREFRONT NAVIGATION <i /></span><h1>Every path, <em>intentional.</em></h1><p>Create menus, arrange nested links and publish the navigation your customers actually use.</p></div><div className="intro-actions"><span className="store-count-pill"><b>{menus.length}</b> menus · {links.length} links</span></div></section>
    <FlashMessages message={query.message} saved={query.saved} />
    <section className="domain-honesty-banner"><span>↗</span><div><strong>Published menus shape the storefront header.</strong><p>Use internal paths such as <code>/s/store/pages/our-story</code>, store anchors such as <code>#featured</code>, or secure HTTPS links. Draft links never appear publicly. Theme changes do not alter your catalog or orders.</p></div></section>
    {canManage && <section id="new-menu" className="surface-card commerce-panel workspace-create-panel"><div className="surface-heading"><div><span className="eyebrow-label">NEW MENU</span><h2>Create a navigation menu</h2></div><span className="quiet-badge">ONE DEFAULT PER STORE</span></div>{stores.length ? <form action={saveNavigationMenuAction} className="phase4-form-grid workspace-form-grid"><label>Store<select name="store_id" required>{stores.map((store) => <option value={store.id} key={store.id}>{store.name}</option>)}</select></label><label>Title<input name="title" required maxLength={100} placeholder="Main menu" /></label><label>Handle<input name="handle" maxLength={60} placeholder="main-menu" /></label><label>Status<select name="status" defaultValue="draft"><option value="draft">Draft</option><option value="published">Published</option></select></label><label className="workspace-checkbox-label"><input type="checkbox" name="is_default" value="true" /> Make this the default menu</label><button className="button-primary" type="submit">Create menu <span>＋</span></button></form> : <EmptyState title="Create a storefront first" description="Navigation menus belong to a store." action={<Link className="button-primary" href="/dashboard/stores#new-store">Create a store ↗</Link>} />}</section>}

    <div className="workspace-menu-list">{menus.length === 0 ? <section className="surface-card commerce-panel"><EmptyState icon="links" title="No navigation menus yet." description="Create a menu, then add top-level and nested links." action={canManage && stores.length ? <a className="button-primary" href="#new-menu">Create a menu ↗</a> : undefined} /></section> : menus.map((menu) => { const menuLinks = links.filter((link) => link.menu_id === menu.id); const store = storeMap.get(menu.store_id); return <section className="surface-card commerce-panel workspace-menu-card" key={menu.id}><div className="surface-heading"><div><span className="eyebrow-label">{store?.name ?? 'Store'} · /{menu.handle}{menu.is_default ? ' · DEFAULT' : ''}</span><h2>{menu.title}</h2></div><div className="phase4-inline-form"><span className={`phase4-tag ${menu.status === 'published' ? 'succeeded' : 'pending'}`}>{menu.status}</span>{canManage && <><form action={setNavigationMenuStatusAction}><input type="hidden" name="menu_id" value={menu.id} /><input type="hidden" name="status" value={menu.status === 'published' ? 'draft' : 'published'} /><button className="button-secondary" type="submit">{menu.status === 'published' ? 'Unpublish' : 'Publish menu'}</button></form><form action={deleteNavigationMenuAction}><input type="hidden" name="menu_id" value={menu.id} /><button className="button-outline-danger" type="submit">Delete menu</button></form></>}</div></div>
      {menuLinks.length ? <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>LINK</th><th>DESTINATION</th><th>PARENT</th><th>POSITION</th><th>STATUS</th>{canManage && <th>ACTIONS</th>}</tr></thead><tbody>{[...menuLinks].sort((a, b) => a.position - b.position || a.label.localeCompare(b.label)).map((link) => { const parent = menuLinks.find((entry) => entry.id === link.parent_id); return <tr key={link.id}><td><span style={{ paddingLeft: depthFor(link, menuLinks) * 18 }}>{depthFor(link, menuLinks) ? '↳ ' : ''}<strong>{link.label}</strong></span></td><td><code>{link.href}</code></td><td>{parent?.label ?? 'Top level'}</td><td>{link.position}</td><td><span className={`phase4-tag ${link.status === 'published' ? 'succeeded' : 'pending'}`}>{link.status}</span></td>{canManage && <td><div className="phase4-inline-form"><details className="phase4-details"><summary>Edit</summary><LinkForm menu={menu} links={menuLinks} link={link} /></details><form action={deleteNavigationLinkAction}><input type="hidden" name="link_id" value={link.id} /><button className="button-outline-danger" type="submit">Delete</button></form></div></td>}</tr>; })}</tbody></table></div> : <p className="phase4-empty">No links in this menu yet.</p>}
      {canManage && <details className="phase4-details workspace-add-link"><summary>Add a navigation link</summary><LinkForm menu={menu} links={menuLinks} /></details>}
      {!canManage && <p className="permission-note">Your workspace role can view navigation. Ask an owner or admin to make changes.</p>}
    </section>; })}</div>
  </DashboardShell>;
}
