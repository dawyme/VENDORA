import { test } from 'node:test';
import assert from 'node:assert/strict';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, readFile, rm } from 'node:fs/promises';

// Dedicated local PostgreSQL, never a URL or hosted database supplied by the environment.
async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitForLock(admin, pid) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const { rows } = await admin.query('select wait_event_type from pg_stat_activity where pid = $1', [pid]);
    if (rows[0]?.wait_event_type === 'Lock') return;
    await sleep(20);
  }
  throw new Error('Second session did not block on a PostgreSQL lock');
}
const migrations = ['20261209000000_foundation.sql', '20261209000001_restrict_client_privileges.sql', '20261209000002_initial_onboarding.sql'];
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('two-session PostgreSQL onboarding: isolation, conflicts, rollback and retry', { timeout: 120000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vendora-test-postgres-'));
  const port = await freePort();
  const database = new EmbeddedPostgres({ databaseDir: path.join(dir, 'data'), user: 'postgres', password: 'local-disposable-test', port, persistent: false, postgresFlags: ['-c', 'listen_addresses=127.0.0.1'], onLog: () => {}, onError: () => {} });
  const clients = [];
  let started = false;
  const connect = async (name = 'postgres') => {
    const client = new pg.Client({ host: '127.0.0.1', port, database: name, user: 'postgres', password: 'local-disposable-test', connectionTimeoutMillis: 5000 });
    clients.push(client); await client.connect(); return client;
  };
  try {
    await database.initialise(); await database.start(); started = true;
    const admin = await connect();
    const a = await connect(); const b = await connect();
    await admin.query(`create role anon nologin; create role authenticated nologin;
      create schema auth; create table auth.users (id uuid primary key, email_confirmed_at timestamptz);
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      grant usage on schema auth to anon, authenticated;
      alter default privileges in schema public grant all on tables to anon, authenticated;`);
    const load = async file => readFile(`supabase/migrations/${file}`, 'utf8');
    await t.test('all three migrations apply in order to a pristine database and isolate onboarding records', async () => {
      await admin.query('create database vendora_clean');
      const clean = await connect('vendora_clean');
      await clean.query(`create schema auth; create table auth.users (id uuid primary key, email_confirmed_at timestamptz);
        create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
        grant usage on schema auth to anon, authenticated;
        alter default privileges in schema public grant all on tables to anon, authenticated;`);
      assert.equal((await clean.query("select count(*)::int as n from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p')")).rows[0].n, 0);
      for (const file of migrations) {
        await clean.query('begin');
        try { await clean.query(await load(file)); await clean.query('commit'); }
        catch (error) { await clean.query('rollback'); throw error; }
      }
      const tables = await clean.query("select relname, relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' order by relname");
      assert.deepEqual(tables.rows.map(row => row.relname), ['initial_merchant_onboardings', 'merchant_profiles', 'organization_members', 'organizations']);
      assert.ok(tables.rows.every(row => row.relrowsecurity));
      const privileges = await clean.query(`select
        has_table_privilege('anon','public.initial_merchant_onboardings','select') as anon_select,
        has_table_privilege('authenticated','public.initial_merchant_onboardings','select') as auth_select,
        has_table_privilege('authenticated','public.initial_merchant_onboardings','insert') as auth_insert,
        has_table_privilege('authenticated','public.initial_merchant_onboardings','update') as auth_update,
        has_table_privilege('authenticated','public.initial_merchant_onboardings','delete') as auth_delete,
        has_table_privilege('authenticated','public.initial_merchant_onboardings','truncate') as auth_truncate,
        has_table_privilege('authenticated','public.initial_merchant_onboardings','references') as auth_references,
        has_table_privilege('authenticated','public.initial_merchant_onboardings','trigger') as auth_trigger`);
      assert.deepEqual(privileges.rows[0], { anon_select: false, auth_select: true, auth_insert: false, auth_update: false, auth_delete: false, auth_truncate: false, auth_references: false, auth_trigger: false });
      const func = await clean.query("select prosecdef, proconfig, has_function_privilege('anon',oid,'execute') as anon_execute, has_function_privilege('authenticated',oid,'execute') as auth_execute from pg_proc where oid='public.create_merchant_organization(text)'::regprocedure");
      assert.deepEqual(func.rows[0], { prosecdef: true, proconfig: ['search_path=""'], anon_execute: false, auth_execute: true });
      await clean.query('insert into auth.users values ($1, now()), ($2, now())', [id(101), id(102)]);
      await clean.query('set role authenticated');
      await clean.query("select set_config('request.jwt.claim.sub',$1,false)", [id(101)]);
      const first = (await clean.query("select public.create_merchant_organization('First') as id")).rows[0].id;
      await clean.query("select set_config('request.jwt.claim.sub',$1,false)", [id(102)]);
      const second = (await clean.query("select public.create_merchant_organization('Second') as id")).rows[0].id;
      assert.notEqual(first, second);
      const visible = await clean.query('select user_id, organization_id from public.initial_merchant_onboardings');
      assert.deepEqual(visible.rows, [{ user_id: id(102), organization_id: second }]);
      assert.equal((await clean.query('select * from public.initial_merchant_onboardings where user_id=$1', [id(101)])).rows.length, 0);
      await assert.rejects(clean.query('update public.initial_merchant_onboardings set initial_business_name=$1 where user_id=$2', ['Attack', id(101)]), error => error.code === '42501');
      await clean.query('reset role'); await clean.query('set role anon');
      await assert.rejects(clean.query('select * from public.initial_merchant_onboardings'), error => error.code === '42501');
      await assert.rejects(clean.query("select public.create_merchant_organization('Anonymous')"), error => error.code === '42501');
    });
    await admin.query(await load(migrations[0])); await admin.query(await load(migrations[1]));
    // The upgrade must stop rather than guessing which legacy membership is initial.
    await admin.query('insert into auth.users values ($1, now())', [id(99)]);
    const legacy = (await admin.query("insert into public.organizations(name) values ('Legacy') returning id")).rows[0].id;
    await admin.query("insert into public.organization_members(organization_id,user_id,role) values ($1,$2,'owner')", [legacy, id(99)]);
    const originalFunction = (await admin.query("select pg_get_functiondef('public.create_merchant_organization(text)'::regprocedure) as definition")).rows[0].definition;
    await admin.query('begin');
    await assert.rejects(admin.query(await load(migrations[2])), /reviewed onboarding reconciliation/);
    await assert.rejects(admin.query('select 1'), error => error.code === '25P02');
    await admin.query('rollback');
    assert.equal((await admin.query("select to_regclass('public.initial_merchant_onboardings') as name")).rows[0].name, null);
    assert.equal((await admin.query("select pg_get_functiondef('public.create_merchant_organization(text)'::regprocedure) as definition")).rows[0].definition, originalFunction);
    assert.equal((await admin.query('select count(*)::int as n from public.organization_members where user_id=$1', [id(99)])).rows[0].n, 1);
    await admin.query('delete from public.organizations where id=$1', [legacy]);
    await admin.query(await load(migrations[2]));
    await a.query("set statement_timeout = '10s'"); await b.query("set statement_timeout = '10s'");
    const bpid = (await b.query('select pg_backend_pid() as pid')).rows[0].pid;
    async function setIdentity(client, user) {
      await client.query('set role authenticated');
      await client.query("select set_config('request.jwt.claim.sub', $1, false)", [user]);
    }
    async function begin(client, level) { await client.query(`begin isolation level ${level}`); }
    async function rpc(client, name) { return (await client.query('select public.create_merchant_organization($1) as id', [name])).rows[0].id; }
    async function counts(user) {
      return (await admin.query(`select
        (select count(*)::int from public.initial_merchant_onboardings where user_id=$1) as onboardings,
        (select count(*)::int from public.organization_members where user_id=$1 and role='owner') as memberships,
        (select count(*)::int from public.organizations o join public.organization_members m on m.organization_id=o.id where m.user_id=$1 and m.role='owner') as organizations,
        (select count(*)::int from public.merchant_profiles p join public.organization_members m on m.organization_id=p.organization_id where m.user_id=$1 and m.role='owner') as profiles`, [user])).rows[0];
    }
    for (const [i, level] of ['READ COMMITTED', 'REPEATABLE READ'].entries()) {
      const user = id(i + 1), name = `Business ${i + 1}`;
      await admin.query('insert into auth.users values ($1,now())', [user]);
      await setIdentity(a, user); await setIdentity(b, user);
      await begin(b, level);
      // Establish B's snapshot before A commits, specifically exercising REPEATABLE READ.
      await b.query('select count(*) from public.initial_merchant_onboardings');
      await begin(a, level); const org = await rpc(a, name);
      const pending = rpc(b, name).then(value => ({ value }), error => ({ error }));
      await waitForLock(admin, bpid);
      await a.query('commit');
      const outcome = await pending;
      assert.ok(outcome.error, `${level}: overlapping second operation must report a conflict`);
      assert.ok(['P1001', '40001'].includes(outcome.error.code), `${level}: unexpected ${outcome.error.code}`);
      // The transaction is aborted and cannot retry with its stale snapshot.
      await assert.rejects(b.query('select 1'), error => error.code === '25P02');
      await b.query('rollback');
      await begin(b, level); assert.equal(await rpc(b, name), org); await b.query('commit');
      await begin(b, level);
      await assert.rejects(rpc(b, 'Different business'), error => error.code === 'P1002');
      await b.query('rollback');
      assert.deepEqual(await counts(user), { onboardings: 1, memberships: 1, organizations: 1, profiles: 1 });
      assert.equal((await admin.query("select count(*)::int as count from public.organizations where name=$1", [name])).rows[0].count, 1);
    }
    // A rollback leaves no marker or orphan and the blocked operation may succeed,
    // even when B has a REPEATABLE READ snapshot taken before A rolled back.
    let survivor;
    for (const [index, level] of ['READ COMMITTED', 'REPEATABLE READ'].entries()) {
      const user = id(index === 0 ? 3 : 6);
      await admin.query('insert into auth.users values ($1,now())', [user]);
      await setIdentity(a, user); await setIdentity(b, user);
      await begin(b, level); await b.query('select count(*) from public.initial_merchant_onboardings');
      await begin(a, level); await rpc(a, `Rolled back ${index}`);
      const pending = rpc(b, `Survivor ${index}`).then(value => ({ value }), error => ({ error }));
      await waitForLock(admin, bpid); await a.query('rollback');
      const outcome = await pending; assert.ifError(outcome.error); await b.query('commit');
      survivor = outcome.value;
      assert.equal((await admin.query('select count(*)::int as count from public.organizations where name=$1', [`Rolled back ${index}`])).rows[0].count, 0);
      assert.deepEqual(await counts(user), { onboardings: 1, memberships: 1, organizations: 1, profiles: 1 });
    }
    // Inject a real PostgreSQL serialization failure after prior inserts. It must
    // abort all writes and retry only after ROLLBACK in a fresh transaction.
    const serial = id(5); await admin.query('insert into auth.users values ($1,now())', [serial]);
    await admin.query(`create function public.test_serialization_failure() returns trigger language plpgsql as $$ begin raise exception using errcode='40001', message='forced serialization failure'; end $$;
      create trigger test_serialization before insert on public.initial_merchant_onboardings for each row execute function public.test_serialization_failure()`);
    await setIdentity(a, serial); await begin(a, 'REPEATABLE READ');
    await assert.rejects(rpc(a, 'Serialization retry'), error => error.code === '40001');
    await assert.rejects(a.query('select 1'), error => error.code === '25P02');
    await a.query('rollback');
    assert.deepEqual(await counts(serial), { onboardings: 0, memberships: 0, organizations: 0, profiles: 0 });
    assert.equal((await admin.query("select count(*)::int as count from public.organizations where name='Serialization retry'")).rows[0].count, 0);
    await admin.query('drop trigger test_serialization on public.initial_merchant_onboardings; drop function public.test_serialization_failure()');
    await begin(a, 'REPEATABLE READ'); await rpc(a, 'Serialization retry'); await a.query('commit');
    assert.deepEqual(await counts(serial), { onboardings: 1, memberships: 1, organizations: 1, profiles: 1 });
    // Client table grants and RLS deny tampering and other users' marker reads.
    await assert.rejects(a.query('truncate public.initial_merchant_onboardings'), error => error.code === '42501');
    assert.equal((await a.query('select * from public.initial_merchant_onboardings')).rows.length, 1);
    await assert.rejects(a.query("delete from public.initial_merchant_onboardings"), error => error.code === '42501');
    // Existing invited membership does not block a user's own initial organization.
    const invited = id(4); await admin.query('insert into auth.users values ($1,now())', [invited]);
    await admin.query("insert into public.organization_members(organization_id,user_id,role) values ($1,$2,'staff')", [survivor, invited]);
    await setIdentity(a, invited); await begin(a, 'READ COMMITTED'); const own = await rpc(a, 'My own business'); await a.query('commit');
    assert.notEqual(own, survivor);
    assert.equal((await admin.query('select count(*)::int as count from public.organization_members where user_id=$1', [invited])).rows[0].count, 2);
    // An inaccessible original organization is never returned on replay.
    await admin.query('delete from public.organization_members where user_id=$1 and organization_id=$2', [invited, own]);
    await begin(a, 'READ COMMITTED'); await assert.rejects(rpc(a, 'My own business'), error => error.code === 'P1003'); await a.query('rollback');
  } finally {
    await Promise.all(clients.map(client => client.end().catch(() => {})));
    if (started) await database.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
