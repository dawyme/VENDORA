export const dynamic = 'force-dynamic';
import { requirePlatformAdmin } from '@/lib/platform-admin';
import { assignOrganizationPlan, savePlatformPlan } from '@/app/admin/actions';

type Plan = { id: string; code: string; name: string; description: string; currency: string; monthly_price_minor: number; annual_price_minor: number; monthly_price_label?: string; annual_price_label?: string; quote_only?: boolean; limits_configurable?: boolean; entitlements: Record<string, unknown>; active: boolean; subscription_count: number };
type Subscription = { id: string; organization_id: string; organization_name: string; plan_id: string; plan_name: string; status: string; assignment_type: string; assignment_reason: string | null; entitlement_expires_at: string | null; billing_provider: string | null; external_subscription_id: string | null; started_at: string; current_period_ends_at: string | null; cancelled_at: string | null };
type Assignment = { organization_id: string; organization_name: string; plan_id: string; plan_code: string; plan_name: string; subscription_id: string | null; subscription_status: string; assignment_type: string; assignment_reason: string | null; entitlement_expires_at: string | null; limits: Record<string, number>; usage: { stores: number; products: number; archived_products?: number; members: number; staff: number; storage_mb: number | null; monthly_orders: number | null } };
type AuditEvent = { action: string; target_id: string | null; metadata: Record<string, unknown>; created_at: string };
type SupabaseReadError = { code?: string; message?: string };
const dollars = (minor: number) => ((minor ?? 0) / 100).toFixed(2);
const countLimit = (usage: number | null, limit: number | null | undefined) => `${usage === null ? '—' : usage} / ${limit ?? '—'}`;
function sanitizedDbMessage(message: string | undefined) {
  return (message ?? 'No message supplied')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[redacted-email]')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi, '[redacted-id]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [redacted]')
    .replace(/\b(password|token|secret|api[_-]?key)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
    .slice(0, 240);
}
function logPlanReadError(operation: string, error: SupabaseReadError) {
  console.error('[admin/plans] Supabase read failed', {
    operation,
    code: error.code ?? 'unknown',
    message: sanitizedDbMessage(error.message),
  });
}
function isMissingAssignmentsRpc(error: SupabaseReadError) {
  return (error.code === 'PGRST202' || error.code === '42883')
    && /platform_list_plan_assignments/i.test(error.message ?? '');
}

export default async function PlatformPlans({ searchParams }: { searchParams: Promise<{ edit?: string; message?: string }> }) {
  const [{ client, role }, query] = await Promise.all([requirePlatformAdmin(), searchParams]);
  const [plansResult, subscriptionsResult, assignmentsResult, auditResult] = await Promise.all([
    client.rpc('platform_list_plans'),
    client.rpc('platform_list_subscriptions'),
    client.rpc('platform_list_plan_assignments'),
    client.rpc('platform_audit_history', { p_limit: 100 }),
  ]);
  const reads = [
    ['plans.list', plansResult],
    ['subscriptions.list', subscriptionsResult],
    ['assignments.list', assignmentsResult],
    ['audit.list', auditResult],
  ] as const;
  for (const [operation, result] of reads) if (result.error) logPlanReadError(operation, result.error);

  // Plan catalog, subscriptions and audit are core dependencies. Usage assignment
  // was added by migration 600; only that exact missing-RPC case is degradable.
  if (plansResult.error || subscriptionsResult.error || auditResult.error) {
    throw new Error('Unable to load core plan configuration. See server diagnostics for the failing operation.');
  }
  const assignmentsRpcUnavailable = Boolean(assignmentsResult.error && isMissingAssignmentsRpc(assignmentsResult.error));
  if (assignmentsResult.error && !assignmentsRpcUnavailable) {
    throw new Error('Unable to load organization plan usage. See server diagnostics for the failing operation.');
  }
  const plans = (plansResult.data ?? []) as Plan[];
  const subscriptions = (subscriptionsResult.data ?? []) as Subscription[];
  const assignments = (assignmentsResult.data ?? []) as Assignment[];
  const audit = ((auditResult.data ?? []) as AuditEvent[]).filter((event) => event.action === 'plan.assigned');
  const editing = plans.find((plan) => plan.id === query.edit);
  const lockedStarter = editing?.code === 'starter';
  const activePlans = plans.filter((plan) => plan.active);
  const entitlementsDefault = JSON.stringify(editing?.entitlements ?? {
    limits: { organizations: 1, stores: 1, products: 50, staff: 2, storage_mb: 512, monthly_orders: 100 },
    features: { storefront: 'available', store_customization: 'available', product_management: 'planned', checkout: 'planned' },
  }, null, 2);

  return <>
    <section className="admin-page-heading"><div><span className="admin-eyebrow">COMMERCIAL CONFIGURATION</span><h1>Plans, <em>without guesswork.</em></h1><p>Configure the database-backed catalog and entitlements, assign audited access, and review usage. Recurring checkout readiness and transactions are managed separately.</p></div><span className="integration-health-pill"><i/> BILLING ADMIN</span></section>
    {query.message && <div className="admin-toast" role="status">{query.message}</div>}

    <section className="admin-panel"><div className="admin-panel-heading"><div><span className="admin-eyebrow">PLAN CATALOG</span><h2>Subscription plans</h2><p>Prices are configuration only. No customer is charged from this console.</p></div><span className="admin-count-stamp">{plans.length} PLANS</span></div>
      {plans.length ? <div className="admin-table-scroll"><table className="admin-table"><thead><tr><th>PLAN</th><th>MONTHLY</th><th>ANNUAL</th><th>LIMITS</th><th>SUBSCRIBERS</th><th>STATUS</th><th/></tr></thead><tbody>{plans.map((plan) => { const limits = (plan.entitlements?.limits ?? {}) as Record<string, number>; return <tr key={plan.id}><td><strong>{plan.name}</strong><small className="table-subline">{plan.code} · {plan.description || 'No description'}</small></td><td>{plan.monthly_price_label ?? `${plan.currency} ${dollars(plan.monthly_price_minor)}`}</td><td>{plan.annual_price_label ?? `${plan.currency} ${dollars(plan.annual_price_minor)}`}</td><td><span className="entitlement-count">{Object.keys(limits).length ? `${limits.stores ?? '—'} stores · ${limits.products ?? '—'} products` : 'Planned'}</span></td><td>{plan.subscription_count}</td><td><span className={`admin-state ${plan.active ? 'active' : 'inactive'}`}><i/>{plan.active ? 'active' : 'inactive'}</span></td><td><a className="admin-row-restore" href={`/admin/plans?edit=${plan.id}#plan-editor`}>Edit</a></td></tr>; })}</tbody></table></div> : <div className="admin-empty-inline"><span>◇</span><div><strong>No plans are configured.</strong><small>Starter will appear after the Free Starter migration is applied to this environment.</small></div></div>}
    </section>

    <section className="admin-panel plan-editor-panel" id="plan-editor"><div className="admin-panel-heading"><div><span className="admin-eyebrow">{editing ? 'EDIT PLAN' : 'PLAN DESIGN'}</span><h2>{editing ? `Update ${editing.name}` : 'Configure a plan'}</h2><p>Database prices are authoritative. Annual is exactly ten monthly payments; Enterprise remains a configurable negotiated quote. Limits are checked server-side and never delete existing data.</p></div>{editing && <a className="admin-text-link" href="/admin/plans#plan-editor">New plan +</a>}</div>
      {role === 'SUPER_ADMIN' ? <form action={savePlatformPlan} className="platform-plan-form">{editing && <input type="hidden" name="plan_id" value={editing.id}/>}<label>Plan code<input name="code" required minLength={2} maxLength={48} pattern="[a-z][a-z0-9_-]+" defaultValue={editing?.code ?? ''} placeholder="professional" readOnly={lockedStarter}/></label><label>Public name<input name="name" required minLength={2} maxLength={80} defaultValue={editing?.name ?? ''} placeholder="Professional"/></label><label className="plan-description">Description<input name="description" maxLength={500} defaultValue={editing?.description ?? ''} placeholder="A concise, verified summary of this plan."/></label><label>Currency<input name="currency" required minLength={3} maxLength={3} pattern="[A-Z]{3}" defaultValue={editing?.currency ?? 'USD'}/></label><label>Monthly price<input name="monthly_price" type="number" min="0" step="0.01" required defaultValue={editing ? dollars(editing.monthly_price_minor) : '0.00'} readOnly={lockedStarter}/><small>{lockedStarter ? 'Starter remains $0 permanently.' : 'Catalog price only; no checkout is configured.'}</small></label><label>Annual price<input name="annual_price" type="number" min="0" step="0.01" required defaultValue={editing ? dollars(editing.annual_price_minor) : '0.00'} readOnly={lockedStarter}/><small>{lockedStarter ? 'Starter remains $0 permanently.' : 'Catalog price; annual equals ten monthly payments.'}</small></label><label>Monthly price label<input name="monthly_price_label" required maxLength={40} defaultValue={editing?.monthly_price_label ?? (editing?.monthly_price_minor === 0 ? 'Free' : '')} readOnly={lockedStarter}/></label><label>Annual price label<input name="annual_price_label" required maxLength={40} defaultValue={editing?.annual_price_label ?? (editing?.annual_price_minor === 0 ? 'Free' : '')} readOnly={lockedStarter}/></label><label>Enterprise quote terms<select name="quote_only" defaultValue={editing?.quote_only ? 'true' : 'false'} disabled={lockedStarter}><option value="false">Fixed catalog checkout</option><option value="true">Negotiated quote · From price</option></select></label><label>Customizable limits<select name="limits_configurable" defaultValue={editing?.limits_configurable ? 'true' : 'false'} disabled={lockedStarter}><option value="false">Standard limits</option><option value="true">Configurable by quote</option></select></label><label className="plan-description">Entitlements & limits JSON<textarea name="entitlements" rows={8} defaultValue={entitlementsDefault} spellCheck={false}/><small>Use a limits object (organizations, stores, products, staff, storage_mb, monthly_orders) and features with `available` or `planned` values.</small></label><label>Visibility{lockedStarter ? <><input type="hidden" name="active" value="true"/><select aria-label="Starter plan status" value="true" disabled><option value="true">Active · permanent</option></select></> : <select name="active" defaultValue={editing?.active === false ? 'false' : 'true'}><option value="true">Active</option><option value="false">Inactive</option></select>}</label><div className="plan-form-actions"><span>Saving edits catalog configuration only; it does not create a paid subscription.</span><button className="admin-primary-button" type="submit">Save plan <span>↗</span></button></div></form> : <div className="admin-security-note"><span>◈</span><p>Only SUPER_ADMIN may modify plan definitions or assign plans.</p></div>}
    </section>

    <section className="admin-panel plan-assignments-panel"><div className="admin-panel-heading"><div><span className="admin-eyebrow">TENANT ENTITLEMENTS</span><h2>Organizations & usage</h2><p>Current subscriptions and actual counts. Assignments are audited; downgrades preserve all existing records.</p></div><span className="integration-health-pill"><i/> {assignmentsRpcUnavailable ? 'USAGE UNAVAILABLE' : `${assignments.length} ORGANIZATIONS`}</span></div>
      {assignmentsRpcUnavailable && <div className="admin-security-note" role="status"><span>!</span><p>Organization plan usage and assignment controls are unavailable: `platform_list_plan_assignments` is not registered in this database or its PostgREST schema cache. Verify migration `20261213060000_free_starter_plan.sql` in this environment, then refresh its API schema cache if needed. The server log records the safe error code and message.</p></div>}
      {assignmentsRpcUnavailable ? null : assignments.length ? <div className="plan-assignment-list">{assignments.map((item) => <article className="plan-assignment-row" key={item.organization_id}><div className="plan-assignment-identity"><strong>{item.organization_name}</strong><span>{item.plan_name} · {item.assignment_type}{item.entitlement_expires_at ? ` · ends ${new Date(item.entitlement_expires_at).toLocaleDateString()}` : ''}</span></div><div className="plan-assignment-usage"><span>Stores <b>{countLimit(item.usage.stores,item.limits.stores)}</b></span><span>Products <b>{countLimit(item.usage.products,item.limits.products)}{item.usage.archived_products ? ` (+${item.usage.archived_products} arch.)` : ''}</b></span><span>Members <b>{countLimit(item.usage.members,item.limits.staff === undefined ? null : item.limits.staff + 1)}</b></span><span>Storage <b>{item.usage.storage_mb === null ? 'Not metered' : `${countLimit(item.usage.storage_mb, item.limits.storage_mb)} MB`}</b></span><span>Orders (UTC mo.) <b>{item.usage.monthly_orders === null ? 'Not metered' : countLimit(item.usage.monthly_orders, item.limits.monthly_orders)}</b></span></div>{role === 'SUPER_ADMIN' && <form action={assignOrganizationPlan} className="plan-assignment-form"><input type="hidden" name="organization_id" value={item.organization_id}/><label>Plan<select name="plan_id" defaultValue={item.plan_id} required>{activePlans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name} · {plan.currency} {dollars(plan.monthly_price_minor)}/mo</option>)}</select></label><label>Assignment<select name="assignment_type" defaultValue="standard"><option value="standard">Standard · free only</option><option value="promotion">Promotion</option><option value="trial">Trial</option></select></label><label>Trial / promotion expiry<input type="datetime-local" name="entitlement_expires_at"/></label><label>Reason<input name="reason" maxLength={500} placeholder="Required for promotion or trial"/></label><button className="admin-primary-button" type="submit">Assign plan ↗</button></form>}</article>)}</div> : <div className="admin-empty-inline"><span>◇</span><div><strong>No organizations yet.</strong><small>Starter assignments appear when organizations are created.</small></div></div>}
    </section>

    <section className="admin-panel subscriptions-panel"><div className="admin-panel-heading"><div><span className="admin-eyebrow">SUBSCRIPTION HISTORY</span><h2>Subscription records</h2><p>Manual assignments have no payment-provider ID. Verified recurring billing appears with its provider, period and billing history.</p></div><span className="integration-health-pill"><i/> {subscriptions.length} RECORDS</span></div>{subscriptions.length ? <div className="admin-table-scroll"><table className="admin-table"><thead><tr><th>ORGANIZATION</th><th>PLAN</th><th>STATUS</th><th>TYPE</th><th>PROVIDER</th><th>PERIOD ENDS</th></tr></thead><tbody>{subscriptions.map((sub) => <tr key={sub.id}><td>{sub.organization_name}</td><td>{sub.plan_name}</td><td><span className={`admin-state ${sub.status}`}><i/>{sub.status}</span></td><td>{sub.assignment_type}</td><td>{sub.billing_provider ?? 'None'}</td><td>{sub.current_period_ends_at ? new Date(sub.current_period_ends_at).toLocaleDateString() : '—'}</td></tr>)}</tbody></table></div> : <div className="admin-empty-inline"><span>◇</span><div><strong>No subscription records exist.</strong><small>Free Starter creates a no-provider record; no revenue or subscriber totals are inferred.</small></div></div>}</section>

    <section className="admin-panel plan-activity-panel"><div className="admin-panel-heading"><div><span className="admin-eyebrow">UPGRADE & PROMOTION ACTIVITY</span><h2>Plan assignment history</h2><p>Read-only audit history of administrator-issued plan changes.</p></div><a className="admin-text-link" href="/admin/audit">Full audit log ↗</a></div>{audit.length ? <div className="plan-audit-list">{audit.slice(0,8).map((event,index) => <div key={`${event.created_at}-${index}`}><strong>{String(event.metadata?.plan_code ?? 'Plan')} · {String(event.metadata?.assignment_type ?? 'assignment')}</strong><span>Organization {event.target_id ?? '—'}{event.metadata?.reason ? ` · ${String(event.metadata.reason)}` : ''}</span><time>{new Date(event.created_at).toLocaleString()}</time></div>)}</div> : <div className="admin-empty-inline"><span>◷</span><div><strong>No plan assignments yet.</strong><small>Future upgrades, trials and promotions will appear here after an administrator action.</small></div></div>}</section>
  </>;
}
