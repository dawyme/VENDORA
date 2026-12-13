import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { dataDir } from '@electric-sql/pglite-prepopulatedfs';

const migrations = [
  '20261209000000_foundation.sql', '20261209000001_restrict_client_privileges.sql',
  '20261209000002_initial_onboarding.sql', '20261212194925_user_profiles.sql',
  '20261212210000_phase_two_stores_suppliers.sql', '20261212220000_platform_admin_console.sql',
];

test('platform control plane enforces SUPER_ADMIN isolation, tenant/user controls and audit', async () => {
  const db = await PGlite.create({ loadDataDir: await dataDir() });
  try {
    await db.exec(`
      create role anon nologin; create role authenticated nologin;
      create schema auth;
      create table auth.users (
        id uuid primary key, email text unique not null, email_confirmed_at timestamptz,
        created_at timestamptz not null default now(), raw_user_meta_data jsonb not null default '{}'::jsonb
      );
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      grant usage on schema auth to anon, authenticated;
      insert into auth.users(id,email,email_confirmed_at,created_at,raw_user_meta_data) values
        ('20000000-0000-4000-8000-000000000001','merchant@example.test',now(),now()-interval '2 months','{}'),
        ('20000000-0000-4000-8000-000000000002','operator@example.test',now(),now()-interval '1 month','{}'),
        ('20000000-0000-4000-8000-000000000003','christopher@example.test',now(),now(),'{}');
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
    await reset();

    await db.query("insert into public.platform_admins(user_id,platform_role,business_id) values($1,'SUPER_ADMIN',null)",[owner]);
    await assert.rejects(db.query("insert into public.platform_admins(user_id,platform_role,business_id) values($1,'SUPER_ADMIN',$2)",[operator,orgA]),/platform_roles_have_no_business/);
    await assert.rejects(db.query("insert into public.platform_admins(user_id,platform_role,business_id) values($1,'PLATFORM_ADMIN',$2)",[operator,orgA]),/platform_roles_have_no_business/);
    assert.equal((await db.query('select count(*)::int as count from public.organization_members where user_id=$1',[owner])).rows[0].count,0);

    await setUser(owner);
    assert.equal((await db.query('select public.platform_my_role() as role')).rows[0].role,'SUPER_ADMIN');
    assert.equal((await db.query('select public.platform_user_is_active() as active')).rows[0].active,true);
    assert.equal((await db.query('select public.platform_organization_is_active($1) as active',[orgA])).rows[0].active,false);
    const overview = (await db.query('select public.platform_overview() as data')).rows[0].data;
    assert.equal(overview.registered_users,3);
    assert.equal(overview.organizations,2);
    assert.equal(overview.stores,1);
    assert.equal(overview.published_stores,1);
    assert.equal(overview.subscriptions,0);
    assert.equal(overview.billing_integration,'not_configured');
    assert.equal(overview.webhook_processing,'not_implemented');
    assert.ok(overview.growth.length > 0);
    assert.equal((await db.query('select count(*)::int as count from public.organization_members where user_id=$1',[owner])).rows[0].count,0);

    const tenantRows = (await db.query("select * from public.platform_search_organizations('Merchant',50)")).rows;
    assert.equal(tenantRows.length,2);
    const users = (await db.query("select * from public.platform_search_users('christopher',20)")).rows;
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
    await assert.rejects(db.query("select public.create_merchant_organization('Not allowed')"),/verified active account/);
    await reset(); await setUser(owner);
    await db.query("select public.platform_set_user_status($1,'active','review complete')",[operator]);
    await db.query("select public.platform_set_admin_access($1,'PLATFORM_ADMIN')",[operator]);
    await reset();
    assert.equal((await db.query('select business_id from public.platform_admins where user_id=$1',[operator])).rows[0].business_id,null);
    await setUser(operator);
    assert.equal((await db.query('select public.platform_my_role() as role')).rows[0].role,'PLATFORM_ADMIN');
    assert.equal((await db.query('select count(*)::int as count from public.organization_members where user_id=$1',[operator])).rows[0].count,1);
    await reset(); await setUser(owner);
    assert.equal((await db.query('select public.platform_my_role() as role')).rows[0].role,'SUPER_ADMIN');
    await assert.rejects(db.query('select public.platform_set_admin_access($1,null)',[owner]),/cannot change your own platform access/);
    await db.query('select public.platform_set_admin_access($1,null)',[operator]);
    assert.equal((await db.query('select public.platform_my_role() as role')).rows[0].role,'SUPER_ADMIN');

    const plan = (await db.query(`select public.platform_save_plan(null,'studio','Studio plan','Reviewed plan','USD',2900,29000,'{"stores":3,"custom_domain":true}'::jsonb,true) as id`)).rows[0].id;
    assert.equal((await db.query('select count(*)::int as count from public.platform_list_plans()')).rows[0].count,1);
    assert.equal((await db.query('select count(*)::int as count from public.platform_list_subscriptions()')).rows[0].count,0);
    await assert.rejects(db.query("select public.platform_save_plan($1,'bad','Bad','', 'USD',-1,0,'{}'::jsonb,true)",[plan]),/Invalid plan details/);
    const events=(await db.query('select * from public.platform_audit_history(50)')).rows.map((row)=>row.platform_audit_history);
    assert.ok(events.length>=6);
    assert.ok(events.some((event)=>event.action==='organization.suspended'));
    assert.ok(events.some((event)=>event.action==='user.suspended'));
    assert.ok(events.some((event)=>event.action==='platform_admin.access_changed'));

    await reset(); await setUser(merchant);
    assert.equal((await db.query('select public.platform_organization_is_active($1) as active',[orgA])).rows[0].active,true);
    assert.equal((await db.query('select public.platform_organization_is_active($1) as active',[orgB])).rows[0].active,false);
    await assert.rejects(db.query('select public.platform_overview()'),/Platform administrator access required/);
    await assert.rejects(db.query('select * from public.platform_list_subscriptions()'),/Platform administrator access required/);
    await assert.rejects(db.query("select public.platform_set_organization_status($1,'suspended','bad actor')",[orgB]),/Super administrator access required/);
    await assert.rejects(db.exec("insert into public.platform_admins(user_id,platform_role) values('20000000-0000-4000-8000-000000000001','SUPER_ADMIN')"),/permission denied/);
    await reset(); await db.exec("set role anon; select set_config('request.jwt.claim.sub','',false)");
    await assert.rejects(db.query('select public.platform_overview()'),/permission denied/);
    await assert.rejects(db.query('select * from public.platform_admins'),/permission denied/);
    await assert.rejects(db.query('select * from public.platform_audit_logs'),/permission denied/);
  } finally { await db.close(); }
});
