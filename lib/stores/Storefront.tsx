import type { CSSProperties } from 'react';
import Image from 'next/image';
type Section = { type?: string };
export type PublicStore = {
  name: string; slug: string; description: string; logo_url: string | null;
  primary_color: string; accent_color: string; theme_key: string; homepage_sections: Section[];
  seo_title: string; seo_description: string;
};

export function Storefront({ store, preview = false }: { store: PublicStore; preview?: boolean }) {
  const style = { '--store-primary': store.primary_color, '--store-accent': store.accent_color } as CSSProperties;
  const sections = store.homepage_sections ?? [];
  return <div className={`storefront theme-${store.theme_key}`} style={style}>
    {preview && <div className="preview-banner"><span>PRIVATE PREVIEW</span><span>Only workspace members can see this draft.</span></div>}
    <header className="shop-header"><a className="shop-brand" href={preview ? '#' : `/s/${store.slug}`} aria-label={store.name}>{store.logo_url ? <Image src={store.logo_url} alt={`${store.name} logo`} width={35} height={35} unoptimized /> : <span className="shop-brand-icon">{store.name.slice(0,1).toUpperCase()}</span>}<strong>{store.name}</strong></a><nav aria-label="Store navigation"><a href="#story">Our story</a><a href="#featured">Collection</a><a className="shop-bag" href="#featured">Explore <span>↗</span></a></nav></header>
    <main className="shop-main">{sections.map((section, index) => {
      if (section.type === 'hero') return <section className="shop-hero" key={`${section.type}-${index}`}><div className="shop-hero-copy"><span className="shop-kicker">{store.theme_key === 'atelier' ? 'MADE WITH INTENTION' : 'A LITTLE MORE YOU'}</span><h1>{store.name}<br /><em>{store.theme_key === 'horizon' ? 'in your own light.' : 'with a point of view.'}</em></h1><p>{store.description || 'A considered collection, chosen with care. Discover something that feels like it was made for you.'}</p><a className="shop-cta" href="#featured">Discover the collection <span>↗</span></a></div><div className="shop-hero-art" aria-hidden="true"><div className="hero-shape shape-one"></div><div className="hero-shape shape-two"></div><div className="hero-art-word">{store.name.slice(0,1).toUpperCase()}</div><div className="hero-stamp">INDEPENDENT<br />BY DESIGN</div></div><div className="hero-number">01 — A NEW PERSPECTIVE</div></section>;
      if (section.type === 'featured-products') return <section className="shop-featured" id="featured" key={`${section.type}-${index}`}><div className="shop-section-heading"><div><span className="shop-kicker">THE COLLECTION</span><h2>Made for your everyday.</h2></div><span className="collection-count">CURATED BY {store.name.toUpperCase()}</span></div><div className="shop-product-empty"><span>✳</span><strong>A thoughtful collection is taking shape.</strong><p>Product listings will appear here when this store’s catalog is ready.</p></div></section>;
      if (section.type === 'story') return <section className="shop-story" id="story" key={`${section.type}-${index}`}><span className="shop-kicker">A NOTE FROM THE SHOP</span><p>{store.description || `Welcome to ${store.name} — an independent shop built around what matters to us.`}</p><span className="story-signature">{store.name}</span></section>;
      if (section.type === 'newsletter') return <section className="shop-newsletter" key={`${section.type}-${index}`}><span className="shop-kicker">STAY IN THE LOOP</span><h2>Good things, now and then.</h2><p>Updates and new arrivals. Newsletter sign-up is coming soon.</p></section>;
      return null;
    })}</main><footer className="shop-footer"><a className="shop-brand" href={preview ? '#' : `/s/${store.slug}`}><span className="shop-brand-icon">{store.name.slice(0,1).toUpperCase()}</span><strong>{store.name}</strong></a><span>An independent storefront, powered by Vendora.</span><span>© {new Date().getFullYear()} {store.name}</span></footer>
  </div>;
}
