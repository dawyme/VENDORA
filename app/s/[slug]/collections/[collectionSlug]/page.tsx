import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { supabase } from '@/lib/supabase/server';
import type { PublicStore, StorefrontProduct } from '@/lib/stores/Storefront';
import { PublicContentShell } from '@/lib/stores/PublicContentShell';
import { StoreAnalyticsTracker } from '@/lib/analytics/StoreAnalyticsTracker';
import { formatMoney } from '@/lib/commerce/format';

type CollectionContent = { name: string; slug: string; description: string };
async function loadCollection(storeSlug: string, collectionSlug: string) {
  const client = await supabase({ readOnly: true });
  const [storeResult, collectionResult, productsResult] = await Promise.all([
    client.rpc('get_published_store', { p_slug: storeSlug }),
    client.rpc('get_published_collection', { p_store_slug: storeSlug, p_collection_slug: collectionSlug }),
    client.rpc('get_published_collection_products', { p_store_slug: storeSlug, p_collection_slug: collectionSlug }),
  ]);
  if (storeResult.error || !storeResult.data || typeof storeResult.data !== 'object' || collectionResult.error || !collectionResult.data || typeof collectionResult.data !== 'object') return null;
  const products = Array.isArray(productsResult.data) ? productsResult.data as StorefrontProduct[] : [];
  return { store: storeResult.data as PublicStore, collection: collectionResult.data as CollectionContent, products };
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string; collectionSlug: string }> }): Promise<Metadata> {
  const { slug, collectionSlug } = await params;
  const content = await loadCollection(slug, collectionSlug);
  if (!content) return { title: 'Collection not found · VENDORA', robots: { index: false, follow: false } };
  return { title: `${content.collection.name} · ${content.store.name}`, description: content.collection.description || content.store.seo_description, alternates: { canonical: `/s/${slug}/collections/${collectionSlug}` } };
}

export default async function PublishedCollection({ params }: { params: Promise<{ slug: string; collectionSlug: string }> }) {
  const { slug, collectionSlug } = await params;
  const content = await loadCollection(slug, collectionSlug);
  if (!content) notFound();
  const { store, collection, products } = content;
  return <><StoreAnalyticsTracker storeSlug={store.slug} eventType="page_view" /><PublicContentShell store={store} eyebrow={`${store.name} · COLLECTION`} title={collection.name} description={collection.description || undefined}><div className="collection-public-meta"><span>{products.length} published product{products.length === 1 ? '' : 's'}</span><Link href={`/s/${store.slug}#featured`}>Browse the full collection ↗</Link></div>{products.length ? <div className="shop-product-grid">{products.map((product) => {
    const primary = product.images?.find((image) => image.is_primary) ?? product.images?.[0];
    const imageId = product.primary_image_id ?? primary?.id;
    return <Link className="shop-product-link" href={`/s/${store.slug}/products/${product.slug}`} key={product.slug}><article className="shop-product-card"><div className="shop-product-media">{imageId ? <>
      {/* Product images are served through the existing private-bucket authorization route. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={`/api/storefront/images/${imageId}`} alt={primary?.alt_text || product.name} />
    </> : <span>◇</span>}</div><div className="shop-product-info"><div className="shop-product-title-row"><h3>{product.name}</h3><strong>{formatMoney(product.price_minor, product.currency)}</strong></div>{product.description && <p>{product.description.slice(0, 140)}{product.description.length > 140 ? '…' : ''}</p>}<span className="text-action">View product ↗</span></div></article></Link>;
  })}</div> : <div className="commerce-empty"><span>◇</span><h3>No published products in this collection.</h3><p>The collection is live, but its current products are drafts or have not been assigned yet.</p></div>}</PublicContentShell></>;
}
