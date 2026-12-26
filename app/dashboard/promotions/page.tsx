export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../DashboardShell';
import { FlashMessages, EmptyState, formatDateTime, inputDateTimeValue } from '../WorkspacePrimitives';
import { deletePromotionAction, savePromotionAction, setPromotionStatusAction } from '../growth-actions';
import { formatMoney } from '@/lib/commerce/format';

type Store = { id: string; name: string };
type Promotion = { id: string; store_id: string; code: string | null; name: string; automatic: boolean; kind: 'percentage' | 'fixed'; value_bps: number | null; amount_minor: number | null; currency: string; starts_at: string; ends_at: string; usage_limit: number | null; per_customer_limit: number | null; status: string; eligibility: Record<string, unknown> };
type Redemption = { promotion_id: string; order_id: string; discount_minor: number; currency: string; created_at: string; counted: boolean };
type Search = { q?: string; status?: string; store?: string; message?: string; saved?: string };

function defaultSchedule() {
  const start = new Date();
  const end = new Date(start.getTime() + 7 * 86400000);
  return { start: inputDateTimeValue(start.toISOString()), end: inputDateTimeValue(end.toISOString()) };
}

function PromotionForm({ stores, promotion, products }: { stores: Store[]; promotion?: Promotion; products: Array<{ id: string; name: string }> }) {
  const schedule = defaultSchedule();
  const eligibility = promotion?.eligibility ?? {};
  const listValue = (key: string) => Array.isArray(eligibility[key]) ? (eligibility[key] as unknown[]).join(', ') : '';
  return <form action={savePromotionAction} className="phase4-form-grid workspace-form-grid">
    {promotion && <input type="hidden" name="promotion_id" value={promotion.id} />}
    <label>Store<select name="store_id" required defaultValue={promotion?.store_id ?? stores[0]?.id}>{stores.map((store) => <option value={store.id} key={store.id}>{store.name}</option>)}</select></label>
    <label>Name<input name="name" required maxLength={120} defaultValue={promotion?.name ?? ''} placeholder="Weekend offer" /></label>
    <label>Code<input name="code" maxLength={40} defaultValue={promotion?.code ?? ''} placeholder="WEEKEND10" /><small>Leave empty when “Automatic” is checked.</small></label>
    <label className="workspace-checkbox-label"><input type="checkbox" name="automatic" value="true" defaultChecked={promotion?.automatic ?? false} /> Apply automatically to eligible checkouts</label>
    <label>Type<select name="kind" defaultValue={promotion?.kind ?? 'percentage'}><option value="percentage">Percentage</option><option value="fixed">Fixed amount</option></select></label>
    <label>Percentage<input name="value_percentage" inputMode="decimal" defaultValue={promotion?.value_bps != null ? String(promotion.value_bps / 100) : ''} placeholder="10" /></label>
    <label>Fixed amount<input name="amount" inputMode="decimal" defaultValue={promotion?.amount_minor != null ? (promotion.amount_minor / 100).toFixed(2) : ''} placeholder="10.00" /></label>
    <label>Currency<input name="currency" maxLength={3} defaultValue={promotion?.currency ?? 'USD'} /></label>
    <label>Starts<input name="starts_at" type="datetime-local" required defaultValue={inputDateTimeValue(promotion?.starts_at) || schedule.start} /></label>
    <label>Ends<input name="ends_at" type="datetime-local" required defaultValue={inputDateTimeValue(promotion?.ends_at) || schedule.end} /></label>
    <label>Status<select name="status" defaultValue={promotion?.status ?? 'draft'}><option value="draft">Draft</option><option value="active">Active</option><option value="paused">Paused</option><option value="expired">Expired</option></select></label>
    <label>Total usage limit<input name="usage_limit" type="number" min={1} defaultValue={promotion?.usage_limit ?? ''} placeholder="Unlimited" /></label>
    <label>Per-customer limit<input name="per_customer_limit" type="number" min={1} defaultValue={promotion?.per_customer_limit ?? ''} placeholder="Unlimited" /></label>
    <fieldset className="phase4-wide workspace-rule-fields"><legend>Eligibility rules <small>(all supplied rules must match)</small></legend><div className="phase4-form-grid">
      <label>Customer countries (ISO-2)<input name="customer_countries" defaultValue={listValue('customer_countries')} placeholder="TT, JM, BB" /></label>
      <label>Email domains<input name="customer_email_domains" defaultValue={listValue('customer_email_domains')} placeholder="example.com" /></label>
      <label>Minimum subtotal<input name="min_subtotal" inputMode="decimal" defaultValue={typeof eligibility.min_subtotal_minor === 'number' ? (eligibility.min_subtotal_minor / 100).toFixed(2) : ''} placeholder="50.00" /></label>
      <label className="phase4-wide">Required product IDs<input name="product_ids" defaultValue={listValue('product_ids')} placeholder="Comma-separated product UUIDs" /></label>
      <label className="workspace-checkbox-label"><input type="checkbox" name="first_order" value="true" defaultChecked={eligibility.first_order === true} /> First checkout for this email</label>
    </div></fieldset>
    {products.length > 0 && <p className="phase4-note phase4-wide">Product eligibility uses product UUIDs from your catalog. You can copy an ID from the product editor.</p>}
    <button className="button-primary" type="submit">{promotion ? 'Save promotion' : 'Create promotion'} <span>↗</span></button>
  </form>;
}

export default async function PromotionsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const [{ client, organizationId, organizationName, user, role }, params] = await Promise.all([requireMerchant(), searchParams]);
  const canManage = role === 'owner' || role === 'admin';
  const q = (params.q ?? '').trim().slice(0, 100);
  const status = ['draft', 'active', 'paused', 'expired'].includes(params.status ?? '') ? params.status! : '';
  const [storesResult, promotionsResult, redemptionsResult, productsResult] = await Promise.all([
    client.from('stores').select('id,name').order('name'),
    client.from('promotions').select('id,store_id,code,name,automatic,kind,value_bps,amount_minor,currency,starts_at,ends_at,usage_limit,per_customer_limit,status,eligibility').order('created_at', { ascending: false }),
    client.rpc('merchant_list_promotion_redemptions', { p_organization_id: organizationId }),
    client.from('merchant_products').select('id,name').order('name').limit(500),
  ]);
  if (storesResult.error || promotionsResult.error || redemptionsResult.error || productsResult.error) throw new Error('Unable to load promotions.');
  const stores = (storesResult.data ?? []) as Store[];
  const storeMap = new Map(stores.map((store) => [store.id, store]));
  const redemptions = (redemptionsResult.data ?? []) as Redemption[];
  const countedRedemptions = redemptions.filter((redemption) => redemption.counted);
  const products = (productsResult.data ?? []) as Array<{ id: string; name: string }>;
  let promotions = (promotionsResult.data ?? []) as Promotion[];
  if (q) promotions = promotions.filter((promotion) => `${promotion.name} ${promotion.code ?? ''}`.toLowerCase().includes(q.toLowerCase()));
  if (status) promotions = promotions.filter((promotion) => promotion.status === status);
  if (params.store) promotions = promotions.filter((promotion) => promotion.store_id === params.store);
  const redemptionCount = (id: string) => countedRedemptions.filter((redemption) => redemption.promotion_id === id).length;
  const discountTotal = (id: string, currency: string) => countedRedemptions.filter((redemption) => redemption.promotion_id === id && redemption.currency === currency).reduce((sum, redemption) => sum + redemption.discount_minor, 0);
  const redemptionCurrencyCount = new Set(countedRedemptions.map((redemption) => redemption.currency)).size;
  const discountGiven = redemptionCurrencyCount === 1 ? countedRedemptions.reduce((sum, redemption) => sum + redemption.discount_minor, 0) : null;
  const discountCurrency = countedRedemptions[0]?.currency;

  return <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="Promotions">
    <section className="page-intro"><div><span className="eyebrow-label">DISCOUNTS & OFFERS <i /></span><h1>Offers, <em>with rules.</em></h1><p>Create percentage or fixed discounts, schedule them, control usage and eligibility, and apply them securely at checkout.</p></div><div className="intro-actions"><span className="store-count-pill"><b>{promotions.length}</b> promotions</span></div></section>
    <FlashMessages message={params.message} saved={params.saved} />
    <section className="phase4-grid"><article className="phase4-metric"><small>Active</small><strong>{promotions.filter((promotion) => promotion.status === 'active').length}</strong><span>currently enabled</span></article><article className="phase4-metric"><small>Counted redemptions</small><strong>{countedRedemptions.length}</strong><span>paid orders or live checkout reservations</span></article><article className="phase4-metric"><small>Automatic</small><strong>{promotions.filter((promotion) => promotion.automatic).length}</strong><span>rule-based offers</span></article><article className="phase4-metric"><small>Counted discount</small><strong>{redemptionCurrencyCount === 1 ? formatMoney(discountGiven, discountCurrency) : formatMoney(null)}</strong><span>{redemptionCurrencyCount > 1 ? 'mixed currencies — see records' : countedRedemptions.length ? 'counted redemptions' : 'no counted redemptions'}</span></article></section>
    {canManage && <section id="new-promotion" className="surface-card commerce-panel workspace-create-panel"><div className="surface-heading"><div><span className="eyebrow-label">NEW PROMOTION</span><h2>Create an offer</h2></div><span className="quiet-badge">SERVER-VALIDATED AT CHECKOUT</span></div>{stores.length ? <PromotionForm stores={stores} products={products} /> : <EmptyState title="Create a storefront first" description="Promotions are attached to a store and its currency." action={<Link className="button-primary" href="/dashboard/stores#new-store">Create a store ↗</Link>} />}</section>}
    <section className="surface-card commerce-panel" style={{ marginTop: 16 }}><div className="surface-heading"><div><span className="eyebrow-label">YOUR OFFERS</span><h2>Promotions</h2></div><span className="quiet-badge">{canManage ? 'OWNER / ADMIN' : 'READ ONLY'}</span></div>
      <form className="commerce-filter-bar" method="get"><label>Search<input type="search" name="q" defaultValue={q} placeholder="Name or code" /></label><label>Status<select name="status" defaultValue={status}><option value="">All statuses</option><option value="draft">Draft</option><option value="active">Active</option><option value="paused">Paused</option><option value="expired">Expired</option></select></label><label>Store<select name="store" defaultValue={params.store ?? ''}><option value="">All stores</option>{stores.map((store) => <option value={store.id} key={store.id}>{store.name}</option>)}</select></label><button className="button-secondary" type="submit">Apply filters</button></form>
      {promotions.length === 0 ? <EmptyState icon="promotions" title={q || status || params.store ? 'No promotions match these filters.' : 'No promotions yet.'} description={q || status || params.store ? 'Try a broader search or clear a filter.' : 'Create a discount code or an automatic offer with eligibility rules.'} action={canManage && stores.length ? <a className="button-primary" href="#new-promotion">Create a promotion ↗</a> : undefined} /> : <div className="workspace-promotion-grid">{promotions.map((promotion) => <article className="workspace-promotion-card" key={promotion.id}><div className="workspace-page-card-head"><div><span className="eyebrow-label">{storeMap.get(promotion.store_id)?.name ?? 'Store'} · {promotion.automatic ? 'AUTOMATIC' : promotion.code}</span><h2>{promotion.name}</h2></div><span className={`phase4-tag ${promotion.status === 'active' ? 'succeeded' : promotion.status === 'expired' ? 'failed' : 'pending'}`}>{promotion.status}</span></div><div className="commerce-kv"><div><small>Value</small><strong>{promotion.kind === 'percentage' ? `${(promotion.value_bps ?? 0) / 100}%` : formatMoney(promotion.amount_minor, promotion.currency)}</strong></div><div><small>Schedule</small><span>{formatDateTime(promotion.starts_at)} → {formatDateTime(promotion.ends_at)}</span></div><div><small>Usage</small><span>{redemptionCount(promotion.id)} / {promotion.usage_limit ?? 'unlimited'}</span></div><div><small>Per customer</small><span>{promotion.per_customer_limit ?? 'unlimited'}</span></div><div><small>Counted discount</small><strong>{formatMoney(discountTotal(promotion.id, promotion.currency), promotion.currency)}</strong></div></div>{canManage && <><details className="phase4-details"><summary>Edit promotion</summary><PromotionForm stores={stores} promotion={promotion} products={products} /></details><div className="phase4-inline-form workspace-card-actions"><form action={setPromotionStatusAction}><input type="hidden" name="promotion_id" value={promotion.id} /><input type="hidden" name="status" value={promotion.status === 'active' ? 'paused' : 'active'} /><button className="button-secondary" type="submit">{promotion.status === 'active' ? 'Pause' : 'Activate'}</button></form><form action={deletePromotionAction}><input type="hidden" name="promotion_id" value={promotion.id} /><button className="button-outline-danger" type="submit">Delete</button></form></div></>}</article>)}</div>}
    </section>
    <section className="surface-card commerce-panel" style={{ marginTop: 16 }}><div className="surface-heading"><div><span className="eyebrow-label">REDEMPTION HISTORY</span><h2>Recent redemptions</h2></div><span className="quiet-badge">APPEND-ONLY HISTORY</span></div><p className="phase4-note">Redemption history is retained for audit. Only counted rows affect usage limits and discount totals.</p>{redemptions.length === 0 ? <p className="phase4-empty">No promotion has been redeemed yet. Redemptions appear only after a real checkout applies an offer.</p> : <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>PROMOTION</th><th>ORDER</th><th>DISCOUNT</th><th>DATE</th></tr></thead><tbody>{redemptions.slice(0, 50).map((redemption, index) => { const promotion = promotions.find((entry) => entry.id === redemption.promotion_id); return <tr key={`${redemption.promotion_id}-${index}`}><td><strong>{promotion?.name ?? 'Promotion'}</strong><small>{promotion?.code ?? 'Automatic'}</small></td><td><Link href={`/dashboard/orders/${redemption.order_id}`}><code>{redemption.order_id}</code></Link></td><td>{formatMoney(redemption.discount_minor, redemption.currency)}</td><td>{formatDateTime(redemption.created_at)}</td></tr>; })}</tbody></table></div>}</section>
  </DashboardShell>;
}
