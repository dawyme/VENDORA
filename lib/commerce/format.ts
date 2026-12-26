export type ProductStatus = 'draft' | 'published' | 'archived';
export type VariantStatus = 'active' | 'archived';
export type StockState = 'in_stock' | 'low_stock' | 'out_of_stock' | 'backorder' | 'untracked';
export type CustomerStatus = 'active' | 'archived';
export type OrderStatus = 'draft' | 'pending' | 'confirmed' | 'fulfilled' | 'cancelled';
export type InventoryReason =
  | 'initial_stock'
  | 'manual_adjustment'
  | 'restock'
  | 'damage_loss'
  | 'order_reserved'
  | 'order_cancelled'
  | 'return_restock'
  | 'correction';

export const MANUAL_INVENTORY_REASONS: ReadonlyArray<{ value: Exclude<InventoryReason, 'order_reserved' | 'order_cancelled'>; label: string }> = [
  { value: 'restock', label: 'Restock received' },
  { value: 'manual_adjustment', label: 'Manual adjustment' },
  { value: 'damage_loss', label: 'Damage / shrinkage' },
  { value: 'return_restock', label: 'Return restock' },
  { value: 'correction', label: 'Cycle count correction' },
  { value: 'initial_stock', label: 'Opening stock' },
];

export const ORDER_TRANSITIONS: Readonly<Record<OrderStatus, ReadonlyArray<{ to: OrderStatus; label: string }>>> = {
  draft: [
    { to: 'pending', label: 'Submit as pending order (reserve stock)' },
    { to: 'cancelled', label: 'Cancel draft' },
  ],
  pending: [
    { to: 'confirmed', label: 'Confirm order' },
    { to: 'cancelled', label: 'Cancel order & restore stock' },
  ],
  confirmed: [
    { to: 'fulfilled', label: 'Mark fulfilled (unpaid record)' },
    { to: 'cancelled', label: 'Cancel order & restore stock' },
  ],
  fulfilled: [],
  cancelled: [],
};

import { isUuid, parsePercentageToBasisPoints, parsePriceToMinor, slugify } from './primitives.mjs';
export { isUuid, parsePercentageToBasisPoints, parsePriceToMinor, slugify };

export function formatMoney(minor: number | null | undefined, currency = 'USD'): string {
  if (minor === null || minor === undefined || !Number.isFinite(minor)) return 'Not set';
  const safeCurrency = /^[A-Z]{3}$/.test(currency) ? currency : 'USD';
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: safeCurrency }).format(minor / 100);
  } catch {
    return `${safeCurrency} ${(minor / 100).toFixed(2)}`;
  }
}

export function stockStateFor(params: {
  trackInventory: boolean;
  stockQuantity: number;
  lowStockThreshold: number;
  allowBackorder?: boolean;
}): StockState {
  if (!params.trackInventory) return 'untracked';
  if (params.stockQuantity > params.lowStockThreshold) return 'in_stock';
  if (params.stockQuantity > 0) return 'low_stock';
  if (params.allowBackorder) return 'backorder';
  return 'out_of_stock';
}

export function stockStateLabel(state: StockState): string {
  switch (state) {
    case 'in_stock': return 'In stock';
    case 'low_stock': return 'Low stock';
    case 'out_of_stock': return 'Out of stock';
    case 'backorder': return 'Backorder';
    case 'untracked': return 'Untracked';
  }
}

export function escapeIlike(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function safePage(raw: string | undefined): number {
  const parsed = Number.parseInt(raw ?? '1', 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return Math.min(parsed, 10000);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatReasonLabel(reason: string): string {
  return reason.replaceAll('_', ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function sanitizeNextError(error: { code?: string; message?: string } | null | undefined, fallback: string): string {
  if (!error?.message) return fallback;
  const known = [
    'Plan product limit reached',
    'Plan monthly order limit reached',
    'Plan storage limit reached',
    'Plan entitlement enforcement unavailable',
    'Add at least one active variant with a valid price before publishing',
    'Published products must keep at least one active variant',
    'Insufficient stock: inventory cannot become negative',
    'Idempotency key was already used for a different inventory movement',
    'Idempotency key was already used for a different order payload',
    'Archived customers cannot be assigned to new orders',
    'Archived products or variants cannot be added to new orders',
    'All order items must belong to the selected store',
    'All items in an order must use the same currency',
    'Order discount cannot exceed order subtotal, tax, and shipping',
    'A product supports up to 10 images',
    'A product supports up to 3 options',
    'Owner or admin permission required',
    'Plan monthly order limit reached',
    'Too many checkout attempts',
    'Insufficient stock for a selected item',
    'One or more selected items are unavailable',
    'Online payments are not enabled for this store',
    'Select an available shipping method',
    'The selected provider does not support this order currency',
    'Shipping method currency does not match the order currency',
    'Idempotency key was already used for a different checkout payload',
    'Refund amount exceeds the remaining refundable balance',
    'Only orders with a verified captured payment can be refunded',
    'No verified payment session exists for this order',
    'Only pending refunds can be cancelled or marked failed',
    'Idempotency key was already used for a different refund',
    'Invalid shipment status transition',
    'Shipment quantity exceeds the remaining unshipped quantity for a line item',
    'Only orders with a verified payment can be fulfilled',
    'Cancelled orders cannot be shipped',
    'Shipped orders cannot be cancelled',
    'Refund the captured payment before cancelling this order',
    'A verified payment-provider webhook is required to mark an order paid',
  ];
  for (const snippet of known) {
    if (error.message.includes(snippet)) return snippet + '.';
  }
  if (error.code === '23505') {
    if (/sku/i.test(error.message)) return 'That SKU is already used by another record in your organization.';
    if (/slug/i.test(error.message)) return 'That URL slug is already used in this store.';
    if (/email/i.test(error.message)) return 'A customer with that email already exists in your organization.';
    return 'A record with those unique details already exists.';
  }
  return fallback;
}
