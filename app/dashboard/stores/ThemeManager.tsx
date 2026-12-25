'use client';

import { useMemo, useState, type CSSProperties } from 'react';
import Link from 'next/link';
import { categoryLabel, normalizeThemeSettings, themeStyle } from '@/lib/themes/engine.mjs';
import type { ThemeManifest, ThemeNavigationItem, ThemeSection, ThemeSettings } from '@/lib/themes/catalog.mjs';
import { ThemeArtwork } from '@/lib/themes/ThemeArtwork';
import { publishTheme, rollbackTheme, saveThemeDraft } from './theme-actions';

type ManagedTheme = ThemeManifest & { access_tier?: 'free' | 'premium' };
type Draft = { theme_id: string; version: string; settings: ThemeSettings; status: 'draft' | 'published'; updated_at?: string };
type History = { id: string; action: 'published' | 'rolled_back'; theme_id: string | null; version: string | null; created_at: string };
type Props = {
  storeId: string; slug: string; themes: ManagedTheme[];
  currentThemeId?: string | null; currentVersion?: string | null; currentSettings?: ThemeSettings;
  draft?: Draft | null; history?: History[];
};

const fonts = ['theme', 'serif', 'sans', 'display', 'mono', 'rounded'] as const;
const sectionLabels: Record<ThemeSection, string> = { hero: 'Hero', 'featured-products': 'Featured products', categories: 'Categories', story: 'Our story', newsletter: 'Newsletter' };

export function ThemeManager({ storeId, slug, themes, currentThemeId, currentVersion, currentSettings, draft, history = [] }: Props) {
  const initialId = draft?.theme_id ?? currentThemeId ?? themes[0]?.id ?? '';
  const [selectedId, setSelectedId] = useState(initialId);
  const selected = themes.find((theme) => theme.id === selectedId) ?? themes[0];
  const [settings, setSettings] = useState<ThemeSettings>(() => normalizeThemeSettings(draft?.settings ?? currentSettings ?? {}, selected));
  const categories = useMemo(() => [...new Set(themes.map((theme) => theme.category))].sort(), [themes]);
  if (!selected) return <div className="permission-note">No themes are available in this environment.</div>;
  const navigation = settings.navigation ?? [];
  const sections = settings.sections?.length ? settings.sections : selected.supportedSections;
  const canPublish = draft?.status === 'draft';
  const canRollback = history[0]?.action === 'published';
  const choose = (id: string) => {
    const theme = themes.find((item) => item.id === id);
    if (!theme) return;
    setSelectedId(id); setSettings(normalizeThemeSettings({}, theme));
  };
  const updateNavigation = (index: number, key: keyof ThemeNavigationItem, value: string) => {
    setSettings((current) => ({ ...current, navigation: (current.navigation ?? []).map((item, itemIndex) => itemIndex === index ? { ...item, [key]: value } : item) }));
  };
  const toggleSection = (section: ThemeSection) => {
    setSettings((current) => {
      const currentSections = current.sections?.length ? current.sections : selected.supportedSections;
      if (currentSections.includes(section) && currentSections.length === 1) return current;
      const next = currentSections.includes(section) ? currentSections.filter((item) => item !== section) : selected.supportedSections.filter((item) => currentSections.includes(item) || item === section);
      return { ...current, sections: next };
    });
  };
  return <section className="theme-manager" aria-labelledby="theme-manager-title">
    <div className="theme-manager-heading"><div><span className="eyebrow-label">PREMIUM THEME ENGINE <i /></span><h2 id="theme-manager-title">Make the storefront yours.</h2><p>Install a design as a private draft, customize it, preview every screen, then publish when ready.</p></div><Link href="/themes" className="theme-manager-browse">Browse all {themes.length} themes <span>↗</span></Link></div>
    <div className="theme-manager-grid">
      <form className="theme-manager-editor" action={saveThemeDraft}>
        <input type="hidden" name="store_id" value={storeId} /><input type="hidden" name="slug" value={slug} /><input type="hidden" name="theme_id" value={selected.id} /><input type="hidden" name="version" value={selected.version} /><input type="hidden" name="settings" value={JSON.stringify(settings)} />
        <div className="theme-manager-field theme-manager-theme-field"><label htmlFor="premium-theme">Theme</label><select id="premium-theme" value={selected.id} onChange={(event) => choose(event.target.value)}>{categories.map((category) => <optgroup key={category} label={categoryLabel(category)}>{themes.filter((theme) => theme.category === category).map((theme) => <option key={theme.id} value={theme.id}>{theme.name} · v{theme.version}</option>)}</optgroup>)}</select><small>{selected.designIdentity} · {selected.access_tier === 'premium' ? 'Premium access' : 'Free · included'}</small></div>
        <div className="theme-manager-selected" style={themeStyle(selected, settings) as CSSProperties}><ThemeArtwork art={selected.sampleProducts[0]?.art} motif={selected.motif} name={selected.name} /><div><span>{categoryLabel(selected.category)}</span><strong>{selected.name}</strong><small>{selected.features.slice(0, 3).join(' · ')}</small></div></div>
        <div className="theme-manager-field-grid"><label><span>Headline</span><input value={settings.headline ?? ''} maxLength={160} onChange={(event) => setSettings((current) => ({ ...current, headline: event.target.value }))} placeholder={`${selected.sampleStore.name} — a considered edit.`} /></label><label><span>Announcement</span><input value={settings.bannerText ?? ''} maxLength={160} onChange={(event) => setSettings((current) => ({ ...current, bannerText: event.target.value }))} placeholder="A short note for your customers" /></label><label><span>Primary colour</span><input type="color" value={settings.primaryColor ?? selected.palette.primary} onChange={(event) => setSettings((current) => ({ ...current, primaryColor: event.target.value }))} /></label><label><span>Accent colour</span><input type="color" value={settings.accentColor ?? selected.palette.accent} onChange={(event) => setSettings((current) => ({ ...current, accentColor: event.target.value }))} /></label><label><span>Typography</span><select value={settings.font ?? 'theme'} onChange={(event) => setSettings((current) => ({ ...current, font: event.target.value as ThemeSettings['font'] }))}>{fonts.map((font) => <option key={font} value={font}>{font === 'theme' ? 'Theme default' : font}</option>)}</select></label><label><span>Secure logo URL (optional)</span><input type="url" value={settings.logoUrl ?? ''} maxLength={2048} onChange={(event) => setSettings((current) => ({ ...current, logoUrl: event.target.value }))} placeholder="https://…" /></label></div>
        <fieldset className="theme-manager-sections"><legend>Homepage sections</legend><p>Choose the supported sections for this design. At least one stays enabled.</p><div>{selected.supportedSections.map((section) => <label key={section}><input type="checkbox" checked={sections.includes(section)} onChange={() => toggleSection(section)} /><span>{sectionLabels[section]}</span></label>)}</div></fieldset>
        <fieldset className="theme-manager-navigation"><legend>Navigation</legend><p>Internal links only. Add up to eight items.</p>{navigation.map((item, index) => <div className="theme-navigation-row" key={index}><input aria-label={`Navigation ${index + 1} label`} value={item.label} maxLength={40} onChange={(event) => updateNavigation(index, 'label', event.target.value)} /><input aria-label={`Navigation ${index + 1} link`} value={item.href} maxLength={200} onChange={(event) => updateNavigation(index, 'href', event.target.value)} /><button type="button" onClick={() => setSettings((current) => ({ ...current, navigation: (current.navigation ?? []).filter((_, itemIndex) => itemIndex !== index) }))} aria-label={`Remove navigation item ${index + 1}`}>×</button></div>)}{navigation.length < 8 && <button type="button" className="theme-add-navigation" onClick={() => setSettings((current) => ({ ...current, navigation: [...(current.navigation ?? []), { label: 'New link', href: '#featured' }] }))}>＋ Add navigation link</button>}</fieldset>
        <div className="theme-manager-savebar"><span>Drafts are private. Publishing changes only the theme presentation.</span><button className="button-primary" type="submit">Save & install draft <span>↗</span></button></div>
      </form>
      <aside className="theme-manager-side">
        <div className="theme-manager-status"><span className={`theme-draft-dot ${draft?.status ?? 'current'}`}/><div><small>CURRENT WORKSPACE STATE</small><strong>{draft ? draft.status === 'draft' ? 'Draft awaiting review' : 'Draft published' : currentThemeId ? 'Premium theme active' : 'Legacy theme active'}</strong><p>{draft ? `Selected: ${selected.name} v${selected.version}` : currentThemeId ? `Active version: ${currentVersion ?? 'unknown'}` : 'Choose a theme to begin.'}</p></div></div>
        <Link className="button-secondary theme-preview-button" href={`/store-preview/${slug}?theme=${draft ? 'draft' : 'current'}&device=desktop`}>Preview storefront <span>◉</span></Link>
        <form action={publishTheme}><input type="hidden" name="store_id" value={storeId} /><input type="hidden" name="slug" value={slug} /><button className="button-primary" type="submit" disabled={!canPublish}>Publish theme <span>↗</span></button></form>
        <form action={rollbackTheme}><input type="hidden" name="store_id" value={storeId} /><input type="hidden" name="slug" value={slug} /><button className="button-outline-danger" type="submit" disabled={!canRollback}>Rollback last publish</button></form>
        {!canPublish && <p className="theme-manager-hint">Save a new draft to enable publishing. Your live theme stays unchanged while you edit.</p>}
        <div className="theme-manager-safety"><strong>Your commerce stays intact.</strong><p>Products, collections, cart, checkout, payments, inventory, fulfilment and reconciliation are not modified by theme actions.</p></div>
        <p className="theme-manager-pricing">Built-in themes are included at no charge. No theme purchase price or merchant fee is configured.</p>
      </aside>
    </div>
    {history.length > 0 && <details className="theme-history"><summary>Theme history <span>{history.length} event{history.length === 1 ? '' : 's'}</span></summary><div>{history.map((event) => <div key={event.id}><span className={event.action === 'published' ? 'history-published' : 'history-rollback'}>{event.action === 'published' ? 'Published' : 'Rolled back'}</span><span>{event.theme_id ?? 'Legacy theme'} {event.version ? `v${event.version}` : ''}</span><time dateTime={event.created_at}>{new Date(event.created_at).toLocaleString()}</time></div>)}</div></details>}
  </section>;
}
