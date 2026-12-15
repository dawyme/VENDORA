import { isUuid, parsePriceToMinor, slugify } from './primitives.mjs';

export type ValidatedOptionInput = { name: string; values: string[] };

export function parseProductOptionsInput(raw: string): { ok: true; options: ValidatedOptionInput[] } | { ok: false; error: string } {
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length > 3) return { ok: false, error: 'A product supports up to 3 options (for example, Size and Color).' };
  const options: ValidatedOptionInput[] = [];
  const seenNames = new Set<string>();
  for (const line of lines) {
    const sep = line.indexOf(':');
    if (sep <= 0) return { ok: false, error: 'Format each option as "Name: Value1, Value2".' };
    const name = line.slice(0, sep).trim();
    if (name.length < 1 || name.length > 40) return { ok: false, error: 'Option names must be 1–40 characters.' };
    if (seenNames.has(name.toLowerCase())) return { ok: false, error: `Duplicate option name "${name}".` };
    seenNames.add(name.toLowerCase());
    const values = line
      .slice(sep + 1)
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);
    if (values.length < 1 || values.length > 30) return { ok: false, error: `Option "${name}" must have 1–30 values.` };
    const seenVals = new Set<string>();
    for (const val of values) {
      if (val.length > 60) return { ok: false, error: `Option value "${val}" exceeds 60 characters.` };
      if (seenVals.has(val.toLowerCase())) return { ok: false, error: `Duplicate value "${val}" in option "${name}".` };
      seenVals.add(val.toLowerCase());
    }
    options.push({ name, values });
  }
  return { ok: true, options };
}

export function validateSku(raw: string): { ok: true; value: string | null } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  if (trimmed.length > 64 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(trimmed)) {
    return { ok: false, error: 'SKU must start with a letter or number and use only letters, numbers, dots, underscores, or hyphens (max 64 chars).' };
  }
  return { ok: true, value: trimmed };
}

export function validateProductPayload(input: {
  storeId: string;
  name: string;
  slug: string;
  description: string;
  sku: string;
  price: string;
  compareAtPrice: string;
  currency: string;
  lowStockThreshold: string;
  trackInventory: boolean;
}) {
  if (!isUuid(input.storeId)) return { ok: false as const, error: 'Select a valid store.' };
  const name = input.name.trim();
  if (name.length < 1 || name.length > 200) return { ok: false as const, error: 'Product name must be 1–200 characters.' };
  const slug = input.slug.trim() ? input.slug.trim().toLowerCase() : slugify(name);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 120) {
    return { ok: false as const, error: 'URL slug must contain lowercase letters, numbers, and hyphens only.' };
  }
  if (input.description.length > 10000) return { ok: false as const, error: 'Description must be 10,000 characters or fewer.' };
  const sku = validateSku(input.sku);
  if (!sku.ok) return { ok: false as const, error: sku.error };
  const price = parsePriceToMinor(input.price, { allowEmpty: true });
  if (!price.ok) return { ok: false as const, error: price.error };
  const compareAt = parsePriceToMinor(input.compareAtPrice, { allowEmpty: true });
  if (!compareAt.ok) return { ok: false as const, error: compareAt.error };
  const currency = input.currency.trim().toUpperCase() || 'USD';
  if (!/^[A-Z]{3}$/.test(currency)) return { ok: false as const, error: 'Currency must be a 3-letter ISO code (for example, USD or TTD).' };
  const threshold = Number.parseInt(input.lowStockThreshold || '5', 10);
  if (!Number.isInteger(threshold) || threshold < 0 || threshold > 100000) {
    return { ok: false as const, error: 'Low-stock threshold must be between 0 and 100,000.' };
  }
  return {
    ok: true as const,
    data: {
      storeId: input.storeId,
      name,
      slug,
      description: input.description,
      sku: sku.value,
      priceMinor: price.value,
      compareAtPriceMinor: compareAt.value,
      currency,
      lowStockThreshold: threshold,
      trackInventory: input.trackInventory,
    },
  };
}

export function validateShippingAddress(input: {
  line1?: string;
  line2?: string;
  city?: string;
  region?: string;
  postal_code?: string;
  country?: string;
}): { ok: true; value: Record<string, string> } | { ok: false; error: string } {
  const keys = ['line1', 'line2', 'city', 'region', 'postal_code', 'country'] as const;
  const result: Record<string, string> = {};
  for (const key of keys) {
    const val = (input[key] ?? '').trim();
    if (val.length > 160) return { ok: false, error: `Address field ${key.replace('_', ' ')} must be 160 characters or fewer.` };
    if (val) result[key] = val;
  }
  return { ok: true, value: result };
}

export function validateCustomerPayload(input: {
  fullName: string;
  email: string;
  phone: string;
  notes: string;
  address: { line1?: string; line2?: string; city?: string; region?: string; postal_code?: string; country?: string };
}) {
  const fullName = input.fullName.trim();
  if (fullName.length < 1 || fullName.length > 120) return { ok: false as const, error: 'Customer name must be 1–120 characters.' };
  const email = input.email.trim().toLowerCase() || null;
  if (email && (email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))) {
    return { ok: false as const, error: 'Enter a valid email address.' };
  }
  const phone = input.phone.trim() || null;
  if (phone && (phone.length < 5 || phone.length > 32 || !/^[+0-9() ./-]+$/.test(phone))) {
    return { ok: false as const, error: 'Enter a valid phone number.' };
  }
  const notes = input.notes.trim();
  if (notes.length > 1000) return { ok: false as const, error: 'Notes must be 1,000 characters or fewer.' };
  const address = validateShippingAddress(input.address);
  if (!address.ok) return { ok: false as const, error: address.error };
  return { ok: true as const, data: { fullName, email, phone, notes, shippingAddress: address.value } };
}
