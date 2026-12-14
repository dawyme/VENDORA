import Link from 'next/link';
import { signUp } from '@/app/actions';
import { supabase } from '@/lib/supabase/server';
import { readFreeStarterProvisioning } from '@/lib/plan-availability.mjs';

export const dynamic = 'force-dynamic';

export default async function Signup({ searchParams }: { searchParams: Promise<{message?: string}> }) {
  const [{ message }, client] = await Promise.all([searchParams, supabase({ readOnly: true })]);
  const starterProvisioned = await readFreeStarterProvisioning(client);
  return <main className="form-shell"><div className="form-card signup-plan-card">
    <div className="eyebrow muted">YOUR NEXT CHAPTER</div><h1>Start something great.</h1>
    <p>Create your merchant account. Plan availability is checked before business onboarding begins.</p>
    {starterProvisioned ? <><div className="signup-plan-summary"><span className="signup-plan-mark">✳</span><span><strong>Free Starter</strong><small>$0 forever · one organization · one VENDORA-hosted store</small></span><b>No card required</b></div><p className="signup-plan-note">Product management, orders, customers, checkout and sales analytics are planned and are not available yet.</p></> : <p className="message" role="status">Free Starter is not provisioned in this environment yet. You can create an account, but business onboarding is paused until a plan is available.</p>}
    {message && <p className="message" role="status">{message}</p>}
    <form action={signUp}><label>Email<input type="email" name="email" required autoComplete="email"/></label><label>Password<input type="password" name="password" minLength={8} required autoComplete="new-password"/></label><button>{starterProvisioned ? 'Create free account ↗' : 'Create account ↗'}</button></form>
    <p>{starterProvisioned ? <>Compare the <Link href="/pricing">Starter plan and future tiers</Link>.</> : <>Check current <Link href="/pricing">plan availability</Link>.</>}</p><p>Already have an account? <Link href="/login">Sign in</Link></p>
  </div></main>;
}
