export const dynamic = 'force-dynamic';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requirePlatformAdmin } from '@/lib/platform-admin';

type Product = { id: string; organization_id: string; store_id: string; name: string; description: string; price_minor: number | null; currency: string | null; active: boolean; created_at: string; updated_at: string };
export default async function PlatformProductDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const { client } = await requirePlatformAdmin();
  const { data: directoryReady, error: directoryError } = await client.rpc('platform_admin_product_directory_ready');
  const { data, error } = !directoryError && directoryReady === true
    ? await client.from('merchant_products').select('id,organization_id,store_id,name,description,price_minor,currency,active,created_at,updated_at').eq('id', id).maybeSingle()
    : { data: null, error: directoryError ?? { message: 'Product directory migration is not available.' } };
  const product = data as Product | null;
  const merchantResult = product ? await client.rpc('platform_search_organizations', { p_query: null, p_limit: 100 }) : { data: [], error: null };
  const merchant = (merchantResult.data ?? []).find((org: { organization_id: string }) => org.organization_id === product?.organization_id);
  return <>
    <section className="admin-page-heading"><div><span className="admin-eyebrow"><Link href="/admin/products">PRODUCT DIRECTORY</Link> / DETAILS</span><h1>{product?.name ?? 'Product record'}</h1><p>Read-only detail from the merchant product table, subject to active platform-role authorization and row-level security.</p></div><Link className="role-chip" href="/admin/products">← Product list</Link></section>
    {error ? <section className="admin-panel" role="alert"><h2>Product details unavailable</h2><p>The database read failed. No privileged key or tenant-policy bypass was used.</p></section> : !product ? <section className="admin-panel"><h2>Product not found or not visible</h2><p>This record does not exist in the current database or is not visible under the current database authorization.</p></section> : <section className="admin-panel"><div className="admin-panel-heading"><div><span className="admin-eyebrow">LISTING DETAILS</span><h2>{product.name}</h2><p>{product.description || 'No description recorded.'}</p></div><span className={`admin-state ${product.active ? 'active' : 'inactive'}`}><i/>{product.active ? 'active' : 'inactive'}</span></div><div className="admin-table-scroll"><table className="admin-table"><tbody>
      <tr><th scope="row">Merchant</th><td>{merchant?.organization_name ?? 'Merchant name unavailable'} · {product.organization_id}</td></tr>
      <tr><th scope="row">Store ID</th><td>{product.store_id}</td></tr>
      <tr><th scope="row">Price</th><td>{product.price_minor === null ? 'Not set' : `${product.currency ?? 'Currency unavailable'} ${(product.price_minor / 100).toFixed(2)}`}</td></tr>
      <tr><th scope="row">Created</th><td>{new Date(product.created_at).toLocaleString()}</td></tr>
      <tr><th scope="row">Last updated</th><td>{new Date(product.updated_at).toLocaleString()}</td></tr>
      <tr><th scope="row">Product ID</th><td>{product.id}</td></tr>
    </tbody></table></div></section>}
    <div className="admin-security-note"><span>◈</span><p>Product management mutations and publishing are not implemented here. This page is a read-only platform view.</p></div>
  </>;
}
