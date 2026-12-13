-- Platform control plane. Tenant data remains in organizations; platform operators
-- live in a separate role table and never receive a synthetic organization.

create table public.platform_admins (
  user_id uuid primary key references auth.users(id) on delete restrict,
  platform_role text not null check (platform_role in ('SUPER_ADMIN', 'PLATFORM_ADMIN')),
  business_id uuid references public.organizations(id) on delete restrict,
  active boolean not null default true,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint platform_roles_have_no_business check (business_id is null)
);
create index platform_admins_active_role_idx on public.platform_admins(platform_role) where active;
alter table public.platform_admins enable row level security;
revoke all on public.platform_admins from public, anon, authenticated;

create table public.platform_user_controls (
  user_id uuid primary key references auth.users(id) on delete restrict,
  status text not null check (status in ('active', 'suspended')),
  reason text check (reason is null or char_length(reason) <= 500),
  updated_by uuid not null references auth.users(id) on delete restrict,
  updated_at timestamptz not null default now()
);
alter table public.platform_user_controls enable row level security;
revoke all on public.platform_user_controls from public, anon, authenticated;

create table public.organization_controls (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  status text not null check (status in ('active', 'suspended')),
  reason text check (reason is null or char_length(reason) <= 500),
  updated_by uuid not null references auth.users(id) on delete restrict,
  updated_at timestamptz not null default now()
);
alter table public.organization_controls enable row level security;
revoke all on public.organization_controls from public, anon, authenticated;

create table public.platform_audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_user_id uuid references auth.users(id) on delete set null,
  action text not null check (action ~ '^[a-z][a-z0-9_.-]{2,95}$'),
  target_type text not null check (target_type in ('organization', 'user', 'platform_admin', 'plan', 'system')),
  target_id text check (target_id is null or char_length(target_id) <= 128),
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now()
);
create index platform_audit_logs_created_idx on public.platform_audit_logs(created_at desc);
create index platform_audit_logs_target_idx on public.platform_audit_logs(target_type, target_id, created_at desc);
alter table public.platform_audit_logs enable row level security;
revoke all on public.platform_audit_logs from public, anon, authenticated;

create table public.platform_plans (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[a-z][a-z0-9_-]{1,47}$'),
  name text not null check (char_length(trim(name)) between 2 and 80),
  description text not null default '' check (char_length(description) <= 500),
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  monthly_price_minor bigint not null default 0 check (monthly_price_minor >= 0),
  annual_price_minor bigint not null default 0 check (annual_price_minor >= 0),
  entitlements jsonb not null default '{}'::jsonb check (jsonb_typeof(entitlements) = 'object'),
  active boolean not null default true,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index platform_plans_active_idx on public.platform_plans(active, name);
alter table public.platform_plans enable row level security;
revoke all on public.platform_plans from public, anon, authenticated;

create table public.platform_subscriptions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete restrict,
  plan_id uuid not null references public.platform_plans(id) on delete restrict,
  status text not null check (status in ('trialing', 'active', 'past_due', 'paused', 'cancelled', 'incomplete')),
  billing_provider text,
  external_subscription_id text,
  started_at timestamptz not null default now(),
  current_period_ends_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (billing_provider is null or char_length(billing_provider) <= 80),
  check (external_subscription_id is null or char_length(external_subscription_id) <= 255)
);
create index platform_subscriptions_org_idx on public.platform_subscriptions(organization_id, status);
alter table public.platform_subscriptions enable row level security;
revoke all on public.platform_subscriptions from public, anon, authenticated;

create function public.platform_user_is_active() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and not exists (
    select 1 from public.platform_user_controls c
    where c.user_id = auth.uid() and c.status = 'suspended'
  )
$$;
revoke all on function public.platform_user_is_active() from public, anon;
grant execute on function public.platform_user_is_active() to authenticated;

create function public.platform_my_role() returns text
language sql stable security definer set search_path = '' as $$
  select a.platform_role from public.platform_admins a
  where a.user_id = auth.uid() and a.active and public.platform_user_is_active()
$$;
revoke all on function public.platform_my_role() from public, anon;
grant execute on function public.platform_my_role() to authenticated;

create function public.platform_require_admin() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.platform_user_is_active() or not exists (
    select 1 from public.platform_admins a where a.user_id = auth.uid() and a.active
      and a.platform_role in ('SUPER_ADMIN', 'PLATFORM_ADMIN')
  ) then raise exception 'Platform administrator access required'; end if;
end;
$$;
revoke all on function public.platform_require_admin() from public, anon, authenticated;

create function public.platform_require_super_admin() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.platform_user_is_active() or not exists (
    select 1 from public.platform_admins a where a.user_id = auth.uid() and a.active and a.platform_role = 'SUPER_ADMIN'
  ) then raise exception 'Super administrator access required'; end if;
end;
$$;
revoke all on function public.platform_require_super_admin() from public, anon, authenticated;

-- RLS policy expressions cannot read a private control table directly. Expose only a
-- boolean check to signed-in policy evaluation; row details and reasons stay private.
create function public.platform_organization_is_active(p_organization_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
    and exists (select 1 from public.organization_members m where m.organization_id = p_organization_id and m.user_id = auth.uid())
    and not exists (select 1 from public.organization_controls c
      where c.organization_id = p_organization_id and c.status = 'suspended')
$$;
revoke all on function public.platform_organization_is_active(uuid) from public, anon;
grant execute on function public.platform_organization_is_active(uuid) to authenticated;

-- Membership reads and every tenant policy honor the platform-level user and tenant locks.
drop policy if exists "members see their own memberships" on public.organization_members;
create policy "members see their own memberships" on public.organization_members for select to authenticated
  using (user_id = (select auth.uid()) and public.platform_user_is_active());
drop policy if exists "members see their organizations" on public.organizations;
create policy "members see their organizations" on public.organizations for select to authenticated using (
  public.platform_user_is_active() and exists (
    select 1 from public.organization_members m where m.organization_id = organizations.id and m.user_id = (select auth.uid())
  ) and public.platform_organization_is_active(organizations.id)
);
drop policy if exists "members see their merchant profile" on public.merchant_profiles;
create policy "members see their merchant profile" on public.merchant_profiles for select to authenticated using (
  public.platform_user_is_active() and exists (
    select 1 from public.organization_members m where m.organization_id = merchant_profiles.organization_id and m.user_id = (select auth.uid())
  ) and public.platform_organization_is_active(merchant_profiles.organization_id)
);
drop policy if exists "users see their authorized onboarding" on public.initial_merchant_onboardings;
create policy "users see their authorized onboarding" on public.initial_merchant_onboardings for select to authenticated using (
  public.platform_user_is_active() and user_id = (select auth.uid()) and exists (
    select 1 from public.organization_members m where m.user_id = (select auth.uid()) and m.organization_id = initial_merchant_onboardings.organization_id
  ) and public.platform_organization_is_active(initial_merchant_onboardings.organization_id)
);
drop policy if exists "users read their own profile" on public.user_profiles;
create policy "users read their own profile" on public.user_profiles for select to authenticated
  using (id = (select auth.uid()) and public.platform_user_is_active());
drop policy if exists "users update their own profile" on public.user_profiles;
create policy "users update their own profile" on public.user_profiles for update to authenticated
  using (id = (select auth.uid()) and public.platform_user_is_active()) with check (id = (select auth.uid()) and public.platform_user_is_active());

drop policy if exists "organization members read their stores" on public.stores;
create policy "organization members read their stores" on public.stores for select to authenticated using (
  public.platform_user_is_active() and exists (select 1 from public.organization_members m where m.organization_id = stores.organization_id and m.user_id = (select auth.uid()))
  and public.platform_organization_is_active(stores.organization_id)
);
drop policy if exists "organization members read supplier connections" on public.supplier_connections;
create policy "organization members read supplier connections" on public.supplier_connections for select to authenticated using (
  public.platform_user_is_active() and exists (select 1 from public.organization_members m where m.organization_id = supplier_connections.organization_id and m.user_id = (select auth.uid()))
  and public.platform_organization_is_active(supplier_connections.organization_id)
);
drop policy if exists "organization members read their products" on public.merchant_products;
create policy "organization members read their products" on public.merchant_products for select to authenticated using (
  public.platform_user_is_active() and exists (select 1 from public.organization_members m where m.organization_id = merchant_products.organization_id and m.user_id = (select auth.uid()))
  and public.platform_organization_is_active(merchant_products.organization_id)
);
drop policy if exists "organization members read supplier catalog" on public.supplier_products;
create policy "organization members read supplier catalog" on public.supplier_products for select to authenticated using (
  public.platform_user_is_active() and exists (select 1 from public.organization_members m where m.organization_id = supplier_products.organization_id and m.user_id = (select auth.uid()))
  and public.platform_organization_is_active(supplier_products.organization_id)
);
drop policy if exists "organization members read supplier variants" on public.supplier_variants;
create policy "organization members read supplier variants" on public.supplier_variants for select to authenticated using (
  public.platform_user_is_active() and exists (select 1 from public.organization_members m where m.organization_id = supplier_variants.organization_id and m.user_id = (select auth.uid()))
  and public.platform_organization_is_active(supplier_variants.organization_id)
);
drop policy if exists "organization members read supplier mappings" on public.supplier_product_mappings;
create policy "organization members read supplier mappings" on public.supplier_product_mappings for select to authenticated using (
  public.platform_user_is_active() and exists (select 1 from public.organization_members m where m.organization_id = supplier_product_mappings.organization_id and m.user_id = (select auth.uid()))
  and public.platform_organization_is_active(supplier_product_mappings.organization_id)
);
drop policy if exists "organization members read supplier inventory" on public.supplier_inventory;
create policy "organization members read supplier inventory" on public.supplier_inventory for select to authenticated using (
  public.platform_user_is_active() and exists (select 1 from public.organization_members m where m.organization_id = supplier_inventory.organization_id and m.user_id = (select auth.uid()))
  and public.platform_organization_is_active(supplier_inventory.organization_id)
);
drop policy if exists "organization members read sync history" on public.supplier_sync_runs;
create policy "organization members read sync history" on public.supplier_sync_runs for select to authenticated using (
  public.platform_user_is_active() and exists (select 1 from public.organization_members m where m.organization_id = supplier_sync_runs.organization_id and m.user_id = (select auth.uid()))
  and public.platform_organization_is_active(supplier_sync_runs.organization_id)
);

-- Signed-in merchants cannot create or publish into suspended organizations even if a
-- stale session or a direct RPC call bypasses the application workspace guard.
create or replace function public.save_store(
  p_store_id uuid, p_organization_id uuid, p_name text, p_slug text, p_description text, p_logo_url text,
  p_primary_color text, p_accent_color text, p_theme_key text, p_homepage_sections jsonb, p_seo_title text, p_seo_description text
) returns uuid language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid(); saved_id uuid;
begin
  if caller is null or not public.platform_user_is_active() or not public.platform_organization_is_active(p_organization_id) or not exists (select 1 from public.organization_members m where m.organization_id = p_organization_id and m.user_id = caller and m.role in ('owner','admin'))
  then raise exception 'Store management permission required'; end if;
  if p_name is null or char_length(trim(p_name)) not between 2 and 100
    or p_slug is null or p_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' or char_length(p_slug) not between 3 and 48
    or coalesce(char_length(p_description), 0) > 1000
    or (p_logo_url is not null and (char_length(p_logo_url) > 2048 or p_logo_url !~ '^https://'))
    or p_primary_color !~ '^#[0-9A-Fa-f]{6}$' or p_accent_color !~ '^#[0-9A-Fa-f]{6}$'
    or p_theme_key not in ('botanical','atelier','horizon')
    or coalesce(char_length(p_seo_title),0) > 70 or coalesce(char_length(p_seo_description),0) > 200
  then raise exception 'Invalid store configuration'; end if;
  if p_homepage_sections is null or jsonb_typeof(p_homepage_sections) <> 'array' then raise exception 'Invalid homepage section configuration'; end if;
  if jsonb_array_length(p_homepage_sections) not between 1 and 8 or exists (
    select 1 from jsonb_array_elements(p_homepage_sections) as section
    where jsonb_typeof(section) <> 'object' or coalesce(section ->> 'type','') not in ('hero','featured-products','story','newsletter')
  ) then raise exception 'Invalid homepage section configuration'; end if;
  if p_store_id is null then
    insert into public.stores (organization_id,name,slug,description,logo_url,primary_color,accent_color,theme_key,homepage_sections,seo_title,seo_description,created_by)
    values (p_organization_id,trim(p_name),p_slug,coalesce(p_description,''),p_logo_url,p_primary_color,p_accent_color,p_theme_key,p_homepage_sections,coalesce(p_seo_title,''),coalesce(p_seo_description,''),caller) returning id into saved_id;
  else
    update public.stores set name=trim(p_name),slug=p_slug,description=coalesce(p_description,''),logo_url=p_logo_url,primary_color=p_primary_color,
      accent_color=p_accent_color,theme_key=p_theme_key,homepage_sections=p_homepage_sections,seo_title=coalesce(p_seo_title,''),
      seo_description=coalesce(p_seo_description,''),updated_at=now() where id=p_store_id and organization_id=p_organization_id returning id into saved_id;
    if saved_id is null then raise exception 'Store not found'; end if;
  end if;
  return saved_id;
end;
$$;
revoke all on function public.save_store(uuid,uuid,text,text,text,text,text,text,text,jsonb,text,text) from public,anon,authenticated;
grant execute on function public.save_store(uuid,uuid,text,text,text,text,text,text,text,jsonb,text,text) to authenticated;

create or replace function public.set_store_publication(p_store_id uuid, p_published boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid();
begin
  update public.stores s set status=case when p_published then 'published' else 'draft' end,
    published_at=case when p_published then coalesce(s.published_at,now()) else null end,updated_at=now()
  where s.id=p_store_id and public.platform_user_is_active() and public.platform_organization_is_active(s.organization_id)
    and exists (select 1 from public.organization_members m where m.organization_id=s.organization_id and m.user_id=caller and m.role in ('owner','admin'));
  if not found then raise exception 'Store not found or publication permission denied'; end if;
end;
$$;
revoke all on function public.set_store_publication(uuid,boolean) from public,anon,authenticated;
grant execute on function public.set_store_publication(uuid,boolean) to authenticated;

create or replace function public.get_published_store(p_slug text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('name',s.name,'slug',s.slug,'description',s.description,'logo_url',s.logo_url,
    'primary_color',s.primary_color,'accent_color',s.accent_color,'theme_key',s.theme_key,'homepage_sections',s.homepage_sections,
    'seo_title',coalesce(nullif(s.seo_title,''),s.name),'seo_description',coalesce(nullif(s.seo_description,''),s.description))
  from public.stores s where s.slug=p_slug and s.status='published'
    and not exists (select 1 from public.organization_controls c where c.organization_id=s.organization_id and c.status='suspended')
$$;
revoke all on function public.get_published_store(text) from public;
grant execute on function public.get_published_store(text) to anon,authenticated;

create function public.platform_overview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
  perform public.platform_require_admin();
  select jsonb_build_object(
    'registered_users',(select count(*) from auth.users),
    'verified_users',(select count(*) from auth.users where email_confirmed_at is not null),
    'organizations',(select count(*) from public.organizations),
    'active_organizations',(select count(*) from public.organizations o where not exists (select 1 from public.organization_controls c where c.organization_id=o.id and c.status='suspended')),
    'suspended_organizations',(select count(*) from public.organization_controls where status='suspended'),
    'stores',(select count(*) from public.stores),
    'published_stores',(select count(*) from public.stores s where s.status='published' and not exists (select 1 from public.organization_controls c where c.organization_id=s.organization_id and c.status='suspended')),
    'verified_supplier_connections',(select count(*) from public.supplier_connections where status='connected' and verified_at is not null and enabled),
    'supplier_catalog_products',(select count(*) from public.supplier_products),
    'failed_syncs_30_days',(select count(*) from public.supplier_sync_runs where status='failed' and started_at >= now()-interval '30 days'),
    'subscriptions',(select count(*) from public.platform_subscriptions),
    'active_subscriptions',(select count(*) from public.platform_subscriptions where status='active'),
    'billing_integration','not_configured',
    'webhook_processing','not_implemented',
    'background_jobs','not_implemented',
    'database_status','available','database_checked_at',now(),
    'growth',(select coalesce(jsonb_agg(jsonb_build_object('month',to_char(month_start,'Mon YY'),'users',users,'organizations',organizations,'stores',stores) order by month_start),'[]'::jsonb)
      from (select month_start,
        (select count(*) from auth.users u where date_trunc('month',u.created_at)=month_start) as users,
        (select count(*) from public.organizations o where date_trunc('month',o.created_at)=month_start) as organizations,
        (select count(*) from public.stores s where date_trunc('month',s.created_at)=month_start) as stores
      from generate_series(date_trunc('month',now())-interval '11 months',date_trunc('month',now()),interval '1 month') as months(month_start)) growth),
    'recent_audit',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'action',action,'target_type',target_type,'target_id',target_id,'created_at',created_at) order by created_at desc),'[]'::jsonb)
      from (select id,action,target_type,target_id,created_at from public.platform_audit_logs order by created_at desc limit 6) logs)
  ) into result;
  return result;
end;
$$;
revoke all on function public.platform_overview() from public,anon;
grant execute on function public.platform_overview() to authenticated;

create function public.platform_search_organizations(p_query text default null,p_limit integer default 50)
returns table(organization_id uuid,organization_name text,tenant_status text,created_at timestamptz,member_count bigint,store_count bigint,published_store_count bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.platform_require_admin();
  return query select o.id,o.name,coalesce(c.status,'active'),o.created_at,
    (select count(*) from public.organization_members m where m.organization_id=o.id),
    (select count(*) from public.stores s where s.organization_id=o.id),
    (select count(*) from public.stores s where s.organization_id=o.id and s.status='published')
  from public.organizations o left join public.organization_controls c on c.organization_id=o.id
  where nullif(trim(p_query),'') is null or o.name ilike '%'||trim(p_query)||'%'
  order by o.created_at desc limit least(greatest(coalesce(p_limit,50),1),100);
end;
$$;
revoke all on function public.platform_search_organizations(text,integer) from public,anon;
grant execute on function public.platform_search_organizations(text,integer) to authenticated;

create function public.platform_get_organization(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
  perform public.platform_require_admin();
  select jsonb_build_object('id',o.id,'name',o.name,'created_at',o.created_at,'status',coalesce(c.status,'active'),'suspension_reason',c.reason,
    'member_count',(select count(*) from public.organization_members m where m.organization_id=o.id),
    'store_count',(select count(*) from public.stores s where s.organization_id=o.id),
    'members',(select coalesce(jsonb_agg(jsonb_build_object('user_id',u.id,'email',u.email,'role',m.role,'joined_at',m.created_at) order by m.created_at),'[]'::jsonb)
      from public.organization_members m join auth.users u on u.id=m.user_id where m.organization_id=o.id))
  into result from public.organizations o left join public.organization_controls c on c.organization_id=o.id where o.id=p_organization_id;
  return result;
end;
$$;
revoke all on function public.platform_get_organization(uuid) from public,anon;
grant execute on function public.platform_get_organization(uuid) to authenticated;

create function public.platform_search_users(p_query text default null,p_limit integer default 50)
returns table(user_id uuid,email text,display_name text,email_verified boolean,account_status text,created_at timestamptz,platform_role text,memberships jsonb)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.platform_require_admin();
  return query select u.id,u.email,p.display_name,(u.email_confirmed_at is not null),coalesce(c.status,'active'),u.created_at,a.platform_role,
    (select coalesce(jsonb_agg(jsonb_build_object('organization_id',o.id,'organization_name',o.name,'role',m.role) order by o.name),'[]'::jsonb)
      from public.organization_members m join public.organizations o on o.id=m.organization_id where m.user_id=u.id)
  from auth.users u left join public.user_profiles p on p.id=u.id left join public.platform_user_controls c on c.user_id=u.id
    left join public.platform_admins a on a.user_id=u.id and a.active
  where nullif(trim(p_query),'') is null or u.email ilike '%'||trim(p_query)||'%' or p.display_name ilike '%'||trim(p_query)||'%'
  order by u.created_at desc limit least(greatest(coalesce(p_limit,50),1),100);
end;
$$;
revoke all on function public.platform_search_users(text,integer) from public,anon;
grant execute on function public.platform_search_users(text,integer) to authenticated;

create function public.platform_set_organization_status(p_organization_id uuid,p_status text,p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare caller uuid:=auth.uid(); old_status text;
begin
  perform public.platform_require_super_admin();
  if p_status not in ('active','suspended') or char_length(trim(coalesce(p_reason,''))) not between 5 and 500 then raise exception 'Invalid status or reason'; end if;
  if not exists(select 1 from public.organizations where id=p_organization_id) then raise exception 'Organization not found'; end if;
  select coalesce(c.status,'active') into old_status from public.organizations o left join public.organization_controls c on c.organization_id=o.id where o.id=p_organization_id for update of o;
  if old_status=p_status then return; end if;
  insert into public.organization_controls(organization_id,status,reason,updated_by,updated_at) values(p_organization_id,p_status,trim(p_reason),caller,now())
    on conflict(organization_id) do update set status=excluded.status,reason=excluded.reason,updated_by=excluded.updated_by,updated_at=now();
  insert into public.platform_audit_logs(actor_user_id,action,target_type,target_id,metadata)
    values(caller,'organization.'||p_status,'organization',p_organization_id::text,jsonb_build_object('from',old_status,'to',p_status,'reason',trim(p_reason)));
end;
$$;
revoke all on function public.platform_set_organization_status(uuid,text,text) from public,anon;
grant execute on function public.platform_set_organization_status(uuid,text,text) to authenticated;

create function public.platform_set_user_status(p_user_id uuid,p_status text,p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare caller uuid:=auth.uid(); old_status text;
begin
  perform public.platform_require_super_admin();
  if p_user_id=caller then raise exception 'You cannot suspend your own platform account'; end if;
  if p_status not in ('active','suspended') or char_length(trim(coalesce(p_reason,''))) not between 5 and 500 then raise exception 'Invalid status or reason'; end if;
  if not exists(select 1 from auth.users where id=p_user_id) then raise exception 'User not found'; end if;
  if p_status='suspended' and exists(select 1 from public.platform_admins where user_id=p_user_id and active and platform_role='SUPER_ADMIN') then raise exception 'A super administrator cannot be suspended through user management'; end if;
  select coalesce(c.status,'active') into old_status from auth.users u left join public.platform_user_controls c on c.user_id=u.id where u.id=p_user_id for update of u;
  if old_status=p_status then return; end if;
  insert into public.platform_user_controls(user_id,status,reason,updated_by,updated_at) values(p_user_id,p_status,trim(p_reason),caller,now())
    on conflict(user_id) do update set status=excluded.status,reason=excluded.reason,updated_by=excluded.updated_by,updated_at=now();
  insert into public.platform_audit_logs(actor_user_id,action,target_type,target_id,metadata)
    values(caller,'user.'||p_status,'user',p_user_id::text,jsonb_build_object('from',old_status,'to',p_status,'reason',trim(p_reason)));
end;
$$;
revoke all on function public.platform_set_user_status(uuid,text,text) from public,anon;
grant execute on function public.platform_set_user_status(uuid,text,text) to authenticated;

create function public.platform_set_admin_access(p_user_id uuid,p_role text)
returns void language plpgsql security definer set search_path = '' as $$
declare caller uuid:=auth.uid(); old_role text;
begin
  perform public.platform_require_super_admin();
  if p_user_id=caller then raise exception 'You cannot change your own platform access'; end if;
  if p_role is not null and p_role not in ('SUPER_ADMIN','PLATFORM_ADMIN') then raise exception 'Invalid platform role'; end if;
  if not exists(select 1 from auth.users where id=p_user_id and email_confirmed_at is not null) then raise exception 'A verified account is required'; end if;
  select platform_role into old_role from public.platform_admins where user_id=p_user_id for update;
  if p_role is null then
    if old_role is null then return; end if;
    if old_role='SUPER_ADMIN' and (select count(*) from public.platform_admins where active and platform_role='SUPER_ADMIN')<=1 then raise exception 'Cannot remove the last active super administrator'; end if;
    delete from public.platform_admins where user_id=p_user_id;
  else
    if old_role='SUPER_ADMIN' and p_role<>'SUPER_ADMIN' and (select count(*) from public.platform_admins where active and platform_role='SUPER_ADMIN')<=1 then raise exception 'Cannot change the last active super administrator role'; end if;
    insert into public.platform_admins(user_id,platform_role,business_id,active,created_by,updated_at)
      values(p_user_id,p_role,null,true,caller,now())
      on conflict(user_id) do update set platform_role=excluded.platform_role,business_id=null,active=true,updated_at=now();
  end if;
  insert into public.platform_audit_logs(actor_user_id,action,target_type,target_id,metadata)
    values(caller,'platform_admin.access_changed','platform_admin',p_user_id::text,jsonb_build_object('from',old_role,'to',p_role,'business_id',null));
end;
$$;
revoke all on function public.platform_set_admin_access(uuid,text) from public,anon;
grant execute on function public.platform_set_admin_access(uuid,text) to authenticated;

create function public.platform_save_plan(p_plan_id uuid,p_code text,p_name text,p_description text,p_currency text,p_monthly_price_minor bigint,p_annual_price_minor bigint,p_entitlements jsonb,p_active boolean)
returns uuid language plpgsql security definer set search_path = '' as $$
declare caller uuid:=auth.uid(); saved_id uuid;
begin
  perform public.platform_require_super_admin();
  if p_code !~ '^[a-z][a-z0-9_-]{1,47}$' or char_length(trim(p_name)) not between 2 and 80 or coalesce(char_length(p_description),0)>500
    or p_currency !~ '^[A-Z]{3}$' or p_monthly_price_minor<0 or p_annual_price_minor<0 or jsonb_typeof(p_entitlements)<>'object'
  then raise exception 'Invalid plan details'; end if;
  if p_plan_id is null then
    insert into public.platform_plans(code,name,description,currency,monthly_price_minor,annual_price_minor,entitlements,active,created_by)
      values(p_code,trim(p_name),coalesce(p_description,''),p_currency,p_monthly_price_minor,p_annual_price_minor,p_entitlements,p_active,caller) returning id into saved_id;
  else
    update public.platform_plans set code=p_code,name=trim(p_name),description=coalesce(p_description,''),currency=p_currency,monthly_price_minor=p_monthly_price_minor,
      annual_price_minor=p_annual_price_minor,entitlements=p_entitlements,active=p_active,updated_at=now() where id=p_plan_id returning id into saved_id;
    if saved_id is null then raise exception 'Plan not found'; end if;
  end if;
  insert into public.platform_audit_logs(actor_user_id,action,target_type,target_id,metadata)
    values(caller,'plan.saved','plan',saved_id::text,jsonb_build_object('code',p_code,'active',p_active));
  return saved_id;
end;
$$;
revoke all on function public.platform_save_plan(uuid,text,text,text,text,bigint,bigint,jsonb,boolean) from public,anon;
grant execute on function public.platform_save_plan(uuid,text,text,text,text,bigint,bigint,jsonb,boolean) to authenticated;

create function public.platform_list_plans() returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.platform_require_admin();
  return query select jsonb_build_object('id',p.id,'code',p.code,'name',p.name,'description',p.description,'currency',p.currency,
    'monthly_price_minor',p.monthly_price_minor,'annual_price_minor',p.annual_price_minor,'entitlements',p.entitlements,'active',p.active,
    'subscription_count',(select count(*) from public.platform_subscriptions s where s.plan_id=p.id)) from public.platform_plans p order by p.created_at;
end;
$$;
revoke all on function public.platform_list_plans() from public,anon;
grant execute on function public.platform_list_plans() to authenticated;

create function public.platform_list_subscriptions() returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.platform_require_admin();
  return query select jsonb_build_object('id',s.id,'organization_id',s.organization_id,'organization_name',o.name,'plan_name',p.name,
    'status',s.status,'billing_provider',s.billing_provider,'external_subscription_id',s.external_subscription_id,
    'started_at',s.started_at,'current_period_ends_at',s.current_period_ends_at,'cancelled_at',s.cancelled_at)
  from public.platform_subscriptions s join public.organizations o on o.id=s.organization_id join public.platform_plans p on p.id=s.plan_id
  order by s.created_at desc limit 100;
end;
$$;
revoke all on function public.platform_list_subscriptions() from public,anon;
grant execute on function public.platform_list_subscriptions() to authenticated;

create function public.platform_integrations_overview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
  perform public.platform_require_admin();
  select jsonb_build_object(
    'connections',(select count(*) from public.supplier_connections),
    'verified_connections',(select count(*) from public.supplier_connections where status='connected' and verified_at is not null and enabled),
    'by_provider',(select coalesce(jsonb_agg(jsonb_build_object('provider_key',provider_key,'connections',connection_count,'connected',verified_count) order by provider_key),'[]'::jsonb)
      from (select provider_key,count(*) as connection_count,count(*) filter(where status='connected' and verified_at is not null and enabled) as verified_count from public.supplier_connections group by provider_key) providers),
    'recent_syncs',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'provider_key',sc.provider_key,'operation',sr.operation,'status',sr.status,'safe_error',sr.safe_error,'started_at',sr.started_at) order by sr.started_at desc),'[]'::jsonb)
      from (select * from public.supplier_sync_runs order by started_at desc limit 25) sr join public.supplier_connections sc on sc.id=sr.connection_id),
    'webhook_processing','not_implemented','automatic_sync','disabled_by_default'
  ) into result;
  return result;
end;
$$;
revoke all on function public.platform_integrations_overview() from public,anon;
grant execute on function public.platform_integrations_overview() to authenticated;

create function public.platform_audit_history(p_limit integer default 100) returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.platform_require_admin();
  return query select jsonb_build_object('id',l.id,'action',l.action,'target_type',l.target_type,'target_id',l.target_id,
    'actor_email',u.email,'metadata',l.metadata,'created_at',l.created_at)
  from public.platform_audit_logs l left join auth.users u on u.id=l.actor_user_id order by l.created_at desc limit least(greatest(coalesce(p_limit,100),1),250);
end;
$$;
revoke all on function public.platform_audit_history(integer) from public,anon;
grant execute on function public.platform_audit_history(integer) to authenticated;

-- Keep the existing onboarding RPC atomic while also blocking suspended accounts.
create or replace function public.create_merchant_organization(business_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid(); normalized_name text := trim(business_name);
  existing public.initial_merchant_onboardings%rowtype; new_id uuid; violated_constraint text;
begin
  if caller is null or not exists (select 1 from auth.users where id=caller and email_confirmed_at is not null)
    or not public.platform_user_is_active() then raise exception 'A verified active account is required'; end if;
  if normalized_name is null or char_length(normalized_name) not between 2 and 100 then raise exception 'Invalid business name'; end if;
  select * into existing from public.initial_merchant_onboardings where user_id=caller;
  if found then
    if not exists(select 1 from public.organization_members where organization_id=existing.organization_id and user_id=caller) then
      raise exception using errcode='P1003',message='Initial business is no longer accessible';
    end if;
    if existing.initial_business_name<>normalized_name then
      raise exception using errcode='P1002',message='Initial onboarding already completed with different business details';
    end if;
    return existing.organization_id;
  end if;
  insert into public.organizations(name) values(normalized_name) returning id into new_id;
  insert into public.organization_members(organization_id,user_id,role) values(new_id,caller,'owner');
  insert into public.merchant_profiles(organization_id) values(new_id);
  begin
    insert into public.initial_merchant_onboardings(user_id,organization_id,initial_business_name) values(caller,new_id,normalized_name);
  exception when unique_violation then
    get stacked diagnostics violated_constraint=constraint_name;
    if violated_constraint='initial_merchant_onboardings_pkey' then
      raise exception using errcode='P1001',message='Concurrent onboarding: retry in a new transaction';
    end if;
    raise;
  end;
  return new_id;
end;
$$;
revoke all on function public.create_merchant_organization(text) from public,anon,authenticated;
grant execute on function public.create_merchant_organization(text) to authenticated;

-- User suspension takes effect immediately for VENDORA APIs through the helper and all
-- tenant RLS policies. It does not pretend to revoke the Supabase Auth session itself.
comment on table public.platform_user_controls is 'Platform API access controls. Suspension blocks VENDORA authorization and RLS; Supabase Auth session revocation is not implemented.';
comment on table public.platform_admins is 'Platform-level access. SUPER_ADMIN must have business_id NULL; no tenant is created for platform operators.';
