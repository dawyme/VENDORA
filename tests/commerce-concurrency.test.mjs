import { test } from 'node:test';
import assert from 'node:assert/strict';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('PostgreSQL 17 concurrency: atomic stock reservation, idempotency deduplication, and plan quota locking', { timeout: 120000 }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vendora-commerce-pg-'));
  const port = await freePort();
  const database = new EmbeddedPostgres({
    databaseDir: path.join(dir, 'data'),
    user: 'postgres',
    password: 'local-disposable-test',
    port,
    persistent: false,
    postgresFlags: ['-c', 'listen_addresses=127.0.0.1'],
    onLog: () => {},
    onError: () => {},
  });
  const clients = [];
  let started = false;
  const connect = async () => {
    const client = new pg.Client({
      host: '127.0.0.1',
      port,
      database: 'postgres',
      user: 'postgres',
      password: 'local-disposable-test',
      connectionTimeoutMillis: 5000,
    });
    clients.push(client);
    await client.connect();
    return client;
  };

  try {
    await database.initialise();
    await database.start();
    started = true;

    const admin = await connect();
    const s1 = await connect();
    const s2 = await connect();

    await admin.query(`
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
      create table storage.buckets (id text primary key, name text not null, public boolean not null default false, file_size_limit bigint, allowed_mime_types text[]);
      create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text not null references storage.buckets(id), name text not null, unique(bucket_id, name));
      alter table storage.objects enable row level security;
      grant usage on schema storage to anon, authenticated;
      grant select, insert, delete on storage.objects to anon, authenticated;
    `);

    const files = (await readdir('supabase/migrations')).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      await admin.query(await readFile(`supabase/migrations/${file}`, 'utf8'));
    }

    const owner = id(501);
    await admin.query(`insert into auth.users (id, email, email_confirmed_at) values ($1, 'race@example.test', now())`, [owner]);
    for (const client of [s1, s2]) {
      await client.query('set role authenticated');
      await client.query(`select set_config('request.jwt.claim.sub', $1, false)`, [owner]);
    }

    const orgId = (await s1.query(`select public.create_merchant_organization('Race Shop') as id`)).rows[0].id;
    const storeId = (await s1.query(
      `select public.save_store(null, $1, 'Race Store', 'race-store', 'Desc', null, '#183d2c', '#d4f277', 'botanical', '[{"type":"hero"}]'::jsonb, '', '') as id`,
      [orgId],
    )).rows[0].id;
    const productId = (await s1.query(
      `select public.save_product(null, $1, $2, 'Scarce Vase', '', '', 'VASE-1', 2500, null, 'USD', 2, true) as id`,
      [orgId, storeId],
    )).rows[0].id;
    const variantId = (await s1.query(`select id from public.product_variants where product_id = $1`, [productId])).rows[0].id;
    await s1.query(`select public.adjust_variant_inventory($1, $2, 5, 'restock', 'race-init-001', 'Initial 5')`, [orgId, variantId]);

    // 1. Two concurrent orders trying to reserve 4 units each from stock = 5 -> exactly ONE succeeds, NEVER negative stock
    const [r1, r2] = await Promise.allSettled([
      s1.query(`select public.create_order($1, $2, null, 'pending', $3::jsonb, 0, 0, 0, '', 'race-stock-1', true) as data`, [orgId, storeId, JSON.stringify([{ variant_id: variantId, quantity: 4 }])]),
      s2.query(`select public.create_order($1, $2, null, 'pending', $3::jsonb, 0, 0, 0, '', 'race-stock-2', true) as data`, [orgId, storeId, JSON.stringify([{ variant_id: variantId, quantity: 4 }])]),
    ]);
    assert.equal([r1, r2].filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal([r1, r2].filter((r) => r.status === 'rejected' && /Insufficient stock/.test(String(r.reason))).length, 1);
    assert.equal((await admin.query(`select stock_quantity from public.product_variants where id = $1`, [variantId])).rows[0].stock_quantity, 1);

    // 2. Two concurrent manual deductions of 1 unit from stock = 1 -> exactly ONE succeeds
    const [a1, a2] = await Promise.allSettled([
      s1.query(`select public.adjust_variant_inventory($1, $2, -1, 'damage_loss', 'race-dmg-001', 'Drop 1')`, [orgId, variantId]),
      s2.query(`select public.adjust_variant_inventory($1, $2, -1, 'damage_loss', 'race-dmg-002', 'Drop 2')`, [orgId, variantId]),
    ]);
    assert.equal([a1, a2].filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal([a1, a2].filter((r) => r.status === 'rejected' && /Insufficient stock/.test(String(r.reason))).length, 1);
    assert.equal((await admin.query(`select stock_quantity from public.product_variants where id = $1`, [variantId])).rows[0].stock_quantity, 0);

    // 3. Concurrent duplicate idempotency key -> exactly ONE order created
    const [i1, i2] = await Promise.all([
      s1.query(`select public.create_order($1, $2, null, 'draft', $3::jsonb, 0, 0, 0, '', 'shared-idem-key', false) as data`, [orgId, storeId, JSON.stringify([{ variant_id: variantId, quantity: 1 }])]),
      s2.query(`select public.create_order($1, $2, null, 'draft', $3::jsonb, 0, 0, 0, '', 'shared-idem-key', false) as data`, [orgId, storeId, JSON.stringify([{ variant_id: variantId, quantity: 1 }])]),
    ]);
    assert.equal(i1.rows[0].data.order_id, i2.rows[0].data.order_id);
    assert.equal((await admin.query(`select count(*)::int as n from public.orders where organization_id = $1 and idempotency_key = 'shared-idem-key'`, [orgId])).rows[0].n, 1);

    // 4. Concurrent product-limit race (limit = 2, currently 1) -> exactly ONE insert succeeds
    const racePlanId = (await admin.query(
      `insert into public.platform_plans (code, name, description, currency, monthly_price_minor, annual_price_minor, entitlements, active)
       values ('race-limit', 'Race Limit', 'Test', 'USD', 0, 0, '{"limits":{"organizations":1,"stores":1,"products":2,"staff":2,"storage_mb":10,"monthly_orders":3},"features":{"product_management":"available","orders":"available","inventory_management":"available"}}'::jsonb, true)
       returning id`,
    )).rows[0].id;
    await admin.query(`update public.platform_subscriptions set plan_id = $1 where organization_id = $2`, [racePlanId, orgId]);

    const [p1, p2] = await Promise.allSettled([
      s1.query(`select public.save_product(null, $1, $2, 'Race Item 1', '', '', null, 100, null, 'USD', 5, true)`, [orgId, storeId]),
      s2.query(`select public.save_product(null, $1, $2, 'Race Item 2', '', '', null, 100, null, 'USD', 5, true)`, [orgId, storeId]),
    ]);
    assert.equal([p1, p2].filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal([p1, p2].filter((r) => r.status === 'rejected' && /Plan product limit reached/.test(String(r.reason))).length, 1);
    assert.equal((await admin.query(`select count(*)::int as n from public.merchant_products where organization_id = $1 and status <> 'archived'`, [orgId])).rows[0].n, 2);

    // 5. Concurrent monthly order limit race (limit = 3, currently 2) -> exactly ONE insert succeeds
    const [o1, o2] = await Promise.allSettled([
      s1.query(`select public.create_order($1, $2, null, 'draft', $3::jsonb, 0, 0, 0, '', 'race-order-limit-1', false)`, [orgId, storeId, JSON.stringify([{ variant_id: variantId, quantity: 1 }])]),
      s2.query(`select public.create_order($1, $2, null, 'draft', $3::jsonb, 0, 0, 0, '', 'race-order-limit-2', false)`, [orgId, storeId, JSON.stringify([{ variant_id: variantId, quantity: 1 }])]),
    ]);
    assert.equal([o1, o2].filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal([o1, o2].filter((r) => r.status === 'rejected' && /Plan monthly order limit reached/.test(String(r.reason))).length, 1);
    assert.equal((await admin.query(`select count(*)::int as n from public.orders where organization_id = $1`, [orgId])).rows[0].n, 3);
  } finally {
    await Promise.allSettled(clients.map((c) => c.end()));
    if (started) await database.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
