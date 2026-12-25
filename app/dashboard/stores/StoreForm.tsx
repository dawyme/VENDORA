'use client';

import { useState } from 'react';
import Image from 'next/image';
import { saveStore } from '@/app/actions';

type StoreValues = {
  id?: string; name?: string; slug?: string; description?: string; logo_url?: string | null;
  primary_color?: string; accent_color?: string; theme_key?: string; homepage_sections?: Array<{ type?: string }>;
  seo_title?: string; seo_description?: string; status?: string;
};
export function StoreForm({ store }: { store?: StoreValues }) {
  const [name, setName] = useState(store?.name ?? '');
  const [slug, setSlug] = useState(store?.slug ?? '');
  const [description, setDescription] = useState(store?.description ?? '');
  const [logoUrl, setLogoUrl] = useState(store?.logo_url ?? '');
  const [showSeo, setShowSeo] = useState(Boolean(store?.seo_title || store?.seo_description));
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

      <input type="hidden" name="theme_key" value={store?.theme_key ?? 'botanical'} />
      <input type="hidden" name="primary_color" value={store?.primary_color ?? '#183d2c'} />
      <input type="hidden" name="accent_color" value={store?.accent_color ?? '#d4f277'} />
      {(store?.homepage_sections?.map((item) => item.type) ?? ['hero', 'featured-products', 'story']).map((type) => <input key={type} type="hidden" name="sections" value={type} />)}
      <section className="editor-section seo-editor-section"><button className="seo-toggle" type="button" aria-expanded={showSeo} onClick={() => setShowSeo((show) => !show)}><span className="section-index">02</span><span><span className="eyebrow-label">DISCOVERY</span><strong>Search & social preview</strong><small>Shape how your storefront appears in search results.</small></span><span className="toggle-chevron">{showSeo ? '−' : '+'}</span></button>{showSeo && <div className="field-grid two-col seo-fields"><label>Page title <span className="field-aside">Up to 70 characters</span><input name="seo_title" maxLength={70} defaultValue={store?.seo_title ?? ''} placeholder={name || 'Your store name'} /></label><label>Search description <span className="field-aside">Up to 200 characters</span><textarea name="seo_description" maxLength={200} rows={2} defaultValue={store?.seo_description ?? ''} placeholder="A concise introduction for search and sharing." /></label></div>}</section>
      <div className="editor-savebar"><div><span className={`draft-state-dot ${store?.status === 'published' ? 'live-state-dot' : ''}`} />{'Changes stay private until you publish'}</div><button className="button-primary">Save draft <span>↗</span></button></div>
    </form>

  </div>;
}
