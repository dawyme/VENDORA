import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { dataDir } from '@electric-sql/pglite-prepopulatedfs';
import { annualSavingsPercent, canonicalPlanCodes, validatePlanPrice } from '../lib/billing/catalog.mjs';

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

test('canonical catalog prices, ten-month annual price, permanent Starter, and public visibility', async (t) => {
  const db = await createDb(); t.after(() => db.close());
  const plans = (await db.query(`select * from public.platform_plans where code=any($1::text[]) order by monthly_price_minor`,[canonicalPlanCodes])).rows;
  assert.deepEqual(plans.map(({code,monthly_price_minor,annual_price_minor})=>[code,Number(monthly_price_minor),Number(annual_price_minor)]),[
    ['starter',0,0],['business',1900,19000],['professional',4900,49000],['enterprise',14900,149000],
  ]);
  assert.equal(plans.find((plan)=>plan.code==='starter').monthly_price_label,'Free');
  assert.equal(plans.find((plan)=>plan.code==='enterprise').monthly_price_label,'From $149');
  for (const plan of plans) assert.equal(validatePlanPrice({ ...plan, monthly_price_minor:Number(plan.monthly_price_minor), annual_price_minor:Number(plan.annual_price_minor) }),true);
  assert.equal(annualSavingsPercent(1900,19000),16.67);
  assert.equal(annualSavingsPercent(4900,49000),16.67);
  assert.equal(annualSavingsPercent(0,0),null);
  const publicPlans=(await db.query(`select * from public.platform_public_plans()`)).rows.map((row)=>row.platform_public_plans);
  assert.deepEqual(new Set(publicPlans.map((plan)=>plan.code)),new Set(canonicalPlanCodes));
  const starter=plans.find((plan)=>plan.code==='starter');
  assert.equal(starter.active,true); assert.equal(Number(starter.monthly_price_minor),0); assert.equal(starter.entitlements.limits.stores,1);
});

test('database subscription checkout snapshots canonical price, enforces role/tenant checks and verified idempotent lifecycle', async (t) => {
  const db=await createDb(); t.after(()=>db.close());
  const orgA=await asUser(db,'authenticated',merchantA,async()=>one(await db.query(`select public.create_merchant_organization('Billing Merchant A') as data`)));
  const orgB=await asUser(db,'authenticated',merchantB,async()=>one(await db.query(`select public.create_merchant_organization('Billing Merchant B') as data`)));
  assert.notEqual(orgA,orgB);
  const pro=one(await db.query(`select id as data from public.platform_plans where code='professional'`));
  const business=one(await db.query(`select id as data from public.platform_plans where code='business'`));
  await assert.rejects(asUser(db,'authenticated',merchantA,()=>db.query(`select public.platform_set_subscription_provider_status('paypal','sandbox_tested','test')`)),/Super administrator access required/);
  await assert.rejects(asUser(db,'authenticated',admin,()=>db.query(`select public.platform_set_subscription_provider_status('paypal','live_and_verified','Not allowed')`)),/Live recurring billing is disabled/);
  await asUser(db,'authenticated',admin,async()=>{
    await db.query(`select public.platform_set_subscription_provider_status('paypal','sandbox_tested','PayPal sandbox positive and negative tests passed')`);
    await db.query(`select public.platform_set_subscription_provider_plan('paypal','professional','month','P-TEST-MONTH',true)`);
    await db.query(`select public.platform_set_subscription_provider_plan('paypal','professional','year','P-TEST-YEAR',true)`);
    await db.query(`select public.platform_set_subscription_provider_plan('paypal','business','month','P-BUSINESS-MONTH',true)`);
    await db.query(`select public.platform_set_subscription_provider_plan('paypal','business','year','P-BUSINESS-YEAR',true)`);
    await assert.rejects(db.query(`select public.platform_save_plan_v2(null,'invalid','Invalid','Bad annual','USD',1900,19001,'$19','$190',false,false,'{"limits":{"stores":1,"products":1,"staff":1},"features":{}}'::jsonb,true)`),/Invalid plan configuration/);
    await assert.rejects(db.query(`select public.platform_save_plan_v2($1,'business','Business','Price override','USD',2000,20000,'$20','$200',false,false,'{}'::jsonb,true)`,[business]),/Invalid plan configuration/);
  });
  const intent=await asUser(db,'authenticated',merchantA,async()=>one(await db.query(`select public.merchant_begin_subscription_checkout('professional','month','test-idempotency-001') as data`)));
  assert.equal(Number(intent.amount_minor),4900); assert.equal(intent.currency,'USD'); assert.equal(intent.provider_plan_id,'P-TEST-MONTH');
  const annualIntent=await asUser(db,'authenticated',merchantB,async()=>one(await db.query(`select public.merchant_begin_subscription_checkout('professional','year','test-annual-key-001') as data`)));
  assert.equal(Number(annualIntent.amount_minor),49000); assert.equal(annualIntent.provider_plan_id,'P-TEST-YEAR');
  const replay=await asUser(db,'authenticated',merchantA,async()=>one(await db.query(`select public.merchant_begin_subscription_checkout('professional','month','test-idempotency-001') as data`)));
  assert.equal(replay.intent_id,intent.intent_id); assert.equal(replay.replayed,true);
  const sameCheckoutNewKey=await asUser(db,'authenticated',merchantA,async()=>one(await db.query(`select public.merchant_begin_subscription_checkout('professional','month','test-idempotency-002') as data`)));
  assert.equal(sameCheckoutNewKey.intent_id,intent.intent_id); assert.equal(sameCheckoutNewKey.replayed,true);
  await assert.rejects(asUser(db,'authenticated',merchantA,()=>db.query(`select public.merchant_begin_subscription_checkout('business','month','test-idempotency-001')`)),/Idempotency key belongs/);
  const historyB=await asUser(db,'authenticated',merchantB,async()=>(await db.query(`select * from public.merchant_billing_history()`)).rows.map((row)=>row.merchant_billing_history));
  assert.deepEqual(historyB,[]);
  const subId=intent.subscription_id;
  await asUser(db,'service_role',null,()=>db.query(`select public.billing_attach_paypal_checkout($1,'I-SUB-001','https://www.paypal.com/checkoutnow?token=I-SUB-001')`,[intent.intent_id]));
  const rawSuccess=JSON.stringify({id:'WH-EVENT-INITIAL',type:'PAYMENT.SALE.COMPLETED'});
  await assert.rejects(asUser(db,'service_role',null,()=>db.query(`select public.process_subscription_billing_webhook('paypal','bad-signature-event','PAYMENT.SALE.COMPLETED','I-SUB-001','SALE-001',4900,'USD',$1,false)`,[digest(rawSuccess)])),/Verified provider signature required/);
  const mismatch=await asUser(db,'service_role',null,async()=>one(await db.query(`select public.process_subscription_billing_webhook('paypal','WH-EVENT-MISMATCH','PAYMENT.SALE.COMPLETED','I-SUB-001','SALE-BAD',4901,'USD',$1,true) as data`,[digest('mismatch')])));
  assert.equal(mismatch.rejected,true);
  assert.equal(one(await db.query(`select status as data from public.platform_subscriptions where id=$1`,[intent.subscription_id])),'incomplete');
  const success=await asUser(db,'service_role',null,async()=>one(await db.query(`select public.process_subscription_billing_webhook('paypal','WH-EVENT-INITIAL','PAYMENT.SALE.COMPLETED','I-SUB-001','SALE-001',4900,'USD',$1,true) as data`,[digest(rawSuccess)])));
  assert.equal(success.payment_verified,true);
  const duplicate=await asUser(db,'service_role',null,async()=>one(await db.query(`select public.process_subscription_billing_webhook('paypal','WH-EVENT-INITIAL','PAYMENT.SALE.COMPLETED','I-SUB-001','SALE-001',4900,'USD',$1,true) as data`,[digest(rawSuccess)])));
  assert.equal(duplicate.duplicate,true);
  const duplicateTransaction=await asUser(db,'service_role',null,async()=>one(await db.query(`select public.process_subscription_billing_webhook('paypal','WH-EVENT-REPLAY-NEW-ID','PAYMENT.SALE.COMPLETED','I-SUB-001','SALE-001',4900,'USD',$1,true) as data`,[digest('different-event-same-payment')])));
  assert.equal(duplicateTransaction.duplicate,true);
  assert.equal(Number(one(await db.query(`select count(*)::int as data from public.billing_transactions where subscription_id=$1 and status='succeeded'`,[subId]))),1);
  assert.equal(one(await db.query(`select status as data from public.platform_subscriptions where id=$1`,[subId])),'active');
  assert.equal(Number(one(await db.query(`select count(*)::int as data from public.billing_transactions where subscription_id=$1 and status='succeeded'`,[subId]))),1);
  assert.equal(one(await db.query(`select status as data from public.platform_subscriptions where organization_id=$1 and plan_id=(select id from public.platform_plans where code='starter')`,[orgA])),'cancelled');
  const change=await asUser(db,'authenticated',merchantA,async()=>one(await db.query(`select public.merchant_begin_subscription_change('business','month','change-business-001') as data`)));
  assert.equal(change.external_plan_id,'P-BUSINESS-MONTH'); assert.equal(change.amount_minor,1900);
  const changeReplay=await asUser(db,'authenticated',merchantA,async()=>one(await db.query(`select public.merchant_begin_subscription_change('business','month','change-business-002') as data`)));
  assert.equal(changeReplay.request_id,change.request_id); assert.equal(changeReplay.replayed,true);
  await assert.rejects(asUser(db,'authenticated',merchantA,()=>db.query(`select public.merchant_begin_subscription_change('professional','year','change-business-001')`)),/Idempotency key belongs/);
  await asUser(db,'service_role',null,()=>db.query(`select public.billing_attach_paypal_plan_change($1,'https://www.paypal.com/billing/subscriptions/I-SUB-001/revise?token=change')`,[change.request_id]));
  const update=await asUser(db,'service_role',null,async()=>one(await db.query(`select public.process_subscription_plan_update('paypal','WH-PLAN-UPDATED','I-SUB-001','P-BUSINESS-MONTH',$1,true) as data`,[digest('plan-update')])));
  assert.equal(update.approved,true);
  assert.equal(one(await db.query(`select plan_id as data from public.platform_subscriptions where id=$1`,[subId])),pro,'new plan must wait for next-cycle payment');
  const pendingSummary=await asUser(db,'authenticated',merchantA,async()=>one(await db.query(`select public.merchant_plan_summary() as data`)));
  assert.equal(pendingSummary.subscription.pending_billing_period,'month');
  await db.query(`update public.platform_subscriptions set current_period_ends_at=now()-interval '1 second' where id=$1`,[subId]);
  const changePayment=await asUser(db,'service_role',null,async()=>one(await db.query(`select public.process_subscription_billing_webhook('paypal','WH-CHANGE-PAYMENT','PAYMENT.SALE.COMPLETED','I-SUB-001','SALE-CHANGE',1900,'USD',$1,true) as data`,[digest('plan-change-payment')])));
  assert.equal(changePayment.payment_verified,true);
  assert.equal(one(await db.query(`select plan_id as data from public.platform_subscriptions where id=$1`,[subId])),business);
  assert.equal(one(await db.query(`select status as data from public.subscription_change_requests where id=$1`,[change.request_id])),'applied');
  const summary=await asUser(db,'authenticated',merchantA,async()=>one(await db.query(`select public.merchant_plan_summary() as data`)));
  assert.equal(summary.plan.code,'business'); assert.equal(summary.subscription.billing_period,'month'); assert.equal(Number(summary.subscription.billing_amount_minor),1900);
  const control=await asUser(db,'authenticated',merchantA,async()=>one(await db.query(`select public.merchant_subscription_control_context() as data`)));
  assert.equal(control.can_cancel,true);
  await asUser(db,'authenticated',merchantA,()=>db.query(`select public.merchant_set_subscription_cancel_at_period_end(true)`));
  assert.equal(one(await db.query(`select public.commerce_active_plan_id($1) as data`,[orgA])),business);
  const suspended=await asUser(db,'service_role',null,async()=>one(await db.query(`select public.process_subscription_billing_webhook('paypal','WH-SUSPENDED','BILLING.SUBSCRIPTION.SUSPENDED','I-SUB-001','',null,null,$1,true) as data`,[digest('suspended')])));
  assert.equal(suspended.status,'cancellation_scheduled');
  const reactivateContext=await asUser(db,'authenticated',merchantA,async()=>one(await db.query(`select public.merchant_subscription_control_context() as data`)));
  assert.equal(reactivateContext.can_reactivate,true);
  await asUser(db,'authenticated',merchantA,()=>db.query(`select public.merchant_set_subscription_cancel_at_period_end(false)`));
  assert.equal((await asUser(db,'authenticated',merchantA,async()=>one(await db.query(`select public.merchant_subscription_control_context() as data`)))).can_cancel,true);
  const fail=await asUser(db,'service_role',null,async()=>one(await db.query(`select public.process_subscription_billing_webhook('paypal','WH-EVENT-FAILED','BILLING.SUBSCRIPTION.PAYMENT.FAILED','I-SUB-001','SALE-FAILED',1900,'USD',$1,true) as data`,[digest('failed')])));
  assert.equal(fail.status,'past_due');
  assert.equal(one(await db.query(`select public.commerce_active_plan_id($1) as data`,[orgA])),business);
  await db.query(`update public.platform_subscriptions set grace_period_ends_at=now()-interval '1 second' where id=$1`,[subId]);
  const starterId=one(await db.query(`select id as data from public.platform_plans where code='starter'`));
  assert.equal(one(await db.query(`select public.commerce_active_plan_id($1) as data`,[orgA])),starterId);
  await asUser(db,'service_role',null,()=>db.query(`select public.billing_expire_grace_periods()`));
  assert.equal(one(await db.query(`select status as data from public.platform_subscriptions where id=$1`,[subId])),'paused');
  const merchantHistory=await asUser(db,'authenticated',merchantA,async()=>(await db.query(`select * from public.merchant_billing_history()`)).rows.map((row)=>row.merchant_billing_history));
  assert.equal(merchantHistory.length,3);
  const receiptId=one(await db.query(`select id as data from public.billing_transactions where status='succeeded'`));
  const ownReceipt=await asUser(db,'authenticated',merchantA,async()=>one(await db.query(`select public.merchant_billing_receipt($1) as data`,[receiptId])));
  assert.equal(ownReceipt.status,'succeeded');
  assert.equal(ownReceipt.plan_name,'Professional'); assert.equal(ownReceipt.billing_period,'month');
  await assert.rejects(asUser(db,'authenticated',merchantB,()=>db.query(`select public.merchant_billing_receipt($1)`,[receiptId])),/Billing receipt not found/);
  await assert.rejects(db.query(`update public.billing_transactions set status='failed' where status='succeeded'`),/append-only/);
  await assert.rejects(asUser(db,'authenticated',merchantA,()=>db.query(`select public.platform_subscription_billing_overview()`)),/Platform administrator access required/);
  const overview=await asUser(db,'authenticated',platformAdmin,async()=>one(await db.query(`select public.platform_subscription_billing_overview() as data`)));
  assert.equal(Number(overview.failed_payments),1);
  assert.equal(Number(overview.revenue_minor),6800);
  assert.equal(Number(overview.grace_period_days),7);
});

test('staff limits are enforced at the database boundary without blocking existing members from updates', async (t) => {
  const db=await createDb(); t.after(()=>db.close());
  const users=[id(11),id(12),id(13),id(14)];
  await db.query(`insert into auth.users(id,email,email_confirmed_at) values($1,'staff1@example.test',now()),($2,'staff2@example.test',now()),($3,'staff3@example.test',now()),($4,'staff4@example.test',now())`,users);
  const org=await asUser(db,'authenticated',merchantA,async()=>one(await db.query(`select public.create_merchant_organization('Staff Quota Org') as data`)));
  await db.query(`insert into public.organization_members(organization_id,user_id,role) values($1,$2,'staff'),($1,$3,'staff')`,[org,users[0],users[1]]);
  await assert.rejects(db.query(`insert into public.organization_members(organization_id,user_id,role) values($1,$2,'staff')`,[org,users[2]]),/Plan staff limit reached/);
  await db.query(`update public.organization_members set role='admin' where organization_id=$1 and user_id=$2`,[org,users[0]]);
  assert.equal(Number(one(await db.query(`select count(*)::int as data from public.organization_members where organization_id=$1 and role<>'owner'`,[org]))),2);
});
