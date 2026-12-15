export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../DashboardShell';
import { adjustInventoryAction, setExactStockAction } from '../commerce-actions';
import {
  formatReasonLabel,
  MANUAL_INVENTORY_REASONS,
  safePage,
  stockStateFor,
  stockStateLabel,
} from '@/lib/commerce/format';

type InventorySummary = {
  total_variants: number;
  tracked_variants: number;
  total_units: number;
  in_stock_count: number;
  low_stock_count: number;
  out_of_stock_count: number;
  archived_variants: number;
};

type VariantRow = {
  id: string;
  product_id: string;
  title: string;
  sku: string | null;
  stock_quantity: number;
  low_stock_threshold: number;
  allow_backorder: boolean;
  status: 'active' | 'archived';
  updated_at: string;
  merchant_products: { name: string; status: string; track_inventory: boolean; store_id: string } | null;
};

type MovementRow = {
  id: string;
  variant_id: string;
  delta: number;
  quantity_before: number;
  quantity_after: number;
  reason: string;
  reference_type: string | null;
  reference_id: string | null;
  note: string;
  created_at: string;
};

type Search = { q?: string; stock?: string; page?: string; message?: string; saved?: string };
const PAGE_SIZE = 25;

export default async function InventoryPage({ searchParams }: { searchParams: Promise<Search> }) {
  const [{ client, organizationId, organizationName, user, role }, params] = await Promise.all([requireMerchant(), searchParams]);
  const q = (params.q ?? '').trim().toLowerCase().slice(0, 100);
  const stockFilter = ['in_stock', 'low_stock', 'out_of_stock', 'untracked', 'archived'].includes(params.stock ?? '') ? params.stock! : '';
  const page = safePage(params.page);
  const canManage = role === 'owner' || role === 'admin';

  const [summaryResult, variantsResult, movementsResult] = await Promise.all([
    client.rpc('get_inventory_summary', { p_organization_id: organizationId }),
    client
      .from('product_variants')
      .select('id,product_id,title,sku,stock_quantity,low_stock_threshold,allow_backorder,status,updated_at,merchant_products(name,status,track_inventory,store_id)')
      .order('stock_quantity', { ascending: true })
      .order('updated_at', { ascending: false })
      .limit(500),
    client
      .from('inventory_movements')
      .select('id,variant_id,delta,quantity_before,quantity_after,reason,reference_type,reference_id,note,created_at')
      .order('created_at', { ascending: false })
      .limit(40),
  ]);

  if (summaryResult.error || variantsResult.error || movementsResult.error) {
    throw new Error('Unable to load inventory data.');
  }

  const summary = (summaryResult.data ?? {
    total_variants: 0,
    tracked_variants: 0,
    total_units: 0,
    in_stock_count: 0,
    low_stock_count: 0,
    out_of_stock_count: 0,
    archived_variants: 0,
  }) as InventorySummary;

  const allVariants = (variantsResult.data ?? []) as unknown as VariantRow[];
  const variantLabelMap = new Map(
    allVariants.map((v) => [v.id, `${v.merchant_products?.name ?? 'Product'} — ${v.title}${v.sku ? ` (${v.sku})` : ''}`]),
  );

  const filtered = allVariants.filter((variant) => {
    const product = variant.merchant_products;
    const isArchived = variant.status === 'archived' || product?.status === 'archived';
    const state = stockStateFor({
      trackInventory: product?.track_inventory ?? true,
      stockQuantity: variant.stock_quantity,
      lowStockThreshold: variant.low_stock_threshold,
      allowBackorder: variant.allow_backorder,
    });
    if (stockFilter === 'archived' && !isArchived) return false;
    if (stockFilter && stockFilter !== 'archived') {
      if (isArchived) return false;
      if (state !== stockFilter) return false;
    }
    if (q) {
      const hay = `${product?.name ?? ''} ${variant.title} ${variant.sku ?? ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const pagedVariants = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const movements = (movementsResult.data ?? []) as MovementRow[];

  const hrefFor = (nextPage: number) => {
    const sp = new URLSearchParams();
    if (q) sp.set('q', q);
    if (stockFilter) sp.set('stock', stockFilter);
    sp.set('page', String(nextPage));
    return `/dashboard/inventory?${sp.toString()}`;
  };

  return (
    <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="Inventory">
      <section className="page-intro">
        <div>
          <span className="eyebrow-label">STOCK &amp; MOVEMENTS <i /></span>
          <h1>Inventory, <em>accounted for.</em></h1>
          <p>Atomic row-locked updates prevent negative stock and overselling. Every change writes an append-only movement entry.</p>
        </div>
        <div className="intro-actions">
          {!canManage && <span className="quiet-badge">READ-ONLY STAFF ACCESS</span>}
          <Link className="button-secondary" href="/dashboard/products">Manage products ↗</Link>
        </div>
      </section>

      {params.message && <div className="status-toast" role="status"><span>!</span>{params.message}</div>}
      {params.saved && <div className="status-toast success-toast" role="status"><span>✓</span>{params.saved}</div>}

      <section className="overview-metrics" aria-label="Inventory summary">
        <article className="overview-metric">
          <span className="metric-icon icon-products">▣</span>
          <div>
            <small>TOTAL UNITS ON HAND</small>
            <strong>{Number(summary.total_units).toLocaleString()}</strong>
            <p>{summary.tracked_variants} tracked active variants</p>
          </div>
        </article>
        <article className="overview-metric">
          <span className="metric-icon icon-store">✓</span>
          <div>
            <small>IN STOCK</small>
            <strong>{summary.in_stock_count}</strong>
            <p>Above low-stock threshold</p>
          </div>
        </article>
        <article className="overview-metric">
          <span className="metric-icon icon-supplier">!</span>
          <div>
            <small>LOW STOCK</small>
            <strong>{summary.low_stock_count}</strong>
            <p>Needs replenishment soon</p>
          </div>
        </article>
        <article className="overview-metric metric-muted">
          <span className="metric-icon icon-sales">×</span>
          <div>
            <small>OUT OF STOCK</small>
            <strong>{summary.out_of_stock_count}</strong>
            <p>{summary.archived_variants} archived variant{summary.archived_variants === 1 ? '' : 's'}</p>
          </div>
        </article>
      </section>

      <section className="surface-card commerce-panel">
        <form className="commerce-filter-bar" method="get">
          <label>
            Search
            <input name="q" type="search" maxLength={100} defaultValue={params.q ?? ''} placeholder="Product, variant, or SKU…" />
          </label>
          <label>
            Stock state
            <select name="stock" defaultValue={stockFilter}>
              <option value="">All active &amp; archived</option>
              <option value="in_stock">In stock</option>
              <option value="low_stock">Low stock</option>
              <option value="out_of_stock">Out of stock</option>
              <option value="untracked">Untracked</option>
              <option value="archived">Archived</option>
            </select>
          </label>
          <button type="submit" className="button-secondary">Filter</button>
        </form>

        {pagedVariants.length ? (
          <div className="commerce-table-wrap">
            <table className="commerce-table">
              <thead>
                <tr>
                  <th>PRODUCT / VARIANT</th>
                  <th>SKU</th>
                  <th>ON HAND</th>
                  <th>THRESHOLD</th>
                  <th>STATUS</th>
                  {canManage && <th>ADJUST STOCK</th>}
                </tr>
              </thead>
              <tbody>
                {pagedVariants.map((variant) => {
                  const product = variant.merchant_products;
                  const isArchived = variant.status === 'archived' || product?.status === 'archived';
                  const state = stockStateFor({
                    trackInventory: product?.track_inventory ?? true,
                    stockQuantity: variant.stock_quantity,
                    lowStockThreshold: variant.low_stock_threshold,
                    allowBackorder: variant.allow_backorder,
                  });
                  return (
                    <tr key={variant.id}>
                      <td>
                        <Link href={`/dashboard/products/${variant.product_id}`}>
                          <strong>{product?.name ?? 'Product'}</strong>
                        </Link>
                        <small>{variant.title}{isArchived ? ' · Archived' : ''}</small>
                      </td>
                      <td><code>{variant.sku ?? '—'}</code></td>
                      <td><strong>{variant.stock_quantity}</strong></td>
                      <td>{variant.low_stock_threshold}</td>
                      <td>
                        {isArchived ? (
                          <span className="commerce-pill archived">ARCHIVED</span>
                        ) : (
                          <span className={`stock-badge stock-${state}`}>{stockStateLabel(state)}</span>
                        )}
                      </td>
                      {canManage && (
                        <td>
                          <details className="commerce-inline-details">
                            <summary>Adjust</summary>
                            <form action={adjustInventoryAction} className="commerce-mini-form">
                              <input type="hidden" name="variant_id" value={variant.id} />
                              <input type="hidden" name="return_to" value="/dashboard/inventory" />
                              <input name="delta" type="number" required placeholder="+5 / -2" aria-label="Stock delta" />
                              <select name="reason" defaultValue="restock" aria-label="Adjustment reason">
                                {MANUAL_INVENTORY_REASONS.map((r) => (
                                  <option key={r.value} value={r.value}>{r.label}</option>
                                ))}
                              </select>
                              <input name="note" maxLength={300} placeholder="Note (optional)" aria-label="Note" />
                              <button type="submit" className="button-secondary">Apply</button>
                            </form>
                            <form action={setExactStockAction} className="commerce-mini-form">
                              <input type="hidden" name="variant_id" value={variant.id} />
                              <input type="hidden" name="return_to" value="/dashboard/inventory" />
                              <input type="hidden" name="reason" value="correction" />
                              <input name="target_quantity" type="number" min={0} required placeholder={`Set exact (${variant.stock_quantity})`} aria-label="Exact stock count" />
                              <input name="note" maxLength={300} placeholder="Cycle count note" aria-label="Correction note" />
                              <button type="submit" className="button-secondary">Set exact</button>
                            </form>
                          </details>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="commerce-empty">
            <span>▣</span>
            <h3>No variants match your filter.</h3>
            <p>Create a product to begin tracking variant-level inventory quantities.</p>
          </div>
        )}

        {filtered.length > PAGE_SIZE && (
          <nav className="commerce-pagination" aria-label="Inventory pages">
            <span>Page {page} of {totalPages} · {filtered.length} variants</span>
            <div>
              {page > 1 && <Link className="button-secondary" href={hrefFor(page - 1)}>← Previous</Link>}
              {page < totalPages && <Link className="button-secondary" href={hrefFor(page + 1)}>Next →</Link>}
            </div>
          </nav>
        )}
      </section>

      <section className="surface-card commerce-panel">
        <div className="surface-heading">
          <div>
            <span className="eyebrow-label">APPEND-ONLY LEDGER</span>
            <h2>Recent stock movements</h2>
          </div>
          <span className="quiet-badge">{movements.length} LATEST</span>
        </div>
        {movements.length ? (
          <div className="commerce-table-wrap">
            <table className="commerce-table">
              <thead>
                <tr>
                  <th>WHEN</th>
                  <th>VARIANT</th>
                  <th>REASON</th>
                  <th>CHANGE</th>
                  <th>BEFORE → AFTER</th>
                  <th>NOTE</th>
                </tr>
              </thead>
              <tbody>
                {movements.map((mv) => (
                  <tr key={mv.id}>
                    <td><time dateTime={mv.created_at}>{new Date(mv.created_at).toLocaleString()}</time></td>
                    <td>{variantLabelMap.get(mv.variant_id) ?? mv.variant_id}</td>
                    <td><span className="commerce-pill">{formatReasonLabel(mv.reason)}</span></td>
                    <td>
                      <strong className={mv.delta > 0 ? 'delta-pos' : 'delta-neg'}>
                        {mv.delta > 0 ? `+${mv.delta}` : mv.delta}
                      </strong>
                    </td>
                    <td>{mv.quantity_before} → <strong>{mv.quantity_after}</strong></td>
                    <td>
                      {mv.reference_type === 'order' && mv.reference_id ? (
                        <Link className="text-action" href={`/dashboard/orders/${mv.reference_id}`}>{mv.note || 'View order'} ↗</Link>
                      ) : (
                        mv.note || '—'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="commerce-empty-inline">No inventory movements recorded yet.</div>
        )}
      </section>
    </DashboardShell>
  );
}
