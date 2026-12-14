export const dynamic = 'force-dynamic';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requireMerchant } from '@/lib/merchant';
import { Storefront } from '@/lib/stores/Storefront';
export const metadata: Metadata = { robots: { index: false, follow: false }, title: 'Private store preview · VENDORA' };
export default async function StorePreviewPage({ params }: { params: Promise<{ slug: string }> }) {
  const [{ slug }, merchant] = await Promise.all([params, requireMerchant()]);
  const { data: store, error } = await merchant.client.from('stores').select('name,slug,description,logo_url,primary_color,accent_color,theme_key,homepage_sections,seo_title,seo_description').eq('slug', slug).eq('organization_id', merchant.organizationId).maybeSingle();
  if (error) throw new Error('Unable to load the private preview.');
  if (!store) notFound();
  return <Storefront store={store} preview />;
}
