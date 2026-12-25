import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { listThemes } from '../lib/themes/catalog.mjs';
import { sampleRendererProps, ThemedStorefront } from '../lib/themes/ThemeStorefront.tsx';
import { StorefrontRenderer } from '../lib/themes/StorefrontRenderer.tsx';

const themes = listThemes();
const render = (props) => renderToStaticMarkup(React.createElement(ThemedStorefront, props));

test('Phase 5 renders every theme on desktop, tablet and mobile with real storefront markup', { timeout: 120000 }, () => {
  assert.ok(themes.length >= 70);
  for (const theme of themes) {
    const { store, products } = sampleRendererProps(theme);
    for (const device of ['desktop', 'tablet', 'mobile']) {
      const html = render({ store, products, manifest: theme, settings: store.theme_settings, preview: true, sample: true, device });
      assert.match(html, new RegExp(`data-theme-id="${theme.id}"`));
      assert.match(html, /theme-header/);
      assert.match(html, /theme-footer/);
      assert.match(html, new RegExp(`device-${device}`));
      assert.match(html, /<svg/);
      assert.ok(html.includes(products[0].name), `${theme.id} did not render its sample catalog`);
    }
    const product = products[0];
    const detail = render({ store, products, manifest: theme, settings: store.theme_settings, preview: true, sample: true, page: 'product', product });
    assert.match(detail, /theme-product-detail/);
    assert.ok(detail.includes(product.name));
    assert.match(detail, /theme-variant-list/);
  }
});

test('Phase 5 renderer respects unavailable manifests and retains legacy fallback', () => {
  const theme = themes[0];
  const { store, products } = sampleRendererProps(theme);
  const unavailable = renderToStaticMarkup(React.createElement(StorefrontRenderer, {
    store: { ...store, theme_manifest: null }, products,
    legacyFallback: React.createElement('div', null, 'Legacy storefront fallback'),
  }));
  assert.match(unavailable, /Legacy storefront fallback/);
  assert.doesNotMatch(unavailable, /data-theme-id/);

  const staticFallback = renderToStaticMarkup(React.createElement(StorefrontRenderer, {
    store, products,
  }));
  assert.match(staticFallback, new RegExp(`data-theme-id="${theme.id}"`));
});

test('Phase 5 representative themes render collection, bag, checkout and safe fallback states', { timeout: 120000 }, () => {
  const representatives = themes.filter((_, index) => index % 6 === 0);
  assert.ok(representatives.length >= 10);
  for (const theme of representatives) {
    const { store, products } = sampleRendererProps(theme);
    for (const page of ['collection', 'cart', 'checkout']) {
      const html = render({ store, products, manifest: theme, settings: store.theme_settings, preview: true, sample: true, page });
      assert.match(html, new RegExp(`data-theme-id="${theme.id}"`));
      assert.match(html, /theme-preview-banner/);
      assert.doesNotMatch(html, /<script/i);
    }
    const empty = render({ store: { ...store, name: 'Empty merchant' }, products: [], manifest: theme, settings: store.theme_settings, preview: true, sample: true });
    assert.match(empty, /taking shape/);
  }
});
