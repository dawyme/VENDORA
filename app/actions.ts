'use server';
import { redirect } from 'next/navigation';
import { supabase } from '@/lib/supabase/server';
import { siteOrigin } from '@/lib/site-url.mjs';
import { createInitialBusiness } from '@/lib/onboarding.mjs';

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
  const { error } = await createInitialBusiness(client, name);
  if (!error) redirect('/dashboard');
  if (error.code === 'P1002') fail('/onboarding', 'Initial onboarding was already completed with different business details.');
  if (error.code === 'P1003') fail('/onboarding', 'Your initial business is no longer accessible. Contact support.');
  if (error.code === 'RETRY_EXHAUSTED') fail('/onboarding', 'Onboarding is busy. Please try again.');
  fail('/onboarding', 'Unable to create your business. Please try again.');
}
