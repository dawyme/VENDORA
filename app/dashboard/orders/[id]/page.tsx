export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../../DashboardShell';
import { transitionOrderStatusAction } from '../../commerce-actions';
import { formatMoney, isUuid, ORDER_TRANSITIONS, type OrderStatus } from '@/lib/commerce/format';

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

  const [orderResult, itemsResult, historyResult, snapshotResult] = await Promise.all([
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
  ]);

  if (orderResult.error || itemsResult.error || historyResult.error || snapshotResult.error) {
    throw new Error('Unable to load order.');
  }
  const order = orderResult.data as OrderRecord | null;
  if (!order) notFound();

  const items = (itemsResult.data ?? []) as OrderItem[];
  const history = (historyResult.data ?? []) as StatusEvent[];
  const snapshot = snapshotResult.data as CustomerSnapshot | null;
  const nextTransitions = ORDER_TRANSITIONS[order.status] ?? [];
  const address = snapshot?.shipping_address_snapshot ?? {};
  const formattedAddress = [address.line1, address.line2, address.city, address.region, address.postal_code, address.country].filter(Boolean).join(', ');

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
          <span className="commerce-pill unpaid">PAYMENT: {order.payment_status.toUpperCase()} (NOT CONFIGURED)</span>
        </div>
      </section>

      <div className="domain-honesty-banner">
        <span>◈</span>
        <div>
          <strong>No payment has been completed or verified for this order.</strong>
          <p>Phase 3 records orders and stock reservations only. Provider payments, refunds, payouts, and supplier fulfilment remain disabled.</p>
        </div>
      </div>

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
            <div className="total-row"><dt>Total (unpaid)</dt><dd>{formatMoney(order.total_minor, order.currency)}</dd></div>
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
