import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { dataDir } from '@electric-sql/pglite-prepopulatedfs';
import {
  adyenHmacPayload,
  buildSignedHeader,
  constantTimeEqual,
  hmacDigest,
  md5Hex,
  sha256Hex,
  verifyAdyenHmac,
  verifyAuthorizeNetHmac,
  verifyNuveiDigest,
  verifyRapydHmac,
  verifyRawHmac,
  verifySignedWebhook,
  verifyWiPayRedirectHash,
  withinReplayWindow,
} from '../lib/payments/signature.mjs';
import {
  credentialHint,
  decryptEnvelope,
  decryptObjectEnvelope,
  encryptEnvelope,
  isCredentialEncryptionConfigured,
  validateEnvelope,
} from '../lib/payments/credentials.mjs';
import { currencyExponent, decimalToMinor, minorToDecimal } from '../lib/payments/money.mjs';
import catalog from '../lib/payments/provider-catalog.json' with { type: 'json' };

const encryptionKey = randomBytes(32).toString('base64');
process.env.PAYMENT_CREDENTIALS_ENCRYPTION_KEY = encryptionKey;
process.env.PAYMENT_CREDENTIALS_KEY_VERSION = 'v1';

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ownerA = id(201);
const ownerB = id(202);
const superAdmin = id(203);
const platformAdmin = id(204);
const address = { line1: '12 Garden Lane', city: 'Port of Spain', region: 'Port of Spain', postal_code: '100101', country: 'Trinidad and Tobago' };
const statuses = new Set([
  'live_and_verified', 'sandbox_tested', 'awaiting_credentials', 'awaiting_provider_approval',
  'partnership_required', 'under_development', 'unavailable_or_discontinued',
]);

const one = (result, key = 'data') => result.rows[0]?.[key];
async function expectFailure(fn, message = 'Expected operation to fail') {
  let threw = false;
  try { await fn(); } catch { threw = true; }
  assert.equal(threw, true, message);
}

test('generated provider artifacts are current and dependency-honest', () => {
  execFileSync(process.execPath, ['scripts/build-provider-catalog.mjs', '--check'], { cwd: process.cwd(), stdio: 'pipe' });
  assert.equal(catalog.length, 64);
  assert.equal(catalog.filter((entry) => entry.isWallet).length, 27);
  assert.equal(catalog.filter((entry) => entry.integrationStatus === 'live_and_verified').length, 0);
  assert.equal(catalog.find((entry) => entry.code === 'stripe')?.integrationStatus, 'awaiting_credentials');
  assert.equal(catalog.find((entry) => entry.code === 'sandbox')?.integrationStatus, 'sandbox_tested');
  assert.equal(catalog.find((entry) => entry.code === 'vendora_internal_wallet')?.integrationStatus, 'unavailable_or_discontinued');
  assert.equal(catalog.find((entry) => entry.code === 'wipay')?.webhookProfile, 'none');
  assert.equal(catalog.find((entry) => entry.code === 'paypal')?.webhookProfile, 'paypal_verify_api');
  assert.equal(catalog.find((entry) => entry.code === 'paypal')?.sessionProfile, 'paypal_orders_v2');
  for (const entry of catalog) {
    assert.match(entry.code, /^[a-z][a-z0-9_.-]{1,59}$/);
    assert.ok(statuses.has(entry.integrationStatus), `Invalid status for ${entry.code}`);
    assert.ok(entry.docsUrl, `Missing docs URL for ${entry.code}`);
    assert.ok(entry.docsUrl.startsWith('https://') || /^docs\/[a-z0-9._/-]+\.md$/.test(entry.docsUrl), `Unsafe docs URL for ${entry.code}`);
    assert.ok(!entry.regulatoryUrl || entry.regulatoryUrl.startsWith('https://'), `Unsafe regulatory URL for ${entry.code}`);
    assert.ok(Array.isArray(entry.currencies));
  }
});

test('money helpers use ISO currency exponents', () => {
  assert.equal(currencyExponent('USD'), 2);
  assert.equal(currencyExponent('JPY'), 0);
  assert.equal(minorToDecimal(1234, 'USD'), '12.34');
  assert.equal(minorToDecimal(1234, 'JPY'), '1234');
  assert.equal(decimalToMinor('12.34', 'USD'), 1234);
  assert.equal(decimalToMinor('1234', 'JPY'), 1234);
  assert.equal(decimalToMinor('oops', 'USD'), null);
});

test('AES-256-GCM merchant credential envelopes round-trip and reject tampering', () => {
  assert.equal(isCredentialEncryptionConfigured(), true);
  const plaintext = { clientId: 'client-abc', clientSecret: 'super-secret-value', webhookId: 'WH-123' };
  const envelope = encryptEnvelope(plaintext);
  assert.deepEqual(Object.keys(envelope).sort(), ['ciphertext', 'keyVersion', 'nonce', 'tag']);
  assert.equal(JSON.stringify(envelope).includes('super-secret-value'), false);
  assert.deepEqual(decryptObjectEnvelope(envelope), plaintext);
  assert.equal(credentialHint('super-secret-value'), '••••alue');
  assert.equal(validateEnvelope({ ...envelope, tag: '' }), false);

  const tampered = { ...envelope, ciphertext: Buffer.from('tampered').toString('base64') };
  assert.throws(() => decryptEnvelope(tampered));
  const originalKey = process.env.PAYMENT_CREDENTIALS_ENCRYPTION_KEY;
  process.env.PAYMENT_CREDENTIALS_ENCRYPTION_KEY = randomBytes(32).toString('base64');
  assert.throws(() => decryptEnvelope(envelope));
  process.env.PAYMENT_CREDENTIALS_ENCRYPTION_KEY = originalKey;

  const secretEnvelope = encryptEnvelope('webhook-secret');
  assert.equal(decryptEnvelope(secretEnvelope), 'webhook-secret');
});

test('provider signature profiles verify only authentic, in-window notifications', () => {
  const raw = JSON.stringify({ event: 'payment.succeeded', amount: 1234 });
  const secret = 'signature-secret';
  const now = Math.floor(Date.now() / 1000);

  assert.equal(verifyRawHmac({ secret, signature: hmacDigest(secret, raw, 'sha256', 'hex'), rawBody: raw }), true);
  assert.equal(verifyRawHmac({ secret, signature: `sha256=${hmacDigest(secret, raw, 'sha256', 'hex')}`, rawBody: raw, prefix: 'sha256=' }), true);
  assert.equal(verifyRawHmac({ secret, signature: hmacDigest(secret, raw, 'sha256', 'base64'), rawBody: raw, encoding: 'base64' }), true);
  assert.equal(verifyRawHmac({ secret, signature: 'deadbeef', rawBody: raw }), false);
  assert.equal(verifySignedWebhook({ secret, header: buildSignedHeader(secret, now, raw), rawBody: raw, nowSeconds: now }).ok, true);
  assert.equal(verifySignedWebhook({ secret, header: buildSignedHeader(secret, now - 1000, raw), rawBody: raw, nowSeconds: now }).ok, false);
  assert.equal(withinReplayWindow(now, 300, now), true);
  assert.equal(withinReplayWindow(now - 1000, 300, now), false);
  assert.equal(constantTimeEqual('abc', 'abc'), true);
  assert.equal(constantTimeEqual('abc', 'abd'), false);

  const adyenItem = {
    pspReference: '7914073381342284', originalReference: '', merchantAccountCode: 'TestMerchant',
    merchantReference: 'TestPayment-1', amount: { value: 1130, currency: 'EUR' },
    eventCode: 'AUTHORISATION', success: 'true',
  };
  const hexKey = '44782DEF547AAA06C910C43932B1EB0C71FC68D9D0C057550C48EC2ACF6BA056';
  const adyenSig = createHmac('sha256', Buffer.from(hexKey, 'hex')).update(adyenHmacPayload(adyenItem), 'utf8').digest('base64');
  assert.equal(verifyAdyenHmac({ hexKey, signature: adyenSig, item: adyenItem }), true);
  assert.equal(verifyAdyenHmac({ hexKey, signature: 'bad', item: adyenItem }), false);

  const rapydSigned = `/api/payments/webhook/rapydsalt${now}accesssecret${raw}`;
  const rapydSig = hmacDigest('secret', rapydSigned, 'sha256', 'base64');
  assert.equal(verifyRapydHmac({ secretKey: 'secret', accessKey: 'access', urlPath: '/api/payments/webhook/rapyd', salt: 'salt', timestamp: now, signature: rapydSig, rawBody: raw }), true);

  const nuveiSig = hmacDigest('secret', `${sha256Hex(raw)}${now}`, 'sha256', 'base64');
  assert.equal(verifyNuveiDigest({ secret: 'secret', signature: nuveiSig, timestamp: now, rawBody: raw }), true);
  assert.equal(verifyAuthorizeNetHmac({ signatureKey: 'secret', signature: `sha512=${hmacDigest('secret', raw, 'sha512', 'hex')}`, rawBody: raw }), true);
  assert.equal(verifyWiPayRedirectHash({ transactionId: 'tx-1', total: '10.00', apiKey: '123', hash: md5Hex('tx-110.00123') }), true);
  assert.equal(verifyWiPayRedirectHash({ transactionId: 'tx-1', total: '10.00', apiKey: '123', hash: 'bad' }), false);
});

async function createDb() {
  const db = await PGlite.create({ loadDataDir: await dataDir() });
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin;
    create schema auth;
    create table auth.users (
      id uuid primary key,
      email character varying(255) unique not null,
      email_confirmed_at timestamptz,
      created_at timestamptz not null default now(),
      raw_user_meta_data jsonb not null default '{}'::jsonb
    );
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    grant usage on schema auth to anon, authenticated, service_role;
    create schema storage;
    create table storage.buckets (
      id text primary key, name text not null, public boolean not null default false,
      file_size_limit bigint, allowed_mime_types text[]
    );
    create table storage.objects (
      id uuid primary key default gen_random_uuid(), bucket_id text not null references storage.buckets(id),
      name text not null, unique(bucket_id, name)
    );
    alter table storage.objects enable row level security;
    grant usage on schema storage to anon, authenticated, service_role;
    grant select, insert, delete on storage.objects to anon, authenticated;
  `);
  for (const file of readdirSync('supabase/migrations').filter((f) => f.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'));
  }
  await db.query(
    `insert into auth.users (id, email, email_confirmed_at) values
      ($1,'mp-owner-a@example.test',now()),($2,'mp-owner-b@example.test',now()),
      ($3,'vendora890@gmail.com',now()),($4,'mp-platform-admin@example.test',now())`,
    [ownerA, ownerB, superAdmin, platformAdmin],
  );
  await db.query(
    `insert into public.platform_admins (user_id, platform_role, active) values
      ($1,'SUPER_ADMIN',true),($2,'PLATFORM_ADMIN',true)`,
    [superAdmin, platformAdmin],
  );
  return db;
}

async function asRole(db, roleName, userId, fn) {
  await db.exec(`set role ${roleName}`);
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [userId ?? '']);
  await db.query(`select set_config('request.jwt.claim.role', $1, false)`, [roleName]);
  try {
    return await fn();
  } finally {
    await db.exec('reset role');
    await db.query(`select set_config('request.jwt.claim.sub', '', false)`);
    await db.query(`select set_config('request.jwt.claim.role', '', false)`);
  }
}

async function seed(db) {
  const orgA = await asRole(db, 'authenticated', ownerA, async () =>
    one(await db.query(`select public.create_merchant_organization('Multi Provider Goods') as data`)));
  const orgB = await asRole(db, 'authenticated', ownerB, async () =>
    one(await db.query(`select public.create_merchant_organization('Other Multi Provider Goods') as data`)));
  const storeA = await asRole(db, 'authenticated', ownerA, async () =>
    one(await db.query(`select public.save_store(null,$1,'Multi Provider Shop','multi-provider-shop','Test store',null,'#183d2c','#d4f277','botanical','[{"type":"hero"}]'::jsonb,'','') as data`, [orgA])));
  await asRole(db, 'authenticated', ownerA, async () => {
    await db.query(`select public.set_store_publication($1,true)`, [storeA]);
    const product = one(await db.query(`select public.save_product(null,$1,$2,'Linen Tote','','Handwoven tote','MP-TOTE',4500,null,'USD',3,true) as data`, [orgA, storeA]));
    const variant = one(await db.query(`select id as data from public.product_variants where product_id=$1`, [product]));
    await db.query(`select public.set_product_status($1,$2,'published')`, [product, orgA]);
    await db.query(`select public.adjust_variant_inventory($1,$2,30,'restock','mp-opening-stock','Opening stock')`, [orgA, variant]);
    await db.query(`select public.save_shipping_configuration($1,$2,$3::jsonb,1,'USD','Multi provider origin')`, [orgA, storeA, JSON.stringify({ line1: '1 Warehouse Road', city: 'Port of Spain', country: 'Trinidad and Tobago' })]);
    await db.query(`select public.save_shipping_method($1,$2,null,'standard','Standard delivery','Tracked',500,'USD',2,7,true,0)`, [orgA, storeA]);
    return { product, variant };
  });
  const variantA = one(await db.query(`select id as data from public.product_variants where sku='MP-TOTE'`));
  return { orgA, orgB, storeA, variantA };
}

test('multi-provider schema, encrypted connections, wallet checkout and verified webhooks', async (t) => {
  const db = await createDb();
  t.after(async () => { await db.close(); });

  // Catalog integrity and fail-closed directory constraints.
  assert.equal(one(await db.query(`select count(*)::int as data from public.payment_provider_catalog`)), 64);
  assert.equal(one(await db.query(`select count(*)::int as data from public.wallet_methods`)), 27);
  assert.equal(one(await db.query(`select count(*)::int as data from public.payment_provider_catalog where integration_status='live_and_verified'`)), 0);
  await expectFailure(() => db.query(`update public.payment_provider_catalog set integration_status='live_and_verified' where code='wipay'`));
  await expectFailure(() => db.query(`update public.payment_provider_catalog set integration_status='under_development' where code='vendora_internal_wallet'`));

  const fixture = await seed(db);
  const credentialsEnvelope = encryptEnvelope({ clientId: 'client-abc', clientSecret: 'super-secret-value', webhookId: 'WH-123' });
  const webhookEnvelope = encryptEnvelope('webhook-secret');

  // Preferences and provider activation are owner/admin-only and tenant-isolated.
  await asRole(db, 'authenticated', ownerA, async () => {
    await db.query(`select public.save_merchant_payment_preferences($1,'TT','USD',true)`, [fixture.orgA]);
  });
  const prefs = await asRole(db, 'authenticated', ownerA, async () =>
    one(await db.query(`select public.get_merchant_payment_preferences($1) as data`, [fixture.orgA])));
  assert.deepEqual(prefs, { merchant_country: 'TT', default_currency: 'USD', test_mode_enabled: true });
  await expectFailure(() => asRole(db, 'authenticated', ownerB, async () =>
    db.query(`select public.save_merchant_payment_preferences($1,'US','USD',true)`, [fixture.orgA])));
  const foreignPrefs = await asRole(db, 'authenticated', ownerB, async () =>
    one(await db.query(`select public.get_merchant_payment_preferences($1) as data`, [fixture.orgA])));
  assert.ok(foreignPrefs === null || foreignPrefs === undefined);

  // A non-sandbox provider cannot be enabled merely from a dropdown.
  await expectFailure(() => asRole(db, 'authenticated', ownerA, async () =>
    db.query(`select public.save_payment_provider_config($1,'paypal','test',true,'PayPal',array['USD']::text[])`, [fixture.orgA])));

  const connectionA = await asRole(db, 'service_role', null, async () =>
    one(await db.query(`select public.save_merchant_provider_connection($1,'paypal','test',true,'PayPal test account',array['USD']::text[],$2::jsonb,$3::jsonb,'••••abc','••••ret','USD',$4) as data`, [
      fixture.orgA, JSON.stringify(credentialsEnvelope), JSON.stringify(webhookEnvelope), ownerA,
    ])));
  assert.ok(connectionA);
  assert.equal(one(await db.query(`select public.merchant_provider_connection_ready($1,'paypal','test') as data`, [fixture.orgA])), true);

  await asRole(db, 'authenticated', ownerA, async () => {
    await db.query(`select public.save_payment_provider_config($1,'paypal','test',true,'PayPal',array['USD']::text[])`, [fixture.orgA]);
    await db.query(`select public.save_merchant_wallet_method($1,'paypal','paypal_wallet',true,array['USD']::text[],'{}'::jsonb)`, [fixture.orgA]);
  });

  // Encrypted-envelope SQL constraints reject plaintext or missing credentials.
  await expectFailure(() => db.query(`insert into public.merchant_payment_provider_connections
    (organization_id,provider_code,mode,status,enabled,display_name,currencies,credentials_encrypted,webhook_secret_encrypted)
    values ($1,'checkout_com','test','awaiting_credentials',true,'Plaintext',$2::text[],$3::jsonb,$4::jsonb)`,
    [fixture.orgA, ['USD'], JSON.stringify({ ciphertext: 'x', nonce: 'y', tag: 'z', keyVersion: 'v1', apiKey: 'plaintext-secret' }), JSON.stringify(webhookEnvelope)]));
  await expectFailure(() => db.query(`insert into public.merchant_payment_provider_connections
    (organization_id,provider_code,mode,status,enabled,display_name,currencies)
    values ($1,'checkout_com','test','awaiting_credentials',true,'No credentials',array['USD']::text[])`, [fixture.orgA]));
  const cleanEnvelope = encryptEnvelope({ apiKey: 'encrypted-only' });
  await db.query(`insert into public.merchant_payment_provider_connections
    (organization_id,provider_code,mode,status,enabled,display_name,currencies,credentials_encrypted,webhook_secret_encrypted)
    values ($1,'checkout_com','test','awaiting_credentials',true,'Clean connection',array['USD']::text[],$2::jsonb,$3::jsonb)`,
    [fixture.orgA, JSON.stringify(cleanEnvelope), JSON.stringify(webhookEnvelope)]);
  const storedConnection = one(await db.query(`select row_to_json(c)::text as data from public.merchant_payment_provider_connections c where provider_code='checkout_com'`));
  assert.equal(storedConnection.includes('encrypted-only'), false);

  // Cross-tenant connection isolation and service-role-only credential projection.
  const connectionB = await asRole(db, 'service_role', null, async () =>
    one(await db.query(`select public.save_merchant_provider_connection($1,'paypal','test',false,'Other PayPal',array['USD']::text[],$2::jsonb,$3::jsonb,'••••abc','••••ret','USD',$4) as data`, [
      fixture.orgB, JSON.stringify(encryptEnvelope({ clientId: 'other' })), JSON.stringify(encryptEnvelope('other-secret')), ownerB,
    ])));
  assert.ok(connectionB);
  await expectFailure(() => asRole(db, 'service_role', null, async () =>
    db.query(`select public.save_merchant_provider_connection($1,'adyen','test',false,'Wrong actor',array['USD']::text[],$2::jsonb,$3::jsonb,'••••abc','••••ret','USD',$4) as data`, [
      fixture.orgA, JSON.stringify(encryptEnvelope({ clientId: 'x' })), JSON.stringify(encryptEnvelope('x')), ownerB,
    ])));
  const ownConnections = await asRole(db, 'authenticated', ownerB, async () =>
    one(await db.query(`select public.get_merchant_provider_connections($1) as data`, [fixture.orgB])));
  assert.equal(ownConnections.length, 1);
  assert.equal(JSON.stringify(ownConnections).includes('ciphertext'), false);
  const foreignConnections = await asRole(db, 'authenticated', ownerB, async () =>
    one(await db.query(`select public.get_merchant_provider_connections($1) as data`, [fixture.orgA])));
  assert.deepEqual(foreignConnections, []);
  await expectFailure(() => asRole(db, 'authenticated', ownerA, async () =>
    db.query(`select public.get_payment_provider_credentials($1,'paypal') as data`, [connectionA])));
  const credentialRow = await asRole(db, 'service_role', null, async () =>
    one(await db.query(`select public.get_payment_provider_credentials($1,'paypal') as data`, [connectionA])));
  assert.deepEqual(decryptObjectEnvelope(credentialRow.credentials_encrypted), { clientId: 'client-abc', clientSecret: 'super-secret-value', webhookId: 'WH-123' });
  assert.equal(decryptEnvelope(credentialRow.webhook_secret_encrypted), 'webhook-secret');

  await asRole(db, 'service_role', null, async () =>
    db.query(`select public.mark_merchant_provider_connection_tested($1,true,'OAuth accepted; no payment created.',$2)`, [connectionA, ownerA]));
  assert.equal(one(await db.query(`select status as data from public.merchant_payment_provider_connections where id=$1`, [connectionA])), 'sandbox_tested');

  await expectFailure(() => asRole(db, 'service_role', null, async () =>
    db.query(`select public.mark_merchant_provider_connection_tested($1,true,'Cross-tenant test must fail.',$2)`, [connectionA, ownerB])));

  // Published checkout exposes only session-capable providers and activated wallets.
  const options = await asRole(db, 'anon', null, async () =>
    one(await db.query(`select public.get_published_checkout_options($1) as data`, ['multi-provider-shop'])));
  assert.ok(options.providers.some((provider) => provider.code === 'paypal'));
  assert.equal(options.providers.some((provider) => provider.code === 'checkout_com'), false);
  assert.ok(options.wallet_methods.some((wallet) => wallet.code === 'paypal_wallet'));
  const walletRows = await asRole(db, 'authenticated', ownerA, async () =>
    one(await db.query(`select public.get_merchant_wallet_methods($1) as data`, [fixture.orgA])));
  assert.equal(walletRows.length, 1);
  assert.equal(walletRows[0].wallet_code, 'paypal_wallet');
  assert.deepEqual(await asRole(db, 'authenticated', ownerB, async () =>
    one(await db.query(`select public.get_merchant_wallet_methods($1) as data`, [fixture.orgA]))), []);
  await expectFailure(() => asRole(db, 'authenticated', ownerB, async () =>
    db.query(`select public.save_merchant_wallet_method($1,'paypal','paypal_wallet',true,array['USD']::text[],'{}'::jsonb)`, [fixture.orgA])));

  // Catalog gates reject unknown, webhook-less and session-less provider codes.
  const checkoutArgs = (provider) => [
    'multi-provider-shop', JSON.stringify([{ variant_id: fixture.variantA, quantity: 1 }]),
    'buyer@example.test', 'Jordan Buyer', JSON.stringify(address), 'standard', provider,
    `mp-${provider}-checkout-key`,
  ];
  await expectFailure(() => asRole(db, 'anon', null, async () =>
    db.query(`select public.create_checkout_session($1,$2::jsonb,$3,$4,$5::jsonb,$6,$7,$8) as data`, checkoutArgs('not_a_provider'))));
  await expectFailure(() => asRole(db, 'anon', null, async () =>
    db.query(`select public.create_checkout_session($1,$2::jsonb,$3,$4,$5::jsonb,$6,$7,$8) as data`, checkoutArgs('wipay'))));
  await expectFailure(() => asRole(db, 'anon', null, async () =>
    db.query(`select public.create_checkout_session($1,$2::jsonb,$3,$4,$5::jsonb,$6,$7,$8) as data`, checkoutArgs('checkout_com'))));
  await expectFailure(() => asRole(db, 'anon', null, async () =>
    db.query(`select public.create_checkout_session($1,$2::jsonb,$3,$4,$5::jsonb,$6,$7,$8) as data`, checkoutArgs('paypal_wallet'))));

  // Wallet-aware checkout carries connection/country/flow context into the payment session.
  const created = await asRole(db, 'anon', null, async () =>
    one(await db.query(`select public.create_checkout_session_with_wallet($1,$2::jsonb,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11) as data`, [
      'multi-provider-shop', JSON.stringify([{ variant_id: fixture.variantA, quantity: 1 }]),
      'buyer@example.test', 'Jordan Buyer', JSON.stringify(address), 'standard', 'paypal',
      'mp-wallet-checkout-key', 'paypal_wallet', 'redirect', 'TT',
    ])));
  assert.equal(created.provider_code, 'paypal');
  assert.equal(created.wallet_code, 'paypal_wallet');
  const before = await asRole(db, 'anon', null, async () =>
    one(await db.query(`select public.get_checkout_session($1) as data`, [created.checkout_token])));
  assert.equal(before.payment_status, 'unpaid');
  assert.equal(before.wallet_code, 'paypal_wallet');
  assert.equal(before.flow_type, 'redirect');
  assert.equal(Object.hasOwn(before, 'organization_id'), false);

  const payment = await asRole(db, 'anon', null, async () =>
    one(await db.query(`select public.request_payment_session($1,$2) as data`, [created.checkout_token, 'paypal'])));
  assert.equal(payment.provider_code, 'paypal');
  assert.equal(payment.connection_id, connectionA);
  assert.equal(payment.wallet_code, 'paypal_wallet');
  assert.equal(payment.flow_type, 'redirect');
  await asRole(db, 'service_role', null, async () =>
    db.query(`select public.attach_payment_provider_session($1,$2,$3,$4)`, [payment.payment_session_id, 'cs_paypal_test', 'https://paypal.test/checkout', 'cap_test']));

  const baseObject = {
    id: 'cs_paypal_test',
    amount_total: created.total_minor,
    currency: created.currency.toLowerCase(),
    payment_intent: 'cap_test',
    metadata: {
      payment_session_id: payment.payment_session_id,
      connection_id: connectionA,
      wallet_code: 'paypal_wallet',
      flow_type: 'redirect',
      provider_mode: 'test',
    },
  };
  // Amount and currency mismatch never add paid state to a pending session.
  const amountPayload = { id: 'evt_paypal_amount', type: 'payment.succeeded', data: { object: { ...baseObject, amount_total: created.total_minor + 1 } } };
  const amountRaw = JSON.stringify(amountPayload);
  const amountResult = await asRole(db, 'service_role', null, async () =>
    one(await db.query(`select public.process_payment_webhook($1,$2,$3,$4::jsonb,$5,$6) as data`, [
      'paypal', amountPayload.id, 'payment.succeeded', amountRaw, sha256Hex(amountRaw), true,
    ])));
  assert.equal(amountResult.reason, 'amount_or_currency_mismatch');
  const currencyPayload = { id: 'evt_paypal_currency', type: 'payment.succeeded', data: { object: { ...baseObject, currency: 'eur' } } };
  const currencyRaw = JSON.stringify(currencyPayload);
  const currencyResult = await asRole(db, 'service_role', null, async () =>
    one(await db.query(`select public.process_payment_webhook($1,$2,$3,$4::jsonb,$5,$6) as data`, [
      'paypal', currencyPayload.id, 'payment.succeeded', currencyRaw, sha256Hex(currencyRaw), true,
    ])));
  assert.equal(currencyResult.reason, 'amount_or_currency_mismatch');

  const successPayload = { id: 'evt_paypal_success', type: 'PAYMENT.CAPTURE.COMPLETED', data: { object: baseObject } };
  const successRaw = JSON.stringify(successPayload);
  const processed = await asRole(db, 'service_role', null, async () =>
    one(await db.query(`select public.process_payment_webhook($1,$2,$3,$4::jsonb,$5,$6) as data`, [
      'paypal', successPayload.id, 'payment.succeeded', successRaw, sha256Hex(successRaw), true,
    ])));
  assert.equal(processed.processed, true);
  assert.equal(one(await db.query(`select payment_status as data from public.orders where id=$1`, [created.order_id])), 'paid');
  const ledger = one(await db.query(`select row_to_json(t) as data from public.payment_transactions t where payment_session_id=$1 and status='succeeded'`, [payment.payment_session_id]));
  assert.equal(ledger.provider_code, 'paypal');
  assert.equal(ledger.wallet_code, 'paypal_wallet');
  assert.equal(ledger.flow_type, 'redirect');
  assert.equal(ledger.provider_mode, 'test');
  assert.equal(ledger.connection_id, connectionA);

  // Duplicate and invalid signature events never add another paid transaction.
  const duplicate = await asRole(db, 'service_role', null, async () =>
    one(await db.query(`select public.process_payment_webhook($1,$2,$3,$4::jsonb,$5,$6) as data`, [
      'paypal', successPayload.id, 'payment.succeeded', successRaw, sha256Hex(successRaw), true,
    ])));
  assert.equal(duplicate.duplicate, true);
  const rejected = await asRole(db, 'service_role', null, async () =>
    one(await db.query(`select public.process_payment_webhook($1,$2,$3,$4::jsonb,$5,$6) as data`, [
      'paypal', 'evt_paypal_rejected', 'payment.succeeded', successRaw, sha256Hex(successRaw), false,
    ])));
  assert.equal(rejected.rejected, true);
  assert.equal(one(await db.query(`select count(*)::int as data from public.payment_transactions where transaction_type='payment' and status='succeeded'`)), 1);

  // A signed failure event on another session records wallet/connection context
  // without creating a paid ledger row. This also guards the failure-branch insert.
  const failedCheckout = await asRole(db, 'anon', null, async () =>
    one(await db.query(`select public.create_checkout_session_with_wallet($1,$2::jsonb,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11) as data`, [
      'multi-provider-shop', JSON.stringify([{ variant_id: fixture.variantA, quantity: 1 }]),
      'buyer2@example.test', 'Casey Buyer', JSON.stringify(address), 'standard', 'paypal',
      'mp-failure-checkout-key', 'paypal_wallet', 'embedded', 'TT',
    ])));
  const failedPayment = await asRole(db, 'anon', null, async () =>
    one(await db.query(`select public.request_payment_session($1,$2) as data`, [failedCheckout.checkout_token, 'paypal'])));
  await asRole(db, 'service_role', null, async () =>
    db.query(`select public.attach_payment_provider_session($1,$2,$3,$4)`, [failedPayment.payment_session_id, 'cs_paypal_failed', 'https://paypal.test/failed', null]));
  const failedObject = {
    id: 'cs_paypal_failed', amount_total: failedCheckout.total_minor, currency: failedCheckout.currency.toLowerCase(),
    metadata: {
      payment_session_id: failedPayment.payment_session_id, connection_id: connectionA,
      wallet_code: 'paypal_wallet', flow_type: 'embedded', provider_mode: 'test',
    },
  };
  const failedPayload = { id: 'evt_paypal_failed', type: 'PAYMENT.CAPTURE.DENIED', data: { object: failedObject } };
  const failedRaw = JSON.stringify(failedPayload);
  const failedResult = await asRole(db, 'service_role', null, async () =>
    one(await db.query(`select public.process_payment_webhook($1,$2,$3,$4::jsonb,$5,$6) as data`, [
      'paypal', failedPayload.id, 'payment.failed', failedRaw, sha256Hex(failedRaw), true,
    ])));
  assert.equal(failedResult.failure, true);
  assert.equal(one(await db.query(`select payment_status as data from public.orders where id=$1`, [failedCheckout.order_id])), 'failed');
  const failedLedger = one(await db.query(`select row_to_json(t) as data from public.payment_transactions t where payment_session_id=$1 and transaction_type='payment_failed'`, [failedPayment.payment_session_id]));
  assert.equal(failedLedger.wallet_code, 'paypal_wallet');
  assert.equal(failedLedger.flow_type, 'embedded');
  assert.equal(failedLedger.provider_mode, 'test');
  assert.equal(failedLedger.connection_id, connectionA);

  // A verified partial-refund event confirms the pending refund and enriches
  // the immutable ledger with the originating wallet/connection.
  const refund = await asRole(db, 'authenticated', ownerA, async () =>
    one(await db.query(`select public.create_refund($1,$2,$3,$4,$5) as data`, [fixture.orgA, created.order_id, 1000, 'Partial refund test', 'mp-refund-key'])));
  assert.equal(refund.status, 'pending');
  await asRole(db, 'service_role', null, async () =>
    db.query(`select public.attach_refund_provider_reference($1,$2)`, [refund.refund_id, 're_paypal_test']));
  const refundObject = {
    id: 're_paypal_test', amount_total: 1000, currency: created.currency.toLowerCase(),
    metadata: {
      refund_id: refund.refund_id, provider_refund_id: 're_paypal_test',
      connection_id: connectionA, wallet_code: 'paypal_wallet', flow_type: 'redirect', provider_mode: 'test',
    },
  };
  const refundPayload = { id: 'evt_paypal_refund', type: 'PAYMENT.CAPTURE.REFUNDED', data: { object: refundObject } };
  const refundRaw = JSON.stringify(refundPayload);
  const refundResult = await asRole(db, 'service_role', null, async () =>
    one(await db.query(`select public.process_payment_webhook($1,$2,$3,$4::jsonb,$5,$6) as data`, [
      'paypal', refundPayload.id, 'refund.succeeded', refundRaw, sha256Hex(refundRaw), true,
    ])));
  assert.equal(refundResult.processed, true);
  assert.equal(one(await db.query(`select status as data from public.refunds where id=$1`, [refund.refund_id])), 'succeeded');
  assert.equal(one(await db.query(`select payment_status as data from public.orders where id=$1`, [created.order_id])), 'partially_refunded');
  const refundLedger = one(await db.query(`select row_to_json(t) as data from public.payment_transactions t where refund_id=$1 and transaction_type='refund' and status='succeeded'`, [refund.refund_id]));
  assert.equal(refundLedger.wallet_code, 'paypal_wallet');
  assert.equal(refundLedger.connection_id, connectionA);

  // Unknown provider rejections are preserved rather than canonicalized to Stripe.
  await asRole(db, 'service_role', null, async () =>
    db.query(`select public.record_payment_webhook_rejection($1,$2,$3,$4)`, ['unknown_provider', 'evt_unknown', 'invalid_provider_signature', sha256Hex('x')]));
  assert.equal(one(await db.query(`select provider_code as data from public.payment_webhook_deliveries where provider_event_id='evt_unknown'`)), 'unknown_provider');

  // Admin Directory requires platform admin; live status is blocked without a verified webhook profile.
  await expectFailure(() => asRole(db, 'authenticated', ownerA, async () =>
    db.query(`select public.get_payment_provider_directory() as data`)));
  const directory = await asRole(db, 'authenticated', superAdmin, async () =>
    one(await db.query(`select public.get_payment_provider_directory() as data`)));
  assert.equal(directory.providers.length, 64);
  assert.equal(directory.wallets.length, 27);
  assert.equal(directory.status_counts.live_and_verified ?? 0, 0);
  assert.equal(JSON.stringify(directory).includes('super-secret-value'), false);
  await expectFailure(() => asRole(db, 'authenticated', superAdmin, async () =>
    db.query(`select public.update_payment_provider_directory_status('wipay','live_and_verified','No webhook profile','healthy') as data`)));
  await expectFailure(() => asRole(db, 'authenticated', superAdmin, async () =>
    db.query(`select public.update_payment_provider_directory_status('checkout_com','live_and_verified','No checkout-session profile','healthy') as data`)));
  await expectFailure(() => db.query(`update public.payment_provider_catalog set integration_status='live_and_verified' where code='checkout_com'`));
  await asRole(db, 'authenticated', superAdmin, async () =>
    db.query(`select public.update_payment_provider_directory_status('wipay','under_development','Awaiting WAPI webhook contract','unconfigured') as data`));
  assert.equal(one(await db.query(`select count(*)::int as data from public.payment_provider_directory_events where provider_code='wipay'`)), 1);
  await expectFailure(() => db.query(`update public.payment_provider_directory_events set new_status='live_and_verified' where provider_code='wipay'`));

  // Settlement records are append-only; reconciliation reports discrepancies as findings.
  await asRole(db, 'service_role', null, async () =>
    db.query(`select public.record_payment_provider_settlement($1,$2,'paypal','live','USD',1000,0,1000,'settle-test-1',null,null,'{}'::jsonb)`, [fixture.orgA, connectionA]));
  await expectFailure(() => db.query(`update public.payment_provider_settlements set status='matched' where settlement_reference='settle-test-1'`));
  const reconciliation = await asRole(db, 'authenticated', ownerA, async () =>
    one(await db.query(`select public.get_merchant_payment_reconciliation($1) as data`, [fixture.orgA])));
  assert.equal(reconciliation.length, 1);
  assert.notEqual(reconciliation[0].discrepancy_minor, 0);
  assert.deepEqual(await asRole(db, 'authenticated', ownerB, async () =>
    one(await db.query(`select public.get_merchant_payment_reconciliation($1) as data`, [fixture.orgA]))), []);
  await expectFailure(() => asRole(db, 'authenticated', platformAdmin, async () =>
    db.query(`select public.platform_run_reconciliation('Platform admin should not run reconciliation') as data`)));
  const run = await asRole(db, 'authenticated', superAdmin, async () =>
    one(await db.query(`select public.platform_run_reconciliation('Multi-provider settlement discrepancy check') as data`)));
  assert.ok(run.findings >= 1);
  assert.equal(one(await db.query(`select count(*)::int as data from public.reconciliation_findings where finding_type='provider_settlement_mismatch'`)), 1);

  // Immutable financial history remains append-only.
  await expectFailure(() => db.query(`update public.payment_transactions set amount_minor=1 where provider_code='paypal'`));
});
