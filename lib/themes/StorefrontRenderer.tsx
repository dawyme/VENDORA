import type { ReactNode } from 'react';
import { Storefront, type PublicStore, type StorefrontProduct } from '@/lib/stores/Storefront';
import { normalizeThemeManifest, normalizeThemeSettings, resolveTheme } from './engine.mjs';
import type { ThemeManifest, ThemeSettings } from './catalog.mjs';
import { ThemedStorefront, type ThemeDevice, type ThemePage, type ThemeProduct, type ThemedStore } from './ThemeStorefront';

type RendererStore = PublicStore & {
  theme_id?: string | null; theme_version?: string | null; theme_settings?: ThemeSettings;
  theme_manifest?: ThemeManifest | null;
};

type StorefrontRendererProps = {
  store: RendererStore;
  products?: ThemeProduct[] | StorefrontProduct[];
  preview?: boolean;
  sample?: boolean;
  imageBasePath?: string;
  manifest?: ThemeManifest;
  settings?: ThemeSettings;
  page?: ThemePage;
  product?: ThemeProduct;
  device?: ThemeDevice;
  children?: ReactNode;
  /** Keeps the original product/checkout presentation when a theme is unavailable or incompatible. */
  legacyFallback?: ReactNode;
};

/** Resolve presentation without ever replacing the merchant's catalog or checkout data. */
export function StorefrontRenderer(props: StorefrontRendererProps) {
  const fallback = props.legacyFallback ?? <Storefront
    store={props.store}
    products={props.products as StorefrontProduct[] | undefined}
    preview={props.preview}
    imageBasePath={props.imageBasePath}
  />;
  let manifest: ThemeManifest;
  let settings: ThemeSettings;
  try {
    if (props.manifest) {
      manifest = normalizeThemeManifest(props.manifest);
      settings = normalizeThemeSettings(props.settings ?? {}, manifest);
    } else {
      // The public RPC always includes theme_manifest, using null when the assigned
      // theme is unavailable. Do not resurrect it from the static catalog in that case.
      if (props.store.theme_manifest === null) return fallback;
      const additional = props.store.theme_manifest ? [props.store.theme_manifest] : [];
      const resolved = resolveTheme(props.store as ThemedStore, additional);
      if (!resolved.manifest || !resolved.compatible) return fallback;
      manifest = resolved.manifest;
      settings = resolved.settings;
    }
  } catch {
    return fallback;
  }
  return <ThemedStorefront
    {...props}
    store={props.store as ThemedStore}
    products={props.products as ThemeProduct[] | undefined}
    manifest={manifest}
    settings={settings}
  />;
}
