export const dynamic = 'force-dynamic';
import Link from 'next/link';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../DashboardShell';
import { isMissingRpc } from '@/lib/plan-availability.mjs';

type PlanSummary = {
  organization_id: string;
  plan: { id: string; code: string; name: string; description: string; currency: string; monthly_price_minor: number; annual_price_minor: number };
  subscription: { status: string; assignment_type: string; entitlement_expires_at: string | null; billing_provider: string };
  limits: Record<string, number>;
  features: Record<string, string>;
  usage: { organizations: number; stores: number; products: number; archived_products?: number; members: number; staff: number; storage_mb: number | null; monthly_orders: number | null };
  metering: { storage: string; orders: string };
};

function configuredLimit(limits: Record<string, number>, key: string) {
  const value = Number(limits[key]);
  return Number.isFinite(value) && value >= 0 ? value : null;
}
function UsageRow({ label, value, limit, note }: { label: string; value: number | null; limit: number | null; note?: string }) {
  if (value === null) return <div className="plan-usage-row"><div><strong>{label}</strong><small>{note ?? 'Not metered yet'}</small></div><span className="plan-usage-unmetered">Not metered</span></div>;
  const ratio = limit && limit > 0 ? Math.min(value / limit, 1) : 0;
  const near = limit !== null && limit > 0 && value >= Math.ceil(limit * 0.8);
  return <div className={`plan-usage-row ${near ? 'near-limit' : ''}`}><div><strong>{label}</strong><small>{note ?? `${value} used${limit === null ? '' : ` of ${limit}`}`}</small>{limit !== null && <span className="plan-usage-track"><i style={{ width: `${ratio * 100}%` }}/></span>}</div><b>{value}{limit === null ? '' : ` / ${limit}`}</b></div>;
}

export default async function MerchantPlanPage() {
  const { client, organizationName, user } = await requireMerchant();
  const { data, error } = await client.rpc('merchant_plan_summary');
  const summaryUnavailable = Boolean(error && isMissingRpc(error, 'merchant_plan_summary')) || (!error && !data);
  if (error && !summaryUnavailable) throw new Error('Unable to load your plan and usage.');
  if (summaryUnavailable) return <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="Plan & usage">
    <section className="plan-page-hero"><div><span className="eyebrow-label">YOUR VENDORA PLAN</span><h1>Plan details <em>unavailable.</em></h1><p>VENDORA could not verify an active plan and its entitlements in this environment.</p></div><span className="plan-free-stamp">NOT VERIFIED</span></section>
    <section className="plan-usage-panel"><div className="plan-panel-heading"><div><span className="eyebrow-label">ENTITLEMENTS</span><h2>Usage is not available yet</h2><p>No plan, price, or usage limits are being inferred.</p></div></div><div className="status-toast" role="status">Plan summary RPC `merchant_plan_summary` is not available. Store creation stays disabled until entitlement enforcement can be verified. Existing stores remain available to edit.</div><Link href="/dashboard/stores" className="inline-action">View your existing stores ↗</Link></section>
  </DashboardShell>;
  const summary = data as PlanSummary;
  const limits = summary.limits ?? {};
  const storesLimit = configuredLimit(limits, 'stores');
  const productsLimit = configuredLimit(limits, 'products');
  const staffLimit = configuredLimit(limits, 'staff');
  const memberSeatLimit = staffLimit === null ? null : staffLimit + 1;
  const features = summary.features ?? {};
  const available = Object.entries(features).filter(([, state]) => state === 'available').map(([key]) => key.replaceAll('_', ' '));
  const price = summary.plan.monthly_price_minor === 0 ? '$0' : `${summary.plan.currency} ${(summary.plan.monthly_price_minor / 100).toFixed(2)}`;

  return <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="Plan & usage">
    <section className="plan-page-hero"><div><span className="eyebrow-label">YOUR VENDORA PLAN</span><h1>Room to <em>begin.</em></h1><p>Your plan and usage are visible here. Lower limits never remove existing stores or records.</p></div><span className="plan-free-stamp">✳ {summary.plan.name.toUpperCase()}</span></section>
    <section className="merchant-plan-current"><div className="merchant-plan-card-main"><div className="merchant-plan-heading"><span className="plan-status-dot"/><span className="eyebrow-label">CURRENT PLAN</span><span className="plan-active-chip">{summary.subscription.status}</span></div><h2>{summary.plan.name}</h2><p>{summary.plan.description}</p><div className="merchant-plan-price"><strong>{price}</strong><span>{summary.plan.monthly_price_minor === 0 ? 'USD / month · forever' : `${summary.plan.currency} / month`}</span></div><div className="merchant-plan-note">No payment method is required. Billing is not configured; this plan has no payment-provider subscription.</div>{summary.subscription.assignment_type !== 'standard' && <small className="plan-assignment-note">{summary.subscription.assignment_type === 'trial' ? 'Trial entitlement' : 'Promotional entitlement'}{summary.subscription.entitlement_expires_at ? ` · ends ${new Date(summary.subscription.entitlement_expires_at).toLocaleDateString()}` : ''}</small>}</div>
      <div className="merchant-plan-included"><span className="eyebrow-label">AVAILABLE TODAY</span><h3>What you can use now</h3><ul>{available.map((feature) => <li key={feature}><b>✓</b>{feature}</li>)}</ul><p>Live checkout, payment capture, refunds, payouts, supplier order submission, and team invitations are not yet available.</p></div></section>
    <section className="plan-usage-panel"><div className="plan-panel-heading"><div><span className="eyebrow-label">LIVE WORKSPACE COUNTS</span><h2>Usage & limits</h2><p>Limits come from the plan catalog and are enforced transactionally on new creations. Existing records remain editable and archivable.</p></div><span className="plan-usage-owner">{summary.usage.organizations} organization</span></div><div className="plan-usage-grid">
      <UsageRow label="Stores" value={summary.usage.stores} limit={storesLimit} note="Store creations are enforced server-side."/>
      <UsageRow label="Active & draft products" value={summary.usage.products} limit={productsLimit} note={summary.usage.archived_products ? `Archived separately: ${summary.usage.archived_products} product${summary.usage.archived_products === 1 ? '' : 's'} (not counted against quota).` : 'Enforced on new products and restoring archived products.'}/>
      <UsageRow label="Organization members" value={summary.usage.members} limit={memberSeatLimit} note="Seat limit configured; team invitations are not available yet."/>
      <UsageRow label="Product image storage (MB)" value={summary.usage.storage_mb} limit={configuredLimit(limits, 'storage_mb')} note={summary.usage.storage_mb === null ? 'Storage metering activates with Phase 3 migrations.' : 'Private product-images bucket bytes measured server-side.'}/>
      <UsageRow label="Orders this month (UTC)" value={summary.usage.monthly_orders} limit={configuredLimit(limits, 'monthly_orders')} note={summary.usage.monthly_orders === null ? 'Order metering activates with Phase 3 migrations.' : 'Counts new unpaid order records created in the current UTC calendar month.'}/>
    </div><div className="plan-usage-foot">Product, storage, and monthly order limits are enforced atomically in PostgreSQL. Lower limits never delete or lock editing of existing records.</div></section>
    <section className="plan-upgrade-panel"><div className="plan-panel-heading"><div><span className="eyebrow-label">WHEN YOU’RE READY</span><h2>More room, in time.</h2><p>Growth, Business and Enterprise are planned tiers. Pricing, feature scope and checkout have not been published.</p></div><Link href="/pricing" className="plan-compare-link">Compare plan roadmap ↗</Link></div><div className="plan-tier-mini-grid">{['Growth','Business','Enterprise'].map((tier) => <article key={tier}><span>PLANNED TIER</span><h3>{tier}</h3><p>Not available for purchase yet</p></article>)}</div><p className="plan-support-note">You won’t be charged or downgraded automatically. Plan changes are currently managed by authorized VENDORA administrators.</p></section>
  </DashboardShell>;
}
