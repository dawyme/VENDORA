export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../../DashboardShell';
import { formatMoney } from '@/lib/commerce/format';
import { isUuid } from '@/lib/commerce/primitives.mjs';
import { getSupplierCatalogEntry, supplierStatusLabel, supplierCapabilityList } from '@/lib/suppliers/catalog';
import { hasSupplierCredentialVault, supplierLiveModeAllowed, canonicalSupplierWebhookOrigin } from '@/lib/suppliers/config';
import { getSupplierConnection } from '@/lib/suppliers/data';
import {
  updateSupplierConnectionAction, deleteSupplierConnectionAction, testSupplierConnectionAction,
  importSupplierCatalogAction, syncSupplierInventoryAction, submitSupplierOrderAction,
  syncSupplierOrderAction, cancelSupplierOrderAction,
} from '../../supplier-actions';

type Product = {
  id: string;
  external_product_id: string;
  name: string;
  cost_minor: number | null;
  currency: string | null;
  availability: string;
  imported_at: string;
};

type Variant = {
  id: string;
  external_variant_id: string;
  name: string;
  sku: string | null;
  cost_minor: number | null;
  currency: string | null;
  inventory_quantity: number | null;
  availability: string;
};

type Mapping = {
  merchant_product_id: string;
  supplier_variant_id: string;
  auto_sync_inventory: boolean;
  auto_submit_orders: boolean;
  price_rule: Record<string, unknown>;
};

type Log = { id: string; operation: string; level: string; message: string; created_at: string };
type SyncRun = { id: string; operation: string; status: string; items_seen: number; items_updated: number; attempts: number; safe_error: string | null; started_at: string };
type SupplierOrder = { id: string; order_id: string; external_order_id: string; status: string; tracking_number: string | null; tracking_url: string | null; carrier: string | null; submitted_at: string };
type Order = { id: string; order_number: string; payment_status: string; order_status: string; currency: string; total_minor: number };

export default async function SupplierConnectionPage({ params, searchParams }: {
  params: Promise<{ connectionId: string }>;
  searchParams: Promise<{ message?: string; saved?: string }>;
}) {
  const [{ connectionId }, query] = await Promise.all([params, searchParams]);
  const { client, organizationId, organizationName, user, role } = await requireMerchant();
  const canManage = role === 'owner' || role === 'admin';
  if (!isUuid(connectionId)) notFound();
  const connectionRow = await getSupplierConnection(client, connectionId, organizationId);
  if (!connectionRow) notFound();
  const entry = getSupplierCatalogEntry(connectionRow.provider_key);
  const vaultReady = hasSupplierCredentialVault();
  const liveAllowed = supplierLiveModeAllowed();
  const webhookOrigin = canonicalSupplierWebhookOrigin();

  const [productsResult, mappingsResult, logsResult, syncRunsResult, ordersResult, payableOrdersResult] = await Promise.all([
    client.from('supplier_products').select('id,external_product_id,name,cost_minor,currency,availability,imported_at').eq('connection_id', connectionId).order('imported_at', { ascending: false }).limit(20),
    client.from('supplier_product_mappings').select('merchant_product_id,supplier_variant_id,auto_sync_inventory,auto_submit_orders,price_rule').eq('organization_id', connectionRow.organization_id).limit(100),
    client.from('supplier_operation_logs').select('id,operation,level,message,created_at').eq('connection_id', connectionId).order('created_at', { ascending: false }).limit(15),
    client.from('supplier_sync_runs').select('id,operation,status,items_seen,items_updated,attempts,safe_error,started_at').eq('connection_id', connectionId).order('started_at', { ascending: false }).limit(10),
    client.from('supplier_orders').select('id,order_id,external_order_id,status,tracking_number,tracking_url,carrier,submitted_at').eq('connection_id', connectionId).order('submitted_at', { ascending: false }).limit(10),
    client.from('orders').select('id,order_number,payment_status,order_status,currency,total_minor').eq('organization_id', connectionRow.organization_id).eq('payment_status', 'paid').order('created_at', { ascending: false }).limit(20),
  ]);
  if (productsResult.error || mappingsResult.error || logsResult.error || syncRunsResult.error || ordersResult.error || payableOrdersResult.error) {
    throw new Error('Unable to load supplier connection details.');
  }

  const products = (productsResult.data ?? []) as unknown as Product[];
  const mappings = (mappingsResult.data ?? []) as unknown as Mapping[];
  const logs = (logsResult.data ?? []) as unknown as Log[];
  const syncRuns = (syncRunsResult.data ?? []) as unknown as SyncRun[];
  const supplierOrders = (ordersResult.data ?? []) as unknown as SupplierOrder[];
  const payableOrders = (payableOrdersResult.data ?? []) as unknown as Order[];
  const variantIds = mappings.map((mapping) => mapping.supplier_variant_id);
  const variantsResult = variantIds.length
    ? await client.from('supplier_variants').select('id,external_variant_id,name,sku,cost_minor,currency,inventory_quantity,availability').in('id', variantIds)
    : { data: [], error: null };
  const variants = (variantsResult.data ?? []) as unknown as Variant[];
  const variantById = new Map(variants.map((variant) => [variant.id, variant]));

  return (
    <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="Supplier connection">
      <section className="page-intro">
        <div>
          <span className="eyebrow-label">CONNECTION <i /></span>
          <h1>{connectionRow.display_name} <em>·</em> <span className="context-muted">{connectionRow.provider_key}</span></h1>
          <p>{entry?.summary ?? 'Supplier connection.'} Status: {connectionRow.status}{connectionRow.integration_status ? ` · ${supplierStatusLabel(connectionRow.integration_status as import('@/lib/suppliers/types').SupplierIntegrationStatus)}` : ''}.</p>
        </div>
        <div className="intro-actions">
          <Link className="button-secondary" href="/dashboard/suppliers">← Supplier network</Link>
          <Link className="button-secondary" href="/dashboard/suppliers/marketplace">Marketplace ↗</Link>
        </div>
      </section>
      {query.message && <div className="status-toast" role="status"><span>!</span>{query.message}</div>}
      {query.saved && <div className="status-toast success-toast" role="status"><span>✓</span>{query.saved}</div>}

      <section className="phase4-grid">
        <article className="phase4-metric"><small>Status</small><strong>{connectionRow.status}</strong><span>{connectionRow.enabled ? 'enabled' : 'disabled'}</span></article>
        <article className="phase4-metric"><small>API mode</small><strong>{connectionRow.api_mode ?? 'unspecified'}</strong><span>{liveAllowed ? 'live authorized' : 'live not authorized'}</span></article>
        <article className="phase4-metric"><small>Products</small><strong>{products.length}</strong><span>latest 20</span></article>
        <article className="phase4-metric"><small>Mappings</small><strong>{mappings.length}</strong><span>merchant variants</span></article>
      </section>

      {!vaultReady && <div className="status-toast" role="status"><span>!</span>The supplier credential vault is not configured. Credential fields cannot be saved.</div>}

      <div className="phase4-two-col">
        <section className="surface-card commerce-panel">
          <div className="surface-heading"><div><span className="eyebrow-label">CONNECTION SETTINGS</span><h2>Configuration</h2></div><span className="quiet-badge">{canManage ? 'OWNER / ADMIN' : 'READ ONLY'}</span></div>
          {canManage ? (
            <form action={updateSupplierConnectionAction} className="phase4-form-grid">
              <input type="hidden" name="connection_id" value={connectionId} />
              <label className="phase4-wide">Display name<input name="display_name" defaultValue={connectionRow.display_name} maxLength={100} /></label>
              <label>API mode
                <select name="api_mode" defaultValue={connectionRow.api_mode ?? 'test'}>
                  <option value="test">Test / sandbox</option>
                  <option value="live">Live</option>
                </select>
              </label>
              <label>Region<input name="region" defaultValue={connectionRow.region ?? ''} maxLength={80} /></label>
              <label>Sync interval (minutes)<input name="sync_interval_minutes" type="number" min={60} max={10080} defaultValue={connectionRow.sync_interval_minutes ?? 720} /></label>
              <label><input type="checkbox" name="enabled" value="true" defaultChecked={connectionRow.enabled} style={{ minHeight: 'auto' }} /> Enabled</label>
              <label><input type="checkbox" name="automatic_sync_enabled" value="true" defaultChecked={connectionRow.automatic_sync_enabled} style={{ minHeight: 'auto' }} /> Automatic catalog sync</label>
              {entry?.credentialFields.map((fieldDef) => (
                <label key={fieldDef.key} className="phase4-wide">{fieldDef.label}
                  <input name={`credential_${fieldDef.key}`} type="password" autoComplete="off" placeholder={connectionRow.credential_hint ?? 'Leave blank to keep the stored credential'} />
                </label>
              ))}
              <label className="phase4-wide">Webhook secret
                <input name="webhook_secret" type="password" autoComplete="off" placeholder={connectionRow.webhook_secret_hint ?? 'Leave blank to keep the stored secret'} />
              </label>
              <button className="button-primary" type="submit">Save connection</button>
            </form>
          ) : <p className="phase4-note">Only owners and admins can change supplier settings.</p>}
          {canManage && (
            <form action={deleteSupplierConnectionAction} style={{ marginTop: 12 }}>
              <input type="hidden" name="connection_id" value={connectionId} />
              <button className="button-outline-danger" type="submit">Delete connection</button>
            </form>
          )}
        </section>

        <section className="surface-card commerce-panel">
          <div className="surface-heading"><div><span className="eyebrow-label">OPERATIONS</span><h2>Run an operation</h2></div><span className="quiet-badge">LOGGED</span></div>
          <div className="phase4-stack">
            <form action={testSupplierConnectionAction} className="field-grid">
              <input type="hidden" name="connection_id" value={connectionId} />
              <button className="button-primary" type="submit">Test connection</button>
            </form>
            <form action={importSupplierCatalogAction} className="field-grid">
              <input type="hidden" name="connection_id" value={connectionId} />
              <button className="button-secondary" type="submit" disabled={!entry?.capabilities.catalogImport}>Import catalog (up to 20 pages)</button>
            </form>
            <form action={syncSupplierInventoryAction} className="field-grid">
              <input type="hidden" name="connection_id" value={connectionId} />
              <button className="button-secondary" type="submit" disabled={!entry?.capabilities.inventorySync}>Sync inventory for mapped variants</button>
            </form>
            {entry && webhookOrigin && (
              <div className="commerce-kv">
                <div><small>Webhook endpoint</small><code>{webhookOrigin}/api/suppliers/webhook/{connectionId}</code></div>
                <div><small>Verified</small><span>{connectionRow.verified_at ? new Date(connectionRow.verified_at).toLocaleString() : 'Not yet verified'}</span></div>
                <div><small>Capabilities</small><span>{supplierCapabilityList(entry.capabilities).join(', ') || 'None configured'}</span></div>
              </div>
            )}
          </div>
        </section>
      </div>

      {canManage && payableOrders.length > 0 && entry?.capabilities.orderSubmission && (
        <section className="surface-card commerce-panel" style={{ marginTop: 16 }}>
          <div className="surface-heading"><div><span className="eyebrow-label">ORDER SUBMISSION</span><h2>Submit a verified paid order</h2></div><span className="quiet-badge">PAID ORDERS ONLY</span></div>
          <form action={submitSupplierOrderAction} className="field-grid">
            <input type="hidden" name="connection_id" value={connectionId} />
            <label>Order
              <select name="order_id" required>
                <option value="">Select a paid order…</option>
                {payableOrders.map((order) => (
                  <option value={order.id} key={order.id}>{order.order_number} · {formatMoney(order.total_minor, order.currency)}</option>
                ))}
              </select>
            </label>
            <button className="button-primary" type="submit">Submit to supplier</button>
          </form>
          <p className="phase4-note">Only verified, paid, non-refunded, non-cancelled orders can be submitted. Supplier order submission uses an idempotency key so retries never duplicate a fulfilment.</p>
        </section>
      )}

      <section className="surface-card commerce-panel" style={{ marginTop: 16 }}>
        <div className="surface-heading"><div><span className="eyebrow-label">CATALOG</span><h2>Imported products</h2></div><span className="quiet-badge">{products.length} LATEST</span></div>
        <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>PRODUCT</th><th>EXTERNAL ID</th><th>COST</th><th>AVAILABILITY</th></tr></thead><tbody>
          {products.length === 0 && <tr><td colSpan={4} className="phase4-empty">No products imported yet. Run “Import catalog”.</td></tr>}
          {products.map((product) => (
            <tr key={product.id}>
              <td><strong>{product.name}</strong></td>
              <td><code>{product.external_product_id}</code></td>
              <td>{formatMoney(product.cost_minor, product.currency ?? 'USD')}</td>
              <td><span className={`phase4-tag ${product.availability === 'available' ? 'succeeded' : 'pending'}`}>{product.availability}</span></td>
            </tr>
          ))}
        </tbody></table></div>
      </section>

      <section className="surface-card commerce-panel" style={{ marginTop: 16 }}>
        <div className="surface-heading"><div><span className="eyebrow-label">MAPPED VARIANTS</span><h2>Inventory and automation</h2></div><span className="quiet-badge">{mappings.length} MAPPINGS</span></div>
        <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>SUPPLIER VARIANT</th><th>SKU</th><th>COST</th><th>STOCK</th><th>AUTOMATION</th></tr></thead><tbody>
          {mappings.length === 0 && <tr><td colSpan={5} className="phase4-empty">No mappings yet. Map a merchant variant from the product editor.</td></tr>}
          {mappings.map((mapping) => {
            const variant = variantById.get(mapping.supplier_variant_id);
            return (
              <tr key={`${mapping.merchant_product_id}-${mapping.supplier_variant_id}`}>
                <td><strong>{variant?.name ?? mapping.supplier_variant_id.slice(0, 8)}</strong><small>{variant?.external_variant_id}</small></td>
                <td><code>{variant?.sku ?? '—'}</code></td>
                <td>{formatMoney(variant?.cost_minor ?? null, variant?.currency ?? 'USD')}</td>
                <td>{variant?.inventory_quantity ?? '—'}</td>
                <td>{mapping.auto_sync_inventory ? 'Inventory sync' : 'Manual'}{mapping.auto_submit_orders ? ' · Auto-submit' : ''}</td>
              </tr>
            );
          })}
        </tbody></table></div>
      </section>

      {supplierOrders.length > 0 && (
        <section className="surface-card commerce-panel" style={{ marginTop: 16 }}>
          <div className="surface-heading"><div><span className="eyebrow-label">SUPPLIER ORDERS</span><h2>Submitted fulfilment</h2></div><span className="quiet-badge">{supplierOrders.length} RECORDS</span></div>
          <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>EXTERNAL ORDER</th><th>STATUS</th><th>TRACKING</th><th>SUBMITTED</th><th>ACTIONS</th></tr></thead><tbody>
            {supplierOrders.map((order) => (
              <tr key={order.id}>
                <td><strong>{order.external_order_id}</strong><small>{order.carrier ?? 'No carrier'}</small></td>
                <td><span className={`phase4-tag ${order.status === 'delivered' ? 'succeeded' : order.status === 'cancelled' ? 'failed' : 'pending'}`}>{order.status}</span></td>
                <td>{order.tracking_number ?? '—'}</td>
                <td>{new Date(order.submitted_at).toLocaleString()}</td>
                <td>
                  <div className="connection-actions">
                    <form action={syncSupplierOrderAction}>
                      <input type="hidden" name="connection_id" value={connectionId} />
                      <input type="hidden" name="external_order_id" value={order.external_order_id} />
                      <button className="button-secondary" type="submit">Sync status</button>
                    </form>
                    {entry?.capabilities.orderCancellation && (
                      <form action={cancelSupplierOrderAction}>
                        <input type="hidden" name="connection_id" value={connectionId} />
                        <input type="hidden" name="external_order_id" value={order.external_order_id} />
                        <button className="button-outline-danger" type="submit">Cancel</button>
                      </form>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody></table></div>
        </section>
      )}

      <div className="phase4-two-col" style={{ marginTop: 16 }}>
        <section className="surface-card commerce-panel">
          <div className="surface-heading"><div><span className="eyebrow-label">SYNC HISTORY</span><h2>Runs</h2></div></div>
          <div className="sync-history-list">
            {syncRuns.length === 0 && <p className="phase4-note">No sync runs for this connection.</p>}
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
        </section>
        <section className="surface-card commerce-panel">
          <div className="surface-heading"><div><span className="eyebrow-label">LOGS</span><h2>Safe operation messages</h2></div></div>
          <div className="supplier-log-list">
            {logs.length === 0 && <p className="phase4-note">No log entries for this connection.</p>}
            {logs.map((log) => (
              <article className={`supplier-log-row ${log.level}`} key={log.id}>
                <span className="supplier-log-level">{log.level}</span>
                <div><strong>{log.operation.replaceAll('_', ' ')}</strong><small>{log.message}</small></div>
                <time dateTime={log.created_at}>{new Date(log.created_at).toLocaleString()}</time>
              </article>
            ))}
          </div>
        </section>
      </div>
    </DashboardShell>
  );
}
