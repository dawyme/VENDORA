export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../DashboardShell';
import { saveCustomerAction } from '../commerce-actions';
import { escapeIlike, safePage } from '@/lib/commerce/format';

type CustomerRow = {
  id: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  status: 'active' | 'archived';
  created_at: string;
  updated_at: string;
};

type Search = { q?: string; status?: string; page?: string; message?: string; saved?: string };
const PAGE_SIZE = 20;

export default async function CustomersPage({ searchParams }: { searchParams: Promise<Search> }) {
  const [{ client, organizationName, user, role }, params] = await Promise.all([requireMerchant(), searchParams]);
  const canManage = role === 'owner' || role === 'admin';

  // Enforce strict owner/admin boundary BEFORE querying any customer PII.
  // PostgreSQL RLS independently denies staff reads on public.customers.
  if (!canManage) {
    return (
      <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="Customers">
        <section className="page-intro">
          <div>
            <span className="eyebrow-label">PRIVACY BOUNDARY <i /></span>
            <h1>Customers are <em>restricted.</em></h1>
            <p>Customer email addresses, phone numbers, shipping addresses, and private notes are accessible only to workspace owners and admins.</p>
          </div>
        </section>
        <section className="surface-card commerce-empty">
          <span>◈</span>
          <h3>Owner or admin permission required.</h3>
          <p>This restriction is enforced by PostgreSQL row-level security as well as the application layer.</p>
          <Link className="button-secondary" href="/dashboard">Return to overview ↗</Link>
        </section>
      </DashboardShell>
    );
  }

  const q = (params.q ?? '').trim().slice(0, 100);
  const status = ['active', 'archived'].includes(params.status ?? '') ? params.status! : '';
  const page = safePage(params.page);

  let query = client
    .from('customers')
    .select('id, full_name, email, phone, status, created_at, updated_at', { count: 'exact' })
    .order('created_at', { ascending: false });

  if (q) {
    const safe = escapeIlike(q);
    query = query.or(`full_name.ilike.%${safe}%,email.ilike.%${safe}%,phone.ilike.%${safe}%`);
  }
  if (status) query = query.eq('status', status);

  const { data, count, error } = await query.range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1);
  if (error) throw new Error('Unable to load customer records.');

  const customers = (data ?? []) as CustomerRow[];
  const customerIds = customers.map((c) => c.id);
  const { data: orderLinks } = customerIds.length
    ? await client.from('order_customer_snapshots').select('customer_id').in('customer_id', customerIds)
    : { data: [] };

  const orderCounts = new Map<string, number>();
  for (const row of orderLinks ?? []) {
    if (!row.customer_id) continue;
    orderCounts.set(row.customer_id, (orderCounts.get(row.customer_id) ?? 0) + 1);
  }

  const totalCount = count ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
  const hrefFor = (nextPage: number) => {
    const sp = new URLSearchParams();
    if (q) sp.set('q', q);
    if (status) sp.set('status', status);
    sp.set('page', String(nextPage));
    return `/dashboard/customers?${sp.toString()}`;
  };

  return (
    <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="Customers">
      <section className="page-intro">
        <div>
          <span className="eyebrow-label">OWNER &amp; ADMIN ONLY <i /></span>
          <h1>Your <em>customers.</em></h1>
          <p>Minimal organization-scoped contact records with privacy protections. Staff accounts cannot read customer PII.</p>
        </div>
        <div className="intro-actions">
          <span className="store-count-pill"><b>{totalCount}</b> record{totalCount === 1 ? '' : 's'}</span>
          <a className="button-primary" href="#new-customer">Add customer <span>＋</span></a>
        </div>
      </section>

      {params.message && <div className="status-toast" role="status"><span>!</span>{params.message}</div>}
      {params.saved && <div className="status-toast success-toast" role="status"><span>✓</span>{params.saved}</div>}

      <section className="surface-card commerce-panel">
        <form className="commerce-filter-bar" method="get">
          <label>
            Search
            <input name="q" type="search" maxLength={100} defaultValue={q} placeholder="Name, email, or phone…" />
          </label>
          <label>
            Status
            <select name="status" defaultValue={status}>
              <option value="">All customers</option>
              <option value="active">Active</option>
              <option value="archived">Archived</option>
            </select>
          </label>
          <button type="submit" className="button-secondary">Filter</button>
        </form>

        {customers.length ? (
          <div className="commerce-table-wrap">
            <table className="commerce-table">
              <thead>
                <tr>
                  <th>CUSTOMER</th>
                  <th>EMAIL</th>
                  <th>PHONE</th>
                  <th>ORDERS</th>
                  <th>STATUS</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {customers.map((customer) => (
                  <tr key={customer.id}>
                    <td>
                      <Link href={`/dashboard/customers/${customer.id}`}>
                        <strong>{customer.full_name}</strong>
                      </Link>
                      <small>Added {new Date(customer.created_at).toLocaleDateString()}</small>
                    </td>
                    <td>{customer.email ?? '—'}</td>
                    <td>{customer.phone ?? '—'}</td>
                    <td>{orderCounts.get(customer.id) ?? 0}</td>
                    <td><span className={`store-status ${customer.status}`}><i />{customer.status}</span></td>
                    <td><Link className="text-action" href={`/dashboard/customers/${customer.id}`}>Details ↗</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="commerce-empty">
            <span>♧</span>
            <h3>{q || status ? 'No customers match these filters.' : 'No customers recorded yet.'}</h3>
            <p>Add only the contact details needed to manage orders. Unnecessary personal information is never requested.</p>
          </div>
        )}

        {totalCount > 0 && (
          <nav className="commerce-pagination" aria-label="Customer pages">
            <span>Page {page} of {totalPages} · {totalCount} customers</span>
            <div>
              {page > 1 && <Link className="button-secondary" href={hrefFor(page - 1)}>← Previous</Link>}
              {page < totalPages && <Link className="button-secondary" href={hrefFor(page + 1)}>Next →</Link>}
            </div>
          </nav>
        )}
      </section>

      <section id="new-customer" className="surface-card commerce-panel">
        <div className="surface-heading">
          <div>
            <span className="eyebrow-label">NEW RECORD</span>
            <h2>Add customer</h2>
          </div>
          <span className="quiet-badge">DATA MINIMIZED</span>
        </div>
        <form action={saveCustomerAction} className="field-grid two-col">
          <label>
            Full name
            <input name="full_name" required maxLength={120} placeholder="Jordan Lee" />
          </label>
          <label>
            Email <span className="field-aside">Optional, unique per org</span>
            <input name="email" type="email" maxLength={254} placeholder="jordan@example.com" />
          </label>
          <label>
            Phone <span className="field-aside">Optional</span>
            <input name="phone" type="tel" maxLength={32} placeholder="+1 868 555 0142" />
          </label>
          <label>
            Address line 1 <span className="field-aside">Optional</span>
            <input name="address_line1" maxLength={160} placeholder="12 Independence Sq" />
          </label>
          <label>
            Address line 2 <span className="field-aside">Optional</span>
            <input name="address_line2" maxLength={160} />
          </label>
          <label>
            City
            <input name="address_city" maxLength={160} placeholder="Port of Spain" />
          </label>
          <label>
            Region / parish
            <input name="address_region" maxLength={160} />
          </label>
          <label>
            Postal code
            <input name="address_postal_code" maxLength={160} />
          </label>
          <label>
            Country
            <input name="address_country" maxLength={160} placeholder="TT" />
          </label>
          <label className="field-wide">
            Private notes <span className="field-aside">Owner/admin only · max 1,000 chars</span>
            <textarea name="notes" rows={2} maxLength={1000} placeholder="Delivery preference or contact note" />
          </label>
          <div className="field-wide">
            <button type="submit" className="button-primary">Save customer <span>↗</span></button>
          </div>
        </form>
      </section>
    </DashboardShell>
  );
}
