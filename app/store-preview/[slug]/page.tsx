export const dynamic = 'force-dynamic';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requireMerchant } from '@/lib/merchant';
import { Storefront, type StorefrontProduct } from '@/lib/stores/Storefront';

export const metadata: Metadata = { robots: { index: false, follow: false }, title: 'Private store preview · VENDORA' };

export default async function StorePreviewPage({ params }: { params: Promise<{ slug: string }> }) {
  const [{ slug }, merchant] = await Promise.all([params, requireMerchant()]);
  const { data: store, error } = await merchant.client
    .from('stores')
    .select('id,name,slug,description,logo_url,primary_color,accent_color,theme_key,homepage_sections,seo_title,seo_description')
    .eq('slug', slug)
    .eq('organization_id', merchant.organizationId)
    .maybeSingle();
  if (error) throw new Error('Unable to load the private preview.');
  if (!store) notFound();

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

  return <Storefront store={store} products={products} preview imageBasePath="/api/commerce/images" />;
}
