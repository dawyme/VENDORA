export const dynamic = 'force-dynamic';
import Link from 'next/link';
import { onboard, signOut } from '@/app/actions';
import { supabase } from '@/lib/supabase/server';
import { redirect } from 'next/navigation';

export default async function Onboarding({ searchParams }: { searchParams: Promise<{ message?: string }> }) {
  const client = await supabase({ readOnly: true });
  const { data: { user } } = await client.auth.getUser();
  if (!user || !user.email_confirmed_at) redirect('/login');
  const { message } = await searchParams;
  const { data, error } = await client.from('initial_merchant_onboardings').select('organization_id').eq('user_id', user.id).limit(1);
  if (error) throw new Error('Unable to load your business.');
  if (data?.length && !message) redirect('/dashboard');
  return <main className="form-shell"><div className="form-card">
    <div className="eyebrow muted">LET’S GET STARTED</div>
    <h1>Meet your business.</h1>
    <p>First, tell us the name of your business. You can build on this foundation as Vendora grows.</p>
    {message && <p className="message" role="status">{message}</p>}
    {data?.length ? <p><Link href="/dashboard">Go to your dashboard</Link></p> :
      <form action={onboard}><label>Business name<input name="name" minLength={2} maxLength={100} required autoComplete="organization"/></label><button>Continue ↗</button></form>}
    <form action={signOut}><button>Sign out</button></form>
  </div></main>;
}
