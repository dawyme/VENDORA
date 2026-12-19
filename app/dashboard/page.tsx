export const dynamic = 'force-dynamic';
import Link from 'next/link';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from './DashboardShell';
import { hasEnforceableStoreEntitlement, isMissingRpc } from '@/lib/plan-availability.mjs';

type Activity = { key: string; title: string; detail: string; at: string; kind: 'store' | 'sync'; status?: string };

export default async function Dashboard() {
  const { client, user, organizationName } = await requireMerchant();
  const [storesResult, productsResult, archivedProductsResult, ordersResult, connectionsResult, inventoryResult, syncResult, planResult] = await Promise.all([
    client.from('stores').select('id,name,slug,status,created_at,updated_at').order('created_at', { ascending: false }),
    client.from('merchant_products').select('id', { count: 'exact', head: true }).neq('status', 'archived'),
    client.from('merchant_products').select('id', { count: 'exact', head: true }).eq('status', 'archived'),
    client.from('orders').select('id', { count: 'exact', head: true }),
    client.from('supplier_connections').select('id,status,enabled', { count: 'exact' }),
    client.from('supplier_inventory').select('supplier_variant_id', { count: 'exact', head: true }),
    client.from('supplier_sync_runs').select('id,operation,status,started_at').order('started_at', { ascending: false }).limit(5),
    client.rpc('merchant_plan_summary'),
  ]);
  const overviewFailures = ([
    ['stores', storesResult.error],
    ['merchant_products', productsResult.error],
    ['merchant_products (archived)', archivedProductsResult.error],
    ['orders', ordersResult.error],
    ['supplier_connections', connectionsResult.error],
    ['supplier_inventory', inventoryResult.error],
    ['supplier_sync_runs', syncResult.error],
  ] as const).filter(([, error]) => error);
  if (overviewFailures.length) {
    console.error('Dashboard overview query failed', overviewFailures.map(([source, error]) => ({ source, code: error?.code, message: error?.message })));
  }
  const storesFailed = Boolean(storesResult.error);
  const productsFailed = Boolean(productsResult.error || archivedProductsResult.error);
  const ordersFailed = Boolean(ordersResult.error);
  const supplierFailed = Boolean(connectionsResult.error || inventoryResult.error);
  const degraded = overviewFailures.length > 0;
  const figure = (failed: boolean, value: number | string) => (failed ? '—' : value);
  const planRpcMissing = Boolean(planResult.error && isMissingRpc(planResult.error, 'merchant_plan_summary'));
  if (planResult.error && !planRpcMissing) throw new Error('Unable to load your plan summary.');
  const rawPlanSummary = planResult.data as { organization_id: string; plan: { name: string; monthly_price_minor: number }; limits: { stores?: number }; usage: { stores: number } } | null;
  const planSummary = rawPlanSummary && hasEnforceableStoreEntitlement(rawPlanSummary)
    && rawPlanSummary.plan && Number.isFinite(rawPlanSummary.usage?.stores) ? rawPlanSummary : null;
  const stores = storesResult.data ?? [];
  const publishedCount = stores.filter((store) => store.status === 'published').length;
  const configuredSteps = 2;
  const completedSteps = Number(stores.length > 0) + Number(publishedCount > 0);
  const progress = Math.round((completedSteps / configuredSteps) * 100);
  const activities: Activity[] = [
    ...stores.slice(0, 5).map((store) => ({ key: `store-${store.id}`, title: 'Store added to your workspace', detail: store.name, at: store.created_at, kind: 'store' as const, status: store.status })),
    ...(syncResult.data ?? []).map((run) => ({ key: `sync-${run.id}`, title: `${run.operation.replaceAll('_', ' ')} ${run.status}`, detail: 'Supplier synchronization', at: run.started_at, kind: 'sync' as const, status: run.status })),
  ].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime()).slice(0, 4);
  const firstStore = stores[0];
  const storeLimit = planSummary ? Number(planSummary.limits?.stores) : null;
  const storeLimitReached = storeLimit === null || stores.length >= storeLimit;

  return <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="Overview">
    <section className="page-intro">
      <div><span className="eyebrow-label">BUSINESS OVERVIEW <i /></span><h1>Build something <em>remarkable.</em></h1><p>Your independent business, all in one place.</p></div>
      <div className="intro-actions"><span className="today-chip">YOUR WORKSPACE</span><Link className="button-primary" href={storeLimitReached ? '/dashboard/plan' : '/dashboard/stores#new-store'}>{storeLimitReached ? planSummary ? 'Explore plans' : 'Check plan status' : 'Create a store'} <span>↗</span></Link></div>
    </section>

    {planSummary ? <Link href="/dashboard/plan" className="plan-dashboard-strip"><span className="plan-dashboard-icon">✳</span><span><small>YOUR CURRENT PLAN</small><strong>{planSummary.plan.name} · ${planSummary.plan.monthly_price_minor === 0 ? '0 forever' : (planSummary.plan.monthly_price_minor / 100).toFixed(2) + ' / month'}</strong></span><span className="plan-dashboard-usage">{planSummary.usage.stores} / {storeLimit} stores used</span><span className="plan-dashboard-arrow">View usage ↗</span></Link> : <Link href="/dashboard/plan" className="plan-dashboard-strip"><span className="plan-dashboard-icon">!</span><span><small>PLAN & USAGE</small><strong>Currently unavailable</strong></span><span className="plan-dashboard-usage">Store creation is paused until entitlements can be verified.</span><span className="plan-dashboard-arrow">Details ↗</span></Link>}

    <section className={`launch-card ${progress === 100 ? 'launch-complete' : ''}`} aria-labelledby="launch-title">
      <div className="launch-main"><div className="launch-topline"><span className="launch-symbol">✳</span><span className="launch-kicker">YOUR STORE LAUNCH</span><span className="launch-step-label">{completedSteps} OF {configuredSteps} STEPS</span></div><h2 id="launch-title">{progress === 100 ? 'Your storefront is out in the world.' : 'Take your first steps toward live.'}</h2><p>{progress === 100 ? 'Your first launch milestones are complete. Your business workspace is ready to grow.' : 'A storefront starts with a name and a point of view. We’ll help you get the essentials in place.'}</p><div className="launch-progress" role="progressbar" aria-label="Store launch progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}><span style={{ width: `${progress}%` }} /></div><small>{progress}% complete</small></div>
      <div className="launch-checklist"><Link href="/dashboard/stores" className={`checklist-item ${stores.length ? 'done' : ''}`}><span className="check-indicator">{stores.length ? '✓' : '01'}</span><span><strong>Create your storefront</strong><small>{stores.length ? `${stores.length} store${stores.length === 1 ? '' : 's'} in your workspace` : 'Choose a name, theme and brand colors'}</small></span><span className="check-arrow">↗</span></Link><Link href={firstStore ? `/dashboard/stores/${firstStore.id}` : '/dashboard/stores'} className={`checklist-item ${publishedCount ? 'done' : ''}`}><span className="check-indicator">{publishedCount ? '✓' : '02'}</span><span><strong>{publishedCount ? 'Your store is published' : 'Preview, then publish'}</strong><small>{publishedCount ? `${publishedCount} storefront${publishedCount === 1 ? '' : 's'} live` : 'Go live when you’re ready'}</small></span><span className="check-arrow">↗</span></Link></div>
    </section>

    {degraded ? <p className="catalog-note" role="status">Some figures could not be loaded and show “—”. Reload to try again.</p> : null}

    <section className="overview-metrics" aria-label="Business summary">
      <article className="overview-metric"><span className="metric-icon icon-store">▧</span><div><small>LIVE STORES</small><strong>{storesFailed ? '—' : <>{publishedCount}<span> / {stores.length}</span></>}</strong><p>{stores.length ? 'Independent storefronts' : 'Your first launch begins here'}</p></div><Link aria-label="Manage stores" href="/dashboard/stores">↗</Link></article>
      <article className="overview-metric"><span className="metric-icon icon-products">◇</span><div><small>PRODUCTS</small><strong>{figure(productsFailed, productsResult.count ?? 0)}</strong><p>{productsFailed ? 'Unavailable right now' : archivedProductsResult.count ? `${archivedProductsResult.count} archived separately` : 'Active & draft catalog items'}</p></div><Link aria-label="Manage products" href="/dashboard/products">↗</Link></article>
      <article className="overview-metric"><span className="metric-icon icon-supplier">↗</span><div><small>SUPPLIER NETWORK</small><strong>{figure(supplierFailed, connectionsResult.data?.filter((connection) => connection.status === 'connected' && connection.enabled).length ?? 0)}</strong><p>{supplierFailed ? 'Unavailable right now' : `${inventoryResult.count ?? 0} supplier inventory variants synced`}</p></div><Link aria-label="Manage suppliers" href="/dashboard/suppliers">↗</Link></article>
      <article className="overview-metric"><span className="metric-icon icon-sales">▤</span><div><small>ORDERS</small><strong>{figure(ordersFailed, ordersResult.count ?? 0)}</strong><p>Unpaid order records · no live checkout</p></div><Link aria-label="Manage orders" href="/dashboard/orders">↗</Link></article>
    </section>

    <div className="overview-panels">
      <section className="surface-card performance-card" aria-labelledby="performance-title"><div className="surface-heading"><div><span className="eyebrow-label">PERFORMANCE</span><h2 id="performance-title">Your business, at a glance</h2></div><span className="quiet-badge">LIVE PROVIDER NOT AUTHORIZED</span></div><div className="analytics-empty"><div className="analytics-visual" aria-hidden="true"><div className="analytics-ring"><span>↗</span></div><div className="analytics-orbit orbit-a"/><div className="analytics-orbit orbit-b"/><i className="analytics-star star-a">✳</i><i className="analytics-star star-b">·</i></div><div className="analytics-copy"><h3>Made for real momentum.</h3><p>Verified payment totals are available in Finance; sales/conversion analytics remain unimplemented. A live Stripe payment still requires user-authorized provider credentials. Manual merchant orders can remain unpaid.</p><Link href="/dashboard/finance" className="inline-action">View financial summary <span>↗</span></Link></div></div></section>

      <section className="surface-card quick-actions-card" aria-labelledby="quick-actions-title"><div className="surface-heading"><div><span className="eyebrow-label">YOUR NEXT MOVE</span><h2 id="quick-actions-title">Quick actions</h2></div><span className="sparkle-mark">✳</span></div><div className="quick-action-list"><Link href={storeLimitReached?'/dashboard/plan':'/dashboard/stores#new-store'}><span className="action-icon action-store">▧</span><span><strong>{storeLimitReached ? planSummary ? 'Explore plan options' : 'Check plan availability' : stores.length ? 'Create another store' : 'Create your first store'}</strong><small>{storeLimitReached ? planSummary ? 'Review your usage and future tiers' : 'Entitlement enforcement is not available yet' : 'Shape your own storefront'}</small></span><span className="action-arrow">↗</span></Link><Link href="/dashboard/products/new"><span className="action-icon action-edit">◇</span><span><strong>Add a product</strong><small>Configure options, variants, images and stock</small></span><span className="action-arrow">↗</span></Link><Link href="/dashboard/inventory"><span className="action-icon action-supplier">▣</span><span><strong>Review inventory</strong><small>Adjust stock atomically and inspect movements</small></span><span className="action-arrow">↗</span></Link></div><div className="action-footnote"><span>◇</span> Phase 4 checkout, refunds and fulfilment are active. A live payment still requires provider authorization; no supplier order submission occurs.</div></section>

      <section className="surface-card activity-card" aria-labelledby="activity-title"><div className="surface-heading"><div><span className="eyebrow-label">WORKSPACE LOG</span><h2 id="activity-title">Recent activity</h2></div><span className="activity-count">{activities.length} recent</span></div>{activities.length ? <ul className="activity-list">{activities.map((activity) => <li key={activity.key}><span className={`activity-marker ${activity.kind}`} /> <span className="activity-copy"><strong>{activity.title}</strong><small>{activity.detail}</small></span><time dateTime={activity.at}>{new Date(activity.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</time></li>)}</ul> : <div className="activity-empty-compact"><span className="activity-empty-icon">◷</span><p>Store setup and supplier sync events will appear here as they happen.</p></div>}</section>

      <section className="surface-card catalog-card" aria-labelledby="catalog-title"><div className="surface-heading"><div><span className="eyebrow-label">CATALOG & OPERATIONS</span><h2 id="catalog-title">Your business foundations</h2></div></div><div className="foundation-row"><span className="foundation-glyph">◇</span><div><strong>Product catalog</strong><small>{productsFailed ? 'Unavailable right now' : `${productsResult.count ?? 0} active/draft · ${archivedProductsResult.count ?? 0} archived`}</small></div><Link href="/dashboard/products" className="foundation-link">Manage ↗</Link></div><div className="foundation-row"><span className="foundation-glyph supplier">↗</span><div><strong>Supplier network</strong><small>{connectionsResult.error ? 'Unavailable right now' : connectionsResult.count ? `${connectionsResult.count} connection records` : 'No provider connections yet'}</small></div><Link href="/dashboard/suppliers" className="foundation-link">Explore ↗</Link></div><p className="catalog-note">Merchant catalog, inventory, customers, checkout, verified payment framework, refunds and fulfilment are active. Live Stripe capture requires authorized credentials; supplier order submission remains unconnected.</p></section>
    </div>
  </DashboardShell>;
}
