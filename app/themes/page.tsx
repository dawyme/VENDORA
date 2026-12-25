export const dynamic = 'force-dynamic';
import type { Metadata } from 'next';
import { supabase } from '@/lib/supabase/server';
import { listThemes } from '@/lib/themes/catalog.mjs';
import { ThemeCatalog, type CatalogTheme } from '@/lib/themes/ThemeCatalog';

export const metadata: Metadata = { title: 'Theme Store · VENDORA', description: 'Explore distinctive VENDORA storefront themes across twenty categories.' };

type RegistryRow = { manifest: CatalogTheme; access_tier?: 'free' | 'premium'; featured?: boolean };

async function loadThemes(): Promise<CatalogTheme[]> {
  const fallback = listThemes().map((theme, index) => ({ ...theme, access_tier: 'free' as const, featured: index % 9 === 0 }));
  try {
    const client = await supabase({ readOnly: true });
    const { data, error } = await client.rpc('get_published_theme_catalog');
    if (error) return fallback;
    let rows: RegistryRow[];
    if (Array.isArray(data)) rows = data as RegistryRow[];
    else if (data && typeof data === 'object' && Array.isArray((data as { themes?: unknown }).themes)) rows = (data as { themes: RegistryRow[] }).themes;
    else return fallback;
    // A successful empty catalog is meaningful (for example, every theme is unpublished).
    return rows.filter((row) => row.manifest && typeof row.manifest === 'object').map((row) => ({ ...row.manifest, access_tier: row.access_tier === 'premium' ? 'premium' : 'free', featured: row.featured === true }));
  } catch {
    // The static catalog keeps the public Theme Store usable before a database migration.
    return fallback;
  }
}

export default async function ThemeStorePage() {
  const themes = await loadThemes();
  return <main className="theme-store-page"><ThemeCatalog themes={themes} /></main>;
}
