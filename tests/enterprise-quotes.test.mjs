import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { dataDir } from '@electric-sql/pglite-prepopulatedfs';

const id = (n) => `50000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const merchantA = id(1); const merchantB = id(2); const admin = id(3); const platformAdmin = id(4);
const digest = (value) => createHash('sha256').update(value).digest('hex');
const one = (result, key='data') => result.rows[0]?.[key];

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
  for (const file of readdirSync('supabase/migrations').filter((name) => name.endsWith('.sql')).sort()) await db.exec(readFileSync(`supabase/migrations/${file}`,'utf8'));
  await db.query(`insert into auth.users(id,email,email_confirmed_at) values($1,'billing-a@example.test',now()),($2,'billing-b@example.test',now()),($3,'vendora890@gmail.com',now()),($4,'billing-admin@example.test',now())`,[merchantA,merchantB,admin,platformAdmin]);
  await db.query(`insert into public.platform_admins(user_id,platform_role,active) values($1,'SUPER_ADMIN',true),($2,'PLATFORM_ADMIN',true)`,[admin,platformAdmin]);
  return db;
}
async function asUser(db, role, userId, fn) {
  await db.exec(`set role ${role}`); await db.query(`select set_config('request.jwt.claim.sub',$1,false)`,[userId ?? '']); await db.query(`select set_config('request.jwt.claim.role',$1,false)`,[role]);

  try { return await fn(); } finally { await db.exec('reset role'); await db.query(`select set_config('request.jwt.claim.sub','',false)`); await db.query(`select set_config('request.jwt.claim.role','',false)`); }
}

test('enterprise quote lifecycle: tenant isolation, super-admin-only quoting, one open request, acceptance records reference only', async (t) => {
  const db=await createDb(); t.after(()=>db.close());
  const orgA=await asUser(db,'authenticated',merchantA,async()=>one(await db.query(`select public.create_merchant_organization('Quote Merchant A') as data`)));
  await asUser(db,'authenticated',merchantB,async()=>one(await db.query(`select public.create_merchant_organization('Quote Merchant B') as data`)));
  const request=(who,orders=5000)=>asUser(db,'authenticated',who,async()=>one(await db.query(`select public.merchant_request_enterprise_quote('Owner A','owner-a@example.test',$1,'Need negotiated limits and an SLA for volume.') as data`,[orders])));
  await assert.rejects(asUser(db,'anon',null,()=>db.query(`select public.merchant_request_enterprise_quote('A B','a@example.test',10,'Anonymous request must fail.')`)),/permission denied/);
  await assert.rejects(asUser(db,'authenticated',merchantA,()=>db.query(`select public.merchant_request_enterprise_quote('A','bad','0','short')`)));
  const requestId=await request(merchantA);
  await assert.rejects(request(merchantA),/open Enterprise quote already exists/);
  await assert.rejects(asUser(db,'authenticated',merchantA,()=>db.query(`select public.merchant_respond_enterprise_quote($1,true)`,[requestId])),/not awaiting a response/);
  await assert.rejects(asUser(db,'authenticated',merchantA,()=>db.query(`select public.platform_set_enterprise_quote($1,20000,'month','Negotiated terms','Q-TEST-1')`,[requestId])),/Super administrator access required/);
  await assert.rejects(asUser(db,'authenticated',platformAdmin,()=>db.query(`select public.platform_set_enterprise_quote($1,20000,'month','Negotiated terms','Q-TEST-1')`,[requestId])),/Super administrator access required/);
  await assert.rejects(asUser(db,'authenticated',admin,()=>db.query(`select public.platform_set_enterprise_quote($1,0,'month','Negotiated terms','Q-TEST-1')`,[requestId])),/Valid quote amount/);
  await asUser(db,'authenticated',admin,()=>db.query(`select public.platform_set_enterprise_quote($1,20000,'month','Negotiated terms','Q-TEST-1')`,[requestId]));
  const seenByB=await asUser(db,'authenticated',merchantB,async()=>(await db.query(`select * from public.merchant_list_enterprise_quotes()`)).rows);
  assert.equal(seenByB.length,0);
  await assert.rejects(asUser(db,'authenticated',merchantB,()=>db.query(`select public.merchant_respond_enterprise_quote($1,true)`,[requestId])),/not awaiting a response/);
  const seenByA=await asUser(db,'authenticated',merchantA,async()=>(await db.query(`select merchant_list_enterprise_quotes as q from public.merchant_list_enterprise_quotes()`)).rows);
  assert.equal(seenByA.length,1); assert.equal(seenByA[0].q.status,'quoted'); assert.equal(Number(seenByA[0].q.quoted_amount_minor),20000);
  await assert.rejects(asUser(db,'authenticated',merchantA,()=>db.query(`select * from public.enterprise_quote_requests`)),/permission denied/);
  const planBefore=one(await db.query(`select plan_id as data from public.platform_subscriptions where organization_id=$1 order by started_at desc limit 1`,[orgA]));
  await asUser(db,'authenticated',merchantA,()=>db.query(`select public.merchant_respond_enterprise_quote($1,true)`,[requestId]));
  const after=(await db.query(`select status,responded_at from public.enterprise_quote_requests where id=$1`,[requestId])).rows[0];
  assert.equal(after.status,'accepted'); assert.ok(after.responded_at);
  const sub=(await db.query(`select plan_id,quote_reference from public.platform_subscriptions where organization_id=$1 order by started_at desc limit 1`,[orgA])).rows[0];
  assert.equal(sub.quote_reference,'Q-TEST-1'); assert.equal(sub.plan_id,planBefore);
  const audits=(await db.query(`select action from public.platform_audit_logs where action like 'subscription.enterprise_quote%' order by created_at`)).rows.map((r)=>r.action);
  assert.deepEqual(audits,['subscription.enterprise_quote_requested','subscription.enterprise_quote_issued','subscription.enterprise_quote_accepted']);
});
