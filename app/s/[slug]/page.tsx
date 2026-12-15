import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { supabase } from '@/lib/supabase/server';
import { Storefront, type PublicStore, type StorefrontProduct } from '@/lib/stores/Storefront';
import { isMissingRpc } from '@/lib/plan-availability.mjs';

async function loadStore(slug: string): Promise<PublicStore | null> {
  const client = await supabase({ readOnly: true });
  const { data, error } = await client.rpc('get_published_store', { p_slug: slug });
  if (error || !data || typeof data !== 'object') return null;
  return data as PublicStore;
}

async function loadPublishedProducts(slug: string): Promise<StorefrontProduct[]> {
  const client = await supabase({ readOnly: true });
  const { data, error } = await client.rpc('get_published_store_products', { p_slug: slug });
  if (error) {
    if (isMissingRpc(error, 'get_published_store_products')) return [];
    return [];
  }
  return Array.isArray(data) ? (data as StorefrontProduct[]) : [];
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

export default async function PublishedStorePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [store, products] = await Promise.all([loadStore(slug), loadPublishedProducts(slug)]);
  if (!store) notFound();
  return <Storefront store={store} products={products} imageBasePath="/api/storefront/images" />;
}
