export const dynamic = "force-dynamic";
import { resetPassword } from '@/app/actions';
import { supabase } from '@/lib/supabase/server';
import { redirect } from 'next/navigation';
export default async function Reset({searchParams}:{searchParams:Promise<{message?:string}>}) {const client=await supabase({ readOnly: true });const {data:{user}}=await client.auth.getUser();if(!user) redirect('/login');const {message}=await searchParams;return <main className="form-shell"><div className="form-card"><div className="eyebrow muted">ACCOUNT RECOVERY</div><h1>Choose a new password.</h1>{message && <p className="message" role="status">{message}</p>}<form action={resetPassword}><label>New password<input type="password" name="password" minLength={8} required autoComplete="new-password"/></label><button>Update password ↗</button></form></div></main>}
