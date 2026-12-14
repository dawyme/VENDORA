'use client';

import { useState } from 'react';
import Image from 'next/image';
import { saveStore } from '@/app/actions';

type StoreValues = {
  id?: string; name?: string; slug?: string; description?: string; logo_url?: string | null;
  primary_color?: string; accent_color?: string; theme_key?: string; homepage_sections?: Array<{ type?: string }>;
  seo_title?: string; seo_description?: string; status?: string;
};
const sectionOptions = [
  ['hero', 'Hero introduction', 'Lead with your store’s point of view.'],
  ['featured-products', 'Featured products', 'A future-ready home for your catalog.'],
  ['story', 'Brand story', 'Tell customers what makes you different.'],
  ['newsletter', 'Newsletter sign-up', 'A place for future customer updates.'],
] as const;
const themes = [
  { key: 'botanical', name: 'Botanical', line: 'Warm, natural, considered', swatches: ['#214735', '#d9e7c9', '#f3efe5'] },
  { key: 'atelier', name: 'Atelier', line: 'Editorial, product-led', swatches: ['#563b36', '#d2a184', '#f3ece5'] },
  { key: 'horizon', name: 'Horizon', line: 'Airy, confident, modern', swatches: ['#35566b', '#b6d5d1', '#eef2ef'] },
];

export function StoreForm({ store }: { store?: StoreValues }) {
  const [name, setName] = useState(store?.name ?? '');
  const [slug, setSlug] = useState(store?.slug ?? '');
  const [description, setDescription] = useState(store?.description ?? '');
  const [logoUrl, setLogoUrl] = useState(store?.logo_url ?? '');
  const [theme, setTheme] = useState(store?.theme_key ?? 'botanical');
  const [primary, setPrimary] = useState(store?.primary_color ?? '#183d2c');
  const [accent, setAccent] = useState(store?.accent_color ?? '#d4f277');
  const [sections, setSections] = useState<string[]>(store?.homepage_sections?.map((item) => item.type).filter((item): item is string => Boolean(item)) ?? ['hero', 'featured-products', 'story']);
  const [showSeo, setShowSeo] = useState(Boolean(store?.seo_title || store?.seo_description));
  const toggleSection = (key: string) => setSections((current) => current.includes(key) ? current.filter((item) => item !== key) : [...current, key]);
  const moveSection = (index: number, direction: -1 | 1) => setSections((current) => {
    const target = index + direction;
    if (target < 0 || target >= current.length) return current;
    const next = [...current]; [next[index], next[target]] = [next[target], next[index]]; return next;
  });
  const selectedTheme = themes.find((item) => item.key === theme) ?? themes[0];

  return <div className="builder-workbench">
    <form action={saveStore} className="store-form">
      {store?.id && <input type="hidden" name="store_id" value={store.id} />}
      <section className="editor-section"><div className="editor-section-heading"><span className="section-index">01</span><div><span className="eyebrow-label">THE FOUNDATIONS</span><h3>Make it yours.</h3><p>Your store name and URL are the start of a distinct online home.</p></div></div>
        <div className="field-grid two-col">
          <label>Store name<input name="name" value={name} onChange={(event) => setName(event.target.value)} minLength={2} maxLength={100} placeholder="Juniper & Co." required /></label>
          <label>Store URL<div className="slug-input"><span>vendora.store/s/</span><input name="slug" value={slug} onChange={(event) => setSlug(event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))} pattern="[a-z0-9]+(-[a-z0-9]+)*" minLength={3} maxLength={48} placeholder="juniper-co" required /></div></label>
          <label className="field-wide">Short introduction<textarea name="description" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={1000} rows={3} placeholder="A few words about what makes your shop yours." /></label>
          <label className="field-wide">Logo image URL <span className="field-aside">Optional · upload hosting is coming next</span><input name="logo_url" type="url" value={logoUrl} onChange={(event) => setLogoUrl(event.target.value)} placeholder="https://your-site.com/logo.png" /></label>
        </div>
      </section>

      <section className="editor-section"><div className="editor-section-heading"><span className="section-index">02</span><div><span className="eyebrow-label">VISUAL IDENTITY</span><h3>Set the atmosphere.</h3><p>Choose a considered theme, then tune it to your brand.</p></div></div>
        <fieldset className="theme-picker"><legend className="sr-only">Choose a storefront theme</legend>{themes.map((choice) => <label className={`theme-option ${theme === choice.key ? 'selected' : ''}`} key={choice.key}><input type="radio" name="theme_key" value={choice.key} checked={theme === choice.key} onChange={() => setTheme(choice.key)} /><span className={`theme-art theme-art-${choice.key}`}><i /><i /><i /><b>{choice.name.slice(0, 1)}</b></span><strong>{choice.name}</strong><small>{choice.line}</small><span className="theme-check" aria-hidden="true">✓</span></label>)}</fieldset>
        <div className="color-controls"><label><span className="color-swatch" style={{ backgroundColor: primary }}><input type="color" aria-label="Primary brand color" name="primary_color" value={primary} onChange={(event) => setPrimary(event.target.value)} /></span><span><strong>Primary</strong><small>{primary.toUpperCase()}</small></span></label><label><span className="color-swatch" style={{ backgroundColor: accent }}><input type="color" aria-label="Accent brand color" name="accent_color" value={accent} onChange={(event) => setAccent(event.target.value)} /></span><span><strong>Accent</strong><small>{accent.toUpperCase()}</small></span></label></div>
      </section>

      <section className="editor-section"><div className="editor-section-heading"><span className="section-index">03</span><div><span className="eyebrow-label">HOMEPAGE STRUCTURE</span><h3>Choose your sections.</h3><p>Reorder visible sections. A full drag-and-drop canvas is planned, not included yet.</p></div></div>
        <div className="section-manager">{sections.map((key, index) => { const option = sectionOptions.find(([sectionKey]) => sectionKey === key); return option ? <div className="managed-section" key={key}><span className="section-drag-mark" aria-hidden="true">⠿</span><span className="managed-index">0{index + 1}</span><span className="managed-copy"><strong>{option[1]}</strong><small>{option[2]}</small></span><button type="button" aria-label={`Move ${option[1]} up`} disabled={index === 0} onClick={() => moveSection(index, -1)}>↑</button><button type="button" aria-label={`Move ${option[1]} down`} disabled={index === sections.length - 1} onClick={() => moveSection(index, 1)}>↓</button><button className="remove-section" type="button" aria-label={`Remove ${option[1]}`} onClick={() => toggleSection(key)}>×</button><input type="hidden" name="sections" value={key} /></div> : null; })}
          <div className="add-section-row"><span>ADD A SECTION</span>{sectionOptions.filter(([key]) => !sections.includes(key)).map(([key, label]) => <button type="button" key={key} onClick={() => toggleSection(key)}>＋ {label}</button>)}</div>
          {sections.length === 0 && <p className="section-validation" role="status">Add at least one homepage section before saving.</p>}
        </div>
      </section>

      <section className="editor-section seo-editor-section"><button className="seo-toggle" type="button" aria-expanded={showSeo} onClick={() => setShowSeo((show) => !show)}><span className="section-index">04</span><span><span className="eyebrow-label">DISCOVERY</span><strong>Search & social preview</strong><small>Shape how your storefront appears in search results.</small></span><span className="toggle-chevron">{showSeo ? '−' : '+'}</span></button>{showSeo && <div className="field-grid two-col seo-fields"><label>Page title <span className="field-aside">Up to 70 characters</span><input name="seo_title" maxLength={70} defaultValue={store?.seo_title ?? ''} placeholder={name || 'Your store name'} /></label><label>Search description <span className="field-aside">Up to 200 characters</span><textarea name="seo_description" maxLength={200} rows={2} defaultValue={store?.seo_description ?? ''} placeholder="A concise introduction for search and sharing." /></label></div>}</section>
      <div className="editor-savebar"><div><span className={`draft-state-dot ${store?.status === 'published' ? 'live-state-dot' : ''}`} />{store?.status === 'published' ? 'Changes apply to the live storefront' : 'Changes stay private until you publish'}</div><button className="button-primary" disabled={sections.length === 0}>Save changes <span>↗</span></button></div>
    </form>

    <aside className="builder-preview-column"><div className="preview-title-row"><div><span className="eyebrow-label">LIVE PREVIEW</span><strong>Storefront</strong></div><span className="preview-private"><i /> PRIVATE</span></div><div className="preview-device"><div className="preview-browser-bar"><span /><span /><span /><small>vendora.store/s/{slug || 'your-store'}</small></div><div className={`live-store-mini theme-${theme}`} style={{ '--preview-primary': primary, '--preview-accent': accent } as React.CSSProperties}><header>{logoUrl.startsWith('https://') ? <Image className="mini-logo-image" src={logoUrl} alt="" width={15} height={15} unoptimized /> : <span className="mini-logo">{name.slice(0, 1).toUpperCase() || 'V'}</span>}<strong>{name || 'Your store name'}</strong><span className="mini-menu">☰</span></header>{sections.includes('hero') && <section className="mini-hero"><small>INDEPENDENT BY DESIGN</small><h4>{name || 'Your story'}<br /><em>starts here.</em></h4><p>{description || 'A short introduction to your store will appear here.'}</p><span>EXPLORE THE STORE ↗</span><div className="mini-art"><b>{name.slice(0, 1).toUpperCase() || 'V'}</b></div></section>}{sections.includes('featured-products') && <section className="mini-products"><small>THE COLLECTION</small><strong>Made for your everyday.</strong><div><i /><i /><i /></div><span>Product listings will appear when your catalog is ready.</span></section>}{sections.includes('story') && <section className="mini-story"><small>OUR POINT OF VIEW</small><p>{description || 'A note from your independent shop.'}</p></section>}{sections.includes('newsletter') && <section className="mini-newsletter">A little more, now and then.</section>}<footer>POWERED BY VENDORA</footer></div></div><div className="preview-disclaimer"><span>◉</span><p>This is a live visual preview of your current draft. It includes no products or transaction data.</p></div><div className="preview-theme-summary"><span className={`theme-dot theme-dot-${theme}`} /><span><strong>{selectedTheme.name}</strong><small>{selectedTheme.line}</small></span><span className="preview-color-pair"><i style={{ background: primary }} /><i style={{ background: accent }} /></span></div></aside>
  </div>;
}
