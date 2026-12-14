export const dynamic = 'force-dynamic';
import Link from 'next/link';
import { supabase } from '@/lib/supabase/server';
import { readFreeStarterProvisioning } from '@/lib/plan-availability.mjs';

const plannedTiers = [
  { name: 'Growth', audience: 'For expanding businesses', code: 'growth' },
  { name: 'Business', audience: 'For established merchants', code: 'business' },
  { name: 'Enterprise', audience: 'For larger operations', code: 'enterprise' },
];

export default async function PricingPage() {
  const client = await supabase({ readOnly: true });
  const starterProvisioned = await readFreeStarterProvisioning(client);
  return <main className="pricing-page">
    <nav className="pricing-nav"><Link href="/" className="pricing-brand"><span>V</span> VENDORA<span className="pricing-period">.</span></Link><Link href="/login">Sign in ↗</Link></nav>
    <header className="pricing-hero"><span className="pricing-kicker">{starterProvisioned ? 'SIMPLE START. ROOM TO GROW.' : 'PLAN AVAILABILITY'}</span><h1>{starterProvisioned ? <>Your first store,<br/><em>on us.</em></> : <>Plans are being<br/><em>prepared.</em></>}</h1><p>{starterProvisioned ? 'Start building with no monthly fee and no payment details. Your Free Starter plan is permanent; future paid tiers will be published only when their features and billing are ready.' : 'Free Starter is not currently provisioned in this environment. We are not advertising a plan or accepting onboarding until availability is confirmed.'}</p></header>
    <section className="pricing-grid" aria-label="VENDORA plans">
      {starterProvisioned ? <article className="pricing-card pricing-featured">
        <div className="pricing-card-top"><span className="pricing-badge">AVAILABLE NOW</span><span className="pricing-orbit">✳</span></div>
        <p className="pricing-eyebrow">THE FIRST CHAPTER</p><h2>Starter</h2><p className="pricing-description">A real place to start, shape and publish your VENDORA storefront.</p>
        <div className="pricing-price"><strong>$0</strong><span>USD / month<br/>forever</span></div>
        <Link href="/signup" className="pricing-cta">Create your free account <span>↗</span></Link>
        <p className="pricing-no-card">No credit card. No trial countdown. No payment provider required.</p>
        <div className="pricing-rule"/><h3>Available in Starter</h3>
        <ul className="pricing-features"><li><b>✓</b> One merchant organization and one store</li><li><b>✓</b> Storefront builder, themes and brand customization</li><li><b>✓</b> VENDORA-hosted public store subdomain</li><li><b>✓</b> Merchant overview and essential workspace</li><li><b>✓</b> Publish or keep your storefront in draft</li></ul>
        <div className="pricing-planned"><strong>On the roadmap — not available yet</strong><span>Product editing and inventory · Orders and customers · Checkout and payment processing · Sales analytics</span></div>
        <div className="pricing-limits"><span>Usage limits, without surprises</span><small>Your store limit is shown in the merchant workspace. Configurable product, team, storage and order thresholds will be applied as those tools launch.</small><small>Products, team invitations and storage uploads are not yet available or metered.</small></div>
      </article> : <article className="pricing-card pricing-featured"><div className="pricing-card-top"><span className="pricing-badge">NOT AVAILABLE</span><span className="pricing-orbit">—</span></div><p className="pricing-eyebrow">FREE STARTER</p><h2>Not provisioned</h2><p className="pricing-description">This environment has not confirmed the Free Starter plan and its store entitlement.</p><div className="pricing-planned"><strong>No signup or onboarding offer</strong><span>Check back after plan provisioning is complete.</span></div><Link href="/login" className="pricing-cta">Already have an account? Sign in <span>↗</span></Link></article>}
      {plannedTiers.map((tier, index) => <article className="pricing-card pricing-planned-tier" key={tier.code}><div className="planned-tier-number">0{index + 2}</div><p className="pricing-eyebrow">PLANNED TIER</p><h2>{tier.name}</h2><p className="pricing-description">{tier.audience}. Tier details will be published after feature scope and billing are verified.</p><div className="planned-price">Pricing not published</div><button type="button" disabled>Coming later</button><ul className="pricing-features muted-features"><li><b>—</b> No purchasable upgrade yet</li><li><b>—</b> Features and limits not announced</li><li><b>—</b> No payment integration configured</li></ul></article>)}
    </section>
    <footer className="pricing-footer"><span>VENDORA · INDEPENDENT BY DESIGN</span>{starterProvisioned ? <Link href="/signup">Begin with Starter ↗</Link> : <Link href="/login">Sign in ↗</Link>}</footer>
  </main>;
}
