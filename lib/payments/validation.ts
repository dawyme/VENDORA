import { isUuid, parsePriceToMinor } from '@/lib/commerce/primitives.mjs';
import { validateShippingAddress } from '@/lib/commerce/validation';
import { getCatalogEntry, isKnownProviderCode } from './catalog';
import { normalizeIsoCountryCode } from '@/lib/commerce/countries';

export type CheckoutLine = { variant_id: string; quantity: number };

export function parseCheckoutItems(raw: string): { ok: true; value: CheckoutLine[] } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'Your cart could not be read. Reload the store and try again.' };
  }
  if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > 100) {
    return { ok: false, error: 'Add at least one item to your cart.' };
  }
  const lines: CheckoutLine[] = [];
  for (const entry of parsed) {
    const variantId = typeof (entry as { variant_id?: unknown })?.variant_id === 'string'
      ? String((entry as { variant_id: string }).variant_id).trim()
      : '';
    const quantity = Number((entry as { quantity?: unknown })?.quantity);
    if (!isUuid(variantId) || !Number.isInteger(quantity) || quantity < 1 || quantity > 10000) {
      return { ok: false, error: 'Your cart contains an invalid item or quantity.' };
    }
    lines.push({ variant_id: variantId, quantity });
  }
  return { ok: true, value: lines };
}

export function validateCheckoutInput(input: {
  storeSlug: string;
  itemsJson: string;
  buyerEmail: string;
  buyerName: string;
  shippingMethodCode: string;
  providerCode: string;
  walletCode?: string;
  flowType?: string;
  customerCountry?: string;
  buyerPhone?: string;
  orderNotes?: string;
  idempotencyKey: string;
  address: { line1?: string; line2?: string; city?: string; region?: string; postal_code?: string; country?: string };
}): {
  ok: true;
  data: {
    storeSlug: string;
    items: CheckoutLine[];
    buyerEmail: string;
    buyerName: string;
    shippingMethodCode: string;
    providerCode: string;
    walletCode: string | null;
    flowType: string | null;
    customerCountry: string | null;
    buyerPhone: string | null;
    orderNotes: string;
    idempotencyKey: string;
    shippingAddress: Record<string, string>;
  };
} | { ok: false; error: string } {
  const storeSlug = input.storeSlug.trim().toLowerCase();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(storeSlug) || storeSlug.length > 48) {
    return { ok: false, error: 'Invalid store address.' };
  }
  const items = parseCheckoutItems(input.itemsJson);
  if (!items.ok) return items;
  const buyerEmail = input.buyerEmail.trim().toLowerCase();
  if (buyerEmail.length < 3 || buyerEmail.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(buyerEmail)) {
    return { ok: false, error: 'Enter a valid email address.' };
  }
  const buyerName = input.buyerName.trim();
  if (buyerName.length < 1 || buyerName.length > 120) return { ok: false, error: 'Enter your full name.' };
  const buyerPhone = (input.buyerPhone ?? '').trim();
  if (buyerPhone && (buyerPhone.length < 5 || buyerPhone.length > 32 || !/^[+0-9() ./-]+$/.test(buyerPhone))) {
    return { ok: false, error: 'Enter a valid phone number.' };
  }
  const orderNotes = (input.orderNotes ?? '').trim();
  if (orderNotes.length > 1000) return { ok: false, error: 'Order notes must be 1000 characters or fewer.' };
  const address = validateShippingAddress(input.address);
  if (!address.ok) return address;
  if (!address.value.line1 || !address.value.city || !address.value.country) {
    return { ok: false, error: 'Street, city and country are required for delivery.' };
  }
  const country = normalizeIsoCountryCode(address.value.country);
  if (!country) return { ok: false, error: 'Select a valid ISO-2 country.' };
  address.value.country = country;
  const shippingMethodCode = input.shippingMethodCode.trim();
  if (!/^[a-z][a-z0-9_-]{0,59}$/.test(shippingMethodCode)) return { ok: false, error: 'Select a shipping method.' };
  const providerCode = input.providerCode.trim();
  if (!isKnownProviderCode(providerCode)) return { ok: false, error: 'Select a payment method.' };
  const entry = getCatalogEntry(providerCode);
  if (!entry || entry.integrationStatus === 'unavailable_or_discontinued') return { ok: false, error: 'This payment method is not available.' };
  const walletCode = (input.walletCode ?? '').trim() || null;
  const flowType = (input.flowType ?? '').trim() || null;
  const customerCountry = (input.customerCountry ?? '').trim().toUpperCase() || null;
  if (customerCountry && !/^[A-Z]{2}$/.test(customerCountry)) return { ok: false, error: 'Select a valid customer country.' };
  if (walletCode) {
    const wallet = getCatalogEntry(walletCode);
    if (!wallet?.isWallet) return { ok: false, error: 'Select a valid external wallet.' };
    if (!flowType || !wallet.flows.includes(flowType)) return { ok: false, error: 'Select a supported wallet flow.' };
  }
  const idempotencyKey = input.idempotencyKey.trim();
  if (idempotencyKey.length < 8 || idempotencyKey.length > 160) {
    return { ok: false, error: 'Your checkout session expired. Reload the page and try again.' };
  }
  return {
    ok: true,
    data: { storeSlug, items: items.value, buyerEmail, buyerName, buyerPhone: buyerPhone || null, orderNotes, shippingMethodCode, providerCode, walletCode, flowType, customerCountry, idempotencyKey, shippingAddress: address.value },
  };
}

export function parseRefundAmount(raw: string): { ok: true; value: number } | { ok: false; error: string } {
  const parsed = parsePriceToMinor(raw);
  if (!parsed.ok) return parsed;
  if (parsed.value === null || parsed.value <= 0) return { ok: false, error: 'Enter a refund amount greater than zero.' };
  return { ok: true, value: parsed.value };
}

export function parseFulfilmentItems(raw: string): { ok: true; value: Array<{ order_item_id: string; quantity: number }> } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'Shipment lines could not be read.' };
  }
  if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > 100) {
    return { ok: false, error: 'Add at least one shipment line.' };
  }
  const items: Array<{ order_item_id: string; quantity: number }> = [];
  for (const entry of parsed) {
    const id = typeof (entry as { order_item_id?: unknown })?.order_item_id === 'string'
      ? String((entry as { order_item_id: string }).order_item_id).trim()
      : '';
    const quantity = Number((entry as { quantity?: unknown })?.quantity);
    if (!isUuid(id) || !Number.isInteger(quantity) || quantity < 1 || quantity > 10000) {
      return { ok: false, error: 'Each shipment line requires a valid order item and quantity.' };
    }
    items.push({ order_item_id: id, quantity });
  }
  return { ok: true, value: items };
}
