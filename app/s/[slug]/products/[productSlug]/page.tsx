import type { Metadata } from 'next';
import type { CSSProperties } from 'react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { supabase } from '@/lib/supabase/server';
import type { PublicStore, StorefrontProduct } from '@/lib/stores/Storefront';
import { formatMoney } from '@/lib/commerce/format';

const AVAILABILITY_LABEL = {
  in_stock: 'In stock',
  low_stock: 'Low stock',
  backorder: 'Available on backorder',
  out_of_stock: 'Out of stock',
} as const;

async function loadData(slug: string, productSlug: string): Promise<{ store: PublicStore; product: StorefrontProduct } | null> {
  const client = await supabase({ readOnly: true });
  const [storeResult, productResult] = await Promise.all([
    client.rpc('get_published_store', { p_slug: slug }),
    client.rpc('get_published_store_product', { p_store_slug: slug, p_product_slug: productSlug }),
  ]);
  if (storeResult.error || !storeResult.data || typeof storeResult.data !== 'object') return null;
  if (productResult.error || !productResult.data || typeof productResult.data !== 'object') return null;
  return { store: storeResult.data as PublicStore, product: productResult.data as StorefrontProduct };
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string; productSlug: string }> }): Promise<Metadata> {
  const { slug, productSlug } = await params;
  const data = await loadData(slug, productSlug);
  if (!data) return { title: 'Product not found · VENDORA', robots: { index: false, follow: false } };
  return {
    title: `${data.product.name} · ${data.store.name}`,
    description: data.product.description?.slice(0, 160) || data.store.seo_description,
    alternates: { canonical: `/s/${data.store.slug}/products/${data.product.slug}` },
  };
}

export default async function PublicProductPage({ params }: { params: Promise<{ slug: string; productSlug: string }> }) {
  const { slug, productSlug } = await params;
  const data = await loadData(slug, productSlug);
  if (!data) notFound();

  const { store, product } = data;
  const style = { '--store-primary': store.primary_color, '--store-accent': store.accent_color } as CSSProperties;
  const primary = product.images?.find((img) => img.is_primary) ?? product.images?.[0];

  return (
    <div className={`storefront theme-${store.theme_key}`} style={style}>
      <header className="shop-header">
        <Link className="shop-brand" href={`/s/${store.slug}`} aria-label={store.name}>
          <span className="shop-brand-icon">{store.name.slice(0, 1).toUpperCase()}</span>
          <strong>{store.name}</strong>
        </Link>
        <nav aria-label="Store navigation">
          <Link href={`/s/${store.slug}#featured`}>← Back to collection</Link>
        </nav>
      </header>
      <main className="shop-product-detail">
        <div className="shop-product-gallery">
          <div className="shop-product-hero-media">
            {primary ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={`/api/storefront/images/${primary.id}`} alt={primary.alt_text || product.name} />
            ) : (
              <span>◇</span>
            )}
          </div>
          {product.images.length > 1 && (
            <div className="shop-product-thumb-strip">
              {product.images.map((img) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img key={img.id} src={`/api/storefront/images/${img.id}`} alt={img.alt_text || product.name} />
              ))}
            </div>
          )}
        </div>
        <div className="shop-product-detail-copy">
          <span className="shop-kicker">{store.name.toUpperCase()}</span>
          <h1>{product.name}</h1>
          <div className="shop-product-price">
            <strong>{formatMoney(product.price_minor, product.currency)}</strong>
            {product.compare_at_price_minor !== null && product.compare_at_price_minor > (product.price_minor ?? 0) && (
              <del>{formatMoney(product.compare_at_price_minor, product.currency)}</del>
            )}
          </div>
          {product.description && <p className="shop-product-description">{product.description}</p>}

          <div className="shop-variant-list">
            <span className="shop-kicker">OPTIONS</span>
            {product.variants.map((variant, idx) => {
              const optionSummary = Object.entries(variant.options ?? {}).map(([k, v]) => `${k}: ${v}`).join(' · ');
              return (
                <div className="shop-variant-row" key={`${variant.title}-${idx}`}>
                  <div>
                    <strong>{variant.title}</strong>
                    {optionSummary && <small>{optionSummary}</small>}
                  </div>
                  <div className="shop-variant-meta">
                    <span>{formatMoney(variant.price_minor, variant.currency)}</span>
                    <span className={`stock-badge stock-${variant.availability}`}>{AVAILABILITY_LABEL[variant.availability]}</span>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="shop-checkout-notice">
            <strong>Online checkout is not open yet.</strong>
            <p>No payments are collected through this storefront during Phase 3.</p>
          </div>
        </div>
      </main>
      <footer className="shop-footer">
        <Link className="shop-brand" href={`/s/${store.slug}`}>
          <span className="shop-brand-icon">{store.name.slice(0, 1).toUpperCase()}</span>
          <strong>{store.name}</strong>
        </Link>
        <span>An independent storefront, powered by Vendora.</span>
        <span>© {new Date().getFullYear()} {store.name}</span>
      </footer>
    </div>
  );
}
