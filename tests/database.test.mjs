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
      create table auth.users (id uuid primary key, email_confirmed_at timestamptz);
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
    const asUser = async id => { await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${id}', false)`); };
    const admin = async () => db.exec('reset role');
    const one = '00000000-0000-4000-8000-000000000001';
    const two = '00000000-0000-4000-8000-000000000002';
    const three = '00000000-0000-4000-8000-000000000003';
    const four = '00000000-0000-4000-8000-000000000004';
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
