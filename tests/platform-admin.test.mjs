import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { dataDir } from '@electric-sql/pglite-prepopulatedfs';

const migrations = [
  '20261209000000_foundation.sql', '20261209000001_restrict_client_privileges.sql',
  '20261209000002_initial_onboarding.sql', '20261211000000_restrict_rls_auto_enable_execution.sql',
  '20261212000000_lock_down_public_default_privileges.sql', '20261212194925_user_profiles.sql',
  '20261212210000_phase_two_stores_suppliers.sql', '20261213024501_platform_admin_console.sql',
  '20261213162432_domains_and_feature_flags.sql', '20261213162433_platform_admin_product_read.sql',
  '20261213164836_fix_platform_admin_rpc_query_errors.sql', '20261213060000_free_starter_plan.sql',
  '20261214132823_fail_closed_store_creation.sql',
];

test('platform control plane enforces SUPER_ADMIN isolation, tenant/user controls and audit', async () => {
  const db = await PGlite.create({ loadDataDir: await dataDir() });
  try {
    await db.exec(`
      create role anon nologin; create role authenticated nologin;
      create schema auth;
      create table auth.users (
        id uuid primary key, email character varying(255) unique not null, email_confirmed_at timestamptz,
        created_at timestamptz not null default now(), raw_user_meta_data jsonb not null default '{}'::jsonb
      );
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      grant usage on schema auth to anon, authenticated;
      insert into auth.users(id,email,email_confirmed_at,created_at,raw_user_meta_data) values
        ('20000000-0000-4000-8000-000000000001','merchant@example.test',now(),now()-interval '2 months','{}'),
        ('20000000-0000-4000-8000-000000000002','operator@example.test',now(),now()-interval '1 month','{}'),
        ('20000000-0000-4000-8000-000000000003','vendora890@gmail.com',now(),now(),'{}');
    `);
    for (const migration of migrations) await db.exec(readFileSync(`supabase/migrations/${migration}`, 'utf8'));
    // Exercise the isolated Production candidate without adding it to the default migration chain.
    await db.exec(readFileSync('supabase/production-candidates/20261213060000_prod_platform_admin_rpc_repairs.sql', 'utf8'));
    const merchant = '20000000-0000-4000-8000-000000000001';
    const operator = '20000000-0000-4000-8000-000000000002';
    const owner = '20000000-0000-4000-8000-000000000003';
    const setUser = async (id) => db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${id}',false)`);
    const reset = async () => db.exec('reset role');

    await setUser(merchant);
    const orgA = (await db.query("select public.create_merchant_organization('Merchant A') as id")).rows[0].id;
    const storeId = (await db.query(`select public.save_store(null,$1,'A Store','merchant-a-store','A published independent shop',null,'#183d2c','#d4f277','botanical','[{"type":"hero"}]'::jsonb,'','') as id`,[orgA])).rows[0].id;
    await db.query('select public.set_store_publication($1,true)',[storeId]);
    const merchantPlan=(await db.query('select public.merchant_plan_summary() as data')).rows[0].data;
    assert.equal(merchantPlan.plan.code,'starter');
    assert.equal(merchantPlan.plan.monthly_price_minor,0);
    assert.equal(merchantPlan.limits.stores,1);
    assert.equal(merchantPlan.usage.stores,1);
    assert.equal(merchantPlan.subscription.billing_provider,'not_configured');
    await assert.rejects(db.query(`select public.save_store(null,$1,'Second Store','merchant-a-second','Another storefront',null,'#183d2c','#d4f277','botanical','[{"type":"hero"}]'::jsonb,'','')`,[orgA]),/Plan store limit reached/);
    const editedExistingStore=(await db.query(`select public.save_store($1,$2,'A Store','merchant-a-store','An edited existing storefront',null,'#183d2c','#d4f277','botanical','[{"type":"hero"}]'::jsonb,'','') as id`,[storeId,orgA])).rows[0].id;
    assert.equal(editedExistingStore,storeId);
    await reset(); await setUser(operator);
    const orgB = (await db.query("select public.create_merchant_organization('Merchant B') as id")).rows[0].id;
    const storeB = (await db.query(`select public.save_store(null,$1,'B Store','merchant-b-store','A second independent shop',null,'#183d2c','#d4f277','botanical','[{"type":"hero"}]'::jsonb,'','') as id`,[orgB])).rows[0].id;
    await reset();
    await db.query("insert into public.merchant_products(organization_id,store_id,name,price_minor,currency,active) values($1,$2,'Product A',1250,'USD',true),($3,$4,'Product B',2400,'USD',false)",[orgA,storeId,orgB,storeB]);

    await db.query("insert into public.platform_admins(user_id,platform_role,business_id) values($1,'SUPER_ADMIN',null)",[owner]);
    await assert.rejects(db.query("insert into public.platform_admins(user_id,platform_role,business_id) values($1,'SUPER_ADMIN',$2)",[operator,orgA]),/Only the verified designated platform owner/);
    await assert.rejects(db.query("insert into public.platform_admins(user_id,platform_role,business_id) values($1,'PLATFORM_ADMIN',$2)",[operator,orgA]),/platform_roles_have_no_business/);
    await assert.rejects(db.query("insert into public.platform_admins(user_id,platform_role,business_id) values($1,'SUPER_ADMIN',null)",[operator]),/Only the verified designated platform owner/);
    await assert.rejects(db.query("update public.platform_admins set active=false where user_id=$1",[owner]),/protected/);
    await assert.rejects(db.query("delete from public.platform_admins where user_id=$1",[owner]),/cannot be removed/);
    assert.equal((await db.query('select count(*)::int as count from public.organization_members where user_id=$1',[owner])).rows[0].count,0);

    await setUser(owner);
    assert.equal((await db.query('select relrowsecurity from pg_class where oid=\'public.merchant_products\'::regclass')).rows[0].relrowsecurity,true);
    assert.equal((await db.query('select public.platform_my_role() as role')).rows[0].role,'SUPER_ADMIN');
    assert.equal((await db.query('select public.platform_user_is_active() as active')).rows[0].active,true);
    assert.equal((await db.query('select public.platform_admin_product_directory_ready() as ready')).rows[0].ready,true);
    assert.equal((await db.query('select public.platform_organization_is_active($1) as active',[orgA])).rows[0].active,false);
    const overview = (await db.query('select public.platform_overview() as data')).rows[0].data;
    assert.equal(overview.registered_users,3);
    assert.equal(overview.organizations,2);
    assert.equal(overview.stores,2);
    assert.equal(overview.published_stores,1);
    assert.equal(overview.subscriptions,2);
    assert.equal(overview.active_subscriptions,2);
    assert.equal(overview.billing_integration,'not_configured');
    assert.equal(overview.webhook_processing,'not_implemented');
    assert.ok(overview.growth.length > 0);
    const integrations=(await db.query('select public.platform_integrations_overview() as data')).rows[0].data;
    assert.equal(integrations.connections,0);
    assert.deepEqual(integrations.by_provider,[]);
    assert.deepEqual(integrations.recent_syncs,[]);
    assert.equal((await db.query('select count(*)::int as count from public.organization_members where user_id=$1',[owner])).rows[0].count,0);
    assert.equal((await db.query('select count(*)::int as count from public.merchant_products')).rows[0].count,2);

    const tenantRows = (await db.query("select * from public.platform_search_organizations('Merchant',50)")).rows;
    assert.equal(tenantRows.length,2);
    const users = (await db.query("select * from public.platform_search_users('vendora890',20)")).rows;
    assert.equal(users.length,1);
    assert.equal(users[0].user_id,owner);
    assert.equal(users[0].platform_role,'SUPER_ADMIN');
    assert.deepEqual(users[0].memberships,[]);
    assert.equal('encrypted_password' in users[0],false);
    const details = (await db.query('select public.platform_get_organization($1) as data',[orgA])).rows[0].data;
    assert.equal(details.members[0].email,'merchant@example.test');

    await db.query("select public.platform_set_organization_status($1,'suspended','policy review')",[orgA]);
    assert.equal((await db.query("select public.get_published_store('merchant-a-store') as store")).rows[0].store,null);
    assert.equal((await db.query('select * from public.stores where organization_id=$1',[orgA])).rows.length,0);
    await assert.rejects(db.query('select public.set_store_publication($1,false)',[storeId]),/Store not found/);
    await db.query("select public.platform_set_organization_status($1,'active','review complete')",[orgA]);
    assert.equal((await db.query("select public.get_published_store('merchant-a-store') as store")).rows[0].store.name,'A Store');

    await db.query("select public.platform_set_user_status($1,'suspended','fraud review')",[operator]);
    await reset(); await setUser(operator);
    assert.equal((await db.query('select public.platform_user_is_active() as active')).rows[0].active,false);
    assert.equal((await db.query('select public.platform_my_role() as role')).rows[0].role,null);
    assert.equal((await db.query('select * from public.organizations')).rows.length,0);
    assert.equal((await db.query('select * from public.merchant_products')).rows.length,0);
    await assert.rejects(db.query("select public.create_merchant_organization('Not allowed')"),/verified active account/);
    await reset(); await setUser(owner);
    await db.query("select public.platform_set_user_status($1,'active','review complete')",[operator]);
    await db.query("select public.platform_set_admin_access($1,'PLATFORM_ADMIN')",[operator]);
    await reset();
    assert.equal((await db.query('select business_id from public.platform_admins where user_id=$1',[operator])).rows[0].business_id,null);
    await setUser(operator);
    assert.equal((await db.query('select public.platform_my_role() as role')).rows[0].role,'PLATFORM_ADMIN');
    assert.equal((await db.query('select count(*)::int as count from public.organization_members where user_id=$1',[operator])).rows[0].count,1);
    assert.equal((await db.query('select count(*)::int as count from public.merchant_products')).rows[0].count,2);
    await reset(); await setUser(owner);
    assert.equal((await db.query('select public.platform_my_role() as role')).rows[0].role,'SUPER_ADMIN');
    await assert.rejects(db.query('select public.platform_set_admin_access($1,null)',[owner]),/cannot change your own platform access/);
    await assert.rejects(db.query("select public.platform_set_admin_access($1,'SUPER_ADMIN')",[operator]),/Only PLATFORM_ADMIN can be granted/);
    await db.query('select public.platform_set_admin_access($1,null)',[operator]);
    assert.equal((await db.query('select public.platform_my_role() as role')).rows[0].role,'SUPER_ADMIN');

    const plan = (await db.query(`select public.platform_save_plan(null,'studio','Studio plan','Reviewed plan','USD',2900,29000,'{"limits":{"stores":3},"custom_domain":true}'::jsonb,true) as id`)).rows[0].id;
    assert.equal((await db.query('select count(*)::int as count from public.platform_list_plans()')).rows[0].count,5);
    assert.equal((await db.query('select count(*)::int as count from public.platform_list_subscriptions()')).rows[0].count,2);
    assert.equal((await db.query('select count(*)::int as count from public.platform_public_plans()')).rows[0].count,1);
    const plans=(await db.query('select * from public.platform_list_plans()')).rows.map((row)=>row.platform_list_plans);
    const starter=plans.find((item)=>item.code==='starter');
    assert.ok(starter);
    await assert.rejects(db.query("select public.platform_save_plan($1,'starter','Starter','Must stay free','USD',100,0,$2::jsonb,true)",[starter.id,JSON.stringify(starter.entitlements)]),/Free Starter must remain active/);
    await assert.rejects(db.query("select public.platform_assign_organization_plan($1,$2,'standard')",[orgA,plan]),/Paid plan assignment requires/);
    await db.query("select public.platform_assign_organization_plan($1,$2,'trial','QA trial approval',now()+interval '14 days')",[orgA,plan]);
    const assigned=(await db.query('select * from public.platform_list_plan_assignments()')).rows.map((row)=>row.platform_list_plan_assignments).find((item)=>item.organization_id===orgA);
    assert.equal(assigned.plan_code,'studio');
    assert.equal(assigned.assignment_type,'trial');
    assert.equal(assigned.usage.stores,1);
    assert.ok((await db.query("select count(*)::int as count from public.platform_audit_history(100) where (platform_audit_history->>'action')='plan.assigned'")).rows[0].count===1);
    await assert.rejects(db.query("select public.platform_save_plan($1,'bad','Bad','', 'USD',-1,0,'{}'::jsonb,true)",[plan]),/Invalid plan details/);

    await db.query("select public.platform_save_feature_flag('catalog.write','Catalog editing','Merchant product editing capability',true,'approved launch gate')");
    await reset(); await setUser(merchant);
    const trialPlan=(await db.query('select public.merchant_plan_summary() as data')).rows[0].data;
    assert.equal(trialPlan.plan.code,'studio');
    assert.equal(trialPlan.subscription.assignment_type,'trial');
    await assert.rejects(db.query("select public.platform_assign_organization_plan($1,$2,'promotion','not authorized')",[orgA,plan]),/Super administrator access required/);
    await assert.rejects(db.query("select public.platform_save_plan(null,'attacker','Attacker','', 'USD',1,0,'{}'::jsonb,true)"),/Super administrator access required/);
    assert.equal((await db.query("select public.platform_feature_enabled('catalog.write',$1) as enabled",[orgA])).rows[0].enabled,true);
    await reset(); await setUser(owner);
    await db.query("select public.platform_assign_organization_plan($1,$2,'standard')",[orgA,starter.id]);
    await reset(); await setUser(merchant);
    const downgradedPlan=(await db.query('select public.merchant_plan_summary() as data')).rows[0].data;
    assert.equal(downgradedPlan.plan.code,'starter');
    assert.equal(downgradedPlan.usage.stores,1);
    assert.equal((await db.query('select count(*)::int as count from public.stores where organization_id=$1',[orgA])).rows[0].count,1);
    await assert.rejects(db.query(`select public.save_store(null,$1,'Third Store','merchant-a-third','One more storefront',null,'#183d2c','#d4f277','botanical','[{"type":"hero"}]'::jsonb,'','')`,[orgA]),/Plan store limit reached/);
    assert.equal((await db.query("select public.platform_feature_enabled('catalog.write',$1) as enabled",[orgB])).rows[0].enabled,false);
    await assert.rejects(db.query("select public.platform_set_organization_feature($1,'catalog.write',false,'bad actor')",[orgA]),/Super administrator access required/);
    await reset(); await setUser(owner);
    await db.query("select public.platform_set_organization_feature($1,'catalog.write',false,'tenant exception approved')",[orgA]);
    await reset(); await setUser(merchant);
    assert.equal((await db.query("select public.platform_feature_enabled('catalog.write',$1) as enabled",[orgA])).rows[0].enabled,false);
    await reset(); await setUser(owner);
    await db.query("select public.platform_set_organization_feature($1,'catalog.write',true,'temporary pilot approved')",[orgA]);
    await db.query("select public.platform_save_feature_flag('catalog.write','Catalog editing','Merchant product editing capability',false,'global freeze approved')");
    await reset(); await setUser(merchant);
    assert.equal((await db.query("select public.platform_feature_enabled('catalog.write',$1) as enabled",[orgA])).rows[0].enabled,false);
    await reset(); await setUser(owner);
    await db.query("select public.platform_save_feature_flag('catalog.write','Catalog editing','Merchant product editing capability',true,'global gate restored')");

    await reset(); await setUser(merchant);
    const domainId=(await db.query("select public.merchant_request_domain('shop.example.com') as id")).rows[0].id;
    const ownDomains=(await db.query('select * from public.merchant_list_domains()')).rows;
    assert.equal(ownDomains.length,1);
    assert.equal(ownDomains[0].verification_status,'pending_verification');
    assert.match(ownDomains[0].verification_token,/^[a-f0-9]{64}$/);
    await assert.rejects(db.query("select public.merchant_request_domain('not-a-domain')"),/valid fully qualified domain/);
    await assert.rejects(db.query("select public.merchant_request_domain('192.0.2.1')"),/valid fully qualified domain/);
    await assert.rejects(db.query('select * from public.platform_search_domains(null,50)'),/Platform administrator access required/);
    await reset(); await setUser(operator);
    assert.equal((await db.query('select * from public.merchant_list_domains()')).rows.length,0);
    await assert.rejects(db.query("select public.merchant_request_domain('shop.example.com')"),/duplicate key value/);
    await assert.rejects(db.query("select public.merchant_remove_domain($1,'cross tenant request')",[domainId]),/not found/);
    await reset(); await setUser(owner);
    const domainRows=(await db.query("select * from public.platform_search_domains('shop.example.com',50)")).rows;
    assert.equal(domainRows.length,1);
    assert.equal(domainRows[0].organization_id,orgA);
    await db.query("select public.platform_set_domain_block($1,true,'abuse report reviewed')",[domainId]);
    await reset(); await setUser(merchant);
    await assert.rejects(db.query("select public.platform_set_domain_block($1,false,'bad actor')",[domainId]),/Super administrator access required/);
    await reset(); await setUser(owner);
    await db.query("select public.platform_set_domain_block($1,false,'false positive resolved')",[domainId]);
    const domainOverview=(await db.query('select public.platform_domain_overview() as data')).rows[0].data;
    assert.equal(domainOverview.requests,1);
    assert.equal(domainOverview.dns_verification,'not_implemented');
    await reset(); await setUser(merchant);
    assert.equal((await db.query('select * from public.merchant_list_domains()')).rows[0].verification_status,'pending_verification');
    await db.query("select public.merchant_remove_domain($1,'owner requested removal')",[domainId]);
    assert.equal((await db.query('select * from public.merchant_list_domains()')).rows.length,0);
    await assert.rejects(db.query('select * from public.organization_domains'),/permission denied/);
    await reset(); await setUser(owner);
    const events=(await db.query('select * from public.platform_audit_history(50)')).rows.map((row)=>row.platform_audit_history);
    assert.ok(events.length>=6);
    assert.ok(events.some((event)=>event.action==='organization.suspended'));
    assert.ok(events.some((event)=>event.action==='user.suspended'));
    assert.ok(events.some((event)=>event.action==='platform_admin.access_changed'));

    await reset(); await setUser(merchant);
    assert.equal((await db.query('select public.platform_admin_product_directory_ready() as ready')).rows[0].ready,false);
    const ownProductRows=(await db.query('select organization_id,name from public.merchant_products order by name')).rows;
    assert.equal(ownProductRows.length,1);
    assert.equal(ownProductRows[0].organization_id,orgA);
    assert.equal(ownProductRows[0].name,'Product A');
    assert.equal((await db.query('select public.platform_organization_is_active($1) as active',[orgA])).rows[0].active,true);
    assert.equal((await db.query('select public.platform_organization_is_active($1) as active',[orgB])).rows[0].active,false);
    await assert.rejects(db.query('select public.platform_overview()'),/Platform administrator access required/);
    await assert.rejects(db.query('select * from public.platform_list_subscriptions()'),/Platform administrator access required/);
    await assert.rejects(db.query('select public.platform_integrations_overview()'),/Platform administrator access required/);
    await assert.rejects(db.query('select * from public.platform_search_users(null,10)'),/Platform administrator access required/);
    await assert.rejects(db.query("select public.platform_set_organization_status($1,'suspended','bad actor')",[orgB]),/Super administrator access required/);
    await assert.rejects(db.exec("insert into public.platform_admins(user_id,platform_role) values('20000000-0000-4000-8000-000000000001','SUPER_ADMIN')"),/permission denied/);
    await reset(); await db.exec("set role anon; select set_config('request.jwt.claim.sub','',false)");
    const publicPlans=(await db.query('select * from public.platform_public_plans()')).rows.map((row)=>row.platform_public_plans);
    assert.equal(publicPlans.length,1);
    assert.equal(publicPlans[0].code,'starter');
    assert.equal(publicPlans[0].monthly_price_minor,0);
    assert.equal(publicPlans[0].entitlements.limits.stores,1);
    await assert.rejects(db.query('select public.platform_overview()'),/permission denied/);
    await assert.rejects(db.query('select * from public.platform_admins'),/permission denied/);
    await assert.rejects(db.query('select * from public.platform_audit_logs'),/permission denied/);
    await assert.rejects(db.query('select * from public.organization_domains'),/permission denied/);
    await assert.rejects(db.query('select * from public.platform_feature_flags'),/permission denied/);
    await assert.rejects(db.query('select * from public.organization_feature_overrides'),/permission denied/);
    await assert.rejects(db.query('select * from public.merchant_products'),/permission denied/);
  } finally { await db.close(); }
});

test('isolated Production RPC candidate runs against base schema without optional migrations', async () => {
  const db = await PGlite.create({ loadDataDir: await dataDir() });
  try {
    await db.exec(`
      create role anon nologin; create role authenticated nologin; create role service_role nologin;
      create schema auth;
      create table auth.users (id uuid primary key,email character varying(255),email_confirmed_at timestamptz,created_at timestamptz);
      create table public.user_profiles (id uuid primary key,display_name text);
      create table public.platform_user_controls (user_id uuid primary key,status text);
      create table public.platform_admins (user_id uuid primary key,platform_role text,active boolean);
      create table public.organization_members (organization_id uuid,user_id uuid,role text);
      create table public.organizations (id uuid primary key,name text);
      create table public.supplier_connections (id uuid primary key,provider_key text,status text,verified_at timestamptz,enabled boolean);
      create table public.supplier_sync_runs (id uuid primary key,connection_id uuid,started_at timestamptz,operation text,status text,safe_error text);
      create function public.platform_require_admin() returns void language plpgsql as $$ begin return; end $$;
      insert into auth.users values ('30000000-0000-4000-8000-000000000001','owner@example.test',now(),now());
      insert into public.user_profiles values ('30000000-0000-4000-8000-000000000001','Owner');
      insert into public.organizations values ('40000000-0000-4000-8000-000000000001','Tenant');
      insert into public.organization_members values ('40000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','owner');
      insert into public.supplier_connections values ('50000000-0000-4000-8000-000000000001','sample','connected',now(),true);
      insert into public.supplier_sync_runs values ('60000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000001',now(),'catalog','success',null);
    `);
    await db.exec(readFileSync('supabase/production-candidates/20261213060000_prod_platform_admin_rpc_repairs.sql', 'utf8'));
    const user = (await db.query("select * from public.platform_search_users('owner@example.test',10)")).rows[0];
    assert.equal(user.email,'owner@example.test');
    assert.deepEqual(user.memberships,[{organization_id:'40000000-0000-4000-8000-000000000001',organization_name:'Tenant',role:'owner'}]);
    const integrations = (await db.query('select public.platform_integrations_overview() as data')).rows[0].data;
    assert.equal(integrations.connections,1);
    assert.equal(integrations.recent_syncs[0].id,'60000000-0000-4000-8000-000000000001');
    const optionalDomainObjects=(await db.query("select to_regclass('public.organization_domains') as domains,to_regprocedure('public.platform_search_domains(text,integer)') as domain_rpc")).rows[0];
    assert.equal(optionalDomainObjects.domains,null);
    assert.equal(optionalDomainObjects.domain_rpc,null);
    assert.equal((await db.query("select has_function_privilege('authenticated','public.platform_search_users(text,integer)','execute') as auth_execute,has_function_privilege('anon','public.platform_search_users(text,integer)','execute') as anon_execute")).rows[0].auth_execute,true);
    assert.equal((await db.query("select has_function_privilege('anon','public.platform_search_users(text,integer)','execute') as anon_execute")).rows[0].anon_execute,false);
  } finally { await db.close(); }
});
