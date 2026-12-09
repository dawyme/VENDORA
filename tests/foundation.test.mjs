import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const migration = readFileSync('supabase/migrations/20261209000000_foundation.sql', 'utf8');
test('private phase-one tables enable RLS and revoke direct writes', () => {
  for (const table of ['organizations', 'organization_members', 'merchant_profiles']) assert.match(migration, new RegExp(`alter table public\\.${table} enable row level security`));
  assert.match(migration, /revoke all on public\.organizations/);
});
test('onboarding verifies caller and serializes creation', () => {
  assert.match(migration, /email_confirmed_at is not null/);
  assert.match(migration, /pg_advisory_xact_lock/);
  assert.match(migration, /security definer set search_path = ''/);
});
test('authentication callback does not redirect to arbitrary URLs', () => {
  const callback = readFileSync('app/auth/callback/route.ts', 'utf8');
  assert.match(callback, /=== 'reset-password' \? '\/reset-password' : '\/dashboard'/);
});
