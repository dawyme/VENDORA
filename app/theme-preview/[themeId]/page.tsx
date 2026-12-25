export const dynamic = 'force-dynamic';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { supabase } from '@/lib/supabase/server';
import { getTheme } from '@/lib/themes/catalog.mjs';
import type { ThemeManifest } from '@/lib/themes/catalog.mjs';
import { sampleRendererProps, type ThemeDevice, type ThemePage } from '@/lib/themes/ThemeStorefront';
import { StorefrontRenderer } from '@/lib/themes/StorefrontRenderer';
import { ThemePreviewControls } from '@/lib/themes/ThemePreviewControls';

const pages = new Set<ThemePage>(['home', 'collection', 'product', 'cart', 'checkout']);

async function loadManifest(themeId: string): Promise<ThemeManifest | null> {
  const local = getTheme(themeId);
  try {
    const client = await supabase({ readOnly: true });
    const { data, error } = await client.rpc('get_theme_manifest', { p_theme_id: themeId, p_version: null });
    // Keep the generated catalog available before the additive migration is applied.
    if (error) return local;
    return data && typeof data === 'object' ? data as ThemeManifest : null;
  } catch {
    return local;
  }
}

export async function generateMetadata({ params }: { params: Promise<{ themeId: string }> }): Promise<Metadata> {
  const { themeId } = await params; const manifest = await loadManifest(themeId);
  if (!manifest) return { title: 'Theme not found · VENDORA', robots: { index: false, follow: false } };
  return { title: `${manifest.name} sample storefront · VENDORA Themes`, description: manifest.description, robots: { index: false, follow: false } };
}

export default async function ThemeSamplePreview({ params, searchParams }: { params: Promise<{ themeId: string }>; searchParams: Promise<{ page?: string; product?: string; device?: string; q?: string }> }) {
  const [{ themeId }, query] = await Promise.all([params, searchParams]);
  const manifest = await loadManifest(themeId);
  if (!manifest) notFound();
  const { store, products: allProducts } = sampleRendererProps(manifest);
  const needle = query.q?.trim().toLowerCase() ?? '';
  const products = needle ? allProducts.filter((product) => `${product.name} ${product.description}`.toLowerCase().includes(needle)) : allProducts;
  const requestedPage: ThemePage = pages.has(query.page as ThemePage) ? query.page as ThemePage : 'home';
  const device: ThemeDevice = query.device === 'tablet' || query.device === 'mobile' ? query.device : 'desktop';
  const productSlug = query.product || products[0]?.slug;
  const product = products.find((item) => item.slug === productSlug) ?? products[0];
  const page: ThemePage = requestedPage === 'product' && !product ? 'home' : requestedPage;
  return <>
    <ThemePreviewControls basePath={`/theme-preview/${manifest.id}`} device={device} page={page} productSlug={product?.slug} extraQuery={query.q ? new URLSearchParams({ q: query.q }).toString() : ''} backHref="/themes" backLabel="Back to Theme Store" />
    <StorefrontRenderer
      store={store}
      products={products}
      manifest={manifest}
      settings={store.theme_settings}
      preview
      sample
      page={page}
      product={page === 'product' ? product : undefined}
      device={device}
    />
  </>;
}
