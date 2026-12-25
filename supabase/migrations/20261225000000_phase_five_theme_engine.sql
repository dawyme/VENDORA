-- Phase 5: declarative premium storefront themes.
-- Additive only: products, collections, orders, payments, inventory and customer records are untouched.

alter table public.stores add column if not exists theme_id text;
alter table public.stores add column if not exists theme_version text;
alter table public.stores add column if not exists theme_settings jsonb not null default '{}'::jsonb;
alter table public.stores add constraint stores_phase5_theme_id_check
  check (theme_id is null or theme_id ~ '^[a-z][a-z0-9-]{2,63}$');
alter table public.stores add constraint stores_phase5_theme_version_check
  check (theme_version is null or theme_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$');
alter table public.stores add constraint stores_phase5_theme_settings_check
  check (jsonb_typeof(theme_settings) = 'object' and char_length(theme_settings::text) <= 16384);
alter table public.stores add constraint stores_phase5_theme_version_pair_check
  check ((theme_id is null) = (theme_version is null));

create table public.theme_registry (
  theme_id text primary key check (theme_id ~ '^[a-z][a-z0-9-]{2,63}$'),
  name text not null check (char_length(trim(name)) between 2 and 80),
  category text not null check (char_length(category) between 1 and 60),
  design_style text not null check (char_length(design_style) between 1 and 80),
  status text not null default 'published' check (status in ('published', 'unpublished', 'archived')),
  access_tier text not null default 'free' check (access_tier in ('free', 'premium')),
  featured boolean not null default false,
  current_version text not null check (current_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  tags jsonb not null default '[]'::jsonb check (jsonb_typeof(tags) = 'array'),
  manifest jsonb not null check (jsonb_typeof(manifest) = 'object' and char_length(manifest::text) <= 262144),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index theme_registry_catalog_idx on public.theme_registry(status, category, featured, name);

create table public.theme_versions (
  theme_id text not null references public.theme_registry(theme_id) on delete cascade,
  version text not null check (version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  status text not null default 'published' check (status in ('published', 'unpublished', 'archived', 'broken')),
  compatibility text not null default 'compatible' check (compatibility in ('compatible', 'incompatible', 'broken')),
  manifest jsonb not null check (jsonb_typeof(manifest) = 'object' and char_length(manifest::text) <= 262144),
  manifest_hash text,
  created_at timestamptz not null default now(),
  primary key (theme_id, version)
);
create index theme_versions_catalog_idx on public.theme_versions(theme_id, status, compatibility);

create table public.merchant_theme_drafts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  store_id uuid not null,
  theme_id text,
  version text,
  settings jsonb not null default '{}'::jsonb check (jsonb_typeof(settings) = 'object' and char_length(settings::text) <= 16384),
  status text not null default 'draft' check (status in ('draft', 'published')),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, store_id),
  foreign key (store_id, organization_id) references public.stores(id, organization_id) on delete cascade
);
create index merchant_theme_drafts_org_idx on public.merchant_theme_drafts(organization_id, updated_at desc);

create table public.merchant_theme_history (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  store_id uuid not null,
  theme_id text,
  version text,
  settings jsonb not null default '{}'::jsonb check (jsonb_typeof(settings) = 'object'),
  previous_theme_id text,
  previous_version text,
  previous_settings jsonb not null default '{}'::jsonb check (jsonb_typeof(previous_settings) = 'object'),
  action text not null check (action in ('published', 'rolled_back')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (store_id, organization_id) references public.stores(id, organization_id) on delete cascade
);
create index merchant_theme_history_store_idx on public.merchant_theme_history(organization_id, store_id, created_at desc);

alter table public.theme_registry enable row level security;
alter table public.theme_versions enable row level security;
alter table public.merchant_theme_drafts enable row level security;
alter table public.merchant_theme_history enable row level security;
revoke all on public.theme_registry, public.theme_versions, public.merchant_theme_drafts, public.merchant_theme_history from public, anon, authenticated;
-- Registry/version rows are private at the table boundary. Curated security-definer
-- RPCs expose only the public manifest/catalog fields; creator IDs never leave the table.
grant select on public.merchant_theme_drafts, public.merchant_theme_history to authenticated;
create policy "organization members read their theme drafts" on public.merchant_theme_drafts for select to authenticated using (
  public.platform_user_is_active() and exists (
    select 1 from public.organization_members m where m.organization_id = merchant_theme_drafts.organization_id and m.user_id = (select auth.uid())
  ) and public.platform_organization_is_active(merchant_theme_drafts.organization_id)
);
create policy "organization members read their theme history" on public.merchant_theme_history for select to authenticated using (
  public.platform_user_is_active() and exists (
    select 1 from public.organization_members m where m.organization_id = merchant_theme_history.organization_id and m.user_id = (select auth.uid())
  ) and public.platform_organization_is_active(merchant_theme_history.organization_id)
);

-- Permission checks live in security-definer RPCs; private rows have no client write grants.
create function public.theme_require_manager(p_store_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid(); organization uuid;
begin
  if caller is null or not public.platform_user_is_active() then raise exception 'Merchant authentication required'; end if;
  select s.organization_id into organization from public.stores s
  where s.id = p_store_id
    and not exists (select 1 from public.organization_controls c where c.organization_id = s.organization_id and c.status = 'suspended')
    and exists (select 1 from public.organization_members m where m.organization_id = s.organization_id and m.user_id = caller and m.role in ('owner', 'admin'));
  if organization is null then raise exception 'Store management permission required'; end if;
  return organization;
end;
$$;

create function public.theme_json_is_safe(p_value jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare key_name text; item_value jsonb;
begin
  if p_value is null then return false; end if;
  if jsonb_typeof(p_value) = 'object' then
    for key_name in select jsonb_object_keys(p_value) loop
      if key_name ~* '^(script|javascript|on[a-z]+|srcdoc|html)$' then return false; end if;
      if not public.theme_json_is_safe(p_value -> key_name) then return false; end if;
    end loop;
    return true;
  end if;
  if jsonb_typeof(p_value) = 'array' then
    for item_value in select value from jsonb_array_elements(p_value) loop
      if not public.theme_json_is_safe(item_value) then return false; end if;
    end loop;
    return true;
  end if;
  if jsonb_typeof(p_value) = 'string' then
    return (p_value #>> '{}') !~* '(<script|javascript[[:space:]]*:|data:|srcdoc|on(error|load|click)[[:space:]]*=)';
  end if;
  return jsonb_typeof(p_value) in ('number', 'boolean', 'null');
end;
$$;

create function public.theme_validate_settings(p_theme_id text, p_settings jsonb) returns void
language plpgsql stable set search_path = '' as $$
declare theme_manifest jsonb; item jsonb; section text;
begin
  if p_theme_id is null or p_theme_id !~ '^[a-z][a-z0-9-]{2,63}$' then raise exception 'Invalid theme ID'; end if;
  if p_settings is null or jsonb_typeof(p_settings) <> 'object' or char_length(p_settings::text) > 16384 or not public.theme_json_is_safe(p_settings) then
    raise exception 'Invalid or unsafe theme settings';
  end if;
  if exists (select 1 from jsonb_object_keys(p_settings) as keys(key_name) where keys.key_name not in ('primaryColor','accentColor','font','logoUrl','bannerText','headline','navigation','sections')) then
    raise exception 'Unknown theme setting';
  end if;
  if p_settings ? 'primaryColor' and (jsonb_typeof(p_settings -> 'primaryColor') <> 'string' or p_settings ->> 'primaryColor' !~ '^#[0-9A-Fa-f]{6}$') then raise exception 'Invalid primary colour'; end if;
  if p_settings ? 'accentColor' and (jsonb_typeof(p_settings -> 'accentColor') <> 'string' or p_settings ->> 'accentColor' !~ '^#[0-9A-Fa-f]{6}$') then raise exception 'Invalid accent colour'; end if;
  if p_settings ? 'font' and coalesce(p_settings ->> 'font', '') not in ('theme','serif','sans','display','mono','rounded') then raise exception 'Invalid theme font'; end if;
  if p_settings ? 'logoUrl' and (jsonb_typeof(p_settings -> 'logoUrl') <> 'string' or p_settings ->> 'logoUrl' !~ '^https://' or char_length(p_settings ->> 'logoUrl') > 2048 or p_settings ->> 'logoUrl' ~* 'localhost|127\\.0\\.0\\.1') then raise exception 'Logo must be a secure HTTPS URL'; end if;
  if p_settings ? 'bannerText' and (jsonb_typeof(p_settings -> 'bannerText') <> 'string' or char_length(p_settings ->> 'bannerText') > 160) then raise exception 'Invalid banner text'; end if;
  if p_settings ? 'headline' and (jsonb_typeof(p_settings -> 'headline') <> 'string' or char_length(p_settings ->> 'headline') > 160) then raise exception 'Invalid headline'; end if;
  if p_settings ? 'navigation' then
    if jsonb_typeof(p_settings -> 'navigation') <> 'array' or jsonb_array_length(p_settings -> 'navigation') > 8 then raise exception 'Invalid navigation configuration'; end if;
    for item in select value from jsonb_array_elements(p_settings -> 'navigation') loop
      if jsonb_typeof(item) <> 'object' or (select count(*) from jsonb_object_keys(item)) <> 2
        or not item ? 'label' or not item ? 'href'
        or jsonb_typeof(item -> 'label') <> 'string' or char_length(item ->> 'label') not between 1 and 40
        or jsonb_typeof(item -> 'href') <> 'string' or char_length(item ->> 'href') > 200
        or item ->> 'href' !~ '^(#|/)[^[:space:]]*$' or item ->> 'href' like '%//%' then
        raise exception 'Invalid navigation configuration';
      end if;
    end loop;
  end if;
  if p_settings ? 'sections' then
    if jsonb_typeof(p_settings -> 'sections') <> 'array' or jsonb_array_length(p_settings -> 'sections') not between 1 and 8 then raise exception 'Invalid homepage sections'; end if;
    if (select count(distinct value) from jsonb_array_elements_text(p_settings -> 'sections')) <> jsonb_array_length(p_settings -> 'sections') then raise exception 'Duplicate homepage section'; end if;
    for section in select value from jsonb_array_elements_text(p_settings -> 'sections') loop
      if section not in ('hero','featured-products','categories','story','newsletter') then raise exception 'Invalid homepage section'; end if;
      select manifest into theme_manifest from public.theme_registry where theme_id = p_theme_id;
      if theme_manifest is not null and not exists (select 1 from jsonb_array_elements_text(theme_manifest -> 'supportedSections') supported where supported = section) then
        raise exception 'Theme does not support this homepage section';
      end if;
    end loop;
  end if;
end;
$$;

create function public.theme_validate_manifest(p_manifest jsonb) returns void
language plpgsql stable set search_path = '' as $$
declare key_name text; item jsonb; product jsonb; section text; colour text;
begin
  if p_manifest is null or jsonb_typeof(p_manifest) <> 'object' or char_length(p_manifest::text) > 262144 or not public.theme_json_is_safe(p_manifest) then raise exception 'Invalid or unsafe theme manifest'; end if;
  if exists (select 1 from jsonb_object_keys(p_manifest) as keys(key_name) where keys.key_name not in ('id','version','name','category','designStyle','description','designIdentity','family','layout','header','hero','productLayout','detailLayout','palette','fonts','motif','supportedSections','tags','features','sampleStore','sampleProducts')) then raise exception 'Unknown manifest field'; end if;
  if p_manifest ->> 'id' is null or p_manifest ->> 'id' !~ '^[a-z][a-z0-9-]{2,63}$' or p_manifest ->> 'version' is null or p_manifest ->> 'version' !~ '^[0-9]+\.[0-9]+\.[0-9]+$' then raise exception 'Invalid manifest identity'; end if;
  if char_length(coalesce(p_manifest ->> 'name', '')) not between 2 and 80 or char_length(coalesce(p_manifest ->> 'category', '')) not between 1 and 60 or char_length(coalesce(p_manifest ->> 'designStyle', '')) not between 1 and 80 then raise exception 'Invalid manifest metadata'; end if;
  if char_length(coalesce(p_manifest ->> 'description', '')) > 500 or char_length(coalesce(p_manifest ->> 'designIdentity', '')) > 160 or char_length(coalesce(p_manifest ->> 'motif', '')) not between 1 and 60 then raise exception 'Invalid manifest copy'; end if;
  if coalesce(p_manifest ->> 'family', '') not in ('editorial','bold','minimal','marketplace','gallery','dashboard','dark','playful','clinical','retro','magazine','service') then raise exception 'Invalid layout family'; end if;
  if p_manifest ->> 'layout' is null or p_manifest ->> 'layout' !~ '^[a-z][a-z0-9-]{2,80}$' then raise exception 'Invalid layout'; end if;
  if coalesce(p_manifest ->> 'header', '') not in ('classic','centered','split','utility','minimal') or coalesce(p_manifest ->> 'hero', '') not in ('split','overlay','center','full','stack') then raise exception 'Invalid header or hero layout'; end if;
  if coalesce(p_manifest ->> 'productLayout', '') not in ('grid','masonry','tiles','list','rail') or coalesce(p_manifest ->> 'detailLayout', '') not in ('editorial','bold','minimal','luxury','technical','sport','gallery','casual') then raise exception 'Invalid product layout'; end if;
  if jsonb_typeof(p_manifest -> 'palette') <> 'object' or (select count(*) from jsonb_object_keys(p_manifest -> 'palette')) <> 6 then raise exception 'Invalid palette'; end if;
  for key_name in select jsonb_object_keys(p_manifest -> 'palette') loop
    colour := p_manifest -> 'palette' ->> key_name;
    if key_name not in ('primary','accent','background','surface','text','muted') or colour !~ '^#[0-9A-Fa-f]{6}$' then raise exception 'Invalid palette colour'; end if;
  end loop;
  if jsonb_typeof(p_manifest -> 'fonts') <> 'object' or coalesce(p_manifest -> 'fonts' ->> 'heading', '') not in ('serif','sans','display','mono','rounded') or coalesce(p_manifest -> 'fonts' ->> 'body', '') not in ('serif','sans','display','mono','rounded') then raise exception 'Invalid typography'; end if;
  if jsonb_typeof(p_manifest -> 'supportedSections') <> 'array' or jsonb_array_length(p_manifest -> 'supportedSections') not between 1 and 8 then raise exception 'Invalid supported sections'; end if;
  if (select count(distinct value) from jsonb_array_elements_text(p_manifest -> 'supportedSections')) <> jsonb_array_length(p_manifest -> 'supportedSections') then raise exception 'Duplicate supported section'; end if;
  for section in select value from jsonb_array_elements_text(p_manifest -> 'supportedSections') loop
    if section not in ('hero','featured-products','categories','story','newsletter') then raise exception 'Invalid supported section'; end if;
  end loop;
  for key_name in select jsonb_object_keys(p_manifest) loop
    if key_name in ('tags','features') then
      if jsonb_typeof(p_manifest -> key_name) <> 'array' or jsonb_array_length(p_manifest -> key_name) > 12 then raise exception 'Invalid manifest list'; end if;
      for item in select value from jsonb_array_elements(p_manifest -> key_name) loop
        if jsonb_typeof(item) <> 'string' or char_length(item #>> '{}') > 60 then raise exception 'Invalid manifest list item'; end if;
      end loop;
    end if;
  end loop;
  if jsonb_typeof(p_manifest -> 'sampleStore') <> 'object' or exists (select 1 from jsonb_object_keys(p_manifest -> 'sampleStore') as keys(key_name) where keys.key_name not in ('name','slug','description','headline','bannerText')) then raise exception 'Invalid sample store'; end if;
  if char_length(coalesce(p_manifest -> 'sampleStore' ->> 'name', '')) not between 2 and 100 or p_manifest -> 'sampleStore' ->> 'slug' !~ '^[a-z][a-z0-9-]{2,63}$' then raise exception 'Invalid sample store identity'; end if;
  if char_length(coalesce(p_manifest -> 'sampleStore' ->> 'description', '')) > 500 or char_length(coalesce(p_manifest -> 'sampleStore' ->> 'headline', '')) > 160 or char_length(coalesce(p_manifest -> 'sampleStore' ->> 'bannerText', '')) > 160 then raise exception 'Invalid sample store copy'; end if;
  if jsonb_typeof(p_manifest -> 'sampleProducts') <> 'array' or jsonb_array_length(p_manifest -> 'sampleProducts') not between 1 and 8 then raise exception 'Invalid sample catalog'; end if;
  for product in select value from jsonb_array_elements(p_manifest -> 'sampleProducts') loop
    if jsonb_typeof(product) <> 'object' or exists (select 1 from jsonb_object_keys(product) as keys(key_name) where keys.key_name not in ('slug','name','description','priceMinor','currency','art','category','compareAtPriceMinor')) then raise exception 'Invalid sample product'; end if;
    if product ->> 'slug' !~ '^[a-z][a-z0-9-]{1,40}$' or char_length(coalesce(product ->> 'name', '')) not between 1 and 120 or char_length(coalesce(product ->> 'description', '')) > 500 or coalesce(product ->> 'currency', '') !~ '^[A-Z]{3}$' or coalesce(product ->> 'art', '') !~ '^[a-z][a-z0-9-]{1,40}$' or char_length(coalesce(product ->> 'category', '')) not between 1 and 60 then raise exception 'Invalid sample product metadata'; end if;
    if jsonb_typeof(product -> 'priceMinor') <> 'number' or product ->> 'priceMinor' !~ '^[0-9]{1,15}$' then raise exception 'Invalid sample product price'; end if;
    if product ? 'compareAtPriceMinor' and product -> 'compareAtPriceMinor' <> 'null'::jsonb and (jsonb_typeof(product -> 'compareAtPriceMinor') <> 'number' or product ->> 'compareAtPriceMinor' !~ '^[0-9]{1,15}$') then raise exception 'Invalid compare-at price'; end if;
  end loop;
end;
$$;

create function public.merchant_save_theme_draft(p_store_id uuid, p_theme_id text, p_version text, p_settings jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid(); organization uuid; draft_id uuid;
begin
  organization := public.theme_require_manager(p_store_id);
  if not exists (select 1 from public.theme_registry r join public.theme_versions v on v.theme_id = r.theme_id and v.version = r.current_version
    where r.theme_id = p_theme_id and r.current_version = p_version and r.status = 'published' and v.status = 'published' and v.compatibility = 'compatible') then
    raise exception 'Theme or version is not available';
  end if;
  perform public.theme_validate_manifest((select manifest from public.theme_registry where theme_id = p_theme_id));
  perform public.theme_validate_settings(p_theme_id, p_settings);
  insert into public.merchant_theme_drafts (organization_id, store_id, theme_id, version, settings, created_by, updated_by)
  values (organization, p_store_id, p_theme_id, p_version, p_settings, caller, caller)
  on conflict (organization_id, store_id) do update set theme_id = excluded.theme_id, version = excluded.version, settings = excluded.settings,
    status = 'draft', updated_by = excluded.updated_by, updated_at = now()
  returning id into draft_id;
  return draft_id;
end;
$$;

create function public.merchant_publish_theme(p_store_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid(); organization uuid; draft public.merchant_theme_drafts%rowtype; store public.stores%rowtype;
begin
  organization := public.theme_require_manager(p_store_id);
  select d.* into draft from public.merchant_theme_drafts d where d.store_id = p_store_id and d.organization_id = organization for update;
  if not found or draft.status <> 'draft' then raise exception 'No theme draft is awaiting publication'; end if;
  select s.* into store from public.stores s where s.id = p_store_id and s.organization_id = organization for update;
  if not found then raise exception 'Store not found'; end if;
  if not exists (select 1 from public.theme_registry r join public.theme_versions v on v.theme_id = r.theme_id and v.version = r.current_version
    where r.theme_id = draft.theme_id and r.current_version = draft.version and r.status = 'published' and v.status = 'published' and v.compatibility = 'compatible') then
    raise exception 'Theme or version is no longer available';
  end if;
  perform public.theme_validate_manifest((select manifest from public.theme_registry where theme_id = draft.theme_id));
  perform public.theme_validate_settings(draft.theme_id, draft.settings);
  insert into public.merchant_theme_history (organization_id, store_id, theme_id, version, settings, previous_theme_id, previous_version, previous_settings, action, created_by)
  values (organization, p_store_id, draft.theme_id, draft.version, draft.settings, store.theme_id, store.theme_version, store.theme_settings, 'published', caller);
  update public.stores set theme_id = draft.theme_id, theme_version = draft.version, theme_settings = draft.settings, updated_at = now() where id = p_store_id and organization_id = organization;
  update public.merchant_theme_drafts set status = 'published', updated_by = caller, updated_at = now() where id = draft.id;
end;
$$;

create function public.merchant_rollback_theme(p_store_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid(); organization uuid; history public.merchant_theme_history%rowtype; store public.stores%rowtype;
begin
  organization := public.theme_require_manager(p_store_id);
  select h.* into history from public.merchant_theme_history h where h.store_id = p_store_id and h.organization_id = organization order by h.created_at desc, h.id desc limit 1 for update;
  if not found or history.action <> 'published' then raise exception 'No theme rollback is available'; end if;
  select s.* into store from public.stores s where s.id = p_store_id and s.organization_id = organization for update;
  if not found then raise exception 'Store not found'; end if;
  if store.theme_id is distinct from history.theme_id or store.theme_version is distinct from history.version or store.theme_settings is distinct from history.settings then
    raise exception 'The active theme has changed; reload before rolling back';
  end if;
  update public.stores set theme_id = history.previous_theme_id, theme_version = history.previous_version, theme_settings = history.previous_settings, updated_at = now() where id = p_store_id and organization_id = organization;
  insert into public.merchant_theme_history (organization_id, store_id, theme_id, version, settings, previous_theme_id, previous_version, previous_settings, action, created_by)
  values (organization, p_store_id, history.previous_theme_id, history.previous_version, history.previous_settings, store.theme_id, store.theme_version, store.theme_settings, 'rolled_back', caller);
  delete from public.merchant_theme_drafts where store_id = p_store_id and organization_id = organization;
end;
$$;

create function public.platform_manage_theme(p_theme_id text, p_action text, p_category text default null, p_tags jsonb default null, p_featured boolean default null, p_access_tier text default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.platform_require_admin();
  if p_action not in ('publish','unpublish','archive','feature','unfeature','metadata') then raise exception 'Invalid theme administration action'; end if;
  if p_access_tier is not null and p_access_tier not in ('free','premium') then raise exception 'Invalid access tier'; end if;
  update public.theme_registry set
    status = case p_action when 'publish' then 'published' when 'unpublish' then 'unpublished' when 'archive' then 'archived' else status end,
    featured = case when p_action = 'feature' then true when p_action = 'unfeature' then false else coalesce(p_featured, featured) end,
    category = coalesce(p_category, category), tags = coalesce(p_tags, tags), access_tier = coalesce(p_access_tier, access_tier), updated_by = auth.uid(), updated_at = now()
  where theme_id = p_theme_id;
  if not found then raise exception 'Theme not found'; end if;
  if p_action in ('publish','unpublish','archive') then
    update public.theme_versions set status = case p_action when 'publish' then 'published' when 'unpublish' then 'unpublished' else 'archived' end where theme_id = p_theme_id and version = (select current_version from public.theme_registry where theme_id = p_theme_id);
  end if;
  insert into public.platform_audit_logs (actor_user_id, action, target_type, target_id, metadata)
  values (auth.uid(), 'theme.' || p_action, 'system', p_theme_id, jsonb_build_object('category', p_category, 'featured', p_featured, 'access_tier', p_access_tier));
end;
$$;

create function public.platform_register_theme(p_manifest jsonb, p_publish boolean default false, p_access_tier text default 'free') returns text
language plpgsql security definer set search_path = '' as $$
declare manifest_id text; status text := case when p_publish then 'published' else 'unpublished' end;
begin
  perform public.platform_require_admin();
  perform public.theme_validate_manifest(p_manifest);
  if p_access_tier not in ('free','premium') then raise exception 'Invalid access tier'; end if;
  manifest_id := p_manifest ->> 'id';
  if exists (select 1 from public.theme_registry where theme_id = manifest_id) then raise exception 'Theme ID already exists'; end if;
  insert into public.theme_registry (theme_id, name, category, design_style, status, access_tier, current_version, tags, manifest, created_by, updated_by)
  values (manifest_id, p_manifest ->> 'name', p_manifest ->> 'category', p_manifest ->> 'designStyle', status, p_access_tier, p_manifest ->> 'version', coalesce(p_manifest -> 'tags', '[]'::jsonb), p_manifest, auth.uid(), auth.uid());
  insert into public.theme_versions (theme_id, version, status, compatibility, manifest, manifest_hash) values (manifest_id, p_manifest ->> 'version', status, 'compatible', p_manifest, md5(p_manifest::text));
  insert into public.platform_audit_logs (actor_user_id, action, target_type, target_id, metadata) values (auth.uid(), 'theme.registered', 'system', manifest_id, jsonb_build_object('published', p_publish, 'access_tier', p_access_tier));
  return manifest_id;
end;
$$;

create function public.platform_register_theme_version(p_manifest jsonb, p_compatibility text default 'compatible', p_make_current boolean default true) returns void
language plpgsql security definer set search_path = '' as $$
declare manifest_id text; new_version text; registry_status text;
begin
  perform public.platform_require_admin();
  perform public.theme_validate_manifest(p_manifest);
  manifest_id := p_manifest ->> 'id'; new_version := p_manifest ->> 'version';
  select status into registry_status from public.theme_registry where theme_id = manifest_id for update;
  if registry_status is null then raise exception 'Register the theme before adding a version'; end if;
  if p_compatibility not in ('compatible','incompatible','broken') then raise exception 'Invalid compatibility state'; end if;
  if exists (select 1 from public.theme_versions v where v.theme_id = manifest_id and v.version = new_version) then raise exception 'Theme version already exists'; end if;
  insert into public.theme_versions (theme_id, version, status, compatibility, manifest, manifest_hash)
  values (manifest_id, new_version, registry_status, p_compatibility, p_manifest, md5(p_manifest::text));
  if p_make_current then
    update public.theme_registry set name = p_manifest ->> 'name', category = p_manifest ->> 'category', design_style = p_manifest ->> 'designStyle', current_version = new_version, tags = coalesce(p_manifest -> 'tags', '[]'::jsonb), manifest = p_manifest, updated_by = auth.uid(), updated_at = now() where theme_id = manifest_id;
  end if;
  insert into public.platform_audit_logs (actor_user_id, action, target_type, target_id, metadata) values (auth.uid(), 'theme.version_registered', 'system', manifest_id, jsonb_build_object('version', new_version, 'compatibility', p_compatibility, 'current', p_make_current));
end;
$$;

create function public.platform_set_theme_compatibility(p_theme_id text, p_version text, p_compatibility text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.platform_require_admin();
  if p_compatibility not in ('compatible','incompatible','broken') then raise exception 'Invalid compatibility state'; end if;
  update public.theme_versions set compatibility = p_compatibility, status = case when p_compatibility = 'broken' then 'broken' else status end where theme_id = p_theme_id and version = p_version;
  if not found then raise exception 'Theme version not found'; end if;
  insert into public.platform_audit_logs (actor_user_id, action, target_type, target_id, metadata) values (auth.uid(), 'theme.compatibility_changed', 'system', p_theme_id, jsonb_build_object('version', p_version, 'compatibility', p_compatibility));
end;
$$;

create function public.platform_theme_directory() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.platform_require_admin();
  return jsonb_build_object(
    'themes', coalesce((select jsonb_agg(jsonb_build_object(
      'theme_id', r.theme_id, 'name', r.name, 'category', r.category, 'design_style', r.design_style,
      'status', r.status, 'featured', r.featured, 'access_tier', r.access_tier, 'current_version', r.current_version, 'tags', r.tags,
      'manifest', r.manifest, 'usage', (select count(*) from public.stores s where s.theme_id = r.theme_id)
    ) order by r.name) from public.theme_registry r), '[]'::jsonb),
    'versions', coalesce((select jsonb_agg(jsonb_build_object('theme_id', v.theme_id, 'version', v.version, 'status', v.status, 'compatibility', v.compatibility, 'manifest_hash', v.manifest_hash) order by v.theme_id, v.version desc) from public.theme_versions v), '[]'::jsonb)
  );
end;
$$;

create function public.get_published_theme_catalog() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'manifest', r.manifest, 'access_tier', r.access_tier, 'featured', r.featured
  ) order by r.name), '[]'::jsonb)
  from public.theme_registry r where r.status = 'published' and exists (
    select 1 from public.theme_versions v where v.theme_id = r.theme_id and v.version = r.current_version and v.status = 'published' and v.compatibility = 'compatible'
  )
$$;

create function public.get_theme_manifest(p_theme_id text, p_version text default null) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select v.manifest from public.theme_versions v where v.theme_id = p_theme_id and v.version = coalesce(p_version, (select current_version from public.theme_registry where theme_id = p_theme_id)) and v.status = 'published' and v.compatibility = 'compatible' and exists (select 1 from public.theme_registry r where r.theme_id = v.theme_id and r.status = 'published')),
    (select r.manifest from public.theme_registry r where r.theme_id = p_theme_id and r.status = 'published' and p_version is null)
  )
$$;

-- Preserve the existing curated public projection and add only presentation fields.
create or replace function public.get_published_store(p_slug text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'name', s.name, 'slug', s.slug, 'description', s.description, 'logo_url', s.logo_url,
    'primary_color', s.primary_color, 'accent_color', s.accent_color, 'theme_key', s.theme_key,
    'homepage_sections', s.homepage_sections, 'theme_id', s.theme_id, 'theme_version', s.theme_version,
    'theme_settings', s.theme_settings,
    'theme_manifest', (select v.manifest from public.theme_versions v where v.theme_id = s.theme_id and v.version = s.theme_version and v.status = 'published' and v.compatibility = 'compatible' and exists (select 1 from public.theme_registry r where r.theme_id = v.theme_id and r.status = 'published')),
    'seo_title', coalesce(nullif(s.seo_title, ''), s.name), 'seo_description', coalesce(nullif(s.seo_description, ''), s.description)
  ) from public.stores s where s.slug = p_slug and s.status = 'published'
    and not exists (select 1 from public.organization_controls c where c.organization_id = s.organization_id and c.status = 'suspended')
$$;

revoke all on function public.theme_require_manager(uuid) from public, anon, authenticated;
revoke all on function public.theme_json_is_safe(jsonb) from public, anon, authenticated;
revoke all on function public.theme_validate_settings(text, jsonb) from public, anon, authenticated;
revoke all on function public.theme_validate_manifest(jsonb) from public, anon, authenticated;
revoke all on function public.merchant_save_theme_draft(uuid, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.merchant_publish_theme(uuid) from public, anon, authenticated;
revoke all on function public.merchant_rollback_theme(uuid) from public, anon, authenticated;
revoke all on function public.platform_manage_theme(text, text, text, jsonb, boolean, text) from public, anon, authenticated;
revoke all on function public.platform_register_theme(jsonb, boolean, text) from public, anon, authenticated;
revoke all on function public.platform_register_theme_version(jsonb, text, boolean) from public, anon, authenticated;
revoke all on function public.platform_set_theme_compatibility(text, text, text) from public, anon, authenticated;
revoke all on function public.platform_theme_directory() from public, anon, authenticated;
revoke all on function public.get_published_theme_catalog() from public, anon, authenticated;
revoke all on function public.get_theme_manifest(text, text) from public, anon, authenticated;
revoke all on function public.get_published_store(text) from public, anon, authenticated;
grant execute on function public.merchant_save_theme_draft(uuid, text, text, jsonb) to authenticated;
grant execute on function public.merchant_publish_theme(uuid) to authenticated;
grant execute on function public.merchant_rollback_theme(uuid) to authenticated;
grant execute on function public.platform_manage_theme(text, text, text, jsonb, boolean, text) to authenticated;
grant execute on function public.platform_register_theme(jsonb, boolean, text) to authenticated;
grant execute on function public.platform_register_theme_version(jsonb, text, boolean) to authenticated;
grant execute on function public.platform_set_theme_compatibility(text, text, text) to authenticated;
grant execute on function public.platform_theme_directory() to authenticated;
grant execute on function public.get_published_theme_catalog() to anon, authenticated;
grant execute on function public.get_theme_manifest(text, text) to anon, authenticated;
grant execute on function public.get_published_store(text) to anon, authenticated;
