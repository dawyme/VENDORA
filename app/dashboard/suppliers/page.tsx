export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../DashboardShell';
import { formatMoney } from '@/lib/commerce/format';
import { supplierProviderCatalog, supplierStatusLabel, supplierCapabilityList } from '@/lib/suppliers/catalog';
import { hasSupplierCredentialVault, supplierLiveModeAllowed, canonicalSupplierWebhookOrigin } from '@/lib/suppliers/config';
import {
  connectSupplierAction, testSupplierConnectionAction, importSupplierCatalogAction,
  syncSupplierInventoryAction,
} from '../supplier-actions';

type Connection = {
  id: string;
  provider_key: string;
  display_name: string;
  supplier_type: string;
  status: string;
  enabled: boolean;
  automatic_sync_enabled: boolean;
  sync_interval_minutes: number | null;
  verified_at: string | null;
  last_sync_at: string | null;
  last_sync_status: string | null;
  last_error: string | null;
  api_mode: string | null;
  region: string | null;
  integration_status: string | null;
  credential_hint: string | null;
  webhook_secret_hint: string | null;
  settings: Record<string, unknown>;
  last_connection_test_at: string | null;
  last_connection_test_ok: boolean | null;
};

type Product = {
  id: string;
  external_product_id: string;
  name: string;
  cost_minor: number | null;
  currency: string | null;
  availability: string;
  imported_at: string;
};

type SyncRun = {
  id: string;
  operation: string;
  status: string;
  items_seen: number;
  items_updated: number;
  attempts: number;
  safe_error: string | null;
  started_at: string;
};

type Log = {
  id: string;
  operation: string;
  level: string;
  message: string;
  created_at: string;
};

type SupplierOrder = {
  id: string;
  external_order_id: string;
  status: string;
  tracking_number: string | null;
  tracking_url: string | null;
  carrier: string | null;
  submitted_at: string;
};

const STATUS_TONE: Record<string, string> = {
  connected: 'connected', pending: 'pending', disconnected: 'disconnected', disabled: 'disabled', error: 'error',
};

export default async function SuppliersPage({ searchParams }: { searchParams: Promise<{ message?: string; saved?: string }> }) {
  const [{ client, organizationName, user, role }, query] = await Promise.all([requireMerchant(), searchParams]);
  const canManage = role === 'owner' || role === 'admin';

  const [connectionsResult, productsResult, syncRunsResult, logsResult, ordersResult, mappingsResult] = await Promise.all([
    client.from('supplier_connections').select('id,provider_key,display_name,supplier_type,status,enabled,automatic_sync_enabled,sync_interval_minutes,verified_at,last_sync_at,last_sync_status,last_error,api_mode,region,integration_status,credential_hint,webhook_secret_hint,settings,last_connection_test_at,last_connection_test_ok').order('created_at', { ascending: false }),
    client.from('supplier_products').select('id,external_product_id,name,cost_minor,currency,availability,imported_at').order('imported_at', { ascending: false }).limit(12),
    client.from('supplier_sync_runs').select('id,operation,status,items_seen,items_updated,attempts,safe_error,started_at').order('started_at', { ascending: false }).limit(10),
    client.from('supplier_operation_logs').select('id,operation,level,message,created_at').order('created_at', { ascending: false }).limit(12),
    client.from('supplier_orders').select('id,external_order_id,status,tracking_number,tracking_url,carrier,submitted_at').order('submitted_at', { ascending: false }).limit(10),
    client.from('supplier_product_mappings').select('merchant_product_id,supplier_variant_id,auto_sync_inventory,auto_submit_orders,updated_at').limit(100),
  ]);
  if (connectionsResult.error || productsResult.error || syncRunsResult.error || logsResult.error || ordersResult.error || mappingsResult.error) {
    throw new Error('Unable to load supplier network.');
  }

  const connections = (connectionsResult.data ?? []) as unknown as Connection[];
  const products = (productsResult.data ?? []) as unknown as Product[];
  const syncRuns = (syncRunsResult.data ?? []) as unknown as SyncRun[];
  const logs = (logsResult.data ?? []) as unknown as Log[];
  const supplierOrders = (ordersResult.data ?? []) as unknown as SupplierOrder[];
  const mappings = mappingsResult.data ?? [];
  const vaultReady = hasSupplierCredentialVault();
  const liveAllowed = supplierLiveModeAllowed();
  const webhookOrigin = canonicalSupplierWebhookOrigin();
  const providerByKey = new Map(supplierProviderCatalog.map((entry) => [entry.providerKey, entry]));

  return (
    <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="Supplier network">
      <section className="page-intro supplier-page-intro">
        <div>
          <span className="eyebrow-label">UNIVERSAL SUPPLIER NETWORK <i /></span>
          <h1>Commerce without <em>lock-in.</em></h1>
          <p>Connect verified suppliers, import their catalogs, synchronize inventory and submit fulfilment orders — all under your tenant’s control.</p>
        </div>
        <div className="supplier-network-badge"><span>⌘</span><small>PROVIDER<br />INDEPENDENT</small></div>
      </section>
      {query.message && <div className="status-toast" role="status"><span>!</span>{query.message}</div>}
      {query.saved && <div className="status-toast success-toast" role="status"><span>✓</span>{query.saved}</div>}
      {!vaultReady && <div className="status-toast" role="status"><span>!</span>The supplier credential vault is not configured on this server, so no supplier credentials can be stored. Catalog and connection records remain available.</div>}

      <section className="supplier-value-strip">
        <div className="supplier-value-art"><span>V</span><i className="supplier-node node-top">↗</i><i className="supplier-node node-bottom">◇</i><i className="supplier-ring ring-one" /><i className="supplier-ring ring-two" /></div>
        <div className="supplier-value-copy">
          <span className="eyebrow-label">YOUR CATALOG. YOUR CHOICE.</span>
          <h2>Switch suppliers without rebuilding your store.</h2>
          <p>Adapter implementations follow each provider’s official API. Connections stay encrypted, tenant-scoped and off until you verify them.</p>
          <div className="supplier-principles"><span><b>01</b> Keep your product IDs</span><span><b>02</b> Choose your providers</span><span><b>03</b> Control synchronization</span></div>
        </div>
        <div className="supplier-value-aside">
          <span className="aside-label">CURRENT STATE</span>
          <strong>{supplierProviderCatalog.length} providers</strong><small>in the adapter catalog</small>
          <strong>{connections.length} connections</strong><small>in {organizationName}</small>
          <strong>{products.length}</strong><small>latest imported products</small>
        </div>
      </section>

      <section className="supplier-workspace-grid">
        <section className="surface-card supplier-directory">
          <div className="surface-heading">
            <div><span className="eyebrow-label">PROVIDER DIRECTORY</span><h2>Adapter catalog</h2></div>
            <span className="quiet-badge">{supplierProviderCatalog.length} ADAPTERS</span>
          </div>
          <p className="supplier-honesty">
            {liveAllowed
              ? 'Live supplier mode is authorized on this server, but a connection is still only live after a verified provider test.'
              : 'Live supplier mode is not authorized on this server. Adapters are implemented and can be exercised with provider-approved sandbox or test credentials.'}
          </p>
          <div className="supplier-provider-list">
            {supplierProviderCatalog.map((entry) => {
              const connection = connections.find((row) => row.provider_key === entry.providerKey);
              return (
                <article className="supplier-provider-card" key={entry.providerKey}>
                  <span className="provider-monogram">{entry.displayName.slice(0, 1)}</span>
                  <div className="provider-main">
                    <strong>{entry.displayName}</strong>
                    <small>{entry.supplierType.replaceAll('_', ' ')} · {supplierStatusLabel(entry.integrationStatus)}</small>
                    <div className="capability-tags">
                      {supplierCapabilityList(entry.capabilities).map((capability) => <span key={capability}>{capability}</span>)}
                    </div>
                    {entry.notes && <p className="provider-note">{entry.notes}</p>}
                  </div>
                  {connection ? (
                    <Link className="button-secondary" href={`/dashboard/suppliers/${connection.id}`}>Manage ↗</Link>
                  ) : canManage ? (
                    <details className="provider-connect">
                      <summary>Connect</summary>
                      <form action={connectSupplierAction} className="provider-connect-form">
                        <input type="hidden" name="provider_key" value={entry.providerKey} />
                        <label>Display name<input name="display_name" maxLength={100} defaultValue={entry.displayName} /></label>
                        {entry.credentialFields.map((fieldDef) => (
                          <label key={fieldDef.key}>{fieldDef.label}
                            <input
                              name={`credential_${fieldDef.key}`}
                              type={fieldDef.secret ? 'password' : 'text'}
                              autoComplete="off"
                              required={fieldDef.required}
                              placeholder={fieldDef.secret ? 'Encrypted before storage' : fieldDef.help}
                            />
                            <small>{fieldDef.help}</small>
                          </label>
                        ))}
                        <label>API mode
                          <select name="api_mode" defaultValue={entry.apiMode === 'both' ? 'test' : entry.apiMode}>
                            <option value="test">Test / sandbox</option>
                            <option value="live">Live</option>
                          </select>
                        </label>
                        {entry.apiMode === 'both' && (
                          <label>Base URL<input name="baseUrl" placeholder="https://supplier.example/api" /></label>
                        )}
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
                </article>
              );
            })}
          </div>
        </section>

        <section className="surface-card supplier-connections-card">
          <div className="surface-heading"><div><span className="eyebrow-label">CONNECTIONS</span><h2>Your suppliers</h2></div><span className="activity-count">{connections.length} records</span></div>
          {connections.length ? (
            <div className="supplier-connection-list">
              {connections.map((connection) => {
                const entry = providerByKey.get(connection.provider_key);
                return (
                  <article key={connection.id} className="supplier-connection-row">
                    <span className="connection-symbol">↗</span>
                    <div>
                      <strong>{connection.display_name}</strong>
                      <small>{connection.supplier_type.replaceAll('_', ' ')} · {connection.provider_key} · {connection.api_mode ?? 'unspecified mode'}</small>
                      <small className="connection-sync-time">
                        {connection.last_connection_test_at
                          ? `Last test ${new Date(connection.last_connection_test_at).toLocaleString()}: ${connection.last_connection_test_ok ? 'verified' : 'failed'}`
                          : 'Not tested'}
                        {connection.last_sync_at ? ` · Last sync ${new Date(connection.last_sync_at).toLocaleString()}` : ''}
                      </small>
                      {connection.last_error && <p className="safe-error-note">{connection.last_error}</p>}
                    </div>
                    <span className={`store-status ${STATUS_TONE[connection.status] ?? 'pending'}`}><i />{connection.status}</span>
                    {canManage && (
                      <div className="connection-actions">
                        <form action={testSupplierConnectionAction}>
                          <input type="hidden" name="connection_id" value={connection.id} />
                          <button className="button-secondary" type="submit">Test</button>
                        </form>
                        <form action={importSupplierCatalogAction}>
                          <input type="hidden" name="connection_id" value={connection.id} />
                          <button className="button-secondary" type="submit" disabled={!entry?.capabilities.catalogImport}>Import catalog</button>
                        </form>
                        <form action={syncSupplierInventoryAction}>
                          <input type="hidden" name="connection_id" value={connection.id} />
                          <button className="button-secondary" type="submit" disabled={!entry?.capabilities.inventorySync}>Sync inventory</button>
                        </form>
                        <Link className="button-secondary" href={`/dashboard/suppliers/${connection.id}`}>Settings ↗</Link>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="connections-empty">
              <span className="connections-empty-symbol">○</span>
              <p>No connected suppliers yet.</p>
              <small>Choose an adapter above, store its credentials encrypted, then run a connection test. Automation stays off until you enable it.</small>
            </div>
          )}
        </section>

        <section className="surface-card supplier-data-card">
          <div className="surface-heading"><div><span className="eyebrow-label">CATALOG IMPORTS</span><h2>Supplier catalog</h2></div><span className="catalog-count">{products.length} latest</span></div>
          {products.length ? (
            <div className="supplier-catalog-list">
              {products.map((product) => (
                <article className="supplier-catalog-row" key={product.id}>
                  <div>
                    <strong>{product.name}</strong>
                    <small>{product.external_product_id} · {product.availability}</small>
                  </div>
                  <span className="supplier-catalog-price">{formatMoney(product.cost_minor, product.currency ?? 'USD')}</span>
                </article>
              ))}
            </div>
          ) : (
            <div className="catalog-empty-compact"><span>◇</span><div><strong>Your supplier catalog is ready for its first import.</strong><small>Connect a provider and run “Import catalog” to normalize products and variants into your tenant.</small></div></div>
          )}
          <div className="supplier-data-footer">
            <span>PRODUCTS STAY MAPPED TO YOUR VENDORA IDs</span>
            <span>{mappings.length} MAPPINGS</span>
          </div>
        </section>

        <section className="surface-card supplier-sync-card">
          <div className="surface-heading"><div><span className="eyebrow-label">SYNCHRONIZATION</span><h2>Sync history</h2></div><span className="sync-default-label"><i /> AUTOMATION OFF BY DEFAULT</span></div>
          {syncRuns.length ? (
            <div className="sync-history-list">
              {syncRuns.map((run) => (
                <article className="sync-history-row" key={run.id}>
                  <span className={`sync-state-dot ${run.status}`} />
                  <div>
                    <strong>{run.operation.replaceAll('_', ' ')}</strong>
                    <small>{run.items_updated} updated of {run.items_seen} checked · {run.attempts} attempt{run.attempts === 1 ? '' : 's'}</small>
                    {run.safe_error && <p>{run.safe_error}</p>}
                  </div>
                  <span className={`sync-status-label ${run.status}`}>{run.status}</span>
                  <time dateTime={run.started_at}>{new Date(run.started_at).toLocaleString()}</time>
                </article>
              ))}
            </div>
          ) : (
            <div className="sync-empty-state"><span className="sync-empty-symbol">↻</span><div><strong>No sync runs yet.</strong><small>Manual sync and explicit schedules appear here. Scheduled sync is disabled unless a merchant opts in.</small></div></div>
          )}
        </section>

        <section className="surface-card supplier-data-card">
          <div className="surface-heading"><div><span className="eyebrow-label">SUPPLIER ORDERS</span><h2>Fulfilment submissions</h2></div><span className="catalog-count">{supplierOrders.length} latest</span></div>
          {supplierOrders.length ? (
            <div className="supplier-catalog-list">
              {supplierOrders.map((order) => (
                <article className="supplier-catalog-row" key={order.id}>
                  <div>
                    <strong>{order.external_order_id}</strong>
                    <small>{order.status}{order.tracking_number ? ` · ${order.tracking_number}` : ''}{order.carrier ? ` · ${order.carrier}` : ''}</small>
                  </div>
                  <span className="sync-status-label">{order.status}</span>
                </article>
              ))}
            </div>
          ) : <div className="catalog-empty-compact"><span>◇</span><div><strong>No supplier orders submitted.</strong><small>Map a merchant variant to a supplier variant, then submit a verified paid order from its order page.</small></div></div>}
        </section>

        <section className="surface-card supplier-sync-card">
          <div className="surface-heading"><div><span className="eyebrow-label">OPERATION LOGS</span><h2>Recent activity</h2></div><span className="quiet-badge">SAFE MESSAGES ONLY</span></div>
          {logs.length ? (
            <div className="supplier-log-list">
              {logs.map((log) => (
                <article className={`supplier-log-row ${log.level}`} key={log.id}>
                  <span className="supplier-log-level">{log.level}</span>
                  <div>
                    <strong>{log.operation.replaceAll('_', ' ')}</strong>
                    <small>{log.message}</small>
                  </div>
                  <time dateTime={log.created_at}>{new Date(log.created_at).toLocaleString()}</time>
                </article>
              ))}
            </div>
          ) : <div className="sync-empty-state"><span className="sync-empty-symbol">◈</span><div><strong>No supplier activity logged.</strong><small>Connection tests, imports and order submissions write bounded, non-sensitive log entries.</small></div></div>}
        </section>
      </section>

      <div className="supplier-security-footer">
        <span>◈</span>
        <p>Supplier work stays server-side. API tokens are AES-256-GCM encrypted, never returned to the browser, and every write is re-validated against organization membership. {webhookOrigin ? `Webhook endpoint: ${webhookOrigin}/api/suppliers/webhook/<connection>` : 'Configure a canonical origin to publish webhook URLs.'}</p>
        <Link href="/dashboard/suppliers/marketplace">Supplier Marketplace ↗</Link>
      </div>
    </DashboardShell>
  );
}
