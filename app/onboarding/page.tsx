export const dynamic = 'force-dynamic';
import Link from 'next/link';
import { onboard, signOut } from '@/app/actions';
import { supabase } from '@/lib/supabase/server';
import { redirect } from 'next/navigation';
import { isMissingPlatformRpc } from '@/lib/platform-admin';
import { readFreeStarterProvisioning } from '@/lib/plan-availability.mjs';

export default async function Onboarding({ searchParams }: { searchParams: Promise<{ message?: string }> }) {
  const client = await supabase({ readOnly: true });
  const { data: { user } } = await client.auth.getUser();
  if (!user || !user.email_confirmed_at) redirect('/login');
  const { data: platformRole, error: roleError } = await client.rpc('platform_my_role');
  if (roleError && !isMissingPlatformRpc(roleError)) throw new Error('Unable to verify platform access.');
  if (platformRole === 'SUPER_ADMIN' || platformRole === 'PLATFORM_ADMIN') redirect('/admin');
  const { data: active, error: activeError } = await client.rpc('platform_user_is_active');
  if (activeError && !isMissingPlatformRpc(activeError)) throw new Error('Unable to verify account access.');
  if (!activeError && active === false) redirect('/access-suspended');
  const { message } = await searchParams;
  const { data, error } = await client.from('initial_merchant_onboardings').select('organization_id').eq('user_id', user.id).limit(1);
  if (error) throw new Error('Unable to load your business.');
  if (data?.length && !message) redirect('/dashboard');
  const starterProvisioned = await readFreeStarterProvisioning(client);
  return <main className="form-shell"><div className="form-card">
    <div className="eyebrow muted">LET’S GET STARTED</div>
    <h1>Meet your business.</h1>
    <p>First, tell us the name of your business. We’ll only create it when a plan is provisioned and can be assigned safely.</p>
    {starterProvisioned ? <><div className="onboarding-plan-callout"><span>✳</span><div><strong>Free Starter · $0 forever</strong><small>One organization, one VENDORA-hosted store. No payment details needed.</small></div></div><p className="onboarding-plan-note">Products, inventory, orders, customer management, checkout and sales analytics are not available yet. See the <Link href="/pricing">plan details</Link>.</p></> : <p className="message" role="status">Free Starter is not provisioned in this environment yet. Onboarding is paused; no organization or membership has been created.</p>}
    {message && <p className="message" role="status">{message}</p>}
    {data?.length ? <p><Link href="/dashboard">Go to your dashboard</Link></p> : starterProvisioned &&
      <form action={onboard}><label>Business name<input name="name" minLength={2} maxLength={100} required autoComplete="organization"/></label><button>Continue ↗</button></form>}
    <form action={signOut}><button>Sign out</button></form>
  </div></main>;
}
