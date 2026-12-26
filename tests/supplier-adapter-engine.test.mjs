import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { installSupplierProviders, installedSupplierProviderKeys, createInstalledSupplierAdapter } from '../lib/suppliers/providers/index.ts';
import { supplierProviderCatalog, supplierStatusLabel, supplierCapabilityList } from '../lib/suppliers/catalog.ts';
import { redactUrl, redactHeaders, requestSupplierApi, validatePublicSupplierUrl, isPublicIpAddress } from '../lib/suppliers/http.ts';
import { SupplierApiError, SupplierCapabilityError, SupplierAuthError, safeSupplierError } from '../lib/suppliers/errors.ts';
import { encryptSupplierCredentialsObject, decryptSupplierCredentialsObject, verifyLooseHmacSignature, supplierCredentialHint } from '../lib/suppliers/security.ts';
import { normalizePriceRule, applyPriceRule, buildMerchantProductDraft, assertMappingTarget } from '../lib/suppliers/mapping.ts';
import { validateSupplierProduct } from '../lib/suppliers/normalization.ts';

const migration = readFileSync('supabase/migrations/20261226082151_supplier_adapter_engine.sql', 'utf8');
const hardeningMigration = readFileSync('supabase/migrations/20261226120000_supplier_actor_and_paid_order_guards.sql', 'utf8');

test('supplier adapter catalog is honest about providers, capabilities and partnership gates', () => {
  assert.ok(supplierProviderCatalog.length >= 7);
  const keys = supplierProviderCatalog.map((entry) => entry.providerKey);
  assert.equal(new Set(keys).size, keys.length);
  for (const entry of supplierProviderCatalog) {
    assert.match(entry.providerKey, /^[a-z][a-z0-9_-]{1,63}$/);
    assert.ok(entry.displayName.length > 0);
    assert.ok(entry.credentialFields.length > 0 || entry.providerKey === 'custom_api');
    assert.ok(supplierStatusLabel(entry.integrationStatus).length > 0);
    for (const capability of supplierCapabilityList(entry.capabilities)) assert.equal(typeof capability, 'string');
  }
  const printify = supplierProviderCatalog.find((entry) => entry.providerKey === 'printify');
  // Printify has no public variant stock endpoint: inventory sync must stay disabled.
  assert.equal(printify.capabilities.inventorySync, false);
  const alibaba = supplierProviderCatalog.find((entry) => entry.providerKey === 'alibaba');
  assert.equal(alibaba.requiresPartnership, true);
  assert.equal(alibaba.capabilities.orderSubmission, false);
  assert.equal(alibaba.integrationStatus, 'partnership_required');
  const tt = supplierProviderCatalog.find((entry) => entry.providerKey === 'tt_regional');
  assert.ok(tt.regions.includes('TT'));
  assert.ok(tt.currencies.includes('TTD'));
  const custom = supplierProviderCatalog.find((entry) => entry.providerKey === 'custom_api');
  assert.equal(custom.capabilitiesConfigurable, true);
});

test('installing providers registers adapters whose capabilities match the catalog', async () => {
  installSupplierProviders();
  const installed = installedSupplierProviderKeys();
  for (const entry of supplierProviderCatalog) assert.ok(installed.includes(entry.providerKey));
  const custom = createInstalledSupplierAdapter('custom_api', {});
  assert.equal(custom.providerKey, 'custom_api');
  assert.equal(custom.capabilities.catalogImport, false);
  assert.equal(custom.capabilities.orderSubmission, false);
  await assert.rejects(() => custom.getInventory('v1'), /does not support/);
  const configured = createInstalledSupplierAdapter('custom_api', {
    baseUrl: 'https://supplier.example/api',
    endpoint_products: '/products',
    endpoint_inventory: '/inventory/{id}',
    endpoint_orders: '/orders',
  });
  assert.equal(configured.capabilities.catalogImport, true);
  assert.equal(configured.capabilities.inventorySync, true);
  assert.equal(configured.capabilities.orderSubmission, true);
  assert.equal(configured.capabilities.orderCancellation, false);
  await configured.connect({});
  await assert.rejects(() => configured.createOrder({ idempotencyKey: 'k', externalOrderReference: 'r', currency: 'USD', items: [], shippingAddress: {} }), /requires at least one item/);
});

test('supplier HTTP runtime redacts secrets and refuses insecure base URLs', async () => {
  assert.equal(redactUrl('https://api.example.com/v1?access_token=secret&page=2'), 'https://api.example.com/v1?access_token=%5Bredacted%5D&page=2');
  const headers = redactHeaders({ Authorization: 'Bearer secret', 'X-API-Key': 'key', Accept: 'application/json' });
  assert.equal(headers.Authorization, '[redacted]');
  assert.equal(headers['X-API-Key'], '[redacted]');
  assert.equal(headers.Accept, 'application/json');
  await assert.rejects(
    () => requestSupplierApi({ method: 'GET', baseUrl: 'http://insecure.example', path: '/products' }),
    /HTTPS/,
  );
  await assert.rejects(
    () => requestSupplierApi({ method: 'GET', baseUrl: 'https://127.0.0.1:1', path: '/products', timeoutMs: 100, maxAttempts: 1 }),
    (error) => error instanceof SupplierApiError || error.name === 'SupplierTimeoutError',
  );
});

test('custom supplier URLs cannot reach private, loopback or link-local addresses', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => { fetchCalls += 1; throw new Error('network must not be reached'); };
  try {
    const blocked = [
      'https://127.0.0.1/admin',
      'https://127.1/admin',
      'https://2130706433/admin',            // decimal 127.0.0.1
      'https://0x7f000001/admin',            // hex 127.0.0.1
      'https://0177.0.0.1/admin',            // octal 127.0.0.1
      'https://10.0.0.9/products',
      'https://172.16.0.9/products',
      'https://192.168.1.1/products',
      'https://100.64.1.1/products',         // CGNAT
      'https://0.0.0.0/products',
      'https://169.254.169.254/latest/meta-data/',
      'https://2852039166/latest/meta-data/', // decimal 169.254.169.254
      'https://[::1]/admin',
      'https://[::ffff:127.0.0.1]/admin',     // IPv4-mapped loopback
      'https://[fe80::1]/admin',             // link-local
      'https://[fd00::1]/admin',             // unique-local
      'https://localhost/admin',
      'https://supplier.local/admin',
      'https://metadata/admin',              // single-label internal name
      'https://user:password@8.8.8.8/products', // embedded credentials
      'https://supplier.example.com@169.254.169.254/latest/meta-data/', // userinfo host trick
      'http://supplier.example.com/products',   // not HTTPS
    ];
    for (const baseUrl of blocked) {
      assert.throws(() => validatePublicSupplierUrl(baseUrl), /public HTTPS/, baseUrl);
      await assert.rejects(
        () => requestSupplierApi({ method: 'GET', baseUrl, path: '/products', maxAttempts: 1 }),
        /public HTTPS/,
        baseUrl,
      );
    }
    assert.equal(fetchCalls, 0);

    // The custom adapter itself refuses a metadata/private base URL before any request.
    const custom = createInstalledSupplierAdapter('custom_api', {
      baseUrl: 'https://169.254.169.254/latest', endpoint_products: '/products',
    });
    await custom.connect({});
    await assert.rejects(() => custom.testConnection(), /public HTTPS/);
    assert.equal(fetchCalls, 0);

    // Public HTTPS supplier endpoints remain allowed by the synchronous validator.
    for (const url of ['https://api.printful.com', 'https://supplier.example.com/api', 'https://8.8.8.8/api']) {
      assert.doesNotThrow(() => validatePublicSupplierUrl(url), url);
    }
    assert.equal(isPublicIpAddress('8.8.8.8'), true);
    assert.equal(isPublicIpAddress('2606:4700:4700::1111'), true);
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.0.1', '169.254.169.254', '100.64.0.1', '::1', '::ffff:127.0.0.1', 'fe80::1', 'fd00::1', 'ff02::1']) {
      assert.equal(isPublicIpAddress(ip), false, ip);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('supplier error taxonomy keeps provider detail out of tenant-visible messages', () => {
  const api = new SupplierApiError('provider returned 500 for https://secret.example', { status: 500, providerCode: 'printful' });
  assert.equal(api.safeMessage.includes('secret.example'), false);
  assert.equal(api.retryable, true);
  const auth = new SupplierAuthError('bad token', 'printful');
  assert.equal(auth.retryable, false);
  assert.equal(safeSupplierError(new Error('https://internal.example/token=abc')), 'The supplier operation failed for an unknown reason.');
  assert.equal(safeSupplierError(api), api.safeMessage);
  assert.throws(() => { throw new SupplierCapabilityError('Printify does not support inventory sync for this connection.'); }, /does not support/);
});

test('supplier credential object envelope is authenticated and only masked hints are exposed', () => {
  const old = process.env.SUPPLIER_CREDENTIALS_ENCRYPTION_KEY;
  process.env.SUPPLIER_CREDENTIALS_ENCRYPTION_KEY = 'cd'.repeat(32);
  try {
    const envelope = encryptSupplierCredentialsObject({ accessToken: 'secret-token-value' });
    assert.equal(JSON.stringify(envelope).includes('secret-token-value'), false);
    assert.deepEqual(decryptSupplierCredentialsObject(envelope), { accessToken: 'secret-token-value' });
    const tampered = { ...envelope, tag: `${envelope.tag[0] === 'A' ? 'B' : 'A'}${envelope.tag.slice(1)}` };
    assert.throws(() => decryptSupplierCredentialsObject(tampered), /could not be decrypted/);
    assert.equal(supplierCredentialHint('sk-live-1234'), '••••1234');
  } finally {
    if (old === undefined) delete process.env.SUPPLIER_CREDENTIALS_ENCRYPTION_KEY;
    else process.env.SUPPLIER_CREDENTIALS_ENCRYPTION_KEY = old;
  }
});

test('supplier webhook signatures verify only authentic payloads', () => {
  const secret = 'whsec_example';
  const body = JSON.stringify({ id: 'evt_1', type: 'order.shipped' });
  const hex = createHmac('sha256', secret).update(body, 'utf8').digest('hex');
  const base64 = createHmac('sha256', secret).update(body, 'utf8').digest('base64');
  assert.equal(verifyLooseHmacSignature(secret, hex, body), true);
  assert.equal(verifyLooseHmacSignature(secret, base64, body), true);
  assert.equal(verifyLooseHmacSignature(secret, hex, `${body} `), false);
  assert.equal(verifyLooseHmacSignature('other', hex, body), false);
  assert.equal(verifyLooseHmacSignature(secret, '', body), false);
});

test('supplier price rules and product drafts never invent margins or overwrite merchant content', () => {
  const multiplier = normalizePriceRule({ mode: 'multiplier', multiplier: 1.37, roundToMinor: 100 });
  assert.deepEqual(applyPriceRule({ costMinor: 1000, currency: 'USD' }, multiplier), { priceMinor: 1400, currency: 'USD' });
  const markup = normalizePriceRule({ mode: 'markup_minor', markupMinor: 250 });
  assert.deepEqual(applyPriceRule({ costMinor: 1000, currency: 'TTD' }, markup), { priceMinor: 1300, currency: 'TTD' });
  const absolute = normalizePriceRule({ mode: 'absolute', absoluteMinor: 5000, currency: 'USD' });
  assert.deepEqual(applyPriceRule({ costMinor: 1000, currency: 'TTD' }, absolute), { priceMinor: 5000, currency: 'USD' });
  const missing = normalizePriceRule({});
  assert.equal(missing.mode, 'multiplier');
  assert.equal(missing.multiplier, 1);

  const product = validateSupplierProduct({
    providerKey: 'printful', externalProductId: 'p1', name: 'Tee', description: 'Soft tee',
    images: ['https://cdn.example/tee.png'], variants: [{ externalVariantId: 'v1', name: 'S', costMinor: 900, currency: 'USD', inventoryQuantity: 4 }],
    costMinor: 900, currency: 'USD', availability: 'available',
  }, 'printful');
  const draft = buildMerchantProductDraft(product, multiplier);
  assert.equal(draft.name, 'Tee');
  assert.equal(draft.priceMinor, 1200);
  const preserved = buildMerchantProductDraft(product, multiplier, { name: 'My Tee', description: 'Mine' });
  assert.equal(preserved.name, 'My Tee');
  assert.equal(preserved.description, 'Mine');
  assert.throws(() => assertMappingTarget({ merchantProductId: 'not-a-uuid', supplierVariantId: '00000000-0000-4000-8000-000000000001' }), /valid merchant product/);
});

test('supplier migration enables RLS, revokes direct writes and stores no plaintext credentials', () => {
  const phaseTwo = readFileSync('supabase/migrations/20261212210000_phase_two_stores_suppliers.sql', 'utf8');
  for (const table of ['supplier_connections', 'supplier_products', 'supplier_variants', 'supplier_product_mappings', 'supplier_inventory', 'supplier_sync_runs']) {
    assert.match(phaseTwo, new RegExp(`alter table public\\.${table} enable row level security`));
    assert.match(phaseTwo, new RegExp(`revoke all on public\\.${table} from public, anon, authenticated`));
  }
  for (const table of ['supplier_operation_logs', 'supplier_orders', 'supplier_webhook_events']) {
    assert.match(migration, new RegExp(`alter table public\\.${table} enable row level security`));
    assert.match(migration, new RegExp(`revoke all on public\\.${table} from public, anon, authenticated`));
  }
  assert.match(migration, /credentials_encrypted jsonb/);
  assert.match(migration, /webhook_secret_encrypted jsonb/);
  assert.doesNotMatch(migration, /create table public\.supplier_credentials\b/);
  for (const rpc of [
    'save_supplier_connection', 'update_supplier_connection', 'delete_supplier_connection',
    'get_supplier_connection_credentials', 'mark_supplier_connection_tested',
    'record_supplier_sync_run', 'record_supplier_operation_log', 'save_supplier_product',
    'save_supplier_variant', 'save_supplier_inventory', 'save_supplier_mapping',
    'record_supplier_order', 'update_supplier_order', 'record_supplier_webhook_event',
    'mark_supplier_webhook_processed', 'get_due_supplier_syncs',
  ]) {
    assert.match(migration, new RegExp(`function public\\.${rpc}\\b`));
  }
  // Credential reads are service-role only.
  assert.match(migration, /revoke all on function public\.get_supplier_connection_credentials\(uuid\) from public, anon, authenticated/);
  assert.match(migration, /grant execute on function public\.get_supplier_connection_credentials\(uuid\) to service_role/);
  // Scheduled sync is service-role only.
  assert.match(migration, /grant execute on function public\.get_due_supplier_syncs\(\) to service_role/);
  // Supplier orders cannot be submitted for an unpaid order: the RPC re-validates the actor.
  assert.match(migration, /Only an owner or admin may submit supplier orders/);

  // Hardening follow-up: signed-in callers are identified by auth.uid() only.
  // The supplied p_actor_user_id is never trusted for authenticated callers;
  // only the service role may pass or (for system records) omit an actor.
  assert.match(hardeningMigration, /function public\.supplier_effective_actor\(p_actor_user_id uuid default null\)/);
  assert.match(hardeningMigration, /auth\.uid\(\)/);
  assert.match(hardeningMigration, /request\.jwt\.claim\.role.*service_role/);
  assert.match(hardeningMigration, /Supplier actor does not match the authenticated user/);
  assert.doesNotMatch(hardeningMigration, /m\.user_id = p_actor_user_id/);
  for (const rpc of [
    'save_supplier_connection', 'update_supplier_connection', 'delete_supplier_connection',
    'mark_supplier_connection_tested', 'record_supplier_sync_run', 'record_supplier_operation_log',
    'save_supplier_product', 'save_supplier_variant', 'save_supplier_inventory', 'save_supplier_mapping',
    'delete_supplier_mapping', 'record_supplier_order', 'update_supplier_order',
    'record_supplier_webhook_event', 'save_supplier_sync_cursor',
  ]) {
    assert.match(hardeningMigration, new RegExp(`drop function if exists public\\.${rpc}\\(`), rpc);
    assert.match(hardeningMigration, new RegExp(`perform public\\.assert_supplier_org_manager\\(`), rpc);
  }
  // Paid-order guard lives in the database, not only in the engine.
  assert.match(hardeningMigration, /Only verified, paid, non-cancelled orders can be submitted to a supplier/);
  assert.match(hardeningMigration, /Refunded orders cannot be submitted to a supplier/);
  assert.match(hardeningMigration, /order_row\.payment_status <> 'paid'/);
  const phaseFour = readFileSync('supabase/migrations/20261215130100_phase_four_shipping_fulfilment.sql', 'utf8');
  assert.match(phaseFour, /fulfilment_source = 'merchant' or supplier_connection_id is not null/);
});
