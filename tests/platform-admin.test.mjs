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
  '20261213030000_domains_and_feature_flags.sql', '20261213040000_platform_admin_product_read.sql',
  '20261213050000_fix_platform_admin_rpc_query_errors.sql',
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
    const merchant = '20000000-0000-4000-8000-000000000001';
    const operator = '20000000-0000-4000-8000-000000000002';
    const owner = '20000000-0000-4000-8000-000000000003';
    const setUser = async (id) => db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${id}',false)`);
    const reset = async () => db.exec('reset role');

    await setUser(merchant);
    const orgA = (await db.query("select public.create_merchant_organization('Merchant A') as id")).rows[0].id;
    const storeId = (await db.query(`select public.save_store(null,$1,'A Store','merchant-a-store','A published independent shop',null,'#183d2c','#d4f277','botanical','[{"type":"hero"}]'::jsonb,'','') as id`,[orgA])).rows[0].id;
    await db.query('select public.set_store_publication($1,true)',[storeId]);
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
    assert.equal(overview.subscriptions,0);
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

    const plan = (await db.query(`select public.platform_save_plan(null,'studio','Studio plan','Reviewed plan','USD',2900,29000,'{"stores":3,"custom_domain":true}'::jsonb,true) as id`)).rows[0].id;
    assert.equal((await db.query('select count(*)::int as count from public.platform_list_plans()')).rows[0].count,1);
    assert.equal((await db.query('select count(*)::int as count from public.platform_list_subscriptions()')).rows[0].count,0);
    await assert.rejects(db.query("select public.platform_save_plan($1,'bad','Bad','', 'USD',-1,0,'{}'::jsonb,true)",[plan]),/Invalid plan details/);

    await db.query("select public.platform_save_feature_flag('catalog.write','Catalog editing','Merchant product editing capability',true,'approved launch gate')");
    await reset(); await setUser(merchant);
    assert.equal((await db.query("select public.platform_feature_enabled('catalog.write',$1) as enabled",[orgA])).rows[0].enabled,true);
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
    await assert.rejects(db.query('select public.platform_overview()'),/permission denied/);
    await assert.rejects(db.query('select * from public.platform_admins'),/permission denied/);
    await assert.rejects(db.query('select * from public.platform_audit_logs'),/permission denied/);
    await assert.rejects(db.query('select * from public.organization_domains'),/permission denied/);
    await assert.rejects(db.query('select * from public.platform_feature_flags'),/permission denied/);
    await assert.rejects(db.query('select * from public.organization_feature_overrides'),/permission denied/);
    await assert.rejects(db.query('select * from public.merchant_products'),/permission denied/);
  } finally { await db.close(); }
});
