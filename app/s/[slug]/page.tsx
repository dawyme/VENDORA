import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { supabase } from '@/lib/supabase/server';
import { Storefront, type PublicStore } from '@/lib/stores/Storefront';

async function loadStore(slug: string): Promise<PublicStore | null> {
  const client = await supabase({ readOnly: true });
  const { data, error } = await client.rpc('get_published_store', { p_slug: slug });
  if (error || !data || typeof data !== 'object') return null;
  return data as PublicStore;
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
  const { slug } = await params; const store = await loadStore(slug);
  if (!store) notFound();
  return <Storefront store={store} />;
}
