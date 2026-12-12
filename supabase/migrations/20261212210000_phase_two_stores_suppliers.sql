-- Phase 2 foundation: private store configuration and provider-neutral supplier records.
-- No credentials, payment data, or public access to tenant tables are added here.

create table public.stores (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 2 and 100),
  slug text not null unique check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' and char_length(slug) between 3 and 48),
  description text not null default '' check (char_length(description) <= 1000),
  logo_url text check (logo_url is null or (char_length(logo_url) <= 2048 and logo_url ~ '^https://')),
  primary_color text not null default '#183d2c' check (primary_color ~ '^#[0-9A-Fa-f]{6}$'),
  accent_color text not null default '#d4f277' check (accent_color ~ '^#[0-9A-Fa-f]{6}$'),
  theme_key text not null default 'botanical' check (theme_key in ('botanical', 'atelier', 'horizon')),
  homepage_sections jsonb not null default '[{"type":"hero"},{"type":"featured-products"},{"type":"story"}]'::jsonb
    check (jsonb_typeof(homepage_sections) = 'array' and jsonb_array_length(homepage_sections) between 1 and 8),
  seo_title text not null default '' check (char_length(seo_title) <= 70),
  seo_description text not null default '' check (char_length(seo_description) <= 200),
  status text not null default 'draft' check (status in ('draft', 'published')),
  published_at timestamptz,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id),
  check ((status = 'published') = (published_at is not null))
);
create index stores_organization_id_idx on public.stores(organization_id, created_at desc);
alter table public.stores enable row level security;
create policy "organization members read their stores" on public.stores
  for select to authenticated using (exists (
    select 1 from public.organization_members m
    where m.organization_id = stores.organization_id and m.user_id = (select auth.uid())
  ));
revoke all on public.stores from public, anon, authenticated;
grant select on public.stores to authenticated;

create function public.save_store(
  p_store_id uuid,
  p_organization_id uuid,
  p_name text,
  p_slug text,
  p_description text,
  p_logo_url text,
  p_primary_color text,
  p_accent_color text,
  p_theme_key text,
  p_homepage_sections jsonb,
  p_seo_title text,
  p_seo_description text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid(); saved_id uuid;
begin
  if caller is null or not exists (
    select 1 from public.organization_members m
    where m.organization_id = p_organization_id and m.user_id = caller and m.role in ('owner', 'admin')
  ) then raise exception 'Store management permission required'; end if;
  if p_name is null or char_length(trim(p_name)) not between 2 and 100
    or p_slug is null or p_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' or char_length(p_slug) not between 3 and 48
    or coalesce(char_length(p_description), 0) > 1000
    or (p_logo_url is not null and (char_length(p_logo_url) > 2048 or p_logo_url !~ '^https://'))
    or p_primary_color !~ '^#[0-9A-Fa-f]{6}$' or p_accent_color !~ '^#[0-9A-Fa-f]{6}$'
    or p_theme_key not in ('botanical', 'atelier', 'horizon')
    or coalesce(char_length(p_seo_title), 0) > 70 or coalesce(char_length(p_seo_description), 0) > 200
  then raise exception 'Invalid store configuration'; end if;
  if p_homepage_sections is null or jsonb_typeof(p_homepage_sections) <> 'array' then
    raise exception 'Invalid homepage section configuration';
  end if;
  if jsonb_array_length(p_homepage_sections) not between 1 and 8 or exists (
    select 1 from jsonb_array_elements(p_homepage_sections) as section
    where jsonb_typeof(section) <> 'object' or coalesce(section ->> 'type', '') not in ('hero', 'featured-products', 'story', 'newsletter')
  ) then raise exception 'Invalid homepage section configuration'; end if;
  if p_store_id is null then
    insert into public.stores (organization_id, name, slug, description, logo_url, primary_color, accent_color, theme_key, homepage_sections, seo_title, seo_description, created_by)
    values (p_organization_id, trim(p_name), p_slug, coalesce(p_description, ''), p_logo_url, p_primary_color, p_accent_color, p_theme_key, p_homepage_sections, coalesce(p_seo_title, ''), coalesce(p_seo_description, ''), caller)
    returning id into saved_id;
  else
    update public.stores set name = trim(p_name), slug = p_slug, description = coalesce(p_description, ''), logo_url = p_logo_url,
      primary_color = p_primary_color, accent_color = p_accent_color, theme_key = p_theme_key,
      homepage_sections = p_homepage_sections, seo_title = coalesce(p_seo_title, ''), seo_description = coalesce(p_seo_description, ''), updated_at = now()
    where id = p_store_id and organization_id = p_organization_id returning id into saved_id;
    if saved_id is null then raise exception 'Store not found'; end if;
  end if;
  return saved_id;
end;
$$;
revoke all on function public.save_store(uuid, uuid, text, text, text, text, text, text, text, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.save_store(uuid, uuid, text, text, text, text, text, text, text, jsonb, text, text) to authenticated;

create function public.set_store_publication(p_store_id uuid, p_published boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid();
begin
  update public.stores s set status = case when p_published then 'published' else 'draft' end,
    published_at = case when p_published then coalesce(s.published_at, now()) else null end, updated_at = now()
  where s.id = p_store_id and exists (
    select 1 from public.organization_members m where m.organization_id = s.organization_id
    and m.user_id = caller and m.role in ('owner', 'admin')
  );
  if not found then raise exception 'Store not found or publication permission denied'; end if;
end;
$$;
revoke all on function public.set_store_publication(uuid, boolean) from public, anon, authenticated;
grant execute on function public.set_store_publication(uuid, boolean) to authenticated;

-- A curated public projection: never return organization IDs, creator IDs, or internal timestamps.
create function public.get_published_store(p_slug text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'name', s.name, 'slug', s.slug, 'description', s.description, 'logo_url', s.logo_url,
    'primary_color', s.primary_color, 'accent_color', s.accent_color, 'theme_key', s.theme_key,
    'homepage_sections', s.homepage_sections,
    'seo_title', coalesce(nullif(s.seo_title, ''), s.name), 'seo_description', coalesce(nullif(s.seo_description, ''), s.description)
  ) from public.stores s where s.slug = p_slug and s.status = 'published'
$$;
revoke all on function public.get_published_store(text) from public;
grant execute on function public.get_published_store(text) to anon, authenticated;

-- Supplier records deliberately contain metadata only. Credentials are not stored in
-- browser-readable tables; a verified server-side credential vault is required before
-- any provider can be activated.
create table public.supplier_connections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  provider_key text not null check (provider_key ~ '^[a-z][a-z0-9_-]{1,63}$'),
  display_name text not null check (char_length(trim(display_name)) between 1 and 100),
  supplier_type text not null check (supplier_type in ('print_on_demand', 'wholesale', 'dropshipping', 'manufacturer', 'regional', 'custom')),
  status text not null default 'disconnected' check (status in ('disconnected', 'pending', 'connected', 'disabled', 'error')),
  enabled boolean not null default false,
  automatic_sync_enabled boolean not null default false,
  sync_interval_minutes integer check (sync_interval_minutes is null or sync_interval_minutes between 60 and 10080),
  verified_at timestamptz,
  last_sync_at timestamptz,
  last_sync_status text check (last_sync_status is null or last_sync_status in ('success', 'partial', 'failed')),
  last_error text check (last_error is null or char_length(last_error) <= 500),
  settings jsonb not null default '{}'::jsonb check (jsonb_typeof(settings) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, provider_key),
  unique (id, organization_id),
  check (not automatic_sync_enabled or (enabled and sync_interval_minutes is not null)),
  check (status <> 'connected' or verified_at is not null)
);
create index supplier_connections_org_idx on public.supplier_connections(organization_id, created_at desc);
alter table public.supplier_connections enable row level security;
create policy "organization members read supplier connections" on public.supplier_connections
  for select to authenticated using (exists (
    select 1 from public.organization_members m where m.organization_id = supplier_connections.organization_id and m.user_id = (select auth.uid())
  ));
revoke all on public.supplier_connections from public, anon, authenticated;
grant select on public.supplier_connections to authenticated;

create table public.merchant_products (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  store_id uuid not null,
  name text not null check (char_length(trim(name)) between 1 and 200),
  description text not null default '' check (char_length(description) <= 10000),
  price_minor bigint check (price_minor is null or price_minor >= 0),
  currency text check (currency is null or currency ~ '^[A-Z]{3}$'),
  active boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (store_id, organization_id) references public.stores(id, organization_id) on delete cascade
);
create index merchant_products_store_idx on public.merchant_products(organization_id, store_id, created_at desc);
alter table public.merchant_products enable row level security;
create policy "organization members read their products" on public.merchant_products
  for select to authenticated using (exists (
    select 1 from public.organization_members m where m.organization_id = merchant_products.organization_id and m.user_id = (select auth.uid())
  ));
revoke all on public.merchant_products from public, anon, authenticated;
grant select on public.merchant_products to authenticated;

create table public.supplier_products (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  connection_id uuid not null,
  external_product_id text not null check (char_length(external_product_id) between 1 and 255),
  name text not null check (char_length(name) between 1 and 250),
  description text not null default '' check (char_length(description) <= 10000),
  images jsonb not null default '[]'::jsonb check (jsonb_typeof(images) = 'array'),
  sku text check (sku is null or char_length(sku) <= 128),
  cost_minor bigint check (cost_minor is null or cost_minor >= 0),
  currency text check (currency is null or currency ~ '^[A-Z]{3}$'),
  availability text not null default 'unknown' check (availability in ('available', 'unavailable', 'unknown')),
  shipping_information jsonb not null default '{}'::jsonb check (jsonb_typeof(shipping_information) = 'object'),
  provider_metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(provider_metadata) = 'object'),
  external_updated_at timestamptz,
  imported_at timestamptz not null default now(),
  unique (connection_id, external_product_id),
  unique (id, organization_id),
  foreign key (connection_id, organization_id) references public.supplier_connections(id, organization_id) on delete cascade
);
create index supplier_products_org_idx on public.supplier_products(organization_id, imported_at desc);
alter table public.supplier_products enable row level security;
create policy "organization members read supplier catalog" on public.supplier_products
  for select to authenticated using (exists (
    select 1 from public.organization_members m where m.organization_id = supplier_products.organization_id and m.user_id = (select auth.uid())
  ));
revoke all on public.supplier_products from public, anon, authenticated;
grant select on public.supplier_products to authenticated;

create table public.supplier_variants (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  supplier_product_id uuid not null,
  external_variant_id text not null check (char_length(external_variant_id) between 1 and 255),
  sku text check (sku is null or char_length(sku) <= 128),
  name text not null check (char_length(name) between 1 and 250),
  options jsonb not null default '{}'::jsonb check (jsonb_typeof(options) = 'object'),
  cost_minor bigint check (cost_minor is null or cost_minor >= 0),
  currency text check (currency is null or currency ~ '^[A-Z]{3}$'),
  inventory_quantity integer check (inventory_quantity is null or inventory_quantity >= 0),
  availability text not null default 'unknown' check (availability in ('available', 'unavailable', 'unknown')),
  updated_at timestamptz not null default now(),
  unique (supplier_product_id, external_variant_id),
  unique (id, organization_id),
  foreign key (supplier_product_id, organization_id) references public.supplier_products(id, organization_id) on delete cascade
);
alter table public.supplier_variants enable row level security;
create policy "organization members read supplier variants" on public.supplier_variants
  for select to authenticated using (exists (
    select 1 from public.organization_members m where m.organization_id = supplier_variants.organization_id and m.user_id = (select auth.uid())
  ));
revoke all on public.supplier_variants from public, anon, authenticated;
grant select on public.supplier_variants to authenticated;

create table public.supplier_product_mappings (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  merchant_product_id uuid not null,
  supplier_variant_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (merchant_product_id, supplier_variant_id),
  foreign key (merchant_product_id, organization_id) references public.merchant_products(id, organization_id) on delete cascade,
  foreign key (supplier_variant_id, organization_id) references public.supplier_variants(id, organization_id) on delete cascade
);
alter table public.supplier_product_mappings enable row level security;
create policy "organization members read supplier mappings" on public.supplier_product_mappings
  for select to authenticated using (exists (
    select 1 from public.organization_members m where m.organization_id = supplier_product_mappings.organization_id and m.user_id = (select auth.uid())
  ));
revoke all on public.supplier_product_mappings from public, anon, authenticated;
grant select on public.supplier_product_mappings to authenticated;

create table public.supplier_inventory (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  supplier_variant_id uuid not null,
  quantity integer check (quantity is null or quantity >= 0),
  availability text not null check (availability in ('available', 'unavailable', 'unknown')),
  source_updated_at timestamptz,
  synced_at timestamptz not null default now(),
  primary key (supplier_variant_id),
  foreign key (supplier_variant_id, organization_id) references public.supplier_variants(id, organization_id) on delete cascade
);
alter table public.supplier_inventory enable row level security;
create policy "organization members read supplier inventory" on public.supplier_inventory
  for select to authenticated using (exists (
    select 1 from public.organization_members m where m.organization_id = supplier_inventory.organization_id and m.user_id = (select auth.uid())
  ));
revoke all on public.supplier_inventory from public, anon, authenticated;
grant select on public.supplier_inventory to authenticated;

create table public.supplier_sync_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  connection_id uuid not null,
  operation text not null check (operation in ('catalog_import', 'product_sync', 'inventory_sync', 'connection_test')),
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 200),
  status text not null default 'running' check (status in ('running', 'succeeded', 'partial', 'failed')),
  items_seen integer not null default 0 check (items_seen >= 0),
  items_updated integer not null default 0 check (items_updated >= 0),
  safe_error text check (safe_error is null or char_length(safe_error) <= 500),
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  unique (connection_id, idempotency_key),
  foreign key (connection_id, organization_id) references public.supplier_connections(id, organization_id) on delete cascade
);
create index supplier_sync_runs_org_created_idx on public.supplier_sync_runs(organization_id, started_at desc);
alter table public.supplier_sync_runs enable row level security;
create policy "organization members read sync history" on public.supplier_sync_runs
  for select to authenticated using (exists (
    select 1 from public.organization_members m where m.organization_id = supplier_sync_runs.organization_id and m.user_id = (select auth.uid())
  ));
revoke all on public.supplier_sync_runs from public, anon, authenticated;
grant select on public.supplier_sync_runs to authenticated;
