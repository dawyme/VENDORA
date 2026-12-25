import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { dataDir } from '@electric-sql/pglite-prepopulatedfs';
import {
  buildSignedHeader,
  parseSignedHeader,
  sha256Hex,
  signWebhookPayload,
  verifySignedWebhook,
} from '../lib/payments/signature.mjs';

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ownerA = id(101);
const adminA = id(102);
const staffA = id(103);
const ownerB = id(104);
const superAdmin = id(105);
const platformAdmin = id(106);

const address = { line1: '12 Garden Lane', city: 'Port of Spain', region: 'Port of Spain', postal_code: '100101', country: 'Trinidad and Tobago' };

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
      ($1,'phase4-owner-a@example.test',now()),($2,'phase4-admin-a@example.test',now()),
      ($3,'phase4-staff-a@example.test',now()),($4,'phase4-owner-b@example.test',now()),
      ($5,'vendora890@gmail.com',now()),($6,'phase4-platform-admin@example.test',now())`,
    [ownerA, adminA, staffA, ownerB, superAdmin, platformAdmin],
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

const one = (result, key = 'data') => result.rows[0]?.[key];

async function seed(db) {
  const orgA = await asRole(db, 'authenticated', ownerA, async () =>
    one(await db.query(`select public.create_merchant_organization('Phase Four Goods') as data`)));
  const orgB = await asRole(db, 'authenticated', ownerB, async () =>
    one(await db.query(`select public.create_merchant_organization('Other Phase Four Goods') as data`)));
  await db.query(
    `insert into public.organization_members (organization_id,user_id,role) values
      ($1,$2,'admin'),($1,$3,'staff')`,
    [orgA, adminA, staffA],
  );

  const storeA = await asRole(db, 'authenticated', ownerA, async () =>
    one(await db.query(`select public.save_store(null,$1,'Phase Four Shop','phase-four-shop','Test store',null,'#183d2c','#d4f277','botanical','[{"type":"hero"}]'::jsonb,'','') as data`, [orgA])));
  const storeB = await asRole(db, 'authenticated', ownerB, async () =>
    one(await db.query(`select public.save_store(null,$1,'Other Shop','other-phase-four-shop','Draft',null,'#183d2c','#d4f277','atelier','[{"type":"hero"}]'::jsonb,'','') as data`, [orgB])));
  await asRole(db, 'authenticated', ownerA, async () => {
    await db.query(`select public.set_store_publication($1,true)`, [storeA]);
  });

  const productA = await asRole(db, 'authenticated', ownerA, async () =>
    one(await db.query(`select public.save_product(null,$1,$2,'Linen Tote','','Handwoven tote','P4-TOTE',4500,null,'USD',3,true) as data`, [orgA, storeA])));
  const variantA = one(await db.query(`select id as data from public.product_variants where product_id=$1`, [productA]));
  await asRole(db, 'authenticated', ownerA, async () => {
    await db.query(`select public.set_product_status($1,$2,'published')`, [productA, orgA]);
    await db.query(`select public.adjust_variant_inventory($1,$2,30,'restock','phase4-opening-stock','Opening stock')`, [orgA, variantA]);
    await db.query(`select public.save_shipping_configuration($1,$2,$3::jsonb,1,'USD','Phase 4 test origin')`, [orgA, storeA, JSON.stringify({ line1: '1 Warehouse Road', city: 'Port of Spain', country: 'Trinidad and Tobago' })]);
    await db.query(`select public.save_shipping_method($1,$2,null,'standard','Standard delivery','Tracked',500,'USD',2,7,true,0)`, [orgA, storeA]);
    await db.query(`select public.save_payment_provider_config($1,'sandbox','test',true,'Sandbox simulator',array['USD']::text[])`, [orgA]);
  });

  return { orgA, orgB, storeA, storeB, productA, variantA };
}

async function checkout(db, { variantId, quantity = 2, key, email = 'buyer@example.test', slug = 'phase-four-shop', method = 'standard', provider = 'sandbox' }) {
  return asRole(db, 'anon', null, async () => one(await db.query(
    `select public.create_checkout_session($1,$2::jsonb,$3,$4,$5::jsonb,$6,$7,$8) as data`,
    [slug, JSON.stringify([{ variant_id: variantId, quantity }]), email, 'Jordan Buyer', JSON.stringify(address), method, provider, key],
  )));
}

async function startPaidOrder(db, fixture, { key, quantity = 2, eventPrefix = 'evt' }) {
  const created = await checkout(db, { variantId: fixture.variantA, quantity, key: `${key}-checkout` });
  const payment = await asRole(db, 'anon', null, async () => one(await db.query(
    `select public.request_payment_session($1,$2) as data`, [created.checkout_token, 'sandbox'],
  )));
  const providerSessionId = `cs_sbx_${key}`;
  const paymentIntentId = `pi_sbx_${key}`;
  await asRole(db, 'service_role', null, async () => one(await db.query(
    `select public.attach_payment_provider_session($1,$2,$3,$4) as data`,
    [payment.payment_session_id, providerSessionId, `https://sandbox.test/${key}`, paymentIntentId],
  )));
  const payload = {
    id: `evt_sbx_${eventPrefix}_${key}`,
    type: 'sandbox.payment.succeeded',
    data: { object: {
      id: providerSessionId,
      amount_total: created.total_minor,
      currency: created.currency.toLowerCase(),
      metadata: { payment_session_id: payment.payment_session_id, simulation: 'true' },
    } },
  };
  const rawBody = JSON.stringify(payload);
  const processed = await asRole(db, 'service_role', null, async () => one(await db.query(
    `select public.process_payment_webhook($1,$2,$3,$4::jsonb,$5,$6) as data`,
    ['sandbox', payload.id, payload.type, rawBody, sha256Hex(rawBody), true],
  )));
  assert.equal(processed.processed, true);
  return { ...created, ...payment, providerSessionId, paymentIntentId, eventId: payload.id, rawBody, payload };
}

function refundPayload({ eventId, refundId, providerRefundId, amountMinor, currency = 'USD' }) {
  return {
    id: eventId,
    type: 'sandbox.refund.succeeded',
    data: { object: {
      id: providerRefundId,
      amount: amountMinor,
      currency: currency.toLowerCase(),
      status: 'succeeded',
      metadata: { refund_id: refundId, provider_refund_id: providerRefundId, simulation: 'true' },
    } },
  };
}

async function processRefundWebhook(db, payload) {
  const rawBody = JSON.stringify(payload);
  return asRole(db, 'service_role', null, async () => one(await db.query(
    `select public.process_payment_webhook($1,$2,$3,$4::jsonb,$5,$6) as data`,
    ['sandbox', payload.id, payload.type, rawBody, sha256Hex(rawBody), true],
  )));
}

test('payment webhook signatures use constant-time HMAC verification, reject malformed/replayed headers, and parse safely', () => {
  const secret = 'whsec_phase4_test_secret';
  const rawBody = '{"id":"evt_123","type":"sandbox.payment.succeeded"}';
  const now = 1_800_000_000;
  const header = buildSignedHeader(secret, now, rawBody);
  assert.match(header, /^t=1800000000,v1=[0-9a-f]{64}$/);
  assert.deepEqual(parseSignedHeader(header), { timestamp: now, signatures: [signWebhookPayload(secret, now, rawBody)] });
  assert.equal(parseSignedHeader('t=not-a-number,v1=abc'), null);
  assert.equal(parseSignedHeader('v1=abc'), null);
  assert.equal(verifySignedWebhook({ secret, header, rawBody, nowSeconds: now }).ok, true);
  assert.equal(verifySignedWebhook({ secret, header: header.replace(/v1=./, 'v1=0'), rawBody, nowSeconds: now }).ok, false);
  assert.equal(verifySignedWebhook({ secret, header, rawBody: `${rawBody} `, nowSeconds: now }).ok, false);
  assert.equal(verifySignedWebhook({ secret, header, rawBody, nowSeconds: now + 301 }).reason, 'signature_timestamp_out_of_range');
  assert.equal(verifySignedWebhook({ secret: null, header, rawBody, nowSeconds: now }).reason, 'not_configured');
  assert.equal(sha256Hex(rawBody), sha256Hex(rawBody));
  assert.notEqual(sha256Hex(rawBody), sha256Hex(`${rawBody} `));
});

test('Phase 4 secure commerce workflow: checkout, verified webhooks, ledger, refunds, fulfilment, tenant isolation and platform oversight', { timeout: 180000 }, async () => {
  const db = await createDb();
  try {
    const fixture = await seed(db);
    const { orgA, variantA } = fixture;

    // Checkout authorization: unpublished store and inactive tenant provider are rejected.
    await assert.rejects(
      asRole(db, 'anon', null, () => db.query(
        `select public.create_checkout_session($1,$2::jsonb,$3,$4,$5::jsonb,$6,$7,$8)`,
        ['other-phase-four-shop', JSON.stringify([{ variant_id: variantA, quantity: 1 }]), 'buyer@example.test', 'Jordan Buyer', JSON.stringify(address), 'standard', 'sandbox', 'unpublished-checkout'],
      )),
      /Published store not found/,
    );
    await assert.rejects(
      asRole(db, 'anon', null, () => db.query(
        `select public.create_checkout_session($1,$2::jsonb,$3,$4,$5::jsonb,$6,$7,$8)`,
        ['phase-four-shop', JSON.stringify([{ variant_id: variantA, quantity: 1 }]), 'not-an-email', 'Jordan Buyer', JSON.stringify(address), 'standard', 'sandbox', 'invalid-email-checkout'],
      )),
      /valid email address/,
    );

    // Anonymous checkout uses authoritative database pricing and stores only a hashed token.
    const first = await checkout(db, { variantId: variantA, quantity: 2, key: 'order-one-checkout' });
    assert.equal(first.total_minor, 9500); // (2 × 4500) + 500 shipping
    assert.equal(first.currency, 'USD');
    assert.match(first.checkout_token, /^[0-9a-f]{64}$/);
    const tokenHash = one(await db.query(`select public_token_hash as data from public.checkout_sessions where id=$1`, [first.checkout_session_id]));
    assert.equal(tokenHash, sha256Hex(first.checkout_token));
    const publicView = await asRole(db, 'anon', null, async () => one(await db.query(`select public.get_checkout_session($1) as data`, [first.checkout_token])));
    assert.equal(publicView.payment_status, 'unpaid');
    assert.equal(publicView.buyer_email, undefined);
    assert.equal(publicView.order_id, undefined);

    // Duplicate checkout with the same idempotency key replays; a changed payload is rejected.
    const replay = await checkout(db, { variantId: variantA, quantity: 2, key: 'order-one-checkout' });
    assert.equal(replay.replayed, true);
    const activeToken = replay.checkout_token; // A replay rotates the one-time token hash.
    assert.equal(one(await db.query(`select count(*)::int as data from public.orders where organization_id=$1`, [orgA])), 1);
    await assert.rejects(
      asRole(db, 'anon', null, () => db.query(
        `select public.create_checkout_session($1,$2::jsonb,$3,$4,$5::jsonb,$6,$7,$8)`,
        ['phase-four-shop', JSON.stringify([{ variant_id: variantA, quantity: 3 }]), 'buyer@example.test', 'Jordan Buyer', JSON.stringify(address), 'standard', 'sandbox', 'order-one-checkout'],
      )),
      /different checkout payload/,
    );

    // Payment session creation is idempotent and attaches provider details through a service_role-only RPC.
    const payment = await asRole(db, 'anon', null, async () => one(await db.query(`select public.request_payment_session($1,$2) as data`, [activeToken, 'sandbox'])));
    const retry = await asRole(db, 'anon', null, async () => one(await db.query(`select public.request_payment_session($1,$2) as data`, [activeToken, 'sandbox'])));
    assert.equal(retry.reused, true);
    assert.equal(retry.payment_session_id, payment.payment_session_id);
    await assert.rejects(
      asRole(db, 'authenticated', ownerA, () => db.query(
        `select public.attach_payment_provider_session($1,$2,$3,$4)`,
        [payment.payment_session_id, 'cs_sbx_order_one', 'https://sandbox.test/order-one', 'pi_sbx_order_one'],
      )),
      /permission denied|not authorized|does not exist/i,
    );
    await asRole(db, 'service_role', null, async () => one(await db.query(
      `select public.attach_payment_provider_session($1,$2,$3,$4) as data`,
      [payment.payment_session_id, 'cs_sbx_order_one', 'https://sandbox.test/order-one', 'pi_sbx_order_one'],
    )));

    // Invalid/unsigned webhooks and mismatched amounts cannot mark an order paid.
    const rejectPayload = { id: 'evt_rejected_order_one', type: 'sandbox.payment.succeeded', data: { object: { id: 'cs_sbx_order_one', amount_total: 9500, currency: 'usd' } } };
    const rejectBody = JSON.stringify(rejectPayload);
    const rejected = await asRole(db, 'service_role', null, async () => one(await db.query(
      `select public.process_payment_webhook($1,$2,$3,$4::jsonb,$5,$6) as data`,
      ['sandbox', rejectPayload.id, rejectPayload.type, rejectBody, sha256Hex(rejectBody), false],
    )));
    assert.equal(rejected.rejected, true);
    assert.equal(one(await db.query(`select count(*)::int as data from public.payment_webhook_deliveries where outcome='rejected'`)), 1);
    assert.equal(one(await db.query(`select payment_status as data from public.orders where id=$1`, [first.order_id])), 'unpaid');

    const mismatchPayload = {
      id: 'evt_mismatch_order_one', type: 'sandbox.payment.succeeded',
      data: { object: { id: 'cs_sbx_order_one', amount_total: 1, currency: 'usd', metadata: { payment_session_id: payment.payment_session_id } } },
    };
    const mismatchBody = JSON.stringify(mismatchPayload);
    const mismatch = await asRole(db, 'service_role', null, async () => one(await db.query(
      `select public.process_payment_webhook($1,$2,$3,$4::jsonb,$5,$6) as data`,
      ['sandbox', mismatchPayload.id, mismatchPayload.type, mismatchBody, sha256Hex(mismatchBody), true],
    )));
    assert.equal(mismatch.failed, true);
    assert.equal(one(await db.query(`select payment_status as data from public.orders where id=$1`, [first.order_id])), 'unpaid');

    // A verified signed webhook is the ONLY path into the paid state.
    const successPayload = {
      id: 'evt_success_order_one', type: 'sandbox.payment.succeeded',
      data: { object: { id: 'cs_sbx_order_one', amount_total: 9500, currency: 'usd', metadata: { payment_session_id: payment.payment_session_id, simulation: 'true' } } },
    };
    const successBody = JSON.stringify(successPayload);
    await assert.rejects(
      asRole(db, 'authenticated', ownerA, () => db.query(
        `select public.process_payment_webhook($1,$2,$3,$4::jsonb,$5,$6)`,
        ['sandbox', 'evt_client_forged', successPayload.type, successBody, sha256Hex(successBody), true],
      )),
      /permission denied|not authorized|does not exist/i,
    );
    await assert.rejects(
      asRole(db, 'authenticated', ownerA, () => db.query(
        `update public.orders set payment_status='paid', payment_verified_at=now(), payment_provider='sandbox' where id=$1`,
        [first.order_id],
      )),
      /permission denied|verified payment-provider webhook/i,
    );
    const verified = await asRole(db, 'service_role', null, async () => one(await db.query(
      `select public.process_payment_webhook($1,$2,$3,$4::jsonb,$5,$6) as data`,
      ['sandbox', successPayload.id, successPayload.type, successBody, sha256Hex(successBody), true],
    )));
    assert.equal(verified.payment_status, 'paid');
    const paidOrder = one(await db.query(`select to_jsonb(o) as data from public.orders o where id=$1`, [first.order_id]));
    assert.equal(paidOrder.payment_status, 'paid');
    assert.equal(paidOrder.status, 'confirmed');
    assert.ok(paidOrder.payment_verified_at);

    // Duplicate provider event IDs AND duplicate success events with new IDs create no extra ledger rows.
    const duplicate = await asRole(db, 'service_role', null, async () => one(await db.query(
      `select public.process_payment_webhook($1,$2,$3,$4::jsonb,$5,$6) as data`,
      ['sandbox', successPayload.id, successPayload.type, successBody, sha256Hex(successBody), true],
    )));
    assert.equal(duplicate.duplicate, true);
    const newEventPayload = { ...successPayload, id: 'evt_success_order_one_duplicate' };
    const newEventBody = JSON.stringify(newEventPayload);
    const duplicateSession = await asRole(db, 'service_role', null, async () => one(await db.query(
      `select public.process_payment_webhook($1,$2,$3,$4::jsonb,$5,$6) as data`,
      ['sandbox', newEventPayload.id, newEventPayload.type, newEventBody, sha256Hex(newEventBody), true],
    )));
    assert.equal(duplicateSession.duplicate, true);
    assert.equal(one(await db.query(`select count(*)::int as data from public.payment_transactions where order_id=$1 and transaction_type='payment' and status='succeeded'`, [first.order_id])), 1);
    assert.equal(one(await db.query(`select count(*)::int as data from public.payment_webhook_deliveries where outcome='duplicate'`)), 2);

    // Immutable ledger and signed webhook identity cannot be overwritten.
    await assert.rejects(db.query(`update public.payment_transactions set amount_minor=1 where order_id=$1`, [first.order_id]), /immutable|not allowed|prevent|append-only/i);
    await assert.rejects(db.query(`delete from public.payment_transactions where order_id=$1`, [first.order_id]), /immutable|not allowed|prevent|append-only/i);
    await assert.rejects(db.query(`update public.payment_webhook_events set provider_event_id='tampered' where provider_event_id=$1`, [successPayload.id]), /Webhook events can only be updated|immutable/i);

    // Tenant isolation and merchant staff permissions.
    await asRole(db, 'authenticated', ownerB, async () => {
      assert.equal(one(await db.query(`select count(*)::int as data from public.orders`)), 0);
      assert.equal(one(await db.query(`select count(*)::int as data from public.payment_transactions`)), 0);
      assert.equal(one(await db.query(`select count(*)::int as data from public.checkout_sessions`)), 0);
      assert.equal(one(await db.query(`select count(*)::int as data from public.fulfilments`)), 0);
      await assert.rejects(db.query(`select public.create_refund($1,$2,100,'cross tenant','cross-tenant-refund-01')`, [orgA, first.order_id]), /Owner or admin|membership|permission/i);
      await assert.rejects(db.query(`select public.save_payment_provider_config($1,'sandbox','test',true,'Hijack',array['USD']::text[])`, [orgA]), /Owner or admin|membership|permission/i);
    });
    await asRole(db, 'authenticated', staffA, async () => {
      assert.equal(one(await db.query(`select count(*)::int as data from public.order_shipping_addresses`)), 0);
      assert.equal(one(await db.query(`select count(*)::int as data from public.checkout_sessions`)), 0);
      assert.equal(one(await db.query(`select count(*)::int as data from public.order_customer_snapshots`)), 0);
      await assert.rejects(db.query(`select public.create_refund($1,$2,100,'staff','staff-refund-0001')`, [orgA, first.order_id]), /Owner or admin/);
      await assert.rejects(db.query(`select public.create_fulfilment($1,$2,'[]'::jsonb,null,null,null,'','staff-fulfil-0001')`, [orgA, first.order_id]), /Owner or admin/);
    });
    assert.equal(one(await db.query(`select count(*)::int as data from public.payment_provider_configs where organization_id=$1 and provider_code='sandbox' and display_name='Hijack'` , [orgA])), 0);

    // Full refund, duplicate protection, balance reservation, cancellation rule and safe inventory restoration.
    const stockBeforeRefund = one(await db.query(`select stock_quantity as data from public.product_variants where id=$1`, [variantA]));
    await assert.rejects(
      asRole(db, 'authenticated', ownerA, () => db.query(`select public.transition_order_status($1,$2,'cancelled','Before refund')`, [orgA, first.order_id])),
      /Refund the captured payment before cancelling/,
    );
    const fullRefund = await asRole(db, 'authenticated', ownerA, async () => one(await db.query(
      `select public.create_refund($1,$2,9500,'Full refund','full-refund-order-one') as data`, [orgA, first.order_id],
    )));
    assert.equal(fullRefund.status, 'pending');
    assert.equal(fullRefund.provider_code, 'sandbox');
    const fullReplay = await asRole(db, 'authenticated', ownerA, async () => one(await db.query(
      `select public.create_refund($1,$2,9500,'Full refund','full-refund-order-one') as data`, [orgA, first.order_id],
    )));
    assert.equal(fullReplay.replayed, true);
    await assert.rejects(
      asRole(db, 'authenticated', ownerA, () => db.query(`select public.create_refund($1,$2,1,'Different payload','full-refund-order-one')`, [orgA, first.order_id])),
      /different refund/,
    );
    await assert.rejects(
      asRole(db, 'authenticated', ownerA, () => db.query(`select public.create_refund($1,$2,1,'Over refund','over-refund-order-one')`, [orgA, first.order_id])),
      /remaining refundable balance/,
    );
    const providerRefundId = 're_sbx_order_one';
    await asRole(db, 'service_role', null, async () => one(await db.query(
      `select public.attach_refund_provider_reference($1,$2) as data`, [fullRefund.refund_id, providerRefundId],
    )));
    const fullRefundEvent = refundPayload({
      eventId: 'evt_refund_full_order_one', refundId: fullRefund.refund_id,
      providerRefundId, amountMinor: 9500,
    });
    const fullRefundResult = await processRefundWebhook(db, fullRefundEvent);
    assert.equal(fullRefundResult.refund, true);
    assert.equal(one(await db.query(`select payment_status as data from public.orders where id=$1`, [first.order_id])), 'refunded');
    assert.equal(one(await db.query(`select status as data from public.refunds where id=$1`, [fullRefund.refund_id])), 'succeeded');
    assert.equal(one(await db.query(`select stock_quantity as data from public.product_variants where id=$1`, [variantA])), stockBeforeRefund + 2);
    assert.equal(one(await db.query(`select count(*)::int as data from public.payment_transactions where order_id=$1 and transaction_type='refund' and status='succeeded'`, [first.order_id])), 1);
    const duplicateRefund = await processRefundWebhook(db, fullRefundEvent);
    assert.equal(duplicateRefund.duplicate, true);
    assert.equal(one(await db.query(`select count(*)::int as data from public.payment_transactions where order_id=$1 and transaction_type='refund' and status='succeeded'`, [first.order_id])), 1);
    await asRole(db, 'authenticated', ownerA, async () => one(await db.query(`select public.transition_order_status($1,$2,'cancelled','Fully refunded')`, [orgA, first.order_id])));
    assert.equal(one(await db.query(`select status as data from public.orders where id=$1`, [first.order_id])), 'cancelled');

    // Partial refund with a remaining balance, pending cancellation and status history.
    const partialOrder = await startPaidOrder(db, fixture, { key: 'order-two', quantity: 2, eventPrefix: 'success' });
    const partialRefund = await asRole(db, 'authenticated', ownerA, async () => one(await db.query(
      `select public.create_refund($1,$2,1000,'Partial return','partial-refund-order-two') as data`, [orgA, partialOrder.order_id],
    )));
    const cancelledRefund = await asRole(db, 'authenticated', ownerA, async () => one(await db.query(
      `select public.create_refund($1,$2,500,'Cancel me','cancelled-refund-order-two') as data`, [orgA, partialOrder.order_id],
    )));
    await assert.rejects(
      asRole(db, 'authenticated', ownerA, () => db.query(`select public.create_refund($1,$2,9500,'Too much','too-much-refund-order-two')`, [orgA, partialOrder.order_id])),
      /remaining refundable balance/,
    );
    await asRole(db, 'authenticated', ownerA, async () => one(await db.query(
      `select public.set_refund_status($1,$2,'cancelled','Provider not contacted') as data`, [orgA, cancelledRefund.refund_id],
    )));
    assert.equal(one(await db.query(`select status as data from public.refunds where id=$1`, [cancelledRefund.refund_id])), 'cancelled');
    const partialProviderRefundId = 're_sbx_order_two_partial';
    await asRole(db, 'service_role', null, async () => one(await db.query(
      `select public.attach_refund_provider_reference($1,$2) as data`, [partialRefund.refund_id, partialProviderRefundId],
    )));
    await processRefundWebhook(db, refundPayload({
      eventId: 'evt_refund_partial_order_two', refundId: partialRefund.refund_id,
      providerRefundId: partialProviderRefundId, amountMinor: 1000,
    }));
    assert.equal(one(await db.query(`select payment_status as data from public.orders where id=$1`, [partialOrder.order_id])), 'partially_refunded');
    assert.ok(one(await db.query(`select count(*)::int as data from public.refund_events where refund_id=$1`, [partialRefund.refund_id])) >= 2);

    // Cancelled or failed refunds cannot be retroactively confirmed by a late provider webhook.
    await asRole(db, 'service_role', null, async () => one(await db.query(
      `select public.attach_refund_provider_reference($1,$2) as data`, [cancelledRefund.refund_id, 're_sbx_cancelled'],
    )));
    await processRefundWebhook(db, refundPayload({
      eventId: 'evt_refund_cancelled_late', refundId: cancelledRefund.refund_id,
      providerRefundId: 're_sbx_cancelled', amountMinor: 500,
    }));
    assert.equal(one(await db.query(`select status as data from public.refunds where id=$1`, [cancelledRefund.refund_id])), 'cancelled');
    assert.equal(one(await db.query(`select count(*)::int as data from public.payment_transactions where refund_id=$1 and status='succeeded'`, [cancelledRefund.refund_id])), 0);

    // Fulfilment: partial shipments, valid transitions, tracking history and shipment/cancellation coupling.
    const shippingOrder = await startPaidOrder(db, fixture, { key: 'order-three', quantity: 2, eventPrefix: 'success' });
    const orderItemId = one(await db.query(`select id as data from public.order_items where order_id=$1`, [shippingOrder.order_id]));
    const itemsJson = JSON.stringify([{ order_item_id: orderItemId, quantity: 1 }]);
    const shipmentOne = await asRole(db, 'authenticated', ownerA, async () => one(await db.query(
      `select public.create_fulfilment($1,$2,$3::jsonb,null,'Courier One','TRK-1','First half','shipment-one-order-three') as data`,
      [orgA, shippingOrder.order_id, itemsJson],
    )));
    const shipmentTwo = await asRole(db, 'authenticated', ownerA, async () => one(await db.query(
      `select public.create_fulfilment($1,$2,$3::jsonb,null,'Courier Two','TRK-2','Second half','shipment-two-order-three') as data`,
      [orgA, shippingOrder.order_id, itemsJson],
    )));
    assert.equal(shipmentOne.shipment_number, 1);
    assert.equal(shipmentTwo.shipment_number, 2);
    await assert.rejects(
      asRole(db, 'authenticated', ownerA, () => db.query(
        `select public.create_fulfilment($1,$2,$3::jsonb,null,null,null,'Over ship','shipment-three-order-three')`,
        [orgA, shippingOrder.order_id, itemsJson],
      )),
      /remaining unshipped quantity/,
    );
    await assert.rejects(
      asRole(db, 'authenticated', ownerA, () => db.query(`select public.update_fulfilment_status($1,$2,'delivered','Invalid jump')`, [orgA, shipmentOne.fulfilment_id])),
      /Invalid shipment status transition/,
    );
    for (const status of ['packed', 'shipped', 'in_transit', 'delivered']) {
      await asRole(db, 'authenticated', ownerA, async () => one(await db.query(
        `select public.update_fulfilment_status($1,$2,$3,'Transition') as data`, [orgA, shipmentOne.fulfilment_id, status],
      )));
    }
    await asRole(db, 'authenticated', ownerA, async () => one(await db.query(
      `select public.update_fulfilment_tracking($1,$2,$3,$4,$5,'Tracking updated') as data`,
      [orgA, shipmentTwo.fulfilment_id, 'Courier Two', 'TRK-2-UPDATED', 'https://tracking.example.test/TRK-2'],
    )));
    assert.equal(one(await db.query(`select tracking_number as data from public.fulfilments where id=$1`, [shipmentTwo.fulfilment_id])), 'TRK-2-UPDATED');
    assert.ok(one(await db.query(`select count(*)::int as data from public.fulfilment_events where fulfilment_id=$1 and event_type='tracking_updated'`, [shipmentTwo.fulfilment_id])) >= 1);
    await assert.rejects(db.query(`update public.fulfilment_events set note='tampered' where fulfilment_id=$1`, [shipmentTwo.fulfilment_id]), /immutable|not allowed|prevent|append-only/i);
    await assert.rejects(
      asRole(db, 'authenticated', ownerA, () => db.query(`select public.transition_order_status($1,$2,'cancelled','Shipped')`, [orgA, shippingOrder.order_id])),
      /Shipped orders cannot be cancelled/,
    );

    // Merchant financial summary is derived from append-only records, currency-aware.
    const merchantFinance = await asRole(db, 'authenticated', ownerA, async () => one(await db.query(`select public.merchant_finance_summary() as data`)));
    assert.ok(merchantFinance.by_currency.find((row) => row.currency === 'USD'));
    assert.ok(merchantFinance.ledger.transactions > 0);
    assert.equal(merchantFinance.ledger.append_only, true);
    assert.ok(merchantFinance.by_currency[0].captured_minor >= 9500 * 3);
    assert.ok(merchantFinance.by_currency[0].refunded_minor >= 10500);
    const merchantLedger = await asRole(db, 'authenticated', ownerA, async () => (await db.query(`select * from public.merchant_list_transactions(100)`)).rows.map((r) => r.merchant_list_transactions));
    assert.ok(merchantLedger.length > 0);
    assert.equal(merchantLedger.some((row) => !row.order_number), false);

    // Platform oversight: curated admin reads, SUPER_ADMIN-only audited reconciliation, no direct tenant bypass.
    await assert.rejects(
      asRole(db, 'authenticated', ownerA, () => db.query(`select public.platform_payments_overview()`)),
      /administrator access|permission/i,
    );
    const overview = await asRole(db, 'authenticated', platformAdmin, async () => one(await db.query(`select public.platform_payments_overview() as data`)));
    assert.ok(overview.orders.total >= 3);
    assert.ok(overview.transactions.total >= 6);
    assert.ok(overview.webhooks.processed_events >= 3);
    const platformOrders = await asRole(db, 'authenticated', platformAdmin, async () => (await db.query(`select * from public.platform_list_orders(50)`)).rows.map((r) => r.platform_list_orders));
    assert.ok(platformOrders.length >= 3);
    assert.ok(platformOrders.every((order) => !('buyer_email' in order)));
    const platformTransactions = await asRole(db, 'authenticated', platformAdmin, async () => (await db.query(`select * from public.platform_list_transactions(100)`)).rows.map((r) => r.platform_list_transactions));
    assert.ok(platformTransactions.length >= 3);
    await assert.rejects(
      asRole(db, 'authenticated', platformAdmin, () => db.query(`select public.platform_run_reconciliation('Routine platform check')`)),
      /Super administrator access required/,
    );
    await asRole(db, 'authenticated', superAdmin, async () => {
      assert.equal(one(await db.query(`select count(*)::int as data from public.payment_transactions`)), 0);
      assert.equal(one(await db.query(`select count(*)::int as data from public.orders`)), 0);
    });
    const reconciliation = await asRole(db, 'authenticated', superAdmin, async () => one(await db.query(`select public.platform_run_reconciliation('Phase 4 automated security check') as data`)));
    assert.ok(['matched', 'findings'].includes(reconciliation.status));
    assert.equal(one(await db.query(`select count(*)::int as data from public.platform_audit_logs where action='reconciliation.run'`)), 1);
    const auditRuns = await asRole(db, 'authenticated', superAdmin, async () => (await db.query(`select * from public.platform_list_reconciliation_runs(20)`)).rows.map((r) => r.platform_list_reconciliation_runs));
    assert.equal(auditRuns.length, 1);
    assert.equal(auditRuns[0].reason, 'Phase 4 automated security check');

    // Plan metadata now reflects the Phase 4 capability without claiming unrelated roadmap work.
    const starter = one(await db.query(`select to_jsonb(p) as data from public.platform_plans p where code='starter'`));
    assert.equal(starter.entitlements.features.standard_checkout, 'available');
    assert.equal(starter.entitlements.features.payments, 'available');
    assert.match(starter.description, /verified provider payments/);
  } finally {
    await db.close();
  }
});
