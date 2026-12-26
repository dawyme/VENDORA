export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../DashboardShell';
import { FlashMessages, EmptyState } from '../WorkspacePrimitives';
import { deleteCollectionAction, saveCollectionAction, setCollectionStatusAction } from '../content-actions';

type Store = { id: string; name: string; slug: string };
type Collection = { id: string; store_id: string; name: string; slug: string; kind: string; status: string; description: string; updated_at: string };
type Search = { q?: string; status?: string; store?: string; message?: string; saved?: string };

export default async function CollectionsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const [{ client, organizationId, organizationName, user, role }, params] = await Promise.all([requireMerchant(), searchParams]);
  const canManage = role === 'owner' || role === 'admin';
  const q = (params.q ?? '').trim().slice(0, 100);
  const status = ['draft', 'published'].includes(params.status ?? '') ? params.status! : '';
  const [storesResult, collectionsResult] = await Promise.all([
    client.from('stores').select('id,name,slug').order('name'),
    client.from('collections').select('id,store_id,name,slug,kind,status,description,updated_at').order('updated_at', { ascending: false }),
  ]);
  if (storesResult.error || collectionsResult.error) throw new Error('Unable to load collections.');
  const stores = (storesResult.data ?? []) as Store[];
  let collections = (collectionsResult.data ?? []) as Collection[];
  if (q) {
    const needle = q.toLowerCase();
    collections = collections.filter((collection) => `${collection.name} ${collection.slug} ${collection.description}`.toLowerCase().includes(needle));
  }
  if (status) collections = collections.filter((collection) => collection.status === status);
  const storeFilter = params.store ?? '';
  if (storeFilter) collections = collections.filter((collection) => collection.store_id === storeFilter);
  const storeMap = new Map(stores.map((store) => [store.id, store]));
  const counts = new Map<string, number>();
  await Promise.all(collections.map(async (collection) => {
    const { data, error } = await client.rpc('get_collection_products', { p_collection_id: collection.id, p_organization_id: organizationId });
    if (!error && Array.isArray(data)) counts.set(collection.id, data.length);
  }));

  return <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="Collections">
    <section className="page-intro"><div><span className="eyebrow-label">CURATED CATALOG <i /></span><h1>Collections, <em>your way.</em></h1><p>Build manual edits or rule-based collections, assign products, sort the edit and publish when ready.</p></div><div className="intro-actions"><span className="store-count-pill"><b>{collections.length}</b> collections</span></div></section>
    <FlashMessages message={params.message} saved={params.saved} />
    {canManage && <section id="new-collection" className="surface-card commerce-panel workspace-create-panel">
      <div className="surface-heading"><div><span className="eyebrow-label">NEW COLLECTION</span><h2>Start a new edit</h2></div><span className="quiet-badge">PRIVATE DRAFT BY DEFAULT</span></div>
      {stores.length === 0 ? <EmptyState title="Create a storefront first" description="Collections belong to a store. Create a storefront, then return to assign products." action={<Link className="button-primary" href="/dashboard/stores#new-store">Create a store ↗</Link>} /> : <form action={saveCollectionAction} className="phase4-form-grid workspace-form-grid">
        <label>Store<select name="store_id" required>{stores.map((store) => <option value={store.id} key={store.id}>{store.name}</option>)}</select></label>
        <label>Name<input name="name" required maxLength={120} placeholder="Weekend edit" /></label>
        <label>URL slug<input name="slug" maxLength={120} placeholder="weekend-edit" /></label>
        <label>Type<select name="kind" defaultValue="manual"><option value="manual">Manual assignment</option><option value="automated">Automated rules</option></select></label>
        <label>Status<select name="status" defaultValue="draft"><option value="draft">Draft</option><option value="published">Published</option></select></label>
        <label>Position<input name="position" type="number" min={0} defaultValue={0} /></label>
        <label className="phase4-wide">Description<textarea name="description" rows={2} maxLength={1000} placeholder="A short note about this collection" /></label>
        <fieldset className="phase4-wide workspace-rule-fields"><legend>Automated rule fields <small>(used only for automated collections)</small></legend><div className="phase4-form-grid">
          <label>Product status<select name="product_status" defaultValue="any"><option value="any">Any status</option><option value="published">Published</option><option value="draft">Draft</option></select></label>
          <label>Minimum price<input name="price_min" inputMode="decimal" placeholder="0.00" /></label>
          <label>Maximum price<input name="price_max" inputMode="decimal" placeholder="No maximum" /></label>
          <label>SKU prefix<input name="sku_prefix" maxLength={100} placeholder="SUMMER" /></label>
          <label className="phase4-wide">Name contains<input name="name_contains" maxLength={100} placeholder="Linen" /></label>
        </div></fieldset>
        <button className="button-primary" type="submit">Create collection <span>＋</span></button>
      </form>}
    </section>}

    <section className="surface-card commerce-panel" style={{ marginTop: 16 }}>
      <div className="surface-heading"><div><span className="eyebrow-label">YOUR EDITS</span><h2>Collections</h2></div><span className="quiet-badge">{canManage ? 'OWNER / ADMIN' : 'READ ONLY'}</span></div>
      <form className="commerce-filter-bar" method="get">
        <label>Search<input type="search" name="q" defaultValue={q} placeholder="Name, slug or description" /></label>
        <label>Status<select name="status" defaultValue={status}><option value="">All statuses</option><option value="draft">Draft</option><option value="published">Published</option></select></label>
        <label>Store<select name="store" defaultValue={storeFilter}><option value="">All stores</option>{stores.map((store) => <option value={store.id} key={store.id}>{store.name}</option>)}</select></label>
        <button className="button-secondary" type="submit">Apply filters</button>
      </form>
      {collections.length === 0 ? <EmptyState icon="collections" title={q || status || storeFilter ? 'No collections match these filters.' : 'No collections yet.'} description={q || status || storeFilter ? 'Try a broader search or clear a filter.' : 'Create a manual edit or let product rules build a collection for you.'} action={canManage && stores.length ? <a className="button-primary" href="#new-collection">Create collection ↗</a> : undefined} /> : <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>COLLECTION</th><th>STORE</th><th>TYPE</th><th>PRODUCTS</th><th>STATUS</th><th>ACTIONS</th></tr></thead><tbody>
        {collections.map((collection) => <tr key={collection.id}><td><Link href={`/dashboard/collections/${collection.id}`}><strong>{collection.name}</strong></Link><small>/{collection.slug} · updated {new Date(collection.updated_at).toLocaleDateString()}</small></td><td>{storeMap.get(collection.store_id)?.name ?? 'Unknown store'}</td><td>{collection.kind === 'automated' ? 'Automated rules' : 'Manual assignment'}</td><td><strong>{counts.get(collection.id) ?? 0}</strong><small>products in this edit</small></td><td><span className={`phase4-tag ${collection.status === 'published' ? 'succeeded' : 'pending'}`}>{collection.status}</span></td><td><div className="phase4-inline-form"><Link className="text-action" href={`/dashboard/collections/${collection.id}`}>Manage ↗</Link>{canManage && <><form action={setCollectionStatusAction}><input type="hidden" name="collection_id" value={collection.id} /><input type="hidden" name="status" value={collection.status === 'published' ? 'draft' : 'published'} /><button className="button-secondary" type="submit">{collection.status === 'published' ? 'Unpublish' : 'Publish'}</button></form><form action={deleteCollectionAction}><input type="hidden" name="collection_id" value={collection.id} /><button className="button-outline-danger" type="submit">Delete</button></form></>}</div></td></tr>)}
      </tbody></table></div>}
    </section>
  </DashboardShell>;
}
