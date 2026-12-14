import Link from 'next/link';
import { signUp } from '@/app/actions';

export default async function Signup({ searchParams }: { searchParams: Promise<{message?: string}> }) {
  const { message } = await searchParams;
  return <main className="form-shell"><div className="form-card signup-plan-card">
    <div className="eyebrow muted">YOUR NEXT CHAPTER</div><h1>Start something great.</h1>
    <p>Create your merchant account. Free Starter is selected automatically when you set up your first organization.</p>
    <div className="signup-plan-summary"><span className="signup-plan-mark">✳</span><span><strong>Free Starter</strong><small>$0 forever · one organization · one VENDORA-hosted store</small></span><b>No card required</b></div>
    <p className="signup-plan-note">Product management, orders, customers, checkout and sales analytics are planned and are not available yet.</p>
    {message && <p className="message" role="status">{message}</p>}
    <form action={signUp}><label>Email<input type="email" name="email" required autoComplete="email"/></label><label>Password<input type="password" name="password" minLength={8} required autoComplete="new-password"/></label><button>Create free account ↗</button></form>
    <p>Compare the <Link href="/pricing">Starter plan and future tiers</Link>.</p><p>Already have an account? <Link href="/login">Sign in</Link></p>
  </div></main>;
}
export const dynamic = 'force-dynamic';
