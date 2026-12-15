export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../../DashboardShell';
import { saveCustomerAction, setCustomerStatusAction } from '../../commerce-actions';
import { formatMoney, isUuid } from '@/lib/commerce/format';

type Customer = {
  id: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  shipping_address: Record<string, string>;
  notes: string;
  status: 'active' | 'archived';
  created_at: string;
  updated_at: string;
};

type LinkedOrder = {
  id: string;
  order_number: string;
  status: string;
  payment_status: string;
  total_minor: number;
  currency: string;
  item_count: number;
  created_at: string;
};

export default async function CustomerDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ message?: string; saved?: string }>;
}) {
  const [{ id }, query, merchant] = await Promise.all([params, searchParams, requireMerchant()]);
  if (!isUuid(id)) notFound();
  const canManage = merchant.role === 'owner' || merchant.role === 'admin';

  if (!canManage) {
    return (
      <DashboardShell organizationName={merchant.organizationName} userEmail={merchant.user.email ?? undefined} pageTitle="Customer restricted">
        <div className="permission-note">Customer details and PII are restricted to workspace owners and admins.</div>
        <Link className="inline-action" href="/dashboard/orders">← Back to orders</Link>
      </DashboardShell>
    );
  }

  const [customerResult, snapshotResult] = await Promise.all([
    merchant.client
      .from('customers')
      .select('id,full_name,email,phone,shipping_address,notes,status,created_at,updated_at')
      .eq('id', id)
      .eq('organization_id', merchant.organizationId)
      .maybeSingle(),
    merchant.client
      .from('order_customer_snapshots')
      .select('order_id')
      .eq('customer_id', id)
      .eq('organization_id', merchant.organizationId)
      .order('created_at', { ascending: false })
      .limit(100),
  ]);

  if (customerResult.error || snapshotResult.error) throw new Error('Unable to load customer.');
  const customer = customerResult.data as Customer | null;
  if (!customer) notFound();

  const orderIds = (snapshotResult.data ?? []).map((row) => row.order_id);
  const { data: ordersData } = orderIds.length
    ? await merchant.client
        .from('orders')
        .select('id,order_number,status,payment_status,total_minor,currency,item_count,created_at')
        .in('id', orderIds)
        .order('created_at', { ascending: false })
    : { data: [] };

  const orders = (ordersData ?? []) as LinkedOrder[];
  const address = customer.shipping_address ?? {};

  return (
    <DashboardShell organizationName={merchant.organizationName} userEmail={merchant.user.email ?? undefined} pageTitle={customer.full_name}>
      <div className="builder-breadcrumbs">
        <Link href="/dashboard/customers">Customers</Link>
        <span>/</span>
        <strong>{customer.full_name}</strong>
        <span className={`store-status ${customer.status}`}><i />{customer.status}</span>
      </div>

      {query.message && <div className="status-toast" role="status"><span>!</span>{query.message}</div>}
      {query.saved && <div className="status-toast success-toast" role="status"><span>✓</span>{query.saved}</div>}

      <section className="page-intro">
        <div>
          <span className="eyebrow-label">CUSTOMER PROFILE · OWNER/ADMIN ONLY <i /></span>
          <h1>{customer.full_name}</h1>
          <p>{customer.email ?? 'No email recorded'} · {customer.phone ?? 'No phone recorded'}</p>
        </div>
        <div className="intro-actions">
          <form action={setCustomerStatusAction}>
            <input type="hidden" name="customer_id" value={customer.id} />
            <input type="hidden" name="status" value={customer.status === 'active' ? 'archived' : 'active'} />
            <button type="submit" className={customer.status === 'active' ? 'button-outline-danger' : 'button-secondary'}>
              {customer.status === 'active' ? 'Archive customer' : 'Restore customer'}
            </button>
          </form>
        </div>
      </section>

      <form action={saveCustomerAction} className="store-form commerce-form">
        <input type="hidden" name="customer_id" value={customer.id} />
        <div className="editor-section">
          <div className="editor-section-heading">
            <span className="section-index">01</span>
            <div>
              <h3>Contact details</h3>
              <p>Past orders keep their own immutable snapshot even if you update this customer profile.</p>
            </div>
          </div>
          <div className="field-grid two-col">
            <label>
              Full name
              <input name="full_name" required maxLength={120} defaultValue={customer.full_name} />
            </label>
            <label>
              Email
              <input name="email" type="email" maxLength={254} defaultValue={customer.email ?? ''} />
            </label>
            <label>
              Phone
              <input name="phone" type="tel" maxLength={32} defaultValue={customer.phone ?? ''} />
            </label>
            <label>
              Address line 1
              <input name="address_line1" maxLength={160} defaultValue={address.line1 ?? ''} />
            </label>
            <label>
              Address line 2
              <input name="address_line2" maxLength={160} defaultValue={address.line2 ?? ''} />
            </label>
            <label>
              City
              <input name="address_city" maxLength={160} defaultValue={address.city ?? ''} />
            </label>
            <label>
              Region / parish
              <input name="address_region" maxLength={160} defaultValue={address.region ?? ''} />
            </label>
            <label>
              Postal code
              <input name="address_postal_code" maxLength={160} defaultValue={address.postal_code ?? ''} />
            </label>
            <label>
              Country
              <input name="address_country" maxLength={160} defaultValue={address.country ?? ''} />
            </label>
            <label className="field-wide">
              Private notes <span className="field-aside">Owner/admin only</span>
              <textarea name="notes" rows={3} maxLength={1000} defaultValue={customer.notes} />
            </label>
          </div>
        </div>
        <div className="editor-savebar">
          <div><span className="draft-state-dot" /><span>Updated {new Date(customer.updated_at).toLocaleString()}</span></div>
          <button type="submit" className="button-primary">Save changes <span>↗</span></button>
        </div>
      </form>

      <section className="surface-card commerce-panel">
        <div className="surface-heading">
          <div>
            <span className="eyebrow-label">RELATIONSHIP HISTORY</span>
            <h2>Orders ({orders.length})</h2>
          </div>
          {customer.status === 'active' && <Link className="button-secondary" href="/dashboard/orders/new">Create order ↗</Link>}
        </div>
        {orders.length ? (
          <div className="commerce-table-wrap">
            <table className="commerce-table">
              <thead>
                <tr>
                  <th>ORDER</th>
                  <th>DATE</th>
                  <th>ITEMS</th>
                  <th>TOTAL</th>
                  <th>STATUS</th>
                  <th>PAYMENT</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((order) => (
                  <tr key={order.id}>
                    <td><Link className="text-action" href={`/dashboard/orders/${order.id}`}><strong>{order.order_number}</strong> ↗</Link></td>
                    <td>{new Date(order.created_at).toLocaleDateString()}</td>
                    <td>{order.item_count}</td>
                    <td>{formatMoney(order.total_minor, order.currency)}</td>
                    <td><span className={`store-status ${order.status}`}><i />{order.status}</span></td>
                    <td><span className="commerce-pill unpaid">{order.payment_status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="commerce-empty-inline">No orders linked to this customer yet.</div>
        )}
      </section>
    </DashboardShell>
  );
}
