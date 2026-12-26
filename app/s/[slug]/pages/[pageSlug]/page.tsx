import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { supabase } from '@/lib/supabase/server';
import type { PublicStore } from '@/lib/stores/Storefront';
import { PublicContentShell } from '@/lib/stores/PublicContentShell';
import { StoreAnalyticsTracker } from '@/lib/analytics/StoreAnalyticsTracker';

type PageContent = { title: string; slug: string; body: string; seo_title: string; seo_description: string };
async function loadContent(storeSlug: string, pageSlug: string) {
  const client = await supabase({ readOnly: true });
  const [storeResult, pageResult] = await Promise.all([
    client.rpc('get_published_store', { p_slug: storeSlug }),
    client.rpc('get_published_storefront_page', { p_store_slug: storeSlug, p_page_slug: pageSlug }),
  ]);
  if (storeResult.error || !storeResult.data || typeof storeResult.data !== 'object' || pageResult.error || !pageResult.data || typeof pageResult.data !== 'object') return null;
  return { store: storeResult.data as PublicStore, page: pageResult.data as PageContent };
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string; pageSlug: string }> }): Promise<Metadata> {
  const { slug, pageSlug } = await params;
  const content = await loadContent(slug, pageSlug);
  if (!content) return { title: 'Page not found · VENDORA', robots: { index: false, follow: false } };
  return { title: content.page.seo_title || `${content.page.title} · ${content.store.name}`, description: content.page.seo_description || content.page.body.slice(0, 160), alternates: { canonical: `/s/${slug}/pages/${pageSlug}` } };
}

export default async function PublishedPage({ params }: { params: Promise<{ slug: string; pageSlug: string }> }) {
  const { slug, pageSlug } = await params;
  const content = await loadContent(slug, pageSlug);
  if (!content) notFound();
  const { store, page } = content;
  const paragraphs = page.body.split(/\n\s*\n/).map((paragraph) => paragraph.trim()).filter(Boolean);
  return <><StoreAnalyticsTracker storeSlug={store.slug} eventType="page_view" /><PublicContentShell store={store} eyebrow={`${store.name} · PAGE`} title={page.title} description={page.seo_description || undefined}><article className="public-page-body">{paragraphs.length ? paragraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>) : <p>This page does not have content yet. Please check back soon.</p>}</article><Link className="button-secondary" href={`/s/${store.slug}`}>← Back to the collection</Link></PublicContentShell></>;
}
