'use server';
import { redirect } from 'next/navigation';
import { supabase } from '@/lib/supabase/server';

function value(data: FormData, key: string) { return String(data.get(key) || '').trim(); }
function siteUrl() {
  const url = process.env.NEXT_PUBLIC_SITE_URL;
  if (!url) throw new Error('NEXT_PUBLIC_SITE_URL is required for authentication emails.');
  return new URL(url).origin;
}
function fail(path: string, message: string): never { redirect(`${path}?message=${encodeURIComponent(message)}`); }
export async function signUp(data: FormData) {
  const email = value(data, 'email'); const password = String(data.get('password') || '');
  if (!email || password.length < 8) fail('/signup', 'Enter an email and a password of at least 8 characters.');
  const client = await supabase();
  const { error } = await client.auth.signUp({ email, password, options: { emailRedirectTo: `${siteUrl()}/auth/callback` } });
  if (error) fail('/signup', 'Unable to create account. Please check your details and try again.');
  fail('/login', 'If registration is available, check your email to confirm your account, then sign in.');
}
export async function signIn(data: FormData) {
  const client = await supabase();
  const { error } = await client.auth.signInWithPassword({ email: value(data, 'email'), password: String(data.get('password') || '') });
  if (error) fail('/login', 'Unable to sign in. Check your credentials and confirm your email.');
  redirect('/dashboard');
}
export async function signOut() { const client = await supabase(); await client.auth.signOut(); redirect('/'); }
export async function forgotPassword(data: FormData) {
  const email = value(data, 'email');
  if (!email) fail('/forgot-password', 'Enter your email address.');
  const client = await supabase();
  await client.auth.resetPasswordForEmail(email, { redirectTo: `${siteUrl()}/auth/callback?next=reset-password` });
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
  const { error } = await client.rpc('create_merchant_organization', { business_name: name });
  if (error) fail('/onboarding', 'Unable to create your business. Please try again.');
  redirect('/dashboard');
}
