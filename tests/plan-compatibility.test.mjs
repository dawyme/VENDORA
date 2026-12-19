import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { dataDir } from '@electric-sql/pglite-prepopulatedfs';
import { hasEnforceableStoreEntitlement, hasProvisionedFreeStarter, isMissingRpc } from '../lib/plan-availability.mjs';

const migrationsBefore600 = [
  '20261209000000_foundation.sql', '20261209000001_restrict_client_privileges.sql',
  '20261209000002_initial_onboarding.sql', '20261211000000_restrict_rls_auto_enable_execution.sql',
  '20261212000000_lock_down_public_default_privileges.sql', '20261212194925_user_profiles.sql',
  '20261212210000_phase_two_stores_suppliers.sql', '20261213024501_platform_admin_console.sql',
];

test('missing-RPC detection is specific and entitlement checks fail closed', () => {
  assert.equal(isMissingRpc({ code: 'PGRST202', message: 'Could not find the function public.merchant_plan_summary in the schema cache' }, 'merchant_plan_summary'), true);
  assert.equal(isMissingRpc({ code: '42883', message: 'function platform_list_plans() does not exist' }, 'merchant_plan_summary'), false);
  assert.equal(isMissingRpc({ code: 'P0001', message: 'merchant_plan_summary failed internally' }, 'merchant_plan_summary'), false);
  assert.equal(hasProvisionedFreeStarter([]), false);
  assert.equal(hasProvisionedFreeStarter([{ code: 'starter', name: 'Starter', currency: 'USD', monthly_price_minor: 0, annual_price_minor: 0, entitlements: { limits: { organizations: 1, stores: 1 } } }]), true);
  assert.equal(hasProvisionedFreeStarter([{ code: 'starter', name: 'Starter', currency: 'USD', monthly_price_minor: 100, annual_price_minor: 0, entitlements: { limits: { organizations: 1, stores: 1 } } }]), false);
  assert.equal(hasEnforceableStoreEntitlement({ organization_id: 'org', limits: { stores: 1 } }), true);
  assert.equal(hasEnforceableStoreEntitlement({ organization_id: 'org', limits: {} }), false);
  assert.equal(hasEnforceableStoreEntitlement(null), false);
});

test('pre-migration-600 schema has no Starter RPC/assignment and remains safe for legacy merchant auth', async () => {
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
      insert into auth.users(id,email,email_confirmed_at,created_at,raw_user_meta_data)
      values ('30000000-0000-4000-8000-000000000001','merchant@example.test',now(),now(),'{}');
    `);
    for (const migration of migrationsBefore600) await db.exec(readFileSync(`supabase/migrations/${migration}`, 'utf8'));

    for (const rpc of ['merchant_plan_summary', 'platform_public_plans']) {
      await assert.rejects(db.query(`select public.${rpc}()`), (error) => {
        assert.equal(error.code, '42883');
        assert.equal(isMissingRpc(error, rpc), true);
        return true;
      });
    }
    assert.equal((await db.query("select to_regclass('public.platform_plans') as table_name" )).rows[0].table_name, 'platform_plans');
    assert.equal((await db.query("select to_regprocedure('public.enforce_organization_store_limit()') as trigger_fn")).rows[0].trigger_fn, null);

    await db.exec("select set_config('request.jwt.claim.sub','30000000-0000-4000-8000-000000000001',false)");
    assert.equal((await db.query('select public.platform_user_is_active() as active')).rows[0].active, true);
    assert.equal((await db.query('select public.platform_my_role() as role')).rows[0].role, null);
    const organizationId = (await db.query("select public.create_merchant_organization('Legacy Merchant') as id")).rows[0].id;
    assert.ok(organizationId);
    assert.equal((await db.query('select count(*)::int as count from public.organization_members where organization_id=$1',[organizationId])).rows[0].count,1);
    assert.equal((await db.query('select count(*)::int as count from public.platform_subscriptions where organization_id=$1',[organizationId])).rows[0].count,0);
    const storeId = (await db.query(`select public.save_store(null,$1,'Legacy Store','legacy-store','An existing store',null,'#183d2c','#d4f277','botanical','[{"type":"hero"}]'::jsonb,'','') as id`,[organizationId])).rows[0].id;
    await db.exec('set role authenticated');
    await assert.rejects(db.query("insert into public.stores (organization_id,name,slug) values ($1,'Direct Insert','direct-insert')",[organizationId]), /permission denied/);
    await db.exec('reset role');

    // The follow-up guard can be installed without migration 600: direct RPC
    // inserts are denied, while updates to existing merchant records still work.
    await db.exec(readFileSync('supabase/migrations/20261214132823_fail_closed_store_creation.sql', 'utf8'));
    await db.exec('set role authenticated');
    await assert.rejects(db.query(`select public.save_store(null,$1,'Blocked Store','blocked-store','Must not be inserted',null,'#183d2c','#d4f277','botanical','[{"type":"hero"}]'::jsonb,'','')`,[organizationId]), /Plan entitlement enforcement unavailable/);
    assert.equal((await db.query(`select public.save_store($1,$2,'Legacy Store','legacy-store','Edited existing store',null,'#183d2c','#d4f277','botanical','[{"type":"hero"}]'::jsonb,'','') as id`,[storeId,organizationId])).rows[0].id,storeId);
    await db.exec('reset role');
    assert.equal((await db.query('select count(*)::int as count from public.stores where organization_id=$1',[organizationId])).rows[0].count,1);

    // Simulate a valid summary without migration 600's trigger. Migration 700's
    // own lock/count check allows in-limit direct calls and blocks the next insert.
    await db.exec(`create function public.merchant_plan_summary() returns jsonb language sql stable as $$
      select jsonb_build_object('organization_id','${organizationId}','limits',jsonb_build_object('stores',2))
    $$`);
    await db.exec('set role authenticated');
    await assert.rejects(db.query(`select public.save_store(null,$1,'Invalid Entitlement','invalid-entitlement','Must be rejected',null,'#183d2c','#d4f277','botanical','[{"type":"hero"}]'::jsonb,'','')`,[organizationId]), /Plan entitlement enforcement unavailable/);
    await db.exec('reset role');
    await db.exec(`create or replace function public.merchant_plan_summary() returns jsonb language sql stable as $$
      select jsonb_build_object('organization_id','${organizationId}','plan',jsonb_build_object('id','30000000-0000-4000-8000-000000000099','code','legacy'),'limits',jsonb_build_object('stores',2))
    $$`);
    await db.exec('set role authenticated');
    await db.query(`select public.save_store(null,$1,'Within Limit','within-limit','Allowed by the verified limit',null,'#183d2c','#d4f277','botanical','[{"type":"hero"}]'::jsonb,'','')`,[organizationId]);
    await assert.rejects(db.query(`select public.save_store(null,$1,'Over Limit','over-limit','Must be rejected',null,'#183d2c','#d4f277','botanical','[{"type":"hero"}]'::jsonb,'','')`,[organizationId]), /Plan store limit reached/);
    await db.exec('reset role');
    assert.equal((await db.query('select count(*)::int as count from public.stores where organization_id=$1',[organizationId])).rows[0].count,2);
  } finally { await db.close(); }
});

test('app gates Starter advertising/onboarding and new store creation on verified entitlement', () => {
  const actions = readFileSync('app/actions.ts', 'utf8');
  const signup = readFileSync('app/signup/page.tsx', 'utf8');
  const pricing = readFileSync('app/pricing/page.tsx', 'utf8');
  assert.match(actions, /readFreeStarterProvisioning\(client\)/);
  assert.match(actions, /if \(!starterProvisioned\).*No organization was created/s);
  assert.match(signup, /starterProvisioned \? .*Free Starter/s);
  assert.match(pricing, /hasProvisionedFreeStarter\(plans\)/);
  assert.match(pricing, /starterProvisioned \? '\/signup' : '\/login'/);
  const creationGuard = actions.indexOf('if (!storeId) {');
  const entitlementRead = actions.indexOf("client.rpc('merchant_plan_summary')", creationGuard);
  const saveStoreCall = actions.indexOf("client.rpc('save_store',", creationGuard);
  assert.ok(creationGuard >= 0 && entitlementRead > creationGuard && saveStoreCall > entitlementRead,
    'new store creation must verify entitlements before save_store');

  const walk = (directory) => readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = `${directory}/${entry.name}`;
    return entry.isDirectory() ? walk(path) : /\.(ts|tsx|js|mjs)$/.test(entry.name) ? [path] : [];
  });
  const appSource = walk('app').map((path) => readFileSync(path, 'utf8')).join('\n');
  assert.doesNotMatch(appSource, /\.from\(['"]stores['"]\)\s*\.(?:insert|upsert)/i,
    'application code must not insert stores directly through PostgREST');
  const migrationSource = readdirSync('supabase/migrations').filter((name) => name.endsWith('.sql'))
    .map((name) => readFileSync(`supabase/migrations/${name}`, 'utf8')).join('\n');
  const storeInsertFunctions = [...migrationSource.matchAll(/create(?: or replace)? function public\.([a-z0-9_]+)[\s\S]*?\$\$;/gi)]
    .filter((match) => /insert into public\.stores/i.test(match[0])).map((match) => match[1]);
  assert.ok(storeInsertFunctions.length > 0);
  assert.deepEqual([...new Set(storeInsertFunctions)], ['save_store'],
    'save_store must remain the sole database function inserting stores');
});
