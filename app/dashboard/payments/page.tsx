export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../DashboardShell';
import { formatMoney } from '@/lib/commerce/format';
import { providerStatuses } from '@/lib/payments/registry';
import { hasPaymentServiceCredentials } from '@/lib/payments/config';
import { savePaymentProviderConfigAction } from '../phase4-actions';

type ProviderConfig = {
  id: string;
  provider_code: 'stripe' | 'sandbox';
  mode: string;
  enabled: boolean;
  display_name: string;
  supported_currencies: string[];
  updated_at: string;
};
type PaymentSession = {
  id: string;
  provider_code: string;
  mode: string;
  status: string;
  amount_minor: number;
  currency: string;
  provider_session_id: string | null;
  failure_code: string | null;
  created_at: string;
};
type Transaction = {
  id: string;
  transaction_type: string;
  status: string;
  amount_minor: number;
  currency: string;
  provider_code: string;
  provider_reference: string | null;
  created_at: string;
};

export default async function PaymentsPage({ searchParams }: { searchParams: Promise<{ message?: string; saved?: string }> }) {
  const [{ client, organizationId, organizationName, user, role }, query] = await Promise.all([requireMerchant(), searchParams]);
  const canManage = role === 'owner' || role === 'admin';

  const [configsResult, sessionsResult, transactionsResult] = await Promise.all([
    client.from('payment_provider_configs').select('id,provider_code,mode,enabled,display_name,supported_currencies,updated_at').eq('organization_id', organizationId).order('provider_code'),
    client.from('payment_sessions').select('id,provider_code,mode,status,amount_minor,currency,provider_session_id,failure_code,created_at').order('created_at', { ascending: false }).limit(25),
    client.from('payment_transactions').select('id,transaction_type,status,amount_minor,currency,provider_code,provider_reference,created_at').order('created_at', { ascending: false }).limit(25),
  ]);
  if (configsResult.error || sessionsResult.error || transactionsResult.error) throw new Error('Unable to load payment records.');

  const configs = (configsResult.data ?? []) as ProviderConfig[];
  const sessions = (sessionsResult.data ?? []) as PaymentSession[];
  const transactions = (transactionsResult.data ?? []) as Transaction[];
  const statuses = providerStatuses();
  const succeeded = transactions.filter((t) => t.transaction_type === 'payment' && t.status === 'succeeded').length;
  const failed = transactions.filter((t) => t.transaction_type === 'payment_failed').length;

  return (
    <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="Payments">
      <section className="page-intro">
        <div>
          <span className="eyebrow-label">PAYMENTS & PROVIDERS <i /></span>
          <h1>Payments, <em>verified.</em></h1>
          <p>Provider activation, payment sessions, verified webhook processing and an append-only transaction ledger.</p>
        </div>
        <div className="intro-actions">
          <Link className="button-secondary" href="/dashboard/finance">Financial summary ↗</Link>
          <Link className="button-secondary" href="/dashboard/refunds">Refunds ↗</Link>
        </div>
      </section>
      {query.message && <div className="status-toast" role="status"><span>!</span>{query.message}</div>}
      {query.saved && <div className="status-toast success-toast" role="status"><span>✓</span>{query.saved}</div>}

      <section className="phase4-grid">
        <article className="phase4-metric"><small>Payment sessions</small><strong>{sessions.length}</strong><span>last 25 attempts</span></article>
        <article className="phase4-metric"><small>Verified payments</small><strong>{succeeded}</strong><span>in the latest ledger rows</span></article>
        <article className="phase4-metric"><small>Failed payments</small><strong>{failed}</strong><span>provider-reported failures</span></article>
        <article className="phase4-metric"><small>Webhook processing</small><strong>{hasPaymentServiceCredentials() ? 'Ready' : 'Setup'}</strong><span>{hasPaymentServiceCredentials() ? 'server credentials configured' : 'SUPABASE_SERVICE_ROLE_KEY required'}</span></article>
      </section>

      <div className="phase4-two-col">
        <section className="surface-card commerce-panel">
          <div className="surface-heading"><div><span className="eyebrow-label">PROVIDER STATUS</span><h2>Deployment configuration</h2></div></div>
          <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>PROVIDER</th><th>READY</th><th>NOTE</th></tr></thead><tbody>
            {statuses.map((status) => <tr key={status.code}>
              <td><strong>{status.label}</strong><small>{status.simulation ? 'Simulation only · never live' : 'Live provider integration'}</small></td>
              <td><span className={`phase4-tag ${status.configured ? 'succeeded' : 'pending'}`}>{status.configured ? 'CONFIGURED' : 'NOT CONFIGURED'}</span></td>
              <td>{status.reason ?? 'Signature verification and webhook processing are available.'}</td>
            </tr>)}
          </tbody></table></div>
          <p className="phase4-note">
            No API keys or webhook secrets are stored in the database or shown here. Configure them only as server-side environment variables.
            The sandbox simulator is disabled in production deployments.
          </p>
        </section>

        <section className="surface-card commerce-panel">
          <div className="surface-heading"><div><span className="eyebrow-label">TENANT ACTIVATION</span><h2>Enabled providers</h2></div><span className="quiet-badge">{canManage ? 'OWNER / ADMIN' : 'READ ONLY'}</span></div>
          {configs.length === 0 && <p className="phase4-empty">No provider has been enabled for this workspace yet.</p>}
          {configs.map((config) => <div className="commerce-kv" key={config.id}>
            <div><small>{config.provider_code}</small><strong>{config.display_name}</strong></div>
            <div><small>Mode</small><span>{config.mode}</span></div>
            <div><small>Status</small><span className={`phase4-tag ${config.enabled ? 'succeeded' : 'pending'}`}>{config.enabled ? 'ENABLED' : 'DISABLED'}</span></div>
            <div><small>Currencies</small><span>{config.supported_currencies.join(', ')}</span></div>
          </div>)}
          {canManage && <div className="phase4-stack" style={{ marginTop: 16 }}>
            <h3>Activate a provider</h3>
            {(['stripe', 'sandbox'] as const).map((code) => {
              const existing = configs.find((config) => config.provider_code === code);
              return <form action={savePaymentProviderConfigAction} className="phase4-form-grid" key={code}>
                <input type="hidden" name="provider_code" value={code} />
                <label>Provider<input value={code} readOnly /></label>
                <label>Mode<select name="mode" defaultValue={existing?.mode ?? (code === 'sandbox' ? 'test' : 'disabled')}>
                  <option value="disabled">Disabled</option><option value="test">Test</option>{code === 'stripe' && <option value="live">Live</option>}
                </select></label>
                <label>Display name<input name="display_name" defaultValue={existing?.display_name ?? (code === 'sandbox' ? 'Sandbox simulator' : 'Stripe Checkout')} maxLength={80} /></label>
                <label>Currencies<input name="currencies" defaultValue={(existing?.supported_currencies ?? ['USD']).join(', ')} placeholder="USD, TTD" /></label>
                <label className="phase4-wide"><input type="checkbox" name="enabled" value="true" defaultChecked={existing?.enabled ?? false} style={{ minHeight: 'auto' }} /> Enable this provider for customer checkout</label>
                <button className="button-primary" type="submit">Save {code}</button>
              </form>;
            })}
          </div>}
        </section>
      </div>

      <div className="phase4-stack" style={{ marginTop: 16 }}>
        <section className="surface-card commerce-panel">
          <div className="surface-heading"><div><span className="eyebrow-label">PAYMENT SESSIONS</span><h2>Recent attempts</h2></div></div>
          <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>PROVIDER</th><th>AMOUNT</th><th>STATUS</th><th>REFERENCE</th><th>CREATED</th></tr></thead><tbody>
            {sessions.length === 0 && <tr><td colSpan={5} className="phase4-empty">No payment sessions yet.</td></tr>}
            {sessions.map((session) => <tr key={session.id}>
              <td><strong>{session.provider_code}</strong><small>{session.mode}</small></td>
              <td>{formatMoney(session.amount_minor, session.currency)}</td>
              <td><span className={`phase4-tag ${session.status}`}>{session.status}</span>{session.failure_code && <small>{session.failure_code}</small>}</td>
              <td><code>{session.provider_session_id ?? '—'}</code></td>
              <td>{new Date(session.created_at).toLocaleString()}</td>
            </tr>)}
          </tbody></table></div>
        </section>

        <section className="surface-card commerce-panel">
          <div className="surface-heading"><div><span className="eyebrow-label">IMMUTABLE LEDGER</span><h2>Recent transactions</h2></div><span className="quiet-badge">APPEND-ONLY</span></div>
          <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>TYPE</th><th>AMOUNT</th><th>STATUS</th><th>PROVIDER REFERENCE</th><th>CREATED</th></tr></thead><tbody>
            {transactions.length === 0 && <tr><td colSpan={5} className="phase4-empty">No ledger entries yet. Transactions appear only after verified provider events.</td></tr>}
            {transactions.map((transaction) => <tr key={transaction.id}>
              <td><strong>{transaction.transaction_type.replaceAll('_', ' ')}</strong><small>{transaction.provider_code}</small></td>
              <td>{formatMoney(transaction.amount_minor, transaction.currency)}</td>
              <td><span className={`phase4-tag ${transaction.status}`}>{transaction.status}</span></td>
              <td><code>{transaction.provider_reference ?? '—'}</code></td>
              <td>{new Date(transaction.created_at).toLocaleString()}</td>
            </tr>)}
          </tbody></table></div>
        </section>
      </div>
    </DashboardShell>
  );
}
