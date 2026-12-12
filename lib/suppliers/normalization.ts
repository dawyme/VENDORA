import { createHash } from 'node:crypto';
import type { SupplierInventory, SupplierProduct, SupplierVariant } from './types';

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const boundedText = (value: unknown, max: number, fallback = ''): string => typeof value === 'string' ? value.slice(0, max) : fallback;
const money = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

/** Validate at the provider boundary. Provider payloads remain metadata, not trusted schema. */
export function validateSupplierProduct(value: unknown, expectedProviderKey: string): SupplierProduct {
  if (!isRecord(value) || value.providerKey !== expectedProviderKey || typeof value.externalProductId !== 'string' || !value.externalProductId.trim()) {
    throw new Error('Supplier returned an invalid product identifier.');
  }
  if (typeof value.name !== 'string' || !value.name.trim() || !Array.isArray(value.variants)) throw new Error('Supplier returned an invalid product.');
  const images = Array.isArray(value.images)
    ? value.images.filter((item): item is string => typeof item === 'string' && item.startsWith('https://')).slice(0, 30)
    : [];
  const variants = value.variants.slice(0, 500).map((item): SupplierVariant => {
    if (!isRecord(item) || typeof item.externalVariantId !== 'string' || !item.externalVariantId.trim() || typeof item.name !== 'string') {
      throw new Error('Supplier returned an invalid product variant.');
    }
    const options = isRecord(item.options) ? Object.fromEntries(Object.entries(item.options).filter((entry): entry is [string, string] => typeof entry[1] === 'string').slice(0, 30)) : {};
    return {
      externalVariantId: item.externalVariantId.trim().slice(0, 255), sku: boundedText(item.sku, 128) || null,
      name: item.name.slice(0, 250), options, costMinor: money(item.costMinor),
      currency: typeof item.currency === 'string' && /^[A-Z]{3}$/.test(item.currency) ? item.currency : null,
      inventoryQuantity: typeof item.inventoryQuantity === 'number' && Number.isSafeInteger(item.inventoryQuantity) && item.inventoryQuantity >= 0 ? item.inventoryQuantity : null,
      availability: item.availability === 'available' || item.availability === 'unavailable' ? item.availability : 'unknown',
      metadata: isRecord(item.metadata) ? item.metadata : {},
    };
  });
  return {
    providerKey: expectedProviderKey,
    externalProductId: value.externalProductId.trim().slice(0, 255),
    name: value.name.trim().slice(0, 250),
    description: boundedText(value.description, 10000), images,
    sku: boundedText(value.sku, 128) || null, variants,
    costMinor: money(value.costMinor),
    currency: typeof value.currency === 'string' && /^[A-Z]{3}$/.test(value.currency) ? value.currency : null,
    availability: value.availability === 'available' || value.availability === 'unavailable' ? value.availability : 'unknown',
    shippingInformation: isRecord(value.shippingInformation) ? value.shippingInformation : {},
    providerMetadata: isRecord(value.providerMetadata) ? value.providerMetadata : {},
    externalUpdatedAt: typeof value.externalUpdatedAt === 'string' && !Number.isNaN(Date.parse(value.externalUpdatedAt)) ? value.externalUpdatedAt : null,
  };
}

export function validateSupplierInventory(value: unknown): SupplierInventory {
  if (!isRecord(value) || typeof value.externalVariantId !== 'string' || !value.externalVariantId.trim()) throw new Error('Supplier returned invalid inventory.');
  const quantity = value.quantity;
  return {
    externalVariantId: value.externalVariantId.slice(0, 255),
    quantity: typeof quantity === 'number' && Number.isSafeInteger(quantity) && quantity >= 0 ? quantity : null,
    availability: value.availability === 'available' || value.availability === 'unavailable' ? value.availability : 'unknown',
    updatedAt: typeof value.updatedAt === 'string' && !Number.isNaN(Date.parse(value.updatedAt)) ? value.updatedAt : null,
  };
}

export function importIdempotencyKey(providerKey: string, operation: string, externalIds: string[]): string {
  const stableIds = [...new Set(externalIds)].sort();
  const digest = createHash('sha256').update(`${providerKey}\u0000${operation}\u0000${stableIds.join('\u0000')}`).digest('hex');
  return `${providerKey}:${operation}:${digest}`.slice(0, 200);
}
