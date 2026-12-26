export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../DashboardShell';
import { formatMoney } from '@/lib/commerce/format';
import {
  hasCredentialEncryptionKey,
  hasPaymentServiceCredentials,
  canonicalPaymentOrigin,
} from '@/lib/payments/config';
import { paymentProviderCatalog, providerStatusLabel } from '@/lib/payments/catalog';
import {
  saveMerchantPaymentPreferencesAction,
  saveMerchantProviderConnectionAction,
  saveMerchantWalletMethodAction,
  savePaymentProviderConfigAction,
  testMerchantProviderConnectionAction,
} from '../phase4-actions';

type ProviderConfig = {
  id: string;
  provider_code: string;
  mode: string;
  enabled: boolean;
  display_name: string;
  supported_currencies: string[];
  connection_id: string | null;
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
  wallet_code: string | null;
  flow_type: string | null;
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
  wallet_code: string | null;
  flow_type: string | null;
  settlement_reference: string | null;
  created_at: string;
};
type PaymentReviewFlag = {
  id: string;
  order_id: string;
  reason: string;
  status: string;
  amount_minor: number | null;
  currency: string | null;
  payment_transaction_id: string | null;
  created_at: string;
};
type Connection = {
  id: string;
  provider_code: string;
  mode: string;
  status: string;
  enabled: boolean;
  display_name: string;
  currencies: string[];
  credential_hint: string;
  webhook_secret_hint: string;
  settlement_currency: string | null;
  last_sandbox_test_at: string | null;
  last_sandbox_test_result: string | null;
  refund_support: string;
  settlement_support: string;
  integration_status: string;
  adapter_profile: string;
  webhook_profile: string;
  docs_url: string;
};
type MerchantWallet = {
  id: string;
  provider_code: string;
  wallet_code: string;
  enabled: boolean;
  currencies: string[];
  wallet_name: string;
  wallet_kind: string;
  flows: string[];
  customer_countries: string[];
};
type ReconciliationRow = {
  provider_code: string;
  mode: string;
  currency: string;
  settlement_reference: string;
  gross_minor: number;
  fee_minor: number;
  net_minor: number;
  ledger_net_minor: number;
  discrepancy_minor: number;
  created_at: string;
};

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? value as T[] : [];
}

export default async function PaymentsPage({ searchParams }: { searchParams: Promise<{ message?: string; saved?: string }> }) {
  const [{ client, organizationId, organizationName, user, role }, query] = await Promise.all([requireMerchant(), searchParams]);
  const canManage = role === 'owner' || role === 'admin';

  const [configsResult, sessionsResult, transactionsResult, preferencesResult, connectionsResult, walletMethodsResult, reconciliationResult, reviewFlagsResult] = await Promise.all([
    client.from('payment_provider_configs').select('id,provider_code,mode,enabled,display_name,supported_currencies,connection_id,updated_at').eq('organization_id', organizationId).order('provider_code'),
    client.from('payment_sessions').select('id,provider_code,mode,status,amount_minor,currency,provider_session_id,failure_code,wallet_code,flow_type,created_at').order('created_at', { ascending: false }).limit(25),
    client.from('payment_transactions').select('id,transaction_type,status,amount_minor,currency,provider_code,provider_reference,wallet_code,flow_type,settlement_reference,created_at').order('created_at', { ascending: false }).limit(25),
    client.rpc('get_merchant_payment_preferences', { p_organization_id: organizationId }),
    client.rpc('get_merchant_provider_connections', { p_organization_id: organizationId }),
    client.rpc('get_merchant_wallet_methods', { p_organization_id: organizationId }),
    client.rpc('get_merchant_payment_reconciliation', { p_organization_id: organizationId }),
    client.from('payment_review_flags').select('id,order_id,reason,status,amount_minor,currency,payment_transaction_id,created_at').eq('organization_id', organizationId).order('created_at', { ascending: false }).limit(50),
  ]);
  if (configsResult.error || sessionsResult.error || transactionsResult.error || preferencesResult.error
    || connectionsResult.error || walletMethodsResult.error || reconciliationResult.error || reviewFlagsResult.error) {
    throw new Error('Unable to load payment records.');
  }

  const configs = (configsResult.data ?? []) as ProviderConfig[];
  const sessions = (sessionsResult.data ?? []) as PaymentSession[];
  const transactions = (transactionsResult.data ?? []) as Transaction[];
  const preferences = (preferencesResult.data ?? {}) as { merchant_country: string; default_currency: string; test_mode_enabled: boolean };
  const merchantCountry = preferences.merchant_country ?? 'TT';
  const defaultCurrency = preferences.default_currency ?? 'USD';
  const connections = asArray<Connection>(connectionsResult.data);
  const walletMethods = asArray<MerchantWallet>(walletMethodsResult.data);
  const reconciliation = asArray<ReconciliationRow>(reconciliationResult.data);
  const reviewFlags = asArray<PaymentReviewFlag>(reviewFlagsResult.data);
  const reviewOrderIds = [...new Set(reviewFlags.map((flag) => flag.order_id).filter(Boolean))];
  const reviewOrdersResult = reviewOrderIds.length
    ? await client.from('orders').select('id,order_number').in('id', reviewOrderIds)
    : { data: [], error: null };
  if (reviewOrdersResult.error) throw new Error('Unable to load payment review orders.');
  const reviewOrderNumbers = new Map((reviewOrdersResult.data ?? []).map((order) => [order.id, order.order_number]));
  const succeeded = transactions.filter((t) => t.transaction_type === 'payment' && t.status === 'succeeded').length;
  const failed = transactions.filter((t) => t.transaction_type === 'payment_failed').length;
  const webhookOrigin = canonicalPaymentOrigin();
  const checkoutProviders = paymentProviderCatalog.filter((entry) =>
    entry.adapterProfile !== 'none' && entry.webhookProfile !== 'none' && entry.sessionProfile !== 'none'
    && !['unavailable_or_discontinued', 'partnership_required', 'under_development'].includes(entry.integrationStatus));
  const connectableProviders = paymentProviderCatalog.filter((entry) =>
    entry.adapterProfile !== 'none' && entry.webhookProfile !== 'none'
    && !['unavailable_or_discontinued', 'partnership_required', 'under_development'].includes(entry.integrationStatus));
  const availableWallets = paymentProviderCatalog.filter((entry) =>
    entry.isWallet && entry.integrationStatus !== 'unavailable_or_discontinued');
  const statusCounts = paymentProviderCatalog.reduce<Record<string, number>>((acc, entry) => {
    acc[entry.integrationStatus] = (acc[entry.integrationStatus] ?? 0) + 1;
    return acc;
  }, {});

  return (
    <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="Payments">
      <section className="page-intro">
        <div>
          <span className="eyebrow-label">PAYMENTS & PROVIDERS <i /></span>
          <h1>Payments, <em>verified.</em></h1>
          <p>Multi-provider settings, encrypted merchant credentials, external wallets, verified webhooks and an append-only ledger.</p>
        </div>
        <div className="intro-actions">
          <Link className="button-secondary" href="/dashboard/finance">Financial summary ↗</Link>
          <Link className="button-secondary" href="/dashboard/refunds">Refunds ↗</Link>
          <Link className="button-secondary" href="/admin/providers">Provider directory ↗</Link>
        </div>
      </section>
      {query.message && <div className="status-toast" role="status"><span>!</span>{query.message}</div>}
      {query.saved && <div className="status-toast success-toast" role="status"><span>✓</span>{query.saved}</div>}

      <section className="phase4-grid">
        <article className="phase4-metric"><small>Payment sessions</small><strong>{sessions.length}</strong><span>last 25 attempts</span></article>
        <article className="phase4-metric"><small>Verified payments</small><strong>{succeeded}</strong><span>in the latest ledger rows</span></article>
        <article className="phase4-metric"><small>Failed payments</small><strong>{failed}</strong><span>provider-reported failures</span></article>
        <article className="phase4-metric"><small>Webhook processing</small><strong>{hasPaymentServiceCredentials() && hasCredentialEncryptionKey() ? 'Ready' : 'Setup'}</strong><span>{hasCredentialEncryptionKey() ? 'encrypted merchant credentials enabled' : 'encryption key required'}</span></article>
      </section>

      {reviewFlags.length > 0 && <section className="surface-card commerce-panel" style={{ marginBottom: 16 }}>
        <div className="surface-heading">
          <div><span className="eyebrow-label">PAYMENT REVIEW</span><h2>Verified payments needing review</h2></div>
          <span className="quiet-badge">{reviewFlags.length} FLAGS</span>
        </div>
        <p className="phase4-note">A verified successful payment requires review. Captured late payments remain pending verification and cannot be fulfilled automatically; review the order and refund through the provider when appropriate.</p>
        <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>ORDER</th><th>REASON</th><th>AMOUNT</th><th>STATUS</th><th>LEDGER</th><th>CREATED</th></tr></thead><tbody>
          {reviewFlags.map((flag) => <tr key={flag.id}>
            <td><Link href={`/dashboard/orders/${flag.order_id}`}>{reviewOrderNumbers.get(flag.order_id) ?? `${flag.order_id.slice(0, 8)}…`} ↗</Link></td>
            <td>{flag.reason.replaceAll('_', ' ')}</td>
            <td>{formatMoney(flag.amount_minor, flag.currency ?? 'USD')}</td>
            <td><span className={`phase4-tag ${flag.status === 'pending' ? 'pending' : 'succeeded'}`}>{flag.status.replaceAll('_', ' ')}</span></td>
            <td>{flag.payment_transaction_id ? <code>{flag.payment_transaction_id.slice(0, 8)}…</code> : 'Review required'}</td>
            <td>{new Date(flag.created_at).toLocaleString()}</td>
          </tr>)}
        </tbody></table></div>
        {canManage && <Link className="text-action" href="/dashboard/refunds">Open refund workflow ↗</Link>}
      </section>}

      <div className="phase4-two-col">
        <section className="surface-card commerce-panel">
          <div className="surface-heading"><div><span className="eyebrow-label">PROVIDER CATALOG</span><h2>Dependency-honest availability</h2></div><span className="quiet-badge">{paymentProviderCatalog.length} ENTRIES</span></div>
          <div className="phase4-stack">
            {Object.entries(statusCounts).map(([status, count]) => <div className="commerce-kv" key={status}>
              <div><small>Status</small><strong>{providerStatusLabel(status as never)}</strong></div>
              <div><small>Providers</small><span>{count}</span></div>
            </div>)}
          </div>
          <details className="phase4-details">
            <summary>View full capability matrix</summary>
            <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>PROVIDER</th><th>TYPE</th><th>MERCHANT</th><th>CURRENCIES</th><th>REFUND</th><th>STATUS</th><th>SOURCE</th></tr></thead><tbody>
              {paymentProviderCatalog.map((entry) => <tr key={entry.code}>
                <td><strong>{entry.name}</strong><small><code>{entry.code}</code> · {entry.region}</small></td>
                <td>{entry.kind.replaceAll('_', ' ')}</td>
                <td>{entry.merchantCountries.join(', ') || '—'}</td>
                <td>{entry.currencies.join(', ') || '—'}</td>
                <td>{entry.refundSupport}</td>
                <td><span className={`phase4-tag ${entry.integrationStatus === 'live_and_verified' ? 'succeeded' : 'pending'}`}>{providerStatusLabel(entry.integrationStatus)}</span></td>
                <td><a href={entry.docsUrl} target="_blank" rel="noreferrer">Docs ↗</a></td>
              </tr>)}
            </tbody></table></div>
          </details>
          <p className="phase4-note">No provider is live merely because it appears in this catalog. Stripe is not the default. VENDORA does not operate a stored-value wallet or hold customer funds.</p>
        </section>

        <section className="surface-card commerce-panel">
          <div className="surface-heading"><div><span className="eyebrow-label">MERCHANT PREFERENCES</span><h2>Eligibility & mode</h2></div><span className="quiet-badge">{canManage ? 'OWNER / ADMIN' : 'READ ONLY'}</span></div>
          <div className="commerce-kv">
            <div><small>Merchant country</small><strong>{merchantCountry}</strong></div>
            <div><small>Default currency</small><strong>{defaultCurrency}</strong></div>
            <div><small>Test mode</small><span>{preferences.test_mode_enabled ? 'Enabled' : 'Disabled'}</span></div>
          </div>
          {canManage && <form action={saveMerchantPaymentPreferencesAction} className="phase4-form-grid" style={{ marginTop: 16 }}>
            <label>Country (ISO-2)<input name="merchant_country" defaultValue={merchantCountry} maxLength={2} required /></label>
            <label>Default currency<input name="default_currency" defaultValue={defaultCurrency} maxLength={3} required /></label>
            <label className="phase4-wide"><input type="checkbox" name="test_mode_enabled" value="true" defaultChecked={preferences.test_mode_enabled} style={{ minHeight: 'auto' }} /> Allow sandbox/test connections</label>
            <button className="button-primary" type="submit">Save preferences</button>
          </form>}
          <p className="phase4-note">Country, customer country and currency eligibility are enforced server-side at checkout. External wallets are distinct from any future VENDORA internal wallet.</p>
        </section>
      </div>

      <div className="phase4-two-col" style={{ marginTop: 16 }}>
        <section className="surface-card commerce-panel">
          <div className="surface-heading"><div><span className="eyebrow-label">TENANT ACTIVATION</span><h2>Enabled checkout providers</h2></div><span className="quiet-badge">{configs.length} CONFIGURED</span></div>
          {configs.length === 0 && <p className="phase4-empty">No provider has been enabled for this workspace yet.</p>}
          {configs.map((config) => <div className="commerce-kv" key={config.id}>
            <div><small>{config.provider_code}</small><strong>{config.display_name}</strong></div>
            <div><small>Mode</small><span>{config.mode}</span></div>
            <div><small>Status</small><span className={`phase4-tag ${config.enabled ? 'succeeded' : 'pending'}`}>{config.enabled ? 'ENABLED' : 'DISABLED'}</span></div>
            <div><small>Currencies</small><span>{config.supported_currencies.join(', ')}</span></div>
          </div>)}
          {canManage && <div className="phase4-stack" style={{ marginTop: 16 }}>
            <h3>Activate a provider</h3>
            {checkoutProviders.map((entry) => {
              const existing = configs.find((config) => config.provider_code === entry.code);
              return <form action={savePaymentProviderConfigAction} className="phase4-form-grid" key={entry.code}>
                <input type="hidden" name="provider_code" value={entry.code} />
                <label>Provider<input value={entry.name} readOnly /></label>
                <label>Mode<select name="mode" defaultValue={existing?.mode ?? (entry.code === 'sandbox' ? 'test' : 'disabled')}>
                  <option value="disabled">Disabled</option><option value="test">Test</option>
                  {entry.integrationStatus === 'live_and_verified' && <option value="live">Live</option>}
                </select></label>
                <label>Display name<input name="display_name" defaultValue={existing?.display_name ?? entry.name} maxLength={80} /></label>
                <label>Currencies<input name="currencies" defaultValue={(existing?.supported_currencies ?? [defaultCurrency]).join(', ')} placeholder="USD, TTD" /></label>
                <label className="phase4-wide"><input type="checkbox" name="enabled" value="true" defaultChecked={existing?.enabled ?? false} style={{ minHeight: 'auto' }} /> Enable for customer checkout</label>
                <button className="button-primary" type="submit">Save {entry.name}</button>
              </form>;
            })}
          </div>}
          <p className="phase4-note">A provider cannot be enabled from a dropdown alone. Non-sandbox providers require a matching encrypted merchant connection and a verifiable webhook profile.</p>
        </section>

        <section className="surface-card commerce-panel">
          <div className="surface-heading"><div><span className="eyebrow-label">ENCRYPTED CREDENTIALS</span><h2>Merchant-owned connections</h2></div><span className="quiet-badge">NO SECRET VALUES SHOWN</span></div>
          {connections.length === 0 && <p className="phase4-empty">No encrypted provider connection has been saved for this workspace.</p>}
          {connections.map((connection) => <div className="commerce-kv" key={connection.id}>
            <div><small>{connection.provider_code} · {connection.mode}</small><strong>{connection.display_name}</strong></div>
            <div><small>Status</small><span className={`phase4-tag ${connection.enabled ? 'succeeded' : 'pending'}`}>{providerStatusLabel(connection.integration_status as never)}</span></div>
            <div><small>Credential</small><span>{connection.credential_hint || '—'}</span></div>
            <div><small>Webhook secret</small><span>{connection.webhook_secret_hint || '—'}</span></div>
            <div><small>Last test</small><span>{connection.last_sandbox_test_result ?? 'Not tested'}</span></div>
            {webhookOrigin && <div className="phase4-wide"><small>Webhook URL</small><code>{`${webhookOrigin}/api/payments/webhook/${connection.provider_code}?connection_id=${connection.id}`}</code></div>}
            {canManage && <form action={testMerchantProviderConnectionAction} className="phase4-inline-form">
              <input type="hidden" name="connection_id" value={connection.id} />
              <input type="hidden" name="provider_code" value={connection.provider_code} />
              <button className="button-secondary" type="submit">Test sandbox connection</button>
            </form>}
          </div>)}
          {canManage && <form action={saveMerchantProviderConnectionAction} className="phase4-form-grid" style={{ marginTop: 16 }}>
            <label>Provider<select name="provider_code" required>{connectableProviders.map((entry) => <option key={entry.code} value={entry.code}>{entry.name}</option>)}</select></label>
            <label>Mode<select name="mode" defaultValue="test"><option value="test">Test / sandbox</option><option value="live">Live (requires Live and verified)</option></select></label>
            <label>Display name<input name="display_name" defaultValue="My provider account" maxLength={80} required /></label>
            <label>Currencies<input name="currencies" defaultValue={defaultCurrency} required /></label>
            <label>Settlement currency<input name="settlement_currency" placeholder="USD" maxLength={3} /></label>
            <label className="phase4-wide">Credential JSON (server-encrypted; e.g. clientId/clientSecret/webhookId)
              <textarea name="credential_json" rows={3} placeholder='{"clientId":"...","clientSecret":"...","webhookId":"..."}' required />
            </label>
            <label className="phase4-wide">Webhook signing secret<input type="password" name="webhook_secret" autoComplete="off" required /></label>
            <label className="phase4-wide"><input type="checkbox" name="enabled" value="true" style={{ minHeight: 'auto' }} /> Enable connection</label>
            <button className="button-primary" type="submit">Save encrypted connection</button>
          </form>}
          <p className="phase4-note">Credentials are AES-256-GCM encrypted server-side, stored as ciphertext, tenant-isolated by RLS and never returned to this page. Connection tests never create a real charge.</p>
        </section>
      </div>

      <div className="phase4-two-col" style={{ marginTop: 16 }}>
        <section className="surface-card commerce-panel">
          <div className="surface-heading"><div><span className="eyebrow-label">EXTERNAL WALLETS</span><h2>Merchant wallet methods</h2></div><span className="quiet-badge">NOT STORED VALUE</span></div>
          {walletMethods.length === 0 && <p className="phase4-empty">No external wallet method has been configured for this workspace.</p>}
          {walletMethods.map((wallet) => <div className="commerce-kv" key={wallet.id}>
            <div><small>{wallet.provider_code}</small><strong>{wallet.wallet_name}</strong></div>
            <div><small>Kind</small><span>{wallet.wallet_kind.replaceAll('_', ' ')}</span></div>
            <div><small>Flows</small><span>{wallet.flows.join(', ') || '—'}</span></div>
            <div><small>Currencies</small><span>{wallet.currencies.join(', ') || '—'}</span></div>
            <div><small>Status</small><span className={`phase4-tag ${wallet.enabled ? 'succeeded' : 'pending'}`}>{wallet.enabled ? 'ENABLED' : 'DISABLED'}</span></div>
          </div>)}
          {canManage && <form action={saveMerchantWalletMethodAction} className="phase4-form-grid" style={{ marginTop: 16 }}>
            <label>Wallet<select name="wallet_code" required>{availableWallets.map((wallet) => <option key={wallet.code} value={wallet.code}>{wallet.name}</option>)}</select></label>
            <label>Processing provider<select name="provider_code" required>{checkoutProviders.map((entry) => <option key={entry.code} value={entry.code}>{entry.name}</option>)}</select></label>
            <label>Currencies<input name="currencies" defaultValue={defaultCurrency} required /></label>
            <label className="phase4-wide">Configuration JSON<textarea name="configuration_json" rows={2} placeholder='{"merchantCountry":"TT"}' /></label>
            <label className="phase4-wide"><input type="checkbox" name="enabled" value="true" style={{ minHeight: 'auto' }} /> Enable wallet method</label>
            <button className="button-primary" type="submit">Save wallet method</button>
          </form>}
          <p className="phase4-note">External wallets remain provider accounts. Browser redirects, QR callbacks and deep links never mark an order paid; only a signed server-verified webhook can.</p>
        </section>

        <section className="surface-card commerce-panel">
          <div className="surface-heading"><div><span className="eyebrow-label">RECONCILIATION</span><h2>Provider settlements</h2></div><span className="quiet-badge">APPEND-ONLY</span></div>
          <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>PROVIDER</th><th>SETTLEMENT</th><th>NET</th><th>LEDGER</th><th>DIFFERENCE</th></tr></thead><tbody>
            {reconciliation.length === 0 && <tr><td colSpan={5} className="phase4-empty">No provider settlement records yet.</td></tr>}
            {reconciliation.map((row) => <tr key={`${row.provider_code}-${row.settlement_reference}`}>
              <td><strong>{row.provider_code}</strong><small>{row.mode} · {row.currency}</small></td>
              <td><code>{row.settlement_reference}</code></td>
              <td>{formatMoney(row.net_minor, row.currency)}</td>
              <td>{formatMoney(row.ledger_net_minor, row.currency)}</td>
              <td><span className={`phase4-tag ${row.discrepancy_minor === 0 ? 'succeeded' : 'pending'}`}>{formatMoney(row.discrepancy_minor, row.currency)}</span></td>
            </tr>)}
          </tbody></table></div>
          <p className="phase4-note">Settlement records are immutable. Discrepancies are recorded as findings during privileged reconciliation, never by editing financial history.</p>
        </section>
      </div>

      <div className="phase4-stack" style={{ marginTop: 16 }}>
        <section className="surface-card commerce-panel">
          <div className="surface-heading"><div><span className="eyebrow-label">PAYMENT SESSIONS</span><h2>Recent attempts</h2></div></div>
          <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>PROVIDER</th><th>WALLET / FLOW</th><th>AMOUNT</th><th>STATUS</th><th>REFERENCE</th><th>CREATED</th></tr></thead><tbody>
            {sessions.length === 0 && <tr><td colSpan={6} className="phase4-empty">No payment sessions yet.</td></tr>}
            {sessions.map((session) => <tr key={session.id}>
              <td><strong>{session.provider_code}</strong><small>{session.mode}</small></td>
              <td>{session.wallet_code ? `${session.wallet_code} · ${session.flow_type ?? '—'}` : '—'}</td>
              <td>{formatMoney(session.amount_minor, session.currency)}</td>
              <td><span className={`phase4-tag ${session.status}`}>{session.status}</span>{session.failure_code && <small>{session.failure_code}</small>}</td>
              <td><code>{session.provider_session_id ?? '—'}</code></td>
              <td>{new Date(session.created_at).toLocaleString()}</td>
            </tr>)}
          </tbody></table></div>
        </section>

        <section className="surface-card commerce-panel">
          <div className="surface-heading"><div><span className="eyebrow-label">IMMUTABLE LEDGER</span><h2>Recent transactions</h2></div><span className="quiet-badge">APPEND-ONLY</span></div>
          <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>TYPE</th><th>AMOUNT</th><th>STATUS</th><th>PROVIDER / WALLET</th><th>REFERENCE</th><th>CREATED</th></tr></thead><tbody>
            {transactions.length === 0 && <tr><td colSpan={6} className="phase4-empty">No ledger entries yet. Transactions appear only after verified provider events.</td></tr>}
            {transactions.map((transaction) => <tr key={transaction.id}>
              <td><strong>{transaction.transaction_type.replaceAll('_', ' ')}</strong><small>{transaction.provider_code}</small></td>
              <td>{formatMoney(transaction.amount_minor, transaction.currency)}</td>
              <td><span className={`phase4-tag ${transaction.status}`}>{transaction.status}</span></td>
              <td>{transaction.wallet_code ? `${transaction.wallet_code} · ${transaction.flow_type ?? '—'}` : transaction.provider_code}</td>
              <td><code>{transaction.provider_reference ?? transaction.settlement_reference ?? '—'}</code></td>
              <td>{new Date(transaction.created_at).toLocaleString()}</td>
            </tr>)}
          </tbody></table></div>
        </section>
      </div>
    </DashboardShell>
  );
}
