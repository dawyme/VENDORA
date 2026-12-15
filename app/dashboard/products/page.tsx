export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../DashboardShell';
import { escapeIlike, formatMoney, isUuid, safePage } from '@/lib/commerce/format';
import { isMissingRpc } from '@/lib/plan-availability.mjs';

type ProductRow = {
  id: string;
  store_id: string;
  name: string;
  slug: string;
  sku: string | null;
  price_minor: number | null;
  currency: string | null;
  status: 'draft' | 'published' | 'archived';
  track_inventory: boolean;
  updated_at: string;
};

type Search = { q?: string; status?: string; store?: string; sort?: string; page?: string; message?: string };
const PAGE_SIZE = 20;

export default async function ProductsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const [{ client, organizationName, user, role }, params] = await Promise.all([requireMerchant(), searchParams]);
  const q = (params.q ?? '').trim().slice(0, 100);
  const status = ['draft', 'published', 'archived'].includes(params.status ?? '') ? params.status! : '';
  const storeFilter = isUuid(params.store) ? params.store : '';
  const sort = ['newest', 'updated', 'name', 'price_asc', 'price_desc'].includes(params.sort ?? '') ? params.sort! : 'updated';
  const page = safePage(params.page);
  const canManage = role === 'owner' || role === 'admin';

  let query = client
    .from('merchant_products')
    .select('id, store_id, name, slug, sku, price_minor, currency, status, track_inventory, updated_at', { count: 'exact' });

  if (q) {
    const safe = escapeIlike(q);
    query = query.or(`name.ilike.%${safe}%,sku.ilike.%${safe}%,slug.ilike.%${safe}%`);
  }
  if (status) query = query.eq('status', status);
  if (storeFilter) query = query.eq('store_id', storeFilter);

  if (sort === 'newest') query = query.order('created_at', { ascending: false });
  else if (sort === 'name') query = query.order('name', { ascending: true });
  else if (sort === 'price_asc') query = query.order('price_minor', { ascending: true, nullsFirst: false });
  else if (sort === 'price_desc') query = query.order('price_minor', { ascending: false, nullsFirst: false });
  else query = query.order('updated_at', { ascending: false });

  const [productsResult, storesResult, planResult] = await Promise.all([
    query.range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1),
    client.from('stores').select('id, name, slug, status').order('created_at', { ascending: false }),
    client.rpc('merchant_plan_summary'),
  ]);

  if (productsResult.error || storesResult.error) throw new Error('Unable to load products.');
  const planMissing = Boolean(planResult.error && isMissingRpc(planResult.error, 'merchant_plan_summary'));
  if (planResult.error && !planMissing) throw new Error('Unable to load plan quota.');

  const products = (productsResult.data ?? []) as ProductRow[];
  const productIds = products.map((p) => p.id);
  const storeMap = new Map((storesResult.data ?? []).map((s) => [s.id, s]));

  const [variantsResult, imagesResult] = productIds.length
    ? await Promise.all([
        client.from('product_variants').select('product_id, stock_quantity, status').in('product_id', productIds).eq('status', 'active'),
        client.from('product_images').select('id, product_id, is_primary, sort_order').in('product_id', productIds).order('is_primary', { ascending: false }).order('sort_order', { ascending: true }),
      ])
    : [{ data: [], error: null }, { data: [], error: null }];

  const variantStats = new Map<string, { count: number; totalStock: number }>();
  for (const row of variantsResult.data ?? []) {
    const prev = variantStats.get(row.product_id) ?? { count: 0, totalStock: 0 };
    variantStats.set(row.product_id, { count: prev.count + 1, totalStock: prev.totalStock + Number(row.stock_quantity ?? 0) });
  }
  const primaryImage = new Map<string, string>();
  for (const img of imagesResult.data ?? []) {
    if (!primaryImage.has(img.product_id)) primaryImage.set(img.product_id, img.id);
  }

  const plan = planResult.data as {
    plan?: { name?: string };
    limits?: { products?: number };
    usage?: { products?: number; archived_products?: number };
  } | null;
  const productLimit = Number.isInteger(Number(plan?.limits?.products)) ? Number(plan!.limits!.products) : null;
  const activeUsed = Number(plan?.usage?.products ?? 0);
  const archivedCount = Number(plan?.usage?.archived_products ?? 0);
  const limitReached = productLimit !== null && activeUsed >= productLimit;

  const totalCount = productsResult.count ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
  const hrefFor = (nextPage: number) => {
    const sp = new URLSearchParams();
    if (q) sp.set('q', q);
    if (status) sp.set('status', status);
    if (storeFilter) sp.set('store', storeFilter);
    if (sort !== 'updated') sp.set('sort', sort);
    sp.set('page', String(nextPage));
    return `/dashboard/products?${sp.toString()}`;
  };

  return (
    <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="Products">
      <section className="page-intro">
        <div>
          <span className="eyebrow-label">MERCHANT CATALOG <i /></span>
          <h1>Products &amp; <em>variants.</em></h1>
          <p>Create drafts, manage options and SKUs, track inventory, and publish only what is ready.</p>
        </div>
        <div className="intro-actions">
          {productLimit !== null && (
            <span className="store-count-pill">
              <b>{activeUsed} / {productLimit}</b> active{archivedCount > 0 ? ` · ${archivedCount} archived` : ''}
            </span>
          )}
          {canManage ? (
            limitReached ? (
              <Link className="button-secondary" href="/dashboard/plan">Product limit reached ↗</Link>
            ) : (
              <Link className="button-primary" href="/dashboard/products/new">New product <span>＋</span></Link>
            )
          ) : (
            <span className="quiet-badge">READ-ONLY STAFF ACCESS</span>
          )}
        </div>
      </section>

      {params.message && <div className="status-toast" role="status"><span>!</span>{params.message}</div>}

      <section className="surface-card commerce-panel">
        <form className="commerce-filter-bar" method="get">
          <label>
            Search
            <input name="q" type="search" maxLength={100} defaultValue={q} placeholder="Name, SKU, or slug…" />
          </label>
          <label>
            Status
            <select name="status" defaultValue={status}>
              <option value="">All statuses</option>
              <option value="draft">Draft</option>
              <option value="published">Published</option>
              <option value="archived">Archived</option>
            </select>
          </label>
          <label>
            Store
            <select name="store" defaultValue={storeFilter}>
              <option value="">All stores</option>
              {(storesResult.data ?? []).map((store) => (
                <option key={store.id} value={store.id}>{store.name}</option>
              ))}
            </select>
          </label>
          <label>
            Sort
            <select name="sort" defaultValue={sort}>
              <option value="updated">Recently updated</option>
              <option value="newest">Newest created</option>
              <option value="name">Name (A–Z)</option>
              <option value="price_asc">Price (Low–High)</option>
              <option value="price_desc">Price (High–Low)</option>
            </select>
          </label>
          <button type="submit" className="button-secondary">Apply</button>
        </form>

        {products.length ? (
          <div className="commerce-table-wrap">
            <table className="commerce-table">
              <thead>
                <tr>
                  <th>PRODUCT</th>
                  <th>STORE</th>
                  <th>SKU</th>
                  <th>PRICE</th>
                  <th>VARIANTS &amp; STOCK</th>
                  <th>STATUS</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {products.map((product) => {
                  const store = storeMap.get(product.store_id);
                  const stats = variantStats.get(product.id) ?? { count: 0, totalStock: 0 };
                  const thumbId = primaryImage.get(product.id);
                  return (
                    <tr key={product.id}>
                      <td>
                        <Link href={`/dashboard/products/${product.id}`} className="commerce-product-cell">
                          {thumbId ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={`/api/commerce/images/${thumbId}`} alt="" className="commerce-thumb" />
                          ) : (
                            <span className="commerce-thumb placeholder">◇</span>
                          )}
                          <span>
                            <strong>{product.name}</strong>
                            <small>/{product.slug}</small>
                          </span>
                        </Link>
                      </td>
                      <td>{store?.name ?? 'Unknown store'}</td>
                      <td><code>{product.sku ?? '—'}</code></td>
                      <td>{formatMoney(product.price_minor, product.currency ?? 'USD')}</td>
                      <td>
                        <strong>{stats.count}</strong> variant{stats.count === 1 ? '' : 's'}
                        <small>{product.track_inventory ? `${stats.totalStock} units` : 'Untracked'}</small>
                      </td>
                      <td>
                        <span className={`store-status ${product.status}`}><i />{product.status}</span>
                      </td>
                      <td>
                        <Link className="text-action" href={`/dashboard/products/${product.id}`}>
                          {canManage ? 'Manage ↗' : 'View ↗'}
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="commerce-empty">
            <span>◇</span>
            <h3>{q || status || storeFilter ? 'No products match your filters.' : 'No products yet.'}</h3>
            <p>
              {q || status || storeFilter
                ? 'Try clearing or widening your search filters.'
                : storesResult.data?.length
                  ? 'Create your first draft product to configure variants, images, and stock.'
                  : 'Create a storefront first, then add products to it.'}
            </p>
            {canManage && !q && !status && !storeFilter && (
              <Link className="button-primary" href={storesResult.data?.length ? '/dashboard/products/new' : '/dashboard/stores#new-store'}>
                {storesResult.data?.length ? 'Create product' : 'Create a store'} <span>↗</span>
              </Link>
            )}
          </div>
        )}

        {totalCount > 0 && (
          <nav className="commerce-pagination" aria-label="Product pages">
            <span>Page {page} of {totalPages} · {totalCount} product{totalCount === 1 ? '' : 's'}</span>
            <div>
              {page > 1 && <Link className="button-secondary" href={hrefFor(page - 1)}>← Previous</Link>}
              {page < totalPages && <Link className="button-secondary" href={hrefFor(page + 1)}>Next →</Link>}
            </div>
          </nav>
        )}
      </section>
    </DashboardShell>
  );
}
