'use client';

import { useMemo, useState } from 'react';
import { createFulfilmentAction } from '../../phase4-actions';
import { IdempotencyKeyInput } from '../../IdempotencyKeyInput';

export type FulfilmentLine = { id: string; title: string; quantity: number; remaining: number };
export type FulfilmentMethod = { id: string; name: string };

export function FulfilmentComposer({
  orderId,
  lines,
  methods,
}: {
  orderId: string;
  lines: FulfilmentLine[];
  methods: FulfilmentMethod[];
}) {
  const [quantities, setQuantities] = useState<Record<string, number>>(
    () => Object.fromEntries(lines.map((line) => [line.id, line.remaining > 0 ? line.remaining : 0])),
  );
  const itemsJson = useMemo(
    () => JSON.stringify(lines
      .filter((line) => (quantities[line.id] ?? 0) > 0)
      .map((line) => ({ order_item_id: line.id, quantity: quantities[line.id] }))),
    [lines, quantities],
  );
  const shippable = lines.some((line) => (quantities[line.id] ?? 0) > 0);

  return (
    <form action={createFulfilmentAction} className="phase4-form-grid">
      <input type="hidden" name="order_id" value={orderId} />
      <input type="hidden" name="items_json" value={itemsJson} />
      <div className="phase4-wide">
        {lines.map((line) => (
          <label key={line.id} style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
            <span style={{ flex: 1 }}>{line.title} <small>({line.remaining} unshipped)</small></span>
            <input
              type="number"
              min={0}
              max={line.remaining}
              value={quantities[line.id] ?? 0}
              onChange={(event) => setQuantities((current) => ({
                ...current,
                [line.id]: Math.max(0, Math.min(line.remaining, Number(event.target.value) || 0)),
              }))}
              style={{ width: 80 }}
              aria-label={`Quantity to ship for ${line.title}`}
            />
          </label>
        ))}
      </div>
      <label>Shipping method<select name="shipping_method_id" defaultValue=""><option value="">Not specified</option>{methods.map((method) => <option value={method.id} key={method.id}>{method.name}</option>)}</select></label>
      <label>Carrier<input name="carrier" maxLength={80} placeholder="Courier" /></label>
      <label>Tracking number<input name="tracking_number" maxLength={120} placeholder="Optional" /></label>
      <label className="phase4-wide">Note<input name="note" maxLength={500} placeholder="Packing note" /></label>
      <IdempotencyKeyInput prefix="fulfil" />
      <button className="button-primary" type="submit" disabled={!shippable}>Create shipment ↗</button>
    </form>
  );
}
