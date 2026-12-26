export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { supabase } from '@/lib/supabase/server';
import { acceptTeamInvitationAction } from '@/app/dashboard/business-actions';

export default async function AcceptInvitationPage({ searchParams }: { searchParams: Promise<{ token?: string; message?: string }> }) {
  const query = await searchParams;
  const client = await supabase({ readOnly: true });
  const { data: { user } } = await client.auth.getUser();
  const token = query.token ?? '';
  return <main className="checkout-standalone"><span className="shop-kicker">VENDORA WORKSPACE</span><h1>Join your <em>team.</em></h1><p className="checkout-lede">Accept a workspace invitation with the verified email address that received it.</p>
    {query.message && <div className="status-toast" role="alert"><span>!</span>{query.message}</div>}
    {!user ? <section className="checkout-panel"><h2>Sign in to continue</h2><p>Create or sign in with the invited email address before opening this link. Invitation tokens are not a substitute for authentication.</p><Link className="button-primary" href={`/login?next=${encodeURIComponent(`/accept-invitation?token=${token}`)}`}>Sign in or create an account ↗</Link></section> : <section className="checkout-panel"><h2>Signed in as {user.email}</h2><p>The database will verify that this account matches the invitation, that it has not expired, and that the invitation is still pending.</p><form action={acceptTeamInvitationAction}><input type="hidden" name="token" value={token} /><button className="button-primary" type="submit" disabled={!/^[0-9a-f]{64}$/.test(token)}>Accept invitation ↗</button></form></section>}
    <p className="checkout-honesty">Only a verified, signed-in account with the invited email can join. No invitation token is stored in the browser by this page.</p><Link className="checkout-back" href="/dashboard">← Back to VENDORA</Link>
  </main>;
}
