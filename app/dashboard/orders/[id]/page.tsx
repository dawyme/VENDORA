export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../../DashboardShell';
import { acceptPaymentReviewAction, transitionOrderStatusAction } from '../../commerce-actions';
import { createRefundAction } from '../../phase4-actions';
import { IdempotencyKeyInput } from '../../IdempotencyKeyInput';
import { formatMoney, isUuid, ORDER_TRANSITIONS, type OrderStatus } from '@/lib/commerce/format';
import { FulfilmentComposer, type FulfilmentLine } from './FulfilmentComposer';

type OrderRecord = {
  id: string;
  organization_id: string;
  store_id: string;
  order_number: string;
  status: OrderStatus;
  payment_status: string;
  payment_provider: string;
  inventory_reserved: boolean;
  currency: string;
  subtotal_minor: number;
  tax_minor: number;
  shipping_minor: number;
  discount_minor: number;
  total_minor: number;
  item_count: number;
  idempotency_key: string;
  confirmed_at: string | null;
  fulfilled_at: string | null;
  cancelled_at: string | null;
  created_at: string;
  updated_at: string;
};

type OrderItem = {
  id: string;
  product_id: string | null;
  product_name_snapshot: string;
  variant_title_snapshot: string;
  sku_snapshot: string | null;
  options_snapshot: Record<string, string>;
  unit_price_minor: number;
  quantity: number;
  line_total_minor: number;
};

type StatusEvent = {
  id: string;
  from_status: string | null;
  to_status: string;
  note: string;
  created_at: string;
};

type CustomerSnapshot = {
  customer_id: string | null;
  full_name_snapshot: string;
  email_snapshot: string | null;
  phone_snapshot: string | null;
  shipping_address_snapshot: Record<string, string>;
  notes_snapshot: string;
};
type PaymentSessionRow = {
  id: string; provider_code: string; mode: string; status: string;
  amount_minor: number; currency: string; provider_session_id: string | null; created_at: string;
};
type TransactionRow = {
  id: string; transaction_type: string; status: string; amount_minor: number;
  currency: string; provider_reference: string | null; created_at: string;
};
type RefundRow = {
  id: string; amount_minor: number; currency: string; status: string;
  reason: string; provider_refund_id: string | null; created_at: string;
};
type PaymentReviewFlag = {
  id: string; reason: string; status: string; amount_minor: number | null;
  currency: string | null; payment_transaction_id: string | null; created_at: string;
  resolution_note: string | null; resolved_at: string | null;
};
type FulfilmentRow = {
  id: string; shipment_number: number; status: string; carrier: string | null;
  tracking_number: string | null; created_at: string;
};
type FulfilmentItemRow = { fulfilment_id: string; order_item_id: string; quantity: number };
type ShippingAddressRow = { full_name: string; address: Record<string, string>; shipping_method_code: string | null };
type ShippingMethodRow = { id: string; name: string; active: boolean };

export default async function OrderDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ message?: string; saved?: string }>;
}) {
  const [{ id }, query, merchant] = await Promise.all([params, searchParams, requireMerchant()]);
  if (!isUuid(id)) notFound();
  const canManage = merchant.role === 'owner' || merchant.role === 'admin';

  const [orderResult, itemsResult, historyResult, snapshotResult, sessionsResult, transactionsResult, refundsResult, reviewFlagsResult, shipmentsResult, addressResult] = await Promise.all([
    merchant.client
      .from('orders')
      .select('id,organization_id,store_id,order_number,status,payment_status,payment_provider,inventory_reserved,currency,subtotal_minor,tax_minor,shipping_minor,discount_minor,total_minor,item_count,idempotency_key,confirmed_at,fulfilled_at,cancelled_at,created_at,updated_at')
      .eq('id', id)
      .eq('organization_id', merchant.organizationId)
      .maybeSingle(),
    merchant.client
      .from('order_items')
      .select('id,product_id,product_name_snapshot,variant_title_snapshot,sku_snapshot,options_snapshot,unit_price_minor,quantity,line_total_minor')
      .eq('order_id', id)
      .order('created_at', { ascending: true }),
    merchant.client
      .from('order_status_history')
      .select('id,from_status,to_status,note,created_at')
      .eq('order_id', id)
      .order('created_at', { ascending: true }),
    // NEVER query customer PII for staff accounts. RLS independently blocks staff reads.
    canManage
      ? merchant.client
          .from('order_customer_snapshots')
          .select('customer_id,full_name_snapshot,email_snapshot,phone_snapshot,shipping_address_snapshot,notes_snapshot')
          .eq('order_id', id)
          .eq('organization_id', merchant.organizationId)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    merchant.client.from('payment_sessions').select('id,provider_code,mode,status,amount_minor,currency,provider_session_id,created_at').eq('order_id', id).order('created_at', { ascending: false }),
    merchant.client.from('payment_transactions').select('id,transaction_type,status,amount_minor,currency,provider_reference,created_at').eq('order_id', id).order('created_at', { ascending: true }),
    merchant.client.from('refunds').select('id,amount_minor,currency,status,reason,provider_refund_id,created_at').eq('order_id', id).order('created_at', { ascending: false }),
    merchant.client.from('payment_review_flags').select('id,reason,status,amount_minor,currency,payment_transaction_id,created_at,resolution_note,resolved_at').eq('order_id', id).order('created_at', { ascending: false }),
    merchant.client.from('fulfilments').select('id,shipment_number,status,carrier,tracking_number,created_at').eq('order_id', id).order('shipment_number', { ascending: true }),
    canManage
      ? merchant.client.from('order_shipping_addresses').select('full_name,address,shipping_method_code').eq('order_id', id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);

  if (orderResult.error || itemsResult.error || historyResult.error || snapshotResult.error
    || sessionsResult.error || transactionsResult.error || refundsResult.error || reviewFlagsResult.error || shipmentsResult.error || addressResult.error) {
    throw new Error('Unable to load order.');
  }
  const order = orderResult.data as OrderRecord | null;
  if (!order) notFound();

  const items = (itemsResult.data ?? []) as OrderItem[];
  const history = (historyResult.data ?? []) as StatusEvent[];
  const snapshot = snapshotResult.data as CustomerSnapshot | null;
  const sessions = (sessionsResult.data ?? []) as PaymentSessionRow[];
  const transactions = (transactionsResult.data ?? []) as TransactionRow[];
  const refunds = (refundsResult.data ?? []) as RefundRow[];
  const reviewFlags = (reviewFlagsResult.data ?? []) as PaymentReviewFlag[];
  const openReviewFlags = reviewFlags.filter((flag) => ['pending', 'refund_requested', 'reviewed'].includes(flag.status));
  const hasPendingReview = openReviewFlags.length > 0;
  const hasCapturedPendingReview = openReviewFlags.some((flag) => flag.payment_transaction_id);
  const refundableReviewFlags = reviewFlags.filter((flag) => ['pending', 'reviewed'].includes(flag.status) && flag.payment_transaction_id);
  const canAcceptReview = !['paid', 'partially_refunded', 'refunded'].includes(order.payment_status)
    && !['cancelled', 'fulfilled'].includes(order.status);
  const shipments = (shipmentsResult.data ?? []) as FulfilmentRow[];
  const shippingAddress = addressResult.data as ShippingAddressRow | null;
  const [shipmentItemsResult, shippingMethodsResult] = await Promise.all([
    shipments.length
      ? merchant.client.from('fulfilment_items').select('fulfilment_id,order_item_id,quantity').in('fulfilment_id', shipments.map((shipment) => shipment.id))
      : Promise.resolve({ data: [], error: null }),
    merchant.client.from('shipping_methods').select('id,name,active').eq('store_id', order.store_id).eq('active', true).order('position', { ascending: true }),
  ]);
  if (shipmentItemsResult.error || shippingMethodsResult.error) throw new Error('Unable to load fulfilment details.');
  const shipmentItems = (shipmentItemsResult.data ?? []) as FulfilmentItemRow[];
  const activeShipmentIds = new Set(shipments.filter((shipment) => shipment.status !== 'cancelled').map((shipment) => shipment.id));
  const alreadyShipped = new Map<string, number>();
  for (const line of shipmentItems) {
    if (!activeShipmentIds.has(line.fulfilment_id)) continue;
    alreadyShipped.set(line.order_item_id, (alreadyShipped.get(line.order_item_id) ?? 0) + line.quantity);
  }
  const fulfilmentLines: FulfilmentLine[] = items.map((item) => ({
    id: item.id,
    title: `${item.product_name_snapshot} · ${item.variant_title_snapshot}`,
    quantity: item.quantity,
    remaining: Math.max(0, item.quantity - (alreadyShipped.get(item.id) ?? 0)),
  }));
  const fulfilmentMethods = (shippingMethodsResult.data ?? []) as ShippingMethodRow[];
  const nextTransitions = ORDER_TRANSITIONS[order.status] ?? [];
  const address = snapshot?.shipping_address_snapshot ?? {};
  const formattedAddress = [address.line1, address.line2, address.city, address.region, address.postal_code, address.country].filter(Boolean).join(', ');
  const isPaid = ['paid', 'partially_refunded', 'refunded'].includes(order.payment_status);
  const canFulfil = canManage && ['paid', 'partially_refunded'].includes(order.payment_status)
    && order.status !== 'cancelled' && fulfilmentLines.some((line) => line.remaining > 0);

  return (
    <DashboardShell organizationName={merchant.organizationName} userEmail={merchant.user.email ?? undefined} pageTitle={order.order_number}>
      <div className="builder-breadcrumbs">
        <Link href="/dashboard/orders">Orders</Link>
        <span>/</span>
        <strong>{order.order_number}</strong>
        <span className={`store-status ${order.status}`}><i />{order.status}</span>
      </div>

      {query.message && <div className="status-toast" role="status"><span>!</span>{query.message}</div>}
      {query.saved && <div className="status-toast success-toast" role="status"><span>✓</span>{query.saved}</div>}

      <section className="page-intro">
        <div>
          <span className="eyebrow-label">ORDER RECORD · {order.payment_status.toUpperCase()} <i /></span>
          <h1>{order.order_number}</h1>
          <p>
            Created {new Date(order.created_at).toLocaleString()} · {order.item_count} unit{order.item_count === 1 ? '' : 's'}
            {order.inventory_reserved ? ' · Tracked stock reserved' : ' · Stock not currently reserved'}
          </p>
        </div>
        <div className="intro-actions">
          <span className={`commerce-pill ${isPaid ? 'published' : 'unpaid'}`}>
            PAYMENT: {order.payment_status.toUpperCase()}{order.payment_provider !== 'none' ? ` · ${order.payment_provider}` : ''}
          </span>
        </div>
      </section>

      {!isPaid && reviewFlags.length === 0 && <div className="domain-honesty-banner">
        <span>◈</span>
        <div>
          <strong>No verified payment has been recorded for this order.</strong>
          <p>Customer checkout, provider payment sessions, verified webhooks, refunds and fulfilment are available in Phase 4. A browser redirect alone never marks an order paid.</p>
        </div>
      </div>}
      {hasPendingReview && <div className="domain-honesty-banner">
        <span>!</span>
        <div>
          <strong>{openReviewFlags.some((flag) => flag.status === 'refund_requested')
            ? 'Refund confirmation is pending; the payment review remains open.'
            : hasCapturedPendingReview ? 'Verified payment recorded; merchant review required.' : 'Verified provider event needs review.'}</strong>
          <p>{hasCapturedPendingReview
            ? 'The successful provider payment is in the immutable ledger. Accept the order only after stock is verified, or use the refund workflow; a refund is complete only after provider confirmation.'
            : 'The provider event was retained for review, but no payment was automatically confirmed. Review the provider record before fulfilling or refunding.'}</p>
          <Link className="text-action" href={canManage && refundableReviewFlags.length > 0 ? '#payment-review' : hasCapturedPendingReview ? '/dashboard/refunds' : '/dashboard/payments'}>
            {canManage && refundableReviewFlags.length > 0 ? 'Resolve review' : hasCapturedPendingReview ? 'Review or refund' : 'Review payment'} ↗
          </Link>
        </div>
      </div>}
      {isPaid && <div className="status-toast success-toast" role="status"><span>✓</span>Payment status is recorded. Financial ledger entries below are immutable.</div>}

      {canManage && refundableReviewFlags.length > 0 && <section id="payment-review" className="surface-card commerce-panel" style={{ marginBottom: 16 }}>
        <div className="surface-heading">
          <div><span className="eyebrow-label">OWNER / ADMIN REVIEW</span><h2>Resolve payment review</h2></div>
          <span className="quiet-badge">STOCK CHECK REQUIRED</span>
        </div>
        <p className="phase4-note">Acceptance verifies the captured payment and reuses or creates the stock reservation. Refunding is the alternative resolution path and remains pending until a verified provider webhook confirms it.</p>
        {refundableReviewFlags.map((flag) => <article key={flag.id} style={{ borderTop: '1px solid var(--line, #ddd)', paddingTop: 12, marginTop: 12 }}>
          <div className="commerce-kv">
            <div><small>Review</small><strong>{flag.reason.replaceAll('_', ' ')} · {flag.status.replaceAll('_', ' ')}</strong></div>
            <div><small>Captured amount</small><strong>{formatMoney(flag.amount_minor, flag.currency ?? order.currency)}</strong></div>
            {flag.resolution_note && <div><small>Latest note</small><span>{flag.resolution_note}</span></div>}
          </div>
          <div className="field-grid" style={{ marginTop: 12 }}>
            {flag.status === 'pending' && canAcceptReview && <form action={acceptPaymentReviewAction} className="field-grid">
              <input type="hidden" name="review_flag_id" value={flag.id} />
              <input type="hidden" name="order_id" value={order.id} />
              <input name="note" maxLength={300} placeholder="Optional resolution note…" aria-label={`Acceptance note for ${flag.id}`} />
              <button type="submit" className="button-primary">Accept order & check stock</button>
            </form>}
            <form action={createRefundAction} className="field-grid">
              <input type="hidden" name="review_flag_id" value={flag.id} />
              <input type="hidden" name="order_id" value={order.id} />
              <IdempotencyKeyInput key={`${flag.id}-${flag.status}-${flag.resolved_at ?? ''}`} prefix={`review-${flag.id}`} />
              {flag.amount_minor != null
                ? <input type="hidden" name="amount_minor" value={flag.amount_minor} />
                : <input name="amount" inputMode="decimal" required placeholder="Refund amount" aria-label={`Refund amount for ${flag.id}`} />}
              <input name="reason" maxLength={500} defaultValue="Payment review refund" aria-label={`Refund reason for ${flag.id}`} />
              <button type="submit" className="button-outline-danger">Refund payment</button>
            </form>
          </div>
        </article>)}
      </section>}

      <div className="commerce-detail-grid">
        <section className="surface-card commerce-panel">
          <div className="surface-heading">
            <div>
              <span className="eyebrow-label">IMMUTABLE SNAPSHOT</span>
              <h2>Line items</h2>
            </div>
            <span className="quiet-badge">{order.currency}</span>
          </div>
          <div className="commerce-table-wrap">
            <table className="commerce-table">
              <thead>
                <tr>
                  <th>PRODUCT / VARIANT</th>
                  <th>SKU</th>
                  <th>UNIT PRICE</th>
                  <th>QTY</th>
                  <th>TOTAL</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  const optPairs = Object.entries(item.options_snapshot ?? {}).map(([k, v]) => `${k}: ${v}`).join(' · ');
                  return (
                    <tr key={item.id}>
                      <td>
                        <strong>{item.product_name_snapshot}</strong>
                        <small>{item.variant_title_snapshot}{optPairs ? ` · ${optPairs}` : ''}</small>
                      </td>
                      <td><code>{item.sku_snapshot ?? '—'}</code></td>
                      <td>{formatMoney(item.unit_price_minor, order.currency)}</td>
                      <td>{item.quantity}</td>
                      <td><strong>{formatMoney(item.line_total_minor, order.currency)}</strong></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <dl className="commerce-totals">
            <div><dt>Subtotal</dt><dd>{formatMoney(order.subtotal_minor, order.currency)}</dd></div>
            <div><dt>Tax</dt><dd>{formatMoney(order.tax_minor, order.currency)}</dd></div>
            <div><dt>Shipping</dt><dd>{formatMoney(order.shipping_minor, order.currency)}</dd></div>
            <div><dt>Discount</dt><dd>−{formatMoney(order.discount_minor, order.currency)}</dd></div>
            <div className="total-row"><dt>Order total</dt><dd>{formatMoney(order.total_minor, order.currency)}</dd></div>
          </dl>
        </section>

        <div className="commerce-side-stack">
          <section className="surface-card commerce-panel">
            <div className="surface-heading">
              <div>
                <span className="eyebrow-label">CUSTOMER</span>
                <h2>{canManage ? 'Snapshot' : 'Restricted'}</h2>
              </div>
              <span className="quiet-badge">{canManage ? 'OWNER/ADMIN' : 'HIDDEN'}</span>
            </div>
            {canManage && snapshot ? (
              <div className="commerce-kv">
                <div>
                  <small>Name</small>
                  <strong>
                    {snapshot.customer_id ? (
                      <Link className="text-action" href={`/dashboard/customers/${snapshot.customer_id}`}>
                        {snapshot.full_name_snapshot} ↗
                      </Link>
                    ) : (
                      snapshot.full_name_snapshot
                    )}
                  </strong>
                </div>
                <div><small>Email</small><span>{snapshot.email_snapshot ?? '—'}</span></div>
                <div><small>Phone</small><span>{snapshot.phone_snapshot ?? '—'}</span></div>
                <div><small>Shipping address</small><span>{formattedAddress || '—'}</span></div>
                {snapshot.notes_snapshot && <div><small>Private notes</small><span>{snapshot.notes_snapshot}</span></div>}
              </div>
            ) : (
              <p className="commerce-help-text">
                Customer contact details, shipping addresses, and private notes are protected by row-level security and visible only to owners and admins.
              </p>
            )}
          </section>

          {canManage && nextTransitions.length > 0 && (
            <section className="surface-card commerce-panel">
              <div className="surface-heading">
                <div>
                  <span className="eyebrow-label">WORKFLOW</span>
                  <h2>Update status</h2>
                </div>
              </div>
              <div className="commerce-transition-stack">
                {nextTransitions.map((step) => (
                  <form action={transitionOrderStatusAction} key={step.to} className="field-grid">
                    <input type="hidden" name="order_id" value={order.id} />
                    <input type="hidden" name="to_status" value={step.to} />
                    <input name="note" maxLength={300} placeholder="Optional status note…" aria-label={`Note for ${step.to}`} />
                    <button
                      type="submit"
                      className={step.to === 'cancelled' ? 'button-outline-danger' : 'button-primary'}
                    >
                      {step.label}
                    </button>
                  </form>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>

      <div className="phase4-stack" style={{ marginTop: 16 }}>
        <div className="phase4-two-col">
          <section className="surface-card commerce-panel">
            <div className="surface-heading"><div><span className="eyebrow-label">PAYMENT & LEDGER</span><h2>Verified transactions</h2></div><span className="quiet-badge">APPEND-ONLY</span></div>
            <div className="commerce-kv">
              <div><small>Payment status</small><strong>{order.payment_status}</strong></div>
              <div><small>Provider</small><strong>{order.payment_provider === 'none' ? 'Not configured' : order.payment_provider}</strong></div>
              <div><small>Verified at</small><strong>{order.confirmed_at && isPaid ? new Date(order.confirmed_at).toLocaleString() : '—'}</strong></div>
            </div>
            {reviewFlags.length > 0 && <div className="commerce-kv" style={{ marginTop: 12 }}>
              {reviewFlags.map((flag) => <div key={flag.id}>
                <small>Payment review · {flag.reason.replaceAll('_', ' ')}</small>
                <strong>{flag.status.replaceAll('_', ' ')} · {formatMoney(flag.amount_minor, flag.currency ?? 'USD')}</strong>
                <span>{new Date(flag.created_at).toLocaleString()}</span>
              </div>)}
            </div>}
            <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>TYPE</th><th>AMOUNT</th><th>STATUS</th><th>REFERENCE</th></tr></thead><tbody>
              {transactions.length === 0 && <tr><td colSpan={4} className="phase4-empty">No ledger entries yet.</td></tr>}
              {transactions.map((transaction) => <tr key={transaction.id}>
                <td>{transaction.transaction_type.replaceAll('_', ' ')}</td>
                <td>{formatMoney(transaction.amount_minor, transaction.currency)}</td>
                <td><span className={`phase4-tag ${transaction.status}`}>{transaction.status}</span></td>
                <td><code>{transaction.provider_reference ?? '—'}</code></td>
              </tr>)}
            </tbody></table></div>
            <h3 style={{ marginTop: 14 }}>Payment sessions</h3>
            <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>PROVIDER</th><th>AMOUNT</th><th>STATUS</th><th>SESSION</th></tr></thead><tbody>
              {sessions.length === 0 && <tr><td colSpan={4} className="phase4-empty">No payment sessions.</td></tr>}
              {sessions.map((session) => <tr key={session.id}>
                <td>{session.provider_code} <small>{session.mode}</small></td>
                <td>{formatMoney(session.amount_minor, session.currency)}</td>
                <td><span className={`phase4-tag ${session.status}`}>{session.status}</span></td>
                <td><code>{session.provider_session_id ?? '—'}</code></td>
              </tr>)}
            </tbody></table></div>
          </section>

          <section className="surface-card commerce-panel">
            <div className="surface-heading"><div><span className="eyebrow-label">REFUNDS & ADDRESS</span><h2>Post-payment records</h2></div><Link className="text-action" href="/dashboard/refunds">All refunds ↗</Link></div>
            <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>AMOUNT</th><th>STATUS</th><th>REASON</th></tr></thead><tbody>
              {refunds.length === 0 && <tr><td colSpan={3} className="phase4-empty">No refunds for this order.</td></tr>}
              {refunds.map((refund) => <tr key={refund.id}>
                <td>{formatMoney(refund.amount_minor, refund.currency)}</td>
                <td><span className={`phase4-tag ${refund.status}`}>{refund.status}</span></td>
                <td>{refund.reason || '—'}</td>
              </tr>)}
            </tbody></table></div>
            {canManage && shippingAddress && <div className="commerce-kv" style={{ marginTop: 14 }}>
              <div><small>Shipping snapshot</small><strong>{shippingAddress.full_name}</strong></div>
              <div><small>Address</small><span>{[shippingAddress.address.line1, shippingAddress.address.line2, shippingAddress.address.city, shippingAddress.address.region, shippingAddress.address.postal_code, shippingAddress.address.country].filter(Boolean).join(', ') || '—'}</span></div>
              <div><small>Method</small><span>{shippingAddress.shipping_method_code ?? '—'}</span></div>
            </div>}
            {!canManage && <p className="commerce-help-text">Shipping address snapshots are restricted to owners and admins by row-level security.</p>}
          </section>
        </div>

        <section className="surface-card commerce-panel">
          <div className="surface-heading"><div><span className="eyebrow-label">SHIPMENTS</span><h2>Fulfilment (separate from payment)</h2></div><Link className="text-action" href="/dashboard/fulfilment">All shipments ↗</Link></div>
          <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>SHIPMENT</th><th>STATUS</th><th>TRACKING</th><th>CREATED</th></tr></thead><tbody>
            {shipments.length === 0 && <tr><td colSpan={4} className="phase4-empty">No shipments yet. {isPaid ? 'Create a partial or full shipment below.' : 'Only orders with a verified payment can be fulfilled.'}</td></tr>}
            {shipments.map((shipment) => <tr key={shipment.id}>
              <td>#{shipment.shipment_number}</td>
              <td><span className={`phase4-tag ${shipment.status === 'delivered' ? 'succeeded' : shipment.status === 'cancelled' ? 'failed' : 'pending'}`}>{shipment.status}</span></td>
              <td>{shipment.tracking_number ?? '—'} <small>{shipment.carrier ?? ''}</small></td>
              <td>{new Date(shipment.created_at).toLocaleString()}</td>
            </tr>)}
          </tbody></table></div>
          {canFulfil && <div style={{ marginTop: 16 }}>
            <h3>Create a shipment</h3>
            <FulfilmentComposer orderId={order.id} lines={fulfilmentLines} methods={fulfilmentMethods} />
          </div>}
          {isPaid && !canFulfil && <p className="phase4-note" style={{ marginTop: 12 }}>All line items are shipped, the order is cancelled, or your role cannot manage fulfilment.</p>}
        </section>
      </div>

      <section className="surface-card commerce-panel">
        <div className="surface-heading">
          <div>
            <span className="eyebrow-label">IMMUTABLE TIMELINE</span>
            <h2>Order status history</h2>
          </div>
          <span className="quiet-badge">IDEMPOTENCY: {order.idempotency_key.slice(0, 18)}…</span>
        </div>
        <ul className="commerce-timeline">
          {history.map((event) => (
            <li key={event.id}>
              <span className={`store-status ${event.to_status}`}><i />{event.to_status}</span>
              <div>
                <strong>{event.from_status ? `${event.from_status} → ${event.to_status}` : `Created as ${event.to_status}`}</strong>
                {event.note && <small>{event.note}</small>}
              </div>
              <time dateTime={event.created_at}>{new Date(event.created_at).toLocaleString()}</time>
            </li>
          ))}
        </ul>
      </section>
    </DashboardShell>
  );
}
