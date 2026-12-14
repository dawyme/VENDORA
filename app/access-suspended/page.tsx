import { signOut } from '@/app/actions';
import { supabase } from '@/lib/supabase/server';
import { redirect } from 'next/navigation';
export const dynamic='force-dynamic';
export default async function SuspendedAccess(){const client=await supabase({readOnly:true});const{data:{user}}=await client.auth.getUser();if(!user)redirect('/login');return <main className="suspended-screen"><span className="suspended-emblem">V</span><span className="eyebrow-label">ACCOUNT ACCESS</span><h1>Access is temporarily unavailable.</h1><p>Your VENDORA workspace access has been suspended by a platform administrator. If you believe this is an error, contact VENDORA support.</p><div className="suspended-account">SIGNED-IN ACCOUNT <strong>{user.email}</strong></div><form action={signOut}><button className="button-primary">Sign out <span>↗</span></button></form></main>;}
