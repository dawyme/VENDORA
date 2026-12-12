import { test } from 'node:test';
import assert from 'node:assert/strict';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, copyFile, writeFile, rm } from 'node:fs/promises';

const files = ['20261209000000_foundation.sql', '20261209000001_restrict_client_privileges.sql', '20261209000002_initial_onboarding.sql'];
const expected = files.map(file => file.slice(0, 14));
const cli = path.resolve('node_modules/.bin/supabase');
async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port; await new Promise(resolve => server.close(resolve)); return port;
}
function run(args, home) {
  return new Promise((resolve, reject) => {
    // No ambient Supabase/PG credentials, proxy configuration or hosted project references.
    const child = spawn(cli, args, { env: { HOME: home, PATH: process.env.PATH ?? '/usr/bin:/bin', NO_PROXY: '127.0.0.1,localhost', CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', data => { stdout += data; }); child.stderr.on('data', data => { stderr += data; });
    child.once('error', reject); child.once('close', code => resolve({ code, stdout, stderr }));
  });
}

test('Supabase CLI 3.5.0 applies per-file transactions against loopback PostgreSQL only', { timeout: 120000 }, async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'vendora-cli-local-'));
  const port = await freePort(); const password = 'disposable-local-only';
  const server = new EmbeddedPostgres({ databaseDir: path.join(tmp, 'data'), user: 'postgres', password, port, persistent: false, postgresFlags: ['-c', 'listen_addresses=127.0.0.1'], onLog: () => {}, onError: () => {} });
  const clients = []; let started = false;
  async function connect(name) {
    const client = new pg.Client({ host: '127.0.0.1', port, user: 'postgres', password, database: name });
    clients.push(client); await client.connect(); return client;
  }
  try {
    const version = await run(['--version'], tmp); assert.equal(version.code, 0); assert.equal(version.stdout.trim(), '3.5.0');
    await server.initialise(); await server.start(); started = true;
    const admin = await connect('postgres');
    await admin.query('create role anon nologin; create role authenticated nologin;');
    await admin.query('create database cli_clean'); await admin.query('create database cli_legacy');
    const workdir = path.join(tmp, 'project'); await mkdir(path.join(workdir, 'supabase', 'migrations'), { recursive: true });
    await writeFile(path.join(workdir, 'supabase', 'config.toml'), 'project_id = "vendora_disposable_cli_test"\n');
    for (const file of files) await copyFile(path.join('supabase/migrations', file), path.join(workdir, 'supabase/migrations', file));
    const clean = await connect('cli_clean'); const legacy = await connect('cli_legacy');
    const bootstrap = `create schema auth; create table auth.users(id uuid primary key, email_confirmed_at timestamptz);
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      grant usage on schema auth to anon, authenticated;`;
    await clean.query(bootstrap); await legacy.query(bootstrap);
    for (const client of [clean, legacy]) assert.equal((await client.query("select to_regclass('supabase_migrations.schema_migrations') as ledger")).rows[0].ledger, null);
    // Simulate a legacy membership immediately after the first migration's membership
    // table is created, without changing or adding any migration files.
    await legacy.query(`insert into auth.users values ('00000000-0000-4000-8000-000000000099', now());
      create schema local_test;
      create function local_test.seed_membership() returns event_trigger language plpgsql as $$
      begin
        if exists (select 1 from pg_event_trigger_ddl_commands() where schema_name='public' and object_identity='public.organization_members' and command_tag='CREATE TABLE') then
          insert into public.organizations(id,name) values ('00000000-0000-4000-8000-000000000098','Legacy');
          insert into public.organization_members(organization_id,user_id,role) values ('00000000-0000-4000-8000-000000000098','00000000-0000-4000-8000-000000000099','owner');
        end if;
      end $$;
      create event trigger local_seed on ddl_command_end when tag in ('CREATE TABLE') execute function local_test.seed_membership();`);
    const args = name => ['db', 'push', `--remote=postgresql://postgres:${password}@127.0.0.1:${port}/${name}?sslmode=disable`, '--skip-vault', '--yes', '--workdir', workdir];
    const ok = await run(args('cli_clean'), tmp);
    assert.equal(ok.code, 0, `clean CLI migration failed: ${ok.stderr}`);
    assert.deepEqual((await clean.query('select version from supabase_migrations.schema_migrations order by version')).rows.map(x => x.version), expected);
    assert.equal((await clean.query("select to_regclass('public.initial_merchant_onboardings') is not null as present")).rows[0].present, true);
    const preflight = await run(['db', 'query', `--remote=postgresql://postgres:${password}@127.0.0.1:${port}/cli_clean?sslmode=disable`, '--read-only', '--output', 'json', '--file', path.resolve('docs/sql/vendora-dev-preflight.sql'), '--workdir', workdir], tmp);
    assert.equal(preflight.code, 0, `single-query preflight failed: ${preflight.stderr}`);
    const parsed = JSON.parse(preflight.stdout);
    const row = Array.isArray(parsed) ? parsed[0] : parsed.rows?.[0];
    assert.ok(row?.preflight, `missing preflight result: ${preflight.stdout}`);
    const inventory = typeof row.preflight === 'string' ? JSON.parse(row.preflight) : row.preflight;
    for (const key of ['public_relations', 'public_policies', 'effective_table_privileges', 'public_functions', 'event_triggers', 'default_privileges', 'role_memberships', 'public_schema_privileges', 'auth_user_count']) assert.ok(key in inventory, `missing ${key}`);
    assert.equal(inventory.transaction_read_only, 'on');
    assert.ok(inventory.public_relations.some(table => table.relname === 'initial_merchant_onboardings'));
    const failed = await run(args('cli_legacy'), tmp);
    assert.notEqual(failed.code, 0, 'legacy migration should fail');
    assert.match(failed.stderr, /Existing memberships require reviewed onboarding reconciliation/);
    assert.deepEqual((await legacy.query('select version from supabase_migrations.schema_migrations order by version')).rows.map(x => x.version), expected.slice(0, 2));
    assert.equal((await legacy.query("select to_regclass('public.initial_merchant_onboardings') as name")).rows[0].name, null);
    assert.equal((await legacy.query('select count(*)::int as n from public.organization_members')).rows[0].n, 1);
    const remaining = await legacy.query("select c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' order by c.relname");
    assert.deepEqual(remaining.rows.map(row => row.relname), ['merchant_profiles', 'organization_members', 'organizations']);
    assert.ok(remaining.rows.every(row => row.relrowsecurity));
    assert.match((await legacy.query("select pg_get_functiondef('public.create_merchant_organization(text)'::regprocedure) as def")).rows[0].def, /pg_advisory_xact_lock/);
  } finally {
    await Promise.all(clients.map(client => client.end().catch(() => {})));
    if (started) await server.stop(); await rm(tmp, { recursive: true, force: true });
  }
});
