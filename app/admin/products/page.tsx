export const dynamic = 'force-dynamic';
import Link from 'next/link';
import { requirePlatformAdmin } from '@/lib/platform-admin';

type Product = { id: string; organization_id: string; store_id: string; name: string; description: string; price_minor: number | null; currency: string | null; active: boolean; created_at: string; updated_at: string };
type Search = { q?: string; status?: string; page?: string };
const pageSize = 20;

export default async function PlatformProductsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const params = await searchParams;
  const q = (params.q ?? '').trim().slice(0, 100);
  const status = ['active', 'draft'].includes(params.status ?? '') ? params.status : '';
  const page = Math.max(1, Math.min(10000, Number.parseInt(params.page ?? '1', 10) || 1));
  const { client } = await requirePlatformAdmin();
  const { data: directoryReady, error: directoryError } = await client.rpc('platform_admin_product_directory_ready');
  let query = client.from('merchant_products').select('id,organization_id,store_id,name,description,price_minor,currency,active,created_at,updated_at', { count: 'exact' }).order('created_at', { ascending: false });
  if (q) query = query.ilike('name', `%${q.replace(/[\\%_]/g, (char) => `\\${char}`)}%`);
  if (status === 'active') query = query.eq('active', true);
  if (status === 'draft') query = query.eq('active', false);
  const { data, count, error } = !directoryError && directoryReady === true
    ? await query.range((page - 1) * pageSize, page * pageSize - 1)
    : { data: null, count: null, error: directoryError ?? { message: 'Product directory migration is not available.' } };
  const products = (data ?? []) as Product[];
  const orgResult = products.length ? await client.rpc('platform_search_organizations', { p_query: null, p_limit: 100 }) : { data: [], error: null };
  const orgNames = new Map<string, string>((orgResult.data ?? []).map((org: { organization_id: string; organization_name: string }) => [org.organization_id, org.organization_name]));
  const totalPages = Math.max(1, Math.ceil((count ?? 0) / pageSize));
  const hrefFor = (next: number) => { const nextParams = new URLSearchParams(); if (q) nextParams.set('q', q); if (status) nextParams.set('status', status); nextParams.set('page', String(next)); return `/admin/products?${nextParams.toString()}`; };
  return <>
    <section className="admin-page-heading"><div><span className="admin-eyebrow">MERCHANT CATALOG · READ ONLY</span><h1>Products, <em>across merchants.</em></h1><p>Merchant product records only. This console does not create, edit, publish or delete product listings.</p></div><span className="admin-count-stamp">{error ? 'DATA UNAVAILABLE' : `${(count ?? 0).toLocaleString()} RECORDS`}</span></section>
    <section className="admin-panel">
      <form className="admin-search-form" method="get"><label htmlFor="product-query">Search product name</label><input id="product-query" name="q" type="search" maxLength={100} defaultValue={q} placeholder="Search products…"/><label htmlFor="product-status">Listing state</label><select id="product-status" name="status" defaultValue={status}><option value="">All states</option><option value="active">Active</option><option value="draft">Inactive</option></select><button type="submit">Search</button></form>
      {error ? <div className="admin-empty-inline" role="alert"><span>!</span><div><strong>Merchant product data is unavailable.</strong><small>The platform-wide read policy may not be present in this database yet. No data was accessed through a service-role bypass. Confirm the target project and migration status before any deployment.</small></div></div> : (count ?? 0) > 0 && page > totalPages ? <div className="admin-empty-inline"><span>↗</span><div><strong>This result page is out of range.</strong><small>There are {count} matching records across {totalPages} page(s). <Link href={hrefFor(1)}>Return to the first page</Link>.</small></div></div> : products.length ? <div className="admin-table-scroll"><table className="admin-table"><thead><tr><th>PRODUCT</th><th>MERCHANT</th><th>PRICE</th><th>STATE</th><th>CREATED</th><th/></tr></thead><tbody>{products.map((product) => <tr key={product.id}><td><Link href={`/admin/products/${product.id}`}><strong>{product.name}</strong></Link><small className="tenant-id">{product.id}</small></td><td>{orgNames.get(product.organization_id) ?? 'Merchant name unavailable'}<small className="tenant-id">{product.organization_id}</small></td><td>{product.price_minor === null ? 'Not set' : `${product.currency ?? 'Currency unavailable'} ${(product.price_minor / 100).toFixed(2)}`}</td><td><span className={`admin-state ${product.active ? 'active' : 'inactive'}`}><i/>{product.active ? 'active' : 'inactive'}</span></td><td>{new Date(product.created_at).toLocaleDateString()}</td><td><Link href={`/admin/products/${product.id}`}>Details ↗</Link></td></tr>)}</tbody></table></div> : <div className="admin-empty-inline"><span>▣</span><div><strong>{q || status ? 'No products match these filters.' : 'No merchant product records exist.'}</strong><small>{q || status ? 'Try a different name or listing state.' : 'This is a genuine empty state returned through the platform administrator’s row-level-security policy.'}</small></div></div>}
      {!error && (count ?? 0) > 0 && <nav className="admin-pagination" aria-label="Product result pages"><span>Page {page} of {totalPages} · {(count ?? 0).toLocaleString()} products</span><div>{page > 1 && <Link href={hrefFor(page - 1)}>← Previous</Link>}{page < totalPages && <Link href={hrefFor(page + 1)}>Next →</Link>}</div></nav>}
    </section>
    <div className="admin-security-note"><span>◈</span><p>Cross-tenant product visibility is enforced by an explicit read-only PostgreSQL RLS policy for active platform roles. Tenant members retain their existing organization-scoped policy. No table write grants or service-role credentials are used.</p></div>
  </>;
}
