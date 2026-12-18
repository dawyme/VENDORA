export const dynamic = 'force-dynamic';
import Link from 'next/link';
import { randomUUID } from 'node:crypto';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../DashboardShell';
import { isMissingRpc } from '@/lib/plan-availability.mjs';
import { beginSubscriptionCheckout, cancelSubscriptionAtPeriodEnd, reactivateSubscription, requestSubscriptionPlanChange } from '../plan-actions';
import { annualSavingsPercent, formatUsdMinor } from '@/lib/billing/catalog.mjs';
import { EnterpriseQuoteSection, type EnterpriseQuote } from './EnterpriseQuoteSection';

type PlanSummary = {
  organization_id: string;
  plan: { id: string; code: string; name: string; description: string; currency: string; monthly_price_minor: number; annual_price_minor: number };
  subscription: { id: string | null; status: string; assignment_type: string; entitlement_expires_at: string | null; billing_provider: string; billing_period: string | null; billing_amount_minor: number | null; billing_currency: string | null; current_period_ends_at: string | null; cancel_at_period_end: boolean; grace_period_ends_at: string | null; pending_plan_id: string | null; pending_billing_period: string | null; pending_billing_amount_minor: number | null };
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

export default async function MerchantPlanPage({ searchParams }: { searchParams: Promise<{ billing?: string }> }) {
  const [{ client, organizationName, user }, query] = await Promise.all([requireMerchant(), searchParams]);
  const { data, error } = await client.rpc('merchant_plan_summary');
  const summaryUnavailable = Boolean(error && isMissingRpc(error, 'merchant_plan_summary')) || (!error && !data);
  if (error && !summaryUnavailable) throw new Error('Unable to load your plan and usage.');
  if (summaryUnavailable) return <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="Plan & usage">
    <section className="plan-page-hero"><div><span className="eyebrow-label">YOUR VENDORA PLAN</span><h1>Plan details <em>unavailable.</em></h1><p>VENDORA could not verify an active plan and its entitlements in this environment.</p></div><span className="plan-free-stamp">NOT VERIFIED</span></section>
    <section className="plan-usage-panel"><div className="plan-panel-heading"><div><span className="eyebrow-label">ENTITLEMENTS</span><h2>Usage is not available yet</h2><p>No plan, price, or usage limits are being inferred.</p></div></div><div className="status-toast" role="status">Plan summary RPC `merchant_plan_summary` is not available. Store creation stays disabled until entitlement enforcement can be verified. Existing stores remain available to edit.</div><Link href="/dashboard/stores" className="inline-action">View your existing stores ↗</Link></section>
  </DashboardShell>;
  const summary = data as PlanSummary;
  const [{ data: catalogData }, { data: historyData }, { data: controlData }, { data: quoteData }] = await Promise.all([
    client.rpc('platform_public_plans'),
    client.rpc('merchant_billing_history'),
    client.rpc('merchant_subscription_control_context'),
    client.rpc('merchant_list_enterprise_quotes'),
  ]);
  const enterpriseQuotes = (Array.isArray(quoteData) ? quoteData : []) as EnterpriseQuote[];
  const catalog = (Array.isArray(catalogData) ? catalogData : []) as Array<{ code: string; name: string; monthly_price_minor: number; annual_price_minor: number; monthly_price_label: string; annual_price_label: string; quote_only: boolean; entitlements: { limits?: Record<string, number> } }>;
  const billingHistory = (Array.isArray(historyData) ? historyData : []) as Array<{ id: string; invoice_number: string; transaction_type: string; status: string; amount_minor: number; currency: string; created_at: string; settled_at: string | null }>;
  const control = controlData && typeof controlData === 'object' ? controlData as { can_cancel?: boolean; can_reactivate?: boolean } : {};
  const billingMessages: Record<string, string> = {
    'invalid-selection': 'Choose one of the available subscription plans and a billing period.',
    'checkout-unavailable': 'Subscription checkout is not configured for this plan yet. Your current plan and records are unchanged.',
    'checkout-incomplete': 'The subscription checkout could not be prepared. No payment status was changed.',
    'sandbox-provider-unavailable': 'PayPal sandbox checkout is unavailable. No payment was marked successful.',
    'plan-change-unavailable': 'A plan change is unavailable for this subscription or provider configuration.',
    'plan-change-incomplete': 'The plan change could not be prepared. Your current plan remains in effect.',
    'plan-change-provider-unavailable': 'PayPal plan change could not be prepared. Your current plan remains in effect; retry from the plan page.',
    'subscription-unavailable': 'No verified PayPal subscription is available to manage.',
    'subscription-state-changed': 'Subscription status changed before your request completed. Refresh and review your billing details.',
    'cancel-not-confirmed': 'Cancellation could not be confirmed by PayPal; your local billing status has been restored.',
    'reactivate-not-confirmed': 'Reactivation could not be confirmed by PayPal; the scheduled cancellation remains in place.',
    'cancellation-scheduled': 'Renewal is suspended at PayPal. Your current paid access continues through the period end.',
    'subscription-reactivated': 'PayPal renewal has been reactivated.',
    'quote-invalid': 'Check the quote request details and try again.',
    'quote-unavailable': 'The Enterprise quote request could not be saved. You may already have an open request.',
    'quote-requested': 'Your Enterprise quote request was sent. A VENDORA administrator will respond here.',
    'quote-accepted': 'Quote accepted and recorded. Payment for accepted quotes is not collected online yet.',
    'quote-declined': 'Quote declined.',
    'return': 'PayPal returned to VENDORA. Access changes only after a verified successful payment notification.',
    'cancel': 'Checkout was cancelled. No payment was marked successful.',
  };
  const billingMessage = query.billing ? billingMessages[query.billing] ?? 'Billing request received.' : '';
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
    <section className="merchant-plan-current"><div className="merchant-plan-card-main"><div className="merchant-plan-heading"><span className="plan-status-dot"/><span className="eyebrow-label">CURRENT PLAN</span><span className="plan-active-chip">{summary.subscription.status}</span></div><h2>{summary.plan.name}</h2><p>{summary.plan.description}</p><div className="merchant-plan-price"><strong>{summary.subscription.billing_amount_minor !== null ? formatUsdMinor(summary.subscription.billing_amount_minor) : price}</strong><span>{summary.subscription.billing_period === 'year' ? 'USD / year' : summary.subscription.billing_period === 'month' ? 'USD / month' : summary.plan.monthly_price_minor === 0 ? 'USD / month · forever' : 'USD / month catalog price'}</span></div>{summary.subscription.billing_provider === 'paypal' ? <div className="merchant-plan-note">Verified PayPal subscription · {summary.subscription.status}{summary.subscription.current_period_ends_at ? ` · paid through ${new Date(summary.subscription.current_period_ends_at).toLocaleDateString()}` : ''}{summary.subscription.cancel_at_period_end ? ' · renewal suspended, access continues through the paid period' : ''}{summary.subscription.grace_period_ends_at ? ` · payment grace ends ${new Date(summary.subscription.grace_period_ends_at).toLocaleDateString()}` : ''}</div> : <div className="merchant-plan-note">{summary.plan.monthly_price_minor === 0 ? 'Starter is permanently free. Subscription billing is separate from customer purchases.' : 'This is a catalog plan assignment; no subscription payment has been verified.'}</div>}{summary.subscription.assignment_type !== 'standard' && <small className="plan-assignment-note">{summary.subscription.assignment_type === 'trial' ? 'Trial entitlement' : 'Promotional entitlement'}{summary.subscription.entitlement_expires_at ? ` · ends ${new Date(summary.subscription.entitlement_expires_at).toLocaleDateString()}` : ''}</small>}</div>
      <div className="merchant-plan-included"><span className="eyebrow-label">AVAILABLE TODAY</span><h3>What you can use now</h3><ul>{available.map((feature) => <li key={feature}><b>✓</b>{feature}</li>)}</ul><p>Live checkout, payment capture, refunds, payouts, supplier order submission, and team invitations are not yet available.</p></div></section>
    <section className="plan-usage-panel"><div className="plan-panel-heading"><div><span className="eyebrow-label">LIVE WORKSPACE COUNTS</span><h2>Usage & limits</h2><p>Limits come from the plan catalog and are enforced transactionally on new creations. Existing records remain editable and archivable.</p></div><span className="plan-usage-owner">{summary.usage.organizations} organization</span></div><div className="plan-usage-grid">
      <UsageRow label="Stores" value={summary.usage.stores} limit={storesLimit} note="Store creations are enforced server-side."/>
      <UsageRow label="Active & draft products" value={summary.usage.products} limit={productsLimit} note={summary.usage.archived_products ? `Archived separately: ${summary.usage.archived_products} product${summary.usage.archived_products === 1 ? '' : 's'} (not counted against quota).` : 'Enforced on new products and restoring archived products.'}/>
      <UsageRow label="Organization members" value={summary.usage.members} limit={memberSeatLimit} note="Seat limit configured; team invitations are not available yet."/>
      <UsageRow label="Product image storage (MB)" value={summary.usage.storage_mb} limit={configuredLimit(limits, 'storage_mb')} note={summary.usage.storage_mb === null ? 'Storage metering activates with Phase 3 migrations.' : 'Private product-images bucket bytes measured server-side.'}/>
      <UsageRow label="Orders this month (UTC)" value={summary.usage.monthly_orders} limit={configuredLimit(limits, 'monthly_orders')} note={summary.usage.monthly_orders === null ? 'Order metering activates with Phase 3 migrations.' : 'Counts all new order records created in the current UTC calendar month.'}/>
    </div><div className="plan-usage-foot">Product, storage, and monthly order limits are enforced atomically in PostgreSQL. Lower limits never delete or lock editing of existing records.</div></section>
    {billingMessage && <div className="status-toast" role="status">{billingMessage}</div>}
    {summary.subscription.pending_plan_id && <div className="status-toast" role="status">Plan change awaiting the next verified PayPal billing-cycle payment · {summary.subscription.pending_billing_period} · {summary.subscription.pending_billing_amount_minor === null ? 'amount pending' : formatUsdMinor(summary.subscription.pending_billing_amount_minor)}. Your current entitlements remain active until the scheduled change is paid and verified.</div>}
    <section className="plan-upgrade-panel"><div className="plan-panel-heading"><div><span className="eyebrow-label">PLAN OPTIONS</span><h2>Compare your next step.</h2><p>Catalog prices and limits come from VENDORA’s database. Annual billing is ten monthly payments; it does not change customer-store purchases.</p></div><Link href="/pricing" className="plan-compare-link">View public pricing ↗</Link></div><div className="plan-tier-mini-grid">{catalog.filter((plan) => ['business','professional','enterprise'].includes(plan.code)).map((plan) => {
      const savings = annualSavingsPercent(plan.monthly_price_minor, plan.annual_price_minor);
      return <article key={plan.code}><span>{plan.quote_only ? 'NEGOTIATED' : 'SUBSCRIPTION PLAN'}</span><h3>{plan.name}</h3><p>{plan.monthly_price_label} / month · {plan.annual_price_label} / year{!plan.quote_only && savings !== null ? ` · save ${Math.round(savings)}%` : ''}</p><p>{plan.entitlements?.limits?.stores ?? 'Configurable'} stores · {(plan.entitlements?.limits?.products ?? 0).toLocaleString()} products · {plan.entitlements?.limits?.staff ?? 'Configurable'} staff</p>{plan.quote_only ? <Link href="/pricing" className="plan-compare-link">Request negotiated terms ↗</Link> : summary.subscription.status === 'active' && summary.plan.code !== 'starter' && summary.subscription.billing_provider === 'paypal' ? summary.subscription.cancel_at_period_end ? <p>Reactivate your scheduled renewal before changing plans.</p> : summary.subscription.pending_plan_id ? <p>A PayPal plan change is already pending. Current access and entitlements remain unchanged until the next-cycle payment is verified.</p> : <div className="plan-checkout-options"><form action={requestSubscriptionPlanChange}><input type="hidden" name="plan_code" value={plan.code}/><input type="hidden" name="billing_period" value="month"/><input type="hidden" name="idempotency_key" value={randomUUID()}/><button className="admin-primary-button" type="submit">Change to monthly · {formatUsdMinor(plan.monthly_price_minor)}</button></form><form action={requestSubscriptionPlanChange}><input type="hidden" name="plan_code" value={plan.code}/><input type="hidden" name="billing_period" value="year"/><input type="hidden" name="idempotency_key" value={randomUUID()}/><button className="admin-primary-button" type="submit">Change to annual · {formatUsdMinor(plan.annual_price_minor)}</button></form></div> : <div className="plan-checkout-options"><form action={beginSubscriptionCheckout}><input type="hidden" name="plan_code" value={plan.code}/><input type="hidden" name="billing_period" value="month"/><button className="admin-primary-button" type="submit">Choose monthly · {formatUsdMinor(plan.monthly_price_minor)}</button></form><form action={beginSubscriptionCheckout}><input type="hidden" name="plan_code" value={plan.code}/><input type="hidden" name="billing_period" value="year"/><button className="admin-primary-button" type="submit">Choose annual · {formatUsdMinor(plan.annual_price_minor)}</button></form></div>}</article>;
    })}</div><p className="plan-support-note">No proration: a plan and billing-period selection starts at the provider’s confirmed checkout; a verified payment event is required before paid entitlements are granted. Provider approval and credentials may limit availability.</p></section>
    {summary.subscription.billing_provider === 'paypal' && (control.can_cancel || control.can_reactivate) && <section className="plan-usage-panel"><div className="plan-panel-heading"><div><span className="eyebrow-label">SUBSCRIPTION MANAGEMENT</span><h2>Renewal controls</h2><p>{summary.subscription.current_period_ends_at ? `Current period ends ${new Date(summary.subscription.current_period_ends_at).toLocaleDateString()}.` : 'Current billing period details are unavailable.'} Cancelling suspends PayPal renewal while preserving access through the already-paid period.</p></div></div>{control.can_cancel ? <form action={cancelSubscriptionAtPeriodEnd}><button type="submit" className="admin-primary-button">Cancel renewal at period end</button></form> : <form action={reactivateSubscription}><button type="submit" className="admin-primary-button">Reactivate renewal</button></form>}</section>}
    <EnterpriseQuoteSection quotes={enterpriseQuotes} defaultEmail={user.email ?? undefined}/>
    <section className="plan-usage-panel"><div className="plan-panel-heading"><div><span className="eyebrow-label">SUBSCRIPTION HISTORY</span><h2>Invoices & payment receipts</h2><p>Only verified PayPal events create successful billing records. Customer store orders are not included.</p></div><span className="plan-usage-owner">{billingHistory.length} records</span></div>{billingHistory.length ? <div className="admin-table-scroll"><table className="admin-table"><thead><tr><th>INVOICE</th><th>TYPE</th><th>STATUS</th><th>AMOUNT</th><th>DATE</th><th/></tr></thead><tbody>{billingHistory.map((item) => <tr key={item.id}><td>{item.invoice_number}</td><td>{item.transaction_type}</td><td>{item.status}</td><td>{item.currency} {formatUsdMinor(item.amount_minor)}</td><td>{new Date(item.created_at).toLocaleDateString()}</td><td><a className="admin-row-restore" href={`/api/billing/receipts/${encodeURIComponent(item.id)}`}>Download receipt</a></td></tr>)}</tbody></table></div> : <div className="admin-empty-inline"><span>◇</span><div><strong>No subscription payment records yet.</strong><small>New receipts appear after a provider confirms payment through a verified notification.</small></div></div>}</section>
  </DashboardShell>;
}
