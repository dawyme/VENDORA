import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { dataDir } from '@electric-sql/pglite-prepopulatedfs';
import {
  buildProductImagePath,
  isValidProductImagePath,
  MAX_PRODUCT_IMAGE_BYTES,
  sniffImageFormat,
  validateProductImageBytes,
} from '../lib/commerce/images.ts';
import {
  escapeIlike,
  formatMoney,
  parsePercentageToBasisPoints,
  parsePriceToMinor,
  sanitizeNextError,
  slugify,
  stockStateFor,
} from '../lib/commerce/format.ts';
import {
  parseProductOptionsInput,
  validateCustomerPayload,
  validateProductPayload,
  validateSku,
} from '../lib/commerce/validation.ts';

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ownerA = id(1);
const adminA = id(2);
const staffA = id(3);
const ownerB = id(4);
const superAdmin = id(5);

async function createCommerceDb() {
  const db = await PGlite.create({ loadDataDir: await dataDir() });
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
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
    grant usage on schema auth to anon, authenticated;

    create schema storage;
    create table storage.buckets (
      id text primary key,
      name text not null,
      public boolean not null default false,
      file_size_limit bigint,
      allowed_mime_types text[]
    );
    create table storage.objects (
      id uuid primary key default gen_random_uuid(),
      bucket_id text not null references storage.buckets(id),
      name text not null,
      unique(bucket_id, name)
    );
    alter table storage.objects enable row level security;
    grant usage on schema storage to anon, authenticated;
    grant select, insert, delete on storage.objects to anon, authenticated;
  `);

  const files = readdirSync('supabase/migrations')
    .filter((file) => file.endsWith('.sql'))
    .sort();
  for (const file of files) {
    await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'));
  }

  await db.query(
    `insert into auth.users (id, email, email_confirmed_at) values
      ($1, 'owner-a@example.test', now()),
      ($2, 'admin-a@example.test', now()),
      ($3, 'staff-a@example.test', now()),
      ($4, 'owner-b@example.test', now()),
      ($5, 'vendora890@gmail.com', now())`,
    [ownerA, adminA, staffA, ownerB, superAdmin],
  );
  await db.query(
    `insert into public.platform_admins (user_id, platform_role, active) values ($1, 'SUPER_ADMIN', true)`,
    [superAdmin],
  );
  return db;
}

async function asUser(db, roleName, userId, fn) {
  await db.exec(`set role ${roleName}`);
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [userId ?? '']);
  try {
    return await fn();
  } finally {
    await db.exec('reset role');
    await db.query(`select set_config('request.jwt.claim.sub', '', false)`);
  }
}

test('commerce helpers validate magic bytes, reject SVG/HTML/oversize, and enforce safe formatting', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
  const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  const html = new TextEncoder().encode('<!doctype html><html></html>');

  assert.deepEqual(sniffImageFormat(jpeg), { mimeType: 'image/jpeg', extension: 'jpg' });
  assert.deepEqual(sniffImageFormat(png), { mimeType: 'image/png', extension: 'png' });
  assert.deepEqual(sniffImageFormat(webp), { mimeType: 'image/webp', extension: 'webp' });
  assert.equal(sniffImageFormat(svg), null);
  assert.equal(sniffImageFormat(html), null);

  assert.equal(validateProductImageBytes('image/svg+xml', svg).ok, false);
  assert.equal(validateProductImageBytes('image/png', svg).ok, false);
  assert.equal(validateProductImageBytes('image/png', jpeg).ok, false);
  assert.equal(validateProductImageBytes('image/jpeg', new Uint8Array(MAX_PRODUCT_IMAGE_BYTES + 1)).ok, false);
  assert.equal(validateProductImageBytes('image/png', png).ok, true);

  const path = buildProductImagePath(id(10), id(20), id(30), 'webp');
  assert.equal(isValidProductImagePath(path, id(10), id(20)), true);
  assert.equal(isValidProductImagePath(path, id(99), id(20)), false);
  assert.equal(isValidProductImagePath(`${id(10)}/${id(20)}/${id(30)}.svg`, id(10), id(20)), false);

  assert.deepEqual(parsePriceToMinor('45.50'), { ok: true, value: 4550 });
  assert.deepEqual(parsePercentageToBasisPoints('10.5'), { ok: true, value: 1050 });
  assert.deepEqual(parsePercentageToBasisPoints('0.01'), { ok: true, value: 1 });
  assert.deepEqual(parsePercentageToBasisPoints('100'), { ok: true, value: 10000 });
  assert.equal(parsePercentageToBasisPoints('10.555').ok, false);
  assert.equal(parsePercentageToBasisPoints('100.01').ok, false);
  assert.deepEqual(parsePriceToMinor('', { allowEmpty: true }), { ok: true, value: null });
  assert.equal(parsePriceToMinor('-1.00').ok, false);
  assert.equal(formatMoney(4550, 'USD'), '$45.50');
  assert.equal(slugify('Handwoven Linen Tote!'), 'handwoven-linen-tote');
  assert.equal(escapeIlike('a_b%c\\d'), 'a\\_b\\%c\\\\d');
  assert.equal(stockStateFor({ trackInventory: true, stockQuantity: 0, lowStockThreshold: 5, allowBackorder: false }), 'out_of_stock');
  assert.equal(stockStateFor({ trackInventory: true, stockQuantity: 0, lowStockThreshold: 5, allowBackorder: true }), 'backorder');
  assert.equal(stockStateFor({ trackInventory: true, stockQuantity: 3, lowStockThreshold: 5, allowBackorder: false }), 'low_stock');
  assert.equal(stockStateFor({ trackInventory: true, stockQuantity: 10, lowStockThreshold: 5, allowBackorder: false }), 'in_stock');
  assert.equal(sanitizeNextError({ message: 'NEXT_REDIRECT;foo' }, 'Action could not be completed.'), 'Action could not be completed.');
  assert.equal(sanitizeNextError({ message: 'Plan product limit reached (50/50)' }, 'Fallback'), 'Plan product limit reached.');

  assert.deepEqual(validateSku('TOTE-001'), { ok: true, value: 'TOTE-001' });
  assert.equal(validateSku('bad sku!').ok, false);
  const parsedOpts = parseProductOptionsInput('Size: Small, Medium\nColor: Sand, Forest');
  assert.equal(parsedOpts.ok, true);
  assert.equal(parsedOpts.options.length, 2);
  const tooManyOpts = parseProductOptionsInput('A: 1\nB: 2\nC: 3\nD: 4');
  assert.equal(tooManyOpts.ok, false);
  assert.equal(tooManyOpts.error.includes('3'), true);
  assert.equal(validateProductPayload({
    storeId: id(1),
    name: 'Lamp',
    slug: '',
    description: 'Desk lamp',
    sku: 'LAMP-1',
    price: '20.00',
    compareAtPrice: '',
    currency: 'usd',
    lowStockThreshold: '5',
    trackInventory: true,
  }).ok, true);
  assert.equal(validateCustomerPayload({
    fullName: 'Jordan',
    email: 'not-an-email',
    phone: '',
    notes: '',
    address: {},
  }).ok, false);
});

test('Phase 3 end-to-end DB suite: products, variants, private storage RLS, inventory, customers, orders, staff PII denial, and plan limits', async () => {
  const db = await createCommerceDb();
  try {
    // Starter plan feature flags updated honestly
    const starter = (await db.query(`select entitlements from public.platform_plans where code = 'starter'`)).rows[0].entitlements;
    assert.equal(starter.features.product_management, 'available');
    assert.equal(starter.features.inventory_management, 'available');
    assert.equal(starter.features.customers, 'available');
    assert.equal(starter.features.orders, 'available');
    assert.equal(starter.features.standard_checkout, 'available');
    assert.equal(starter.features.payments, 'available');
    assert.equal(starter.features.sales_analytics, 'planned');

    // Private product-images bucket configuration
    const bucket = (await db.query(`select * from storage.buckets where id = 'product-images'`)).rows[0];
    assert.equal(bucket.public, false);
    assert.equal(Number(bucket.file_size_limit), 5242880);
    assert.deepEqual(bucket.allowed_mime_types, ['image/jpeg', 'image/png', 'image/webp']);

    // Onboard Org A and Org B; add admin and staff to Org A
    const orgA = await asUser(db, 'authenticated', ownerA, async () =>
      (await db.query(`select public.create_merchant_organization('Botanica Goods') as id`)).rows[0].id,
    );
    const orgB = await asUser(db, 'authenticated', ownerB, async () =>
      (await db.query(`select public.create_merchant_organization('Other Studio') as id`)).rows[0].id,
    );
    await db.query(
      `insert into public.organization_members (organization_id, user_id, role) values ($1, $2, 'admin'), ($1, $3, 'staff')`,
      [orgA, adminA, staffA],
    );

    // Create stores
    const storeA = await asUser(db, 'authenticated', ownerA, async () =>
      (await db.query(`select public.save_store(null, $1, 'Botanica', 'botanica', 'Shop', null, '#183d2c', '#d4f277', 'botanical', '[{"type":"hero"},{"type":"featured-products"}]'::jsonb, '', '') as id`, [orgA])).rows[0].id,
    );
    const storeB = await asUser(db, 'authenticated', ownerB, async () =>
      (await db.query(`select public.save_store(null, $1, 'Other', 'other-studio', 'Shop', null, '#183d2c', '#d4f277', 'botanical', '[{"type":"hero"}]'::jsonb, '', '') as id`, [orgB])).rows[0].id,
    );

    // Legacy insert compatibility on merchant_products (tests/platform-admin.test.mjs pattern)
    const legacyProdId = (await db.query(
      `insert into public.merchant_products (organization_id, store_id, name, active) values ($1, $2, 'Legacy Item', false) returning id, slug, status`,
      [orgA, storeA],
    )).rows[0];
    assert.equal(legacyProdId.status, 'draft');
    assert.ok(legacyProdId.slug.length > 0);
    await db.query(`delete from public.merchant_products where id = $1`, [legacyProdId.id]);

    // Owner creates draft product; default variant created automatically
    const productA = await asUser(db, 'authenticated', ownerA, async () =>
      (await db.query(
        `select public.save_product(null, $1, $2, 'Linen Tote', '', 'Handwoven tote', 'TOTE-001', 4500, 5500, 'USD', 3, true) as id`,
        [orgA, storeA],
      )).rows[0].id,
    );
    const defaultVariant = (await db.query(`select * from public.product_variants where product_id = $1`, [productA])).rows[0];
    assert.equal(defaultVariant.is_default, true);
    assert.equal(defaultVariant.stock_quantity, 0);

    // Save options (tests val_id fix and conflict clause!)
    const optionsJson = await asUser(db, 'authenticated', adminA, async () =>
      (await db.query(
        `select public.save_product_options($1, $2, $3::jsonb) as data`,
        [productA, orgA, JSON.stringify([{ name: 'Size', values: ['Small', 'Large'] }, { name: 'Color', values: ['Sand', 'Forest'] }])],
      )).rows[0].data,
    );
    assert.equal(optionsJson.length, 2);
    // Re-save options to verify ON CONFLICT (option_id, lower(value)) works on update
    const updatedOptions = await asUser(db, 'authenticated', adminA, async () =>
      (await db.query(
        `select public.save_product_options($1, $2, $3::jsonb) as data`,
        [productA, orgA, JSON.stringify([{ name: 'Size', values: ['small', 'Medium', 'Large'] }, { name: 'Color', values: ['Sand', 'Forest'] }])],
      )).rows[0].data,
    );
    assert.equal(updatedOptions[0].values.length, 3);

    const smallId = updatedOptions[0].values[0].id;
    const sandId = updatedOptions[1].values[0].id;

    // Create second variant with opening stock atomically
    const createdVar = await asUser(db, 'authenticated', ownerA, async () =>
      (await db.query(
        `select public.create_product_variant_with_stock($1, $2, 'Small / Sand', 'TOTE-SM-SND', 4800, null, 'USD', 10, 3, false, false, $3::uuid[], 'init-stock-001') as id`,
        [orgA, productA, [smallId, sandId]],
      )).rows[0].id,
    );

    // Reject negative stock adjustments and verify direct table writes are denied
    await asUser(db, 'authenticated', ownerA, async () => {
      await assert.rejects(
        db.query(`select public.adjust_variant_inventory($1, $2, -15, 'manual_adjustment', 'bad-adj-001', 'Too much')`, [orgA, createdVar]),
        /Insufficient stock/,
      );
      await assert.rejects(
        db.query(`update public.product_variants set stock_quantity = 999 where id = $1`, [createdVar]),
        /permission denied/,
      );
      await assert.rejects(
        db.query(`delete from public.inventory_movements`),
        /permission denied/,
      );
    });

    // Attach private product image and verify storage RLS + unpublished isolation
    const imgPath = buildProductImagePath(orgA, productA, id(701), 'png');
    await db.query(`insert into storage.objects (bucket_id, name) values ('product-images', $1)`, [imgPath]);
    const imageId = await asUser(db, 'authenticated', ownerA, async () =>
      (await db.query(
        `select public.attach_product_image($1, $2, $3, 'image/png', 102400, 'Tote photo', true) as id`,
        [orgA, productA, imgPath],
      )).rows[0].id,
    );
    // Reject wrong org path & SVG MIME type
    await asUser(db, 'authenticated', ownerA, async () => {
      await assert.rejects(
        db.query(`select public.attach_product_image($1, $2, $3, 'image/svg+xml', 1024, 'bad', false)`, [orgA, productA, buildProductImagePath(orgA, productA, id(702), 'png')]),
        /Only JPEG, PNG, and WebP/,
      );
      await assert.rejects(
        db.query(`select public.attach_product_image($1, $2, $3, 'image/png', 1024, 'bad', false)`, [orgA, productA, buildProductImagePath(orgB, productA, id(703), 'png')]),
        /Invalid organization-scoped storage path/,
      );
    });

    // Draft product and draft store MUST NOT appear publicly
    await asUser(db, 'anon', null, async () => {
      const pubProducts = (await db.query(`select public.get_published_store_products('botanica') as data`)).rows[0].data;
      assert.deepEqual(pubProducts, []);
      assert.equal((await db.query(`select public.get_published_product_image_ref($1) as ref`, [imageId])).rows[0].ref, null);
      assert.equal((await db.query(`select public.is_published_product_image_path($1) as ok`, [imgPath])).rows[0].ok, false);
    });

    // Publish product while store is STILL draft -> still hidden publicly!
    await asUser(db, 'authenticated', ownerA, async () => {
      await db.query(`select public.set_product_status($1, $2, 'published')`, [productA, orgA]);
    });
    await asUser(db, 'anon', null, async () => {
      assert.deepEqual((await db.query(`select public.get_published_store_products('botanica') as data`)).rows[0].data, []);
      assert.equal((await db.query(`select public.get_published_product_image_ref($1) as ref`, [imageId])).rows[0].ref, null);
    });

    // Publish store -> product and image now visible via curated projection (no private stock/orgId/storagePath!)
    await asUser(db, 'authenticated', ownerA, async () => {
      await db.query(`select public.set_store_publication($1, true)`, [storeA]);
    });
    await asUser(db, 'anon', null, async () => {
      const pubProducts = (await db.query(`select public.get_published_store_products('botanica') as data`)).rows[0].data;
      assert.equal(pubProducts.length, 1);
      assert.equal(pubProducts[0].slug, 'linen-tote');
      assert.equal('organization_id' in pubProducts[0], false);
      assert.equal('stock_quantity' in pubProducts[0].variants[0], false);
      assert.equal('storage_path' in pubProducts[0].images[0], false);
      assert.equal(pubProducts[0].variants.find((v) => v.title === 'Small / Sand').availability, 'in_stock');
      const ref = (await db.query(`select public.get_published_product_image_ref($1) as ref`, [imageId])).rows[0].ref;
      assert.equal(ref.mime_type, 'image/png');
      assert.equal((await db.query(`select public.is_published_product_image_path($1) as ok`, [imgPath])).rows[0].ok, true);
    });

    // Customers & unpaid orders
    const customerA = await asUser(db, 'authenticated', ownerA, async () =>
      (await db.query(
        `select public.save_customer(null, $1, 'Jordan Lee', 'jordan@example.test', '+1 868 555 0100', '{"line1":"10 Queen St","city":"Port of Spain","country":"TT"}'::jsonb, 'Ring doorbell') as id`,
        [orgA],
      )).rows[0].id,
    );
    // Reject extra unexpected shipping keys / PII bloat
    await asUser(db, 'authenticated', ownerA, async () => {
      await assert.rejects(
        db.query(`select public.save_customer(null, $1, 'Bad', null, null, '{"ssn":"123"}'::jsonb, '')`, [orgA]),
        /Shipping address contains unsupported fields/,
      );
    });

    // Create unpaid order with idempotency key and atomic stock reservation
    const order1 = await asUser(db, 'authenticated', ownerA, async () =>
      (await db.query(
        `select public.create_order($1, $2, $3, 'pending', $4::jsonb, 0, 0, 0, '', 'idem-key-001', true) as data`,
        [orgA, storeA, customerA, JSON.stringify([{ variant_id: createdVar, quantity: 3 }])],
      )).rows[0].data,
    );
    assert.equal(order1.order_number, 'VND-000001');
    assert.equal(order1.payment_status, 'unpaid');
    assert.equal(order1.total_minor, 14400);
    assert.equal(order1.replayed, false);

    // Stock decremented atomically from 10 to 7
    assert.equal((await db.query(`select stock_quantity from public.product_variants where id = $1`, [createdVar])).rows[0].stock_quantity, 7);

    // Idempotent replay returns same order without decrementing stock again
    const replay = await asUser(db, 'authenticated', ownerA, async () =>
      (await db.query(
        `select public.create_order($1, $2, $3, 'pending', $4::jsonb, 0, 0, 0, '', 'idem-key-001', true) as data`,
        [orgA, storeA, customerA, JSON.stringify([{ variant_id: createdVar, quantity: 3 }])],
      )).rows[0].data,
    );
    assert.equal(replay.order_id, order1.order_id);
    assert.equal(replay.replayed, true);
    assert.equal((await db.query(`select stock_quantity from public.product_variants where id = $1`, [createdVar])).rows[0].stock_quantity, 7);

    // Immutable snapshots survive edits to product and customer
    await asUser(db, 'authenticated', ownerA, async () => {
      await db.query(`select public.save_customer($1, $2, 'Jordan Renamed', 'new@example.test', '+1 868 555 0199', '{}'::jsonb, 'Updated')`, [customerA, orgA]);
    });
    const snap = (await db.query(`select * from public.order_customer_snapshots where order_id = $1`, [order1.order_id])).rows[0];
    assert.equal(snap.full_name_snapshot, 'Jordan Lee');
    assert.equal(snap.email_snapshot, 'jordan@example.test');

    // Phase 4 guard + constraint block an unverified transition to paid.
    await assert.rejects(
      db.query(`update public.orders set payment_status = 'paid' where id = $1`, [order1.order_id]),
      /check constraint|orders_payment_status_check|verified payment-provider webhook/,
    );

    // Cancel order releases reserved stock back to 10
    await asUser(db, 'authenticated', ownerA, async () => {
      await db.query(`select public.transition_order_status($1, $2, 'cancelled', 'Customer asked')`, [orgA, order1.order_id]);
    });
    assert.equal((await db.query(`select stock_quantity from public.product_variants where id = $1`, [createdVar])).rows[0].stock_quantity, 10);

    // STRICT STAFF PERMISSIONS: read catalog/inventory/orders (NO PII), zero customer/snapshot/audit rows, zero mutations
    await asUser(db, 'authenticated', staffA, async () => {
      assert.equal((await db.query(`select count(*)::int as n from public.merchant_products`)).rows[0].n, 1);
      assert.equal((await db.query(`select count(*)::int as n from public.product_variants`)).rows[0].n, 2);
      assert.equal((await db.query(`select count(*)::int as n from public.inventory_movements`)).rows[0].n, 3);
      assert.equal((await db.query(`select count(*)::int as n from public.orders`)).rows[0].n, 1);
      assert.equal((await db.query(`select count(*)::int as n from public.order_items`)).rows[0].n, 1);
      assert.equal((await db.query(`select count(*)::int as n from public.order_status_history`)).rows[0].n, 2);
      // Staff DENIED PII tables by RLS
      assert.equal((await db.query(`select count(*)::int as n from public.customers`)).rows[0].n, 0);
      assert.equal((await db.query(`select count(*)::int as n from public.order_customer_snapshots`)).rows[0].n, 0);
      assert.equal((await db.query(`select count(*)::int as n from public.commerce_audit_logs`)).rows[0].n, 0);
      // Staff DENIED every mutating RPC
      await assert.rejects(db.query(`select public.save_product(null, $1, $2, 'Nope', '', '', null, 100, null, 'USD', 5, true)`, [orgA, storeA]), /Owner or admin/);
      await assert.rejects(db.query(`select public.adjust_variant_inventory($1, $2, 1, 'restock', 'staff-inv-1', '')`, [orgA, createdVar]), /Owner or admin/);
      await assert.rejects(db.query(`select public.save_customer(null, $1, 'Nope', null, null, '{}'::jsonb, '')`, [orgA]), /Owner or admin/);
      await assert.rejects(db.query(`select public.create_order($1, $2, null, 'draft', '[{"variant_id":"${createdVar}","quantity":1}]'::jsonb, 0, 0, 0, '', 'staff-order-key', false)`, [orgA, storeA]), /Owner or admin/);
      await assert.rejects(db.query(`select public.transition_order_status($1, $2, 'confirmed', '')`, [orgA, order1.order_id]), /Owner or admin/);
    });

    // CROSS-TENANT ISOLATION: Org B owner sees 0 rows of Org A and cannot mutate Org A records
    await asUser(db, 'authenticated', ownerB, async () => {
      assert.equal((await db.query(`select count(*)::int as n from public.merchant_products`)).rows[0].n, 0);
      assert.equal((await db.query(`select count(*)::int as n from public.customers`)).rows[0].n, 0);
      assert.equal((await db.query(`select count(*)::int as n from public.orders`)).rows[0].n, 0);
      assert.equal((await db.query(`select count(*)::int as n from public.inventory_movements`)).rows[0].n, 0);
      await assert.rejects(db.query(`select public.set_product_status($1, $2, 'archived')`, [productA, orgA]), /Owner or admin|membership/i);
      await assert.rejects(
        db.query(`select public.create_order($1, $2, $3, 'draft', $4::jsonb, 0, 0, 0, '', 'cross-key-01', false)`, [orgB, storeB, customerA, JSON.stringify([{ variant_id: createdVar, quantity: 1 }])]),
        /Customer not found|Variant not found/,
      );
    });

    // Archiving hides product from public storefront and separates archived count in merchant_plan_summary
    await asUser(db, 'authenticated', ownerA, async () => {
      await db.query(`select public.set_product_status($1, $2, 'archived')`, [productA, orgA]);
      const summary = (await db.query(`select public.merchant_plan_summary() as data`)).rows[0].data;
      assert.equal(summary.usage.products, 0);
      assert.equal(summary.usage.archived_products, 1);
      assert.equal(summary.usage.monthly_orders, 1);
      assert.ok(summary.usage.storage_mb > 0);
      assert.equal(summary.metering.storage, 'product_images_bytes');
      assert.equal(summary.metering.orders, 'utc_calendar_month');
    });
    await asUser(db, 'anon', null, async () => {
      assert.deepEqual((await db.query(`select public.get_published_store_products('botanica') as data`)).rows[0].data, []);
      assert.equal((await db.query(`select public.get_published_product_image_ref($1) as ref`, [imageId])).rows[0].ref, null);
    });

    // Platform admin plan assignments include archived_products, storage_mb, and monthly_orders
    await asUser(db, 'authenticated', superAdmin, async () => {
      const assignments = (await db.query(`select public.platform_list_plan_assignments() as data`)).rows.map((r) => r.data);
      const orgARow = assignments.find((row) => row.organization_id === orgA);
      assert.equal(orgARow.usage.products, 0);
      assert.equal(orgARow.usage.archived_products, 1);
      assert.equal(orgARow.usage.monthly_orders, 1);
      assert.ok(orgARow.usage.storage_mb > 0);
    });

    // Suspended org immediately hides published products & images
    await asUser(db, 'authenticated', ownerA, async () => {
      await db.query(`select public.set_product_status($1, $2, 'published')`, [productA, orgA]);
    });
    await db.query(`insert into public.organization_controls (organization_id, status, reason, updated_by) values ($1, 'suspended', 'Test', $2)`, [orgA, superAdmin]);
    await asUser(db, 'anon', null, async () => {
      assert.deepEqual((await db.query(`select public.get_published_store_products('botanica') as data`)).rows[0].data, []);
      assert.equal((await db.query(`select public.get_published_product_image_ref($1) as ref`, [imageId])).rows[0].ref, null);
    });
    await db.query(`delete from public.organization_controls where organization_id = $1`, [orgA]);

    // Enforce Starter plan limits on product creation & unarchive (custom 1-product test plan)
    const tinyPlanId = (await db.query(
      `insert into public.platform_plans (code, name, description, currency, monthly_price_minor, annual_price_minor, entitlements, active)
       values ('tiny-test', 'Tiny', 'Test', 'USD', 0, 0, '{"limits":{"organizations":1,"stores":1,"products":1,"staff":2,"storage_mb":1,"monthly_orders":1},"features":{"product_management":"available"}}'::jsonb, true)
       returning id`,
    )).rows[0].id;
    await db.query(`update public.platform_subscriptions set plan_id = $1 where organization_id = $2`, [tinyPlanId, orgA]);

    await asUser(db, 'authenticated', ownerA, async () => {
      // Blocked at 1/1 active products
      await assert.rejects(
        db.query(`select public.save_product(null, $1, $2, 'Blocked 2nd', '', '', null, 100, null, 'USD', 5, true)`, [orgA, storeA]),
        /Plan product limit reached/,
      );
      // Editing existing product is NEVER blocked at limit
      await db.query(`select public.save_product($1, $2, $3, 'Linen Tote Edited', 'linen-tote', 'Updated', 'TOTE-001', 4500, 5500, 'USD', 3, true)`, [productA, orgA, storeA]);
      // Archive lowers active count -> can create replacement -> unarchiving blocked at 1/1!
      await db.query(`select public.set_product_status($1, $2, 'archived')`, [productA, orgA]);
      await db.query(`select public.save_product(null, $1, $2, 'Replacement', '', '', null, 500, null, 'USD', 5, true)`, [orgA, storeA]);
      await assert.rejects(
        db.query(`select public.set_product_status($1, $2, 'draft')`, [productA, orgA]),
        /Plan product limit reached/,
      );
      // Monthly order limit already at 1/1 -> second order rejected
      await assert.rejects(
        db.query(`select public.create_order($1, $2, null, 'draft', $3::jsonb, 0, 0, 0, '', 'over-limit-order', false)`, [orgA, storeA, JSON.stringify([{ variant_id: createdVar, quantity: 1 }])]),
        /Plan monthly order limit reached/,
      );
    });
  } finally {
    await db.close();
  }
});
