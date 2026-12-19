export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../DashboardShell';
import { updateFulfilmentStatusAction, updateFulfilmentTrackingAction } from '../phase4-actions';

type Fulfilment = {
  id: string;
  order_id: string;
  shipment_number: number;
  status: string;
  carrier: string | null;
  tracking_number: string | null;
  tracking_url: string | null;
  note: string;
  created_at: string;
  updated_at: string;
};
type FulfilmentEvent = {
  id: string;
  fulfilment_id: string;
  event_type: string;
  from_status: string | null;
  to_status: string | null;
  note: string;
  created_at: string;
};

const NEXT_STATES: Record<string, string[]> = {
  pending: ['packed', 'cancelled'],
  packed: ['shipped', 'cancelled'],
  shipped: ['in_transit'],
  in_transit: ['delivered'],
  delivered: [],
  cancelled: [],
};

export default async function FulfilmentPage({ searchParams }: { searchParams: Promise<{ message?: string; saved?: string }> }) {
  const [{ client, organizationName, user, role }, query] = await Promise.all([requireMerchant(), searchParams]);
  const canManage = role === 'owner' || role === 'admin';

  const [shipmentsResult, eventsResult] = await Promise.all([
    client.from('fulfilments').select('id,order_id,shipment_number,status,carrier,tracking_number,tracking_url,note,created_at,updated_at').order('created_at', { ascending: false }).limit(50),
    client.from('fulfilment_events').select('id,fulfilment_id,event_type,from_status,to_status,note,created_at').order('created_at', { ascending: false }).limit(50),
  ]);
  if (shipmentsResult.error || eventsResult.error) throw new Error('Unable to load fulfilment records.');

  const shipments = (shipmentsResult.data ?? []) as Fulfilment[];
  const events = (eventsResult.data ?? []) as FulfilmentEvent[];

  return (
    <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="Fulfilment">
      <section className="page-intro">
        <div>
          <span className="eyebrow-label">SHIPMENTS & PARTIAL FULFILMENT <i /></span>
          <h1>Fulfilment, <em>tracked.</em></h1>
          <p>Independent shipment states, partial shipments, tracking updates and append-only fulfilment history.</p>
        </div>
        <div className="intro-actions"><Link className="button-secondary" href="/dashboard/orders">Create a shipment from an order ↗</Link></div>
      </section>
      {query.message && <div className="status-toast" role="status"><span>!</span>{query.message}</div>}
      {query.saved && <div className="status-toast success-toast" role="status"><span>✓</span>{query.saved}</div>}

      <section className="phase4-grid">
        <article className="phase4-metric"><small>Shipments</small><strong>{shipments.length}</strong><span>latest 50 records</span></article>
        <article className="phase4-metric"><small>In transit</small><strong>{shipments.filter((s) => ['shipped', 'in_transit'].includes(s.status)).length}</strong><span>handed to carrier</span></article>
        <article className="phase4-metric"><small>Delivered</small><strong>{shipments.filter((s) => s.status === 'delivered').length}</strong><span>completed shipments</span></article>
        <article className="phase4-metric"><small>Pending</small><strong>{shipments.filter((s) => ['pending', 'packed'].includes(s.status)).length}</strong><span>awaiting dispatch</span></article>
      </section>

      <section className="surface-card commerce-panel">
        <div className="surface-heading"><div><span className="eyebrow-label">SHIPMENT RECORDS</span><h2>All shipments</h2></div><span className="quiet-badge">PAYMENT STATE IS SEPARATE</span></div>
        <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>SHIPMENT</th><th>ORDER</th><th>STATUS</th><th>TRACKING</th><th>ACTIONS</th></tr></thead><tbody>
          {shipments.length === 0 && <tr><td colSpan={5} className="phase4-empty">No shipments yet. Open a paid order to create its first shipment.</td></tr>}
          {shipments.map((shipment) => <tr key={shipment.id}>
            <td><strong>#{shipment.shipment_number}</strong><small>{new Date(shipment.created_at).toLocaleString()}</small></td>
            <td><Link href={`/dashboard/orders/${shipment.order_id}`}>{shipment.order_id.slice(0, 8)}… ↗</Link></td>
            <td><span className={`phase4-tag ${shipment.status === 'delivered' ? 'succeeded' : shipment.status === 'cancelled' ? 'failed' : 'pending'}`}>{shipment.status}</span></td>
            <td><strong>{shipment.tracking_number ?? '—'}</strong><small>{shipment.carrier ?? 'No carrier'}</small></td>
            <td>
              {canManage && <div className="phase4-stack">
                <div className="phase4-inline-form">
                  {(NEXT_STATES[shipment.status] ?? []).map((next) => (
                    <form action={updateFulfilmentStatusAction} key={next}>
                      <input type="hidden" name="fulfilment_id" value={shipment.id} />
                      <input type="hidden" name="to_status" value={next} />
                      <button className={next === 'cancelled' ? 'button-outline-danger' : 'button-secondary'} type="submit">{next.replaceAll('_', ' ')}</button>
                    </form>
                  ))}
                </div>
                {shipment.status !== 'delivered' && shipment.status !== 'cancelled' && (
                  <form action={updateFulfilmentTrackingAction} className="phase4-inline-form">
                    <input type="hidden" name="fulfilment_id" value={shipment.id} />
                    <input name="carrier" placeholder="Carrier" maxLength={80} defaultValue={shipment.carrier ?? ''} />
                    <input name="tracking_number" placeholder="Tracking number" maxLength={120} defaultValue={shipment.tracking_number ?? ''} />
                    <input name="tracking_url" placeholder="https://tracking…" maxLength={500} defaultValue={shipment.tracking_url ?? ''} />
                    <button className="button-secondary" type="submit">Save tracking</button>
                  </form>
                )}
              </div>}
            </td>
          </tr>)}
        </tbody></table></div>
      </section>

      <section className="surface-card commerce-panel" style={{ marginTop: 16 }}>
        <div className="surface-heading"><div><span className="eyebrow-label">FULFILMENT HISTORY</span><h2>Recent events</h2></div><span className="quiet-badge">APPEND-ONLY</span></div>
        <ul className="commerce-timeline">
          {events.length === 0 && <li><div><strong>No fulfilment events recorded.</strong></div></li>}
          {events.map((event) => <li key={event.id}>
            <span className={`phase4-tag ${event.to_status ?? 'pending'}`}>{event.event_type.replaceAll('_', ' ')}</span>
            <div><strong>{event.from_status && event.to_status ? `${event.from_status} → ${event.to_status}` : event.to_status ?? event.event_type}</strong>{event.note && <small>{event.note}</small>}</div>
            <time dateTime={event.created_at}>{new Date(event.created_at).toLocaleString()}</time>
          </li>)}
        </ul>
      </section>
    </DashboardShell>
  );
}
