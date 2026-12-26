export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../DashboardShell';
import { EmptyState, FlashMessages, formatDateTime } from '../WorkspacePrimitives';
import { formatMoney } from '@/lib/commerce/format';
import { analyticsWindow } from '@/lib/analytics/window';

type Store = { id: string; name: string; slug: string };
type AnalyticsEvent = { id: string; store_id: string; event_type: 'page_view' | 'product_view' | 'checkout_started' | 'order_completed'; product_slug: string | null; occurred_at: string };
type Summary = { by_currency: Array<{ currency: string; captured_minor: number; refunded_minor: number; net_minor: number }>; orders: { paid: number; partially_refunded: number; refunded: number; failed: number; unpaid: number } };
type Search = { range?: string; store?: string; event?: string; q?: string; message?: string; saved?: string };

const eventLabels: Record<AnalyticsEvent['event_type'], string> = { page_view: 'Page views', product_view: 'Product views', checkout_started: 'Checkout started', order_completed: 'Orders completed' };

export default async function AnalyticsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const [{ client, organizationId, organizationName, user }, params] = await Promise.all([requireMerchant(), searchParams]);
  const range = ['7', '30', '90'].includes(params.range ?? '') ? params.range! : '30';
  const { from, to } = analyticsWindow(range);
  const [eventsResult, storesResult, financeResult] = await Promise.all([
    client.rpc('merchant_list_analytics_events', { p_organization_id: organizationId, p_from: from, p_to: to }),
    client.from('stores').select('id,name,slug').order('name'),
    client.rpc('merchant_finance_summary'),
  ]);
  if (eventsResult.error || storesResult.error || financeResult.error) throw new Error('Unable to load analytics records.');
  const stores = (storesResult.data ?? []) as Store[];
  const storeMap = new Map(stores.map((store) => [store.id, store]));
  const allEvents = Array.isArray(eventsResult.data) ? eventsResult.data as AnalyticsEvent[] : [];
  const eventFilter = ['page_view', 'product_view', 'checkout_started', 'order_completed'].includes(params.event ?? '') ? params.event! : '';
  const q = (params.q ?? '').trim().slice(0, 100).toLowerCase();
  const events = allEvents.filter((event) => (!params.store || event.store_id === params.store) && (!eventFilter || event.event_type === eventFilter) && (!q || `${event.product_slug ?? ''} ${storeMap.get(event.store_id)?.name ?? ''}`.toLowerCase().includes(q)));
  const count = (type: AnalyticsEvent['event_type']) => events.filter((event) => event.event_type === type).length;
  const pageViews = count('page_view'); const productViews = count('product_view'); const checkoutStarted = count('checkout_started'); const completed = count('order_completed');
  const conversion = checkoutStarted > 0 ? `${Math.round((completed / checkoutStarted) * 1000) / 10}%` : '—';
  const productCounts = new Map<string, number>();
  for (const event of events) if (event.event_type === 'product_view' && event.product_slug) productCounts.set(event.product_slug, (productCounts.get(event.product_slug) ?? 0) + 1);
  const topProducts = [...productCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
  const finance = financeResult.data as Summary;
  const currencies = finance?.by_currency ?? [];

  return <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="Analytics">
    <section className="page-intro"><div><span className="eyebrow-label">PRIVACY-SAFE ANALYTICS <i /></span><h1>Understand the <em>journey.</em></h1><p>Real storefront events, aggregated without email addresses, names, shipping addresses or raw session identifiers.</p></div><div className="intro-actions"><Link className="button-secondary" href="/dashboard/marketing">Marketing campaigns ↗</Link><Link className="button-secondary" href="/dashboard/finance">Verified finance ↗</Link></div></section>
    <FlashMessages message={params.message} saved={params.saved} />
    <section className="domain-honesty-banner"><span>↗</span><div><strong>Events describe activity, not guaranteed revenue.</strong><p>Page and product events are recorded by the public storefront. Checkout-started events are recorded after a server creates a checkout session; order-completed events are recorded when an order becomes paid. No demo events are inserted.</p></div></section>
    <form className="commerce-filter-bar" method="get"><label>Period<select name="range" defaultValue={range}><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option></select></label><label>Store<select name="store" defaultValue={params.store ?? ''}><option value="">All stores</option>{stores.map((store) => <option value={store.id} key={store.id}>{store.name}</option>)}</select></label><label>Event<select name="event" defaultValue={eventFilter}><option value="">All events</option>{Object.entries(eventLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label><label>Search<input type="search" name="q" defaultValue={params.q ?? ''} placeholder="Product or store" /></label><button className="button-secondary" type="submit">Apply filters</button></form>
    <section className="phase4-grid"><article className="phase4-metric"><small>Page views</small><strong>{pageViews}</strong><span>public storefront events</span></article><article className="phase4-metric"><small>Product views</small><strong>{productViews}</strong><span>{productViews ? 'across tracked products' : 'no product events in this period'}</span></article><article className="phase4-metric"><small>Checkout started</small><strong>{checkoutStarted}</strong><span>successfully created sessions</span></article><article className="phase4-metric"><small>Event conversion</small><strong>{conversion}</strong><span>completed ÷ checkout started</span></article></section>
    <div className="phase4-two-col"><section className="surface-card commerce-panel"><div className="surface-heading"><div><span className="eyebrow-label">TOP PRODUCTS</span><h2>Product interest</h2></div><span className="quiet-badge">PRODUCT VIEWS</span></div>{topProducts.length === 0 ? <p className="phase4-empty">No product-view events match these filters.</p> : <div className="commerce-kv">{topProducts.map(([slug, views], index) => <div key={slug}><small>{String(index + 1).padStart(2, '0')}</small><strong>{slug}</strong><span>{views} view{views === 1 ? '' : 's'}</span></div>)}</div>}</section>
      <section className="surface-card commerce-panel"><div className="surface-heading"><div><span className="eyebrow-label">VERIFIED FINANCE</span><h2>Revenue context</h2></div><Link className="text-action" href="/dashboard/finance">Open finance ↗</Link></div>{currencies.length === 0 ? <p className="phase4-empty">No verified payment totals yet. Analytics events never substitute for financial records.</p> : <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>CURRENCY</th><th>CAPTURED</th><th>REFUNDED</th><th>NET</th></tr></thead><tbody>{currencies.map((entry) => <tr key={entry.currency}><td><strong>{entry.currency}</strong></td><td>{formatMoney(entry.captured_minor, entry.currency)}</td><td>{formatMoney(entry.refunded_minor, entry.currency)}</td><td>{formatMoney(entry.net_minor, entry.currency)}</td></tr>)}</tbody></table></div>}<p className="phase4-note">Paid orders in the selected period may differ from lifetime ledger totals. Currencies are never combined.</p></section></div>
    <section className="surface-card commerce-panel" style={{ marginTop: 16 }}><div className="surface-heading"><div><span className="eyebrow-label">RECENT EVENTS</span><h2>Activity ledger</h2></div><span className="quiet-badge">{events.length} RECORDS</span></div>{events.length === 0 ? <EmptyState icon="analytics" title="No events match this view." description="Try a wider period or clear the filters. New events appear as customers use a published storefront." /> : <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>EVENT</th><th>STORE</th><th>PRODUCT</th><th>OCCURRED</th></tr></thead><tbody>{events.slice(0, 100).map((event) => <tr key={event.id}><td><span className={`phase4-tag ${event.event_type === 'order_completed' ? 'succeeded' : 'neutral'}`}>{eventLabels[event.event_type]}</span></td><td>{storeMap.get(event.store_id)?.name ?? 'Unknown store'}</td><td>{event.product_slug ?? '—'}</td><td>{formatDateTime(event.occurred_at)}</td></tr>)}</tbody></table></div>}<p className="permission-note">Session identifiers are stored only as hashes and are not shown in this dashboard. Event records are tenant-scoped by RLS and the organization-scoped RPC.</p></section>
  </DashboardShell>;
}
