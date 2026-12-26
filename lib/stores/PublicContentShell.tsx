import type { CSSProperties, ReactNode } from 'react';
import Link from 'next/link';
import { StorefrontNavigation, type PublicStore } from './Storefront';

export function PublicContentShell({ store, eyebrow, title, description, children }: { store: PublicStore; eyebrow: string; title: string; description?: string; children: ReactNode }) {
  const style = { '--store-primary': store.primary_color, '--store-accent': store.accent_color } as CSSProperties;
  return <div className={`storefront theme-${store.theme_key} public-content-shell`} style={style}>
    <header className="shop-header"><Link className="shop-brand" href={`/s/${store.slug}`} aria-label={store.name}><span className="shop-brand-icon">{store.name.slice(0, 1).toUpperCase()}</span><strong>{store.name}</strong></Link><StorefrontNavigation store={store} preview={false} /></header>
    <main className="shop-main public-content-main"><div className="public-content-heading"><span className="shop-kicker">{eyebrow}</span><h1>{title}</h1>{description && <p>{description}</p>}</div>{children}</main>
    <footer className="shop-footer"><Link className="shop-brand" href={`/s/${store.slug}`}><span className="shop-brand-icon">{store.name.slice(0, 1).toUpperCase()}</span><strong>{store.name}</strong></Link><span>An independent storefront, powered by Vendora.</span><span>© {new Date().getFullYear()} {store.name}</span></footer>
  </div>;
}
