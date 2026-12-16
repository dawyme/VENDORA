export const dynamic = 'force-dynamic';

import { requirePlatformAdmin } from '@/lib/platform-admin';
import { PROVIDER_STATUSES, PROVIDER_STATUS_LABELS, type ProviderIntegrationStatus } from '@/lib/payments/types';
import { updateProviderDirectoryStatusAction } from '../provider-actions';

type DirectoryProvider = {
  code: string;
  display_name: string;
  provider_kind: string;
  region: string;
  merchant_countries: string[];
  customer_countries: string[];
  currencies: string[];
  payment_methods: string[];
  flows: string[];
  refund_support: string;
  settlement_support: string;
  sandbox_access: string;
  production_access: string;
  integration_status: ProviderIntegrationStatus;
  adapter_profile: string;
  webhook_profile: string;
  session_profile: string;
  docs_url: string;
  regulatory_url: string | null;
  onboarding: string;
  dependencies: string;
  notes: string;
  health_status: string;
  last_health_checked_at: string | null;
  merchant_connections: number;
  enabled_merchant_connections: number;
};
type DirectoryWallet = {
  code: string;
  display_name: string;
  provider_code: string;
  wallet_kind: string;
  region: string;
  merchant_countries: string[];
  customer_countries: string[];
  currencies: string[];
  flows: string[];
  refund_support: string;
  integration_status: ProviderIntegrationStatus;
  requires_processor: boolean;
  processor_codes: string[];
  docs_url: string;
  notes: string;
};
type Directory = {
  providers: DirectoryProvider[];
  wallets: DirectoryWallet[];
  status_counts: Record<string, number>;
  generated_at: string;
};

function list(values: string[] | undefined): string {
  return values?.length ? values.join(', ') : '—';
}

export default async function AdminProviderDirectoryPage({ searchParams }: { searchParams: Promise<{ message?: string; saved?: string }> }) {
  const [{ client, role }, query] = await Promise.all([requirePlatformAdmin(), searchParams]);
  const { data, error } = await client.rpc('get_payment_provider_directory');
  if (error || !data || typeof data !== 'object') throw new Error('Unable to load the Admin Provider Directory.');
  const directory = data as Directory;
  const providers = directory.providers ?? [];
  const wallets = directory.wallets ?? [];
  const canManage = role === 'SUPER_ADMIN' || role === 'PLATFORM_ADMIN';

  return (
    <>
      <section className="admin-page-heading">
        <div>
          <span className="admin-eyebrow">PLATFORM PROVIDER DIRECTORY</span>
          <h1>Integrations, <em>accountable.</em></h1>
          <p>Official capability matrix, exact dependency statuses, integration health and merchant-connection counts. A directory entry never creates live connectivity.</p>
        </div>
        <span className="admin-count-stamp">{providers.length} PROVIDERS · {wallets.length} WALLETS</span>
      </section>
      {query.message && <div className="status-toast" role="status"><span>!</span>{query.message}</div>}
      {query.saved && <div className="status-toast success-toast" role="status"><span>✓</span>{query.saved}</div>}

      <section className="phase4-grid">
        {PROVIDER_STATUSES.map((status) => <article className="phase4-metric" key={status}>
          <small>{PROVIDER_STATUS_LABELS[status]}</small>
          <strong>{directory.status_counts?.[status] ?? 0}</strong>
          <span>{status === 'live_and_verified' ? 'adapter + verified webhook required' : 'dependency-honest state'}</span>
        </article>)}
      </section>

      <section className="admin-panel" style={{ marginTop: 16 }}>
        <div className="admin-panel-heading"><div><span className="admin-eyebrow">EXACT STATUS VOCABULARY</span><h2>Provider capability & health</h2><p>Only these seven statuses are used. Stripe is one option among many, never the default.</p></div><span className="quiet-badge">NO SECRET VALUES SHOWN</span></div>
        <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr>
          <th>PROVIDER</th><th>TYPE / REGION</th><th>MERCHANT / CUSTOMER</th><th>CURRENCIES</th><th>METHODS / FLOWS</th><th>REFUND / SETTLEMENT</th><th>STATUS / HEALTH</th><th>INTEGRATION</th><th>SOURCES / DEPENDENCIES</th>
        </tr></thead><tbody>
          {providers.map((provider) => <tr key={provider.code}>
            <td><strong>{provider.display_name}</strong><small><code>{provider.code}</code></small></td>
            <td>{provider.provider_kind.replaceAll('_', ' ')}<small>{provider.region}</small></td>
            <td>{list(provider.merchant_countries)}<small>{list(provider.customer_countries)}</small></td>
            <td>{list(provider.currencies)}</td>
            <td>{list(provider.payment_methods)}<small>{list(provider.flows)}</small></td>
            <td>{provider.refund_support}<small>{provider.settlement_support}</small></td>
            <td>
              <span className={`phase4-tag ${provider.integration_status === 'live_and_verified' ? 'succeeded' : provider.integration_status === 'sandbox_tested' ? 'succeeded' : 'pending'}`}>
                {PROVIDER_STATUS_LABELS[provider.integration_status]}
              </span>
              <small>{provider.health_status} · {provider.enabled_merchant_connections}/{provider.merchant_connections} connections enabled</small>
            </td>
            <td><code>{provider.adapter_profile}</code><small><code>{provider.webhook_profile}</code> / <code>{provider.session_profile}</code></small></td>
            <td>
              <a href={provider.docs_url} target="_blank" rel="noreferrer">Docs ↗</a>
              {provider.regulatory_url && <a href={provider.regulatory_url} target="_blank" rel="noreferrer"> · Regulatory ↗</a>}
              <small>{provider.dependencies || provider.onboarding}</small>
            </td>
          </tr>)}
        </tbody></table></div>
      </section>

      <section className="admin-panel" style={{ marginTop: 16 }}>
        <div className="admin-panel-heading"><div><span className="admin-eyebrow">EXTERNAL WALLET LAYER</span><h2>International & Caribbean wallets</h2><p>Discovery, eligibility and processor dependencies. These are external provider wallets, not VENDORA stored value.</p></div></div>
        <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>WALLET</th><th>KIND / REGION</th><th>MERCHANT</th><th>CUSTOMER</th><th>CURRENCIES</th><th>FLOWS</th><th>REFUND</th><th>STATUS</th><th>PROCESSOR</th><th>SOURCE</th></tr></thead><tbody>
          {wallets.map((wallet) => <tr key={wallet.code}>
            <td><strong>{wallet.display_name}</strong><small><code>{wallet.code}</code></small></td>
            <td>{wallet.wallet_kind.replaceAll('_', ' ')}<small>{wallet.region}</small></td>
            <td>{list(wallet.merchant_countries)}</td>
            <td>{list(wallet.customer_countries)}</td>
            <td>{list(wallet.currencies)}</td>
            <td>{list(wallet.flows)}</td>
            <td>{wallet.refund_support}</td>
            <td><span className="phase4-tag pending">{PROVIDER_STATUS_LABELS[wallet.integration_status]}</span></td>
            <td>{wallet.requires_processor ? list(wallet.processor_codes) : 'Standalone / provider account'}</td>
            <td><a href={wallet.docs_url} target="_blank" rel="noreferrer">Docs ↗</a><small>{wallet.notes}</small></td>
          </tr>)}
        </tbody></table></div>
      </section>

      <section className="admin-panel" style={{ marginTop: 16 }}>
        <div className="admin-panel-heading"><div><span className="admin-eyebrow">AUDITED STATUS CHANGE</span><h2>Update directory status</h2><p>Changes are recorded in an append-only event table. Live and verified is blocked unless an adapter, verified webhook profile and checkout-session profile exist.</p></div><span className="quiet-badge">{role}</span></div>
        {canManage ? <form action={updateProviderDirectoryStatusAction} className="phase4-form-grid">
          <label>Provider<select name="provider_code" required>{providers.map((provider) => <option key={provider.code} value={provider.code}>{provider.display_name}</option>)}</select></label>
          <label>Status<select name="status" required>{PROVIDER_STATUSES.map((status) => <option key={status} value={status}>{PROVIDER_STATUS_LABELS[status]}</option>)}</select></label>
          <label>Integration health<select name="health_status" defaultValue="unconfigured"><option value="healthy">Healthy</option><option value="degraded">Degraded</option><option value="unconfigured">Unconfigured</option><option value="unavailable">Unavailable</option></select></label>
          <label className="phase4-wide">Reason<input name="reason" minLength={3} maxLength={500} required placeholder="Official approval, sandbox verification, partnership dependency…" /></label>
          <button className="button-primary" type="submit">Update status</button>
        </form> : <p className="phase4-note">Read-only access.</p>}
        <p className="phase4-note">
          This action does not change platform-admin privileges, create credentials, deploy to Production or perform a live transaction. Production data, schema and migrations remain untouched.
        </p>
      </section>
    </>
  );
}
