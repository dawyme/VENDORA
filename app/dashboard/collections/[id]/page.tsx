export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../../DashboardShell';
import { FlashMessages, EmptyState, formatDateTime } from '../../WorkspacePrimitives';
import { deleteCollectionAction, saveCollectionAction, saveCollectionProductsAction, setCollectionStatusAction } from '../../content-actions';
import { formatMoney } from '@/lib/commerce/format';

type Collection = { id: string; store_id: string; name: string; slug: string; description: string; kind: 'manual' | 'automated'; rule: Record<string, unknown>; status: 'draft' | 'published'; position: number; updated_at: string };
type Product = { id: string; name: string; slug: string; status: string; price_minor: number | null; currency: string | null };
type AssignedProduct = Product & { position: number };

export default async function CollectionDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ message?: string; saved?: string }> }) {
  const [{ id }, query, merchant] = await Promise.all([params, searchParams, requireMerchant()]);
  const { client, organizationId, organizationName, user, role } = merchant;
  const { data: collection, error } = await client.from('collections').select('*').eq('id', id).eq('organization_id', organizationId).maybeSingle();
  if (error) throw new Error('Unable to load this collection.');
  if (!collection) notFound();
  const item = collection as Collection;
  const canManage = role === 'owner' || role === 'admin';
  const [storeResult, productsResult, assignedResult] = await Promise.all([
    client.from('stores').select('id,name,slug').eq('id', item.store_id).maybeSingle(),
    client.from('merchant_products').select('id,name,slug,status,price_minor,currency').eq('store_id', item.store_id).eq('organization_id', organizationId).order('name'),
    client.rpc('get_collection_products', { p_collection_id: item.id, p_organization_id: organizationId }),
  ]);
  if (storeResult.error || productsResult.error || assignedResult.error) throw new Error('Unable to load collection products.');
  const store = storeResult.data as { id: string; name: string; slug: string } | null;
  const products = (productsResult.data ?? []) as Product[];
  const assigned = Array.isArray(assignedResult.data) ? assignedResult.data as AssignedProduct[] : [];
  const assignedIds = new Set(assigned.map((product) => product.id));
  const rule = item.rule ?? {};

  return <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="Collection details">
    <div className="builder-breadcrumbs"><Link href="/dashboard/collections">Collections</Link><span>/</span><strong>{item.name}</strong><span className={`phase4-tag ${item.status === 'published' ? 'succeeded' : 'pending'}`}>{item.status}</span></div>
    <section className="page-intro"><div><span className="eyebrow-label">COLLECTION WORKSPACE <i /></span><h1>{item.name}<span className="title-slug">/{item.slug}</span></h1><p>{item.description || 'Organize your catalog into a focused edit.'}</p></div><div className="intro-actions">{store && item.status === 'published' && <Link className="button-secondary" href={`/s/${store.slug}/collections/${item.slug}`} target="_blank">View collection ↗</Link>}{canManage && <form action={setCollectionStatusAction}><input type="hidden" name="collection_id" value={item.id} /><input type="hidden" name="status" value={item.status === 'published' ? 'draft' : 'published'} /><button className="button-primary" type="submit">{item.status === 'published' ? 'Unpublish' : 'Publish collection'} <span>↗</span></button></form>}</div></section>
    <FlashMessages message={query.message} saved={query.saved} />
    <div className="phase4-grid"><article className="phase4-metric"><small>Products</small><strong>{assigned.length}</strong><span>{item.kind === 'manual' ? 'manually assigned' : 'matched by rules'}</span></article><article className="phase4-metric"><small>Type</small><strong>{item.kind === 'manual' ? 'Manual' : 'Automated'}</strong><span>{item.kind === 'manual' ? 'you control the order' : 'updates with catalog rules'}</span></article><article className="phase4-metric"><small>Store</small><strong>{store?.name ?? '—'}</strong><span>tenant-scoped catalog</span></article><article className="phase4-metric"><small>Last updated</small><strong>{formatDateTime(item.updated_at)}</strong><span>private workspace record</span></article></div>

    {canManage && <section className="surface-card commerce-panel"><div className="surface-heading"><div><span className="eyebrow-label">COLLECTION SETTINGS</span><h2>Edit this collection</h2></div><span className="quiet-badge">OWNER / ADMIN</span></div><form action={saveCollectionAction} className="phase4-form-grid workspace-form-grid">
      <input type="hidden" name="collection_id" value={item.id} /><input type="hidden" name="store_id" value={item.store_id} />
      <label>Name<input name="name" defaultValue={item.name} required maxLength={120} /></label><label>URL slug<input name="slug" defaultValue={item.slug} maxLength={120} /></label>
      <label>Type<select name="kind" defaultValue={item.kind}><option value="manual">Manual assignment</option><option value="automated">Automated rules</option></select></label><label>Status<select name="status" defaultValue={item.status}><option value="draft">Draft</option><option value="published">Published</option></select></label><label>Position<input name="position" type="number" min={0} defaultValue={item.position} /></label>
      <label className="phase4-wide">Description<textarea name="description" rows={2} maxLength={1000} defaultValue={item.description} /></label>
      <fieldset className="phase4-wide workspace-rule-fields"><legend>Automated rule fields <small>(only used for automated collections)</small></legend><div className="phase4-form-grid">
        <label>Product status<select name="product_status" defaultValue={String(rule.product_status ?? 'any')}><option value="any">Any status</option><option value="published">Published</option><option value="draft">Draft</option></select></label>
        <label>Minimum price<input name="price_min" inputMode="decimal" defaultValue={typeof rule.price_min_minor === 'number' ? (rule.price_min_minor / 100).toFixed(2) : ''} /></label><label>Maximum price<input name="price_max" inputMode="decimal" defaultValue={typeof rule.price_max_minor === 'number' ? (rule.price_max_minor / 100).toFixed(2) : ''} /></label><label>SKU prefix<input name="sku_prefix" defaultValue={String(rule.sku_prefix ?? '')} maxLength={100} /></label><label className="phase4-wide">Name contains<input name="name_contains" defaultValue={String(rule.name_contains ?? '')} maxLength={100} /></label>
      </div></fieldset><button className="button-primary" type="submit">Save collection settings</button>
    </form></section>}

    <section className="surface-card commerce-panel" style={{ marginTop: 16 }}><div className="surface-heading"><div><span className="eyebrow-label">{item.kind === 'manual' ? 'MANUAL ASSIGNMENT' : 'RULE MATCHES'}</span><h2>{item.kind === 'manual' ? 'Products in this edit' : 'Products matched by your rules'}</h2></div><span className="quiet-badge">{assigned.length} PRODUCTS</span></div>
      {item.kind === 'manual' && canManage ? <form action={saveCollectionProductsAction}><input type="hidden" name="collection_id" value={item.id} />{products.length === 0 ? <EmptyState title="No products in this store" description="Add a product before assigning it to this collection." action={<Link className="button-primary" href="/dashboard/products/new">Add a product ↗</Link>} /> : <><div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>ASSIGN</th><th>PRODUCT</th><th>STATUS</th><th>PRICE</th><th>POSITION</th></tr></thead><tbody>{products.map((product) => <tr key={product.id}><td><input type="checkbox" name="product_ids" value={product.id} defaultChecked={assignedIds.has(product.id)} aria-label={`Assign ${product.name}`} /></td><td><Link href={`/dashboard/products/${product.id}`}><strong>{product.name}</strong></Link><small>/{product.slug}</small></td><td><span className={`phase4-tag ${product.status === 'published' ? 'succeeded' : 'pending'}`}>{product.status}</span></td><td>{formatMoney(product.price_minor, product.currency ?? 'USD')}</td><td><input className="workspace-position-input" type="number" min={0} name={`position_${product.id}`} defaultValue={assigned.find((entry) => entry.id === product.id)?.position ?? 0} aria-label={`Position for ${product.name}`} /></td></tr>)}</tbody></table></div><button className="button-primary" type="submit">Save assignments and sorting <span>↗</span></button></>}</form> : assigned.length ? <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>POSITION</th><th>PRODUCT</th><th>STATUS</th><th>PRICE</th></tr></thead><tbody>{[...assigned].sort((a, b) => a.position - b.position).map((product) => <tr key={product.id}><td>{product.position + 1}</td><td><Link href={`/dashboard/products/${product.id}`}><strong>{product.name}</strong></Link><small>/{product.slug}</small></td><td><span className={`phase4-tag ${product.status === 'published' ? 'succeeded' : 'pending'}`}>{product.status}</span></td><td>{formatMoney(product.price_minor, product.currency ?? 'USD')}</td></tr>)}</tbody></table></div> : <EmptyState title="No matching products" description={item.kind === 'automated' ? 'Try widening the rule fields or add products to this store.' : 'Assign products using the form above.'} />}
      {!canManage && <p className="permission-note">Your workspace role can view this collection. Ask an owner or admin to change assignments.</p>}
    </section>
    {canManage && <section className="surface-card commerce-panel workspace-danger-zone"><div><span className="eyebrow-label">DELETE COLLECTION</span><h2>Remove this edit</h2><p>Deleting a collection never deletes its products, orders or customer records.</p></div><form action={deleteCollectionAction}><input type="hidden" name="collection_id" value={item.id} /><button className="button-outline-danger" type="submit">Delete collection</button></form></section>}
  </DashboardShell>;
}
