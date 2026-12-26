import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { dataDir } from '@electric-sql/pglite-prepopulatedfs';

const id = (n) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ownerA = id(1); const ownerB = id(2); const adminA = id(3); const staffA = id(4); const invitee = id(5);
const orgA = id(11); const orgB = id(12); const storeA = id(13); const storeB = id(14);
const productA = id(15); const productA2 = id(16); const productB = id(17);
const variantA = id(18); const variantA2 = id(19); const variantB = id(20);
const optionA = id(21); const valueA = id(22); const methodA = id(23); const methodB = id(24);
const address = { line1: '12 Garden Lane', city: 'Port of Spain', region: 'Port of Spain', postal_code: '100101', country: 'TT' };
const data = (value) => typeof value === 'string' && /^[\[{]/.test(value) ? JSON.parse(value) : value;
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
let sequence = 100;

async function createDb({ migrationsThrough = null } = {}) {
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
    alter table storage.objects enable row level security;
    grant usage on schema storage to anon,authenticated,service_role;
    grant select,insert,delete on storage.objects to anon,authenticated;
  `);
  for (const file of readdirSync('supabase/migrations').filter((name) => name.endsWith('.sql')).sort()) {
    if (migrationsThrough && file > migrationsThrough) continue;
    await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'));
  }
  await db.query(`insert into auth.users(id,email,email_confirmed_at) values
    ($1,'workflow-owner-a@example.test',now()),($2,'workflow-owner-b@example.test',now()),
    ($3,'workflow-admin-a@example.test',now()),($4,'workflow-staff-a@example.test',now()),
    ($5,'workflow-invitee@example.test',now())`, [ownerA, ownerB, adminA, staffA, invitee]);
  await db.query(`insert into public.organizations(id,name) values ($1,'Workflow A'),($2,'Workflow B')`, [orgA, orgB]);
  await db.query(`insert into public.organization_members(organization_id,user_id,role) values
    ($1,$2,'owner'),($1,$3,'admin'),($1,$4,'staff'),($5,$6,'owner')`, [orgA, ownerA, adminA, staffA, orgB, ownerB]);
  await db.query(`insert into public.stores(id,organization_id,name,slug,description,created_by,status,published_at) values
    ($1,$2,'Workflow Shop','workflow-shop','Workflow fixture',$5,'published',now()),
    ($3,$4,'Other Workflow Shop','other-workflow-shop','Other fixture',$6,'published',now())`, [storeA, orgA, storeB, orgB, ownerA, ownerB]);
  await db.query(`insert into public.merchant_products(id,organization_id,store_id,name,slug,description,sku,price_minor,currency,status,active,published_at) values
    ($1,$2,$3,'Linen Tote','linen-tote','A tote','A-TOTE',10000,'USD','published',true,now()),
    ($4,$2,$3,'Linen Cap','linen-cap','A cap','A-CAP',2000,'USD','published',true,now()),
    ($5,$6,$7,'Other Tote','other-tote','Other','B-TOTE',5000,'USD','published',true,now())`, [productA, orgA, storeA, productA2, productB, orgB, storeB]);
  await db.query(`insert into public.product_variants(id,organization_id,product_id,title,sku,price_minor,currency,stock_quantity,is_default,status,position) values
    ($1,$2,$3,'Natural','A-TOTE-N',10000,'USD',20,true,'active',0),
    ($4,$2,$5,'Natural','A-CAP-N',2000,'USD',10,true,'active',0),
    ($6,$7,$8,'Other','B-TOTE-N',5000,'USD',5,true,'active',0)`, [variantA, orgA, productA, variantA2, productA2, variantB, orgB, productB]);
  await db.query(`insert into public.product_options(id,organization_id,product_id,name,position) values ($1,$2,$3,'Colour',0)`, [optionA, orgA, productA]);
  await db.query(`insert into public.product_option_values(id,organization_id,product_id,option_id,value,position) values ($1,$2,$3,$4,'Natural',0)`, [valueA, orgA, productA, optionA]);
  await db.query(`insert into public.product_variant_option_values(organization_id,product_id,variant_id,option_id,option_value_id) values ($1,$2,$3,$4,$5)`, [orgA, productA, variantA, optionA, valueA]);
  await db.query(`insert into public.shipping_methods(id,organization_id,store_id,code,name,rate_minor,currency,estimated_days_min,estimated_days_max,active,position) values
    ($1,$2,$3,'standard','Standard',500,'USD',2,7,true,0),($4,$5,$6,'standard','Standard',500,'USD',2,7,true,0)`, [methodA, orgA, storeA, methodB, orgB, storeB]);
  return { db };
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

async function rpc(db, role, userId, sql, params = []) {
  return asUser(db, role, userId, async () => {
    const result = await db.query(sql, params);
    return data(result.rows[0]?.data);
  });
}

async function makeCheckout(db, email = 'buyer@example.test') {
  const orderId = id(sequence++); const checkoutId = id(sequence++);
  const orderNumber = `VND-${String(sequence).padStart(6, '0')}`;
  const token = randomBytes(32).toString('hex');
  const fingerprint = sha256(orderId);
  await db.query(`insert into public.orders(id,organization_id,store_id,order_number,status,payment_status,payment_provider,payment_verified_at,currency,subtotal_minor,tax_minor,shipping_minor,discount_minor,total_minor,item_count,idempotency_key,request_fingerprint) values
    ($1,$2,$3,$4,'pending','unpaid','none',null,'USD',10000,0,500,0,10500,1,$5,$6)`, [orderId, orgA, storeA, orderNumber, `order-${orderId}`, fingerprint]);
  await db.query(`insert into public.order_items(organization_id,order_id,product_id,variant_id,product_name_snapshot,variant_title_snapshot,sku_snapshot,unit_price_minor,quantity,line_total_minor) values
    ($1,$2,$3,$4,'Linen Tote','Natural','A-TOTE-N',10000,1,10000)`, [orgA, orderId, productA, variantA]);
  await db.query(`insert into public.checkout_sessions(id,organization_id,store_id,order_id,public_token_hash,buyer_email,buyer_name,shipping_address_snapshot,shipping_method_code,shipping_amount_minor,currency,total_minor,status,provider_code,idempotency_key,request_fingerprint,expires_at,customer_country) values
    ($1,$2,$3,$4,$5,$9,'Jordan Buyer',$6::jsonb,'standard',500,'USD',10500,'created','sandbox',$7,$8,now()+interval '1 hour','TT')`, [checkoutId, orgA, storeA, orderId, sha256(token), JSON.stringify(address), `checkout-${orderId}`, fingerprint, email]);
  return { orderId, checkoutId, token };
}

function savePromotionParams(organization, store, code, kind = 'percentage') {
  const now = Date.now();
  return [null, organization, store, code, `${code} offer`, false, kind,
    kind === 'percentage' ? 1000 : null, kind === 'fixed' ? 500 : null, 'USD',
    new Date(now - 3600000).toISOString(), new Date(now + 3600000).toISOString(), null, null, 'active', '{}'];
}

async function createPromotion(db, code, usageLimit = 1, perCustomerLimit = null) {
  const params = savePromotionParams(orgA, storeA, code);
  params[12] = usageLimit;
  params[13] = perCustomerLimit;
  return rpc(db, 'authenticated', ownerA, `select public.save_promotion($1::uuid,$2::uuid,$3::uuid,$4,$5,$6::bool,$7,$8::int,$9::bigint,$10,$11,$12,$13::int,$14::int,$15,$16::jsonb) as data`, params);
}

const applyPromotion = (db, token, code) => rpc(db, 'anon', null, `select public.apply_promotion_to_checkout($1,$2) as data`, [token, code]);

async function countedRedemption(db, orderId) {
  const rows = await rpc(db, 'authenticated', ownerA, `select public.merchant_list_promotion_redemptions($1) as data`, [orgA]);
  return rows.find((row) => row.order_id === orderId)?.counted;
}

async function markCheckoutPaid(db, orderId) {
  await db.query(`select set_config('request.jwt.claim.role','service_role',false), set_config('vendora.payment_webhook_verified','on',false)`);
  try {
    await db.query(`update public.orders set status='confirmed',payment_status='paid',payment_provider='sandbox',payment_verified_at=now() where id=$1`, [orderId]);
    await db.query(`update public.checkout_sessions set status='paid' where order_id=$1`, [orderId]);
  } finally {
    await db.query(`select set_config('request.jwt.claim.role','',false), set_config('vendora.payment_webhook_verified','',false)`);
  }
}

test('store content supports rules, navigation, public projections and tenant isolation', { timeout: 180000 }, async (t) => {
  const { db } = await createDb(); t.after(() => db.close());
  const collection = await rpc(db, 'authenticated', ownerA, `select public.save_collection($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8::jsonb,$9,$10::int) as data`, [null, orgA, storeA, 'Manual edit', 'manual-edit', 'A real edit', 'manual', '{}', 'published', 0]);
  await rpc(db, 'authenticated', ownerA, `select public.save_collection_products($1::uuid,$2::uuid,$3::uuid[],$4::int[])`, [collection, orgA, [productA, productA2], [4, 1]]);
  await assert.rejects(rpc(db, 'authenticated', ownerA, `select public.save_collection_products($1::uuid,$2::uuid,$3::uuid[],$4::int[])`, [collection, orgA, [productA, productA], [0, 1]]));
  const assigned = await rpc(db, 'authenticated', ownerA, `select public.get_collection_products($1::uuid,$2::uuid) as data`, [collection, orgA]);
  assert.deepEqual(assigned.map((entry) => entry.id), [productA2, productA]);
  await assert.rejects(rpc(db, 'authenticated', ownerB, `select public.save_collection($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8::jsonb,$9,$10::int)`, [null, orgA, storeA, 'Intrusion', 'intrusion', '', 'manual', '{}', 'draft', 0]), /permission required/);
  const automated = await rpc(db, 'authenticated', ownerA, `select public.save_collection($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8::jsonb,$9,$10::int) as data`, [null, orgA, storeA, 'A collection', 'a-collection', '', 'automated', JSON.stringify({ product_status: 'published', sku_prefix: 'A-' }), 'published', 1]);
  assert.equal((await rpc(db, 'authenticated', ownerA, `select public.get_collection_products($1::uuid,$2::uuid) as data`, [automated, orgA])).length, 2);
  const page = await rpc(db, 'authenticated', ownerA, `select public.save_storefront_page($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9) as data`, [null, orgA, storeA, 'our-story', 'Our story', 'A real story', 'Story SEO', 'Story description', 'published']);
  const publicPage = await rpc(db, 'anon', null, `select public.get_published_storefront_page($1,$2) as data`, ['workflow-shop', 'our-story']);
  assert.equal(publicPage.title, 'Our story');
  const menu = await rpc(db, 'authenticated', ownerA, `select public.save_navigation_menu($1::uuid,$2::uuid,$3::uuid,$4,$5,$6::bool,$7) as data`, [null, orgA, storeA, 'main-menu', 'Main menu', true, 'published']);
  const root = await rpc(db, 'authenticated', ownerA, `select public.save_navigation_link($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,$6,$7::int,$8) as data`, [null, menu, orgA, null, 'Story', '/s/workflow-shop/pages/our-story', 0, 'published']);
  const child = await rpc(db, 'authenticated', ownerA, `select public.save_navigation_link($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,$6,$7::int,$8) as data`, [null, menu, orgA, root, 'Collection', '/s/workflow-shop/collections/manual-edit', 1, 'published']);
  await assert.rejects(rpc(db, 'authenticated', ownerA, `select public.save_navigation_link($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,$6,$7::int,$8)`, [root, menu, orgA, child, 'Story', '/story', 0, 'published']), /descendant/);
  assert.equal((await rpc(db, 'anon', null, `select public.get_published_navigation($1) as data`, ['workflow-shop'])).length, 2);
  const publicProducts = await rpc(db, 'anon', null, `select public.get_published_collection_products($1,$2) as data`, ['workflow-shop', 'manual-edit']);
  assert.deepEqual(publicProducts.map((entry) => entry.slug), ['linen-cap', 'linen-tote']);
  assert.equal(publicProducts[0].organization_id, undefined);
  const storeProjection = await rpc(db, 'anon', null, `select public.get_published_store($1) as data`, ['workflow-shop']);
  assert.equal(storeProjection.navigation.length, 2);
  await rpc(db, 'authenticated', ownerA, `select public.delete_storefront_page($1::uuid,$2::uuid)`, [page, orgA]);
  await assert.rejects(rpc(db, 'authenticated', ownerA, `select public.delete_storefront_page($1::uuid,$2::uuid)`, [page, orgA]), /not found/);
});

test('business settings, invitations, expenses and integrations enforce roles and tenant boundaries', { timeout: 180000 }, async (t) => {
  const { db } = await createDb(); t.after(() => db.close());
  const settings = [orgA, 'Workflow A', 'Workflow Legal', 'support@example.test', '+1 868 555 0100', JSON.stringify(address), 'TT', 'USD', 'UTC', 'TAX-1', 1000, true, true, false, 'https://example.test/terms'];
  await rpc(db, 'authenticated', ownerA, `select public.save_organization_settings($1::uuid,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11::int,$12::bool,$13::bool,$14::bool,$15)`, settings);
  assert.equal((await db.query('select legal_name,default_tax_rate_bps from public.organization_settings where organization_id=$1', [orgA])).rows[0].legal_name, 'Workflow Legal');
  const updateSettings = (changes) => {
    const next = [...settings];
    for (const [index, value] of Object.entries(changes)) next[Number(index)] = value;
    return rpc(db, 'authenticated', ownerA, `select public.save_organization_settings($1::uuid,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11::int,$12::bool,$13::bool,$14::bool,$15)`, next);
  };
  await rpc(db, 'authenticated', ownerA, `select public.save_payment_provider_config($1::uuid,$2,$3,$4::bool,$5,$6::text[])`, [orgA, 'sandbox', 'test', true, 'Sandbox simulator', ['USD']]);
  const businessCheckoutArgs = (key, phone = '', notes = '') => [
    'workflow-shop', JSON.stringify([{ variant_id: variantA, quantity: 1 }]), `${key}@example.test`, 'Business Buyer',
    JSON.stringify(address), 'standard', 'sandbox', `checkout-${key}`, null, null, 'TT', '', phone, notes,
  ];
  const businessCheckoutRpc = (key, phone = '', notes = '') => rpc(db, 'anon', null,
    `select public.create_checkout_session_with_business($1,$2::jsonb,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$12,$13,$14) as data`,
    businessCheckoutArgs(key, phone, notes));
  await updateSettings({ 11: false });
  await assert.rejects(businessCheckoutRpc('guest-disabled'), /Guest checkout is disabled/);
  await updateSettings({ 11: true, 13: true });
  await assert.rejects(businessCheckoutRpc('phone-required'), /phone number is required/);
  await updateSettings({ 12: false });
  await assert.rejects(businessCheckoutRpc('notes-disabled', '+1 868 555 0101', 'Leave at reception'), /Order notes are disabled/);
  await updateSettings({ 12: true });
  const businessCheckout = await businessCheckoutRpc('business-valid', '+1 868 555 0101', 'Leave at reception');
  assert.equal(businessCheckout.total_minor, 11500);
  const businessOrder = (await db.query('select tax_minor,total_minor from public.orders where id=$1', [businessCheckout.order_id])).rows[0];
  assert.deepEqual(businessOrder, { tax_minor: 1000, total_minor: 11500 });
  const businessSnapshot = (await db.query('select phone_snapshot,notes_snapshot from public.order_customer_snapshots where order_id=$1', [businessCheckout.order_id])).rows[0];
  assert.deepEqual(businessSnapshot, { phone_snapshot: '+1 868 555 0101', notes_snapshot: 'Leave at reception' });
  await assert.rejects(rpc(db, 'anon', null, `select public.apply_checkout_wallet_context('{}'::jsonb,'workflow-shop','sandbox')`), /permission denied/);
  await assert.rejects(rpc(db, 'anon', null, `select public.create_checkout_session_with_customer($1,$2::jsonb,$3,$4,$5::jsonb,$6,$7,$8,$9,$10)`, businessCheckoutArgs('internal-direct').slice(0, 10)), /permission denied/);
  await assert.rejects(rpc(db, 'authenticated', staffA, `select public.save_organization_settings($1::uuid,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11::int,$12::bool,$13::bool,$14::bool,$15)`, [orgA, 'Nope', '', '', '', '{}', 'TT', 'USD', 'UTC', '', 0, true, true, false, '']), /permission required/);
  const invitation = await rpc(db, 'authenticated', ownerB, `select public.create_team_invitation($1::uuid,$2,$3,$4) as data`, [orgB, 'workflow-invitee@example.test', 'staff', null]);
  assert.match(invitation.token, /^[0-9a-f]{64}$/);
  await rpc(db, 'authenticated', invitee, `select public.accept_team_invitation($1)`, [invitation.token]);
  assert.equal((await db.query('select role from public.organization_members where organization_id=$1 and user_id=$2', [orgB, invitee])).rows[0].role, 'staff');
  await assert.rejects(rpc(db, 'authenticated', staffA, `select public.merchant_list_team($1::uuid)` , [orgA]), /permission required/);
  await assert.rejects(rpc(db, 'authenticated', ownerA, `select public.update_team_member_role($1::uuid,$2::uuid,$3)`, [orgA, ownerA, 'staff']), /last workspace owner/);
  await assert.rejects(rpc(db, 'authenticated', adminA, `select public.update_team_member_role($1::uuid,$2::uuid,$3)`, [orgA, ownerA, 'staff']), /owner/);
  const expense = await rpc(db, 'authenticated', ownerA, `select public.save_merchant_expense($1::uuid,$2::uuid,$3,$4,$5::bigint,$6,$7,$8,$9) as data`, [null, orgA, 'software', 'Design tool', 4900, 'USD', '2026-12-01', 'https://example.test/receipt', 'Monthly']);
  await rpc(db, 'authenticated', ownerA, `select public.set_merchant_expense_status($1::uuid,$2::uuid,$3)`, [expense, orgA, 'approved']);
  assert.equal((await asUser(db, 'authenticated', staffA, () => db.query('select * from public.merchant_expenses'))).rows.length, 0);
  const integration = await rpc(db, 'service_role', null, `select public.save_merchant_integration($1::uuid,$2::uuid,$3,$4,$5,$6,$7::jsonb,$8::bool,$9::jsonb,$10,$11::uuid) as data`, [orgA, null, 'custom_webhook', 'Orders receiver', 'webhook', 'https://example.test/hook', '{}', true, JSON.stringify({ ciphertext: 'encrypted-test' }), 'Configured', ownerA]);
  const integrations = await rpc(db, 'authenticated', staffA, `select public.merchant_list_integrations($1::uuid) as data`, [orgA]);
  assert.equal(integrations.integrations[0].id, integration);
  assert.equal(integrations.integrations[0].credentials_encrypted, undefined);
  await rpc(db, 'service_role', null, `select public.record_merchant_integration_test($1::uuid,$2::uuid,true,200,'unauthenticated reachability test')`, [integration, ownerA]);
  assert.equal((await db.query('select status from public.merchant_integrations where id=$1', [integration])).rows[0].status, 'pending');
  await assert.rejects(asUser(db, 'authenticated', staffA, () => db.query('select * from public.merchant_integrations')), /permission denied/);
  await assert.rejects(rpc(db, 'service_role', null, `select public.delete_merchant_integration($1::uuid,$2::uuid)`, [integration, ownerB]), /access denied/);
});

test('promotions recalculate totals, retain history and expose safe analytics', { timeout: 180000 }, async (t) => {
  const { db } = await createDb(); t.after(() => db.close());
  const promotion = await rpc(db, 'authenticated', ownerA, `select public.save_promotion($1::uuid,$2::uuid,$3::uuid,$4,$5,$6::bool,$7,$8::int,$9::bigint,$10,$11,$12,$13::int,$14::int,$15,$16::jsonb) as data`, savePromotionParams(orgA, storeA, 'SAVE10'));
  const checkout = await makeCheckout(db);
  assert.equal((await db.query(`select count(*)::int as count from public.store_analytics_events where organization_id=$1 and event_type='checkout_started'`, [orgA])).rows[0].count, 1);
  const startedEvent = (await db.query(`select session_hash from public.store_analytics_events where organization_id=$1 and event_type='checkout_started'`, [orgA])).rows[0];
  assert.equal(startedEvent.session_hash.length, 64);
  await assert.rejects(rpc(db, 'anon', null, `select public.record_store_analytics_event($1,$2,$3,$4)`, ['workflow-shop', 'checkout_started', 'forged-checkout', null]), /verified server workflow/);
  await assert.rejects(rpc(db, 'anon', null, `select public.record_store_analytics_event($1,$2,$3,$4)`, ['workflow-shop', 'order_completed', 'forged-order', null]), /verified server workflow/);
  const applied = await rpc(db, 'anon', null, `select public.apply_promotion_to_checkout($1,$2) as data`, [checkout.token, 'SAVE10']);
  assert.equal(applied.promotion_applied, true); assert.equal(applied.discount_minor, 1000); assert.equal(applied.total_minor, 9500);
  const replay = await rpc(db, 'anon', null, `select public.apply_promotion_to_checkout($1,$2) as data`, [checkout.token, 'SAVE10']);
  assert.equal(replay.replayed, true);
  assert.equal((await db.query('select count(*)::int as count from public.promotion_redemptions where promotion_id=$1', [promotion])).rows[0].count, 1);
  const redemption = (await db.query('select order_id from public.promotion_redemptions where promotion_id=$1', [promotion])).rows[0];
  assert.equal(redemption.order_id, checkout.orderId);
  const projection = await rpc(db, 'anon', null, `select public.get_checkout_session($1) as data`, [checkout.token]);
  assert.equal(projection.promotion_code, 'SAVE10'); assert.equal(projection.discount_minor, 1000); assert.equal(projection.total_minor, 9500);
  await assert.rejects(rpc(db, 'authenticated', ownerB, `select public.merchant_list_promotion_redemptions($1) as data`, [orgA]), /Organization access denied/);
  const otherPromotion = await rpc(db, 'authenticated', ownerB, `select public.save_promotion($1::uuid,$2::uuid,$3::uuid,$4,$5,$6::bool,$7,$8::int,$9::bigint,$10,$11,$12,$13::int,$14::int,$15,$16::jsonb) as data`, savePromotionParams(orgB, storeB, 'OTHER', 'fixed'));
  assert.ok(otherPromotion);
  const otherCheckout = await makeCheckout(db);
  await assert.rejects(rpc(db, 'anon', null, `select public.apply_promotion_to_checkout($1,$2)`, [otherCheckout.token, 'OTHER']), /not valid for this store/);
  assert.equal(await rpc(db, 'anon', null, `select public.record_store_analytics_event($1,$2,$3,$4) as data`, ['workflow-shop', 'page_view', 'workflow-session-123', null]), true);
  const from = new Date(Date.now() - 3600000).toISOString(); const to = new Date(Date.now() + 3600000).toISOString();
  const analytics = await rpc(db, 'authenticated', ownerA, `select public.merchant_list_analytics_events($1::uuid,$2,$3) as data`, [orgA, from, to]);
  assert.ok(analytics.some((entry) => entry.event_type === 'page_view'));
  assert.equal(analytics[0].email, undefined); assert.equal(analytics[0].session_hash, undefined);
  await assert.rejects(rpc(db, 'anon', null, `select public.merchant_list_analytics_events($1::uuid,$2,$3)`, [orgA, from, to]), /permission denied/);
  await assert.rejects(rpc(db, 'authenticated', ownerB, `select public.merchant_list_analytics_events($1::uuid,$2,$3)`, [orgA, from, to]), /Organization access denied/);
  await assert.rejects(asUser(db, 'authenticated', ownerA, () => db.query('select * from public.store_analytics_events')), /permission denied/);
  await db.query(`select set_config('request.jwt.claim.role','service_role',false), set_config('vendora.payment_webhook_verified','on',false)`);
  await db.query(`update public.orders set payment_status='paid',payment_provider='sandbox',payment_verified_at=now() where id=$1`, [checkout.orderId]);
  await db.query(`update public.orders set payment_status='paid',payment_verified_at=now() where id=$1`, [checkout.orderId]);
  assert.equal((await db.query(`select count(*)::int as count from public.store_analytics_events where organization_id=$1 and event_type='order_completed'`, [orgA])).rows[0].count, 1);
});

test('product duplication, safe deletion and shipping zones preserve catalog and tenant rules', { timeout: 180000 }, async (t) => {
  const { db } = await createDb(); t.after(() => db.close());
  const duplicate = await rpc(db, 'authenticated', ownerA, `select public.duplicate_product($1::uuid,$2::uuid) as data`, [productA, orgA]);
  const duplicated = (await db.query('select p.status,p.active,v.stock_quantity from public.merchant_products p join public.product_variants v on v.product_id=p.id where p.id=$1', [duplicate])).rows[0];
  assert.equal(duplicated.status, 'draft'); assert.equal(duplicated.active, false); assert.equal(duplicated.stock_quantity, 0);
  assert.equal((await db.query('select count(*)::int as count from public.product_variant_option_values where product_id=$1', [duplicate])).rows[0].count, 1);
  await rpc(db, 'authenticated', ownerA, `select public.delete_product($1::uuid,$2::uuid)`, [duplicate, orgA]);
  assert.equal((await db.query('select count(*)::int as count from public.merchant_products where id=$1', [duplicate])).rows[0].count, 0);
  await makeCheckout(db);
  await assert.rejects(rpc(db, 'authenticated', ownerA, `select public.delete_product($1::uuid,$2::uuid)`, [productA, orgA]), /order history/);
  const zone = await rpc(db, 'authenticated', ownerA, `select public.save_shipping_zone($1::uuid,$2::uuid,$3::uuid,$4,$5::text[],$6::jsonb,$7,$8::int) as data`, [null, orgA, storeA, 'Island', ['TT'], JSON.stringify([{ match: 'prefix', postal_code: '100' }]), 'active', 0]);
  await rpc(db, 'authenticated', ownerA, `select public.save_shipping_zone_method($1::uuid,$2::uuid,$3::uuid)`, [zone, methodA, orgA]);
  await rpc(db, 'authenticated', ownerA, `select public.save_payment_provider_config($1::uuid,$2,$3,$4::bool,$5,$6::text[])`, [orgA, 'sandbox', 'test', true, 'Sandbox simulator', ['USD']]);
  const publicCheckout = (key, deliveryAddress) => rpc(db, 'anon', null,
    `select public.create_checkout_session_with_promotion($1,$2::jsonb,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$12) as data`,
    ['workflow-shop', JSON.stringify([{ variant_id: variantA, quantity: 1 }]), `${key}@example.test`, 'Zone Buyer', JSON.stringify(deliveryAddress), 'standard', 'sandbox', `checkout-${key}`, null, null, deliveryAddress.country, '']);
  const legacyCheckout = (key, deliveryAddress) => rpc(db, 'anon', null,
    `select public.create_checkout_session($1,$2::jsonb,$3,$4,$5::jsonb,$6,$7,$8) as data`,
    ['workflow-shop', JSON.stringify([{ variant_id: variantA, quantity: 1 }]), `${key}@example.test`, 'Zone Buyer', JSON.stringify(deliveryAddress), 'standard', 'sandbox', `checkout-${key}`]);
  const walletCheckout = (key, deliveryAddress) => rpc(db, 'anon', null,
    `select public.create_checkout_session_with_wallet($1,$2::jsonb,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11) as data`,
    ['workflow-shop', JSON.stringify([{ variant_id: variantA, quantity: 1 }]), `${key}@example.test`, 'Zone Buyer', JSON.stringify(deliveryAddress), 'standard', 'sandbox', `checkout-${key}`, null, null, deliveryAddress.country]);
  await assert.rejects(legacyCheckout('legacy-wrong-postal', { ...address, postal_code: '999' }), /selected shipping method/);
  await assert.rejects(walletCheckout('wallet-wrong-postal', { ...address, postal_code: '999' }), /selected shipping method/);
  assert.equal((await db.query('select count(*)::int as count from public.orders where idempotency_key in ($1,$2)', ['checkout-legacy-wrong-postal', 'checkout-wallet-wrong-postal'])).rows[0].count, 0);
  const allowed = await publicCheckout('zone-allowed', address);
  assert.match(allowed.checkout_token, /^[0-9a-f]{64}$/);
  await assert.rejects(publicCheckout('zone-wrong-postal', { ...address, postal_code: '999' }), /selected shipping method/);
  await assert.rejects(publicCheckout('zone-wrong-country', { ...address, country: 'US' }), /selected shipping method/);
  await assert.rejects(rpc(db, 'authenticated', ownerB, `select public.save_shipping_zone($1::uuid,$2::uuid,$3::uuid,$4,$5::text[],$6::jsonb,$7,$8::int)`, [null, orgA, storeA, 'Intrusion', ['TT'], '[]', 'active', 0]), /permission required/);
  await rpc(db, 'authenticated', ownerA, `select public.delete_shipping_zone_method($1::uuid,$2::uuid,$3::uuid)`, [zone, methodA, orgA]);
  await rpc(db, 'authenticated', ownerA, `select public.delete_shipping_zone($1::uuid,$2::uuid)`, [zone, orgA]);
});

test('checkout keeps flat-rate delivery when no shipping zone is active', { timeout: 180000 }, async (t) => {
  const { db } = await createDb(); t.after(() => db.close());
  await rpc(db, 'authenticated', ownerA, `select public.save_payment_provider_config($1::uuid,$2,$3,$4::bool,$5,$6::text[])`, [orgA, 'sandbox', 'test', true, 'Sandbox simulator', ['USD']]);
  const zone = await rpc(db, 'authenticated', ownerA, `select public.save_shipping_zone($1::uuid,$2::uuid,$3::uuid,$4,$5::text[],$6::jsonb,$7,$8::int) as data`, [null, orgA, storeA, 'Island', ['TT'], JSON.stringify([{ match: 'prefix', postal_code: '100' }]), 'active', 0]);
  await rpc(db, 'authenticated', ownerA, `select public.save_shipping_zone_method($1::uuid,$2::uuid,$3::uuid)`, [zone, methodA, orgA]);
  const checkout = (key, wrapper) => {
    const args = ['workflow-shop', JSON.stringify([{ variant_id: variantA, quantity: 1 }]), `${key}@example.test`, 'Zone Buyer', JSON.stringify({ ...address, country: 'US', postal_code: '999' }), 'standard', 'sandbox', `checkout-${key}`];
    if (wrapper === 'wallet') return rpc(db, 'anon', null,
      `select public.create_checkout_session_with_wallet($1,$2::jsonb,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11) as data`, [...args, null, null, 'US']);
    if (wrapper === 'promotion') return rpc(db, 'anon', null,
      `select public.create_checkout_session_with_promotion($1,$2::jsonb,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$12) as data`, [...args, null, null, 'US', '']);
    return rpc(db, 'anon', null, `select public.create_checkout_session($1,$2::jsonb,$3,$4,$5::jsonb,$6,$7,$8) as data`, args);
  };
  const wrappers = ['legacy', 'wallet', 'promotion'];

  // An active zone still rejects a destination outside its rules on every wrapper.
  for (const wrapper of wrappers) await assert.rejects(checkout(`active-${wrapper}-mismatch`, wrapper), /selected shipping method/);
  await rpc(db, 'authenticated', ownerA, `select public.save_shipping_zone($1::uuid,$2::uuid,$3::uuid,$4,$5::text[],$6::jsonb,$7,$8::int)`, [zone, orgA, storeA, 'Island', ['TT'], JSON.stringify([{ match: 'prefix', postal_code: '100' }]), 'inactive', 0]);

  // Inactive-only zones do not accidentally disable any legacy flat-rate flow.
  for (const wrapper of wrappers) {
    const fallback = await checkout(`inactive-${wrapper}-fallback`, wrapper);
    assert.match(fallback.checkout_token, /^[0-9a-f]{64}$/);
  }
  await rpc(db, 'authenticated', ownerA, `select public.delete_shipping_zone_method($1::uuid,$2::uuid,$3::uuid)`, [zone, methodA, orgA]);
  await rpc(db, 'authenticated', ownerA, `select public.delete_shipping_zone($1::uuid,$2::uuid)`, [zone, orgA]);
  const noZone = await checkout('no-zone-fallback', 'legacy');
  assert.match(noZone.checkout_token, /^[0-9a-f]{64}$/);
});

test('checkout normalizes legacy and lowercase countries at the database boundary', { timeout: 180000 }, async (t) => {
  const { db } = await createDb(); t.after(() => db.close());
  await rpc(db, 'authenticated', ownerA, `select public.save_payment_provider_config($1::uuid,$2,$3,$4::bool,$5,$6::text[])`, [orgA, 'sandbox', 'test', true, 'Sandbox simulator', ['USD']]);
  const checkout = (key, country) => rpc(db, 'anon', null,
    `select public.create_checkout_session($1,$2::jsonb,$3,$4,$5::jsonb,$6,$7,$8) as data`,
    ['workflow-shop', JSON.stringify([{ variant_id: variantA, quantity: 1 }]), `${key}@example.test`, 'Country Buyer', JSON.stringify({ ...address, country }), 'standard', 'sandbox', `checkout-${key}`]);
  for (const [key, country] of [['legacy-name', 'Trinidad and Tobago'], ['lowercase-code', 'tt']]) {
    const result = await checkout(key, country);
    const stored = await db.query(`select address->>'country' as country from public.order_shipping_addresses where order_id=$1`, [result.order_id]);
    assert.equal(stored.rows[0].country, 'TT');
  }
  await assert.rejects(checkout('invalid-code', 'ZZ'), /valid ISO-2 country/);
});

test('promotion limits count live and payment-in-progress checkouts', { timeout: 180000 }, async (t) => {
  const { db } = await createDb(); t.after(() => db.close());
  await createPromotion(db, 'LIVE1');
  const first = await makeCheckout(db, 'first@example.test');
  assert.equal((await applyPromotion(db, first.token, 'LIVE1')).promotion_applied, true);
  assert.equal(await countedRedemption(db, first.orderId), true);

  // A second open checkout cannot take the one-use slot.
  const second = await makeCheckout(db, 'second@example.test');
  await assert.rejects(applyPromotion(db, second.token, 'LIVE1'), /usage limit/);

  // Starting payment does not release the reservation.
  await db.query(`update public.checkout_sessions set status='payment_pending' where id=$1`, [first.checkoutId]);
  await db.query(`update public.orders set payment_status='pending' where id=$1`, [first.orderId]);
  const inProgressRetry = await makeCheckout(db, 'third@example.test');
  await assert.rejects(applyPromotion(db, inProgressRetry.token, 'LIVE1'), /usage limit/);

  // Expiry releases the unpaid reservation, allowing the waiting checkout.
  await db.query(`update public.checkout_sessions set expires_at=now()-interval '1 minute' where id=$1`, [first.checkoutId]);
  assert.equal(await countedRedemption(db, first.orderId), false);
  assert.equal((await applyPromotion(db, second.token, 'LIVE1')).promotion_applied, true);

  // Cancellation releases it too, while a verified paid redemption stays counted.
  await db.query(`update public.checkout_sessions set status='cancelled' where id=$1`, [second.checkoutId]);
  assert.equal(await countedRedemption(db, second.orderId), false);
  assert.equal((await applyPromotion(db, inProgressRetry.token, 'LIVE1')).promotion_applied, true);
  await markCheckoutPaid(db, inProgressRetry.orderId);
  assert.equal(await countedRedemption(db, inProgressRetry.orderId), true);
  const paidRetry = await makeCheckout(db, 'fourth@example.test');
  await assert.rejects(applyPromotion(db, paidRetry.token, 'LIVE1'), /usage limit/);
});

test('per-customer promotion limits use the same live reservation lifecycle', { timeout: 180000 }, async (t) => {
  const { db } = await createDb(); t.after(() => db.close());
  await createPromotion(db, 'CUSTOMER1', null, 1);
  const first = await makeCheckout(db, 'same@example.test');
  assert.equal((await applyPromotion(db, first.token, 'CUSTOMER1')).promotion_applied, true);
  const second = await makeCheckout(db, 'same@example.test');
  await assert.rejects(applyPromotion(db, second.token, 'CUSTOMER1'), /per-customer limit/);

  // A different customer is not blocked by this per-customer limit.
  const otherCustomer = await makeCheckout(db, 'other@example.test');
  assert.equal((await applyPromotion(db, otherCustomer.token, 'CUSTOMER1')).promotion_applied, true);

  await db.query(`update public.checkout_sessions set expires_at=now()-interval '1 minute' where id=$1`, [first.checkoutId]);
  assert.equal((await applyPromotion(db, second.token, 'CUSTOMER1')).promotion_applied, true);
  const third = await makeCheckout(db, 'same@example.test');
  await assert.rejects(applyPromotion(db, third.token, 'CUSTOMER1'), /per-customer limit/);
  await db.query(`update public.checkout_sessions set status='cancelled' where id=$1`, [second.checkoutId]);
  assert.equal((await applyPromotion(db, third.token, 'CUSTOMER1')).promotion_applied, true);
});

test('two open checkouts compete for a one-use promotion code', { timeout: 180000 }, async (t) => {
  const { db } = await createDb(); t.after(() => db.close());
  await createPromotion(db, 'RACE1');
  const first = await makeCheckout(db, 'race-one@example.test');
  const second = await makeCheckout(db, 'race-two@example.test');
  assert.equal((await db.query(`select count(*)::int as count from public.checkout_sessions where id in ($1,$2) and status='created' and expires_at>now()`, [first.checkoutId, second.checkoutId])).rows[0].count, 2);

  assert.equal((await applyPromotion(db, first.token, 'RACE1')).promotion_applied, true);
  await assert.rejects(applyPromotion(db, second.token, 'RACE1'), /usage limit/);
  assert.equal((await db.query(`select count(*)::int as count from public.promotion_redemptions where promotion_id=(select id from public.promotions where code='RACE1')`)).rows[0].count, 1);

  // Once the winner expires, the other open checkout can use the released slot.
  await db.query(`update public.checkout_sessions set expires_at=now()-interval '1 minute' where id=$1`, [first.checkoutId]);
  assert.equal((await applyPromotion(db, second.token, 'RACE1')).promotion_applied, true);
});

test('late payment on an expired checkout is ledgered and flagged without reclaiming a released promotion slot', { timeout: 180000 }, async (t) => {
  const { db } = await createDb(); t.after(() => db.close());
  await rpc(db, 'authenticated', ownerA, `select public.save_payment_provider_config($1::uuid,$2,$3,$4::bool,$5,$6::text[])`, [orgA, 'sandbox', 'test', true, 'Sandbox simulator', ['USD']]);
  await createPromotion(db, 'LATE1');
  const expired = await makeCheckout(db, 'late@example.test');
  assert.equal((await applyPromotion(db, expired.token, 'LATE1')).promotion_applied, true);
  const payment = await rpc(db, 'anon', null, `select public.request_payment_session($1,$2) as data`, [expired.token, 'sandbox']);
  await rpc(db, 'service_role', null, `select public.attach_payment_provider_session($1,$2,$3,$4)`, [payment.payment_session_id, 'cs_late_checkout', 'https://sandbox.test/late', 'pi_late_checkout']);
  assert.equal(await countedRedemption(db, expired.orderId), true);
  const waiting = await makeCheckout(db, 'waiting@example.test');
  await assert.rejects(applyPromotion(db, waiting.token, 'LATE1'), /usage limit/);
  await db.query(`update public.checkout_sessions set expires_at=now()-interval '1 minute' where id=$1`, [expired.checkoutId]);
  assert.equal(await countedRedemption(db, expired.orderId), false);

  const payload = {
    id: 'evt_late_expired_checkout', type: 'sandbox.payment.succeeded',
    data: { object: {
      id: 'cs_late_checkout', amount_total: payment.amount_minor, currency: 'usd',
      metadata: { payment_session_id: payment.payment_session_id },
    } },
  };
  const raw = JSON.stringify(payload);
  const result = await rpc(db, 'service_role', null, `select public.process_payment_webhook($1,$2,$3,$4::jsonb,$5,$6) as data`, ['sandbox', payload.id, payload.type, raw, sha256(raw), true]);
  assert.equal(result.processed, true);
  assert.equal(result.review_required, true);
  assert.equal(result.reason, 'checkout_not_active');
  assert.equal(result.payment_status, 'pending_verification');
  const order = (await db.query(`select status,payment_status,payment_verified_at from public.orders where id=$1`, [expired.orderId])).rows[0];
  assert.equal(order.status, 'pending');
  assert.equal(order.payment_status, 'pending_verification');
  assert.equal(order.payment_verified_at, null);
  assert.equal((await db.query(`select status from public.payment_sessions where id=$1`, [payment.payment_session_id])).rows[0].status, 'succeeded');
  const transaction = (await db.query(`select status,amount_minor from public.payment_transactions where order_id=$1 and transaction_type='payment'`, [expired.orderId])).rows[0];
  assert.equal(transaction.status, 'succeeded');
  assert.equal(transaction.amount_minor, payment.amount_minor);
  const flag = (await db.query(`select organization_id,order_id,payment_session_id,payment_transaction_id,reason,status from public.payment_review_flags where order_id=$1`, [expired.orderId])).rows[0];
  assert.equal(flag.organization_id, orgA);
  assert.equal(flag.order_id, expired.orderId);
  assert.equal(flag.payment_session_id, payment.payment_session_id);
  assert.equal(flag.payment_transaction_id, result.payment_transaction_id);
  assert.equal(flag.reason, 'checkout_not_active');
  assert.equal(flag.status, 'pending');
  assert.equal((await db.query(`select processing_status,error_code from public.payment_webhook_events where provider_event_id=$1`, [payload.id])).rows[0].processing_status, 'processed');
  assert.equal((await db.query(`select error_code from public.payment_webhook_events where provider_event_id=$1`, [payload.id])).rows[0].error_code, 'payment_review_required');
  assert.equal((await db.query(`select outcome from public.payment_webhook_deliveries where provider_event_id=$1 and outcome='processed'`, [payload.id])).rows[0].outcome, 'processed');
  assert.equal(await countedRedemption(db, expired.orderId), false);

  // Replaying the same provider event cannot duplicate the ledger or flag.
  const duplicate = await rpc(db, 'service_role', null, `select public.process_payment_webhook($1,$2,$3,$4::jsonb,$5,$6) as data`, ['sandbox', payload.id, payload.type, raw, sha256(raw), true]);
  assert.equal(duplicate.duplicate, true);
  assert.equal((await db.query(`select count(*)::int as count from public.payment_transactions where order_id=$1 and transaction_type='payment'`, [expired.orderId])).rows[0].count, 1);
  assert.equal((await db.query(`select count(*)::int as count from public.payment_review_flags where order_id=$1`, [expired.orderId])).rows[0].count, 1);

  // A late failure notification cannot overwrite the verified success.
  const failurePayload = {
    id: 'evt_late_failure_after_success', type: 'sandbox.payment.failed',
    data: { object: { id: 'cs_late_checkout', metadata: { payment_session_id: payment.payment_session_id } } },
  };
  const failureRaw = JSON.stringify(failurePayload);
  const failureResult = await rpc(db, 'service_role', null, `select public.process_payment_webhook($1,$2,$3,$4::jsonb,$5,$6) as data`, ['sandbox', failurePayload.id, failurePayload.type, failureRaw, sha256(failureRaw), true]);
  assert.equal(failureResult.duplicate, true);
  assert.equal((await db.query(`select status from public.payment_sessions where id=$1`, [payment.payment_session_id])).rows[0].status, 'succeeded');
  assert.equal((await db.query(`select payment_status from public.orders where id=$1`, [expired.orderId])).rows[0].payment_status, 'pending_verification');

  // The flag is tenant-scoped, and the captured late payment is refundable.
  const merchantFlags = await asUser(db, 'authenticated', ownerA, () => db.query(`select id from public.payment_review_flags where organization_id=$1`, [orgA]));
  assert.equal(merchantFlags.rows.length, 1);
  const otherTenantFlags = await asUser(db, 'authenticated', ownerB, () => db.query(`select id from public.payment_review_flags where organization_id=$1`, [orgA]));
  assert.equal(otherTenantFlags.rows.length, 0);
  const refund = await rpc(db, 'authenticated', ownerA, `select public.create_refund($1,$2,$3,$4,$5) as data`, [orgA, expired.orderId, payment.amount_minor, 'Late payment review', 'late-refund-review-key']);
  assert.equal(refund.status, 'pending');

  assert.equal((await applyPromotion(db, waiting.token, 'LATE1')).promotion_applied, true);

  // An unmatched verified success is retained for platform review, not ignored.
  const unmatchedPayload = {
    id: 'evt_unmatched_verified_success', type: 'sandbox.payment.succeeded',
    data: { object: { id: 'cs_not_in_vendora', amount_total: 100, currency: 'usd' } },
  };
  const unmatchedRaw = JSON.stringify(unmatchedPayload);
  const unmatchedResult = await rpc(db, 'service_role', null, `select public.process_payment_webhook($1,$2,$3,$4::jsonb,$5,$6) as data`, ['sandbox', unmatchedPayload.id, unmatchedPayload.type, unmatchedRaw, sha256(unmatchedRaw), true]);
  assert.equal(unmatchedResult.failed, true);
  assert.equal(unmatchedResult.review_required, true);
  const unmatchedFlag = (await db.query(`select organization_id,reason from public.payment_review_flags where provider_event_id=$1`, [unmatchedPayload.id])).rows[0];
  assert.equal(unmatchedFlag.organization_id, null);
  assert.equal(unmatchedFlag.reason, 'payment_session_not_found');
});

test('ignored late successes are backfilled and retry links the captured ledger', { timeout: 180000 }, async (t) => {
  const { db } = await createDb({ migrationsThrough: '20261225000016_promotion_reservation_lifecycle.sql' });
  t.after(() => db.close());
  await rpc(db, 'authenticated', ownerA, `select public.save_payment_provider_config($1::uuid,$2,$3,$4::bool,$5,$6::text[])`, [orgA, 'sandbox', 'test', true, 'Sandbox simulator', ['USD']]);
  const expired = await makeCheckout(db, 'backfill@example.test');
  const payment = await rpc(db, 'anon', null, `select public.request_payment_session($1,$2) as data`, [expired.token, 'sandbox']);
  await rpc(db, 'service_role', null, `select public.attach_payment_provider_session($1,$2,$3,$4)`, [payment.payment_session_id, 'cs_backfill_checkout', 'https://sandbox.test/backfill', 'pi_backfill_checkout']);
  await db.query(`update public.checkout_sessions set expires_at=now()-interval '1 minute' where id=$1`, [expired.checkoutId]);

  const payload = {
    id: 'evt_backfilled_late_success', type: 'sandbox.payment.succeeded',
    data: { object: {
      id: 'cs_backfill_checkout', amount_total: payment.amount_minor, currency: 'usd',
      metadata: { payment_session_id: payment.payment_session_id },
    } },
  };
  const raw = JSON.stringify(payload);
  const oldResult = await rpc(db, 'service_role', null, `select public.process_payment_webhook($1,$2,$3,$4::jsonb,$5,$6) as data`, ['sandbox', payload.id, payload.type, raw, sha256(raw), true]);
  assert.equal(oldResult.ignored, true);
  assert.equal(oldResult.reason, 'checkout_not_active');

  // Apply only the new migration after the old ignored event exists.
  await db.exec(readFileSync('supabase/migrations/20261225000017_payment_review_and_checkout_replay.sql', 'utf8'));
  const backfilled = (await db.query(`select payment_transaction_id from public.payment_review_flags where provider_event_id=$1`, [payload.id])).rows[0];
  assert.equal(backfilled.payment_transaction_id, null);

  const result = await rpc(db, 'service_role', null, `select public.process_payment_webhook($1,$2,$3,$4::jsonb,$5,$6) as data`, ['sandbox', payload.id, payload.type, raw, sha256(raw), true]);
  assert.equal(result.processed, true);
  assert.equal(result.review_required, true);
  const flag = (await db.query(`select payment_transaction_id,amount_minor,currency from public.payment_review_flags where provider_event_id=$1`, [payload.id])).rows[0];
  assert.equal(flag.payment_transaction_id, result.payment_transaction_id);
  assert.equal(flag.amount_minor, payment.amount_minor);
  assert.equal(flag.currency, 'USD');
  assert.equal((await db.query(`select count(*)::int as count from public.payment_transactions where order_id=$1 and transaction_type='payment'`, [expired.orderId])).rows[0].count, 1);
});

test('expired checkout replay requires a new checkout and does not reclaim promotion capacity', { timeout: 180000 }, async (t) => {
  const { db } = await createDb(); t.after(() => db.close());
  await rpc(db, 'authenticated', ownerA, `select public.save_payment_provider_config($1::uuid,$2,$3,$4::bool,$5,$6::text[])`, [orgA, 'sandbox', 'test', true, 'Sandbox simulator', ['USD']]);
  await createPromotion(db, 'REPLAY1');
  const args = [
    'workflow-shop', JSON.stringify([{ variant_id: variantA, quantity: 1 }]), 'replay@example.test', 'Replay Buyer',
    JSON.stringify(address), 'standard', 'sandbox', 'expired-replay-checkout-key',
  ];
  const replayRpc = () => rpc(db, 'anon', null, `select public.create_checkout_session($1,$2::jsonb,$3,$4,$5::jsonb,$6,$7,$8) as data`, args);
  const created = await replayRpc();
  assert.equal(created.replayed, false);
  assert.equal((await applyPromotion(db, created.checkout_token, 'REPLAY1')).promotion_applied, true);
  const waiting = await makeCheckout(db, 'waiting-replay@example.test');
  await assert.rejects(applyPromotion(db, waiting.token, 'REPLAY1'), /usage limit/);
  await db.query(`update public.checkout_sessions set expires_at=now()-interval '1 minute' where id=$1`, [created.checkout_session_id]);
  const expired = (await db.query(`select public_token_hash,expires_at,status from public.checkout_sessions where id=$1`, [created.checkout_session_id])).rows[0];
  assert.equal((await applyPromotion(db, waiting.token, 'REPLAY1')).promotion_applied, true);

  await assert.rejects(replayRpc(), /Expired checkout cannot be replayed|start a new checkout/);
  const after = (await db.query(`select public_token_hash,expires_at,status from public.checkout_sessions where id=$1`, [created.checkout_session_id])).rows[0];
  assert.equal(after.public_token_hash, expired.public_token_hash);
  assert.equal(after.status, expired.status);
  assert.equal((await db.query(`select expires_at<=now() as expired from public.checkout_sessions where id=$1`, [created.checkout_session_id])).rows[0].expired, true);
  assert.equal(await countedRedemption(db, created.order_id), false);
  assert.equal(await countedRedemption(db, waiting.orderId), true);
});

async function makeLatePaymentReview(db, email = 'review@example.test') {
  await rpc(db, 'authenticated', ownerA, `select public.save_payment_provider_config($1::uuid,$2,$3,$4::bool,$5,$6::text[])`, [orgA, 'sandbox', 'test', true, 'Sandbox simulator', ['USD']]);
  const checkout = await makeCheckout(db, email);
  const payment = await rpc(db, 'anon', null, `select public.request_payment_session($1,$2) as data`, [checkout.token, 'sandbox']);
  const providerSession = `cs_review_${checkout.orderId}`;
  const paymentIntent = `pi_review_${checkout.orderId}`;
  await rpc(db, 'service_role', null, `select public.attach_payment_provider_session($1,$2,$3,$4)`, [payment.payment_session_id, providerSession, 'https://sandbox.test/review', paymentIntent]);
  await db.query(`update public.checkout_sessions set expires_at=now()-interval '1 minute' where id=$1`, [checkout.checkoutId]);
  const payload = {
    id: `evt_review_${sequence++}`, type: 'sandbox.payment.succeeded',
    data: { object: {
      id: providerSession, amount_total: payment.amount_minor, currency: 'usd',
      metadata: { payment_session_id: payment.payment_session_id },
    } },
  };
  const raw = JSON.stringify(payload);
  const result = await rpc(db, 'service_role', null, `select public.process_payment_webhook($1,$2,$3,$4::jsonb,$5,$6) as data`, ['sandbox', payload.id, payload.type, raw, sha256(raw), true]);
  assert.equal(result.review_required, true);
  const flag = (await db.query(`select id from public.payment_review_flags where order_id=$1`, [checkout.orderId])).rows[0];
  return { ...checkout, payment, paymentIntent, flagId: flag.id, payload };
}

async function confirmReviewRefund(db, refundId, amountMinor, providerRefundId = `re_${refundId}`) {
  await db.query(`update public.refunds set status='succeeded',provider_refund_id=$2,updated_at=now() where id=$1`, [refundId, providerRefundId]);
  const refund = (await db.query(`select organization_id,order_id,currency from public.refunds where id=$1`, [refundId])).rows[0];
  await db.query(`insert into public.payment_transactions (
    organization_id,order_id,refund_id,transaction_type,status,direction,amount_minor,currency,
    provider_code,provider_reference,idempotency_key
  ) values ($1,$2,$3,'refund','succeeded','credit',$4,$5,'sandbox',$6,$7)`, [
    refund.organization_id, refund.order_id, refundId, amountMinor, refund.currency,
    providerRefundId, `refund:${refundId}`,
  ]);
}

test('payment review acceptance checks roles and stock without double-reserving inventory', { timeout: 180000 }, async (t) => {
  const { db } = await createDb(); t.after(() => db.close());
  const review = await makeLatePaymentReview(db, 'accept-review@example.test');
  const accept = (user) => rpc(db, 'authenticated', user, `select public.accept_payment_review_flag($1,$2) as data`, [review.flagId, 'Stock checked by review']);
  await assert.rejects(accept(staffA), /Owner or admin permission required/);
  await assert.rejects(accept(ownerB), /Owner or admin permission required/);

  await db.query(`update public.product_variants set stock_quantity=0 where id=$1`, [variantA]);
  await assert.rejects(accept(ownerA), /Insufficient stock/);
  assert.equal((await db.query(`select status from public.payment_review_flags where id=$1`, [review.flagId])).rows[0].status, 'pending');
  assert.equal((await db.query(`select payment_status from public.orders where id=$1`, [review.orderId])).rows[0].payment_status, 'pending_verification');

  await db.query(`update public.product_variants set stock_quantity=20 where id=$1`, [variantA]);
  const accepted = await accept(ownerA);
  assert.equal(accepted.status, 'resolved');
  assert.equal(accepted.order_status, 'confirmed');
  assert.equal(accepted.payment_status, 'paid');
  assert.equal(accepted.replayed, false);
  assert.equal((await db.query(`select stock_quantity from public.product_variants where id=$1`, [variantA])).rows[0].stock_quantity, 19);
  assert.equal((await db.query(`select count(*)::int as count from public.inventory_movements where reference_id=$1 and reason='order_reserved'`, [review.orderId])).rows[0].count, 1);
  const replayed = await accept(ownerA);
  assert.equal(replayed.replayed, true);
  assert.equal((await db.query(`select stock_quantity from public.product_variants where id=$1`, [variantA])).rows[0].stock_quantity, 19);

  const adminReview = await makeLatePaymentReview(db, 'admin-review@example.test');
  // Simulate the reservation already created by checkout creation. Acceptance
  // must verify and reuse it, not deduct the same unit a second time.
  await db.query(`select public.commerce_apply_inventory_delta($1,$2,-1,'order_reserved','order',$3,$4,'Existing checkout reservation',null)`, [orgA, variantA, adminReview.orderId, `${adminReview.orderId}:reserve:${variantA}`]);
  await db.query(`update public.orders set inventory_reserved=true where id=$1`, [adminReview.orderId]);
  const adminAccepted = await rpc(db, 'authenticated', adminA, `select public.accept_payment_review_flag($1,$2) as data`, [adminReview.flagId, 'Admin stock check']);
  assert.equal(adminAccepted.status, 'resolved');
  assert.equal((await db.query(`select stock_quantity from public.product_variants where id=$1`, [variantA])).rows[0].stock_quantity, 18);
});

test('payment review refunds reconcile provider success and reopen failed attempts', { timeout: 180000 }, async (t) => {
  const { db } = await createDb(); t.after(() => db.close());
  const review = await makeLatePaymentReview(db, 'refund-review@example.test');
  const key = 'review-refund-full-key';
  const created = await rpc(db, 'authenticated', ownerA, `select public.refund_payment_review_flag($1,$2,$3,$4) as data`, [review.flagId, review.payment.amount_minor, 'Late payment refund', key]);
  assert.equal(created.status, 'pending');
  assert.equal(created.review_status, 'refund_requested');
  assert.equal((await db.query(`select status from public.payment_review_flags where id=$1`, [review.flagId])).rows[0].status, 'refund_requested');
  const replay = await rpc(db, 'authenticated', ownerA, `select public.refund_payment_review_flag($1,$2,$3,$4) as data`, [review.flagId, review.payment.amount_minor, 'Late payment refund', key]);
  assert.equal(replay.replayed, true);
  assert.equal((await db.query(`select count(*)::int as count from public.refunds where order_id=$1`, [review.orderId])).rows[0].count, 1);
  await assert.rejects(rpc(db, 'authenticated', ownerA, `select public.refund_payment_review_flag($1,$2,$3,$4) as data`, [review.flagId, review.payment.amount_minor, 'Late payment refund', 'different-review-key']), /already pending/);

  await confirmReviewRefund(db, created.refund_id, review.payment.amount_minor, 're_review_full');
  assert.equal((await db.query(`select payment_status,payment_verified_at is not null as verified from public.orders where id=$1`, [review.orderId])).rows[0].payment_status, 'refunded');
  assert.equal((await db.query(`select status from public.payment_review_flags where id=$1`, [review.flagId])).rows[0].status, 'resolved');

  const failedReview = await makeLatePaymentReview(db, 'failed-refund-review@example.test');
  const failed = await rpc(db, 'authenticated', ownerA, `select public.refund_payment_review_flag($1,$2,$3,$4) as data`, [failedReview.flagId, failedReview.payment.amount_minor, 'Retry refund', 'failed-review-key']);
  await rpc(db, 'authenticated', ownerA, `select public.set_refund_status($1,$2,'failed','Provider unavailable')`, [orgA, failed.refund_id]);
  assert.equal((await db.query(`select status from public.payment_review_flags where id=$1`, [failedReview.flagId])).rows[0].status, 'pending');
  const failedReplay = await rpc(db, 'authenticated', ownerA, `select public.refund_payment_review_flag($1,$2,$3,$4) as data`, [failedReview.flagId, failedReview.payment.amount_minor, 'Retry refund', 'failed-review-key']);
  assert.equal(failedReplay.status, 'failed');
  assert.equal(failedReplay.replayed, true);
  const retry = await rpc(db, 'authenticated', ownerA, `select public.refund_payment_review_flag($1,$2,$3,$4) as data`, [failedReview.flagId, failedReview.payment.amount_minor, 'Retry refund', 'retry-review-key']);
  assert.equal(retry.status, 'pending');
  assert.equal(retry.replayed, false);
  assert.equal((await db.query(`select count(*)::int as count from public.refunds where order_id=$1`, [failedReview.orderId])).rows[0].count, 2);

  const partialReview = await makeLatePaymentReview(db, 'partial-refund-review@example.test');
  const partialAmount = Math.floor(partialReview.payment.amount_minor / 2);
  const partial = await rpc(db, 'authenticated', ownerA, `select public.refund_payment_review_flag($1,$2,$3,$4) as data`, [partialReview.flagId, partialAmount, 'Partial review refund', 'partial-review-key']);
  await confirmReviewRefund(db, partial.refund_id, partialAmount, 're_review_partial');
  assert.equal((await db.query(`select status from public.payment_review_flags where id=$1`, [partialReview.flagId])).rows[0].status, 'reviewed');
  assert.equal((await db.query(`select payment_status from public.orders where id=$1`, [partialReview.orderId])).rows[0].payment_status, 'partially_refunded');
  const remainder = partialReview.payment.amount_minor - partialAmount;
  const finalRefund = await rpc(db, 'authenticated', ownerA, `select public.refund_payment_review_flag($1,$2,$3,$4) as data`, [partialReview.flagId, remainder, 'Remaining review refund', 'final-review-key']);
  await confirmReviewRefund(db, finalRefund.refund_id, remainder, 're_review_final');
  assert.equal((await db.query(`select status from public.payment_review_flags where id=$1`, [partialReview.flagId])).rows[0].status, 'resolved');
  assert.equal((await db.query(`select payment_status from public.orders where id=$1`, [partialReview.orderId])).rows[0].payment_status, 'refunded');
});

test('platform unmatched-payment RPC is admin-only and excludes matched reviews', { timeout: 180000 }, async (t) => {
  const { db } = await createDb(); t.after(() => db.close());
  const eventId = id(sequence++); const flagId = id(sequence++);
  await db.query(`insert into public.payment_webhook_events (
    id,provider_code,provider_event_id,event_type,processing_status,payload_hash
  ) values ($1,'sandbox','evt_unmatched_platform','sandbox.payment.succeeded','failed',$2)`, [eventId, 'a'.repeat(64)]);
  await db.query(`insert into public.payment_review_flags (
    id,webhook_event_id,provider_code,provider_event_id,reason,amount_minor,currency,details
  ) values ($1,$2,'sandbox','evt_unmatched_platform','payment_session_not_found',1250,'USD',$3::jsonb)`, [flagId, eventId, JSON.stringify({ provider_session_id: 'cs_missing', provider_payment_intent_id: 'pi_missing' })]);
  const matchedEvent = id(sequence++); const matchedFlag = id(sequence++);
  await db.query(`insert into public.payment_webhook_events (
    id,provider_code,provider_event_id,event_type,processing_status,payload_hash
  ) values ($1,'sandbox','evt_matched_platform','sandbox.payment.succeeded','processed',$2)`, [matchedEvent, 'b'.repeat(64)]);
  await db.query(`insert into public.payment_review_flags (
    id,organization_id,webhook_event_id,provider_code,provider_event_id,reason
  ) values ($1,$2,$3,'sandbox','evt_matched_platform','checkout_not_active')`, [matchedFlag, orgA, matchedEvent]);
  await db.query(`insert into public.platform_admins(user_id,platform_role) values ($1,'PLATFORM_ADMIN')`, [ownerA]);

  const list = (user) => rpc(db, 'authenticated', user, `select coalesce(jsonb_agg(value), '[]'::jsonb) as data from public.platform_list_unmatched_payments(50) as value`);
  const rows = await list(ownerA);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].review_flag_id, flagId);
  assert.equal(rows[0].provider_session_id, 'cs_missing');
  assert.equal(rows[0].amount_minor, 1250);
  assert.equal(rows[0].event_type, 'sandbox.payment.succeeded');
  await assert.rejects(list(ownerB), /Platform administrator access required/);
  await assert.rejects(list(staffA), /Platform administrator access required/);
});

test('captured pending-verification money blocks cancellation until refund completion', { timeout: 180000 }, async (t) => {
  const { db } = await createDb(); t.after(() => db.close());
  const review = await makeLatePaymentReview(db, 'captured-cancel-guard@example.test');
  const cancel = () => rpc(db, 'authenticated', ownerA, `select public.transition_order_status($1,$2,'cancelled','Cancel captured order') as data`, [orgA, review.orderId]);
  await assert.rejects(cancel(), /Refund the captured payment before cancelling/);
  assert.equal((await db.query(`select status,payment_status from public.orders where id=$1`, [review.orderId])).rows[0].status, 'pending');

  const refund = await rpc(db, 'authenticated', ownerA, `select public.create_refund($1,$2,$3,$4,$5) as data`, [orgA, review.orderId, review.payment.amount_minor, 'Complete captured refund', 'captured-cancel-refund-key']);
  assert.equal(refund.status, 'pending');
  // A pending provider refund is not a completed refund and does not unlock cancellation.
  await assert.rejects(cancel(), /Refund the captured payment before cancelling/);
  await confirmReviewRefund(db, refund.refund_id, review.payment.amount_minor, 're_captured_cancel_guard');
  const cancelled = await cancel();
  assert.equal(cancelled.status, 'cancelled');
  assert.equal((await db.query(`select payment_status from public.orders where id=$1`, [review.orderId])).rows[0].payment_status, 'refunded');
});

test('migration 19 refunds legacy cancelled orders with captured unrefunded money', { timeout: 180000 }, async (t) => {
  const { db } = await createDb({ migrationsThrough: '20261225000018_payment_review_resolution.sql' }); t.after(() => db.close());
  const generalReview = await makeLatePaymentReview(db, 'legacy-cancel-general@example.test');
  const reviewRefund = await makeLatePaymentReview(db, 'legacy-cancel-review@example.test');

  // Migration 18 allowed these legacy cancellations. Create both states before
  // applying the new guard, just as an existing DEV database would have them.
  for (const review of [generalReview, reviewRefund]) {
    await rpc(db, 'authenticated', ownerA, `select public.transition_order_status($1,$2,'cancelled','Legacy cancellation') as data`, [orgA, review.orderId]);
    assert.equal((await db.query(`select status from public.orders where id=$1`, [review.orderId])).rows[0].status, 'cancelled');
  }
  await db.exec(readFileSync('supabase/migrations/20261225000019_captured_payment_cancellation_guard.sql', 'utf8'));

  const generalRefund = await rpc(db, 'authenticated', ownerA, `select public.create_refund($1,$2,$3,$4,$5) as data`, [orgA, generalReview.orderId, generalReview.payment.amount_minor, 'Refund legacy cancelled order', 'legacy-cancel-general-key']);
  assert.equal(generalRefund.status, 'pending');
  await confirmReviewRefund(db, generalRefund.refund_id, generalReview.payment.amount_minor, 're_legacy_cancel_general');
  assert.deepEqual((await db.query(`select status,payment_status from public.orders where id=$1`, [generalReview.orderId])).rows[0], { status: 'cancelled', payment_status: 'refunded' });
  await assert.rejects(rpc(db, 'authenticated', ownerA, `select public.create_refund($1,$2,$3,$4,$5) as data`, [orgA, generalReview.orderId, 1, 'Duplicate refund', 'legacy-cancel-duplicate-key']), /Cancelled orders cannot be refunded again/);

  const linkedRefund = await rpc(db, 'authenticated', ownerA, `select public.refund_payment_review_flag($1,$2,$3,$4) as data`, [reviewRefund.flagId, reviewRefund.payment.amount_minor, 'Refund legacy review', 'legacy-cancel-review-key']);
  assert.equal(linkedRefund.status, 'pending');
  await confirmReviewRefund(db, linkedRefund.refund_id, reviewRefund.payment.amount_minor, 're_legacy_cancel_review');
  assert.deepEqual((await db.query(`select status,payment_status from public.orders where id=$1`, [reviewRefund.orderId])).rows[0], { status: 'cancelled', payment_status: 'refunded' });
  assert.equal((await db.query(`select status from public.payment_review_flags where id=$1`, [reviewRefund.flagId])).rows[0].status, 'resolved');
});
