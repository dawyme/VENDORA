export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../../DashboardShell';
import { supplierProviderCatalog, supplierStatusLabel, supplierCapabilityList } from '@/lib/suppliers/catalog';
import { hasSupplierCredentialVault, supplierLiveModeAllowed, canonicalSupplierWebhookOrigin } from '@/lib/suppliers/config';
import { connectSupplierAction } from '../../supplier-actions';

const STATUS_ORDER = ['live_and_verified', 'adapter_implemented', 'sandbox_tested', 'foundation', 'partnership_required', 'unsupported'];

export default async function SupplierMarketplacePage({ searchParams }: { searchParams: Promise<{ message?: string; saved?: string }> }) {
  const [{ organizationName, user, role }, query] = await Promise.all([requireMerchant(), searchParams]);
  const canManage = role === 'owner' || role === 'admin';
  const vaultReady = hasSupplierCredentialVault();
  const liveAllowed = supplierLiveModeAllowed();
  const webhookOrigin = canonicalSupplierWebhookOrigin();
  const providers = [...supplierProviderCatalog].sort((a, b) => STATUS_ORDER.indexOf(a.integrationStatus) - STATUS_ORDER.indexOf(b.integrationStatus));

  return (
    <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="Supplier Marketplace">
      <section className="page-intro supplier-page-intro">
        <div>
          <span className="eyebrow-label">SUPPLIER MARKETPLACE <i /></span>
          <h1>Find a supplier, <em>keep your brand.</em></h1>
          <p>Compare adapter capabilities, regions and currencies. Connect a provider with encrypted credentials; Vendora never invents a live integration.</p>
        </div>
        <div className="supplier-network-badge"><span>◇</span><small>MERCHANT<br />MARKETPLACE</small></div>
      </section>
      {query.message && <div className="status-toast" role="status"><span>!</span>{query.message}</div>}
      {query.saved && <div className="status-toast success-toast" role="status"><span>✓</span>{query.saved}</div>}
      {!vaultReady && <div className="status-toast" role="status"><span>!</span>The supplier credential vault is not configured on this server. Provider details are visible, but connections cannot be saved.</div>}

      <section className="supplier-marketplace-hero">
        <div>
          <span className="eyebrow-label">HONEST BY DESIGN</span>
          <h2>Capability is declared, not implied.</h2>
          <p>Every adapter lists exactly which operations it implements. A provider that requires partnership approval stays visibly marked. {liveAllowed ? 'Live supplier mode is authorized on this server.' : 'Live supplier mode is not authorized on this server.'}</p>
        </div>
        <div className="supplier-marketplace-stats">
          <div><small>ADAPTERS</small><strong>{providers.length}</strong></div>
          <div><small>PRINT-ON-DEMAND</small><strong>{providers.filter((entry) => entry.supplierType === 'print_on_demand').length}</strong></div>
          <div><small>DROPSHIPPING</small><strong>{providers.filter((entry) => entry.supplierType === 'dropshipping').length}</strong></div>
          <div><small>TRINIDAD & TOBAGO</small><strong>{providers.filter((entry) => entry.regions.includes('TT')).length}</strong></div>
        </div>
      </section>

      <section className="supplier-marketplace-grid">
        {providers.map((entry) => (
          <article className={`marketplace-card marketplace-card-${entry.supplierType}`} key={entry.providerKey}>
            <header className="marketplace-card-head">
              <span className="provider-monogram">{entry.displayName.slice(0, 1)}</span>
              <div>
                <h2>{entry.displayName}</h2>
                <small>{entry.supplierType.replaceAll('_', ' ')} · {entry.regions.join(', ')}</small>
              </div>
              <span className={`marketplace-status marketplace-status-${entry.integrationStatus}`}>{supplierStatusLabel(entry.integrationStatus)}</span>
            </header>
            <p className="marketplace-summary">{entry.summary}</p>
            <div className="capability-tags">
              {supplierCapabilityList(entry.capabilities).map((capability) => <span key={capability}>{capability}</span>)}
            </div>
            <dl className="marketplace-facts">
              <div><dt>Currencies</dt><dd>{entry.currencies.join(', ') || '—'}</dd></div>
              <div><dt>API mode</dt><dd>{entry.apiMode === 'both' ? 'Test & live' : entry.apiMode}</dd></div>
              <div><dt>Credentials</dt><dd>{entry.credentialFields.map((field) => field.label).join(', ') || 'None'}</dd></div>
              <div><dt>Partnership</dt><dd>{entry.requiresPartnership ? 'Required' : 'Open'}</dd></div>
            </dl>
            {entry.notes && <p className="provider-note">{entry.notes}</p>}
            {entry.dependencies && <p className="marketplace-dependencies"><strong>Dependencies:</strong> {entry.dependencies}</p>}
            {canManage ? (
              <details className="provider-connect">
                <summary>Connect {entry.displayName}</summary>
                <form action={connectSupplierAction} className="provider-connect-form">
                  <input type="hidden" name="provider_key" value={entry.providerKey} />
                  <label>Display name<input name="display_name" maxLength={100} defaultValue={entry.displayName} /></label>
                  {entry.credentialFields.map((fieldDef) => (
                    <label key={fieldDef.key}>{fieldDef.label}
                      <input name={`credential_${fieldDef.key}`} type={fieldDef.secret ? 'password' : 'text'} autoComplete="off" required={fieldDef.required} />
                      <small>{fieldDef.help}</small>
                    </label>
                  ))}
                  <label>API mode
                    <select name="api_mode" defaultValue={entry.apiMode === 'both' ? 'test' : entry.apiMode}>
                      <option value="test">Test / sandbox</option>
                      <option value="live">Live</option>
                    </select>
                  </label>
                  {entry.apiMode === 'both' && <label>Base URL<input name="baseUrl" placeholder="https://supplier.example/api" /></label>}
                  <label>Region<input name="region" maxLength={80} defaultValue={entry.regions[0] ?? ''} /></label>
                  {entry.capabilitiesConfigurable && (
                    <>
                      <label>Products endpoint<input name="endpoint_products" placeholder="/products" /></label>
                      <label>Product endpoint<input name="endpoint_product" placeholder="/products/{id}" /></label>
                      <label>Inventory endpoint<input name="endpoint_inventory" placeholder="/inventory/{id}" /></label>
                      <label>Orders endpoint<input name="endpoint_orders" placeholder="/orders" /></label>
                      <label>Order endpoint<input name="endpoint_order" placeholder="/orders/{id}" /></label>
                      <label>Cancel endpoint<input name="endpoint_cancel" placeholder="/orders/{id}/cancel" /></label>
                    </>
                  )}
                  <label>Webhook secret<input name="webhook_secret" type="password" autoComplete="off" placeholder="Optional shared secret" /></label>
                  <button className="button-primary" type="submit" disabled={!vaultReady || (entry.requiresPartnership && entry.integrationStatus === 'partnership_required')}>
                    Save encrypted connection
                  </button>
                </form>
              </details>
            ) : <button className="button-disabled" type="button" disabled>Owner / admin</button>}
            <a className="text-action" href={entry.docsUrl} rel="noreferrer" target="_blank">Provider documentation ↗</a>
          </article>
        ))}
      </section>

      <section className="surface-card commerce-panel" style={{ marginTop: 16 }}>
        <div className="surface-heading"><div><span className="eyebrow-label">TRINIDAD & TOBAGO SUPPLIER NETWORK</span><h2>Local integration path</h2></div></div>
        <p className="phase4-note">
          The TT regional adapter is built for Trinidad and Tobago suppliers that expose a compatible JSON REST API. Configure the supplier base URL and endpoint paths per connection;
          capabilities are enabled only for endpoints you configure. Vendora does not manufacture a supplier endpoint, and no TT supplier credential is included or implied.
        </p>
        {webhookOrigin && <p className="phase4-note"><strong>Webhook base:</strong> <code>{webhookOrigin}/api/suppliers/webhook/&lt;connection-id&gt;</code></p>}
      </section>

      <div className="supplier-security-footer">
        <span>◈</span>
        <p>The marketplace is a catalog and connection workflow, not a promise of live provider access. Each connection is encrypted, tenant-isolated and tested before automation is enabled.</p>
        <Link href="/dashboard/suppliers">Back to supplier network ↗</Link>
      </div>
    </DashboardShell>
  );
}
