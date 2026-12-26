import type { CSSProperties, ReactNode } from 'react';
import Link from 'next/link';
import { formatMoney } from '@/lib/commerce/format';
import type { PublicStore, StorefrontProduct } from '@/lib/stores/Storefront';
import { categoryLabel, getPreviewProducts, getPreviewStore, normalizeThemeManifest, normalizeThemeSettings, resolveTheme, themeStyle } from './engine.mjs';
import type { ThemeManifest, ThemeSettings } from './catalog.mjs';
import { ThemeArtwork } from './ThemeArtwork';
import { SafeThemeImage } from './SafeThemeImage';
import { navigationForStore, navigationChildren, type StoreNavigationItem } from '@/lib/stores/navigation';

export type ThemedStore = PublicStore & {
  theme_id?: string | null; theme_version?: string | null; theme_settings?: ThemeSettings;
};
export type ThemeProduct = StorefrontProduct & { category?: string; art?: string };
export type ThemePage = 'home' | 'collection' | 'product' | 'cart' | 'checkout';
export type ThemeDevice = 'desktop' | 'tablet' | 'mobile';

type RendererProps = {
  store: ThemedStore; products?: ThemeProduct[]; preview?: boolean; sample?: boolean; imageBasePath?: string;
  manifest?: ThemeManifest; settings?: ThemeSettings; page?: ThemePage; product?: ThemeProduct;
  device?: ThemeDevice; cartItems?: ThemeProduct[]; children?: ReactNode;
};
type ResolvedRendererProps = Omit<RendererProps, 'manifest' | 'settings'> & { manifest: ThemeManifest; settings: ThemeSettings };

const availabilityLabels = { in_stock: 'In stock', low_stock: 'Low stock', backorder: 'Backorder', out_of_stock: 'Out of stock' } as const;
const productArt = (product: ThemeProduct | undefined, manifest: ThemeManifest) => product?.art ?? manifest.sampleProducts[0]?.art ?? 'box';
const imageFor = (product: ThemeProduct) => product.images?.find((image) => image.is_primary) ?? product.images?.[0];
const imageUrl = (product: ThemeProduct, base: string) => {
  const image = imageFor(product);
  const id = product.primary_image_id ?? image?.id;
  return id ? `${base}/${id}` : null;
};
const availability = (product: ThemeProduct) => {
  if (!product.variants.length || product.variants.some((variant) => variant.availability === 'in_stock')) return 'in_stock' as const;
  if (product.variants.some((variant) => variant.availability === 'low_stock')) return 'low_stock' as const;
  if (product.variants.some((variant) => variant.availability === 'backorder')) return 'backorder' as const;
  return 'out_of_stock' as const;
};

function urls(store: ThemedStore, manifest: ThemeManifest, sample: boolean) {
  const base = `/theme-preview/${manifest.id}`;
  return {
    home: sample ? `${base}?page=home` : `/s/${store.slug}`,
    collection: sample ? `${base}?page=collection` : `/s/${store.slug}#featured`,
    product: (slug: string) => sample ? `${base}?page=product&product=${encodeURIComponent(slug)}` : `/s/${store.slug}/products/${slug}`,
    cart: sample ? `${base}?page=cart` : `/s/${store.slug}/checkout`,
    checkout: sample ? `${base}?page=checkout` : `/s/${store.slug}/checkout`,
    search: sample ? base : `/s/${store.slug}`,
  };
}

function rootClass(manifest: ThemeManifest, device?: ThemeDevice) {
  return `storefront theme-engine theme-${manifest.id} layout-${manifest.family} layout-${manifest.layout} header-${manifest.header} hero-${manifest.hero} products-${manifest.productLayout} detail-${manifest.detailLayout}${device ? ` device-${device}` : ''}`;
}

function resolveRendererProps(props: RendererProps): ResolvedRendererProps | null {
  const resolved = props.manifest ? {
    manifest: normalizeThemeManifest(props.manifest),
    settings: props.settings ? normalizeThemeSettings(props.settings, props.manifest) : normalizeThemeSettings({}, props.manifest),
  } : resolveTheme(props.store);
  if (!resolved.manifest) return null;
  const settings = props.settings ? normalizeThemeSettings(props.settings, resolved.manifest) : resolved.settings;
  return { ...props, manifest: resolved.manifest, settings };
}

function ThemeFrame(props: ResolvedRendererProps & { children: ReactNode }) {
  const { store, manifest, settings, preview, sample, page = 'home', device, cartItems, children } = props;
  const links = urls(store, manifest, Boolean(sample));
  const cartCount = cartItems?.length ?? (page === 'cart' || page === 'checkout' ? 2 : 0);
  return <div className={rootClass(manifest, device)} style={themeStyle(manifest, settings) as CSSProperties} data-theme-id={manifest.id} data-theme-version={manifest.version}>
    <a className="theme-skip-link" href="#theme-main">Skip to storefront content</a>
    {preview && <div className="theme-preview-banner"><span>{sample ? `SAMPLE STORE · ${manifest.name.toUpperCase()}` : 'PRIVATE MERCHANT PREVIEW'}</span><span>{sample ? 'Realistic preview · no payment is processed' : 'Draft presentation · published products only'}</span></div>}
    <ThemeHeader store={store} manifest={manifest} settings={settings} links={links} cartCount={cartCount} />
    <div id="theme-main">{children}</div>
    <ThemeFooter store={store} manifest={manifest} sample={Boolean(sample)} links={links} />
  </div>;
}

function ThemeNavigationItems({ items }: { items: StoreNavigationItem[] }) {
  const roots = items.filter((item) => !item.parent_id || !items.some((parent) => parent.id === item.parent_id));
  return <>{roots.map((item) => {
    const children = navigationChildren(items, item.id);
    return children.length ? <details className="theme-nav-branch" key={item.id ?? item.href}><summary>{item.label}</summary><div><Link href={item.href}>Overview</Link>{children.map((child) => <Link href={child.href} key={child.id ?? child.href}>{child.label}</Link>)}</div></details> : <Link href={item.href} key={item.id ?? item.href}>{item.label}</Link>;
  })}</>;
}

function ThemeHeader({ store, manifest, settings, links, cartCount }: {
  store: ThemedStore; manifest: ThemeManifest; settings: ThemeSettings; links: ReturnType<typeof urls>; cartCount: number;
}) {
  const logo = settings.logoUrl ?? store.logo_url;
  const navigation = navigationForStore(store, settings.navigation?.length ? settings.navigation : [
    { label: 'Shop', href: '#featured' }, { label: 'Collections', href: '#categories' }, { label: 'Our story', href: '#story' },
  ]).map((item) => item.href.startsWith('#') ? { ...item, href: `${links.home}${item.href}` } : item);
  return <header className="theme-header">
    <Link className="theme-brand" href={links.home} aria-label={store.name}>
      {logo ? <SafeThemeImage src={logo} alt={`${store.name} logo`} className="theme-logo-image" eager /> : <span className="theme-brand-mark" aria-hidden="true">{store.name.slice(0, 1).toUpperCase()}</span>}
      <span className="theme-brand-name">{store.name}</span>
    </Link>
    <nav className="theme-desktop-nav" aria-label="Store navigation"><ThemeNavigationItems items={navigation} /></nav>
    <form className="theme-search" action={links.search} method="get" role="search">
      <label className="sr-only" htmlFor={`theme-search-${manifest.id}`}>Search {store.name}</label>
      <input id={`theme-search-${manifest.id}`} name="q" type="search" placeholder="Search the edit" maxLength={100} />
      <button type="submit" aria-label="Search">↗</button>
    </form>
    <Link className="theme-bag" href={links.cart} aria-label={`Shopping bag with ${cartCount} items`}>Bag <span>{cartCount}</span></Link>
    <details className="theme-mobile-nav"><summary>Menu</summary><nav aria-label="Mobile store navigation"><ThemeNavigationItems items={navigation} /><Link href={links.collection}>All products</Link></nav></details>
  </header>;
}

function ThemeFooter({ store, manifest, sample, links }: { store: ThemedStore; manifest: ThemeManifest; sample: boolean; links: ReturnType<typeof urls> }) {
  return <footer className="theme-footer">
    <div className="theme-footer-brand"><span className="theme-brand-mark" aria-hidden="true">{store.name.slice(0, 1).toUpperCase()}</span><div><strong>{store.name}</strong><small>{manifest.designIdentity}</small></div></div>
    <nav aria-label="Footer navigation"><Link href={links.collection}>Shop</Link><Link href={`${links.home}#story`}>Our story</Link><Link href={links.checkout}>Checkout</Link></nav>
    <span>© {new Date().getFullYear()} {store.name}{sample ? ` · ${manifest.name} v${manifest.version}` : ''}</span>
  </footer>;
}

function ThemeHero({ store, manifest, settings, products, sample, imageBasePath, links }: ResolvedRendererProps & { products: ThemeProduct[]; links: ReturnType<typeof urls> }) {
  const first = products[0];
  const headline = settings.headline || (sample ? manifest.sampleStore.headline : `${store.name} — a considered edit.`);
  const firstImage = first ? imageUrl(first, imageBasePath ?? '/api/storefront/images') : null;
  const artwork = firstImage
    ? <SafeThemeImage src={firstImage} alt={first?.name ?? store.name} art={productArt(first, manifest)} motif={manifest.motif} className="theme-hero-image" eager />
    : <ThemeArtwork art={productArt(first, manifest)} motif={manifest.motif} name={first?.name ?? store.name} className="theme-hero-image" />;
  return <section className={`theme-hero hero-${manifest.hero}`}>
    <div className="theme-hero-copy"><span className="theme-kicker">{categoryLabel(manifest.category)} · {manifest.designStyle}</span><h1>{headline}</h1><p>{store.description || manifest.description}</p><div className="theme-hero-actions"><Link className="theme-button theme-button-primary" href={links.collection}>Explore the collection <span>↗</span></Link>{manifest.family === 'service' && <a className="theme-text-link" href="#story">How we help</a>}</div><div className="theme-hero-proof"><span>✓ Thoughtfully selected</span><span>✓ Secure checkout</span></div></div>
    <div className="theme-hero-art">{artwork}<span className="theme-hero-stamp">{manifest.family === 'dark' || manifest.detailLayout === 'luxury' ? 'THE FINAL EDIT' : 'CURATED FOR YOU'}<br />{manifest.version} / VENDORA</span></div>
    {settings.bannerText && <div className="theme-hero-banner">{settings.bannerText}</div>}
  </section>;
}

function ProductCard({ product, manifest, preview, imageBasePath, links, index }: {
  product: ThemeProduct; manifest: ThemeManifest; preview: boolean; imageBasePath: string; links: ReturnType<typeof urls>; index: number;
}) {
  const image = imageUrl(product, imageBasePath);
  const stock = availability(product);
  const card = <article className="theme-product-card">
    <div className="theme-product-media">
      {image ? <SafeThemeImage src={image} alt={imageFor(product)?.alt_text || product.name} art={productArt(product, manifest)} motif={manifest.motif} /> : <ThemeArtwork art={productArt(product, manifest)} motif={manifest.motif} name={product.name} />}
      <span className="theme-product-badge">{index === 0 ? 'FEATURED' : product.compare_at_price_minor ? 'SAVE' : 'NEW'}</span>
    </div>
    <div className="theme-product-info"><span className="theme-product-category">{product.category ? categoryLabel(product.category) : categoryLabel(manifest.category)}</span><h3>{product.name}</h3><p>{product.description.slice(0, 110)}{product.description.length > 110 ? '…' : ''}</p><div className="theme-product-price"><strong>{formatMoney(product.price_minor, product.currency)}</strong>{product.compare_at_price_minor !== null && product.compare_at_price_minor > (product.price_minor ?? 0) && <del>{formatMoney(product.compare_at_price_minor, product.currency)}</del>}</div><div className="theme-product-meta"><span className={`theme-stock stock-${stock}`}>{availabilityLabels[stock]}</span><span>{product.variants.length || 1} option{product.variants.length === 1 ? '' : 's'}</span></div></div>
  </article>;
  return preview ? <div className="theme-product-link">{card}</div> : <Link className="theme-product-link" href={links.product(product.slug)}>{card}</Link>;
}

function ProductGrid({ products, manifest, preview, imageBasePath, links, limit }: {
  products: ThemeProduct[]; manifest: ThemeManifest; preview: boolean; imageBasePath: string; links: ReturnType<typeof urls>; limit?: number;
}) {
  if (!products.length) return <div className="theme-empty"><ThemeArtwork art={productArt(undefined, manifest)} motif={manifest.motif} name="Empty collection" /><div><span className="theme-kicker">THE NEXT CHAPTER</span><h3>Your collection is taking shape.</h3><p>Published products will appear here. Draft and archived items stay private.</p></div></div>;
  const visible = typeof limit === 'number' ? products.slice(0, limit) : products;
  return <div className={`theme-product-grid grid-${manifest.productLayout}`}>{visible.map((product, index) => <ProductCard key={product.slug} product={product} manifest={manifest} preview={preview} imageBasePath={imageBasePath} links={links} index={index} />)}</div>;
}

function CategoryShowcase({ manifest, links }: { manifest: ThemeManifest; links: ReturnType<typeof urls> }) {
  const cards = [
    { label: categoryLabel(manifest.category), note: 'Shop the collection', art: manifest.sampleProducts[0]?.art },
    { label: 'New arrivals', note: 'Just landed', art: manifest.sampleProducts[1]?.art },
    { label: 'The edit', note: 'Curated for you', art: manifest.sampleProducts[2]?.art },
  ];
  return <section className="theme-categories" id="categories"><div className="theme-section-heading"><div><span className="theme-kicker">FIND YOUR NEXT FAVOURITE</span><h2>Shop by feeling, not just by category.</h2></div><Link href={links.collection}>View all ↗</Link></div><div className="theme-category-grid">{cards.map((card, index) => <Link href={links.collection} className="theme-category-card" key={card.label}><ThemeArtwork art={card.art} motif={manifest.motif} name={card.label} /><span>0{index + 1}</span><div><small>{card.note}</small><h3>{card.label}</h3></div><b>↗</b></Link>)}</div></section>;
}

function StorySection({ store, manifest }: { store: ThemedStore; manifest: ThemeManifest }) {
  return <section className="theme-story" id="story"><span className="theme-kicker">A NOTE FROM THE SHOP</span><blockquote>{store.description || `Welcome to ${store.name}. ${manifest.description}`}</blockquote><div><span>{manifest.designIdentity}</span><strong>{store.name}</strong></div></section>;
}

function NewsletterSection({ links }: { links: ReturnType<typeof urls> }) {
  return <section className="theme-newsletter"><div><span className="theme-kicker">A LITTLE MORE, NOW AND THEN</span><h2>Good things worth sharing.</h2><p>Store updates are not connected yet. Explore the latest collection while you wait.</p></div><Link className="theme-button theme-button-primary" href={links.collection}>Discover the edit <span>↗</span></Link></section>;
}

function CollectionView(props: ResolvedRendererProps) {
  const { store, manifest, settings, products = [], preview = false, sample, imageBasePath = '/api/storefront/images' } = props;
  const links = urls(store, manifest, Boolean(sample));
  return <main className="theme-collection-main"><section className="theme-collection-hero"><span className="theme-kicker">THE COLLECTION · {categoryLabel(manifest.category).toUpperCase()}</span><h1>{settings.headline || `${store.name}, curated.`}</h1><p>{products.length} published pieces · thoughtfully presented for every screen.</p></section><CategoryShowcase manifest={manifest} links={links} /><section className="theme-collection-products" id="featured"><div className="theme-section-heading"><div><span className="theme-kicker">ALL PRODUCTS</span><h2>Find your edit.</h2></div><span>{products.length} items</span></div><ProductGrid products={products} manifest={manifest} preview={preview} imageBasePath={imageBasePath} links={links} /></section></main>;
}

function ProductDetailContent(props: ResolvedRendererProps & { product: ThemeProduct; children?: ReactNode }) {
  const { store, manifest, product, sample, imageBasePath = '/api/storefront/images', children } = props;
  const links = urls(store, manifest, Boolean(sample));
  const primary = imageFor(product);
  const primaryUrl = imageUrl(product, imageBasePath);
  return <main className="theme-product-detail"><div className="theme-product-gallery"><div className="theme-product-main-image">{primaryUrl ? <SafeThemeImage src={primaryUrl} alt={primary?.alt_text || product.name} art={productArt(product, manifest)} motif={manifest.motif} eager /> : <ThemeArtwork art={productArt(product, manifest)} motif={manifest.motif} name={product.name} />}</div>{product.images.length > 1 && <div className="theme-product-thumbs">{product.images.map((image) => <SafeThemeImage key={image.id} src={`${imageBasePath}/${image.id}`} alt={image.alt_text || product.name} art={productArt(product, manifest)} motif={manifest.motif} />)}</div>}</div><div className="theme-product-detail-copy"><Link className="theme-back-link" href={links.collection}>← Back to the collection</Link><span className="theme-kicker">{product.category ? categoryLabel(product.category) : categoryLabel(manifest.category)}</span><h1>{product.name}</h1><div className="theme-detail-price"><strong>{formatMoney(product.price_minor, product.currency)}</strong>{product.compare_at_price_minor !== null && product.compare_at_price_minor > (product.price_minor ?? 0) && <del>{formatMoney(product.compare_at_price_minor, product.currency)}</del>}</div><p className="theme-detail-description">{product.description}</p><div className="theme-variant-list"><span className="theme-kicker">OPTIONS</span>{product.variants.length ? product.variants.map((variant, index) => <div className="theme-variant-row" key={`${variant.title}-${index}`}><div><strong>{variant.title}</strong>{Object.keys(variant.options ?? {}).length > 0 && <small>{Object.entries(variant.options).map(([key, value]) => `${key}: ${value}`).join(' · ')}</small>}</div><span>{formatMoney(variant.price_minor, variant.currency)}</span><span className={`theme-stock stock-${variant.availability}`}>{availabilityLabels[variant.availability]}</span></div>) : <p>One considered option, ready when you are.</p>}</div>{children ?? <div className="theme-sample-buy"><p>Sample preview only. Connect a merchant catalog to use the secure VENDORA checkout.</p><Link className="theme-button theme-button-primary" href={links.cart}>Preview the bag <span>↗</span></Link></div>}</div></main>;
}

export function ThemedProductDetail(props: RendererProps & { product: ThemeProduct }) {
  const resolved = resolveRendererProps(props);
  if (!resolved) return null;
  return <ThemeFrame {...resolved} page="product"><ProductDetailContent {...resolved} product={props.product}>{props.children}</ProductDetailContent></ThemeFrame>;
}

function CartView(props: ResolvedRendererProps) {
  const { store, manifest, products = [], sample } = props;
  const links = urls(store, manifest, Boolean(sample));
  const items = products.slice(0, 2);
  const total = items.reduce((sum, product) => sum + (product.price_minor ?? 0), 0);
  const currency = items[0]?.currency ?? 'USD';
  return <main className="theme-cart-main"><div className="theme-cart-heading"><span className="theme-kicker">YOUR BAG</span><h1>A considered selection.</h1><p>{items.length} sample item{items.length === 1 ? '' : 's'} · preview only</p></div><div className="theme-cart-layout"><section className="theme-cart-lines">{items.length ? items.map((product) => <div className="theme-cart-line" key={product.slug}><ThemeArtwork art={productArt(product, manifest)} motif={manifest.motif} name={product.name} /><div><span className="theme-kicker">{categoryLabel(manifest.category)}</span><h2>{product.name}</h2><p>Quantity 1 · Standard</p></div><strong>{formatMoney(product.price_minor, product.currency)}</strong></div>) : <div className="theme-empty"><h2>Your bag is empty.</h2><p>Add a published product to continue to checkout.</p></div>}</section><aside className="theme-cart-summary"><span className="theme-kicker">ORDER SUMMARY</span><h2>Your edit</h2><dl><div><dt>Subtotal</dt><dd>{formatMoney(total, currency)}</dd></div><div><dt>Shipping</dt><dd>Calculated at checkout</dd></div><div className="theme-cart-total"><dt>Total</dt><dd>{formatMoney(total, currency)}</dd></div></dl><Link className="theme-button theme-button-primary" href={links.checkout}>Continue to checkout <span>↗</span></Link><p>No payment is processed in sample preview.</p></aside></div></main>;
}

function CheckoutView(props: ResolvedRendererProps) {
  const { store, manifest, sample } = props;
  const links = urls(store, manifest, Boolean(sample));
  return <main className="theme-checkout-main"><div className="theme-checkout-heading"><span className="theme-kicker">SECURE CHECKOUT · SAMPLE</span><h1>Almost there.</h1><p>This is a presentation preview. VENDORA’s real checkout and verified payment flows remain unchanged.</p></div><div className="theme-checkout-layout"><section className="theme-checkout-form-preview"><h2>Delivery details</h2><div className="theme-checkout-fields"><label>Full name<input placeholder="Alex Morgan" /></label><label>Email address<input type="email" placeholder="alex@example.com" /></label><label className="theme-wide">Address<input placeholder="123 Market Street" /></label><label>City<input placeholder="Port of Spain" /></label><label>Postal code<input placeholder="00000" /></label></div><button className="theme-button theme-button-primary" type="button" disabled>Preview only · no payment</button></section><aside className="theme-cart-summary"><span className="theme-kicker">YOUR ORDER</span><h2>{store.name}</h2><p>Two sample items are shown in the bag preview.</p><Link className="theme-text-link" href={links.cart}>← Return to bag</Link></aside></div></main>;
}

export function ThemedStorefront(props: RendererProps) {
  const resolved = resolveRendererProps(props);
  if (!resolved) return null;
  const { store, products = [], preview = false, sample, imageBasePath = '/api/storefront/images', page = 'home', manifest, settings } = resolved;
  const frameProps: ResolvedRendererProps = { ...resolved, page };
  if (page === 'product' && props.product) return <ThemedProductDetail {...frameProps} product={props.product} />;
  if (page === 'cart') return <ThemeFrame {...frameProps}><CartView {...frameProps} /></ThemeFrame>;
  if (page === 'checkout') return <ThemeFrame {...frameProps}><CheckoutView {...frameProps} /></ThemeFrame>;
  if (page === 'collection') return <ThemeFrame {...frameProps}><CollectionView {...frameProps} /></ThemeFrame>;
  const links = urls(store, manifest, Boolean(sample));
  const sections = settings.sections?.length ? settings.sections : (store.homepage_sections ?? []).map((section) => section.type).filter((section): section is ThemeManifest['supportedSections'][number] => Boolean(section));
  return <ThemeFrame {...frameProps}><main className="theme-home-main">{sections.map((section, index) => {
    if (section === 'hero') return <ThemeHero key={`hero-${index}`} {...frameProps} products={products} links={links} />;
    if (section === 'featured-products') return <section className="theme-featured" id="featured" key={`featured-${index}`}><div className="theme-section-heading"><div><span className="theme-kicker">THE COLLECTION</span><h2>Made for your everyday.</h2></div><span>{products.length ? `${products.length} PUBLISHED ITEM${products.length === 1 ? '' : 'S'}` : 'CURATED BY VENDORA'}</span></div><ProductGrid products={products} manifest={manifest} preview={preview} imageBasePath={imageBasePath} links={links} limit={manifest.family === 'dashboard' ? 6 : 4} /></section>;
    if (section === 'categories') return <CategoryShowcase key={`categories-${index}`} manifest={manifest} links={links} />;
    if (section === 'story') return <StorySection key={`story-${index}`} store={store} manifest={manifest} />;
    if (section === 'newsletter') return <NewsletterSection key={`newsletter-${index}`} links={links} />;
    return null;
  })}</main></ThemeFrame>;
}

export function ThemedCheckoutShell({ store, manifest, settings, children }: { store: ThemedStore; manifest: ThemeManifest; settings: ThemeSettings; children: ReactNode }) {
  const normalized = normalizeThemeManifest(manifest);
  const normalizedSettings = normalizeThemeSettings(settings, normalized);
  return <ThemeFrame store={store} manifest={normalized} settings={normalizedSettings} page="checkout"><div className="theme-checkout-shell">{children}</div></ThemeFrame>;
}

export function sampleRendererProps(manifest: ThemeManifest): { store: ThemedStore; products: ThemeProduct[] } {
  return { store: getPreviewStore(manifest) as unknown as ThemedStore, products: getPreviewProducts(manifest) as unknown as ThemeProduct[] };
}
