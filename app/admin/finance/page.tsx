export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requirePlatformAdmin } from '@/lib/platform-admin';
import { formatMoney } from '@/lib/commerce/format';
import { providerStatuses } from '@/lib/payments/registry';
import { runPlatformReconciliation } from '../finance-actions';

type Overview = {
  orders: { total: number; paid: number; failed: number; cancelled: number };
  transactions: {
    total: number; succeeded_payments: number; succeeded_refunds: number; failed_payments: number;
    captured_by_currency: Record<string, number>;
  };
  refunds: { pending: number; succeeded: number; failed: number };
  payment_sessions: { created: number; pending: number; succeeded: number; failed: number };
  webhooks: {
    processed_events: number; failed_events: number; ignored_events: number;
    rejected_24h: number; duplicate_24h: number; last_event_at: string | null;
  };
  providers: Array<{ provider_code: string; mode: string; enabled_organizations: number }>;
  reconciliation: { run_id: string; status: string; summary: Record<string, unknown>; created_at: string } | null;
};
type PlatformOrder = {
  order_id: string; order_number: string; organization_name: string; status: string;
  payment_status: string; payment_provider: string; payment_verified_at: string | null;
  total_minor: number; currency: string; created_at: string;
};
type PlatformTransaction = {
  transaction_id: string; order_number: string; organization_name: string;
  transaction_type: string; status: string; amount_minor: number; currency: string;
  provider_code: string; provider_reference: string | null; created_at: string;
};
type PlatformWebhookEvent = {
  event_id: string; provider_code: string; provider_event_id: string; event_type: string;
  processing_status: string; error_code: string | null; organization_name: string | null;
  received_at: string; processed_at: string | null;
};

export default async function AdminFinancePage({ searchParams }: { searchParams: Promise<{ message?: string; saved?: string }> }) {
  const [{ client, role }, query] = await Promise.all([requirePlatformAdmin(), searchParams]);
  const [overviewResult, ordersResult, transactionsResult, webhooksResult] = await Promise.all([
    client.rpc('platform_payments_overview'),
    client.rpc('platform_list_orders', { p_limit: 30 }),
    client.rpc('platform_list_transactions', { p_limit: 30 }),
    client.rpc('platform_list_webhook_events', { p_limit: 30 }),
  ]);
  if (overviewResult.error || ordersResult.error || transactionsResult.error || webhooksResult.error) {
    throw new Error('Unable to load platform payment oversight.');
  }

  const overview = overviewResult.data as Overview;
  const orders = (ordersResult.data ?? []) as PlatformOrder[];
  const transactions = (transactionsResult.data ?? []) as PlatformTransaction[];
  const webhooks = (webhooksResult.data ?? []) as PlatformWebhookEvent[];
  const deployments = providerStatuses().filter((status) => ['stripe', 'sandbox', 'wipay'].includes(status.code));

  return (
    <>
      <section className="admin-page-heading">
        <div>
          <span className="admin-eyebrow">PLATFORM PAYMENT OVERSIGHT</span>
          <h1>Money, <em>accountable.</em></h1>
          <p>Read-only monitoring of orders, transactions, refunds, provider status and webhook health across every tenant.</p>
        </div>
        <span className="admin-count-stamp">{overview.orders.total} PLATFORM ORDERS</span>
      </section>
      {query.message && <div className="status-toast" role="status"><span>!</span>{query.message}</div>}
      {query.saved && <div className="status-toast success-toast" role="status"><span>✓</span>{query.saved}</div>}

      <section className="phase4-grid">
        <article className="phase4-metric"><small>Paid orders</small><strong>{overview.orders.paid}</strong><span>{overview.orders.failed} failed · {overview.orders.cancelled} cancelled</span></article>
        <article className="phase4-metric"><small>Ledger rows</small><strong>{overview.transactions.total}</strong><span>{overview.transactions.succeeded_payments} captured · {overview.transactions.succeeded_refunds} refunded</span></article>
        <article className="phase4-metric"><small>Webhook health</small><strong>{overview.webhooks.processed_events}</strong><span>{overview.webhooks.failed_events} failed · {overview.webhooks.rejected_24h} rejected (24h) · {overview.webhooks.duplicate_24h} duplicates (24h)</span></article>
        <article className="phase4-metric"><small>Refunds</small><strong>{overview.refunds.succeeded}</strong><span>{overview.refunds.pending} pending · {overview.refunds.failed} failed</span></article>
      </section>

      <div className="phase4-two-col">
        <section className="admin-panel">
          <div className="admin-panel-heading"><div><span className="admin-eyebrow">CURRENCY-AWARE TOTALS</span><h2>Captured value by currency</h2></div></div>
          <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>CURRENCY</th><th>CAPTURED</th></tr></thead><tbody>
            {Object.entries(overview.transactions.captured_by_currency ?? {}).length === 0 && <tr><td colSpan={2} className="phase4-empty">No verified captured payments yet.</td></tr>}
            {Object.entries(overview.transactions.captured_by_currency ?? {}).map(([currency, amount]) => (
              <tr key={currency}><td><strong>{currency}</strong></td><td>{formatMoney(Number(amount), currency)}</td></tr>
            ))}
          </tbody></table></div>
          <p className="phase4-note">Currencies are never silently converted or summed. These totals are derived from append-only provider-verified ledger rows.</p>
        </section>

        <section className="admin-panel">
          <div className="admin-panel-heading"><div><span className="admin-eyebrow">DEPLOYMENT & TENANTS</span><h2>Payment-provider status</h2></div><span className="quiet-badge"><Link href="/admin/providers">FULL DIRECTORY ↗</Link></span></div>
          <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>ADAPTER</th><th>READY</th><th>REQUIREMENT</th></tr></thead><tbody>
            {deployments.map((status) => <tr key={status.code}>
              <td><strong>{status.label}</strong><small>{status.simulation ? 'Non-live simulator' : 'Real provider path'}</small></td>
              <td><span className={`phase4-tag ${status.configured ? 'succeeded' : 'pending'}`}>{status.configured ? 'CONFIGURED' : 'NOT CONFIGURED'}</span></td>
              <td>{status.reason ?? 'Ready'}</td>
            </tr>)}
          </tbody></table></div>
          <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>TENANT-ENABLED</th><th>MODE</th><th>ORGANIZATIONS</th></tr></thead><tbody>
            {overview.providers.length === 0 && <tr><td colSpan={3} className="phase4-empty">No tenant has enabled a provider.</td></tr>}
            {overview.providers.map((provider) => <tr key={`${provider.provider_code}-${provider.mode}`}>
              <td>{provider.provider_code}</td><td>{provider.mode}</td><td>{provider.enabled_organizations}</td>
            </tr>)}
          </tbody></table></div>
        </section>
      </div>

      <section className="admin-panel" style={{ marginTop: 16 }}>
        <div className="admin-panel-heading"><div><span className="admin-eyebrow">AUTHORIZED OPERATION</span><h2>Reconciliation</h2><p>Platform financial consistency checks, recorded in an append-only findings table.</p></div><span className="quiet-badge">{role}</span></div>
        <p className="phase4-note">
          Running reconciliation is an explicitly authorized privileged operation restricted to SUPER_ADMIN and recorded in the platform audit log.
          It does not edit tenant orders, ledger rows or payment state; it only records findings. Regular PLATFORM_ADMIN accounts have read-only oversight.
        </p>
        {overview.reconciliation && <div className="commerce-kv" style={{ margin: '12px 0' }}>
          <div><small>Last run</small><strong>{new Date(overview.reconciliation.created_at).toLocaleString()}</strong></div>
          <div><small>Status</small><span className={`phase4-tag ${overview.reconciliation.status === 'findings' ? 'pending' : 'succeeded'}`}>{overview.reconciliation.status}</span></div>
          <div><small>Findings</small><strong>{String(overview.reconciliation.summary?.findings ?? 0)}</strong></div>
        </div>}
        {role === 'SUPER_ADMIN' ? <form action={runPlatformReconciliation} className="phase4-inline-form">
          <input name="reason" minLength={3} maxLength={300} required placeholder="Reason for this reconciliation run" />
          <button className="button-primary" type="submit">Run audited reconciliation ↗</button>
        </form> : <p className="phase4-note">Only a SUPER_ADMIN can run reconciliation. Your account can review results and the <Link href="/admin/finance/audit">financial audit record</Link>.</p>}
      </section>

      <div className="phase4-stack" style={{ marginTop: 16 }}>
        <section className="admin-panel">
          <div className="admin-panel-heading"><div><span className="admin-eyebrow">PLATFORM-WIDE ORDERS</span><h2>Recent orders</h2></div><Link className="text-action" href="/admin/finance/audit">Audit record ↗</Link></div>
          <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>ORDER</th><th>ORGANIZATION</th><th>ORDER STATUS</th><th>PAYMENT</th><th>TOTAL</th><th>VERIFIED AT</th></tr></thead><tbody>
            {orders.length === 0 && <tr><td colSpan={6} className="phase4-empty">No orders recorded.</td></tr>}
            {orders.map((order) => <tr key={order.order_id}>
              <td><strong>{order.order_number}</strong><small>{new Date(order.created_at).toLocaleString()}</small></td>
              <td>{order.organization_name}</td>
              <td><span className="phase4-tag">{order.status}</span></td>
              <td><span className={`phase4-tag ${order.payment_status === 'paid' ? 'succeeded' : order.payment_status === 'failed' ? 'failed' : 'pending'}`}>{order.payment_status}</span>{order.payment_provider !== 'none' && <small>{order.payment_provider}</small>}</td>
              <td>{formatMoney(order.total_minor, order.currency)}</td>
              <td>{order.payment_verified_at ? new Date(order.payment_verified_at).toLocaleString() : '—'}</td>
            </tr>)}
          </tbody></table></div>
        </section>

        <section className="admin-panel">
          <div className="admin-panel-heading"><div><span className="admin-eyebrow">IMMUTABLE LEDGER</span><h2>Recent transactions</h2></div><span className="quiet-badge">READ ONLY</span></div>
          <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>ORDER</th><th>ORGANIZATION</th><th>TYPE</th><th>AMOUNT</th><th>STATUS</th><th>REFERENCE</th></tr></thead><tbody>
            {transactions.length === 0 && <tr><td colSpan={6} className="phase4-empty">No transaction records yet.</td></tr>}
            {transactions.map((transaction) => <tr key={transaction.transaction_id}>
              <td>{transaction.order_number}</td><td>{transaction.organization_name}</td>
              <td>{transaction.transaction_type.replaceAll('_', ' ')}</td>
              <td>{formatMoney(transaction.amount_minor, transaction.currency)}</td>
              <td><span className={`phase4-tag ${transaction.status}`}>{transaction.status}</span></td>
              <td><code>{transaction.provider_reference ?? '—'}</code></td>
            </tr>)}
          </tbody></table></div>
        </section>

        <section className="admin-panel">
          <div className="admin-panel-heading"><div><span className="admin-eyebrow">WEBHOOK HEALTH</span><h2>Provider events</h2></div><span className="quiet-badge">{overview.webhooks.last_event_at ? new Date(overview.webhooks.last_event_at).toLocaleString() : 'NO EVENTS'}</span></div>
          <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>PROVIDER</th><th>EVENT TYPE</th><th>STATUS</th><th>ERROR</th><th>TENANT</th><th>RECEIVED</th></tr></thead><tbody>
            {webhooks.length === 0 && <tr><td colSpan={6} className="phase4-empty">No webhook events received.</td></tr>}
            {webhooks.map((event) => <tr key={event.event_id}>
              <td>{event.provider_code}</td>
              <td>{event.event_type}<small><code>{event.provider_event_id}</code></small></td>
              <td><span className={`phase4-tag ${event.processing_status === 'processed' ? 'succeeded' : event.processing_status === 'failed' ? 'failed' : 'pending'}`}>{event.processing_status}</span></td>
              <td>{event.error_code ?? '—'}</td>
              <td>{event.organization_name ?? '—'}</td>
              <td>{new Date(event.received_at).toLocaleString()}</td>
            </tr>)}
          </tbody></table></div>
          <p className="phase4-note">Rejected signatures are recorded as delivery health records without exposing payloads. Duplicate provider event IDs are ignored rather than applied twice.</p>
        </section>
      </div>
    </>
  );
}
