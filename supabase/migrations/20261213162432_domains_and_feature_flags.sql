-- Safe domain request registry and auditable feature-flag definitions/overrides.
-- No DNS, registrar, TLS, billing, or supplier side effects are performed here.

-- The designated platform owner is the only account that may hold SUPER_ADMIN.
-- This protects the already-provisioned, verified identity without changing its
-- membership rows or creating any merchant organization.
create unique index if not exists one_active_super_admin_idx
  on public.platform_admins(platform_role) where platform_role = 'SUPER_ADMIN' and active;

create function public.guard_designated_super_admin() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if old.platform_role = 'SUPER_ADMIN' then
      raise exception 'The designated super administrator cannot be removed through platform role management';
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' and old.platform_role = 'SUPER_ADMIN' then
    if new.user_id is distinct from old.user_id or new.platform_role <> 'SUPER_ADMIN' or not new.active or new.business_id is not null then
      raise exception 'The designated super administrator role and null business assignment are protected';
    end if;
  end if;
  if new.platform_role = 'SUPER_ADMIN' and not exists (
    select 1 from auth.users u where u.id = new.user_id
      and lower(u.email) = lower('vendora890@gmail.com') and u.email_confirmed_at is not null
  ) then
    raise exception 'Only the verified designated platform owner may hold SUPER_ADMIN';
  end if;
  if new.platform_role = 'SUPER_ADMIN' and new.business_id is not null then
    raise exception 'SUPER_ADMIN must not have a business assignment';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_designated_super_admin() from public, anon, authenticated;
create trigger platform_admins_protect_designated_owner
before insert or update or delete on public.platform_admins
for each row execute function public.guard_designated_super_admin();

-- The admin console may grant/revoke PLATFORM_ADMIN, but cannot create another
-- SUPER_ADMIN or change the designated owner's role/membership.
create or replace function public.platform_set_admin_access(p_user_id uuid,p_role text)
returns void language plpgsql security definer set search_path = '' as $$
declare caller uuid:=auth.uid(); old_role text;
begin
  perform public.platform_require_super_admin();
  if p_user_id=caller then raise exception 'You cannot change your own platform access'; end if;
  if p_role is not null and p_role <> 'PLATFORM_ADMIN' then raise exception 'Only PLATFORM_ADMIN can be granted through this workflow'; end if;
  if exists (select 1 from auth.users where id=p_user_id and lower(email)=lower('vendora890@gmail.com')) then
    raise exception 'The designated super administrator account is protected';
  end if;
  if p_role is not null and not exists(select 1 from auth.users where id=p_user_id and email_confirmed_at is not null)
    then raise exception 'A verified account is required'; end if;
  if p_role is not null and exists(select 1 from public.platform_user_controls where user_id=p_user_id and status='suspended')
    then raise exception 'A suspended account cannot receive platform access'; end if;
  select platform_role into old_role from public.platform_admins where user_id=p_user_id for update;
  if p_role is null then
    if old_role is null then return; end if;
    delete from public.platform_admins where user_id=p_user_id;
  else
    insert into public.platform_admins(user_id,platform_role,business_id,active,created_by,updated_at)
      values(p_user_id,'PLATFORM_ADMIN',null,true,caller,now())
      on conflict(user_id) do update set platform_role='PLATFORM_ADMIN',business_id=null,active=true,updated_at=now();
  end if;
  insert into public.platform_audit_logs(actor_user_id,action,target_type,target_id,metadata)
    values(caller,'platform_admin.access_changed','platform_admin',p_user_id::text,
      jsonb_build_object('from',old_role,'to',p_role,'business_id',null));
end;
$$;
revoke all on function public.platform_set_admin_access(uuid,text) from public,anon;
grant execute on function public.platform_set_admin_access(uuid,text) to authenticated;

alter table public.platform_audit_logs drop constraint if exists platform_audit_logs_target_type_check;
alter table public.platform_audit_logs add constraint platform_audit_logs_target_type_check
  check (target_type in ('organization','user','platform_admin','plan','domain','feature_flag','system'));

create table public.organization_domains (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  domain text not null unique,
  verification_token text not null,
  verification_status text not null default 'pending_verification'
    check (verification_status in ('pending_verification','blocked')),
  block_reason text check (block_reason is null or char_length(block_reason) <= 500),
  requested_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (domain = lower(domain) and char_length(domain) between 4 and 253 and domain !~ '^[0-9.]+$'),
  check (domain ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$'),
  check ((verification_status = 'blocked' and block_reason is not null) or verification_status = 'pending_verification')
);
create index organization_domains_org_created_idx on public.organization_domains(organization_id,created_at desc);
create index organization_domains_status_created_idx on public.organization_domains(verification_status,created_at desc);
alter table public.organization_domains enable row level security;
revoke all on public.organization_domains from public,anon,authenticated;

create table public.platform_feature_flags (
  feature_key text primary key check (feature_key ~ '^[a-z][a-z0-9_.-]{1,79}$'),
  name text not null check (char_length(trim(name)) between 2 and 100),
  description text not null default '' check (char_length(description) <= 500),
  enabled boolean not null default false,
  updated_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.platform_feature_flags enable row level security;
revoke all on public.platform_feature_flags from public,anon,authenticated;

create table public.organization_feature_overrides (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  feature_key text not null references public.platform_feature_flags(feature_key) on delete cascade,
  enabled boolean not null,
  reason text not null check (char_length(trim(reason)) between 5 and 500),
  updated_by uuid not null references auth.users(id) on delete restrict,
  updated_at timestamptz not null default now(),
  primary key (organization_id,feature_key)
);
alter table public.organization_feature_overrides enable row level security;
revoke all on public.organization_feature_overrides from public,anon,authenticated;

create function public.merchant_list_domains()
returns table(id uuid,domain text,verification_token text,verification_status text,created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare caller uuid:=auth.uid(); org_id uuid;
begin
  if caller is null or not public.platform_user_is_active() or not exists(select 1 from auth.users u where u.id=caller and u.email_confirmed_at is not null)
    then raise exception 'A verified active account is required'; end if;
  select i.organization_id into org_id from public.initial_merchant_onboardings i where i.user_id=caller;
  if org_id is null or not exists(select 1 from public.organization_members m where m.organization_id=org_id and m.user_id=caller and m.role in ('owner','admin'))
    then raise exception 'Domain management permission required'; end if;
  if not public.platform_organization_is_active(org_id) then raise exception 'Organization is suspended'; end if;
  return query select d.id,d.domain,d.verification_token,d.verification_status,d.created_at
    from public.organization_domains d where d.organization_id=org_id order by d.created_at desc;
end;
$$;
revoke all on function public.merchant_list_domains() from public,anon;
grant execute on function public.merchant_list_domains() to authenticated;

create function public.merchant_request_domain(p_domain text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare caller uuid:=auth.uid(); org_id uuid; domain_id uuid; token text;
begin
  if caller is null or not public.platform_user_is_active() or not exists(select 1 from auth.users where id=caller and email_confirmed_at is not null)
    then raise exception 'A verified active account is required'; end if;
  select i.organization_id into org_id from public.initial_merchant_onboardings i where i.user_id=caller;
  if org_id is null or not exists(select 1 from public.organization_members m where m.organization_id=org_id and m.user_id=caller and m.role in ('owner','admin'))
    then raise exception 'Domain management permission required'; end if;
  if not public.platform_organization_is_active(org_id) then raise exception 'Organization is suspended'; end if;
  if p_domain is null or p_domain<>lower(trim(p_domain)) or char_length(p_domain) not between 4 and 253
    or p_domain ~ '^[0-9.]+$'
    or p_domain !~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$'
    then raise exception 'Enter a valid fully qualified domain name'; end if;
  token:=replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-','');
  insert into public.organization_domains(organization_id,domain,verification_token,requested_by)
    values(org_id,p_domain,token,caller) returning id into domain_id;
  insert into public.platform_audit_logs(actor_user_id,action,target_type,target_id,metadata)
    values(caller,'domain.requested','domain',domain_id::text,jsonb_build_object('domain',p_domain,'status','pending_verification'));
  return domain_id;
end;
$$;
revoke all on function public.merchant_request_domain(text) from public,anon;
grant execute on function public.merchant_request_domain(text) to authenticated;

create function public.merchant_remove_domain(p_domain_id uuid,p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare caller uuid:=auth.uid(); org_id uuid; requested_domain text; status text;
begin
  if caller is null or not public.platform_user_is_active() then raise exception 'Active account required'; end if;
  if char_length(trim(coalesce(p_reason,''))) not between 5 and 500 then raise exception 'A reason of 5–500 characters is required'; end if;
  select i.organization_id into org_id from public.initial_merchant_onboardings i where i.user_id=caller;
  if org_id is null or not exists(select 1 from public.organization_members m where m.organization_id=org_id and m.user_id=caller and m.role in ('owner','admin'))
    then raise exception 'Domain management permission required'; end if;
  if not public.platform_organization_is_active(org_id) then raise exception 'Organization is suspended'; end if;
  select d.domain,d.verification_status into requested_domain,status from public.organization_domains d
    where d.id=p_domain_id and d.organization_id=org_id for update;
  if requested_domain is null then raise exception 'Domain request not found'; end if;
  delete from public.organization_domains where id=p_domain_id;
  insert into public.platform_audit_logs(actor_user_id,action,target_type,target_id,metadata)
    values(caller,'domain.removed','domain',p_domain_id::text,jsonb_build_object('domain',requested_domain,'status',status,'reason',trim(p_reason)));
end;
$$;
revoke all on function public.merchant_remove_domain(uuid,text) from public,anon;
grant execute on function public.merchant_remove_domain(uuid,text) to authenticated;

create function public.platform_search_domains(p_query text default null,p_limit integer default 50)
returns table(domain_id uuid,domain text,organization_id uuid,organization_name text,verification_status text,block_reason text,requested_by_email text,created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.platform_require_admin();
  return query select d.id,d.domain,d.organization_id,o.name,d.verification_status,d.block_reason,u.email,d.created_at
    from public.organization_domains d join public.organizations o on o.id=d.organization_id
    join auth.users u on u.id=d.requested_by
    where nullif(trim(p_query),'') is null or d.domain ilike '%'||trim(p_query)||'%' or o.name ilike '%'||trim(p_query)||'%'
    order by d.created_at desc limit least(greatest(coalesce(p_limit,50),1),100);
end;
$$;
revoke all on function public.platform_search_domains(text,integer) from public,anon;
grant execute on function public.platform_search_domains(text,integer) to authenticated;

create function public.platform_set_domain_block(p_domain_id uuid,p_blocked boolean,p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare caller uuid:=auth.uid(); requested_domain text; previous_status text; next_status text;
begin
  perform public.platform_require_super_admin();
  if char_length(trim(coalesce(p_reason,''))) not between 5 and 500 then raise exception 'A reason of 5–500 characters is required'; end if;
  next_status:=case when p_blocked then 'blocked' else 'pending_verification' end;
  select domain,verification_status into requested_domain,previous_status from public.organization_domains where id=p_domain_id for update;
  if requested_domain is null then raise exception 'Domain request not found'; end if;
  if previous_status=next_status then return; end if;
  update public.organization_domains set verification_status=next_status,
    block_reason=case when p_blocked then trim(p_reason) else null end,updated_at=now() where id=p_domain_id;
  insert into public.platform_audit_logs(actor_user_id,action,target_type,target_id,metadata)
    values(caller,case when p_blocked then 'domain.blocked' else 'domain.unblocked' end,'domain',p_domain_id::text,
      jsonb_build_object('domain',requested_domain,'from',previous_status,'to',next_status,'reason',trim(p_reason)));
end;
$$;
revoke all on function public.platform_set_domain_block(uuid,boolean,text) from public,anon;
grant execute on function public.platform_set_domain_block(uuid,boolean,text) to authenticated;

create function public.platform_domain_overview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.platform_require_admin();
  return jsonb_build_object(
    'requests',(select count(*) from public.organization_domains),
    'pending_verification',(select count(*) from public.organization_domains where verification_status='pending_verification'),
    'blocked',(select count(*) from public.organization_domains where verification_status='blocked'),
    'dns_verification','not_implemented','registrar','not_configured','ssl','not_configured','custom_domain_routing','not_implemented'
  );
end;
$$;
revoke all on function public.platform_domain_overview() from public,anon;
grant execute on function public.platform_domain_overview() to authenticated;

create function public.platform_save_feature_flag(p_key text,p_name text,p_description text,p_enabled boolean,p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare caller uuid:=auth.uid(); old_enabled boolean;
begin
  perform public.platform_require_super_admin();
  if p_key !~ '^[a-z][a-z0-9_.-]{1,79}$' or char_length(trim(p_name)) not between 2 and 100
    or coalesce(char_length(p_description),0)>500 or p_enabled is null
    or char_length(trim(coalesce(p_reason,''))) not between 5 and 500
    then raise exception 'Invalid feature flag values or audit reason'; end if;
  select enabled into old_enabled from public.platform_feature_flags where feature_key=p_key for update;
  insert into public.platform_feature_flags(feature_key,name,description,enabled,updated_by)
    values(p_key,trim(p_name),coalesce(p_description,''),p_enabled,caller)
    on conflict(feature_key) do update set name=excluded.name,description=excluded.description,enabled=excluded.enabled,updated_by=caller,updated_at=now();
  insert into public.platform_audit_logs(actor_user_id,action,target_type,target_id,metadata)
    values(caller,'feature_flag.saved','feature_flag',p_key,jsonb_build_object('previous_enabled',old_enabled,'enabled',p_enabled,'reason',trim(p_reason)));
end;
$$;
revoke all on function public.platform_save_feature_flag(text,text,text,boolean,text) from public,anon;
grant execute on function public.platform_save_feature_flag(text,text,text,boolean,text) to authenticated;

create function public.platform_set_organization_feature(p_organization_id uuid,p_key text,p_enabled boolean,p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare caller uuid:=auth.uid(); old_enabled boolean;
begin
  perform public.platform_require_super_admin();
  if not exists(select 1 from public.organizations where id=p_organization_id) then raise exception 'Organization not found'; end if;
  if not exists(select 1 from public.platform_feature_flags where feature_key=p_key) then raise exception 'Feature flag not found'; end if;
  if char_length(trim(coalesce(p_reason,''))) not between 5 and 500 then raise exception 'A reason of 5–500 characters is required'; end if;
  select enabled into old_enabled from public.organization_feature_overrides where organization_id=p_organization_id and feature_key=p_key for update;
  if p_enabled is null then
    delete from public.organization_feature_overrides where organization_id=p_organization_id and feature_key=p_key;
  else
    insert into public.organization_feature_overrides(organization_id,feature_key,enabled,reason,updated_by)
      values(p_organization_id,p_key,p_enabled,trim(p_reason),caller)
      on conflict(organization_id,feature_key) do update set enabled=excluded.enabled,reason=excluded.reason,updated_by=caller,updated_at=now();
  end if;
  insert into public.platform_audit_logs(actor_user_id,action,target_type,target_id,metadata)
    values(caller,'organization.feature_override_changed','feature_flag',p_key,
      jsonb_build_object('organization_id',p_organization_id,'previous_override',old_enabled,'override',p_enabled,'reason',trim(p_reason)));
end;
$$;
revoke all on function public.platform_set_organization_feature(uuid,text,boolean,text) from public,anon;
grant execute on function public.platform_set_organization_feature(uuid,text,boolean,text) to authenticated;

create function public.platform_list_feature_flags() returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.platform_require_admin();
  return query select jsonb_build_object('feature_key',f.feature_key,'name',f.name,'description',f.description,'enabled',f.enabled,
    'updated_at',f.updated_at,'override_count',(select count(*) from public.organization_feature_overrides o where o.feature_key=f.feature_key))
    from public.platform_feature_flags f order by f.feature_key;
end;
$$;
revoke all on function public.platform_list_feature_flags() from public,anon;
grant execute on function public.platform_list_feature_flags() to authenticated;

create function public.platform_organization_feature_overrides(p_organization_id uuid)
returns setof jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.platform_require_admin();
  return query select jsonb_build_object('feature_key',f.feature_key,'name',f.name,'enabled',f.enabled,
    'override',(select o.enabled from public.organization_feature_overrides o where o.organization_id=p_organization_id and o.feature_key=f.feature_key),
    'reason',(select o.reason from public.organization_feature_overrides o where o.organization_id=p_organization_id and o.feature_key=f.feature_key),
    'effective_enabled', f.enabled and coalesce((select o.enabled from public.organization_feature_overrides o where o.organization_id=p_organization_id and o.feature_key=f.feature_key),true))
    from public.platform_feature_flags f where exists(select 1 from public.organizations where id=p_organization_id) order by f.feature_key;
end;
$$;
revoke all on function public.platform_organization_feature_overrides(uuid) from public,anon;
grant execute on function public.platform_organization_feature_overrides(uuid) to authenticated;

create function public.platform_feature_enabled(p_key text,p_organization_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and public.platform_user_is_active()
    and public.platform_organization_is_active(p_organization_id)
    and exists(select 1 from public.organization_members m where m.user_id=auth.uid() and m.organization_id=p_organization_id)
    and exists(select 1 from public.platform_feature_flags f where f.feature_key=p_key and f.enabled
      and coalesce((select o.enabled from public.organization_feature_overrides o where o.organization_id=p_organization_id and o.feature_key=p_key),true))
$$;
revoke all on function public.platform_feature_enabled(text,uuid) from public,anon;
grant execute on function public.platform_feature_enabled(text,uuid) to authenticated;

comment on table public.organization_domains is 'Domain requests and public DNS challenge tokens only. DNS verification, registrar, SSL/TLS and custom-host routing integrations are not implemented.';
comment on table public.platform_feature_flags is 'Platform feature registry. Merchant routes do not yet consume these flags unless they explicitly call platform_feature_enabled.';
comment on table public.organization_feature_overrides is 'Audited per-organization flag overrides. An enabled override cannot bypass a globally disabled flag.';
