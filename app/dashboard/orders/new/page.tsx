export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../../DashboardShell';
import { OrderComposer, type OrderVariantOption } from '../OrderComposer';

export default async function NewOrderPage({ searchParams }: { searchParams: Promise<{ message?: string }> }) {
  const [{ client, organizationId, organizationName, user, role }, query] = await Promise.all([requireMerchant(), searchParams]);

  if (role !== 'owner' && role !== 'admin') {
    return (
      <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="New order">
        <div className="permission-note">Only workspace owners and admins can create orders.</div>
        <Link className="inline-action" href="/dashboard/orders">← Back to orders</Link>
      </DashboardShell>
    );
  }

  const [storesResult, customersResult, variantsResult] = await Promise.all([
    client.from('stores').select('id, name').order('created_at', { ascending: false }),
    client.from('customers').select('id, full_name, email').eq('organization_id', organizationId).eq('status', 'active').order('full_name', { ascending: true }).limit(200),
    client
      .from('product_variants')
      .select('id, title, sku, price_minor, currency, stock_quantity, status, merchant_products(name, store_id, price_minor, status, track_inventory)')
      .eq('organization_id', organizationId)
      .eq('status', 'active')
      .limit(400),
  ]);

  if (storesResult.error || customersResult.error || variantsResult.error) {
    throw new Error('Unable to load order form options.');
  }

  const stores = storesResult.data ?? [];
  const customers = customersResult.data ?? [];
  const variants: OrderVariantOption[] = (variantsResult.data ?? [])
    .map((row) => {
      const product = row.merchant_products as unknown as {
        name: string;
        store_id: string;
        price_minor: number | null;
        status: string;
        track_inventory: boolean;
      } | null;
      if (!product || product.status === 'archived') return null;
      return {
        id: row.id,
        store_id: product.store_id,
        product_name: product.name,
        title: row.title,
        sku: row.sku,
        price_minor: row.price_minor ?? product.price_minor,
        currency: row.currency,
        stock_quantity: row.stock_quantity,
        track_inventory: product.track_inventory,
      };
    })
    .filter((item): item is OrderVariantOption => item !== null);

  return (
    <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="New order">
      <div className="builder-breadcrumbs">
        <Link href="/dashboard/orders">Orders</Link><span>/</span><strong>New unpaid order</strong>
      </div>
      <section className="page-intro">
        <div>
          <span className="eyebrow-label">MANUAL ORDER RECORD · UNPAID <i /></span>
          <h1>Create an <em>order.</em></h1>
          <p>No payment is captured here. Server-side idempotency prevents duplicate orders and atomic locking prevents overselling.</p>
        </div>
      </section>

      {query.message && <div className="status-toast" role="status"><span>!</span>{query.message}</div>}

      {!stores.length ? (
        <section className="surface-card commerce-empty">
          <span>▧</span>
          <h3>Create a store first.</h3>
          <p>Orders belong to a storefront in your organization.</p>
          <Link className="button-primary" href="/dashboard/stores#new-store">Go to Store builder ↗</Link>
        </section>
      ) : (
        <OrderComposer stores={stores} customers={customers} variants={variants} />
      )}
    </DashboardShell>
  );
}
