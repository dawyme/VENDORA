'use server';
import { redirect } from 'next/navigation';
import { supabase } from '@/lib/supabase/server';
import { siteOrigin } from '@/lib/site-url.mjs';
import { createInitialBusiness } from '@/lib/onboarding.mjs';
import { revalidatePath } from 'next/cache';
import { requireMerchant } from '@/lib/merchant';
import { isMissingPlatformRpc } from '@/lib/platform-admin';
import { hasEnforceableStoreEntitlement, isMissingRpc, readFreeStarterProvisioning } from '@/lib/plan-availability.mjs';

function value(data: FormData, key: string) { return String(data.get(key) || '').trim(); }
function fail(path: string, message: string): never { redirect(`${path}?message=${encodeURIComponent(message)}`); }
export async function signUp(data: FormData) {
  const email = value(data, 'email'); const password = String(data.get('password') || '');
  if (!email || password.length < 8) fail('/signup', 'Enter an email and a password of at least 8 characters.');
  const client = await supabase();
  const { error } = await client.auth.signUp({ email, password, options: { emailRedirectTo: `${siteOrigin()}/auth/callback` } });
  if (error) fail('/signup', 'Unable to create account. Please check your details and try again.');
  fail('/login', 'If registration is available, check your email to confirm your account, then sign in.');
}
export async function signIn(data: FormData) {
  const client = await supabase();
  const { error } = await client.auth.signInWithPassword({ email: value(data, 'email'), password: String(data.get('password') || '') });
  if (error) fail('/login', 'Unable to sign in. Check your credentials and confirm your email.');
  const { data: isActive, error: accessError } = await client.rpc('platform_user_is_active');
  if (accessError && !isMissingPlatformRpc(accessError)) fail('/login', 'Unable to verify account access. Please try again.');
  if (!accessError && isActive === false) {
    await client.auth.signOut();
    fail('/login', 'This account is suspended. Contact VENDORA platform support.');
  }
  const { data: platformRole, error: roleError } = await client.rpc('platform_my_role');
  if (roleError && !isMissingPlatformRpc(roleError)) fail('/login', 'Unable to verify workspace access. Please try again.');
  if (platformRole === 'SUPER_ADMIN' || platformRole === 'PLATFORM_ADMIN') redirect('/admin');
  redirect('/dashboard');
}
export async function signOut() { const client = await supabase(); const { error } = await client.auth.signOut(); if (error) fail('/dashboard', 'Unable to sign out. Please try again.'); redirect('/'); }
export async function forgotPassword(data: FormData) {
  const email = value(data, 'email');
  if (!email) fail('/forgot-password', 'Enter your email address.');
  const client = await supabase();
  await client.auth.resetPasswordForEmail(email, { redirectTo: `${siteOrigin()}/auth/callback?next=reset-password` });
  fail('/forgot-password', 'If an account exists, a recovery email will be sent.');
}
export async function resetPassword(data: FormData) {
  const password = String(data.get('password') || '');
  if (password.length < 8) fail('/reset-password', 'Use at least 8 characters.');
  const client = await supabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) fail('/login', 'Open the recovery link from your email first.');
  const { error } = await client.auth.updateUser({ password });
  if (error) fail('/reset-password', 'Unable to update password. Request a new recovery link.');
  await client.auth.signOut();
  fail('/login', 'Password updated. Sign in with your new password.');
}
export async function onboard(data: FormData) {
  const name = value(data, 'name');
  if (name.length < 2 || name.length > 100) fail('/onboarding', 'Business name must be between 2 and 100 characters.');
  const client = await supabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) redirect('/login');
  const { data: platformRole, error: roleError } = await client.rpc('platform_my_role');
  if (roleError && !isMissingPlatformRpc(roleError)) fail('/onboarding', 'Unable to verify workspace access. Please try again.');
  if (platformRole === 'SUPER_ADMIN' || platformRole === 'PLATFORM_ADMIN') redirect('/admin');
  const { data: active, error: activeError } = await client.rpc('platform_user_is_active');
  if (activeError && !isMissingPlatformRpc(activeError)) fail('/onboarding', 'Unable to verify account access. Please try again.');
  if (!activeError && active === false) redirect('/access-suspended');
  let starterProvisioned = false;
  try { starterProvisioned = await readFreeStarterProvisioning(client); }
  catch { fail('/onboarding', 'Unable to verify that Free Starter is available. No organization was created; please try again.'); }
  if (!starterProvisioned) fail('/onboarding', 'Free Starter is not provisioned in this environment yet. No organization was created.');
  const { error } = await createInitialBusiness(client, name);
  if (!error) redirect('/dashboard');
  if (error.code === 'P1002') fail('/onboarding', 'Initial onboarding was already completed with different business details.');
  if (error.code === 'P1003') fail('/onboarding', 'Your initial business is no longer accessible. Contact support.');
  if (error.code === 'RETRY_EXHAUSTED') fail('/onboarding', 'Onboarding is busy. Please try again.');
  fail('/onboarding', 'Unable to create your business. Please try again.');
}

const colorValue = (input: FormDataEntryValue | null, fallback: string) => {
  const color = String(input || fallback).trim();
  return /^#[0-9a-fA-F]{6}$/.test(color) ? color : fallback;
};
const allowedThemes = new Set(['botanical', 'atelier', 'horizon']);
const allowedSections = new Set(['hero', 'featured-products', 'story', 'newsletter']);

export async function saveStore(data: FormData) {
  const { client, organizationId } = await requireMerchant();
  const name = value(data, 'name');
  const slug = value(data, 'slug').toLowerCase();
  const description = value(data, 'description');
  const logoUrl = value(data, 'logo_url');
  const theme = value(data, 'theme_key');
  const storeId = value(data, 'store_id') || null;
  const sections = data.getAll('sections').map(String).filter((section) => allowedSections.has(section));
  const safeSections = [...new Set(sections.length ? sections : ['hero', 'featured-products', 'story'])];
  if (name.length < 2 || name.length > 100 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length < 3 || slug.length > 48) {
    fail(storeId ? `/dashboard/stores/${storeId}` : '/dashboard/stores', 'Enter a store name and a unique lowercase URL slug (3–48 characters).');
  }
  if (description.length > 1000 || (logoUrl && (!logoUrl.startsWith('https://') || logoUrl.length > 2048))) {
    fail(storeId ? `/dashboard/stores/${storeId}` : '/dashboard/stores', 'Check the description and secure logo URL.');
  }
  if (!allowedThemes.has(theme)) fail(storeId ? `/dashboard/stores/${storeId}` : '/dashboard/stores', 'Choose an available theme.');
  if (!storeId) {
    const { data: planSummary, error: entitlementError } = await client.rpc('merchant_plan_summary');
    if (entitlementError) {
      console.error('[stores.create] entitlement check failed', { code: entitlementError.code ?? 'unknown' });
      fail('/dashboard/stores', isMissingRpc(entitlementError, 'merchant_plan_summary')
        ? 'Store creation is paused because plan entitlement enforcement is not available in this environment.'
        : 'Could not verify your plan entitlement. No store was created; please try again.');
    }
    if (!hasEnforceableStoreEntitlement(planSummary)) {
      fail('/dashboard/stores', 'Store creation is paused because a valid plan store limit could not be verified. Existing stores are unchanged.');
    }
  }
  if (storeId) {
    // A live store is never edited directly: details are staged until "Publish changes".
    const { data: current, error: readError } = await client.from('stores').select('status').eq('id', storeId).eq('organization_id', organizationId).maybeSingle();
    if (readError || !current) fail(`/dashboard/stores/${storeId}`, 'Could not load the store. Nothing was changed.');
    if (current.status === 'published') {
      const { error: draftError } = await client.rpc('save_store_draft', {
        p_store_id: storeId, p_name: name, p_slug: slug, p_description: description, p_logo_url: logoUrl || null,
        p_seo_title: value(data, 'seo_title'), p_seo_description: value(data, 'seo_description'),
      });
      if (draftError) fail(`/dashboard/stores/${storeId}`, 'Could not save the draft. Check that the store URL is available. Your live store is unchanged.');
      revalidatePath(`/dashboard/stores/${storeId}`);
      redirect(`/dashboard/stores/${storeId}?saved=1`);
    }
  }
  const { data: savedId, error } = await client.rpc('save_store', {
    p_store_id: storeId, p_organization_id: organizationId, p_name: name, p_slug: slug,
    p_description: description, p_logo_url: logoUrl || null,
    p_primary_color: colorValue(data.get('primary_color'), '#183d2c'),
    p_accent_color: colorValue(data.get('accent_color'), '#d4f277'), p_theme_key: theme,
    p_homepage_sections: safeSections.map((type) => ({ type })),
    p_seo_title: value(data, 'seo_title'), p_seo_description: value(data, 'seo_description'),
  });
  if (error || !savedId) {
    const message = error?.message?.includes('Plan store limit reached')
      ? 'Your plan store limit has been reached. Review Plan & usage for available options; existing stores remain untouched.'
      : 'Could not save the store. Check that its URL is available and try again.';
    fail(storeId ? `/dashboard/stores/${storeId}` : '/dashboard/stores', message);
  }
  revalidatePath('/dashboard'); revalidatePath('/dashboard/stores'); revalidatePath(`/dashboard/stores/${savedId}`);
  redirect(`/dashboard/stores/${savedId}?saved=1`);
}

export async function setStorePublication(data: FormData) {
  const { client } = await requireMerchant();
  const storeId = value(data, 'store_id');
  const slug = value(data, 'slug');
  const published = data.get('published') === 'true';
  if (!storeId) fail('/dashboard/stores', 'Store not found.');
  if (published) {
    const { error: changesError } = await client.rpc('publish_store_changes', { p_store_id: storeId });
    if (changesError) fail(`/dashboard/stores/${storeId}`, 'Could not publish your saved changes, so the store was not published.');
  }
  const { error } = await client.rpc('set_store_publication', { p_store_id: storeId, p_published: published });
  if (error) fail(`/dashboard/stores/${storeId}`, 'Could not update store publication.');
  revalidatePath('/dashboard'); revalidatePath('/dashboard/stores'); revalidatePath(`/dashboard/stores/${storeId}`); revalidatePath(`/s/${slug}`);
  redirect(`/dashboard/stores/${storeId}?published=${published ? '1' : '0'}`);
}
