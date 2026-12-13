export const dynamic = 'force-dynamic';
import Link from 'next/link';
import { requirePlatformAdmin } from '@/lib/platform-admin';

type Props = { searchParams: Promise<{ q?: string }> };
type Organization = { organization_id: string; organization_name: string; tenant_status: string; member_count: number; store_count: number };
type Account = { user_id: string; email: string; display_name: string | null; platform_role: string | null; account_status: string };
type Product = { id: string; organization_id: string; name: string; active: boolean };

export default async function PlatformSearch({ searchParams }: Props) {
  const { q: rawQuery = '' } = await searchParams;
  const q = rawQuery.trim().slice(0, 100);
  const { client } = await requirePlatformAdmin();
  const [orgResult, userResult, directoryResult] = q ? await Promise.all([
    client.rpc('platform_search_organizations', { p_query: q, p_limit: 25 }),
    client.rpc('platform_search_users', { p_query: q, p_limit: 25 }),
    client.rpc('platform_admin_product_directory_ready'),
  ]) : [{ data: [], error: null }, { data: [], error: null }, { data: false, error: null }];
  const productResult = q && !directoryResult.error && directoryResult.data === true
    ? await client.from('merchant_products').select('id,organization_id,name,active').ilike('name', `%${q.replace(/[\\%_]/g, (char) => `\\${char}`)}%`).order('created_at', { ascending: false }).limit(25)
    : null;
  const organizations = (orgResult.data ?? []) as Organization[];
  const accounts = (userResult.data ?? []) as Account[];
  const products = (productResult?.data ?? []) as Product[];
  return <>
    <section className="admin-page-heading"><div><span className="admin-eyebrow">COMMAND CENTRE SEARCH</span><h1>Find across <em>VENDORA.</em></h1><p>Search authorized merchant, account and product records from one place.</p></div><span className="admin-count-stamp">{q ? 'LIVE DATABASE RESULTS' : 'SEARCH READY'}</span></section>
    <section className="admin-panel global-search-panel"><form method="get" className="admin-global-search-page"><label htmlFor="platform-search-query">Search platform records</label><div><span aria-hidden="true">⌕</span><input id="platform-search-query" name="q" type="search" maxLength={100} defaultValue={q} autoFocus placeholder="Merchant, email, display name or product"/><button type="submit">Search</button></div></form></section>
    {!q ? <section className="admin-empty-state"><span>⌕</span><h2>Search platform records</h2><p>Results are scoped to the current authenticated platform administrator and use the database’s allowlisted search queries and RLS policies.</p></section> : <div className="admin-search-results-grid">
      <section className="admin-panel"><div className="admin-panel-heading"><div><span className="admin-eyebrow">MERCHANTS</span><h2>Organizations</h2></div><span className="admin-count-stamp">{orgResult.error ? 'UNAVAILABLE' : organizations.length}</span></div>{orgResult.error ? <div className="admin-empty-inline" role="alert"><span>!</span><div><strong>Merchant search unavailable.</strong><small>Verify the platform search function and database access.</small></div></div> : organizations.length ? <div className="admin-global-result-list">{organizations.map((org) => <Link href={`/admin/tenants/${org.organization_id}`} key={org.organization_id}><span className="tenant-avatar">{org.organization_name.slice(0, 1).toUpperCase()}</span><span><strong>{org.organization_name}</strong><small>{org.tenant_status} · {org.member_count} users · {org.store_count} stores</small></span><i>↗</i></Link>)}</div> : <div className="admin-empty-inline"><span>▦</span><div><strong>No merchants match “{q}”.</strong><small>Search organization names.</small></div></div>}</section>
      <section className="admin-panel"><div className="admin-panel-heading"><div><span className="admin-eyebrow">IDENTITY</span><h2>Users</h2></div><span className="admin-count-stamp">{userResult.error ? 'UNAVAILABLE' : accounts.length}</span></div>{userResult.error ? <div className="admin-empty-inline" role="alert"><span>!</span><div><strong>User search unavailable.</strong><small>Verify the platform search function and database access.</small></div></div> : accounts.length ? <div className="admin-global-result-list">{accounts.map((account) => <Link href={`/admin/users?q=${encodeURIComponent(account.email)}`} key={account.user_id}><span className="user-row-avatar">{(account.display_name?.[0] ?? account.email[0] ?? '?').toUpperCase()}</span><span><strong>{account.display_name || account.email}</strong><small>{account.email} · {account.platform_role ?? account.account_status}</small></span><i>↗</i></Link>)}</div> : <div className="admin-empty-inline"><span>♙</span><div><strong>No users match “{q}”.</strong><small>Search email addresses and optional profile names.</small></div></div>}</section>
      <section className="admin-panel"><div className="admin-panel-heading"><div><span className="admin-eyebrow">CATALOG</span><h2>Merchant products</h2></div><span className="admin-count-stamp">{!directoryResult.error && directoryResult.data === true && !productResult?.error ? products.length : 'UNAVAILABLE'}</span></div>{directoryResult.error || directoryResult.data !== true || productResult?.error ? <div className="admin-empty-inline"><span>i</span><div><strong>Product directory unavailable.</strong><small>The required read-only RLS migration is not present or the database did not permit the query.</small></div></div> : products.length ? <div className="admin-global-result-list">{products.map((product) => <Link href={`/admin/products/${product.id}`} key={product.id}><span className="product-result-mark">▣</span><span><strong>{product.name}</strong><small>{product.active ? 'Active' : 'Inactive'} · merchant {product.organization_id.slice(0, 8)}</small></span><i>↗</i></Link>)}</div> : <div className="admin-empty-inline"><span>▣</span><div><strong>No products match “{q}”.</strong><small>Search merchant product names.</small></div></div>}</section>
    </div>}
  </>;
}
