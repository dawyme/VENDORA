export const dynamic = 'force-dynamic';
import Link from 'next/link';
import { supabase } from '@/lib/supabase/server';
import { hasProvisionedFreeStarter } from '@/lib/plan-availability.mjs';
import { annualSavingsPercent, formatUsdMinor, validatePlanPrice } from '@/lib/billing/catalog.mjs';

type PublicPlan = {
  code: string; name: string; description: string; currency: string;
  monthly_price_minor: number; annual_price_minor: number; monthly_price_label: string; annual_price_label: string;
  quote_only: boolean; limits_configurable: boolean; entitlements: { limits?: Record<string, number>; features?: Record<string, string> };
};
const audience: Record<string, string> = {
  starter: 'For new businesses taking their first step online.',
  business: 'For growing teams ready for more capacity.',
  professional: 'For established operations scaling their commerce.',
  enterprise: 'For high-volume commerce with negotiated terms.',
};
const featureLabel = (key: string) => key.replaceAll('_', ' ').replace(/^./, (letter) => letter.toUpperCase());
const formatPlanPrice = (label: string | undefined, minor: number) => label || formatUsdMinor(minor);

export default async function PricingPage() {
  const client = await supabase({ readOnly: true });
  const { data, error } = await client.rpc('platform_public_plans');
  if (error) throw new Error('Unable to load the database-backed plan catalog.');
  const plans = (Array.isArray(data) ? data : []) as PublicPlan[];
  const starterProvisioned = hasProvisionedFreeStarter(plans);
  const visiblePlans = plans.filter((plan) => ['starter', 'business', 'professional', 'enterprise'].includes(plan.code));

  return <main className="pricing-page">
    <header className="pricing-hero">
      <span className="pricing-kicker">CLEAR PLANS. ROOM TO GROW.</span>
      <h1>Choose your next<br/><em>chapter.</em></h1>
      <p>Plan prices and entitlements are loaded from VENDORA’s plan catalog. Annual billing is priced at ten monthly payments — two months free compared with paying monthly for a year.</p>
    </header>
    {!starterProvisioned && <div className="status-toast" role="status">Free Starter could not be verified in this environment. New account onboarding remains unavailable until the plan catalog is provisioned.</div>}
    <section className="pricing-grid" aria-label="VENDORA plans">
      {visiblePlans.map((plan, index) => {
        const limits = plan.entitlements?.limits ?? {};
        const features = Object.entries(plan.entitlements?.features ?? {}).filter(([, state]) => state === 'available').map(([key]) => featureLabel(key));
        const savings = annualSavingsPercent(plan.monthly_price_minor, plan.annual_price_minor);
        const starter = plan.code === 'starter';
        const invalidPrice = !validatePlanPrice(plan);
        return <article className={`pricing-card ${starter ? 'pricing-featured' : 'pricing-planned-tier'}`} key={plan.code}>
          <div className="pricing-card-top"><span className="pricing-badge">{starter ? 'PERMANENTLY FREE' : plan.quote_only ? 'NEGOTIATED TERMS' : 'AVAILABLE'}</span><span className="pricing-orbit">{starter ? '✳' : `0${index + 1}`}</span></div>
          <p className="pricing-eyebrow">{starter ? 'THE FIRST CHAPTER' : 'VENDORA PLAN'}</p>
          <h2>{plan.name}</h2>
          <p className="pricing-description">{plan.description || audience[plan.code]}</p>
          {invalidPrice ? <div className="status-toast" role="alert">Price configuration needs administrator review before checkout.</div> : <>
            <div className="pricing-price"><strong>{formatPlanPrice(plan.monthly_price_label, plan.monthly_price_minor)}</strong><span>{plan.currency} / month{starter ? ' · forever' : ''}</span></div>
            <div className="pricing-annual-price"><strong>{formatPlanPrice(plan.annual_price_label, plan.annual_price_minor)}</strong><span>{plan.currency} / year{!starter && savings !== null ? ` · save ${Math.round(savings)}%` : ''}</span></div>
          </>}
          {starter ? <Link href={starterProvisioned ? '/signup' : '/login'} className="pricing-cta">{starterProvisioned ? 'Create your free account' : 'Sign in'} <span>↗</span></Link>
            : plan.quote_only ? <Link href="/signup?plan=enterprise" className="pricing-cta">Request a negotiated quote <span>↗</span></Link>
            : <Link href={`/signup?plan=${encodeURIComponent(plan.code)}`} className="pricing-cta">Choose {plan.name} <span>↗</span></Link>}
          <p className="pricing-no-card">{starter ? 'No credit card. No trial countdown. No payment method required.' : 'Subscription checkout is sandbox-only while provider credentials and approvals are being completed.'}</p>
          <div className="pricing-rule"/><h3>Plan entitlements</h3>
          <ul className="pricing-features">
            <li><b>✓</b> {limits.stores ?? 'Configurable'} store{limits.stores === 1 ? '' : 's'}</li>
            <li><b>✓</b> {Number(limits.products ?? 0).toLocaleString()} products</li>
            <li><b>✓</b> {limits.staff ?? 'Configurable'} team seats, excluding the owner</li>
            {features.slice(0, 6).map((feature) => <li key={feature}><b>✓</b> {feature}</li>)}
            {plan.limits_configurable && <li><b>✓</b> Negotiated limits and service terms</li>}
          </ul>
          {plan.limits_configurable && <div className="pricing-planned"><strong>Enterprise terms are configurable</strong><span>Published prices are starting points; final limits and contracted pricing are agreed with VENDORA.</span></div>}
          {plan.code === 'starter' && <div className="pricing-limits"><span>Annual is also Free</span><small>Starter is permanent, not a trial, and does not expire.</small></div>}
        </article>;
      })}
      {!visiblePlans.length && <article className="pricing-card pricing-featured"><p className="pricing-eyebrow">PLAN AVAILABILITY</p><h2>Catalog unavailable</h2><p className="pricing-description">No plan price is inferred when the database catalog cannot be read.</p></article>}
    </section>
    <footer className="pricing-footer"><span>VENDORA · INDEPENDENT BY DESIGN</span><Link href={starterProvisioned ? '/signup' : '/login'}>{starterProvisioned ? 'Begin with Starter ↗' : 'Sign in ↗'}</Link></footer>
  </main>;
}
