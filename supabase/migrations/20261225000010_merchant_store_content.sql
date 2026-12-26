-- Merchant store content: collections, custom pages and storefront navigation.
-- Additive only. All writes go through owner/admin SECURITY DEFINER RPCs; client
-- roles receive SELECT only and every table is protected by tenant RLS.

create table public.collections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  store_id uuid not null,
  name text not null check (char_length(trim(name)) between 1 and 120),
  slug text not null check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' and char_length(slug) between 1 and 120),
  description text not null default '' check (char_length(description) <= 1000),
  kind text not null default 'manual' check (kind in ('manual', 'automated')),
  rule jsonb not null default '{}'::jsonb check (jsonb_typeof(rule) = 'object'),
  status text not null default 'draft' check (status in ('draft', 'published')),
  position integer not null default 0 check (position >= 0),
  published_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id),
  unique (store_id, slug),
  check ((status = 'published') = (published_at is not null)),
  foreign key (store_id, organization_id) references public.stores(id, organization_id) on delete cascade
);
create index collections_org_store_idx on public.collections(organization_id, store_id, position, created_at);
alter table public.collections enable row level security;
create policy "organization members read collections" on public.collections for select to authenticated
  using (public.commerce_is_org_member(organization_id));
revoke all on public.collections from public, anon, authenticated;
grant select on public.collections to authenticated;

create table public.collection_products (
  collection_id uuid not null,
  product_id uuid not null,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  position integer not null default 0 check (position >= 0),
  created_at timestamptz not null default now(),
  primary key (collection_id, product_id),
  foreign key (collection_id, organization_id) references public.collections(id, organization_id) on delete cascade,
  foreign key (product_id, organization_id) references public.merchant_products(id, organization_id) on delete cascade
);
create index collection_products_org_product_idx on public.collection_products(organization_id, product_id);
alter table public.collection_products enable row level security;
create policy "organization members read collection products" on public.collection_products for select to authenticated
  using (public.commerce_is_org_member(organization_id));
revoke all on public.collection_products from public, anon, authenticated;
grant select on public.collection_products to authenticated;

create table public.storefront_pages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  store_id uuid not null,
  slug text not null check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' and char_length(slug) between 1 and 120),
  title text not null check (char_length(trim(title)) between 1 and 160),
  body text not null default '' check (char_length(body) <= 20000),
  seo_title text not null default '' check (char_length(seo_title) <= 70),
  seo_description text not null default '' check (char_length(seo_description) <= 200),
  status text not null default 'draft' check (status in ('draft', 'published')),
  published_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id),
  unique (store_id, slug),
  check ((status = 'published') = (published_at is not null)),
  foreign key (store_id, organization_id) references public.stores(id, organization_id) on delete cascade
);
create index storefront_pages_org_store_idx on public.storefront_pages(organization_id, store_id, updated_at desc);
alter table public.storefront_pages enable row level security;
create policy "organization members read storefront pages" on public.storefront_pages for select to authenticated
  using (public.commerce_is_org_member(organization_id));
revoke all on public.storefront_pages from public, anon, authenticated;
grant select on public.storefront_pages to authenticated;

create table public.navigation_menus (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  store_id uuid not null,
  handle text not null check (handle ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' and char_length(handle) between 1 and 60),
  title text not null check (char_length(trim(title)) between 1 and 100),
  is_default boolean not null default false,
  status text not null default 'draft' check (status in ('draft', 'published')),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id),
  unique (store_id, handle),
  foreign key (store_id, organization_id) references public.stores(id, organization_id) on delete cascade
);
create unique index navigation_menus_one_default_idx on public.navigation_menus(store_id) where is_default;
create index navigation_menus_org_store_idx on public.navigation_menus(organization_id, store_id, created_at);
alter table public.navigation_menus enable row level security;
create policy "organization members read navigation menus" on public.navigation_menus for select to authenticated
  using (public.commerce_is_org_member(organization_id));
revoke all on public.navigation_menus from public, anon, authenticated;
grant select on public.navigation_menus to authenticated;

create table public.navigation_links (
  id uuid primary key default gen_random_uuid(),
  menu_id uuid not null,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  store_id uuid not null,
  parent_id uuid,
  label text not null check (char_length(trim(label)) between 1 and 60),
  href text not null check (char_length(href) between 1 and 500),
  position integer not null default 0 check (position >= 0),
  status text not null default 'published' check (status in ('draft', 'published')),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (menu_id, organization_id) references public.navigation_menus(id, organization_id) on delete cascade,
  foreign key (parent_id, organization_id) references public.navigation_links(id, organization_id) on delete cascade,
  foreign key (store_id, organization_id) references public.stores(id, organization_id) on delete cascade
);
create index navigation_links_menu_idx on public.navigation_links(menu_id, parent_id, position, created_at);
create index navigation_links_org_store_idx on public.navigation_links(organization_id, store_id);
alter table public.navigation_links enable row level security;
create policy "organization members read navigation links" on public.navigation_links for select to authenticated
  using (public.commerce_is_org_member(organization_id));
revoke all on public.navigation_links from public, anon, authenticated;
grant select on public.navigation_links to authenticated;

-- Validate the small, deliberately non-HTML rule language used by automated collections.
create function public.collection_rule_is_valid(p_rule jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
declare k text; v jsonb;
begin
  if p_rule is null or jsonb_typeof(p_rule) <> 'object' then return false; end if;
  for k, v in select key, value from jsonb_each(p_rule) loop
    if k not in ('product_status', 'price_min_minor', 'price_max_minor', 'sku_prefix', 'name_contains') then return false; end if;
    if k = 'product_status' and (jsonb_typeof(v) <> 'string' or v #>> '{}' not in ('any', 'published', 'draft')) then return false; end if;
    if k in ('price_min_minor', 'price_max_minor') and (jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric < 0 or (v #>> '{}')::numeric > 9223372036854775807) then return false; end if;
    if k in ('sku_prefix', 'name_contains') and (jsonb_typeof(v) <> 'string' or char_length(v #>> '{}') > 100) then return false; end if;
  end loop;
  return true;
end;
$$;
revoke all on function public.collection_rule_is_valid(jsonb) from public, anon, authenticated;

create function public.save_collection(
  p_collection_id uuid, p_organization_id uuid, p_store_id uuid, p_name text, p_slug text,
  p_description text, p_kind text, p_rule jsonb, p_status text, p_position integer default 0
) returns uuid language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid(); clean_slug text; saved_id uuid; old_kind text;
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if char_length(trim(coalesce(p_name, ''))) not between 1 and 120
    or char_length(coalesce(p_description, '')) > 1000
    or p_kind not in ('manual', 'automated') or p_status not in ('draft', 'published')
    or coalesce(p_position, 0) < 0 or coalesce(p_position, 0) > 1000000
    or not public.collection_rule_is_valid(coalesce(p_rule, '{}'::jsonb)) then
    raise exception 'Invalid collection configuration';
  end if;
  if not exists (select 1 from public.stores s where s.id = p_store_id and s.organization_id = p_organization_id) then
    raise exception 'Store not found in this organization';
  end if;
  clean_slug := case when nullif(trim(coalesce(p_slug, '')), '') is null
    then public.commerce_slugify(p_name) else lower(trim(p_slug)) end;
  if clean_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' or char_length(clean_slug) > 120 then
    raise exception 'Collection URL slug must use lowercase letters, numbers, and hyphens';
  end if;
  if p_collection_id is null then
    insert into public.collections (organization_id, store_id, name, slug, description, kind, rule, status, position, published_at, created_by, updated_by)
    values (p_organization_id, p_store_id, trim(p_name), clean_slug, coalesce(p_description, ''), p_kind,
      coalesce(p_rule, '{}'::jsonb), p_status, coalesce(p_position, 0),
      case when p_status = 'published' then now() end, caller, caller)
    returning id into saved_id;
  else
    select kind into old_kind from public.collections where id = p_collection_id and organization_id = p_organization_id for update;
    if not found then raise exception 'Collection not found'; end if;
    update public.collections set store_id = p_store_id, name = trim(p_name), slug = clean_slug,
      description = coalesce(p_description, ''), kind = p_kind, rule = coalesce(p_rule, '{}'::jsonb),
      status = p_status, position = coalesce(p_position, 0),
      published_at = case when p_status = 'published' then coalesce(published_at, now()) else null end,
      updated_by = caller, updated_at = now()
    where id = p_collection_id and organization_id = p_organization_id returning id into saved_id;
    if p_kind = 'automated' or old_kind = 'automated' then
      delete from public.collection_products where collection_id = p_collection_id and organization_id = p_organization_id;
    end if;
  end if;
  return saved_id;
end;
$$;
revoke all on function public.save_collection(uuid, uuid, uuid, text, text, text, text, jsonb, text, integer) from public, anon;
grant execute on function public.save_collection(uuid, uuid, uuid, text, text, text, text, jsonb, text, integer) to authenticated;

create function public.set_collection_status(p_collection_id uuid, p_organization_id uuid, p_status text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if p_status not in ('draft', 'published') then raise exception 'Invalid collection status'; end if;
  update public.collections set status = p_status,
    published_at = case when p_status = 'published' then coalesce(published_at, now()) else null end,
    updated_by = auth.uid(), updated_at = now()
  where id = p_collection_id and organization_id = p_organization_id;
  if not found then raise exception 'Collection not found'; end if;
end;
$$;
revoke all on function public.set_collection_status(uuid, uuid, text) from public, anon;
grant execute on function public.set_collection_status(uuid, uuid, text) to authenticated;

create function public.delete_collection(p_collection_id uuid, p_organization_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  delete from public.collections where id = p_collection_id and organization_id = p_organization_id;
  if not found then raise exception 'Collection not found'; end if;
end;
$$;
revoke all on function public.delete_collection(uuid, uuid) from public, anon;
grant execute on function public.delete_collection(uuid, uuid) to authenticated;

create function public.save_collection_products(
  p_collection_id uuid, p_organization_id uuid, p_product_ids uuid[], p_positions integer[]
) returns void language plpgsql security definer set search_path = '' as $$
declare c public.collections%rowtype; product_uuid uuid; position_integer integer; idx integer := 0;
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  select * into c from public.collections where id = p_collection_id and organization_id = p_organization_id for update;
  if not found then raise exception 'Collection not found'; end if;
  if c.kind <> 'manual' then raise exception 'Automated collections are populated by their rules'; end if;
  if p_product_ids is null then p_product_ids := array[]::uuid[]; end if;
  if p_positions is null then p_positions := array[]::integer[]; end if;
  if coalesce(array_length(p_product_ids, 1), 0) > 1000 or array_length(p_product_ids, 1) is distinct from array_length(p_positions, 1) then
    raise exception 'Collection product and position lists must have the same length (maximum 1000)';
  end if;
  foreach product_uuid in array p_product_ids loop
    idx := idx + 1;
    position_integer := coalesce(p_positions[idx], idx - 1);
    if position_integer < 0 or position_integer > 1000000 then raise exception 'Invalid collection product position'; end if;
    if not exists (select 1 from public.merchant_products p where p.id = product_uuid and p.organization_id = p_organization_id and p.store_id = c.store_id) then
      raise exception 'Every assigned product must belong to this collection store';
    end if;
    if exists (select 1 from unnest(p_product_ids) with ordinality as duplicate(id, ord)
      where duplicate.id = product_uuid and duplicate.ord <> idx) then
      raise exception 'A product can only be assigned once';
    end if;
  end loop;
  delete from public.collection_products where collection_id = p_collection_id and organization_id = p_organization_id;
  insert into public.collection_products (collection_id, product_id, organization_id, position)
  select p_collection_id, item.product_id, p_organization_id, coalesce(item.position, item.ord - 1)
  from unnest(p_product_ids, p_positions) with ordinality as item(product_id, position, ord);
end;
$$;
revoke all on function public.save_collection_products(uuid, uuid, uuid[], integer[]) from public, anon;
grant execute on function public.save_collection_products(uuid, uuid, uuid[], integer[]) to authenticated;

-- Return the actual products for either a manual assignment or an automated rule.
create function public.get_collection_products(p_collection_id uuid, p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c public.collections%rowtype;
begin
  perform public.commerce_assert_org_member(p_organization_id);
  select * into c from public.collections where id = p_collection_id and organization_id = p_organization_id;
  if not found then return null; end if;
  if c.kind = 'manual' then
    return coalesce((select jsonb_agg(jsonb_build_object(
      'id', p.id, 'name', p.name, 'slug', p.slug, 'status', p.status,
      'price_minor', p.price_minor, 'currency', p.currency, 'position', cp.position
    ) order by cp.position, p.name) from public.collection_products cp
      join public.merchant_products p on p.id = cp.product_id and p.organization_id = cp.organization_id
      where cp.collection_id = c.id and cp.organization_id = p_organization_id), '[]'::jsonb);
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id', ranked.id, 'name', ranked.name, 'slug', ranked.slug, 'status', ranked.status,
    'price_minor', ranked.price_minor, 'currency', ranked.currency, 'position', ranked.position
  ) order by ranked.name) from (
    select p.*, row_number() over (order by p.name) as position from public.merchant_products p
    where p.organization_id = p_organization_id and p.store_id = c.store_id
      and (coalesce(c.rule ->> 'product_status', 'any') = 'any' or p.status = c.rule ->> 'product_status')
      and (c.rule -> 'price_min_minor' is null or p.price_minor >= (c.rule ->> 'price_min_minor')::bigint)
      and (c.rule -> 'price_max_minor' is null or p.price_minor <= (c.rule ->> 'price_max_minor')::bigint)
      and (coalesce(c.rule ->> 'sku_prefix', '') = '' or p.sku like (c.rule ->> 'sku_prefix') || '%')
      and (coalesce(c.rule ->> 'name_contains', '') = '' or p.name ilike '%' || (c.rule ->> 'name_contains') || '%')
  ) ranked
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.get_collection_products(uuid, uuid) from public, anon;
grant execute on function public.get_collection_products(uuid, uuid) to authenticated;

create function public.save_storefront_page(
  p_page_id uuid, p_organization_id uuid, p_store_id uuid, p_slug text, p_title text,
  p_body text, p_seo_title text, p_seo_description text, p_status text
) returns uuid language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid(); clean_slug text; saved_id uuid;
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if char_length(trim(coalesce(p_title, ''))) not between 1 and 160
    or char_length(coalesce(p_body, '')) > 20000 or char_length(coalesce(p_seo_title, '')) > 70
    or char_length(coalesce(p_seo_description, '')) > 200 or p_status not in ('draft', 'published') then
    raise exception 'Invalid storefront page';
  end if;
  if not exists (select 1 from public.stores s where s.id = p_store_id and s.organization_id = p_organization_id) then
    raise exception 'Store not found in this organization';
  end if;
  clean_slug := case when nullif(trim(coalesce(p_slug, '')), '') is null
    then public.commerce_slugify(p_title) else lower(trim(p_slug)) end;
  if clean_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' or char_length(clean_slug) > 120 then
    raise exception 'Page URL slug must use lowercase letters, numbers, and hyphens';
  end if;
  if p_page_id is null then
    insert into public.storefront_pages (organization_id, store_id, slug, title, body, seo_title, seo_description, status, published_at, created_by, updated_by)
    values (p_organization_id, p_store_id, clean_slug, trim(p_title), coalesce(p_body, ''), coalesce(p_seo_title, ''), coalesce(p_seo_description, ''),
      p_status, case when p_status = 'published' then now() end, caller, caller) returning id into saved_id;
  else
    update public.storefront_pages set store_id = p_store_id, slug = clean_slug, title = trim(p_title), body = coalesce(p_body, ''),
      seo_title = coalesce(p_seo_title, ''), seo_description = coalesce(p_seo_description, ''), status = p_status,
      published_at = case when p_status = 'published' then coalesce(published_at, now()) else null end,
      updated_by = caller, updated_at = now()
    where id = p_page_id and organization_id = p_organization_id returning id into saved_id;
    if saved_id is null then raise exception 'Page not found'; end if;
  end if;
  return saved_id;
end;
$$;
revoke all on function public.save_storefront_page(uuid, uuid, uuid, text, text, text, text, text, text) from public, anon;
grant execute on function public.save_storefront_page(uuid, uuid, uuid, text, text, text, text, text, text) to authenticated;

create function public.set_storefront_page_status(p_page_id uuid, p_organization_id uuid, p_status text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if p_status not in ('draft', 'published') then raise exception 'Invalid page status'; end if;
  update public.storefront_pages set status = p_status,
    published_at = case when p_status = 'published' then coalesce(published_at, now()) else null end,
    updated_by = auth.uid(), updated_at = now() where id = p_page_id and organization_id = p_organization_id;
  if not found then raise exception 'Page not found'; end if;
end;
$$;
revoke all on function public.set_storefront_page_status(uuid, uuid, text) from public, anon;
grant execute on function public.set_storefront_page_status(uuid, uuid, text) to authenticated;

create function public.delete_storefront_page(p_page_id uuid, p_organization_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  delete from public.storefront_pages where id = p_page_id and organization_id = p_organization_id;
  if not found then raise exception 'Page not found'; end if;
end;
$$;
revoke all on function public.delete_storefront_page(uuid, uuid) from public, anon;
grant execute on function public.delete_storefront_page(uuid, uuid) to authenticated;

create function public.save_navigation_menu(
  p_menu_id uuid, p_organization_id uuid, p_store_id uuid, p_handle text, p_title text,
  p_is_default boolean, p_status text
) returns uuid language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid(); saved_id uuid; clean_handle text; old_store uuid;
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if char_length(trim(coalesce(p_title, ''))) not between 1 and 100 or p_status not in ('draft', 'published') then
    raise exception 'Invalid navigation menu';
  end if;
  clean_handle := case when nullif(trim(coalesce(p_handle, '')), '') is null
    then public.commerce_slugify(p_title) else lower(trim(p_handle)) end;
  if clean_handle !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' or char_length(clean_handle) > 60 then
    raise exception 'Navigation handle must use lowercase letters, numbers, and hyphens';
  end if;
  if not exists (select 1 from public.stores s where s.id = p_store_id and s.organization_id = p_organization_id) then
    raise exception 'Store not found in this organization';
  end if;
  if coalesce(p_is_default, false) then
    update public.navigation_menus set is_default = false, updated_at = now()
    where store_id = p_store_id and organization_id = p_organization_id and is_default;
  end if;
  if p_menu_id is null then
    -- The first menu is the default so a new store has a usable navigation target.
    if not exists (select 1 from public.navigation_menus m where m.store_id = p_store_id and m.organization_id = p_organization_id) then
      p_is_default := true;
    end if;
    insert into public.navigation_menus (organization_id, store_id, handle, title, is_default, status, created_by, updated_by)
    values (p_organization_id, p_store_id, clean_handle, trim(p_title), coalesce(p_is_default, false), p_status, caller, caller)
    returning id into saved_id;
  else
    select store_id into old_store from public.navigation_menus where id = p_menu_id and organization_id = p_organization_id for update;
    if not found then raise exception 'Navigation menu not found'; end if;
    if old_store <> p_store_id then raise exception 'A navigation menu cannot be moved to another store'; end if;
    update public.navigation_menus set store_id = p_store_id, handle = clean_handle, title = trim(p_title),
      is_default = coalesce(p_is_default, is_default), status = p_status, updated_by = caller, updated_at = now()
    where id = p_menu_id and organization_id = p_organization_id returning id into saved_id;
    if saved_id is null then raise exception 'Navigation menu not found'; end if;
  end if;
  return saved_id;
end;
$$;
revoke all on function public.save_navigation_menu(uuid, uuid, uuid, text, text, boolean, text) from public, anon;
grant execute on function public.save_navigation_menu(uuid, uuid, uuid, text, text, boolean, text) to authenticated;

create function public.set_navigation_menu_status(p_menu_id uuid, p_organization_id uuid, p_status text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if p_status not in ('draft', 'published') then raise exception 'Invalid menu status'; end if;
  update public.navigation_menus set status = p_status, updated_by = auth.uid(), updated_at = now()
  where id = p_menu_id and organization_id = p_organization_id;
  if not found then raise exception 'Navigation menu not found'; end if;
end;
$$;
revoke all on function public.set_navigation_menu_status(uuid, uuid, text) from public, anon;
grant execute on function public.set_navigation_menu_status(uuid, uuid, text) to authenticated;

create function public.delete_navigation_menu(p_menu_id uuid, p_organization_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  delete from public.navigation_menus where id = p_menu_id and organization_id = p_organization_id;
  if not found then raise exception 'Navigation menu not found'; end if;
end;
$$;
revoke all on function public.delete_navigation_menu(uuid, uuid) from public, anon;
grant execute on function public.delete_navigation_menu(uuid, uuid) to authenticated;

create function public.navigation_href_is_valid(p_href text) returns boolean
language plpgsql immutable set search_path = '' as $$
begin
  if p_href is null or char_length(p_href) not between 1 and 500 or p_href ~ '[[:space:]\\]' then return false; end if;
  if left(p_href, 2) = '//' or left(p_href, 1) = '\\' then return false; end if;
  return p_href ~ '^https://' or p_href ~ '^/' or p_href ~ '^#[a-zA-Z0-9_-]+$';
end;
$$;
revoke all on function public.navigation_href_is_valid(text) from public, anon, authenticated;

create function public.save_navigation_link(
  p_link_id uuid, p_menu_id uuid, p_organization_id uuid, p_parent_id uuid, p_label text,
  p_href text, p_position integer, p_status text
) returns uuid language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid(); saved_id uuid; menu_store uuid;
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if char_length(trim(coalesce(p_label, ''))) not between 1 and 60
    or not public.navigation_href_is_valid(p_href) or coalesce(p_position, 0) < 0
    or coalesce(p_position, 0) > 1000000 or p_status not in ('draft', 'published') then
    raise exception 'Invalid navigation link';
  end if;
  select store_id into menu_store from public.navigation_menus where id = p_menu_id and organization_id = p_organization_id;
  if menu_store is null then raise exception 'Navigation menu not found'; end if;
  if p_parent_id is not null and not exists (
    select 1 from public.navigation_links parent where parent.id = p_parent_id and parent.menu_id = p_menu_id and parent.organization_id = p_organization_id
  ) then raise exception 'Parent link must belong to the same menu'; end if;
  if p_link_id = p_parent_id then raise exception 'A link cannot be its own parent'; end if;
  if p_link_id is not null and not exists (
    select 1 from public.navigation_links existing where existing.id = p_link_id and existing.menu_id = p_menu_id and existing.organization_id = p_organization_id
  ) then raise exception 'A navigation link cannot be moved to another menu'; end if;
  if p_link_id is not null and p_parent_id is not null and exists (
    with recursive descendants as (
      select l.id, l.parent_id from public.navigation_links l where l.id = p_link_id and l.organization_id = p_organization_id
      union all
      select child.id, child.parent_id from public.navigation_links child
        join descendants d on child.parent_id = d.id where child.organization_id = p_organization_id
    ) select 1 from descendants where id = p_parent_id
  ) then raise exception 'A navigation link cannot be its own descendant'; end if;
  if p_link_id is null then
    insert into public.navigation_links (menu_id, organization_id, store_id, parent_id, label, href, position, status, created_by, updated_by)
    values (p_menu_id, p_organization_id, menu_store, p_parent_id, trim(p_label), p_href, coalesce(p_position, 0), p_status, caller, caller)
    returning id into saved_id;
  else
    update public.navigation_links set menu_id = p_menu_id, store_id = menu_store, parent_id = p_parent_id,
      label = trim(p_label), href = p_href, position = coalesce(p_position, 0), status = p_status,
      updated_by = caller, updated_at = now() where id = p_link_id and organization_id = p_organization_id returning id into saved_id;
    if saved_id is null then raise exception 'Navigation link not found'; end if;
  end if;
  return saved_id;
end;
$$;
revoke all on function public.save_navigation_link(uuid, uuid, uuid, uuid, text, text, integer, text) from public, anon;
grant execute on function public.save_navigation_link(uuid, uuid, uuid, uuid, text, text, integer, text) to authenticated;

create function public.delete_navigation_link(p_link_id uuid, p_organization_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  delete from public.navigation_links where id = p_link_id and organization_id = p_organization_id;
  if not found then raise exception 'Navigation link not found'; end if;
end;
$$;
revoke all on function public.delete_navigation_link(uuid, uuid) from public, anon;
grant execute on function public.delete_navigation_link(uuid, uuid) to authenticated;

-- Public navigation is a curated projection. It never exposes tenant IDs.
create function public.get_published_navigation(p_store_slug text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare menu_row public.navigation_menus%rowtype; fallback jsonb;
begin
  select * into menu_row from public.navigation_menus m
  join public.stores s on s.id = m.store_id and s.organization_id = m.organization_id
  where s.slug = p_store_slug and s.status = 'published' and m.status = 'published'
    and not exists (select 1 from public.organization_controls c where c.organization_id = s.organization_id and c.status = 'suspended')
  order by m.is_default desc, m.created_at limit 1;
  if found then
    return coalesce((select jsonb_agg(jsonb_build_object(
      'id', l.id, 'label', l.label, 'href', l.href, 'parent_id', l.parent_id, 'position', l.position
    ) order by l.position, l.created_at) from public.navigation_links l
      where l.menu_id = menu_row.id and l.status = 'published'), '[]'::jsonb);
  end if;
  -- Legacy themes keep their existing navigation until a merchant publishes a menu.
  select s.theme_settings -> 'navigation' into fallback from public.stores s
  where s.slug = p_store_slug and s.status = 'published'
    and not exists (select 1 from public.organization_controls c where c.organization_id = s.organization_id and c.status = 'suspended');
  return coalesce(fallback, '[]'::jsonb);
end;
$$;
revoke all on function public.get_published_navigation(text) from public, anon, authenticated;
grant execute on function public.get_published_navigation(text) to anon, authenticated;

create function public.get_published_storefront_page(p_store_slug text, p_page_slug text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('title', pg.title, 'slug', pg.slug, 'body', pg.body,
    'seo_title', coalesce(nullif(pg.seo_title, ''), pg.title), 'seo_description', coalesce(nullif(pg.seo_description, ''), pg.body))
  from public.storefront_pages pg join public.stores s on s.id = pg.store_id and s.organization_id = pg.organization_id
  where s.slug = p_store_slug and s.status = 'published' and pg.slug = p_page_slug and pg.status = 'published'
    and not exists (select 1 from public.organization_controls c where c.organization_id = s.organization_id and c.status = 'suspended')
$$;
revoke all on function public.get_published_storefront_page(text, text) from public, anon, authenticated;
grant execute on function public.get_published_storefront_page(text, text) to anon, authenticated;

create function public.get_published_collection(p_store_slug text, p_collection_slug text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('name', c.name, 'slug', c.slug, 'description', c.description)
  from public.collections c join public.stores s on s.id = c.store_id and s.organization_id = c.organization_id
  where s.slug = p_store_slug and s.status = 'published' and c.slug = p_collection_slug and c.status = 'published'
    and not exists (select 1 from public.organization_controls x where x.organization_id = s.organization_id and x.status = 'suspended')
$$;
revoke all on function public.get_published_collection(text, text) from public, anon, authenticated;
grant execute on function public.get_published_collection(text, text) to anon, authenticated;

create function public.get_published_collection_product_ids(p_store_slug text, p_collection_slug text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare collection_row public.collections%rowtype;
begin
  select c.* into collection_row from public.collections c join public.stores s on s.id = c.store_id and s.organization_id = c.organization_id
  where s.slug = p_store_slug and s.status = 'published' and c.slug = p_collection_slug and c.status = 'published'
    and not exists (select 1 from public.organization_controls x where x.organization_id = s.organization_id and x.status = 'suspended');
  if not found then return '[]'::jsonb; end if;
  if collection_row.kind = 'manual' then
    return coalesce((select jsonb_agg(cp.product_id order by cp.position) from public.collection_products cp
      join public.merchant_products p on p.id = cp.product_id and p.organization_id = cp.organization_id
      where cp.collection_id = collection_row.id and p.status = 'published'), '[]'::jsonb);
  end if;
  return coalesce((select jsonb_agg(p.id order by p.name) from public.merchant_products p
    where p.organization_id = collection_row.organization_id and p.store_id = collection_row.store_id and p.status = 'published'
      and (coalesce(collection_row.rule ->> 'product_status', 'published') in ('any', 'published'))
      and (collection_row.rule -> 'price_min_minor' is null or p.price_minor >= (collection_row.rule ->> 'price_min_minor')::bigint)
      and (collection_row.rule -> 'price_max_minor' is null or p.price_minor <= (collection_row.rule ->> 'price_max_minor')::bigint)
      and (coalesce(collection_row.rule ->> 'sku_prefix', '') = '' or p.sku like (collection_row.rule ->> 'sku_prefix') || '%')
      and (coalesce(collection_row.rule ->> 'name_contains', '') = '' or p.name ilike '%' || (collection_row.rule ->> 'name_contains') || '%')
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.get_published_collection_product_ids(text, text) from public, anon, authenticated;
grant execute on function public.get_published_collection_product_ids(text, text) to anon, authenticated;

-- Add navigation to the existing curated store projection without changing any
-- merchant product, order, customer, payment or theme records.
create or replace function public.get_published_store(p_slug text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'name', s.name, 'slug', s.slug, 'description', s.description, 'logo_url', s.logo_url,
    'primary_color', s.primary_color, 'accent_color', s.accent_color, 'theme_key', s.theme_key,
    'homepage_sections', s.homepage_sections, 'theme_id', s.theme_id, 'theme_version', s.theme_version,
    'theme_settings', s.theme_settings,
    'theme_manifest', (select v.manifest from public.theme_versions v where v.theme_id = s.theme_id and v.version = s.theme_version and v.status = 'published' and v.compatibility = 'compatible' and exists (select 1 from public.theme_registry r where r.theme_id = v.theme_id and r.status = 'published')),
    'seo_title', coalesce(nullif(s.seo_title, ''), s.name), 'seo_description', coalesce(nullif(s.seo_description, ''), s.description),
    'navigation', public.get_published_navigation(p_slug)
  ) from public.stores s where s.slug = p_slug and s.status = 'published'
    and not exists (select 1 from public.organization_controls c where c.organization_id = s.organization_id and c.status = 'suspended')
$$;
revoke all on function public.get_published_store(text) from public, anon, authenticated;
grant execute on function public.get_published_store(text) to anon, authenticated;
