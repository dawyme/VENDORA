'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireMerchant } from '@/lib/merchant';
import { getTheme } from '@/lib/themes/catalog.mjs';
import { assertSafeThemeJson, normalizeThemeSettings } from '@/lib/themes/engine.mjs';

function field(data: FormData, key: string) { return String(data.get(key) ?? '').trim(); }
function editorPath(storeId: string) { return storeId ? `/dashboard/stores/${storeId}` : '/dashboard/stores'; }
function fail(storeId: string, message: string): never { redirect(`${editorPath(storeId)}?message=${encodeURIComponent(message)}`); }
function saved(storeId: string, slug: string, key: string): never {
  revalidatePath(editorPath(storeId)); revalidatePath(`/store-preview/${slug}`); revalidatePath(`/s/${slug}`);
  redirect(`${editorPath(storeId)}?${key}=1`);
}
function settingsFrom(data: FormData, themeId: string) {
  let input: unknown;
  try { input = JSON.parse(field(data, 'settings') || '{}'); } catch { throw new Error('Invalid theme settings JSON'); }
  assertSafeThemeJson(input, 'settings');
  const manifest = getTheme(themeId);
  return manifest ? normalizeThemeSettings(input, manifest) : input;
}

export async function saveThemeDraft(data: FormData) {
  const { client } = await requireMerchant();
  const storeId = field(data, 'store_id'); const slug = field(data, 'slug');
  const themeId = field(data, 'theme_id'); const version = field(data, 'version');
  if (!storeId || !slug || !themeId || !version) fail(storeId || '/dashboard/stores', 'Choose a theme before saving.');
  let settings: unknown;
  try { settings = settingsFrom(data, themeId); } catch { fail(storeId, 'Check the theme settings and try again.'); }
  // The logo is managed once, in store details.
  if (settings && typeof settings === 'object') delete (settings as Record<string, unknown>).logoUrl;
  const { error } = await client.rpc('merchant_save_theme_draft', { p_store_id: storeId, p_theme_id: themeId, p_version: version, p_settings: settings });
  if (error) fail(storeId, error.message?.includes('permission') ? 'You do not have permission to edit this storefront.' : 'The theme draft could not be saved. Check the settings and try again.');
  saved(storeId, slug, 'theme_saved');
}

export async function publishStoreChanges(data: FormData) {
  const { client } = await requireMerchant();
  const storeId = field(data, 'store_id'); const slug = field(data, 'slug');
  if (!storeId || !slug) fail(storeId || '/dashboard/stores', 'Store not found.');
  const { data: changed, error } = await client.rpc('publish_store_changes', { p_store_id: storeId });
  if (error) fail(storeId, 'Your changes could not be published. Your live storefront is unchanged.');
  if (!changed) fail(storeId, 'There are no saved changes to publish.');
  const { data: store } = await client.from('stores').select('slug').eq('id', storeId).maybeSingle();
  if (store && store.slug !== slug) revalidatePath(`/s/${store.slug}`);
  saved(storeId, slug, 'theme_published');
}

export async function rollbackTheme(data: FormData) {
  const { client } = await requireMerchant();
  const storeId = field(data, 'store_id'); const slug = field(data, 'slug');
  if (!storeId || !slug) fail(storeId || '/dashboard/stores', 'Store not found.');
  const { error } = await client.rpc('merchant_rollback_theme', { p_store_id: storeId });
  if (error) fail(storeId, error.message?.includes('changed') ? 'Reload the store before rolling back because the active theme changed.' : 'No rollback is available for this storefront.');
  saved(storeId, slug, 'theme_rolled_back');
}
