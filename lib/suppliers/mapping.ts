import { SupplierValidationError } from './errors';
import type { SupplierProduct, SupplierVariant } from './types';

export interface SupplierPriceRule {
  mode: 'multiplier' | 'markup_minor' | 'absolute';
  multiplier: number;
  markupMinor: number;
  absoluteMinor: number;
  currency: string | null;
  roundToMinor: number;
}

const CURRENCY_RE = /^[A-Z]{3}$/;

export function normalizePriceRule(value: unknown): SupplierPriceRule {
  const record = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const mode = record.mode === 'multiplier' || record.mode === 'markup_minor' || record.mode === 'absolute' ? record.mode : 'multiplier';
  const multiplier = typeof record.multiplier === 'number' && Number.isFinite(record.multiplier) && record.multiplier >= 0 ? record.multiplier : 1;
  const markupMinor = typeof record.markupMinor === 'number' && Number.isSafeInteger(record.markupMinor) && record.markupMinor >= 0 ? record.markupMinor : 0;
  const absoluteMinor = typeof record.absoluteMinor === 'number' && Number.isSafeInteger(record.absoluteMinor) && record.absoluteMinor >= 0 ? record.absoluteMinor : 0;
  const currency = typeof record.currency === 'string' && CURRENCY_RE.test(record.currency) ? record.currency : null;
  const roundToMinor = typeof record.roundToMinor === 'number' && Number.isSafeInteger(record.roundToMinor) && record.roundToMinor > 0 && record.roundToMinor <= 10000 ? record.roundToMinor : 100;
  return { mode, multiplier, markupMinor, absoluteMinor, currency, roundToMinor };
}

function roundTo(value: number, step: number): number {
  return Math.round(value / step) * step;
}

/** Convert a supplier cost into a merchant sale price without inventing margin rules. */
export function applyPriceRule(input: { costMinor: number | null; currency: string | null }, rule: SupplierPriceRule): { priceMinor: number | null; currency: string | null } {
  const currency = rule.currency ?? input.currency;
  if (input.costMinor === null) return { priceMinor: null, currency };
  if (rule.mode === 'absolute') {
    return { priceMinor: rule.absoluteMinor, currency: rule.currency ?? input.currency };
  }
  const base = rule.mode === 'markup_minor' ? input.costMinor + rule.markupMinor : Math.round(input.costMinor * rule.multiplier);
  return { priceMinor: roundTo(Math.max(0, base), rule.roundToMinor), currency };
}

export function supplierProductRow(product: SupplierProduct) {
  return {
    external_product_id: product.externalProductId,
    name: product.name,
    description: product.description,
    images: product.images,
    sku: product.sku,
    cost_minor: product.costMinor,
    currency: product.currency,
    availability: product.availability,
    shipping_information: product.shippingInformation,
    provider_metadata: product.providerMetadata,
    external_updated_at: product.externalUpdatedAt,
  };
}

export function supplierVariantRows(product: SupplierProduct, supplierProductId: string) {
  return product.variants.map((variant: SupplierVariant) => ({
    supplier_product_id: supplierProductId,
    external_variant_id: variant.externalVariantId,
    sku: variant.sku,
    name: variant.name,
    options: variant.options,
    cost_minor: variant.costMinor,
    currency: variant.currency,
    inventory_quantity: variant.inventoryQuantity,
    availability: variant.availability,
  }));
}

export interface MerchantProductDraft {
  name: string;
  description: string;
  priceMinor: number | null;
  currency: string | null;
  sku: string | null;
  images: string[];
}

/** Build a merchant product draft. Existing merchant products are never overwritten silently. */
export function buildMerchantProductDraft(product: SupplierProduct, priceRule: SupplierPriceRule, existing?: { name?: string; description?: string } | null): MerchantProductDraft {
  const cheapest = product.variants.reduce<number | null>((lowest, variant) => {
    if (variant.costMinor === null) return lowest;
    return lowest === null ? variant.costMinor : Math.min(lowest, variant.costMinor);
  }, null);
  const cost = cheapest ?? product.costMinor;
  const priced = applyPriceRule({ costMinor: cost, currency: product.currency }, priceRule);
  return {
    name: existing?.name ?? product.name,
    description: existing?.description ?? product.description,
    priceMinor: priced.priceMinor,
    currency: priced.currency,
    sku: product.sku ?? product.variants.find((variant) => variant.sku)?.sku ?? null,
    images: product.images.slice(0, 10),
  };
}

export function assertMappingTarget(input: { merchantProductId?: string | null; supplierVariantId?: string | null }): void {
  if (input.merchantProductId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.merchantProductId)) {
    throw new SupplierValidationError('A valid merchant product is required for a supplier mapping.');
  }
  if (input.supplierVariantId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.supplierVariantId)) {
    throw new SupplierValidationError('A valid supplier variant is required for a supplier mapping.');
  }
}

export function mappingIdempotencyKey(merchantProductId: string, supplierVariantId: string): string {
  return `mapping:${merchantProductId}:${supplierVariantId}`;
}
