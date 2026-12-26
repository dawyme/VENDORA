export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../DashboardShell';
import { formatMoney } from '@/lib/commerce/format';
import { IdempotencyKeyInput } from '../IdempotencyKeyInput';
import { createRefundAction, setRefundStatusAction } from '../phase4-actions';

type Refund = {
  id: string;
  order_id: string;
  amount_minor: number;
  currency: string;
  reason: string;
  status: string;
  provider_code: string | null;
  provider_refund_id: string | null;
  created_at: string;
  updated_at: string;
};
type RefundEvent = {
  id: string;
  refund_id: string;
  from_status: string | null;
  to_status: string;
  note: string;
  created_at: string;
};
type PaidOrder = { id: string; order_number: string; total_minor: number; currency: string; payment_status: string };
type PaymentReviewFlag = { order_id: string; payment_transaction_id: string | null; status: string };

export default async function RefundsPage({ searchParams }: { searchParams: Promise<{ message?: string; saved?: string }> }) {
  const [{ client, organizationId, organizationName, user, role }, query] = await Promise.all([requireMerchant(), searchParams]);
  const canManage = role === 'owner' || role === 'admin';

  const [refundsResult, eventsResult, ordersResult, reviewFlagsResult] = await Promise.all([
    client.from('refunds').select('id,order_id,amount_minor,currency,reason,status,provider_code,provider_refund_id,created_at,updated_at').order('created_at', { ascending: false }).limit(50),
    client.from('refund_events').select('id,refund_id,from_status,to_status,note,created_at').order('created_at', { ascending: false }).limit(50),
    client.from('orders').select('id,order_number,total_minor,currency,payment_status').in('payment_status', ['paid', 'partially_refunded', 'pending_verification']).order('created_at', { ascending: false }).limit(100),
    client.from('payment_review_flags').select('order_id,payment_transaction_id,status').eq('organization_id', organizationId).eq('status', 'pending'),
  ]);
  if (refundsResult.error || eventsResult.error || ordersResult.error || reviewFlagsResult.error) throw new Error('Unable to load refund records.');

  const refunds = (refundsResult.data ?? []) as Refund[];
  const events = (eventsResult.data ?? []) as RefundEvent[];
  const reviewFlags = (reviewFlagsResult.data ?? []) as PaymentReviewFlag[];
  const capturedReviewOrderIds = new Set(reviewFlags.filter((flag) => flag.payment_transaction_id).map((flag) => flag.order_id));
  const orders = ((ordersResult.data ?? []) as PaidOrder[]).filter((order) =>
    ['paid', 'partially_refunded'].includes(order.payment_status) || capturedReviewOrderIds.has(order.id),
  );

  return (
    <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="Refunds">
      <section className="page-intro">
        <div>
          <span className="eyebrow-label">REFUNDS & CANCELLATIONS <i /></span>
          <h1>Refunds, <em>controlled.</em></h1>
          <p>Full and partial refunds, duplicate protection, refund history and inventory restoration after a full refund.</p>
        </div>
        <div className="intro-actions"><Link className="button-secondary" href="/dashboard/payments">Payments ↗</Link></div>
      </section>
      {query.message && <div className="status-toast" role="status"><span>!</span>{query.message}</div>}
      {query.saved && <div className="status-toast success-toast" role="status"><span>✓</span>{query.saved}</div>}

      <section className="phase4-grid">
        <article className="phase4-metric"><small>Refunds</small><strong>{refunds.length}</strong><span>latest 50 records</span></article>
        <article className="phase4-metric"><small>Pending</small><strong>{refunds.filter((r) => r.status === 'pending').length}</strong><span>awaiting provider confirmation</span></article>
        <article className="phase4-metric"><small>Succeeded</small><strong>{refunds.filter((r) => r.status === 'succeeded').length}</strong><span>verified by webhook</span></article>
        <article className="phase4-metric"><small>Cancelled / failed</small><strong>{refunds.filter((r) => ['cancelled', 'failed'].includes(r.status)).length}</strong><span>audited status changes</span></article>
      </section>

      {canManage && <section className="surface-card commerce-panel">
        <div className="surface-heading"><div><span className="eyebrow-label">NEW REFUND</span><h2>Refund a verified payment</h2></div><span className="quiet-badge">OWNER / ADMIN</span></div>
        <p className="phase4-note">Only captured orders can be refunded. Pending and succeeded refunds are reserved against the remaining balance, so repeated submissions cannot over-refund. A refund becomes succeeded only after a signed provider webhook.</p>
        {capturedReviewOrderIds.size > 0 && <p className="phase4-note">Captured late payments flagged for review are included below. Their orders remain pending verification until the merchant resolves the review.</p>}
        {orders.length === 0 ? <p className="phase4-empty">There are no paid orders available for refund.</p> : (
          <form action={createRefundAction} className="phase4-form-grid">
            <label className="phase4-wide">Order
              <select name="order_id" required>{orders.map((order) => (
                <option value={order.id} key={order.id}>{order.order_number} · {formatMoney(order.total_minor, order.currency)} · {order.payment_status}</option>
              ))}</select>
            </label>
            <label>Amount (currency units)<input name="amount" inputMode="decimal" placeholder="10.00" required /></label>
            <label className="phase4-wide">Reason<input name="reason" maxLength={500} placeholder="Customer returned an item" /></label>
            <IdempotencyKeyInput prefix="refund" />
            <button className="button-primary" type="submit">Submit refund ↗</button>
          </form>
        )}
      </section>}

      <section className="surface-card commerce-panel" style={{ marginTop: 16 }}>
        <div className="surface-heading"><div><span className="eyebrow-label">REFUND RECORDS</span><h2>History</h2></div></div>
        <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>ORDER</th><th>AMOUNT</th><th>STATUS</th><th>PROVIDER REFERENCE</th><th>REASON</th><th>CREATED</th><th>ACTION</th></tr></thead><tbody>
          {refunds.length === 0 && <tr><td colSpan={7} className="phase4-empty">No refunds have been requested.</td></tr>}
          {refunds.map((refund) => <tr key={refund.id}>
            <td><Link href={`/dashboard/orders/${refund.order_id}`}>{refund.order_id.slice(0, 8)}… ↗</Link></td>
            <td>{formatMoney(refund.amount_minor, refund.currency)}</td>
            <td><span className={`phase4-tag ${refund.status}`}>{refund.status}</span></td>
            <td><code>{refund.provider_refund_id ?? '—'}</code></td>
            <td>{refund.reason || '—'}</td>
            <td>{new Date(refund.created_at).toLocaleString()}</td>
            <td>{canManage && refund.status === 'pending' ? (
              <form action={setRefundStatusAction} className="phase4-inline-form">
                <input type="hidden" name="refund_id" value={refund.id} />
                <input type="hidden" name="to_status" value="cancelled" />
                <input name="note" maxLength={300} placeholder="Cancel reason" />
                <button className="button-outline-danger" type="submit">Cancel request</button>
              </form>
            ) : '—'}</td>
          </tr>)}
        </tbody></table></div>
      </section>

      <section className="surface-card commerce-panel" style={{ marginTop: 16 }}>
        <div className="surface-heading"><div><span className="eyebrow-label">AUDIT HISTORY</span><h2>Refund events</h2></div><span className="quiet-badge">APPEND-ONLY</span></div>
        <ul className="commerce-timeline">
          {events.length === 0 && <li><div><strong>No refund events recorded.</strong></div></li>}
          {events.map((event) => <li key={event.id}>
            <span className={`phase4-tag ${event.to_status}`}>{event.to_status}</span>
            <div><strong>{event.from_status ? `${event.from_status} → ${event.to_status}` : `Created as ${event.to_status}`}</strong>{event.note && <small>{event.note}</small>}</div>
            <time dateTime={event.created_at}>{new Date(event.created_at).toLocaleString()}</time>
          </li>)}
        </ul>
      </section>
    </DashboardShell>
  );
}
