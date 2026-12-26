export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../DashboardShell';
import { FlashMessages, EmptyState, formatDateTime } from '../WorkspacePrimitives';
import { deletePageAction, savePageAction, setPageStatusAction } from '../content-actions';

type Store = { id: string; name: string; slug: string };
type Page = { id: string; store_id: string; slug: string; title: string; body: string; seo_title: string; seo_description: string; status: 'draft' | 'published'; updated_at: string };
type Search = { q?: string; status?: string; store?: string; edit?: string; message?: string; saved?: string };

function PageForm({ stores, page }: { stores: Store[]; page?: Page }) {
  return <form action={savePageAction} className="phase4-form-grid workspace-form-grid">
    {page && <input type="hidden" name="page_id" value={page.id} />}
    <label>Store<select name="store_id" required defaultValue={page?.store_id ?? stores[0]?.id}>{stores.map((store) => <option value={store.id} key={store.id}>{store.name}</option>)}</select></label>
    <label>Title<input name="title" required maxLength={160} defaultValue={page?.title ?? ''} placeholder="Our story" /></label>
    <label>URL slug<input name="slug" maxLength={120} defaultValue={page?.slug ?? ''} placeholder="our-story" /></label>
    <label>Status<select name="status" defaultValue={page?.status ?? 'draft'}><option value="draft">Draft</option><option value="published">Published</option></select></label>
    <label className="phase4-wide">Page content<textarea name="body" rows={8} maxLength={20000} defaultValue={page?.body ?? ''} placeholder="Write your page content here. Plain text is rendered safely; no HTML is executed." /></label>
    <label>SEO title<input name="seo_title" maxLength={70} defaultValue={page?.seo_title ?? ''} /></label><label>SEO description<input name="seo_description" maxLength={200} defaultValue={page?.seo_description ?? ''} /></label>
    <button className="button-primary" type="submit">{page ? 'Save page' : 'Create page'} <span>↗</span></button>
  </form>;
}

export default async function PagesPage({ searchParams }: { searchParams: Promise<Search> }) {
  const [{ client, organizationName, user, role }, params] = await Promise.all([requireMerchant(), searchParams]);
  const canManage = role === 'owner' || role === 'admin';
  const q = (params.q ?? '').trim().slice(0, 100);
  const status = ['draft', 'published'].includes(params.status ?? '') ? params.status! : '';
  const [storesResult, pagesResult] = await Promise.all([
    client.from('stores').select('id,name,slug').order('name'),
    client.from('storefront_pages').select('id,store_id,slug,title,body,seo_title,seo_description,status,updated_at').order('updated_at', { ascending: false }),
  ]);
  if (storesResult.error || pagesResult.error) throw new Error('Unable to load storefront pages.');
  const stores = (storesResult.data ?? []) as Store[];
  const storeMap = new Map(stores.map((store) => [store.id, store]));
  let pages = (pagesResult.data ?? []) as Page[];
  if (q) pages = pages.filter((page) => `${page.title} ${page.slug} ${page.body}`.toLowerCase().includes(q.toLowerCase()));
  if (status) pages = pages.filter((page) => page.status === status);
  if (params.store) pages = pages.filter((page) => page.store_id === params.store);

  return <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="Pages">
    <section className="page-intro"><div><span className="eyebrow-label">STOREFRONT CONTENT <i /></span><h1>Pages with <em>purpose.</em></h1><p>Create safe, publishable pages for your story, policies, FAQs and everything your customers need to know.</p></div><div className="intro-actions"><span className="store-count-pill"><b>{pages.length}</b> pages</span></div></section>
    <FlashMessages message={params.message} saved={params.saved} />
    {canManage && <section id="new-page" className="surface-card commerce-panel workspace-create-panel"><div className="surface-heading"><div><span className="eyebrow-label">NEW PAGE</span><h2>Add a storefront page</h2></div><span className="quiet-badge">DRAFTS STAY PRIVATE</span></div>{stores.length ? <PageForm stores={stores} /> : <EmptyState title="Create a storefront first" description="Pages are attached to a storefront." action={<Link className="button-primary" href="/dashboard/stores#new-store">Create a store ↗</Link>} />}</section>}
    <section className="surface-card commerce-panel" style={{ marginTop: 16 }}><div className="surface-heading"><div><span className="eyebrow-label">YOUR PAGES</span><h2>Content library</h2></div><span className="quiet-badge">{canManage ? 'OWNER / ADMIN' : 'READ ONLY'}</span></div>
      <form className="commerce-filter-bar" method="get"><label>Search<input type="search" name="q" defaultValue={q} placeholder="Title, slug or content" /></label><label>Status<select name="status" defaultValue={status}><option value="">All statuses</option><option value="draft">Draft</option><option value="published">Published</option></select></label><label>Store<select name="store" defaultValue={params.store ?? ''}><option value="">All stores</option>{stores.map((store) => <option value={store.id} key={store.id}>{store.name}</option>)}</select></label><button className="button-secondary" type="submit">Apply filters</button></form>
      {pages.length === 0 ? <EmptyState icon="pages" title={q || status || params.store ? 'No pages match these filters.' : 'No custom pages yet.'} description={q || status || params.store ? 'Try clearing a filter or searching for something else.' : 'Create your first page and publish it when it is ready.'} action={canManage && stores.length ? <a className="button-primary" href="#new-page">Create a page ↗</a> : undefined} /> : <div className="workspace-page-grid">{pages.map((page) => { const store = storeMap.get(page.store_id); const editing = params.edit === page.id; return <article className="workspace-page-card" key={page.id}><div className="workspace-page-card-head"><div><span className="eyebrow-label">{store?.name ?? 'Store'} · /{page.slug}</span><h2>{page.title}</h2></div><span className={`phase4-tag ${page.status === 'published' ? 'succeeded' : 'pending'}`}>{page.status}</span></div><p className="workspace-page-excerpt">{page.body ? `${page.body.slice(0, 180)}${page.body.length > 180 ? '…' : ''}` : 'No page content yet.'}</p><small>Updated {formatDateTime(page.updated_at)}</small><div className="phase4-inline-form workspace-card-actions">{page.status === 'published' && store && <Link className="button-secondary" href={`/s/${store.slug}/pages/${page.slug}`} target="_blank">View page ↗</Link>}{canManage && <><a className="button-secondary" href={editing ? '#page-editor' : `?edit=${page.id}#page-editor`}>{editing ? 'Editing' : 'Edit page'}</a><form action={setPageStatusAction}><input type="hidden" name="page_id" value={page.id} /><input type="hidden" name="status" value={page.status === 'published' ? 'draft' : 'published'} /><button className="button-secondary" type="submit">{page.status === 'published' ? 'Unpublish' : 'Publish'}</button></form><form action={deletePageAction}><input type="hidden" name="page_id" value={page.id} /><button className="button-outline-danger" type="submit">Delete</button></form></>}</div>{canManage && editing && <div id="page-editor" className="workspace-inline-editor"><div className="surface-heading"><div><span className="eyebrow-label">EDIT PAGE</span><h2>{page.title}</h2></div></div><PageForm stores={stores} page={page} /></div>}</article>; })}</div>}
    </section>
  </DashboardShell>;
}
