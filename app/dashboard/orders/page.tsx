export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../DashboardShell';
import { escapeIlike, formatMoney, isUuid, safePage } from '@/lib/commerce/format';
import { isMissingRpc } from '@/lib/plan-availability.mjs';

type OrderRow = {
  id: string;
  store_id: string;
  order_number: string;
  status: string;
  payment_status: string;
  currency: string;
  total_minor: number;
  item_count: number;
  inventory_reserved: boolean;
  created_at: string;
};

type Search = { q?: string; status?: string; store?: string; page?: string; message?: string };
const PAGE_SIZE = 20;

export default async function OrdersPage({ searchParams }: { searchParams: Promise<Search> }) {
  const [{ client, organizationId, organizationName, user, role }, params] = await Promise.all([requireMerchant(), searchParams]);
  const q = (params.q ?? '').trim().slice(0, 64);
  const status = ['draft', 'pending', 'confirmed', 'fulfilled', 'cancelled'].includes(params.status ?? '') ? params.status! : '';
  const storeFilter = isUuid(params.store) ? params.store : '';
  const page = safePage(params.page);
  const canManage = role === 'owner' || role === 'admin';

  let query = client
    .from('orders')
    .select('id, store_id, order_number, status, payment_status, currency, total_minor, item_count, inventory_reserved, created_at', { count: 'exact' })
    .order('created_at', { ascending: false });

  if (q) query = query.ilike('order_number', `%${escapeIlike(q)}%`);
  if (status) query = query.eq('status', status);
  if (storeFilter) query = query.eq('store_id', storeFilter);

  const [ordersResult, storesResult, planResult] = await Promise.all([
    query.range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1),
    client.from('stores').select('id, name').order('created_at', { ascending: false }),
    client.rpc('merchant_plan_summary'),
  ]);

  if (ordersResult.error || storesResult.error) throw new Error('Unable to load orders.');
  const planMissing = Boolean(planResult.error && isMissingRpc(planResult.error, 'merchant_plan_summary'));
  if (planResult.error && !planMissing) throw new Error('Unable to load plan summary.');

  const orders = (ordersResult.data ?? []) as OrderRow[];
  const storeMap = new Map((storesResult.data ?? []).map((s) => [s.id, s.name]));

  // Only owners/admins query segregated customer snapshots (staff RLS returns zero rows anyway).
  const customerNames = new Map<string, string>();
  if (canManage && orders.length) {
    const { data: snapshots } = await client
      .from('order_customer_snapshots')
      .select('order_id, full_name_snapshot')
      .eq('organization_id', organizationId)
      .in('order_id', orders.map((o) => o.id));
    for (const row of snapshots ?? []) {
      customerNames.set(row.order_id, row.full_name_snapshot);
    }
  }

  const plan = planResult.data as { limits?: { monthly_orders?: number }; usage?: { monthly_orders?: number } } | null;
  const orderLimit = Number.isInteger(Number(plan?.limits?.monthly_orders)) ? Number(plan!.limits!.monthly_orders) : null;
  const monthlyUsed = Number(plan?.usage?.monthly_orders ?? 0);
  const limitReached = orderLimit !== null && monthlyUsed >= orderLimit;

  const totalCount = ordersResult.count ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
  const hrefFor = (nextPage: number) => {
    const sp = new URLSearchParams();
    if (q) sp.set('q', q);
    if (status) sp.set('status', status);
    if (storeFilter) sp.set('store', storeFilter);
    sp.set('page', String(nextPage));
    return `/dashboard/orders?${sp.toString()}`;
  };

  return (
    <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="Orders">
      <section className="page-intro">
        <div>
          <span className="eyebrow-label">ORDER RECORDS · PHASE 4 COMMERCE <i /></span>
          <h1>Orders, <em>honestly tracked.</em></h1>
          <p>Unique order numbers, immutable snapshots, idempotency protection, verified provider payments, refunds and independent shipment tracking.</p>
        </div>
        <div className="intro-actions">
          {orderLimit !== null && (
            <span className="store-count-pill"><b>{monthlyUsed} / {orderLimit}</b> this month</span>
          )}
          {canManage ? (
            limitReached ? (
              <Link className="button-secondary" href="/dashboard/plan">Monthly limit reached ↗</Link>
            ) : (
              <Link className="button-primary" href="/dashboard/orders/new">Create unpaid order <span>＋</span></Link>
            )
          ) : (
            <span className="quiet-badge">READ-ONLY · NO CUSTOMER PII</span>
          )}
        </div>
      </section>

      {params.message && <div className="status-toast" role="status"><span>!</span>{params.message}</div>}

      <div className="domain-honesty-banner">
        <span>◈</span>
        <div>
          <strong>Only verified provider webhooks can mark an order paid.</strong>
          <p>Customer checkout creates an unpaid order, and a signed provider confirmation records an immutable transaction. Payouts, marketplace commissions and live supplier fulfilment remain future roadmap work.</p>
        </div>
      </div>

      <section className="surface-card commerce-panel">
        <form className="commerce-filter-bar" method="get">
          <label>
            Order number
            <input name="q" type="search" maxLength={64} defaultValue={q} placeholder="VND-000001" />
          </label>
          <label>
            Status
            <select name="status" defaultValue={status}>
              <option value="">All statuses</option>
              <option value="draft">Draft</option>
              <option value="pending">Pending</option>
              <option value="confirmed">Confirmed</option>
              <option value="fulfilled">Fulfilled</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </label>
          <label>
            Store
            <select name="store" defaultValue={storeFilter}>
              <option value="">All stores</option>
              {(storesResult.data ?? []).map((store) => (
                <option key={store.id} value={store.id}>{store.name}</option>
              ))}
            </select>
          </label>
          <button type="submit" className="button-secondary">Filter</button>
        </form>

        {orders.length ? (
          <div className="commerce-table-wrap">
            <table className="commerce-table">
              <thead>
                <tr>
                  <th>ORDER</th>
                  <th>STORE</th>
                  {canManage && <th>CUSTOMER</th>}
                  <th>ITEMS</th>
                  <th>TOTAL</th>
                  <th>STATUS</th>
                  <th>PAYMENT</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {orders.map((order) => (
                  <tr key={order.id}>
                    <td>
                      <Link href={`/dashboard/orders/${order.id}`}><strong>{order.order_number}</strong></Link>
                      <small>{new Date(order.created_at).toLocaleString()}</small>
                    </td>
                    <td>{storeMap.get(order.store_id) ?? 'Unknown store'}</td>
                    {canManage && <td>{customerNames.get(order.id) ?? 'Unassigned customer'}</td>}
                    <td>{order.item_count}{order.inventory_reserved ? ' · reserved' : ''}</td>
                    <td><strong>{formatMoney(order.total_minor, order.currency)}</strong></td>
                    <td><span className={`store-status ${order.status}`}><i />{order.status}</span></td>
                    <td><span className={`phase4-tag ${order.payment_status === 'paid' ? 'succeeded' : order.payment_status === 'failed' ? 'failed' : 'pending'}`}>{order.payment_status}</span></td>
                    <td><Link className="text-action" href={`/dashboard/orders/${order.id}`}>Details ↗</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="commerce-empty">
            <span>▤</span>
            <h3>{q || status || storeFilter ? 'No orders match these filters.' : 'No orders yet.'}</h3>
            <p>Orders created manually or during future checkout phases will appear here with immutable snapshots.</p>
            {canManage && !q && !status && !storeFilter && (
              <Link className="button-primary" href="/dashboard/orders/new">Create unpaid order <span>↗</span></Link>
            )}
          </div>
        )}

        {totalCount > 0 && (
          <nav className="commerce-pagination" aria-label="Order pages">
            <span>Page {page} of {totalPages} · {totalCount} orders</span>
            <div>
              {page > 1 && <Link className="button-secondary" href={hrefFor(page - 1)}>← Previous</Link>}
              {page < totalPages && <Link className="button-secondary" href={hrefFor(page + 1)}>Next →</Link>}
            </div>
          </nav>
        )}
      </section>
    </DashboardShell>
  );
}
