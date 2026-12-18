export const dynamic = 'force-dynamic';
import { requirePlatformAdmin } from '@/lib/platform-admin';
import { issueEnterpriseQuote, saveSubscriptionProviderPlan, setSubscriptionGracePeriod, setSubscriptionProviderStatus } from '@/app/admin/actions';

type Provider = { provider_code: string; display_name: string; status: string; recurring_supported: boolean; countries: string[]; currencies: string[]; notes: string };
type Mapping = { provider_code: string; display_name: string; plan_code: string; plan_name: string; billing_period: string; external_plan_id: string; mapping_status: string; provider_status: string };
type Plan = { code: string; name: string; active: boolean; quote_only: boolean; monthly_price_minor: number; annual_price_minor: number };
type BillingOverview = { subscriptions: number; active: number; past_due: number; cancelled: number; failed_payments: number; revenue_minor: number; grace_period_days: number; providers: Provider[] };
const money = (minor: number) => `USD ${(Number(minor ?? 0) / 100).toFixed(2)}`;
const editableStatuses = ['awaiting_credentials','awaiting_provider_approval','partnership_required','under_development','sandbox_tested','unsupported'];

export default async function PlatformSubscriptionsPage({ searchParams }: { searchParams: Promise<{ message?: string }> }) {
  const [{ client, role }, query] = await Promise.all([requirePlatformAdmin(), searchParams]);
  const [overviewResult, mappingsResult, plansResult, transactionsResult, changesResult, quotesResult] = await Promise.all([
    client.rpc('platform_subscription_billing_overview'),
    client.rpc('platform_list_subscription_provider_plans'),
    client.rpc('platform_list_plans'),
    client.rpc('platform_list_billing_transactions', { p_organization_id: null }),
    client.rpc('platform_list_subscription_change_requests'),
    client.rpc('platform_list_enterprise_quotes'),
  ]);
  if (overviewResult.error || mappingsResult.error || plansResult.error || transactionsResult.error || changesResult.error) throw new Error('Subscription billing administration is unavailable in this database. Apply the additive billing migration and refresh the API schema cache.');
  const quotes = (quotesResult.error ? [] : (quotesResult.data ?? [])) as Array<{ id: string; organization_name: string; contact_name: string; contact_email: string; expected_monthly_orders: number; requirements: string; status: string; quoted_amount_minor: number | null; quoted_period: string | null; quote_terms: string | null; quote_reference: string | null; created_at: string }>;
  const overview = overviewResult.data as BillingOverview;
  const providers = overview.providers ?? [];
  const mappings = (mappingsResult.data ?? []) as Mapping[];
  const plans = ((plansResult.data ?? []) as Plan[]).filter((plan) => plan.active && !plan.quote_only && ['business','professional'].includes(plan.code));
  const transactions = (transactionsResult.data ?? []) as Array<{ invoice_number: string; organization_name: string; transaction_type: string; status: string; amount_minor: number; currency: string; created_at: string }>;
  const planChanges = (changesResult.data ?? []) as Array<{ id: string; organization_name: string; from_plan: string; to_plan: string; billing_period: string; amount_minor: number; currency: string; effective_at: string | null; status: string; approval_url: string | null; created_at: string }>;
  const configuredMapping = (provider: string, plan: string, period: string) => mappings.find((item) => item.provider_code === provider && item.plan_code === plan && item.billing_period === period);

  return <>
    <section className="admin-page-heading"><div><span className="admin-eyebrow">RECURRING BILLING · TEST MODE</span><h1>Subscriptions, <em>under control.</em></h1><p>Separate from store customer payments. Database prices and verified provider events govern billing state. Live processing is disabled.</p></div><span className="integration-health-pill">SANDBOX ONLY</span></section>
    {query.message && <div className="admin-toast" role="status">{query.message}</div>}
    <section className="admin-summary-grid">
      <article className="admin-stat-card"><span>PAID SUBSCRIPTIONS</span><strong>{overview.active}</strong><small>{overview.subscriptions} billing subscriptions including pending</small></article>
      <article className="admin-stat-card"><span>PAST DUE</span><strong>{overview.past_due}</strong><small>Grace period {overview.grace_period_days} days</small></article>
      <article className="admin-stat-card"><span>FAILED PAYMENTS</span><strong>{overview.failed_payments}</strong><small>Append-only transaction history</small></article>
      <article className="admin-stat-card"><span>VERIFIED REVENUE</span><strong>{money(overview.revenue_minor)}</strong><small>Successful verified subscription receipts only</small></article>
    </section>

    <section className="admin-panel"><div className="admin-panel-heading"><div><span className="admin-eyebrow">RECURRING PROVIDER READINESS</span><h2>Provider capability matrix</h2><p>One-time payment support is not treated as recurring support. Status changes are audited; Live is deliberately disabled.</p></div><span className="integration-health-pill">{providers.length} PROVIDERS</span></div>
      <div className="admin-table-scroll"><table className="admin-table"><thead><tr><th>PROVIDER</th><th>RECURRING API</th><th>READINESS</th><th>MARKETS</th><th>ASSESSMENT</th><th/></tr></thead><tbody>{providers.map((provider) => <tr key={provider.provider_code}><td><strong>{provider.display_name}</strong><small className="table-subline">{provider.provider_code}</small></td><td>{provider.recurring_supported ? 'Documented / under assessment' : 'Not verified'}</td><td><span className={`admin-state ${provider.status}`}><i/>{provider.status.replaceAll('_',' ')}</span></td><td>{provider.countries.join(', ') || '—'}<small className="table-subline">{provider.currencies.join(', ')}</small></td><td>{provider.notes}</td><td>{role === 'SUPER_ADMIN' && <form action={setSubscriptionProviderStatus} className="provider-readiness-form"><input type="hidden" name="provider_code" value={provider.provider_code}/><select name="status" defaultValue={provider.status}>{editableStatuses.map((status) => <option key={status} value={status}>{status.replaceAll('_',' ')}</option>)}</select><input name="reason" required minLength={5} maxLength={500} placeholder="Audit reason"/><button className="admin-row-restore" type="submit">Save status</button></form>}</td></tr>)}</tbody></table></div>
    </section>

    <section className="admin-panel"><div className="admin-panel-heading"><div><span className="admin-eyebrow">PAYPAL SANDBOX PLAN LINKS</span><h2>Recurring plan mappings</h2><p>Configure approved PayPal sandbox plan IDs only after each plan’s currency, fixed price and recurrence have been checked in the PayPal dashboard. Checkout re-verifies them server-side.</p></div><span className="integration-health-pill">{mappings.length} MAPPINGS</span></div>
      {role === 'SUPER_ADMIN' ? <div className="subscription-mapping-grid">{plans.flatMap((plan) => ['month','year'].map((period) => {
        const mapping = configuredMapping('paypal',plan.code,period);
        return <form action={saveSubscriptionProviderPlan} className="subscription-mapping-card" key={`${plan.code}-${period}`}>
          <input type="hidden" name="provider_code" value="paypal"/><input type="hidden" name="plan_code" value={plan.code}/><input type="hidden" name="billing_period" value={period}/>
          <strong>{plan.name} · {period === 'year' ? 'Annual' : 'Monthly'}</strong><small>{money(period === 'year' ? plan.annual_price_minor : plan.monthly_price_minor)} · exact USD amount required</small>
          <label>PayPal sandbox Plan ID<input name="external_plan_id" required maxLength={255} defaultValue={mapping?.external_plan_id ?? ''} placeholder="P-..."/></label>
          <label>Mapping status<select name="active" defaultValue={mapping?.mapping_status === 'active' ? 'true' : 'false'}><option value="false">Inactive</option><option value="true">Active</option></select></label>
          <button type="submit" className="admin-primary-button">Save mapping</button>
        </form>;
      }))}</div> : <div className="admin-security-note"><span>◈</span><p>Only SUPER_ADMIN may configure provider plan mappings. No mapping is considered verified merely because an ID was entered.</p></div>}
      {mappings.length > 0 && <div className="admin-table-scroll"><table className="admin-table"><thead><tr><th>VENDORA PLAN</th><th>PERIOD</th><th>PROVIDER PLAN</th><th>STATUS</th></tr></thead><tbody>{mappings.map((item) => <tr key={`${item.provider_code}-${item.plan_code}-${item.billing_period}`}><td>{item.plan_name} · {item.provider_code}</td><td>{item.billing_period}</td><td>{item.external_plan_id}</td><td>{item.mapping_status} · {item.provider_status}</td></tr>)}</tbody></table></div>}
    </section>

    <section className="admin-panel"><div className="admin-panel-heading"><div><span className="admin-eyebrow">SCHEDULED SUBSCRIPTION CHANGES</span><h2>PayPal plan transitions</h2><p>Plan mapping revisions require subscriber consent. Current entitlements remain until the next cycle is paid and verified; no proration is charged.</p></div><span className="integration-health-pill">{planChanges.filter((item) => ['created','approval_ready','approved'].includes(item.status)).length} PENDING</span></div>{planChanges.length ? <div className="admin-table-scroll"><table className="admin-table"><thead><tr><th>ORGANIZATION</th><th>CHANGE</th><th>NEW PRICE</th><th>EFFECTIVE</th><th>STATUS</th><th/></tr></thead><tbody>{planChanges.map((item) => <tr key={item.id}><td>{item.organization_name}</td><td>{item.from_plan} → {item.to_plan} · {item.billing_period}</td><td>{item.currency} {money(item.amount_minor)}</td><td>{item.effective_at ? new Date(item.effective_at).toLocaleDateString() : 'Next cycle'}</td><td>{item.status}</td><td>{item.approval_url && item.status === 'approval_ready' ? <a href={item.approval_url} target="_blank" rel="noreferrer">Open approval ↗</a> : '—'}</td></tr>)}</tbody></table></div> : <div className="admin-empty-inline"><span>◇</span><div><strong>No scheduled plan changes.</strong><small>Merchant-initiated transitions appear after they are recorded.</small></div></div>}</section>

    <section className="admin-panel"><div className="admin-panel-heading"><div><span className="admin-eyebrow">ENTERPRISE</span><h2>Quote requests</h2><p>Negotiated pricing for the quote-only Enterprise plan. Issuing a quote notifies the merchant on their plan page; no payment is collected here.</p></div></div>
      {quotes.length === 0 ? <div className="admin-security-note"><span>◈</span><p>No Enterprise quote requests yet.</p></div> : <div className="subscription-mapping-grid">{quotes.map((quote) => <article className="subscription-mapping-card" key={quote.id}>
        <strong>{quote.organization_name} · {quote.status}</strong>
        <small>{quote.contact_name} · {quote.contact_email} · about {quote.expected_monthly_orders} orders/month</small>
        <small>{quote.requirements}</small>
        {quote.quoted_amount_minor !== null && <small>Quoted {money(quote.quoted_amount_minor)} / {quote.quoted_period} · {quote.quote_reference}</small>}
        {role === 'SUPER_ADMIN' && (quote.status === 'requested' || quote.status === 'quoted') && <form action={issueEnterpriseQuote}>
          <input type="hidden" name="request_id" value={quote.id}/>
          <label>Amount (USD)<input name="amount_usd" type="number" step="0.01" min="0.01" required/></label>
          <label>Billing period<select name="period" defaultValue="month"><option value="month">Monthly</option><option value="year">Annual</option></select></label>
          <label>Quote reference<input name="reference" required minLength={3} maxLength={120}/></label>
          <label>Terms<textarea name="terms" required minLength={5} maxLength={2000} rows={3}/></label>
          <button type="submit" className="admin-primary-button">{quote.status === 'quoted' ? 'Revise quote' : 'Send quote'}</button>
        </form>}
      </article>)}</div>}
    </section>

    <section className="admin-panel"><div className="admin-panel-heading"><div><span className="admin-eyebrow">PAYMENT RECOVERY</span><h2>Failed-payment grace period</h2><p>Access continues during grace; a background worker should pause expired past-due subscriptions. Failed events never mark a receipt paid.</p></div></div>{role === 'SUPER_ADMIN' ? <form action={setSubscriptionGracePeriod} className="subscription-grace-form"><label>Grace days<input type="number" name="grace_period_days" min="0" max="60" defaultValue={overview.grace_period_days}/></label><label>Reason<input name="reason" minLength={5} maxLength={500} required placeholder="Why is the policy changing?"/></label><button className="admin-primary-button" type="submit">Save recovery policy</button></form> : <p>Configured grace: {overview.grace_period_days} days.</p>}</section>

    <section className="admin-panel subscriptions-panel"><div className="admin-panel-heading"><div><span className="admin-eyebrow">BILLING HISTORY</span><h2>Subscription payments & receipts</h2><p>Provider event idempotency and immutable transaction rows. Store order payments are excluded.</p></div><span className="integration-health-pill">{transactions.length} RECORDS</span></div>{transactions.length ? <div className="admin-table-scroll"><table className="admin-table"><thead><tr><th>ORGANIZATION</th><th>INVOICE</th><th>TYPE</th><th>STATUS</th><th>AMOUNT</th><th>DATE</th></tr></thead><tbody>{transactions.map((row) => <tr key={row.invoice_number}><td>{row.organization_name}</td><td>{row.invoice_number}</td><td>{row.transaction_type}</td><td>{row.status}</td><td>{row.currency} {money(row.amount_minor)}</td><td>{new Date(row.created_at).toLocaleString()}</td></tr>)}</tbody></table></div> : <div className="admin-empty-inline"><span>◇</span><div><strong>No subscription transactions yet.</strong><small>No revenue is inferred from plans or customer orders.</small></div></div>}</section>
  </>;
}
