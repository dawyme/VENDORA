import Link from 'next/link';

const plannedTiers = [
  { name: 'Growth', audience: 'For expanding businesses', code: 'growth' },
  { name: 'Business', audience: 'For established merchants', code: 'business' },
  { name: 'Enterprise', audience: 'For larger operations', code: 'enterprise' },
];

export default function PricingPage() {
  return <main className="pricing-page">
    <nav className="pricing-nav"><Link href="/" className="pricing-brand"><span>V</span> VENDORA<span className="pricing-period">.</span></Link><Link href="/login">Sign in ↗</Link></nav>
    <header className="pricing-hero"><span className="pricing-kicker">SIMPLE START. ROOM TO GROW.</span><h1>Your first store,<br/><em>on us.</em></h1><p>Start building with no monthly fee and no payment details. Your Free Starter plan is permanent; future paid tiers will be published only when their features and billing are ready.</p></header>
    <section className="pricing-grid" aria-label="VENDORA plans">
      <article className="pricing-card pricing-featured">
        <div className="pricing-card-top"><span className="pricing-badge">AVAILABLE NOW</span><span className="pricing-orbit">✳</span></div>
        <p className="pricing-eyebrow">THE FIRST CHAPTER</p><h2>Starter</h2><p className="pricing-description">A real place to start, shape and publish your VENDORA storefront.</p>
        <div className="pricing-price"><strong>$0</strong><span>USD / month<br/>forever</span></div>
        <Link href="/signup" className="pricing-cta">Create your free account <span>↗</span></Link>
        <p className="pricing-no-card">No credit card. No trial countdown. No payment provider required.</p>
        <div className="pricing-rule"/><h3>Available in Starter</h3>
        <ul className="pricing-features"><li><b>✓</b> One merchant organization and one store</li><li><b>✓</b> Storefront builder, themes and brand customization</li><li><b>✓</b> VENDORA-hosted public store subdomain</li><li><b>✓</b> Merchant overview and essential workspace</li><li><b>✓</b> Publish or keep your storefront in draft</li></ul>
        <div className="pricing-planned"><strong>On the roadmap — not available yet</strong><span>Product editing and inventory · Orders and customers · Checkout and payment processing · Sales analytics</span></div>
        <div className="pricing-limits"><span>Usage limits, without surprises</span><small>Your store limit is shown in the merchant workspace. Configurable product, team, storage and order thresholds will be applied as those tools launch.</small><small>Products, team invitations and storage uploads are not yet available or metered.</small></div>
      </article>
      {plannedTiers.map((tier, index) => <article className="pricing-card pricing-planned-tier" key={tier.code}><div className="planned-tier-number">0{index + 2}</div><p className="pricing-eyebrow">PLANNED TIER</p><h2>{tier.name}</h2><p className="pricing-description">{tier.audience}. Tier details will be published after feature scope and billing are verified.</p><div className="planned-price">Pricing not published</div><button type="button" disabled>Coming later</button><ul className="pricing-features muted-features"><li><b>—</b> No purchasable upgrade yet</li><li><b>—</b> Features and limits not announced</li><li><b>—</b> No payment integration configured</li></ul></article>)}
    </section>
    <footer className="pricing-footer"><span>VENDORA · INDEPENDENT BY DESIGN</span><Link href="/signup">Begin with Starter ↗</Link></footer>
  </main>;
}
