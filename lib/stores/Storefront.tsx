import type { CSSProperties } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { formatMoney } from '@/lib/commerce/format';
import type { ThemeManifest, ThemeSettings } from '@/lib/themes/catalog.mjs';
import { navigationForStore, navigationChildren, type StoreNavigationItem } from './navigation';

type Section = { type?: string };
export type StorefrontVariant = {
  title: string;
  price_minor: number | null;
  currency: string;
  availability: 'in_stock' | 'low_stock' | 'backorder' | 'out_of_stock';
  options: Record<string, string>;
};
export type StorefrontImage = {
  id: string;
  alt_text: string;
  sort_order: number;
  is_primary: boolean;
};
export type StorefrontProduct = {
  slug: string;
  name: string;
  description: string;
  price_minor: number | null;
  compare_at_price_minor: number | null;
  currency: string;
  primary_image_id: string | null;
  images: StorefrontImage[];
  variants: StorefrontVariant[];
};
export type PublicStore = {
  name: string; slug: string; description: string; logo_url: string | null;
  primary_color: string; accent_color: string; theme_key: string; homepage_sections: Section[];
  seo_title: string; seo_description: string;
  navigation?: StoreNavigationItem[];
  theme_id?: string | null; theme_version?: string | null; theme_settings?: ThemeSettings;
  theme_manifest?: ThemeManifest | null;
};

export function StorefrontNavigation({ store, preview }: { store: PublicStore; preview: boolean }) {
  if (preview) return <nav aria-label="Store navigation"><a href="#story">Our story</a><a href="#featured">Collection</a><a className="shop-bag" href="#featured">Explore <span>↗</span></a></nav>;
  const items = navigationForStore(store, [{ label: 'Our story', href: '#story' }, { label: 'Collection', href: '#featured' }]);
  const roots = items.filter((item) => !item.parent_id || !items.some((parent) => parent.id === item.parent_id));
  return <nav aria-label="Store navigation">{roots.map((item) => {
    const children = navigationChildren(items, item.id);
    return children.length ? <details className="shop-nav-branch" key={item.id ?? item.href}><summary>{item.label}</summary><div><a href={item.href}>Overview</a>{children.map((child) => <a href={child.href} key={child.id ?? child.href}>{child.label}</a>)}</div></details> : <a href={item.href} key={item.id ?? item.href}>{item.label}</a>;
  })}<a className="shop-bag" href={`/s/${store.slug}/checkout`}>Checkout <span>↗</span></a></nav>;
}

const AVAILABILITY_LABEL: Record<StorefrontVariant['availability'], string> = {
  in_stock: 'In stock',
  low_stock: 'Low stock',
  backorder: 'Available on backorder',
  out_of_stock: 'Out of stock',
};

export function Storefront({
  store,
  products = [],
  preview = false,
  imageBasePath = '/api/storefront/images',
}: {
  store: PublicStore;
  products?: StorefrontProduct[];
  preview?: boolean;
  imageBasePath?: string;
}) {
  const style = { '--store-primary': store.primary_color, '--store-accent': store.accent_color } as CSSProperties;
  const sections = store.homepage_sections ?? [];
  return <div className={`storefront theme-${store.theme_key}`} style={style}>
    {preview && <div className="preview-banner"><span>WORKSPACE PREVIEW</span><span>Preview of the saved storefront design and published products.</span></div>}
    <header className="shop-header"><a className="shop-brand" href={preview ? '#' : `/s/${store.slug}`} aria-label={store.name}>{store.logo_url ? <Image src={store.logo_url} alt={`${store.name} logo`} width={35} height={35} unoptimized /> : <span className="shop-brand-icon">{store.name.slice(0,1).toUpperCase()}</span>}<strong>{store.name}</strong></a><StorefrontNavigation store={store} preview={preview} /></header>
    <main className="shop-main">{sections.map((section, index) => {
      if (section.type === 'hero') return <section className="shop-hero" key={`${section.type}-${index}`}><div className="shop-hero-copy"><span className="shop-kicker">{store.theme_key === 'atelier' ? 'MADE WITH INTENTION' : 'A LITTLE MORE YOU'}</span><h1>{store.name}<br /><em>{store.theme_key === 'horizon' ? 'in your own light.' : 'with a point of view.'}</em></h1><p>{store.description || 'A considered collection, chosen with care. Discover something that feels like it was made for you.'}</p><a className="shop-cta" href="#featured">Discover the collection <span>↗</span></a></div><div className="shop-hero-art" aria-hidden="true"><div className="hero-shape shape-one"></div><div className="hero-shape shape-two"></div><div className="hero-art-word">{store.name.slice(0,1).toUpperCase()}</div><div className="hero-stamp">INDEPENDENT<br />BY DESIGN</div></div><div className="hero-number">01 — A NEW PERSPECTIVE</div></section>;
      if (section.type === 'featured-products') return <section className="shop-featured" id="featured" key={`${section.type}-${index}`}><div className="shop-section-heading"><div><span className="shop-kicker">THE COLLECTION</span><h2>Made for your everyday.</h2></div><span className="collection-count">{products.length ? `${products.length} PUBLISHED ITEM${products.length === 1 ? '' : 'S'}` : `CURATED BY ${store.name.toUpperCase()}`}</span></div>{products.length ? <div className="shop-product-grid">{products.map((product) => {
        const primary = product.images?.find((img) => img.is_primary) ?? product.images?.[0];
        const imageId = product.primary_image_id ?? primary?.id ?? null;
        const anyInStock = product.variants.some((v) => v.availability !== 'out_of_stock');
        const availability = anyInStock
          ? product.variants.some((v) => v.availability === 'in_stock')
            ? 'in_stock'
            : product.variants.some((v) => v.availability === 'low_stock')
              ? 'low_stock'
              : 'backorder'
          : product.variants.length
            ? 'out_of_stock'
            : 'in_stock';
        const card = <article className="shop-product-card">
          <div className="shop-product-media">
            {imageId ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={`${imageBasePath}/${imageId}`} alt={primary?.alt_text || product.name} />
            ) : (
              <span>◇</span>
            )}
          </div>
          <div className="shop-product-info">
            <div className="shop-product-title-row">
              <h3>{product.name}</h3>
              <strong>{formatMoney(product.price_minor, product.currency)}</strong>
            </div>
            {product.description && <p>{product.description.slice(0, 120)}{product.description.length > 120 ? '…' : ''}</p>}
            <div className="shop-product-foot">
              <span className={`stock-badge stock-${availability}`}>{AVAILABILITY_LABEL[availability]}</span>
              <span>{product.variants.length} option{product.variants.length === 1 ? '' : 's'}</span>
            </div>
          </div>
        </article>;
        return preview ? <div key={product.slug}>{card}</div> : <Link key={product.slug} href={`/s/${store.slug}/products/${product.slug}`} className="shop-product-link">{card}</Link>;
      })}</div> : <div className="shop-product-empty"><span>✳</span><strong>A thoughtful collection is taking shape.</strong><p>Published products will appear here when ready. Draft and archived items are always kept private.</p></div>}</section>;
      if (section.type === 'story') return <section className="shop-story" id="story" key={`${section.type}-${index}`}><span className="shop-kicker">A NOTE FROM THE SHOP</span><p>{store.description || `Welcome to ${store.name} — an independent shop built around what matters to us.`}</p><span className="story-signature">{store.name}</span></section>;
      if (section.type === 'newsletter') return <section className="shop-newsletter" key={`${section.type}-${index}`}><span className="shop-kicker">STAY IN THE LOOP</span><h2>Good things, now and then.</h2><p>Updates and new arrivals. Newsletter sign-up is coming soon.</p></section>;
      return null;
    })}</main><footer className="shop-footer"><a className="shop-brand" href={preview ? '#' : `/s/${store.slug}`}><span className="shop-brand-icon">{store.name.slice(0,1).toUpperCase()}</span><strong>{store.name}</strong></a><span>An independent storefront, powered by Vendora.</span><span>© {new Date().getFullYear()} {store.name}</span></footer>
  </div>;
}
