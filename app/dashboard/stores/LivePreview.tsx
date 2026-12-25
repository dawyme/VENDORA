'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { getPreviewProducts } from '@/lib/themes/engine.mjs';
import { ThemedStorefront, type ThemedStore, type ThemeProduct } from '@/lib/themes/ThemeStorefront';
import type { ThemeManifest, ThemeSettings } from '@/lib/themes/catalog.mjs';

export type PreviewStore = { name: string; slug: string; description: string; logo_url: string | null };
type Props = { store: PreviewStore; products: ThemeProduct[]; manifest: ThemeManifest; settings: ThemeSettings };

// Renders into an iframe so the storefront's own mobile breakpoints apply.
export function LivePreview({ store, products, manifest, settings }: Props) {
  const [open, setOpen] = useState(true);
  const [body, setBody] = useState<HTMLElement | null>(null);
  const [details, setDetails] = useState(store);

  // Follow unsaved edits in the store details form.
  useEffect(() => {
    const onInput = (event: Event) => {
      const input = event.target as HTMLInputElement;
      if (!input.closest?.('form.store-form') || !['name', 'description', 'logo_url'].includes(input.name)) return;
      const value = input.name === 'logo_url' ? (input.value.startsWith('https://') ? input.value : null) : input.value;
      setDetails((current) => ({ ...current, [input.name]: value }));
    };
    document.addEventListener('input', onInput);
    return () => document.removeEventListener('input', onInput);
  }, []);

  const attach = (frame: HTMLIFrameElement | null) => {
    const doc = frame?.contentDocument;
    if (!doc || doc.body === body) return;
    doc.head.innerHTML = '';
    document.querySelectorAll('style, link[rel="stylesheet"]').forEach((node) => doc.head.appendChild(node.cloneNode(true)));
    const stop = (event: Event) => event.preventDefault();
    doc.addEventListener('click', stop, true);
    doc.addEventListener('submit', stop, true);
    setBody(doc.body);
  };

  const shown = products.length ? products : (getPreviewProducts(manifest) as ThemeProduct[]);
  const previewStore = { ...details, name: details.name || 'Your store', primary_color: manifest.palette.primary, accent_color: manifest.palette.accent, theme_key: 'botanical', homepage_sections: [], seo_title: '', seo_description: '' } as ThemedStore;

  return <div className="live-preview">
    <div className="live-preview-bar"><strong>Live preview</strong><small>{products.length ? 'Your published products' : 'Sample products'} · not saved until you save the draft</small><button type="button" aria-expanded={open} onClick={() => { setOpen(!open); setBody(null); }}>{open ? 'Hide' : 'Show'}</button></div>
    {open && <iframe className="live-preview-frame" title="Live storefront preview" ref={attach} />}
    {open && body && createPortal(<ThemedStorefront store={previewStore} products={shown} manifest={manifest} settings={settings} preview device="mobile" />, body)}
  </div>;
}
