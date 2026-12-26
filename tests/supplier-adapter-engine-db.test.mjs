import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { dataDir } from '@electric-sql/pglite-prepopulatedfs';

const id = (n) => `60000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ownerA = id(1); const ownerB = id(2); const staffA = id(3);
const one = (result, key = 'data') => result.rows[0]?.[key];

async function createDb() {
  const db = await PGlite.create({ loadDataDir: await dataDir() });
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin;
    create schema auth;
    create table auth.users(id uuid primary key,email varchar(255) unique not null,email_confirmed_at timestamptz,created_at timestamptz default now(),raw_user_meta_data jsonb not null default '{}');
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to anon,authenticated,service_role;
    create schema storage;
    create table storage.buckets(id text primary key,name text not null,public boolean not null default false,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text not null references storage.buckets(id),name text not null,unique(bucket_id,name));
    alter table storage.objects enable row level security; grant usage on schema storage to anon,authenticated,service_role; grant select,insert,delete on storage.objects to anon,authenticated;
  `);
  for (const file of readdirSync('supabase/migrations').filter((name) => name.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'));
  }
  await db.query(
    `insert into auth.users(id,email,email_confirmed_at) values($1,'owner-a@example.test',now()),($2,'owner-b@example.test',now()),($3,'staff-a@example.test',now())`,
    [ownerA, ownerB, staffA],
  );
  return db;
}

async function asUser(db, role, userId, fn) {
  await db.exec(`set role ${role}`);
  await db.query(`select set_config('request.jwt.claim.sub',$1,false)`, [userId ?? '']);
  await db.query(`select set_config('request.jwt.claim.role',$1,false)`, [role]);
  try { return await fn(); } finally {
    await db.exec('reset role');
    await db.query(`select set_config('request.jwt.claim.sub','',false)`);
    await db.query(`select set_config('request.jwt.claim.role','',false)`);
  }
}

test('supplier RPCs identify signed-in callers by auth.uid() (impersonation fails) and only submit paid orders', async (t) => {
  const db = await createDb();
  t.after(() => db.close());

  const orgA = await asUser(db, 'authenticated', ownerA, async () => one(await db.query(`select public.create_merchant_organization('Supplier Merchant A') as data`)));
  const orgB = await asUser(db, 'authenticated', ownerB, async () => one(await db.query(`select public.create_merchant_organization('Supplier Merchant B') as data`)));
  await db.query(`insert into public.organization_members(organization_id,user_id,role) values($1,$2,'staff')`, [orgA, staffA]);
  const storeId = one(await db.query(
    `insert into public.stores(organization_id,name,slug,created_by) values($1,'Supplier Store','supplier-store',$2) returning id as data`,
    [orgA, ownerA],
  ));

  const envelope = JSON.stringify({ version: 'v1', iv: 'iv', tag: 'tag', ciphertext: 'ciphertext' });
  // suppliedActor: undefined = omit the argument entirely; null = pass NULL explicitly.
  const saveConnection = (claimUser, role, suppliedActor, providerKey, organizationId = orgA) => asUser(db, role, claimUser, async () => {
    if (suppliedActor === undefined) {
      return one(await db.query(
        `select public.save_supplier_connection($1,$2,$3,'custom',$4,null,'test','TT','{}'::jsonb) as data`,
        [organizationId, providerKey, `Supplier ${providerKey}`, envelope],
      ));
    }
    return one(await db.query(
      `select public.save_supplier_connection($1,$2,$3,'custom',$4,null,'test','TT','{}'::jsonb,$5) as data`,
      [organizationId, providerKey, `Supplier ${providerKey}`, envelope, suppliedActor],
    ));
  });

  // Legitimate signed-in owner omitting the actor entirely: identified by auth.uid().
  const connectionId = await saveConnection(ownerA, 'authenticated', undefined, 'custom_api');
  assert.ok(connectionId);

  // Impersonation: staff member of orgA passes the owner's ID — never trusted.
  await assert.rejects(
    () => saveConnection(staffA, 'authenticated', ownerA, 'printful'),
    /does not match the authenticated user/,
  );
  // Impersonation: owner of another organization passes orgA owner's ID for orgA.
  await assert.rejects(
    () => saveConnection(ownerB, 'authenticated', ownerA, 'printful'),
    /does not match the authenticated user/,
  );
  // Staff member passing their OWN id still fails the owner/admin membership check.
  await assert.rejects(
    () => saveConnection(staffA, 'authenticated', staffA, 'printful'),
    /Only an owner or admin may manage supplier connections/,
  );
  // Owner passing someone else's ID is rejected as a mismatch, and nothing is written.
  await assert.rejects(
    () => saveConnection(ownerA, 'authenticated', ownerB, 'printify'),
    /does not match the authenticated user/,
  );
  const afterImpersonation = (await db.query(
    `select provider_key from public.supplier_connections where organization_id=$1 order by provider_key`, [orgA],
  )).rows.map((row) => row.provider_key);
  assert.deepEqual(afterImpersonation, ['custom_api']);

  // Owner passing their own ID (equals auth.uid()) still works.
  assert.ok(await saveConnection(ownerA, 'authenticated', ownerA, 'printify'));
  // Service role MAY pass an actor (validated against membership).
  assert.ok(await saveConnection(null, 'service_role', ownerA, 'cjdropshipping'));
  // Service role may NOT omit the actor for a member-authorized operation.
  await assert.rejects(
    () => saveConnection(null, 'service_role', undefined, 'aliexpress'),
    /Only an owner or admin may manage supplier connections/,
  );
  // Anonymous callers have no execute privilege at all.
  await assert.rejects(() => saveConnection(null, 'anon', ownerA, 'alibaba'), /permission denied/);

  // --- Orders -------------------------------------------------------------
  const insertOrder = async (orderNumber, idempotencyKey) => one(await db.query(
    `insert into public.orders(organization_id,store_id,order_number,status,currency,subtotal_minor,total_minor,idempotency_key,request_fingerprint)
     values($1,$2,$3,'confirmed','USD',1000,1000,$4,repeat('a',64)) returning id as data`,
    [orgA, storeId, orderNumber, idempotencyKey],
  ));
  const markPaid = async (orderId, reference) => {
    // Mirrors the verified-webhook transaction context the paid-state guard requires.
    await db.exec(`select set_config('vendora.payment_webhook_verified','on',false)`);
    await db.query(`select set_config('request.jwt.claim.role','service_role',false)`);
    try {
      await db.query(
        `update public.orders set payment_status='paid', payment_provider='stripe', payment_verified_at=now() where id=$1`, [orderId],
      );
    } finally {
      await db.exec(`select set_config('vendora.payment_webhook_verified','',false)`);
      await db.query(`select set_config('request.jwt.claim.role','',false)`);
    }
    await db.query(
      `insert into public.payment_transactions(organization_id,order_id,transaction_type,status,direction,amount_minor,currency,provider_code,provider_reference,idempotency_key,metadata)
       values($1,$2,'payment','succeeded','credit',1000,'USD','stripe',$3,$4,'{}'::jsonb)`,
      [orgA, orderId, reference, `pay-${reference}`],
    );
  };

  const unpaidOrder = await insertOrder('VND-900001', 'supplier-test-unpaid-1');
  const paidOrder1 = await insertOrder('VND-900002', 'supplier-test-paid-1');
  const paidOrder2 = await insertOrder('VND-900003', 'supplier-test-paid-2');
  const paidOrder3 = await insertOrder('VND-900004', 'supplier-test-paid-3');
  await markPaid(paidOrder1, 'pi_paid_1');
  await markPaid(paidOrder2, 'pi_paid_2');
  await markPaid(paidOrder3, 'pi_paid_3');

  const recordOrder = (claimUser, role, suppliedActor, orderId, externalId) => asUser(db, role, claimUser, async () => {
    const base = [connectionId, orgA, orderId, externalId, 'accepted', null, null, null, '[]', `vendora-order:${orderId}:supplier:${connectionId}`, '{}', null];
    if (suppliedActor === undefined) {
      return one(await db.query(
        `select public.record_supplier_order($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11::jsonb,$12::text) as data`, base,
      ));
    }
    return one(await db.query(
      `select public.record_supplier_order($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11::jsonb,$12::text,$13) as data`,
      [...base, suppliedActor],
    ));
  });

  // Unpaid orders can never be submitted to a supplier, even by the owner.
  await assert.rejects(
    () => recordOrder(ownerA, 'authenticated', undefined, unpaidOrder, 'EXT-UNPAID'),
    /Only verified, paid, non-cancelled orders can be submitted to a supplier/,
  );
  // Paid order submitted by the signed-in owner (actor omitted -> auth.uid()).
  assert.ok(await recordOrder(ownerA, 'authenticated', undefined, paidOrder1, 'EXT-PAID-1'));

  // Impersonation on order submission: staff passes the owner's ID.
  await assert.rejects(
    () => recordOrder(staffA, 'authenticated', ownerA, paidOrder2, 'EXT-PAID-2'),
    /does not match the authenticated user/,
  );
  // Staff passing their own ID fails the owner/admin check.
  await assert.rejects(
    () => recordOrder(staffA, 'authenticated', staffA, paidOrder2, 'EXT-PAID-2'),
    /Only an owner or admin may submit supplier orders/,
  );
  // Service role passing a validated owner actor succeeds (scheduled/internal path).
  assert.ok(await recordOrder(null, 'service_role', ownerA, paidOrder2, 'EXT-PAID-2'));
  // Service role omitting the actor for order submission is rejected.
  await assert.rejects(
    () => recordOrder(null, 'service_role', undefined, paidOrder3, 'EXT-PAID-3'),
    /Only an owner or admin may submit supplier orders/,
  );
  // Owner passing another user's ID is a mismatch; omitting works via auth.uid().
  await assert.rejects(
    () => recordOrder(ownerA, 'authenticated', ownerB, paidOrder3, 'EXT-PAID-3'),
    /does not match the authenticated user/,
  );
  assert.ok(await recordOrder(ownerA, 'authenticated', undefined, paidOrder3, 'EXT-PAID-3'));

  // --- System records: only the service role may omit the actor -----------
  const recordWebhook = (claimUser, role, suppliedActor, eventId) => asUser(db, role, claimUser, async () => {
    if (suppliedActor === undefined) {
      return one(await db.query(
        `select public.record_supplier_webhook_event($1,$2,$3,'order.shipped','{}'::jsonb,'received',null) as data`,
        [connectionId, orgA, eventId],
      ));
    }
    return one(await db.query(
      `select public.record_supplier_webhook_event($1,$2,$3,'order.shipped','{}'::jsonb,'received',null,$4) as data`,
      [connectionId, orgA, eventId, suppliedActor],
    ));
  });
  assert.ok(await recordWebhook(null, 'service_role', undefined, 'evt-service-1'));
  assert.ok(await recordWebhook(ownerA, 'authenticated', undefined, 'evt-owner-1'));
  await assert.rejects(
    () => recordWebhook(staffA, 'authenticated', ownerA, 'evt-staff-1'),
    /does not match the authenticated user/,
  );

  const logId = await asUser(db, 'service_role', null, async () => one(await db.query(
    `select public.record_supplier_operation_log($1,'webhook','info','system log without actor','{}'::jsonb) as data`, [connectionId],
  )));
  assert.ok(logId);

  // Final state: exactly the three legitimate paid submissions were recorded;
  // the other organization's memberships/connections are untouched.
  const orderRows = (await db.query(
    `select external_order_id from public.supplier_orders where organization_id=$1 order by external_order_id`, [orgA],
  )).rows.map((row) => row.external_order_id);
  assert.deepEqual(orderRows, ['EXT-PAID-1', 'EXT-PAID-2', 'EXT-PAID-3']);
  const orgBConnections = Number(one(await db.query(
    `select count(*)::int as data from public.supplier_connections where organization_id=$1`, [orgB],
  )));
  assert.equal(orgBConnections, 0);
});
