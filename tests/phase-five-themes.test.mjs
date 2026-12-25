import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { dataDir } from '@electric-sql/pglite-prepopulatedfs';
import {
  filterThemes, getPreviewProducts, getPreviewStore, listThemes,
  normalizeThemeManifest, normalizeThemeSettings, resolveTheme, themeCompatibility,
} from '../lib/themes/engine.mjs';

const id = (n) => `60000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ownerA = id(1); const ownerB = id(2); const platformAdmin = id(3);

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
  for (const file of readdirSync('supabase/migrations').filter((name) => name.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'));
  }
  await db.query(`insert into auth.users(id,email,email_confirmed_at) values
    ($1,'phase5-owner-a@example.test',now()),($2,'phase5-owner-b@example.test',now()),($3,'phase5-admin@example.test',now())`, [ownerA, ownerB, platformAdmin]);
  await db.query(`insert into public.platform_admins(user_id,platform_role,active) values ($1,'PLATFORM_ADMIN',true)`, [platformAdmin]);
  const orgA = id(11); const orgB = id(12); const storeA = id(13); const storeB = id(14);
  await db.query(`insert into public.organizations(id,name) values ($1,'Phase Five A'),($2,'Phase Five B')`, [orgA, orgB]);
  await db.query(`insert into public.organization_members(organization_id,user_id,role) values ($1,$3,'owner'),($2,$4,'owner')`, [orgA, orgB, ownerA, ownerB]);
  await db.query(`insert into public.stores(id,organization_id,name,slug,description,created_by,status,published_at) values
    ($1,$3,'Phase Five Shop','phase-five-shop','Commerce fixture', $5,'published',now()),
    ($2,$4,'Other Phase Five Shop','other-phase-five-shop','Other fixture', $6,'published',now())`, [storeA, storeB, orgA, orgB, ownerA, ownerB]);
  return { db, orgA, orgB, storeA, storeB };
}

async function asUser(db, role, userId, fn) {
  await db.exec(`set role ${role}`);
  await db.query(`select set_config('request.jwt.claim.sub',$1,false)`, [userId ?? '']);
  await db.query(`select set_config('request.jwt.claim.role',$1,false)`, [role]);
  try { return await fn(); } finally {
    await db.exec('reset role');
    await db.query(`select set_config('request.jwt.claim.sub','',false)`);
    await db.query(`select set_config('request.jwt.claim.role','',false)`);
  }
}

test('Phase 5 engine validates every distinct manifest and safe settings', () => {
  const themes = listThemes();
  assert.ok(themes.length >= 70);
  assert.equal(new Set(themes.map((theme) => theme.id)).size, themes.length);
  assert.equal(new Set(themes.map((theme) => theme.name)).size, themes.length);
  assert.equal(new Set(themes.map((theme) => theme.layout)).size, themes.length);
  assert.equal(new Set(themes.map((theme) => JSON.stringify([theme.family, theme.header, theme.hero, theme.productLayout, theme.detailLayout, theme.fonts.heading, theme.fonts.body]))).size, themes.length);
  assert.equal(new Set(themes.map((theme) => theme.category)).size, 20);
  for (const theme of themes) {
    const manifest = normalizeThemeManifest(theme);
    assert.equal(manifest.id, theme.id);
    const settings = normalizeThemeSettings({ primaryColor: '#123456', sections: manifest.supportedSections }, manifest);
    assert.equal(settings.primaryColor, '#123456');
    assert.equal(getPreviewStore(manifest).theme_id, theme.id);
    assert.ok(getPreviewProducts(manifest).length > 0);
    assert.equal(resolveTheme({ theme_id: theme.id, theme_version: theme.version, theme_settings: settings }).compatible, true);
    assert.equal(themeCompatibility(manifest, theme.version).compatible, true);
    assert.throws(() => normalizeThemeSettings({ script: '<script>alert(1)</script>' }, manifest));
    assert.throws(() => normalizeThemeSettings({ primaryColor: 'red' }, manifest));
  }
  assert.ok(filterThemes(themes, { category: 'fashion' }).length >= 4);
  assert.ok(filterThemes(themes, { query: 'editorial' }).length > 0);
});

test('Phase 5 database lifecycle preserves tenant isolation and merchant commerce rows', { timeout: 120000 }, async (t) => {
  const { db, orgA, orgB, storeA, storeB } = await createDb(); t.after(() => db.close());
  const curated = (await db.query('select public.get_published_theme_catalog() as catalog')).rows[0].catalog;
  assert.equal(curated.length, 12);
  assert.equal(new Set(curated.map((entry) => entry.manifest.family)).size, 12);
  const theme = listThemes()[0];
  const before = (await db.query(`select (select count(*) from public.merchant_products) as products,(select count(*) from public.orders) as orders,(select count(*) from public.payment_transactions) as payments`)).rows[0];
  await asUser(db, 'authenticated', ownerA, () => db.query('select public.merchant_save_theme_draft($1::uuid,$2::text,$3::text,$4::jsonb)', [storeA, theme.id, theme.version, JSON.stringify({ primaryColor: '#123456', headline: 'A safe draft' })]));
  await assert.rejects(asUser(db, 'authenticated', ownerB, () => db.query('select public.merchant_publish_theme($1::uuid)', [storeA])), /permission required/);
  await assert.rejects(asUser(db, 'authenticated', ownerA, () => db.query('select public.merchant_save_theme_draft($1::uuid,$2::text,$3::text,$4::jsonb)', [storeA, theme.id, theme.version, JSON.stringify({ script: '<script>alert(1)</script>' })])), /unsafe/);
  await asUser(db, 'authenticated', ownerA, () => db.query('select public.merchant_publish_theme($1::uuid)', [storeA]));
  const published = (await db.query('select theme_id,theme_version,theme_settings from public.stores where id=$1', [storeA])).rows[0];
  assert.equal(published.theme_id, theme.id); assert.equal(published.theme_version, theme.version);
  assert.equal(published.theme_settings.headline, 'A safe draft');
  const projection = await asUser(db, 'anon', null, async () => (await db.query('select public.get_published_store($1::text) as store', ['phase-five-shop'])).rows[0].store);
  assert.equal(projection.theme_id, theme.id); assert.equal(projection.organization_id, undefined); assert.ok(projection.theme_manifest);
  const draftsForB = await asUser(db, 'authenticated', ownerB, async () => (await db.query('select * from public.merchant_theme_drafts')).rows);
  assert.equal(draftsForB.length, 0);
  await asUser(db, 'authenticated', ownerA, () => db.query('select public.merchant_rollback_theme($1::uuid)', [storeA]));
  assert.equal((await db.query('select theme_id from public.stores where id=$1', [storeA])).rows[0].theme_id, null);
  await assert.rejects(asUser(db, 'authenticated', ownerA, () => db.query('select public.merchant_rollback_theme($1::uuid)', [storeA])), /No theme rollback/);
  const after = (await db.query(`select (select count(*) from public.merchant_products) as products,(select count(*) from public.orders) as orders,(select count(*) from public.payment_transactions) as payments`)).rows[0];
  assert.deepEqual(after, before);
  const directory = await asUser(db, 'authenticated', platformAdmin, async () => (await db.query('select public.platform_theme_directory() as directory')).rows[0].directory);
  assert.equal(directory.themes.length, 72); assert.ok(directory.themes.every((row) => row.access_tier === 'free'));
  await assert.rejects(asUser(db, 'anon', null, () => db.query('select * from public.theme_registry')), /permission denied/);
  await assert.rejects(asUser(db, 'authenticated', ownerA, () => db.query('select * from public.theme_versions')), /permission denied/);
  await asUser(db, 'authenticated', platformAdmin, () => db.query("select public.platform_manage_theme($1::text,'unpublish')", [theme.id]));
  await assert.rejects(asUser(db, 'authenticated', ownerA, () => db.query('select public.merchant_save_theme_draft($1::uuid,$2::text,$3::text,$4::jsonb)', [storeB, theme.id, theme.version, '{}'])), /permission required/);
  await assert.rejects(asUser(db, 'authenticated', ownerA, () => db.query('select public.merchant_save_theme_draft($1::uuid,$2::text,$3::text,$4::jsonb)', [storeA, theme.id, theme.version, '{}'])), /not available/);
  assert.equal((await db.query('select theme_id from public.stores where id=$1', [storeB])).rows[0].theme_id, null);
  assert.equal((await db.query('select count(*)::int as n from public.stores where organization_id=$1', [orgA])).rows[0].n, 1);
  assert.equal((await db.query('select count(*)::int as n from public.stores where organization_id=$1', [orgB])).rows[0].n, 1);
});

test('Phase 5 admin versions, compatibility, access metadata and public lifecycle', { timeout: 120000 }, async (t) => {
  const { db, storeA } = await createDb(); t.after(() => db.close());
  const theme = listThemes()[0];
  await asUser(db, 'authenticated', ownerA, () => db.query('select public.merchant_save_theme_draft($1::uuid,$2::text,$3::text,$4::jsonb)', [storeA, theme.id, theme.version, '{}']));
  await asUser(db, 'authenticated', ownerA, () => db.query('select public.merchant_publish_theme($1::uuid)', [storeA]));
  await assert.rejects(asUser(db, 'authenticated', ownerA, () => db.query('select public.platform_theme_directory()')), /Platform administrator/);
  const next = { ...theme, version: '1.0.1' };
  await asUser(db, 'authenticated', platformAdmin, () => db.query('select public.platform_register_theme_version($1::jsonb,$2::text,$3::boolean)', [JSON.stringify(next), 'compatible', true]));
  assert.equal((await db.query('select current_version from public.theme_registry where theme_id=$1', [theme.id])).rows[0].current_version, '1.0.1');
  await asUser(db, 'authenticated', platformAdmin, () => db.query('select public.platform_set_theme_compatibility($1::text,$2::text,$3::text)', [theme.id, next.version, 'incompatible']));
  const oldManifest = await asUser(db, 'anon', null, async () => (await db.query('select public.get_theme_manifest($1::text,$2::text) as manifest', [theme.id, theme.version])).rows[0].manifest);
  const nextManifest = await asUser(db, 'anon', null, async () => (await db.query('select public.get_theme_manifest($1::text,$2::text) as manifest', [theme.id, next.version])).rows[0].manifest);
  assert.equal(oldManifest.id, theme.id); assert.equal(nextManifest, null);
  const oldProjection = await asUser(db, 'anon', null, async () => (await db.query('select public.get_published_store($1::text) as store', ['phase-five-shop'])).rows[0].store);
  assert.equal(oldProjection.theme_version, theme.version); assert.equal(oldProjection.theme_manifest.version, theme.version);
  await asUser(db, 'authenticated', platformAdmin, () => db.query('select public.platform_manage_theme($1::text,$2::text,$3::text,$4::jsonb,$5::boolean,$6::text)', [theme.id, 'metadata', theme.category, JSON.stringify(theme.tags), true, 'premium']));
  const directory = await asUser(db, 'authenticated', platformAdmin, async () => (await db.query('select public.platform_theme_directory() as directory')).rows[0].directory);
  const row = directory.themes.find((entry) => entry.theme_id === theme.id);
  assert.equal(row.access_tier, 'premium'); assert.equal(row.featured, true); assert.equal(row.usage, 1);
  await asUser(db, 'authenticated', platformAdmin, () => db.query("select public.platform_manage_theme($1::text,'unpublish')", [theme.id]));
  const hiddenProjection = await asUser(db, 'anon', null, async () => (await db.query('select public.get_published_store($1::text) as store', ['phase-five-shop'])).rows[0].store);
  assert.equal(hiddenProjection.theme_manifest, null);
  const publicCatalog = await asUser(db, 'anon', null, async () => (await db.query('select public.get_published_theme_catalog() as catalog')).rows[0].catalog);
  assert.ok(!publicCatalog.some((entry) => entry.manifest.id === theme.id));
  await assert.rejects(asUser(db, 'authenticated', platformAdmin, () => db.query('select public.platform_register_theme($1::jsonb,$2::boolean,$3::text)', [JSON.stringify({ ...theme, id: 'unsafe-theme', sampleStore: { ...theme.sampleStore, description: '<script>alert(1)</script>' } }), false, 'free'])), /unsafe/);
});

test('store details and theme publish together and stay private until then', { timeout: 120000 }, async (t) => {
  const { db, storeA } = await createDb(); t.after(() => db.close());
  const theme = listThemes()[0];
  const live = async () => (await db.query('select name, theme_id from public.stores where id=$1', [storeA])).rows[0];
  await asUser(db, 'authenticated', ownerA, () => db.query('select public.save_store_draft($1,$2,$3,$4,$5,$6,$7)', [storeA, 'Renamed Shop', 'phase-five-shop', 'New copy', null, '', '']));
  await asUser(db, 'authenticated', ownerA, () => db.query('select public.merchant_save_theme_draft($1,$2,$3,$4::jsonb)', [storeA, theme.id, theme.version, '{}']));
  assert.deepEqual(await live(), { name: 'Phase Five Shop', theme_id: null });
  await assert.rejects(asUser(db, 'authenticated', ownerB, () => db.query('select public.publish_store_changes($1)', [storeA])), /permission required/);
  await asUser(db, 'authenticated', ownerA, () => db.query('select public.publish_store_changes($1)', [storeA]));
  assert.deepEqual(await live(), { name: 'Renamed Shop', theme_id: theme.id });
});
