import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { supabase } from '@/lib/supabase/server';
import type { PublicStore, StorefrontProduct } from '@/lib/stores/Storefront';
import { StorefrontRenderer } from '@/lib/themes/StorefrontRenderer';
import { isMissingRpc } from '@/lib/plan-availability.mjs';
import { StoreAnalyticsTracker } from '@/lib/analytics/StoreAnalyticsTracker';

async function loadStore(slug: string): Promise<PublicStore | null> {
  const client = await supabase({ readOnly: true });
  const { data, error } = await client.rpc('get_published_store', { p_slug: slug });
  if (error || !data || typeof data !== 'object') return null;
  return data as PublicStore;
}

async function loadPublishedProducts(slug: string, query = ''): Promise<StorefrontProduct[]> {
  const client = await supabase({ readOnly: true });
  const { data, error } = await client.rpc('get_published_store_products', { p_slug: slug });
  if (error) {
    if (isMissingRpc(error, 'get_published_store_products')) return [];
    return [];
  }
  const products = Array.isArray(data) ? (data as StorefrontProduct[]) : [];
  const needle = query.trim().toLowerCase();
  return needle ? products.filter((product) => `${product.name} ${product.description}`.toLowerCase().includes(needle)) : products;
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params; const store = await loadStore(slug);
  if (!store) return { title: 'Store not found · VENDORA', robots: { index: false, follow: false } };
  return {
    title: store.seo_title, description: store.seo_description,
    alternates: { canonical: `/s/${store.slug}` },
    openGraph: { title: store.seo_title, description: store.seo_description, type: 'website', url: `/s/${store.slug}`, siteName: store.name },
    twitter: { card: 'summary', title: store.seo_title, description: store.seo_description },
  };
}

export default async function PublishedStorePage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ q?: string }> }) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const [store, products] = await Promise.all([loadStore(slug), loadPublishedProducts(slug, query.q ?? '')]);
  if (!store) notFound();
  return <><StoreAnalyticsTracker storeSlug={store.slug} eventType="page_view" /><StorefrontRenderer store={store} products={products} imageBasePath="/api/storefront/images" /></>;
}
