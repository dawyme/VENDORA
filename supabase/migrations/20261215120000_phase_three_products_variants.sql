-- Phase 3 (1/4): Merchant products, options, variants, private product images,
-- tenant-scoped commerce audit trail, plan-limit enforcement helpers, and
-- strictly curated public storefront product projections.
-- Additive only: preserves all Phase 1/2 tables, RLS policies, and platform-admin controls.

-- Keep Free Starter limits unchanged while marking Phase 3 capabilities available.
-- Standard checkout, payments, and sales analytics remain explicitly planned.
update public.platform_plans
set entitlements = jsonb_set(
      jsonb_set(
        jsonb_set(
          jsonb_set(
            entitlements,
            '{features,product_management}', '"available"'::jsonb, true
          ),
          '{features,inventory_management}', '"available"'::jsonb, true
        ),
        '{features,orders}', '"available"'::jsonb, true
      ),
      '{features,customers}', '"available"'::jsonb, true
    ),
    description = 'Permanently free. Build one VENDORA-hosted storefront with products, variants, inventory, customers and unpaid order records. No payment method or checkout configured.',
    updated_at = now()
where code = 'starter';

-- Shared authorization & utility helpers.
create function public.commerce_is_org_member(p_organization_id uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
    and public.platform_user_is_active()
    and public.platform_organization_is_active(p_organization_id)
    and exists (
      select 1 from auth.users u
      where u.id = auth.uid() and u.email_confirmed_at is not null
    )
    and exists (
      select 1 from public.organization_members m
      where m.organization_id = p_organization_id
        and m.user_id = auth.uid()
        and m.role in ('owner', 'admin', 'staff')
    )
$$;
revoke all on function public.commerce_is_org_member(uuid) from public, anon;
grant execute on function public.commerce_is_org_member(uuid) to authenticated;

create function public.commerce_is_org_manager(p_organization_id uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
    and public.platform_user_is_active()
    and public.platform_organization_is_active(p_organization_id)
    and exists (
      select 1 from auth.users u
      where u.id = auth.uid() and u.email_confirmed_at is not null
    )
    and exists (
      select 1 from public.organization_members m
      where m.organization_id = p_organization_id
        and m.user_id = auth.uid()
        and m.role in ('owner', 'admin')
    )
$$;
revoke all on function public.commerce_is_org_manager(uuid) from public, anon;
grant execute on function public.commerce_is_org_manager(uuid) to authenticated;

create function public.commerce_assert_org_member(p_organization_id uuid)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_organization_id is null or not public.commerce_is_org_member(p_organization_id) then
    raise exception using errcode = '42501', message = 'Organization access denied';
  end if;
end;
$$;
revoke all on function public.commerce_assert_org_member(uuid) from public, anon, authenticated;

create function public.commerce_assert_org_manager(p_organization_id uuid)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_organization_id is null or not public.commerce_is_org_manager(p_organization_id) then
    raise exception using errcode = '42501', message = 'Owner or admin permission required';
  end if;
end;
$$;
revoke all on function public.commerce_assert_org_manager(uuid) from public, anon, authenticated;

create function public.commerce_slugify(p_value text)
returns text
language sql immutable set search_path = '' as $$
  select coalesce(
    nullif(
      trim(both '-' from left(regexp_replace(lower(trim(coalesce(p_value, ''))), '[^a-z0-9]+', '-', 'g'), 100)),
      ''
    ),
    'item'
  )
$$;
revoke all on function public.commerce_slugify(text) from public, anon, authenticated;

-- Serialize resource-creation entitlement checks on the organization row and
-- fail closed whenever plan configuration or the requested limit is missing.
create function public.commerce_organization_plan_limit(p_organization_id uuid, p_limit_key text)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  plan_entitlements jsonb;
  raw_limit text;
  limit_val numeric;
begin
  perform 1 from public.organizations o where o.id = p_organization_id for update;
  if not found then
    raise exception 'Organization not found';
  end if;

  select p.entitlements into plan_entitlements
  from public.platform_subscriptions s
  join public.platform_plans p on p.id = s.plan_id
  where s.organization_id = p_organization_id
    and s.status in ('active', 'trialing', 'past_due')
    and (
      s.assignment_type not in ('trial', 'promotion')
      or s.entitlement_expires_at is null
      or s.entitlement_expires_at > now()
    )
  order by s.started_at desc, s.created_at desc
  limit 1;

  if plan_entitlements is null then
    select p.entitlements into plan_entitlements
    from public.platform_plans p
    where p.code = 'starter' and p.active;
  end if;

  if plan_entitlements is null or jsonb_typeof(plan_entitlements -> 'limits') <> 'object' then
    raise exception using errcode = 'P0001', message = 'Plan entitlement enforcement unavailable';
  end if;

  if jsonb_typeof(plan_entitlements #> array['limits', p_limit_key]) <> 'number' then
    raise exception using errcode = 'P0001', message = format('Plan limit %s is not configured', p_limit_key);
  end if;

  raw_limit := plan_entitlements #>> array['limits', p_limit_key];
  limit_val := raw_limit::numeric;
  if limit_val < 0 or limit_val > 2147483647 or limit_val <> trunc(limit_val) then
    raise exception using errcode = 'P0001', message = format('Plan limit %s is invalid', p_limit_key);
  end if;

  return limit_val::integer;
end;
$$;
revoke all on function public.commerce_organization_plan_limit(uuid, text) from public, anon, authenticated;

-- Append-only merchant-scoped audit trail (separate from platform_audit_logs).
create table public.commerce_audit_logs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  actor_user_id uuid references auth.users(id) on delete set null,
  action text not null check (action ~ '^[a-z][a-z0-9_.-]{2,95}$'),
  entity_type text not null check (entity_type in ('product', 'variant', 'product_option', 'product_image', 'inventory', 'customer', 'order')),
  entity_id uuid,
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now()
);
create index commerce_audit_logs_org_created_idx on public.commerce_audit_logs(organization_id, created_at desc);
create index commerce_audit_logs_entity_idx on public.commerce_audit_logs(organization_id, entity_type, entity_id, created_at desc);
alter table public.commerce_audit_logs enable row level security;
-- Only owners/admins read commerce audit logs so customer-related metadata never reaches staff.
create policy "organization managers read commerce audit logs" on public.commerce_audit_logs
  for select to authenticated using (public.commerce_is_org_manager(organization_id));
revoke all on public.commerce_audit_logs from public, anon, authenticated;
grant select on public.commerce_audit_logs to authenticated;

create function public.prevent_immutable_row_update()
returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception using errcode = '42501', message = format('Table %s is append-only', tg_table_name);
end;
$$;
revoke all on function public.prevent_immutable_row_update() from public, anon, authenticated;

create trigger commerce_audit_logs_immutable_update
before update on public.commerce_audit_logs
for each row execute function public.prevent_immutable_row_update();

-- Additive extension of existing merchant_products table.
-- Preserves all Phase 2 columns, supplier_product_mappings FKs, and platform-admin read policy.
alter table public.merchant_products
  add column slug text,
  add column sku text,
  add column status text not null default 'draft',
  add column published_at timestamptz,
  add column compare_at_price_minor bigint,
  add column low_stock_threshold integer not null default 5,
  add column track_inventory boolean not null default true,
  add column created_by uuid references auth.users(id) on delete set null,
  add column updated_by uuid references auth.users(id) on delete set null;

-- Backfill existing rows cleanly before enforcing NOT NULL / CHECK / UNIQUE constraints.
update public.merchant_products
set status = case when active then 'published' else 'draft' end,
    published_at = case when active then coalesce(updated_at, created_at, now()) else null end,
    slug = public.commerce_slugify(name) || '-' || left(replace(id::text, '-', ''), 8)
where slug is null;

alter table public.merchant_products
  alter column slug set not null,
  add constraint merchant_products_slug_format_check
    check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' and char_length(slug) between 1 and 120),
  add constraint merchant_products_sku_format_check
    check (sku is null or (char_length(trim(sku)) between 1 and 64 and sku ~ '^[A-Za-z0-9][A-Za-z0-9._-]*$')),
  add constraint merchant_products_status_check
    check (status in ('draft', 'published', 'archived')),
  add constraint merchant_products_compare_price_check
    check (compare_at_price_minor is null or compare_at_price_minor >= 0),
  add constraint merchant_products_low_stock_check
    check (low_stock_threshold between 0 and 100000),
  add constraint merchant_products_active_status_sync_check
    check (active = (status = 'published')),
  add constraint merchant_products_published_at_sync_check
    check ((status = 'published') = (published_at is not null));

create unique index merchant_products_store_slug_uidx on public.merchant_products(store_id, slug);
create unique index merchant_products_org_sku_uidx on public.merchant_products(organization_id, lower(sku)) where sku is not null;
create index merchant_products_org_status_updated_idx on public.merchant_products(organization_id, status, updated_at desc);
create index merchant_products_store_status_created_idx on public.merchant_products(store_id, status, created_at desc);

create function public.sync_merchant_product_fields()
returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.slug is null or trim(new.slug) = '' then
      new.slug := public.commerce_slugify(new.name) || '-' || left(replace(new.id::text, '-', ''), 8);
    else
      new.slug := lower(trim(new.slug));
    end if;
    if new.sku is not null then
      new.sku := nullif(trim(new.sku), '');
    end if;
    -- Legacy inserts specifying only active = true stay compatible with status/published_at.
    if new.active = true and new.status = 'draft' then
      new.status := 'published';
    end if;
    new.active := (new.status = 'published');
    if new.status = 'published' then
      new.published_at := coalesce(new.published_at, now());
    else
      new.published_at := null;
    end if;
  else
    new.updated_at := now();
    if new.sku is not null then
      new.sku := nullif(trim(new.sku), '');
    end if;
    if new.status is distinct from old.status then
      new.active := (new.status = 'published');
      new.published_at := case when new.status = 'published' then coalesce(old.published_at, now()) else null end;
    elsif new.active is distinct from old.active then
      new.status := case when new.active then 'published' else 'draft' end;
      new.published_at := case when new.active then coalesce(old.published_at, now()) else null end;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.sync_merchant_product_fields() from public, anon, authenticated;

create trigger merchant_products_sync_fields
before insert or update on public.merchant_products
for each row execute function public.sync_merchant_product_fields();

-- Product options (e.g., Size, Color) and option values.
create table public.product_options (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  product_id uuid not null,
  name text not null check (char_length(trim(name)) between 1 and 40),
  position integer not null default 0 check (position between 0 and 10),
  created_at timestamptz not null default now(),
  unique (id, product_id, organization_id),
  foreign key (product_id, organization_id) references public.merchant_products(id, organization_id) on delete cascade
);
create unique index product_options_product_name_uidx on public.product_options(product_id, lower(name));
create index product_options_org_product_idx on public.product_options(organization_id, product_id, position);
alter table public.product_options enable row level security;
create policy "organization members read product options" on public.product_options
  for select to authenticated using (public.commerce_is_org_member(organization_id));
revoke all on public.product_options from public, anon, authenticated;
grant select on public.product_options to authenticated;

create table public.product_option_values (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  product_id uuid not null,
  option_id uuid not null,
  value text not null check (char_length(trim(value)) between 1 and 60),
  position integer not null default 0 check (position between 0 and 100),
  created_at timestamptz not null default now(),
  unique (id, option_id, product_id, organization_id),
  foreign key (option_id, product_id, organization_id) references public.product_options(id, product_id, organization_id) on delete cascade
);
create unique index product_option_values_option_value_uidx on public.product_option_values(option_id, lower(value));
create index product_option_values_org_option_idx on public.product_option_values(organization_id, option_id, position);
alter table public.product_option_values enable row level security;
create policy "organization members read product option values" on public.product_option_values
  for select to authenticated using (public.commerce_is_org_member(organization_id));
revoke all on public.product_option_values from public, anon, authenticated;
grant select on public.product_option_values to authenticated;

-- Product variants with variant-level SKU, pricing and non-negative inventory tracking.
create table public.product_variants (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  product_id uuid not null,
  title text not null check (char_length(trim(title)) between 1 and 160),
  sku text check (sku is null or (char_length(trim(sku)) between 1 and 64 and sku ~ '^[A-Za-z0-9][A-Za-z0-9._-]*$')),
  price_minor bigint check (price_minor is null or price_minor >= 0),
  compare_at_price_minor bigint check (compare_at_price_minor is null or compare_at_price_minor >= 0),
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  stock_quantity integer not null default 0 check (stock_quantity >= 0),
  low_stock_threshold integer not null default 5 check (low_stock_threshold between 0 and 100000),
  allow_backorder boolean not null default false,
  is_default boolean not null default false,
  status text not null default 'active' check (status in ('active', 'archived')),
  position integer not null default 0 check (position >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id),
  unique (id, product_id, organization_id),
  foreign key (product_id, organization_id) references public.merchant_products(id, organization_id) on delete cascade
);
create unique index product_variants_org_sku_uidx on public.product_variants(organization_id, lower(sku)) where sku is not null;
create unique index product_variants_one_default_uidx on public.product_variants(product_id) where is_default and status = 'active';
create index product_variants_org_status_stock_idx on public.product_variants(organization_id, status, stock_quantity);
create index product_variants_product_position_idx on public.product_variants(product_id, position, created_at);
alter table public.product_variants enable row level security;
create policy "organization members read product variants" on public.product_variants
  for select to authenticated using (public.commerce_is_org_member(organization_id));
revoke all on public.product_variants from public, anon, authenticated;
grant select on public.product_variants to authenticated;

create table public.product_variant_option_values (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  product_id uuid not null,
  variant_id uuid not null,
  option_id uuid not null,
  option_value_id uuid not null,
  primary key (variant_id, option_id),
  foreign key (variant_id, product_id, organization_id) references public.product_variants(id, product_id, organization_id) on delete cascade,
  foreign key (option_value_id, option_id, product_id, organization_id) references public.product_option_values(id, option_id, product_id, organization_id) on delete cascade
);
create index product_variant_option_values_org_idx on public.product_variant_option_values(organization_id, product_id);
alter table public.product_variant_option_values enable row level security;
create policy "organization members read variant option values" on public.product_variant_option_values
  for select to authenticated using (public.commerce_is_org_member(organization_id));
revoke all on public.product_variant_option_values from public, anon, authenticated;
grant select on public.product_variant_option_values to authenticated;

-- Private Supabase Storage bucket metadata for product images ONLY.
-- No external URL column is permitted.
create table public.product_images (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  product_id uuid not null,
  bucket_id text not null default 'product-images' check (bucket_id = 'product-images'),
  storage_path text not null unique,
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  file_size_bytes bigint not null check (file_size_bytes > 0 and file_size_bytes <= 5242880),
  alt_text text not null default '' check (char_length(alt_text) <= 200),
  sort_order integer not null default 0 check (sort_order >= 0),
  is_primary boolean not null default false,
  uploaded_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (product_id, organization_id) references public.merchant_products(id, organization_id) on delete cascade,
  check (
    storage_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$'
    and split_part(storage_path, '/', 1) = organization_id::text
    and split_part(storage_path, '/', 2) = product_id::text
  ),
  check (
    (mime_type = 'image/jpeg' and storage_path like '%.jpg')
    or (mime_type = 'image/png' and storage_path like '%.png')
    or (mime_type = 'image/webp' and storage_path like '%.webp')
  )
);
create unique index product_images_one_primary_uidx on public.product_images(product_id) where is_primary;
create index product_images_org_created_idx on public.product_images(organization_id, created_at desc);
create index product_images_product_sort_idx on public.product_images(product_id, sort_order, created_at);
alter table public.product_images enable row level security;
create policy "organization members read product images" on public.product_images
  for select to authenticated using (public.commerce_is_org_member(organization_id));
revoke all on public.product_images from public, anon, authenticated;
grant select on public.product_images to authenticated;

-- Storage RLS helpers (keep storage.objects strict and never leak draft/archived assets).
create function public.is_published_product_image_path(p_path text)
returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.product_images img
    join public.merchant_products p
      on p.id = img.product_id and p.organization_id = img.organization_id
    join public.stores s
      on s.id = p.store_id and s.organization_id = p.organization_id
    where img.bucket_id = 'product-images'
      and img.storage_path = p_path
      and p.status = 'published'
      and s.status = 'published'
      and not exists (
        select 1 from public.organization_controls c
        where c.organization_id = img.organization_id and c.status = 'suspended'
      )
  )
$$;
revoke all on function public.is_published_product_image_path(text) from public;
grant execute on function public.is_published_product_image_path(text) to anon, authenticated;

create function public.is_org_member_for_image_path(p_path text)
returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  org_text text;
  org_uuid uuid;
begin
  if p_path is null or p_path !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/' then
    return false;
  end if;
  org_text := split_part(p_path, '/', 1);
  org_uuid := org_text::uuid;
  return public.commerce_is_org_member(org_uuid)
    and exists (
      select 1 from public.product_images img
      where img.bucket_id = 'product-images'
        and img.storage_path = p_path
        and img.organization_id = org_uuid
    );
end;
$$;
revoke all on function public.is_org_member_for_image_path(text) from public, anon;
grant execute on function public.is_org_member_for_image_path(text) to authenticated;

create function public.is_org_manager_for_image_upload_path(p_path text)
returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  org_uuid uuid;
  product_uuid uuid;
begin
  if p_path is null or p_path !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$' then
    return false;
  end if;
  org_uuid := split_part(p_path, '/', 1)::uuid;
  product_uuid := split_part(p_path, '/', 2)::uuid;
  return public.commerce_is_org_manager(org_uuid)
    and exists (
      select 1 from public.merchant_products p
      where p.id = product_uuid and p.organization_id = org_uuid
    );
end;
$$;
revoke all on function public.is_org_manager_for_image_upload_path(text) from public, anon;
grant execute on function public.is_org_manager_for_image_upload_path(text) to authenticated;

-- Provision the private product-images bucket and RLS policies when Supabase Storage exists.
-- Guarded so local PGlite / plain PostgreSQL test databases apply migrations cleanly.
do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values (
      'product-images',
      'product-images',
      false,
      5242880,
      array['image/jpeg', 'image/png', 'image/webp']
    )
    on conflict (id) do update set
      public = false,
      file_size_limit = 5242880,
      allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];
  end if;

  if to_regclass('storage.objects') is not null then
    execute 'drop policy if exists "public read published product images" on storage.objects';
    execute 'create policy "public read published product images" on storage.objects
      for select to anon, authenticated
      using (bucket_id = ''product-images'' and public.is_published_product_image_path(name))';

    execute 'drop policy if exists "org members read org product images" on storage.objects';
    execute 'create policy "org members read org product images" on storage.objects
      for select to authenticated
      using (bucket_id = ''product-images'' and public.is_org_member_for_image_path(name))';

    execute 'drop policy if exists "org managers upload product images" on storage.objects';
    execute 'create policy "org managers upload product images" on storage.objects
      for insert to authenticated
      with check (bucket_id = ''product-images'' and public.is_org_manager_for_image_upload_path(name))';

    execute 'drop policy if exists "org managers delete product images" on storage.objects';
    execute 'create policy "org managers delete product images" on storage.objects
      for delete to authenticated
      using (bucket_id = ''product-images'' and public.is_org_manager_for_image_upload_path(name))';
  end if;
end;
$$;

-- Owner/admin RPC: create or update a merchant product.
-- Product creation enforces the organization's plan limit transactionally.
-- Edits to existing products are never blocked by plan limits.
create function public.save_product(
  p_product_id uuid,
  p_organization_id uuid,
  p_store_id uuid,
  p_name text,
  p_slug text,
  p_description text,
  p_sku text,
  p_price_minor bigint,
  p_compare_at_price_minor bigint,
  p_currency text,
  p_low_stock_threshold integer,
  p_track_inventory boolean
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  saved_id uuid;
  clean_name text := trim(coalesce(p_name, ''));
  clean_slug text;
  clean_sku text := nullif(trim(coalesce(p_sku, '')), '');
  clean_currency text := upper(trim(coalesce(p_currency, 'USD')));
  product_limit integer;
  active_product_count bigint;
begin
  perform public.commerce_assert_org_manager(p_organization_id);

  if char_length(clean_name) not between 1 and 200 then
    raise exception 'Product name must be between 1 and 200 characters';
  end if;
  if coalesce(char_length(p_description), 0) > 10000 then
    raise exception 'Product description must be 10,000 characters or fewer';
  end if;
  if clean_sku is not null and (char_length(clean_sku) not between 1 and 64 or clean_sku !~ '^[A-Za-z0-9][A-Za-z0-9._-]*$') then
    raise exception 'SKU must start with a letter or number and contain only letters, numbers, dots, underscores, or hyphens';
  end if;
  if p_price_minor is not null and p_price_minor < 0 then
    raise exception 'Price cannot be negative';
  end if;
  if p_compare_at_price_minor is not null and p_compare_at_price_minor < 0 then
    raise exception 'Compare-at price cannot be negative';
  end if;
  if clean_currency !~ '^[A-Z]{3}$' then
    raise exception 'Currency must be a 3-letter ISO code';
  end if;
  if coalesce(p_low_stock_threshold, 5) not between 0 and 100000 then
    raise exception 'Low-stock threshold must be between 0 and 100000';
  end if;
  if not exists (
    select 1 from public.stores s where s.id = p_store_id and s.organization_id = p_organization_id
  ) then
    raise exception 'Store not found in this organization';
  end if;

  clean_slug := case
    when nullif(trim(coalesce(p_slug, '')), '') is null then public.commerce_slugify(clean_name)
    else lower(trim(p_slug))
  end;
  if clean_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' or char_length(clean_slug) not between 1 and 120 then
    raise exception 'Product URL slug must use lowercase letters, numbers, and hyphens';
  end if;

  if p_product_id is null then
    product_limit := public.commerce_organization_plan_limit(p_organization_id, 'products');
    select count(*) into active_product_count
    from public.merchant_products p
    where p.organization_id = p_organization_id and p.status <> 'archived';
    if active_product_count >= product_limit then
      raise exception using errcode = 'P0001', message = 'Plan product limit reached';
    end if;

    insert into public.merchant_products (
      organization_id, store_id, name, slug, description, sku, price_minor, compare_at_price_minor,
      currency, status, active, low_stock_threshold, track_inventory, created_by, updated_by
    ) values (
      p_organization_id, p_store_id, clean_name, clean_slug, coalesce(p_description, ''), clean_sku,
      p_price_minor, p_compare_at_price_minor, clean_currency, 'draft', false,
      coalesce(p_low_stock_threshold, 5), coalesce(p_track_inventory, true), caller, caller
    )
    returning id into saved_id;

    insert into public.product_variants (
      organization_id, product_id, title, sku, price_minor, compare_at_price_minor,
      currency, stock_quantity, low_stock_threshold, is_default, status, position
    ) values (
      p_organization_id, saved_id, 'Default', clean_sku, p_price_minor, p_compare_at_price_minor,
      clean_currency, 0, coalesce(p_low_stock_threshold, 5), true, 'active', 0
    );

    insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (
      p_organization_id, caller, 'product.created', 'product', saved_id,
      jsonb_build_object('store_id', p_store_id, 'slug', clean_slug, 'status', 'draft')
    );
  else
    update public.merchant_products
    set store_id = p_store_id,
        name = clean_name,
        slug = clean_slug,
        description = coalesce(p_description, ''),
        sku = clean_sku,
        price_minor = p_price_minor,
        compare_at_price_minor = p_compare_at_price_minor,
        currency = clean_currency,
        low_stock_threshold = coalesce(p_low_stock_threshold, 5),
        track_inventory = coalesce(p_track_inventory, true),
        updated_by = caller,
        updated_at = now()
    where id = p_product_id and organization_id = p_organization_id
    returning id into saved_id;

    if saved_id is null then
      raise exception 'Product not found';
    end if;

    insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (
      p_organization_id, caller, 'product.updated', 'product', saved_id,
      jsonb_build_object('store_id', p_store_id, 'slug', clean_slug)
    );
  end if;

  return saved_id;
end;
$$;
revoke all on function public.save_product(uuid, uuid, uuid, text, text, text, text, bigint, bigint, text, integer, boolean) from public, anon;
grant execute on function public.save_product(uuid, uuid, uuid, text, text, text, text, bigint, bigint, text, integer, boolean) to authenticated;

-- Owner/admin RPC: draft / publish / archive product.
-- Unarchiving re-checks the non-archived product limit to prevent bypass.
create function public.set_product_status(
  p_product_id uuid,
  p_organization_id uuid,
  p_status text
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  existing_row public.merchant_products%rowtype;
  product_limit integer;
  active_product_count bigint;
  has_priced_variant boolean;
begin
  perform public.commerce_assert_org_manager(p_organization_id);

  if p_status is null or p_status not in ('draft', 'published', 'archived') then
    raise exception 'Invalid product status';
  end if;

  select * into existing_row
  from public.merchant_products p
  where p.id = p_product_id and p.organization_id = p_organization_id
  for update;

  if not found then
    raise exception 'Product not found';
  end if;
  if existing_row.status = p_status then
    return;
  end if;

  if existing_row.status = 'archived' and p_status <> 'archived' then
    product_limit := public.commerce_organization_plan_limit(p_organization_id, 'products');
    select count(*) into active_product_count
    from public.merchant_products p
    where p.organization_id = p_organization_id and p.status <> 'archived';
    if active_product_count >= product_limit then
      raise exception using errcode = 'P0001', message = 'Plan product limit reached';
    end if;
  end if;

  if p_status = 'published' then
    select exists (
      select 1 from public.product_variants v
      where v.product_id = p_product_id
        and v.organization_id = p_organization_id
        and v.status = 'active'
        and coalesce(v.price_minor, existing_row.price_minor) is not null
        and coalesce(v.price_minor, existing_row.price_minor) >= 0
    ) into has_priced_variant;
    if not has_priced_variant then
      raise exception 'Add at least one active variant with a valid price before publishing';
    end if;
  end if;

  update public.merchant_products
  set status = p_status,
      active = (p_status = 'published'),
      published_at = case when p_status = 'published' then coalesce(existing_row.published_at, now()) else null end,
      updated_by = caller,
      updated_at = now()
  where id = p_product_id and organization_id = p_organization_id;

  insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (
    p_organization_id, caller, 'product.status_changed', 'product', p_product_id,
    jsonb_build_object('from', existing_row.status, 'to', p_status)
  );
end;
$$;
revoke all on function public.set_product_status(uuid, uuid, text) from public, anon;
grant execute on function public.set_product_status(uuid, uuid, text) to authenticated;

-- Owner/admin RPC: manage product options (up to 3 options, 30 values each).
create function public.save_product_options(
  p_product_id uuid,
  p_organization_id uuid,
  p_options jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  opt jsonb;
  val text;
  opt_idx integer := 0;
  val_idx integer;
  opt_name text;
  opt_id uuid;
  val_id uuid;
  val_clean text;
  seen_option_names text[] := array[]::text[];
  keep_option_ids uuid[] := array[]::uuid[];
  keep_value_ids uuid[];
  seen_values text[];
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if not exists (
    select 1 from public.merchant_products p
    where p.id = p_product_id and p.organization_id = p_organization_id
  ) then
    raise exception 'Product not found';
  end if;

  if p_options is null or jsonb_typeof(p_options) <> 'array' then
    raise exception 'Options must be a JSON array';
  end if;
  if jsonb_array_length(p_options) > 3 then
    raise exception 'A product supports up to 3 options';
  end if;

  for opt in select value from jsonb_array_elements(p_options) loop
    if jsonb_typeof(opt) <> 'object' then
      raise exception 'Each option must be an object';
    end if;
    opt_name := trim(coalesce(opt ->> 'name', ''));
    if char_length(opt_name) not between 1 and 40 then
      raise exception 'Option name must be between 1 and 40 characters';
    end if;
    if lower(opt_name) = any(seen_option_names) then
      raise exception 'Duplicate option name: %', opt_name;
    end if;
    seen_option_names := array_append(seen_option_names, lower(opt_name));

    if jsonb_typeof(opt -> 'values') <> 'array' or jsonb_array_length(opt -> 'values') not between 1 and 30 then
      raise exception 'Each option must contain 1 to 30 values';
    end if;

    select o.id into opt_id
    from public.product_options o
    where o.product_id = p_product_id and o.organization_id = p_organization_id and lower(o.name) = lower(opt_name);

    if opt_id is null then
      insert into public.product_options (organization_id, product_id, name, position)
      values (p_organization_id, p_product_id, opt_name, opt_idx)
      returning id into opt_id;
    else
      update public.product_options
      set name = opt_name, position = opt_idx
      where id = opt_id and organization_id = p_organization_id;
    end if;
    keep_option_ids := array_append(keep_option_ids, opt_id);

    keep_value_ids := array[]::uuid[];
    seen_values := array[]::text[];
    val_idx := 0;
    for val in select jsonb_array_elements_text(opt -> 'values') loop
      val_clean := trim(coalesce(val, ''));
      if char_length(val_clean) not between 1 and 60 then
        raise exception 'Option values must be between 1 and 60 characters';
      end if;
      if lower(val_clean) = any(seen_values) then
        raise exception 'Duplicate option value: %', val_clean;
      end if;
      seen_values := array_append(seen_values, lower(val_clean));

      insert into public.product_option_values (organization_id, product_id, option_id, value, position)
      values (p_organization_id, p_product_id, opt_id, val_clean, val_idx)
      on conflict (option_id, lower(value)) do update
        set value = excluded.value, position = excluded.position
      returning id into val_id;
      keep_value_ids := array_append(keep_value_ids, val_id);
      val_idx := val_idx + 1;
    end loop;

    delete from public.product_option_values
    where option_id = opt_id
      and organization_id = p_organization_id
      and not (id = any(keep_value_ids));

    opt_idx := opt_idx + 1;
  end loop;

  delete from public.product_options
  where product_id = p_product_id
    and organization_id = p_organization_id
    and not (id = any(keep_option_ids));

  insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (
    p_organization_id, caller, 'product_option.updated', 'product', p_product_id,
    jsonb_build_object('option_count', opt_idx)
  );

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', o.id,
        'name', o.name,
        'position', o.position,
        'values', coalesce((
          select jsonb_agg(jsonb_build_object('id', v.id, 'value', v.value, 'position', v.position) order by v.position)
          from public.product_option_values v
          where v.option_id = o.id
        ), '[]'::jsonb)
      ) order by o.position
    )
    from public.product_options o
    where o.product_id = p_product_id and o.organization_id = p_organization_id
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.save_product_options(uuid, uuid, jsonb) from public, anon;
grant execute on function public.save_product_options(uuid, uuid, jsonb) to authenticated;

-- Owner/admin RPC: create or update product variant metadata (stock mutated via inventory RPCs).
create function public.save_product_variant(
  p_variant_id uuid,
  p_organization_id uuid,
  p_product_id uuid,
  p_title text,
  p_sku text,
  p_price_minor bigint,
  p_compare_at_price_minor bigint,
  p_currency text,
  p_low_stock_threshold integer,
  p_allow_backorder boolean,
  p_is_default boolean,
  p_option_value_ids uuid[] default array[]::uuid[]
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  clean_title text := trim(coalesce(p_title, ''));
  clean_sku text := nullif(trim(coalesce(p_sku, '')), '');
  clean_currency text := upper(trim(coalesce(p_currency, 'USD')));
  saved_id uuid;
  val_id uuid;
  matched_option_id uuid;
  seen_option_ids uuid[] := array[]::uuid[];
  next_pos integer;
begin
  perform public.commerce_assert_org_manager(p_organization_id);

  if not exists (
    select 1 from public.merchant_products p
    where p.id = p_product_id and p.organization_id = p_organization_id
  ) then
    raise exception 'Product not found';
  end if;
  if char_length(clean_title) not between 1 and 160 then
    raise exception 'Variant title must be between 1 and 160 characters';
  end if;
  if clean_sku is not null and (char_length(clean_sku) not between 1 and 64 or clean_sku !~ '^[A-Za-z0-9][A-Za-z0-9._-]*$') then
    raise exception 'SKU must start with a letter or number and contain only letters, numbers, dots, underscores, or hyphens';
  end if;
  if p_price_minor is not null and p_price_minor < 0 then
    raise exception 'Variant price cannot be negative';
  end if;
  if p_compare_at_price_minor is not null and p_compare_at_price_minor < 0 then
    raise exception 'Variant compare-at price cannot be negative';
  end if;
  if clean_currency !~ '^[A-Z]{3}$' then
    raise exception 'Currency must be a 3-letter ISO code';
  end if;
  if coalesce(p_low_stock_threshold, 5) not between 0 and 100000 then
    raise exception 'Low-stock threshold must be between 0 and 100000';
  end if;

  if p_option_value_ids is not null then
    foreach val_id in array p_option_value_ids loop
      select ov.option_id into matched_option_id
      from public.product_option_values ov
      where ov.id = val_id and ov.product_id = p_product_id and ov.organization_id = p_organization_id;
      if matched_option_id is null then
        raise exception 'Selected option value does not belong to this product';
      end if;
      if matched_option_id = any(seen_option_ids) then
        raise exception 'A variant can only pick one value per product option';
      end if;
      seen_option_ids := array_append(seen_option_ids, matched_option_id);
    end loop;
  end if;

  if coalesce(p_is_default, false) then
    update public.product_variants
    set is_default = false, updated_at = now()
    where product_id = p_product_id and organization_id = p_organization_id and is_default;
  end if;

  if p_variant_id is null then
    select coalesce(max(position), -1) + 1 into next_pos
    from public.product_variants
    where product_id = p_product_id and organization_id = p_organization_id;

    insert into public.product_variants (
      organization_id, product_id, title, sku, price_minor, compare_at_price_minor,
      currency, stock_quantity, low_stock_threshold, allow_backorder, is_default, status, position
    ) values (
      p_organization_id, p_product_id, clean_title, clean_sku, p_price_minor, p_compare_at_price_minor,
      clean_currency, 0, coalesce(p_low_stock_threshold, 5), coalesce(p_allow_backorder, false),
      coalesce(p_is_default, false), 'active', next_pos
    )
    returning id into saved_id;

    insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (
      p_organization_id, caller, 'variant.created', 'variant', saved_id,
      jsonb_build_object('product_id', p_product_id, 'sku', clean_sku)
    );
  else
    update public.product_variants
    set title = clean_title,
        sku = clean_sku,
        price_minor = p_price_minor,
        compare_at_price_minor = p_compare_at_price_minor,
        currency = clean_currency,
        low_stock_threshold = coalesce(p_low_stock_threshold, 5),
        allow_backorder = coalesce(p_allow_backorder, false),
        is_default = case when p_is_default is null then is_default else p_is_default end,
        updated_at = now()
    where id = p_variant_id and product_id = p_product_id and organization_id = p_organization_id
    returning id into saved_id;

    if saved_id is null then
      raise exception 'Variant not found';
    end if;

    insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (
      p_organization_id, caller, 'variant.updated', 'variant', saved_id,
      jsonb_build_object('product_id', p_product_id, 'sku', clean_sku)
    );
  end if;

  if p_option_value_ids is not null then
    delete from public.product_variant_option_values
    where variant_id = saved_id and organization_id = p_organization_id;

    foreach val_id in array p_option_value_ids loop
      insert into public.product_variant_option_values (organization_id, product_id, variant_id, option_id, option_value_id)
      select p_organization_id, p_product_id, saved_id, ov.option_id, ov.id
      from public.product_option_values ov
      where ov.id = val_id and ov.product_id = p_product_id and ov.organization_id = p_organization_id;
    end loop;
  end if;

  return saved_id;
end;
$$;
revoke all on function public.save_product_variant(uuid, uuid, uuid, text, text, bigint, bigint, text, integer, boolean, boolean, uuid[]) from public, anon;
grant execute on function public.save_product_variant(uuid, uuid, uuid, text, text, bigint, bigint, text, integer, boolean, boolean, uuid[]) to authenticated;

create function public.set_product_variant_status(
  p_variant_id uuid,
  p_organization_id uuid,
  p_status text
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  v_row public.product_variants%rowtype;
  p_status_parent text;
  remaining_active bigint;
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if p_status is null or p_status not in ('active', 'archived') then
    raise exception 'Invalid variant status';
  end if;

  select * into v_row
  from public.product_variants
  where id = p_variant_id and organization_id = p_organization_id
  for update;
  if not found then
    raise exception 'Variant not found';
  end if;
  if v_row.status = p_status then
    return;
  end if;

  if p_status = 'archived' then
    select status into p_status_parent
    from public.merchant_products
    where id = v_row.product_id and organization_id = p_organization_id;

    select count(*) into remaining_active
    from public.product_variants
    where product_id = v_row.product_id
      and organization_id = p_organization_id
      and status = 'active'
      and id <> p_variant_id;

    if p_status_parent = 'published' and remaining_active = 0 then
      raise exception 'Published products must keep at least one active variant';
    end if;
  end if;

  update public.product_variants
  set status = p_status,
      is_default = case when p_status = 'archived' then false else is_default end,
      updated_at = now()
  where id = p_variant_id and organization_id = p_organization_id;

  insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (
    p_organization_id, caller, 'variant.status_changed', 'variant', p_variant_id,
    jsonb_build_object('product_id', v_row.product_id, 'from', v_row.status, 'to', p_status)
  );
end;
$$;
revoke all on function public.set_product_variant_status(uuid, uuid, text) from public, anon;
grant execute on function public.set_product_variant_status(uuid, uuid, text) to authenticated;

-- Owner/admin RPCs for private product-images metadata (storage quota enforced transactionally).
create function public.attach_product_image(
  p_organization_id uuid,
  p_product_id uuid,
  p_storage_path text,
  p_mime_type text,
  p_file_size_bytes bigint,
  p_alt_text text default '',
  p_is_primary boolean default false
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  storage_limit_mb integer;
  storage_limit_bytes bigint;
  used_bytes bigint;
  image_count bigint;
  next_sort integer;
  make_primary boolean;
  saved_id uuid;
begin
  perform public.commerce_assert_org_manager(p_organization_id);

  if not exists (
    select 1 from public.merchant_products p
    where p.id = p_product_id and p.organization_id = p_organization_id
  ) then
    raise exception 'Product not found';
  end if;

  if p_mime_type is null or p_mime_type not in ('image/jpeg', 'image/png', 'image/webp') then
    raise exception 'Only JPEG, PNG, and WebP images are permitted';
  end if;
  if p_file_size_bytes is null or p_file_size_bytes <= 0 or p_file_size_bytes > 5242880 then
    raise exception 'Image must be between 1 byte and 5 MB';
  end if;
  if p_storage_path is null
    or p_storage_path !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$'
    or split_part(p_storage_path, '/', 1) <> p_organization_id::text
    or split_part(p_storage_path, '/', 2) <> p_product_id::text then
    raise exception 'Invalid organization-scoped storage path';
  end if;
  if coalesce(char_length(p_alt_text), 0) > 200 then
    raise exception 'Alt text must be 200 characters or fewer';
  end if;

  storage_limit_mb := public.commerce_organization_plan_limit(p_organization_id, 'storage_mb');
  storage_limit_bytes := storage_limit_mb::bigint * 1048576;

  select coalesce(sum(file_size_bytes), 0) into used_bytes
  from public.product_images
  where organization_id = p_organization_id;

  if used_bytes + p_file_size_bytes > storage_limit_bytes then
    raise exception using errcode = 'P0001', message = 'Plan storage limit reached';
  end if;

  select count(*), coalesce(max(sort_order), -1) + 1 into image_count, next_sort
  from public.product_images
  where product_id = p_product_id and organization_id = p_organization_id;

  if image_count >= 10 then
    raise exception 'A product supports up to 10 images';
  end if;

  make_primary := (image_count = 0) or coalesce(p_is_primary, false);
  if make_primary then
    update public.product_images
    set is_primary = false
    where product_id = p_product_id and organization_id = p_organization_id and is_primary;
  end if;

  insert into public.product_images (
    organization_id, product_id, bucket_id, storage_path, mime_type, file_size_bytes,
    alt_text, sort_order, is_primary, uploaded_by
  ) values (
    p_organization_id, p_product_id, 'product-images', p_storage_path, p_mime_type,
    p_file_size_bytes, trim(coalesce(p_alt_text, '')), next_sort, make_primary, caller
  )
  returning id into saved_id;

  insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (
    p_organization_id, caller, 'product_image.attached', 'product_image', saved_id,
    jsonb_build_object('product_id', p_product_id, 'mime_type', p_mime_type, 'file_size_bytes', p_file_size_bytes)
  );

  return saved_id;
end;
$$;
revoke all on function public.attach_product_image(uuid, uuid, text, text, bigint, text, boolean) from public, anon;
grant execute on function public.attach_product_image(uuid, uuid, text, text, bigint, text, boolean) to authenticated;

create function public.remove_product_image(
  p_image_id uuid,
  p_organization_id uuid
) returns text
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  img_row public.product_images%rowtype;
  replacement_id uuid;
begin
  perform public.commerce_assert_org_manager(p_organization_id);

  select * into img_row
  from public.product_images
  where id = p_image_id and organization_id = p_organization_id
  for update;

  if not found then
    raise exception 'Image not found';
  end if;

  delete from public.product_images where id = p_image_id and organization_id = p_organization_id;

  if img_row.is_primary then
    select id into replacement_id
    from public.product_images
    where product_id = img_row.product_id and organization_id = p_organization_id
    order by sort_order asc, created_at asc
    limit 1;
    if replacement_id is not null then
      update public.product_images set is_primary = true where id = replacement_id;
    end if;
  end if;

  insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (
    p_organization_id, caller, 'product_image.removed', 'product_image', p_image_id,
    jsonb_build_object('product_id', img_row.product_id, 'file_size_bytes', img_row.file_size_bytes)
  );

  return img_row.storage_path;
end;
$$;
revoke all on function public.remove_product_image(uuid, uuid) from public, anon;
grant execute on function public.remove_product_image(uuid, uuid) to authenticated;

create function public.reorder_product_images(
  p_organization_id uuid,
  p_product_id uuid,
  p_image_ids uuid[]
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  idx integer := 0;
  img_id uuid;
  owned_count integer;
begin
  perform public.commerce_assert_org_manager(p_organization_id);

  if p_image_ids is null or array_length(p_image_ids, 1) is null then
    raise exception 'Provide at least one image ID';
  end if;

  select count(*) into owned_count
  from public.product_images
  where product_id = p_product_id and organization_id = p_organization_id and id = any(p_image_ids);
  if owned_count <> array_length(p_image_ids, 1) then
    raise exception 'Invalid image list for this product';
  end if;

  update public.product_images
  set is_primary = false
  where product_id = p_product_id and organization_id = p_organization_id;

  foreach img_id in array p_image_ids loop
    update public.product_images
    set sort_order = idx, is_primary = (idx = 0)
    where id = img_id and product_id = p_product_id and organization_id = p_organization_id;
    idx := idx + 1;
  end loop;

  insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (
    p_organization_id, caller, 'product_image.reordered', 'product', p_product_id,
    jsonb_build_object('count', idx)
  );
end;
$$;
revoke all on function public.reorder_product_images(uuid, uuid, uuid[]) from public, anon;
grant execute on function public.reorder_product_images(uuid, uuid, uuid[]) to authenticated;

-- Curated public storefront image projection: returns NULL for draft/archived/unpublished/suspended assets.
create function public.get_published_product_image_ref(p_image_id uuid)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'storage_path', img.storage_path,
    'mime_type', img.mime_type,
    'file_size_bytes', img.file_size_bytes,
    'alt_text', img.alt_text
  )
  from public.product_images img
  join public.merchant_products p
    on p.id = img.product_id and p.organization_id = img.organization_id
  join public.stores s
    on s.id = p.store_id and s.organization_id = p.organization_id
  where img.id = p_image_id
    and p.status = 'published'
    and s.status = 'published'
    and not exists (
      select 1 from public.organization_controls c
      where c.organization_id = img.organization_id and c.status = 'suspended'
    )
$$;
revoke all on function public.get_published_product_image_ref(uuid) from public;
grant execute on function public.get_published_product_image_ref(uuid) to anon, authenticated;

-- Curated public storefront catalog projection: strictly published products in published stores.
-- Never returns draft/archived products, organization IDs, storage paths, or exact private stock counts.
create function public.get_published_store_products(p_slug text)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'slug', p.slug,
        'name', p.name,
        'description', p.description,
        'price_minor', coalesce(
          (select v.price_minor from public.product_variants v
           where v.product_id = p.id and v.status = 'active' and v.is_default and v.price_minor is not null
           limit 1),
          p.price_minor,
          (select v.price_minor from public.product_variants v
           where v.product_id = p.id and v.status = 'active' and v.price_minor is not null
           order by v.position asc, v.created_at asc
           limit 1)
        ),
        'compare_at_price_minor', p.compare_at_price_minor,
        'currency', coalesce(p.currency, 'USD'),
        'primary_image_id', (
          select img.id from public.product_images img
          where img.product_id = p.id
          order by img.is_primary desc, img.sort_order asc, img.created_at asc
          limit 1
        ),
        'images', coalesce((
          select jsonb_agg(
            jsonb_build_object(
              'id', img.id,
              'alt_text', img.alt_text,
              'sort_order', img.sort_order,
              'is_primary', img.is_primary
            ) order by img.is_primary desc, img.sort_order asc, img.created_at asc
          )
          from public.product_images img
          where img.product_id = p.id
        ), '[]'::jsonb),
        'variants', coalesce((
          select jsonb_agg(
            jsonb_build_object(
              'title', v.title,
              'price_minor', coalesce(v.price_minor, p.price_minor),
              'currency', v.currency,
              'availability', case
                when not p.track_inventory then 'in_stock'
                when v.stock_quantity > v.low_stock_threshold then 'in_stock'
                when v.stock_quantity > 0 then 'low_stock'
                when v.allow_backorder then 'backorder'
                else 'out_of_stock'
              end,
              'options', coalesce((
                select jsonb_object_agg(o.name, ov.value order by o.position)
                from public.product_variant_option_values vov
                join public.product_options o on o.id = vov.option_id
                join public.product_option_values ov on ov.id = vov.option_value_id
                where vov.variant_id = v.id
              ), '{}'::jsonb)
            ) order by v.position asc, v.created_at asc
          )
          from public.product_variants v
          where v.product_id = p.id and v.status = 'active'
        ), '[]'::jsonb)
      ) order by p.published_at desc nulls last, p.created_at desc
    )
    from public.merchant_products p
    join public.stores s on s.id = p.store_id and s.organization_id = p.organization_id
    where s.slug = p_slug
      and s.status = 'published'
      and p.status = 'published'
      and not exists (
        select 1 from public.organization_controls c
        where c.organization_id = s.organization_id and c.status = 'suspended'
      )
  ), '[]'::jsonb)
$$;
revoke all on function public.get_published_store_products(text) from public;
grant execute on function public.get_published_store_products(text) to anon, authenticated;

create function public.get_published_store_product(p_store_slug text, p_product_slug text)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select elem
  from jsonb_array_elements(public.get_published_store_products(p_store_slug)) as elem
  where elem ->> 'slug' = p_product_slug
  limit 1
$$;
revoke all on function public.get_published_store_product(text, text) from public;
grant execute on function public.get_published_store_product(text, text) to anon, authenticated;
