import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { dataDir } from '@electric-sql/pglite-prepopulatedfs';

test('migration enforces tenant isolation, grants, verification and atomic onboarding', async () => {
  const db = await PGlite.create({ loadDataDir: await dataDir() });
  try {
    // Approximate relevant Supabase roles, default privileges and auth.uid(). This
    // does not replace testing against the real Supabase stack and PostgREST.
    await db.exec(`
      create role anon nologin; create role authenticated nologin;
      create schema auth;
      create table auth.users (id uuid primary key, email_confirmed_at timestamptz, raw_user_meta_data jsonb not null default '{}'::jsonb);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      grant usage on schema auth to anon, authenticated;
      alter default privileges in schema public grant all on tables to anon, authenticated;
      insert into auth.users values
        ('00000000-0000-4000-8000-000000000001', now()),
        ('00000000-0000-4000-8000-000000000002', now()),
        ('00000000-0000-4000-8000-000000000003', null),
        ('00000000-0000-4000-8000-000000000004', now());
    `);
    await db.exec(readFileSync('supabase/migrations/20261209000000_foundation.sql', 'utf8'));
    await db.exec(readFileSync('supabase/migrations/20261209000001_restrict_client_privileges.sql', 'utf8'));
    await db.exec(readFileSync('supabase/migrations/20261209000002_initial_onboarding.sql', 'utf8'));
    await db.exec("update auth.users set raw_user_meta_data = '{\"display_name\":\"Existing User\"}' where id = '00000000-0000-4000-8000-000000000001'");
    await db.exec(readFileSync('supabase/migrations/20261212194925_user_profiles.sql', 'utf8'));
    const asUser = async id => { await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${id}', false)`); };
    const admin = async () => db.exec('reset role');
    const one = '00000000-0000-4000-8000-000000000001';
    const two = '00000000-0000-4000-8000-000000000002';
    const three = '00000000-0000-4000-8000-000000000003';
    const four = '00000000-0000-4000-8000-000000000004';

    // Migration backfills existing Auth users.
    const backfilled = await db.query(
      'select id, display_name from public.user_profiles order by id'
    );
    assert.equal(backfilled.rows.length, 4);
    assert.equal(backfilled.rows.find(row => row.id === one).display_name, 'Existing User');
    assert.equal(backfilled.rows.find(row => row.id === two).display_name, null);

    // New Auth users receive a profile automatically through the Auth trigger.
    const five = '00000000-0000-4000-8000-000000000005';
    await db.query(
      "insert into auth.users (id, email_confirmed_at, raw_user_meta_data) values ($1, now(), $2::jsonb)",
      [five, JSON.stringify({ display_name: 'New User' })]
    );
    const created = await db.query(
      'select id, display_name from public.user_profiles where id = $1',
      [five]
    );
    assert.equal(created.rows.length, 1);
    assert.equal(created.rows[0].display_name, 'New User');

    // Profiles are private and users can update only their own editable fields.
    await asUser(one);
    assert.equal((await db.query('select * from public.user_profiles')).rows.length, 1);
    assert.equal((await db.query('select * from public.user_profiles where id = $1', [two])).rows.length, 0);
    await db.query(
      "update public.user_profiles set display_name = 'Updated Name' where id = $1",
      [one]
    );
    assert.equal(
      (await db.query('select display_name from public.user_profiles where id = $1', [one])).rows[0].display_name,
      'Updated Name'
    );
    assert.equal(
      (await db.query('update public.user_profiles set display_name = $1 where id = $2 returning id', ['Intrusion', two])).rows.length,
      0
    );
    await assert.rejects(
      db.exec("update public.user_profiles set id = '00000000-0000-4000-8000-000000000005'"),
      /permission denied/
    );
    await assert.rejects(
      db.exec('update public.user_profiles set updated_at = now()'),
      /permission denied/
    );
    await assert.rejects(
      db.exec("insert into public.user_profiles (id) values ('00000000-0000-4000-8000-000000000005')"),
      /permission denied/
    );
    await assert.rejects(db.exec('delete from public.user_profiles'), /permission denied/);
    await assert.rejects(db.exec('truncate public.user_profiles'), /permission denied/);

    await admin();
    await db.exec("set role anon; select set_config('request.jwt.claim.sub', '', false)");
    await assert.rejects(db.query('select * from public.user_profiles'), /permission denied/);
    await admin();

    await asUser(one);
    const firstId = (await db.query("select public.create_merchant_organization('First business') as id")).rows[0].id;
    await assert.rejects(db.query("select public.create_merchant_organization('Duplicate')"), /different business details/);
    await admin(); await asUser(two);
    await db.query("select public.create_merchant_organization('Second business')");
    for (const table of ['organizations', 'organization_members', 'merchant_profiles']) {
      const rows = await db.query(`select * from public.${table}`);
      assert.equal(rows.rows.length, 1, `${table}: only one tenant's row is visible`);
      await assert.rejects(db.exec(`truncate public.${table} cascade`), /permission denied/);
      await assert.rejects(db.exec(`delete from public.${table}`), /permission denied/);
    }
    assert.equal((await db.query('select name from public.organizations')).rows[0].name, 'Second business');
    assert.equal((await db.query('select * from public.organizations where id = $1', [firstId])).rows.length, 0);
    assert.equal((await db.query('select * from public.merchant_profiles where organization_id = $1', [firstId])).rows.length, 0);
    await assert.rejects(db.exec("update public.organization_members set role = 'owner'"), /permission denied/);
    await assert.rejects(db.exec("insert into public.organizations(name) values ('Injected')"), /permission denied/);
    await admin(); await asUser(three);
    await assert.rejects(db.query("select public.create_merchant_organization('Unverified')"), /verified account/);
    await admin(); await db.exec("set role anon; select set_config('request.jwt.claim.sub', '', false)");
    await assert.rejects(db.query('select * from public.organizations'), /permission denied/);
    await assert.rejects(db.query("select public.create_merchant_organization('Anonymous')"), /permission denied/);
    // Force the last step to fail; all prior inserts in the function must roll back.
    await admin(); await db.exec(`create function public.fail_profile() returns trigger language plpgsql as $$ begin raise exception 'forced failure'; end $$;
      create trigger fail_profile before insert on public.merchant_profiles for each row execute function public.fail_profile();`);
    await asUser(four);
    await assert.rejects(db.query("select public.create_merchant_organization('Must roll back')"), /forced failure/);
    await admin();
    assert.equal((await db.query("select count(*)::int as count from public.organizations where name = 'Must roll back'")).rows[0].count, 0);
    assert.equal((await db.query(`select count(*)::int as count from public.organization_members where user_id = '${four}'`)).rows[0].count, 0);
    const props = await db.query("select prosecdef, proconfig, has_function_privilege('anon', oid, 'execute') as anon_execute, has_function_privilege('authenticated', oid, 'execute') as auth_execute from pg_proc where oid = 'public.create_merchant_organization(text)'::regprocedure");
    assert.equal(props.rows[0].prosecdef, true);
    assert.deepEqual(props.rows[0].proconfig, ['search_path=""']);
    assert.equal(props.rows[0].anon_execute, false);
    assert.equal(props.rows[0].auth_execute, true);
  } finally { await db.close(); }
});

test('phase-two stores are private until published and supplier records remain tenant scoped', async () => {
  const db = await PGlite.create({ loadDataDir: await dataDir() });
  try {
    await db.exec(`
      create role anon nologin; create role authenticated nologin;
      create schema auth;
      create table auth.users (id uuid primary key, email_confirmed_at timestamptz, raw_user_meta_data jsonb not null default '{}'::jsonb);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      grant usage on schema auth to anon, authenticated;
      insert into auth.users(id,email_confirmed_at) values
        ('10000000-0000-4000-8000-000000000001',now()),
        ('10000000-0000-4000-8000-000000000002',now());
    `);
    for (const file of [
      '20261209000000_foundation.sql', '20261209000001_restrict_client_privileges.sql',
      '20261209000002_initial_onboarding.sql', '20261212210000_phase_two_stores_suppliers.sql',
    ]) await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'));
    const userA = '10000000-0000-4000-8000-000000000001';
    const userB = '10000000-0000-4000-8000-000000000002';
    const setUser = async (id) => db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${id}', false)`);
    const reset = async () => db.exec('reset role');
    await setUser(userA);
    const orgA = (await db.query("select public.create_merchant_organization('Merchant Alpha') as id")).rows[0].id;
    const storeId = (await db.query(`select public.save_store(null, $1, 'Alpha Shop', 'alpha-shop', 'A small independent shop', null, '#183d2c', '#d4f277', 'botanical', '[{"type":"hero"},{"type":"featured-products"}]'::jsonb, '', '') as id`, [orgA])).rows[0].id;
    assert.equal((await db.query("select public.get_published_store('alpha-shop') as store")).rows[0].store, null);
    await db.query('select public.set_store_publication($1, true)', [storeId]);
    const published = (await db.query("select public.get_published_store('alpha-shop') as store")).rows[0].store;
    assert.equal(published.name, 'Alpha Shop');
    assert.equal(published.slug, 'alpha-shop');
    assert.equal('organization_id' in published, false);
    assert.equal('created_by' in published, false);
    assert.equal((await db.query('select * from public.supplier_connections')).rows.length, 0);
    await reset(); await setUser(userB);
    const orgB = (await db.query("select public.create_merchant_organization('Merchant Beta') as id")).rows[0].id;
    await reset();
    await db.query(`insert into public.supplier_connections (organization_id,provider_key,display_name,supplier_type)
      values ($1,'test_supplier','Test Supplier','custom'),($2,'test_supplier','Test Supplier','custom')`, [orgA, orgB]);
    const connectionA = (await db.query("select id from public.supplier_connections where organization_id=$1", [orgA])).rows[0].id;
    await db.query(`insert into public.supplier_products (organization_id,connection_id,external_product_id,name)
      values ($1,$2,'external-product-1','Normalized product')`, [orgA, connectionA]);
    await assert.rejects(db.query(`insert into public.supplier_products (organization_id,connection_id,external_product_id,name)
      values ($1,$2,'external-product-1','Duplicate')`, [orgA, connectionA]), /unique constraint/);
    const connectionIds = (await db.query('select id from public.supplier_connections order by organization_id')).rows;
    assert.equal(connectionIds.length, 2);
    await setUser(userA);
    assert.equal((await db.query('select * from public.stores')).rows.length, 1);
    assert.equal((await db.query('select * from public.supplier_connections')).rows.length, 1);
    assert.equal((await db.query('select * from public.supplier_products')).rows.length, 1);
    await assert.rejects(db.exec("insert into public.supplier_connections (organization_id,provider_key,display_name,supplier_type) values ('10000000-0000-4000-8000-000000000002','bad_provider','Nope','custom')"), /permission denied/);
    await reset(); await setUser(userB);
    assert.equal((await db.query('select * from public.stores')).rows.length, 0);
    assert.equal((await db.query('select * from public.supplier_connections')).rows.length, 1);
    assert.equal((await db.query('select * from public.supplier_products')).rows.length, 0);
    await reset(); await db.exec("set role anon; select set_config('request.jwt.claim.sub', '', false)");
    assert.equal((await db.query("select public.get_published_store('alpha-shop') as store")).rows[0].store.name, 'Alpha Shop');
    await assert.rejects(db.query('select * from public.stores'), /permission denied/);
    for (const table of ['stores', 'supplier_connections', 'merchant_products', 'supplier_products', 'supplier_variants', 'supplier_product_mappings', 'supplier_inventory', 'supplier_sync_runs']) {
      const result = await db.query(`select relrowsecurity from pg_class where oid='public.${table}'::regclass`);
      assert.equal(result.rows[0].relrowsecurity, true, `${table} has RLS enabled`);
    }
    const columns = (await db.query("select column_name from information_schema.columns where table_schema='public' and table_name='supplier_connections'")).rows.map((row) => row.column_name);
    assert.equal(columns.some((name) => /token|secret|credential|api_key/i.test(name)), false);
  } finally { await db.close(); }
});
