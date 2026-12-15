'use client';

import { useMemo, useState } from 'react';
import { createOrderAction } from '@/app/dashboard/commerce-actions';
import { formatMoney } from '@/lib/commerce/format';

export type OrderStoreOption = { id: string; name: string };
export type OrderCustomerOption = { id: string; full_name: string; email: string | null };
export type OrderVariantOption = {
  id: string;
  store_id: string;
  product_name: string;
  title: string;
  sku: string | null;
  price_minor: number | null;
  currency: string;
  stock_quantity: number;
  track_inventory: boolean;
};

type Line = { variant_id: string; quantity: number };

export function OrderComposer({
  stores,
  customers,
  variants,
}: {
  stores: OrderStoreOption[];
  customers: OrderCustomerOption[];
  variants: OrderVariantOption[];
}) {
  const [storeId, setStoreId] = useState(stores[0]?.id ?? '');
  const [customerId, setCustomerId] = useState('');
  const [status, setStatus] = useState<'pending' | 'draft'>('pending');
  const [reserveInventory, setReserveInventory] = useState(true);
  const [tax, setTax] = useState('0.00');
  const [shipping, setShipping] = useState('0.00');
  const [discount, setDiscount] = useState('0.00');
  const [notes, setNotes] = useState('');
  const [idempotencyKey] = useState(() => `ord-${crypto.randomUUID()}`);

  const storeVariants = useMemo(
    () => variants.filter((variant) => variant.store_id === storeId && variant.price_minor !== null),
    [variants, storeId],
  );

  const [lines, setLines] = useState<Line[]>(() => {
    const first = variants.find((v) => v.store_id === (stores[0]?.id ?? '') && v.price_minor !== null);
    return first ? [{ variant_id: first.id, quantity: 1 }] : [];
  });

  function onStoreChange(nextStoreId: string) {
    setStoreId(nextStoreId);
    const first = variants.find((v) => v.store_id === nextStoreId && v.price_minor !== null);
    setLines(first ? [{ variant_id: first.id, quantity: 1 }] : []);
  }

  function addLine() {
    const unused = storeVariants.find((v) => !lines.some((line) => line.variant_id === v.id));
    if (!unused) return;
    setLines((prev) => [...prev, { variant_id: unused.id, quantity: 1 }]);
  }

  function updateLine(index: number, patch: Partial<Line>) {
    setLines((prev) => prev.map((line, i) => (i === index ? { ...line, ...patch } : line)));
  }

  function removeLine(index: number) {
    setLines((prev) => prev.filter((_, i) => i !== index));
  }

  const estimate = useMemo(() => {
    const variantMap = new Map(storeVariants.map((v) => [v.id, v]));
    let currency = 'USD';
    let subtotal = 0;
    for (const line of lines) {
      const v = variantMap.get(line.variant_id);
      if (!v || v.price_minor === null) continue;
      currency = v.currency;
      subtotal += v.price_minor * (Number.isFinite(line.quantity) && line.quantity > 0 ? line.quantity : 0);
    }
    const toMinor = (raw: string) => {
      const parsed = Number.parseFloat(raw || '0');
      return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 100) : 0;
    };
    const total = Math.max(0, subtotal + toMinor(tax) + toMinor(shipping) - toMinor(discount));
    return { currency, subtotal, total };
  }, [lines, storeVariants, tax, shipping, discount]);

  return (
    <form action={createOrderAction} className="store-form commerce-form">
      <input type="hidden" name="idempotency_key" value={idempotencyKey} />
      <input type="hidden" name="items_json" value={JSON.stringify(lines)} />

      <div className="editor-section">
        <div className="editor-section-heading">
          <span className="section-index">01</span>
          <div>
            <h3>Store, customer & status</h3>
            <p>Unit prices and totals are always calculated authoritatively on the server from database records.</p>
          </div>
        </div>
        <div className="field-grid two-col">
          <label>
            Storefront
            <select name="store_id" value={storeId} onChange={(event) => onStoreChange(event.target.value)} required>
              {stores.map((store) => (
                <option key={store.id} value={store.id}>{store.name}</option>
              ))}
            </select>
          </label>
          <label>
            Customer <span className="field-aside">Optional (active only)</span>
            <select name="customer_id" value={customerId} onChange={(event) => setCustomerId(event.target.value)}>
              <option value="">Unassigned / walk-in</option>
              {customers.map((customer) => (
                <option key={customer.id} value={customer.id}>
                  {customer.full_name}{customer.email ? ` (${customer.email})` : ''}
                </option>
              ))}
            </select>
          </label>
          <label>
            Initial order status
            <select name="status" value={status} onChange={(event) => setStatus(event.target.value === 'draft' ? 'draft' : 'pending')}>
              <option value="pending">Pending (unpaid record)</option>
              <option value="draft">Draft (no stock reserved yet)</option>
            </select>
          </label>
          <label className="commerce-checkbox-label">
            <input type="hidden" name="reserve_inventory" value={status === 'draft' ? 'false' : reserveInventory ? 'true' : 'false'} />
            <input
              type="checkbox"
              checked={status === 'draft' ? false : reserveInventory}
              onChange={(event) => setReserveInventory(event.target.checked)}
              disabled={status === 'draft'}
            />
            <span>Atomically reserve tracked stock when submitting pending order</span>
          </label>
        </div>
      </div>

      <div className="editor-section">
        <div className="editor-section-heading">
          <span className="section-index">02</span>
          <div>
            <h3>Line items</h3>
            <p>Product name, variant title, SKU, options, and unit price are snapshotted immutably on creation.</p>
          </div>
        </div>
        {!storeVariants.length ? (
          <div className="commerce-empty-inline">
            No priced active variants exist for this store yet. Add a product with a valid price before creating an order.
          </div>
        ) : (
          <div className="commerce-lines">
            {lines.map((line, index) => (
              <div className="commerce-line-row" key={`${line.variant_id}-${index}`}>
                <label className="commerce-line-select">
                  Product / variant
                  <select
                    value={line.variant_id}
                    onChange={(event) => updateLine(index, { variant_id: event.target.value })}
                  >
                    {storeVariants.map((variant) => (
                      <option key={variant.id} value={variant.id}>
                        {variant.product_name} — {variant.title}
                        {variant.sku ? ` [${variant.sku}]` : ''}
                        {' · '}{formatMoney(variant.price_minor, variant.currency)}
                        {variant.track_inventory ? ` (${variant.stock_quantity} in stock)` : ' (untracked)'}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="commerce-line-qty">
                  Qty
                  <input
                    type="number"
                    min={1}
                    max={10000}
                    value={line.quantity}
                    onChange={(event) => updateLine(index, { quantity: Math.max(1, Number.parseInt(event.target.value || '1', 10) || 1) })}
                  />
                </label>
                <button
                  type="button"
                  className="button-outline-danger commerce-line-remove"
                  onClick={() => removeLine(index)}
                  disabled={lines.length === 1}
                  aria-label="Remove line item"
                >
                  ×
                </button>
              </div>
            ))}
            <button
              type="button"
              className="button-secondary"
              onClick={addLine}
              disabled={lines.length >= storeVariants.length}
            >
              + Add another variant
            </button>
          </div>
        )}
      </div>

      <div className="editor-section">
        <div className="editor-section-heading">
          <span className="section-index">03</span>
          <div>
            <h3>Adjustments & notes</h3>
            <p>Private order notes are visible only to owners and admins.</p>
          </div>
        </div>
        <div className="field-grid two-col">
          <label>
            Tax ({estimate.currency})
            <input name="tax" type="text" inputMode="decimal" value={tax} onChange={(event) => setTax(event.target.value)} />
          </label>
          <label>
            Shipping ({estimate.currency})
            <input name="shipping" type="text" inputMode="decimal" value={shipping} onChange={(event) => setShipping(event.target.value)} />
          </label>
          <label>
            Discount ({estimate.currency})
            <input name="discount" type="text" inputMode="decimal" value={discount} onChange={(event) => setDiscount(event.target.value)} />
          </label>
          <label>
            Payment status
            <input type="text" value="Unpaid — no live payment configured" readOnly disabled />
          </label>
          <label className="field-wide">
            Private notes <span className="field-aside">Owner/admin only · max 1,000 chars</span>
            <textarea name="notes" rows={3} maxLength={1000} value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Delivery instructions or reference note…" />
          </label>
        </div>
      </div>

      <div className="editor-savebar">
        <div>
          <span className="draft-state-dot" />
          <span>
            Estimated total: <strong>{formatMoney(estimate.total, estimate.currency)}</strong> (subtotal {formatMoney(estimate.subtotal, estimate.currency)}) · <strong>Unpaid record only</strong>
          </span>
        </div>
        <button type="submit" className="button-primary" disabled={!storeVariants.length || !lines.length}>
          Create unpaid order <span>↗</span>
        </button>
      </div>
    </form>
  );
}
