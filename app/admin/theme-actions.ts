'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requirePlatformAdmin } from '@/lib/platform-admin';

function field(data: FormData, key: string) { return String(data.get(key) ?? '').trim(); }
function finish(message: string): never { revalidatePath('/admin/themes'); redirect(`/admin/themes?message=${encodeURIComponent(message)}`); }
function fail(message: string): never { redirect(`/admin/themes?message=${encodeURIComponent(message)}`); }
function jsonField(data: FormData, key: string): unknown {
  const raw = field(data, key); if (!raw) return null;
  try { return JSON.parse(raw); } catch { throw new Error('Invalid JSON'); }
}

export async function manageTheme(data: FormData) {
  const { client } = await requirePlatformAdmin();
  const themeId = field(data, 'theme_id'); const action = field(data, 'action');
  if (!themeId) fail('Theme not found.');
  let tags: unknown = null; let featured: boolean | null = null;
  try { tags = jsonField(data, 'tags'); } catch { fail('Theme tags must be valid JSON.'); }
  if (field(data, 'featured')) featured = field(data, 'featured') === 'true';
  const accessTier = field(data, 'access_tier') || null;
  const { error } = await client.rpc('platform_manage_theme', {
    p_theme_id: themeId, p_action: action, p_category: field(data, 'category') || null,
    p_tags: tags, p_featured: featured, p_access_tier: accessTier,
  });
  if (error) fail('The theme lifecycle change could not be completed. No theme was changed.');
  finish(`Theme ${action} completed.`);
}

export async function registerTheme(data: FormData) {
  const { client } = await requirePlatformAdmin();
  let manifest: unknown; try { manifest = jsonField(data, 'manifest'); } catch { fail('Manifest must be valid JSON.'); }
  if (!manifest || typeof manifest !== 'object') fail('Enter a valid declarative theme manifest.');
  const accessTier = field(data, 'access_tier') || 'free';
  const { error } = await client.rpc('platform_register_theme', { p_manifest: manifest, p_publish: field(data, 'publish') === 'true', p_access_tier: accessTier });
  if (error) fail('The theme manifest was rejected. Check its identity, layout, palette, sections and sample catalog.');
  finish('Theme registered and audited.');
}

export async function registerThemeVersion(data: FormData) {
  const { client } = await requirePlatformAdmin();
  let manifest: unknown; try { manifest = jsonField(data, 'manifest'); } catch { fail('Manifest must be valid JSON.'); }
  if (!manifest || typeof manifest !== 'object') fail('Enter a valid declarative theme manifest.');
  const compatibility = field(data, 'compatibility') || 'compatible';
  const { error } = await client.rpc('platform_register_theme_version', { p_manifest: manifest, p_compatibility: compatibility, p_make_current: field(data, 'make_current') === 'true' });
  if (error) fail('The theme version was rejected. Check that its ID exists and its version is new.');
  finish('Theme version registered and audited.');
}

export async function setThemeCompatibility(data: FormData) {
  const { client } = await requirePlatformAdmin();
  const themeId = field(data, 'theme_id'); const version = field(data, 'version'); const compatibility = field(data, 'compatibility');
  if (!themeId || !version) fail('Theme version not found.');
  const { error } = await client.rpc('platform_set_theme_compatibility', { p_theme_id: themeId, p_version: version, p_compatibility: compatibility });
  if (error) fail('Compatibility could not be updated. Active stores were not changed.');
  finish('Theme compatibility updated and audited.');
}
