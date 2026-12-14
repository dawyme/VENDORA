import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SupplierRegistry, supplierRegistry } from '../lib/suppliers/registry.ts';
import { importIdempotencyKey, validateSupplierInventory, validateSupplierProduct } from '../lib/suppliers/normalization.ts';
import { assertFulfillablePaidOrder, decryptSupplierCredentials, encryptSupplierCredentials, requireCapability, supplierFulfilmentIdempotencyKey } from '../lib/suppliers/security.ts';

const capabilities = { catalogImport: true, productSync: true, inventorySync: true, orderSubmission: false, orderTracking: false, orderCancellation: false, webhooks: false };
const adapter = (overrides = {}) => ({
  providerKey: 'example_supplier', displayName: 'Example Supplier', supplierType: 'custom', capabilities,
  connect: async () => {}, testConnection: async () => ({ ok: true }), disconnect: async () => {},
  importCatalog: async () => ({ products: [], nextCursor: null }), syncProducts: async () => [], syncInventory: async () => [],
  getProduct: async () => null, getInventory: async () => null, createOrder: async () => { throw new Error('unsupported'); }, getOrder: async () => null,
  ...overrides,
});

test('provider registry validates identity and capability declarations and stays empty by default', () => {
  assert.equal(supplierRegistry.list().length, 0);
  const registry = new SupplierRegistry();
  const definition = { providerKey: 'example_supplier', displayName: 'Example Supplier', supplierType: 'custom', capabilities, create: () => adapter() };
  registry.register(definition);
  assert.deepEqual(registry.list().map(({ providerKey }) => providerKey), ['example_supplier']);
  assert.equal(registry.create('example_supplier').providerKey, definition.providerKey);
  assert.throws(() => registry.register(definition), /already registered/);
  assert.throws(() => registry.create('printify'), /not available/);
  assert.throws(() => new SupplierRegistry().register({ ...definition, capabilities: { ...capabilities, webhooks: undefined } }), /Missing capability/);
  const badRegistry = new SupplierRegistry();
  badRegistry.register({ ...definition, create: () => adapter({ providerKey: 'wrong_provider' }) });
  assert.throws(() => badRegistry.create('example_supplier'), /identity/);
});

test('unsupported supplier operations fail capability checks instead of being advertised', () => {
  assert.doesNotThrow(() => requireCapability(adapter(), 'inventorySync'));
  assert.throws(() => requireCapability(adapter(), 'orderSubmission'), /does not support/);
});

test('supplier product normalization validates stable external IDs and limits untrusted fields', () => {
  const normalized = validateSupplierProduct({
    providerKey: 'example_supplier', externalProductId: ' ext-1 ', name: ' Linen shirt ', description: 'x'.repeat(12000),
    images: ['https://cdn.example/image.jpg', 'javascript:alert(1)'], sku: 'sku-1', variants: [{
      externalVariantId: 'variant-1', name: 'Blue / S', options: { color: 'blue', size: 'S', ignored: 2 }, costMinor: 1299,
      currency: 'USD', inventoryQuantity: -5, availability: 'available', metadata: { origin: 'api' },
    }], costMinor: 1999, currency: 'USD', availability: 'available', shippingInformation: { estimate: '3-5 days' },
    providerMetadata: { source: 'example' }, externalUpdatedAt: '2026-12-01T00:00:00.000Z',
  }, 'example_supplier');
  assert.equal(normalized.name, 'Linen shirt');
  assert.equal(normalized.externalProductId, 'ext-1');
  assert.equal(normalized.description.length, 10000);
  assert.deepEqual(normalized.images, ['https://cdn.example/image.jpg']);
  assert.deepEqual(normalized.variants[0].options, { color: 'blue', size: 'S' });
  assert.equal(normalized.variants[0].inventoryQuantity, null);
  assert.throws(() => validateSupplierProduct({ providerKey: 'other', externalProductId: '1', name: 'x', variants: [] }, 'example_supplier'), /invalid product identifier/);
  assert.throws(() => validateSupplierProduct({ providerKey: 'example_supplier', externalProductId: '1', name: 'x', variants: [{ externalVariantId: '', name: 'No id' }] }, 'example_supplier'), /invalid product variant/);
});

test('inventory normalization and sync idempotency are stable and deterministic', () => {
  assert.deepEqual(validateSupplierInventory({ externalVariantId: 'v1', quantity: 3, availability: 'available', updatedAt: null }), {
    externalVariantId: 'v1', quantity: 3, availability: 'available', updatedAt: null,
  });
  assert.equal(validateSupplierInventory({ externalVariantId: 'v1', quantity: -4 }).quantity, null);
  assert.equal(importIdempotencyKey('provider', 'catalog_import', ['b', 'a', 'b']), importIdempotencyKey('provider', 'catalog_import', ['a', 'b']));
  assert.notEqual(importIdempotencyKey('provider', 'catalog_import', ['a']), importIdempotencyKey('provider', 'catalog_import', ['b']));
  assert.equal(supplierFulfilmentIdempotencyKey('order-1', 'connection-1'), supplierFulfilmentIdempotencyKey('order-1', 'connection-1'));
});

test('supplier credential envelope is authenticated and paid-order guard rejects ineligible orders', () => {
  const old = process.env.SUPPLIER_CREDENTIALS_ENCRYPTION_KEY;
  process.env.SUPPLIER_CREDENTIALS_ENCRYPTION_KEY = 'ab'.repeat(32);
  try {
    const envelope = encryptSupplierCredentials({ apiToken: 'secret-example-token' });
    assert.equal(envelope.includes('secret-example-token'), false);
    assert.deepEqual(decryptSupplierCredentials(envelope), { apiToken: 'secret-example-token' });
    const [version, iv, tag, ciphertext] = envelope.split('.');
    const changedTag = `${tag[0] === 'A' ? 'B' : 'A'}${tag.slice(1)}`;
    assert.throws(() => decryptSupplierCredentials([version, iv, changedTag, ciphertext].join('.')), /could not be decrypted/);
  } finally {
    if (old === undefined) delete process.env.SUPPLIER_CREDENTIALS_ENCRYPTION_KEY;
    else process.env.SUPPLIER_CREDENTIALS_ENCRYPTION_KEY = old;
  }
  const base = { id: 'o1', organizationId: 'org1', paymentStatus: 'paid', orderStatus: 'confirmed', paymentVerifiedAt: '2026-12-12T00:00:00Z', refundVerifiedAt: null };
  assert.doesNotThrow(() => assertFulfillablePaidOrder(base));
  for (const patch of [
    { paymentStatus: 'pending' }, { paymentStatus: 'refunded' }, { paymentStatus: 'partially_refunded' },
    { paymentVerifiedAt: null }, { refundVerifiedAt: '2026-12-12T00:00:00Z' }, { orderStatus: 'cancelled' },
  ]) assert.throws(() => assertFulfillablePaidOrder({ ...base, ...patch }), /Only verified, paid/);
});
