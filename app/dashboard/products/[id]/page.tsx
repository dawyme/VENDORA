export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../../DashboardShell';
import {
  adjustInventoryAction,
  removeProductImageAction,
  saveProductAction,
  saveProductOptionsAction,
  saveProductVariantAction,
  setPrimaryProductImageAction,
  setProductStatusAction,
  setProductVariantStatusAction,
} from '../../commerce-actions';
import { saveSupplierMappingAction, deleteSupplierMappingAction } from '../../supplier-actions';
import { ProductImageUploader } from '../ProductImageUploader';
import { formatBytes, formatMoney, isUuid, MANUAL_INVENTORY_REASONS, stockStateFor, stockStateLabel } from '@/lib/commerce/format';

type Product = {
  id: string;
  organization_id: string;
  store_id: string;
  name: string;
  slug: string;
  description: string;
  sku: string | null;
  price_minor: number | null;
  compare_at_price_minor: number | null;
  currency: string | null;
  status: 'draft' | 'published' | 'archived';
  published_at: string | null;
  low_stock_threshold: number;
  track_inventory: boolean;
  created_at: string;
  updated_at: string;
};

type OptionRow = { id: string; name: string; position: number };
type OptionValueRow = { id: string; option_id: string; value: string; position: number };
type VariantRow = {
  id: string;
  title: string;
  sku: string | null;
  price_minor: number | null;
  compare_at_price_minor: number | null;
  currency: string;
  stock_quantity: number;
  low_stock_threshold: number;
  allow_backorder: boolean;
  is_default: boolean;
  status: 'active' | 'archived';
};
type VariantOptionRow = { variant_id: string; option_id: string; option_value_id: string };
type ImageRow = { id: string; mime_type: string; file_size_bytes: number; alt_text: string; sort_order: number; is_primary: boolean };

function minorInput(minor: number | null): string {
  return minor === null ? '' : (minor / 100).toFixed(2);
}

export default async function ProductDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ message?: string; saved?: string }>;
}) {
  const [{ id }, query, merchant] = await Promise.all([params, searchParams, requireMerchant()]);
  if (!isUuid(id)) notFound();
  const canManage = merchant.role === 'owner' || merchant.role === 'admin';

  const [productResult, storesResult, optionsResult, optionValuesResult, variantsResult, variantLinksResult, imagesResult, supplierMappingsResult, supplierVariantsResult] =
    await Promise.all([
      merchant.client
        .from('merchant_products')
        .select('id,organization_id,store_id,name,slug,description,sku,price_minor,compare_at_price_minor,currency,status,published_at,low_stock_threshold,track_inventory,created_at,updated_at')
        .eq('id', id)
        .eq('organization_id', merchant.organizationId)
        .maybeSingle(),
      merchant.client.from('stores').select('id, name, slug, status').order('created_at', { ascending: false }),
      merchant.client.from('product_options').select('id, name, position').eq('product_id', id).order('position', { ascending: true }),
      merchant.client.from('product_option_values').select('id, option_id, value, position').eq('product_id', id).order('position', { ascending: true }),
      merchant.client.from('product_variants').select('id,title,sku,price_minor,compare_at_price_minor,currency,stock_quantity,low_stock_threshold,allow_backorder,is_default,status').eq('product_id', id).order('position', { ascending: true }).order('created_at', { ascending: true }),
      merchant.client.from('product_variant_option_values').select('variant_id, option_id, option_value_id').eq('product_id', id),
      merchant.client.from('product_images').select('id,mime_type,file_size_bytes,alt_text,sort_order,is_primary').eq('product_id', id).order('sort_order', { ascending: true }).order('created_at', { ascending: true }),
      merchant.client.from('supplier_product_mappings').select('supplier_variant_id,auto_sync_inventory,auto_submit_orders,price_rule').eq('organization_id', merchant.organizationId).eq('merchant_product_id', id),
      merchant.client.from('supplier_variants').select('id,external_variant_id,name,sku,cost_minor,currency,inventory_quantity,availability').eq('organization_id', merchant.organizationId).limit(200),
    ]);

  if (productResult.error || storesResult.error || supplierMappingsResult.error || supplierVariantsResult.error) throw new Error('Unable to load product.');
  const product = productResult.data as Product | null;
  if (!product) notFound();

  const stores = storesResult.data ?? [];
  const store = stores.find((s) => s.id === product.store_id);
  const options = (optionsResult.data ?? []) as OptionRow[];
  const optionValues = (optionValuesResult.data ?? []) as OptionValueRow[];
  const variants = (variantsResult.data ?? []) as VariantRow[];
  const variantLinks = (variantLinksResult.data ?? []) as VariantOptionRow[];
  const images = (imagesResult.data ?? []) as ImageRow[];
  const supplierMappings = (supplierMappingsResult.data ?? []) as Array<{ supplier_variant_id: string; auto_sync_inventory: boolean; auto_submit_orders: boolean; price_rule: Record<string, unknown> }>;
  const supplierVariants = (supplierVariantsResult.data ?? []) as Array<{ id: string; external_variant_id: string; name: string; sku: string | null; cost_minor: number | null; currency: string | null; inventory_quantity: number | null; availability: string }>;
  const supplierVariantById = new Map(supplierVariants.map((variant) => [variant.id, variant]));
  const mappedVariantIds = new Set(supplierMappings.map((mapping) => mapping.supplier_variant_id));

  const valuesByOption = new Map<string, OptionValueRow[]>();
  const valueLabelMap = new Map<string, string>();
  for (const val of optionValues) {
    const arr = valuesByOption.get(val.option_id) ?? [];
    arr.push(val);
    valuesByOption.set(val.option_id, arr);
    valueLabelMap.set(val.id, val.value);
  }
  const optionsText = options
    .map((opt) => `${opt.name}: ${(valuesByOption.get(opt.id) ?? []).map((v) => v.value).join(', ')}`)
    .join('\n');

  const variantValuesMap = new Map<string, string[]>();
  const variantSelectedIds = new Map<string, Set<string>>();
  for (const link of variantLinks) {
    const labels = variantValuesMap.get(link.variant_id) ?? [];
    const label = valueLabelMap.get(link.option_value_id);
    if (label) labels.push(label);
    variantValuesMap.set(link.variant_id, labels);
    const ids = variantSelectedIds.get(link.variant_id) ?? new Set<string>();
    ids.add(link.option_value_id);
    variantSelectedIds.set(link.variant_id, ids);
  }

  return (
    <DashboardShell organizationName={merchant.organizationName} userEmail={merchant.user.email ?? undefined} pageTitle={product.name}>
      <div className="builder-breadcrumbs">
        <Link href="/dashboard/products">Products</Link>
        <span>/</span>
        <strong>{product.name}</strong>
        <span className={`store-status ${product.status}`}><i />{product.status}</span>
      </div>

      {query.message && <div className="status-toast" role="status"><span>!</span>{query.message}</div>}
      {query.saved && <div className="status-toast success-toast" role="status"><span>✓</span>{query.saved}</div>}

      <section className="page-intro">
        <div>
          <span className="eyebrow-label">{store?.name ?? 'STORE'} · /{product.slug} <i /></span>
          <h1>{product.name}</h1>
          <p>
            {product.status === 'published'
              ? store?.status === 'published'
                ? 'Published and visible on your live storefront.'
                : 'Published, waiting for your store to be published to appear publicly.'
              : product.status === 'archived'
                ? 'Archived — hidden from public storefronts and excluded from your active product quota.'
                : 'Private draft — never exposed on public storefronts.'}
          </p>
        </div>
        <div className="intro-actions">
          {product.status === 'published' && store?.status === 'published' && (
            <Link className="button-secondary" href={`/s/${store.slug}/products/${product.slug}`} target="_blank">
              View live <span>↗</span>
            </Link>
          )}
          {canManage && (
            <div className="commerce-inline-actions">
              {product.status !== 'published' && (
                <form action={setProductStatusAction}>
                  <input type="hidden" name="product_id" value={product.id} />
                  <input type="hidden" name="store_slug" value={store?.slug ?? ''} />
                  <input type="hidden" name="status" value="published" />
                  <button type="submit" className="button-primary">Publish product <span>↗</span></button>
                </form>
              )}
              {product.status === 'published' && (
                <form action={setProductStatusAction}>
                  <input type="hidden" name="product_id" value={product.id} />
                  <input type="hidden" name="store_slug" value={store?.slug ?? ''} />
                  <input type="hidden" name="status" value="draft" />
                  <button type="submit" className="button-secondary">Move to draft</button>
                </form>
              )}
              {product.status !== 'archived' ? (
                <form action={setProductStatusAction}>
                  <input type="hidden" name="product_id" value={product.id} />
                  <input type="hidden" name="store_slug" value={store?.slug ?? ''} />
                  <input type="hidden" name="status" value="archived" />
                  <button type="submit" className="button-outline-danger">Archive</button>
                </form>
              ) : (
                <form action={setProductStatusAction}>
                  <input type="hidden" name="product_id" value={product.id} />
                  <input type="hidden" name="store_slug" value={store?.slug ?? ''} />
                  <input type="hidden" name="status" value="draft" />
                  <button type="submit" className="button-secondary">Restore to draft</button>
                </form>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Core product details */}
      <form action={saveProductAction} className="store-form commerce-form">
        <input type="hidden" name="product_id" value={product.id} />
        <div className="editor-section">
          <div className="editor-section-heading">
            <span className="section-index">01</span>
            <div>
              <h3>Product information</h3>
              <p>Editing existing products is never blocked by plan limits.</p>
            </div>
          </div>
          <div className="field-grid two-col">
            <label>
              Storefront
              <select name="store_id" defaultValue={product.store_id} disabled={!canManage}>
                {stores.map((s) => (
                  <option key={s.id} value={s.id}>{s.name} ({s.status})</option>
                ))}
              </select>
            </label>
            <label>
              Product name
              <input name="name" required maxLength={200} defaultValue={product.name} disabled={!canManage} />
            </label>
            <label>
              URL slug
              <input name="slug" required maxLength={120} defaultValue={product.slug} disabled={!canManage} />
            </label>
            <label>
              SKU
              <input name="sku" maxLength={64} defaultValue={product.sku ?? ''} disabled={!canManage} />
            </label>
            <label className="field-wide">
              Description
              <textarea name="description" rows={4} maxLength={10000} defaultValue={product.description} disabled={!canManage} />
            </label>
            <label>
              Base price
              <input name="price" type="text" inputMode="decimal" defaultValue={minorInput(product.price_minor)} disabled={!canManage} />
            </label>
            <label>
              Compare-at price
              <input name="compare_at_price" type="text" inputMode="decimal" defaultValue={minorInput(product.compare_at_price_minor)} disabled={!canManage} />
            </label>
            <label>
              Currency
              <input name="currency" maxLength={3} minLength={3} defaultValue={product.currency ?? 'USD'} disabled={!canManage} />
            </label>
            <label>
              Default low-stock threshold
              <input name="low_stock_threshold" type="number" min={0} max={100000} defaultValue={product.low_stock_threshold} disabled={!canManage} />
            </label>
            <label className="field-wide commerce-checkbox-label">
              <input type="hidden" name="track_inventory" value="false" />
              <input type="checkbox" name="track_inventory" value="true" defaultChecked={product.track_inventory} disabled={!canManage} />
              <span>Track inventory quantities for this product’s variants</span>
            </label>
          </div>
        </div>
        {canManage && (
          <div className="editor-savebar">
            <div><span className="draft-state-dot" /><span>Last updated {new Date(product.updated_at).toLocaleString()}</span></div>
            <button type="submit" className="button-primary">Save changes <span>↗</span></button>
          </div>
        )}
      </form>

      {/* Product images */}
      <section className="surface-card commerce-panel">
        <div className="surface-heading">
          <div>
            <span className="eyebrow-label">PRIVATE STORAGE · PRODUCT-IMAGES BUCKET</span>
            <h2>Product images ({images.length} / 10)</h2>
          </div>
          <span className="quiet-badge">JPEG / PNG / WEBP · MAX 5 MB · NO SVG</span>
        </div>

        {images.length ? (
          <div className="commerce-image-grid">
            {images.map((img) => (
              <article className="commerce-image-card" key={img.id}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/api/commerce/images/${img.id}`} alt={img.alt_text || product.name} />
                <div className="commerce-image-meta">
                  <div>
                    <strong>{img.is_primary ? 'Primary image' : `Order #${img.sort_order + 1}`}</strong>
                    <small>{img.mime_type} · {formatBytes(img.file_size_bytes)}</small>
                  </div>
                  {canManage && (
                    <div className="commerce-inline-actions">
                      {!img.is_primary && (
                        <form action={setPrimaryProductImageAction}>
                          <input type="hidden" name="product_id" value={product.id} />
                          <input type="hidden" name="image_id" value={img.id} />
                          <button type="submit" className="button-secondary">Make primary</button>
                        </form>
                      )}
                      <form action={removeProductImageAction}>
                        <input type="hidden" name="product_id" value={product.id} />
                        <input type="hidden" name="image_id" value={img.id} />
                        <button type="submit" className="button-outline-danger">Remove</button>
                      </form>
                    </div>
                  )}
                </div>
              </article>
            ))}
          </div>
        ) : (
          <div className="commerce-empty-inline">No images uploaded yet.</div>
        )}

        {canManage && images.length < 10 && (
          <div className="commerce-subsection">
            <ProductImageUploader productId={product.id} />
          </div>
        )}
      </section>

      {/* Options */}
      <section className="surface-card commerce-panel">
        <div className="surface-heading">
          <div>
            <span className="eyebrow-label">ATTRIBUTES</span>
            <h2>Product options</h2>
          </div>
          <span className="quiet-badge">UP TO 3 OPTIONS</span>
        </div>
        <p className="commerce-help-text">
          Define one option per line as <code>Name: Value1, Value2</code> (for example <code>Size: Small, Medium, Large</code> and <code>Color: Sand, Forest</code>).
        </p>
        {canManage ? (
          <form action={saveProductOptionsAction} className="field-grid">
            <input type="hidden" name="product_id" value={product.id} />
            <label>
              Options definition
              <textarea name="options_text" rows={3} defaultValue={optionsText} placeholder={'Size: Small, Medium, Large\nColor: Sand, Forest'} />
            </label>
            <div>
              <button type="submit" className="button-secondary">Save options</button>
            </div>
          </form>
        ) : (
          <p className="commerce-help-text">{optionsText || 'No options configured.'}</p>
        )}
      </section>

      {/* Variants & quick inventory adjustment */}
      <section className="surface-card commerce-panel">
        <div className="surface-heading">
          <div>
            <span className="eyebrow-label">SKUS, PRICING &amp; STOCK</span>
            <h2>Variants ({variants.length})</h2>
          </div>
          <Link className="inline-action" href="/dashboard/inventory">Full inventory ledger ↗</Link>
        </div>

        <div className="commerce-variant-list">
          {variants.map((variant) => {
            const state = stockStateFor({
              trackInventory: product.track_inventory,
              stockQuantity: variant.stock_quantity,
              lowStockThreshold: variant.low_stock_threshold,
              allowBackorder: variant.allow_backorder,
            });
            const labels = variantValuesMap.get(variant.id) ?? [];
            const selectedIds = variantSelectedIds.get(variant.id) ?? new Set<string>();
            return (
              <article className="commerce-variant-card" key={variant.id}>
                <div className="commerce-variant-head">
                  <div>
                    <strong>{variant.title}</strong>
                    {variant.is_default && <span className="commerce-pill">DEFAULT</span>}
                    {variant.status === 'archived' && <span className="commerce-pill archived">ARCHIVED</span>}
                    <small>
                      SKU: <code>{variant.sku ?? '—'}</code>
                      {labels.length ? ` · ${labels.join(' / ')}` : ''}
                      {' · '}{formatMoney(variant.price_minor ?? product.price_minor, variant.currency)}
                    </small>
                  </div>
                  <div className="commerce-variant-stock">
                    <span className={`stock-badge stock-${state}`}>{stockStateLabel(state)}</span>
                    <strong>{variant.stock_quantity} units</strong>
                  </div>
                </div>

                {canManage && (
                  <div className="commerce-variant-controls">
                    <details>
                      <summary>Edit variant details</summary>
                      <form action={saveProductVariantAction} className="field-grid two-col commerce-compact-form">
                        <input type="hidden" name="product_id" value={product.id} />
                        <input type="hidden" name="variant_id" value={variant.id} />
                        <label>
                          Title
                          <input name="title" required maxLength={160} defaultValue={variant.title} />
                        </label>
                        <label>
                          SKU
                          <input name="sku" maxLength={64} defaultValue={variant.sku ?? ''} />
                        </label>
                        <label>
                          Price override
                          <input name="price" type="text" inputMode="decimal" defaultValue={minorInput(variant.price_minor)} placeholder="Inherit base price" />
                        </label>
                        <label>
                          Compare-at price
                          <input name="compare_at_price" type="text" inputMode="decimal" defaultValue={minorInput(variant.compare_at_price_minor)} />
                        </label>
                        <label>
                          Currency
                          <input name="currency" maxLength={3} minLength={3} defaultValue={variant.currency} />
                        </label>
                        <label>
                          Low-stock threshold
                          <input name="low_stock_threshold" type="number" min={0} max={100000} defaultValue={variant.low_stock_threshold} />
                        </label>
                        {options.map((opt) => {
                          const vals = valuesByOption.get(opt.id) ?? [];
                          const chosen = vals.find((v) => selectedIds.has(v.id))?.id ?? '';
                          return (
                            <label key={opt.id}>
                              {opt.name}
                              <select name="option_value_ids" defaultValue={chosen}>
                                <option value="">None</option>
                                {vals.map((val) => (
                                  <option key={val.id} value={val.id}>{val.value}</option>
                                ))}
                              </select>
                            </label>
                          );
                        })}
                        <label className="commerce-checkbox-label">
                          <input type="checkbox" name="allow_backorder" value="true" defaultChecked={variant.allow_backorder} />
                          <span>Allow backorder indicator when 0 stock</span>
                        </label>
                        <label className="commerce-checkbox-label">
                          <input type="checkbox" name="is_default" value="true" defaultChecked={variant.is_default} />
                          <span>Default variant</span>
                        </label>
                        <div className="field-wide commerce-inline-actions">
                          <button type="submit" className="button-secondary">Update variant</button>
                        </div>
                      </form>
                    </details>

                    <details>
                      <summary>Adjust stock</summary>
                      <form action={adjustInventoryAction} className="field-grid two-col commerce-compact-form">
                        <input type="hidden" name="variant_id" value={variant.id} />
                        <input type="hidden" name="return_to" value={`/dashboard/products/${product.id}`} />
                        <label>
                          Quantity change (+/-)
                          <input name="delta" type="number" required placeholder="+10 or -2" />
                        </label>
                        <label>
                          Reason
                          <select name="reason" defaultValue="restock">
                            {MANUAL_INVENTORY_REASONS.map((r) => (
                              <option key={r.value} value={r.value}>{r.label}</option>
                            ))}
                          </select>
                        </label>
                        <label className="field-wide">
                          Note
                          <input name="note" maxLength={300} placeholder="Shipment ref or count note" />
                        </label>
                        <div className="field-wide">
                          <button type="submit" className="button-secondary">Apply atomic adjustment</button>
                        </div>
                      </form>
                    </details>

                    <form action={setProductVariantStatusAction}>
                      <input type="hidden" name="product_id" value={product.id} />
                      <input type="hidden" name="variant_id" value={variant.id} />
                      <input type="hidden" name="status" value={variant.status === 'active' ? 'archived' : 'active'} />
                      <button type="submit" className={variant.status === 'active' ? 'button-outline-danger' : 'button-secondary'}>
                        {variant.status === 'active' ? 'Archive variant' : 'Restore variant'}
                      </button>
                    </form>
                  </div>
                )}
              </article>
            );
          })}
        </div>

        {canManage && (
          <div className="commerce-subsection">
            <h3>Add a new variant</h3>
            <form action={saveProductVariantAction} className="field-grid two-col">
              <input type="hidden" name="product_id" value={product.id} />
              <label>
                Variant title
                <input name="title" required maxLength={160} placeholder="Medium / Forest" />
              </label>
              <label>
                SKU
                <input name="sku" maxLength={64} placeholder="TOTE-MD-FOR" />
              </label>
              <label>
                Price override <span className="field-aside">Optional</span>
                <input name="price" type="text" inputMode="decimal" placeholder={minorInput(product.price_minor) || '45.00'} />
              </label>
              <label>
                Opening stock
                <input name="initial_stock" type="number" min={0} max={1000000} defaultValue={0} />
              </label>
              <label>
                Currency
                <input name="currency" maxLength={3} minLength={3} defaultValue={product.currency ?? 'USD'} />
              </label>
              <label>
                Low-stock threshold
                <input name="low_stock_threshold" type="number" min={0} max={100000} defaultValue={product.low_stock_threshold} />
              </label>
              {options.map((opt) => (
                <label key={opt.id}>
                  {opt.name}
                  <select name="option_value_ids" defaultValue="">
                    <option value="">None</option>
                    {(valuesByOption.get(opt.id) ?? []).map((val) => (
                      <option key={val.id} value={val.id}>{val.value}</option>
                    ))}
                  </select>
                </label>
              ))}
              <label className="commerce-checkbox-label">
                <input type="checkbox" name="allow_backorder" value="true" />
                <span>Allow backorder indicator when 0 stock</span>
              </label>
              <div className="field-wide">
                <button type="submit" className="button-primary">Add variant <span>＋</span></button>
              </div>
            </form>
          </div>
        )}
      </section>

      <section className="surface-card commerce-panel" style={{ marginTop: 16 }}>
        <div className="surface-heading"><div><span className="eyebrow-label">SUPPLIER MAPPINGS</span><h2>Link to supplier variants</h2></div><span className="quiet-badge">{supplierMappings.length} MAPPED</span></div>
        {supplierMappings.length > 0 && (
          <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>SUPPLIER VARIANT</th><th>COST</th><th>STOCK</th><th>AUTOMATION</th><th></th></tr></thead><tbody>
            {supplierMappings.map((mapping) => {
              const variant = supplierVariantById.get(mapping.supplier_variant_id);
              return (
                <tr key={mapping.supplier_variant_id}>
                  <td><strong>{variant?.name ?? mapping.supplier_variant_id.slice(0, 8)}</strong><small>{variant?.external_variant_id}</small></td>
                  <td>{formatMoney(variant?.cost_minor ?? null, variant?.currency ?? 'USD')}</td>
                  <td>{variant?.inventory_quantity ?? '—'}</td>
                  <td>{mapping.auto_sync_inventory ? 'Inventory sync' : 'Manual'}{mapping.auto_submit_orders ? ' · Auto-submit' : ''}</td>
                  <td>
                    {canManage && (
                      <form action={deleteSupplierMappingAction}>
                        <input type="hidden" name="merchant_product_id" value={product.id} />
                        <input type="hidden" name="supplier_variant_id" value={mapping.supplier_variant_id} />
                        <button className="button-outline-danger" type="submit">Remove</button>
                      </form>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody></table></div>
        )}
        {canManage && (
          <form action={saveSupplierMappingAction} className="field-grid" style={{ marginTop: 14 }}>
            <input type="hidden" name="merchant_product_id" value={product.id} />
            <label>Supplier variant
              <select name="supplier_variant_id" required>
                <option value="">Select a supplier variant…</option>
                {supplierVariants.filter((variant) => !mappedVariantIds.has(variant.id)).map((variant) => (
                  <option value={variant.id} key={variant.id}>{variant.name} · {variant.external_variant_id}</option>
                ))}
              </select>
            </label>
            <label>Pricing
              <select name="price_mode" defaultValue="multiplier">
                <option value="multiplier">Multiplier on supplier cost</option>
                <option value="markup_minor">Fixed markup in minor units</option>
              </select>
            </label>
            <label>Multiplier<input name="price_multiplier" type="number" min="0" step="0.01" defaultValue="1.4" /></label>
            <label>Markup (minor)<input name="price_markup" type="number" min="0" step="1" defaultValue="0" /></label>
            <label className="commerce-checkbox-label"><input type="checkbox" name="auto_sync_inventory" value="true" /><span>Auto-sync inventory for this mapping</span></label>
            <label className="commerce-checkbox-label"><input type="checkbox" name="auto_submit_orders" value="true" /><span>Auto-submit paid orders (off by default)</span></label>
            <div className="field-wide"><button className="button-primary" type="submit">Save mapping</button></div>
          </form>
        )}
        {supplierVariants.length === 0 && <p className="phase4-note">No supplier variants imported yet. Import a catalog from the supplier network.</p>}
      </section>
    </DashboardShell>
  );
}
