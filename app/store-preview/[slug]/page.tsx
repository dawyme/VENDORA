export const dynamic = 'force-dynamic';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requireMerchant } from '@/lib/merchant';
import type { StorefrontProduct } from '@/lib/stores/Storefront';
import { StorefrontRenderer } from '@/lib/themes/StorefrontRenderer';
import { getTheme } from '@/lib/themes/catalog.mjs';
import type { ThemeDevice } from '@/lib/themes/ThemeStorefront';
import type { ThemeManifest } from '@/lib/themes/catalog.mjs';
import { ThemePreviewControls } from '@/lib/themes/ThemePreviewControls';

export const metadata: Metadata = { robots: { index: false, follow: false }, title: 'Private store preview · VENDORA' };

type ThemeDraftRow = { theme_id: string; version: string; settings: Record<string, unknown>; status: string };

async function manifestFor(client: Awaited<ReturnType<typeof requireMerchant>>['client'], themeId: string, version: string): Promise<ThemeManifest | null> {
  const local = getTheme(themeId);
  const { data, error } = await client.rpc('get_theme_manifest', { p_theme_id: themeId, p_version: version });
  if (!error) return data && typeof data === 'object' ? data as ThemeManifest : null;
  // Before the Phase 5 migration, retain the reviewed static preview as a fallback.
  return local?.version === version ? local : null;
}

export default async function StorePreviewPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ theme?: string; device?: string }> }) {
  const [{ slug }, query, merchant] = await Promise.all([params, searchParams, requireMerchant()]);
  const { data: store, error } = await merchant.client
    .from('stores')
    .select('*')
    .eq('slug', slug)
    .eq('organization_id', merchant.organizationId)
    .maybeSingle();
  if (error) throw new Error('Unable to load the private preview.');
  if (!store) notFound();

  let draft: ThemeDraftRow | null = null;
  if (query.theme === 'draft') {
    const result = await merchant.client.from('merchant_theme_drafts')
      .select('theme_id,version,settings,status').eq('store_id', store.id).eq('organization_id', merchant.organizationId).maybeSingle();
    if (!result.error) draft = result.data as ThemeDraftRow | null;
  }

  // Preview displays published products only so it mirrors the live storefront contract.
  // Images resolve through the authenticated member proxy so draft stores still preview properly.
  const { data: publishedRows } = await merchant.client
    .from('merchant_products')
    .select('id,slug,name,description,price_minor,compare_at_price_minor,currency,track_inventory')
    .eq('store_id', store.id)
    .eq('organization_id', merchant.organizationId)
    .eq('status', 'published')
    .order('published_at', { ascending: false, nullsFirst: false });

  const productIds = (publishedRows ?? []).map((p) => p.id);
  const [variantsResult, imagesResult] = productIds.length
    ? await Promise.all([
        merchant.client.from('product_variants').select('product_id,title,price_minor,currency,stock_quantity,low_stock_threshold,allow_backorder,is_default').in('product_id', productIds).eq('status', 'active').order('position', { ascending: true }),
        merchant.client.from('product_images').select('id,product_id,alt_text,sort_order,is_primary').in('product_id', productIds).order('is_primary', { ascending: false }).order('sort_order', { ascending: true }),
      ])
    : [{ data: [] }, { data: [] }];

  const products: StorefrontProduct[] = (publishedRows ?? []).map((p) => {
    const vars = (variantsResult.data ?? []).filter((v) => v.product_id === p.id);
    const imgs = (imagesResult.data ?? []).filter((i) => i.product_id === p.id);
    const defaultVar = vars.find((v) => v.is_default && v.price_minor !== null) ?? vars.find((v) => v.price_minor !== null);
    return {
      slug: p.slug,
      name: p.name,
      description: p.description ?? '',
      price_minor: defaultVar?.price_minor ?? p.price_minor,
      compare_at_price_minor: p.compare_at_price_minor,
      currency: p.currency ?? 'USD',
      primary_image_id: imgs[0]?.id ?? null,
      images: imgs.map((img) => ({ id: img.id, alt_text: img.alt_text, sort_order: img.sort_order, is_primary: img.is_primary })),
      variants: vars.map((v) => ({
        title: v.title,
        price_minor: v.price_minor ?? p.price_minor,
        currency: v.currency,
        availability: !p.track_inventory
          ? 'in_stock'
          : v.stock_quantity > v.low_stock_threshold
            ? 'in_stock'
            : v.stock_quantity > 0
              ? 'low_stock'
              : v.allow_backorder
                ? 'backorder'
                : 'out_of_stock',
        options: {},
      })),
    };
  });

  const device: ThemeDevice = query.device === 'tablet' || query.device === 'mobile' ? query.device : 'desktop';
  const { data: details } = await merchant.client.from('store_change_drafts').select('name,description,logo_url').eq('store_id', store.id).eq('organization_id', merchant.organizationId).maybeSingle();
  const base = { ...store, ...(details ?? {}) };
  const previewStore = draft ? { ...base, theme_id: draft.theme_id, theme_version: draft.version, theme_settings: draft.settings } : base;
  const themeId = draft?.theme_id ?? store.theme_id;
  const version = draft?.version ?? store.theme_version;
  const manifest = themeId && version ? await manifestFor(merchant.client, themeId, version) : null;
  const useManifest = Boolean(draft || (manifest && manifest.version === store.theme_version));
  return <>
    <ThemePreviewControls basePath={`/store-preview/${store.slug}`} device={device} extraQuery={query.theme === 'draft' ? 'theme=draft' : ''} backHref={`/dashboard/stores/${store.id}`} backLabel="Back to theme manager" />
    <StorefrontRenderer
      store={previewStore}
      products={products}
      preview
      imageBasePath="/api/commerce/images"
      device={device}
      manifest={useManifest && manifest ? manifest : undefined}
      settings={draft ? draft.settings : store.theme_settings}
    />
  </>;
}
