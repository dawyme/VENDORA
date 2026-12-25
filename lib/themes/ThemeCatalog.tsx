'use client';

import { useMemo, useState, type CSSProperties } from 'react';
import Link from 'next/link';
import { categoryLabel, filterThemes, themeStyle } from './engine.mjs';
import type { ThemeManifest } from './catalog.mjs';
import { ThemeArtwork } from './ThemeArtwork';

export type CatalogTheme = ThemeManifest & { access_tier?: 'free' | 'premium'; featured?: boolean };

export function ThemeCatalog({ themes }: { themes: CatalogTheme[] }) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [style, setStyle] = useState('');
  const [featuredOnly, setFeaturedOnly] = useState(false);
  const categories = useMemo(() => [...new Set(themes.map((theme) => theme.category))].sort(), [themes]);
  const styles = useMemo(() => [...new Set(themes.map((theme) => theme.designStyle))].sort(), [themes]);
  const filtered = useMemo(() => filterThemes(themes, { query, category, style, featured: featuredOnly }), [themes, query, category, style, featuredOnly]);
  const clear = () => { setQuery(''); setCategory(''); setStyle(''); setFeaturedOnly(false); };
  return <div className="theme-catalog-workspace">
    <section className="theme-catalog-hero"><div><span className="theme-catalog-kicker">VENDORA · PREMIUM STORE THEMES</span><h1>Find a storefront<br /><em>that feels like you.</em></h1><p>{themes.length} distinct, responsive design systems across {categories.length} categories. Preview real layouts, then make them yours without touching your catalog or checkout.</p></div><div className="theme-catalog-hero-stat"><strong>{themes.length}</strong><span>curated themes</span><small>{categories.length} categories · no theme charges</small></div></section>
    <section className="theme-catalog-filters" aria-label="Filter themes">
      <label className="theme-catalog-search"><span>Search</span><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search by name, style or tag…" /></label>
      <label><span>Category</span><select value={category} onChange={(event) => setCategory(event.target.value)}><option value="">All categories</option>{categories.map((item) => <option key={item} value={item}>{categoryLabel(item)}</option>)}</select></label>
      <label><span>Design style</span><select value={style} onChange={(event) => setStyle(event.target.value)}><option value="">All styles</option>{styles.map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
      <label className="theme-featured-filter"><input type="checkbox" checked={featuredOnly} onChange={(event) => setFeaturedOnly(event.target.checked)} /><span>Featured only</span></label>
      <button type="button" className="theme-clear-filters" onClick={clear}>Clear filters</button>
    </section>
    <div className="theme-catalog-results" aria-live="polite"><span>{filtered.length} of {themes.length} themes</span><span>Desktop · tablet · mobile previews included</span></div>
    {filtered.length ? <div className="theme-catalog-grid">{filtered.map((theme) => <article className="theme-catalog-card" key={theme.id}>
      <Link href={`/theme-preview/${theme.id}`} className="theme-catalog-card-art" aria-label={`Preview ${theme.name}`}>
        <div className={`theme-catalog-mini layout-${theme.family} header-${theme.header}`} style={themeStyle(theme) as CSSProperties}>
          <span className="theme-catalog-mini-nav"><b>{theme.sampleStore.name.slice(0, 1)}</b><i /><i /><i /></span>
          <div className="theme-catalog-mini-copy"><small>{categoryLabel(theme.category)}</small><strong>{theme.designStyle}</strong><span /></div>
          <ThemeArtwork art={theme.sampleProducts[0]?.art} motif={theme.motif} name={theme.name} />
        </div>
      </Link>
      <div className="theme-catalog-card-body"><div className="theme-catalog-card-top"><span>{categoryLabel(theme.category)}</span><span>{theme.access_tier === 'premium' ? 'Premium access' : 'Free · included'}</span></div><h2>{theme.name}</h2><p>{theme.description}</p><div className="theme-catalog-tags">{theme.tags.slice(0, 3).map((tag) => <span key={tag}>{tag}</span>)}</div><div className="theme-catalog-card-actions"><Link href={`/theme-preview/${theme.id}`}>View sample <span>↗</span></Link><Link href="/dashboard/stores">Install in a store <span>＋</span></Link></div></div>
    </article>)}</div> : <div className="theme-catalog-empty"><h2>No themes match those filters.</h2><p>Try a broader search or clear the filters.</p><button type="button" onClick={clear}>Show all themes</button></div>}
    <section className="theme-catalog-note"><strong>Presentation, not a payment flow.</strong><p>Theme previews use sample products and never process payment. Installing a theme only changes presentation settings; products, collections, inventory, orders and secure checkout remain merchant-owned.</p></section>
  </div>;
}
