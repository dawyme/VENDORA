-- Free Starter is a real, no-payment plan. Commerce features that do not yet
-- exist remain explicitly marked planned rather than being advertised as live.

alter table public.platform_subscriptions
  add column assignment_type text not null default 'standard',
  add column assigned_by uuid references auth.users(id) on delete set null,
  add column assignment_reason text,
  add column entitlement_expires_at timestamptz,
  add constraint platform_subscriptions_assignment_type_check
    check (assignment_type in ('standard','promotion','trial')),
  add constraint platform_subscriptions_assignment_reason_check
    check (assignment_reason is null or char_length(assignment_reason) <= 500),
  add constraint platform_subscriptions_expiry_type_check
    check (entitlement_expires_at is null or assignment_type in ('promotion','trial'));

-- Do not silently rewrite an existing paid-priced plan into the permanent-free
-- Starter promise. Stop for explicit reconciliation if one is already present.
do $$
begin
  if exists (
    select 1 from public.platform_plans
    where code='starter' and (monthly_price_minor<>0 or annual_price_minor<>0)
  ) then
    raise exception 'Existing paid Starter plan requires reviewed reconciliation before Free Starter migration';
  end if;
end;
$$;

insert into public.platform_plans(code,name,description,currency,monthly_price_minor,annual_price_minor,entitlements,active)
values (
  'starter','Starter','Permanently free. Build and publish one VENDORA-hosted storefront with the merchant tools currently available. No payment method required.','USD',0,0,
  '{"limits":{"organizations":1,"stores":1,"products":50,"staff":2,"storage_mb":512,"monthly_orders":100},"features":{"storefront":"available","store_customization":"available","vendora_subdomain":"available","merchant_dashboard":"available","product_management":"planned","inventory_management":"planned","orders":"planned","customers":"planned","standard_checkout":"planned","sales_analytics":"planned"}}'::jsonb,
  true
)
on conflict(code) do update set
  name=excluded.name, description=excluded.description, currency='USD',
  monthly_price_minor=0, annual_price_minor=0, entitlements=excluded.entitlements,
  active=true, updated_at=now();

-- Reserve future tier names without inventing prices or shipping feature claims.
insert into public.platform_plans(code,name,description,currency,monthly_price_minor,annual_price_minor,entitlements,active)
values
  ('growth','Growth','Planned tier. Pricing, capabilities and checkout are not published.','USD',0,0,'{"phase":"planned","limits":{},"features":{}}'::jsonb,false),
  ('business','Business','Planned tier. Pricing, capabilities and checkout are not published.','USD',0,0,'{"phase":"planned","limits":{},"features":{}}'::jsonb,false),
  ('enterprise','Enterprise','Planned tier. Pricing, capabilities and checkout are not published.','USD',0,0,'{"phase":"planned","limits":{},"features":{}}'::jsonb,false)
on conflict(code) do nothing;

create function public.guard_permanent_free_starter_plan() returns trigger
language plpgsql set search_path = '' as $$
declare limit_item record; limit_value numeric;
begin
  if new.entitlements ? 'limits' and jsonb_typeof(new.entitlements->'limits')<>'object' then
    raise exception 'Plan limits must be a JSON object';
  end if;
  if jsonb_typeof(new.entitlements->'limits')='object' then
    for limit_item in select key,value from jsonb_each(new.entitlements->'limits') loop
      if jsonb_typeof(limit_item.value)<>'number' then raise exception 'Plan limits must be non-negative integers'; end if;
      limit_value:=(limit_item.value #>> '{}')::numeric;
      if limit_value<0 or limit_value>2147483647 or limit_value<>trunc(limit_value) then
        raise exception 'Plan limits must be non-negative integers';
      end if;
    end loop;
  end if;
  if tg_op='UPDATE' and old.code='starter' and new.code<>'starter' then
    raise exception 'The permanent Free Starter plan code cannot be changed';
  end if;
  if new.code='starter' and (new.name<>'Starter' or new.currency<>'USD'
    or new.monthly_price_minor<>0 or new.annual_price_minor<>0 or not new.active
    or coalesce(new.entitlements #>> '{limits,organizations}','')<>'1'
    or coalesce(new.entitlements #>> '{limits,stores}','')<>'1') then
    raise exception 'Free Starter must remain active, named Starter, priced at USD zero, and include one organization and one store';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_permanent_free_starter_plan() from public,anon,authenticated;
create trigger platform_plans_keep_starter_free
before insert or update on public.platform_plans
for each row execute function public.guard_permanent_free_starter_plan();

-- Existing organizations keep any current plan. Organizations without a current
-- subscription receive Starter; historical cancelled rows are preserved.
insert into public.platform_subscriptions(organization_id,plan_id,status,assignment_type)
select o.id,p.id,'active','standard'
from public.organizations o
cross join public.platform_plans p
where p.code='starter'
  and not exists (
    select 1 from public.platform_subscriptions s
    where s.organization_id=o.id
      and s.status in ('active','trialing','past_due')
      and (s.assignment_type not in ('trial','promotion') or s.entitlement_expires_at is null or s.entitlement_expires_at>now())
  );

create function public.assign_starter_to_new_merchant() returns trigger
language plpgsql security definer set search_path = '' as $$
declare starter_id uuid;
begin
  select id into starter_id from public.platform_plans where code='starter' and active;
  if starter_id is null then raise exception 'Free Starter plan is unavailable'; end if;
  insert into public.platform_subscriptions(organization_id,plan_id,status,assignment_type)
  values(new.organization_id,starter_id,'active','standard')
  on conflict do nothing;
  return new;
end;
$$;
revoke all on function public.assign_starter_to_new_merchant() from public,anon,authenticated;
create trigger initial_merchant_onboarding_assigns_starter
 after insert on public.initial_merchant_onboardings
 for each row execute function public.assign_starter_to_new_merchant();

-- The current plan is read-only to merchants. This RPC returns only the caller's
-- organization and actual usage; unavailable commerce metrics remain null.
create function public.merchant_plan_summary() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  caller uuid:=auth.uid(); org_id uuid; plan_row record; ent jsonb;
  organization_count bigint; store_count bigint; product_count bigint; member_count bigint; staff_count bigint;
begin
  if caller is null or not public.platform_user_is_active()
    or not exists(select 1 from auth.users u where u.id=caller and u.email_confirmed_at is not null) then
    raise exception 'A verified active account is required';
  end if;
  select i.organization_id into org_id from public.initial_merchant_onboardings i where i.user_id=caller;
  select count(*) into organization_count from public.initial_merchant_onboardings i where i.user_id=caller;
  if organization_count<>1 or org_id is null or not exists (
    select 1 from public.organization_members m where m.organization_id=org_id and m.user_id=caller
  ) then raise exception 'Merchant organization required'; end if;

  select p.id,p.code,p.name,p.description,p.currency,p.monthly_price_minor,p.annual_price_minor,
    p.entitlements,s.status,s.assignment_type,s.entitlement_expires_at,s.assignment_reason
    into plan_row
  from public.platform_subscriptions s join public.platform_plans p on p.id=s.plan_id
  where s.organization_id=org_id and s.status in ('active','trialing','past_due')
    and (s.assignment_type not in ('trial','promotion') or s.entitlement_expires_at is null or s.entitlement_expires_at>now())
  order by s.started_at desc,s.created_at desc limit 1;
  if plan_row.id is null then
    select p.id,p.code,p.name,p.description,p.currency,p.monthly_price_minor,p.annual_price_minor,
      p.entitlements,'active'::text as status,'standard'::text as assignment_type,
      null::timestamptz as entitlement_expires_at,null::text as assignment_reason
      into plan_row from public.platform_plans p where p.code='starter' and p.active;
  end if;
  if plan_row.id is null then raise exception 'No active plan is configured for this organization'; end if;
  ent:=plan_row.entitlements;
  select count(*) into store_count from public.stores s where s.organization_id=org_id;
  select count(*) into product_count from public.merchant_products p where p.organization_id=org_id;
  select count(*),count(*) filter(where m.role<>'owner') into member_count,staff_count
    from public.organization_members m where m.organization_id=org_id;
  return jsonb_build_object(
    'organization_id',org_id,
    'plan',jsonb_build_object('id',plan_row.id,'code',plan_row.code,'name',plan_row.name,'description',plan_row.description,
      'currency',plan_row.currency,'monthly_price_minor',plan_row.monthly_price_minor,'annual_price_minor',plan_row.annual_price_minor),
    'subscription',jsonb_build_object('status',plan_row.status,'assignment_type',plan_row.assignment_type,
      'entitlement_expires_at',plan_row.entitlement_expires_at,'assignment_reason',plan_row.assignment_reason,
      'billing_provider','not_configured'),
    'limits',coalesce(ent->'limits','{}'::jsonb),
    'features',coalesce(ent->'features','{}'::jsonb),
    'usage',jsonb_build_object('organizations',organization_count,'stores',store_count,'products',product_count,
      'members',member_count,'staff',staff_count,'storage_mb',null,'monthly_orders',null),
    'metering',jsonb_build_object('storage','not_metered','orders','not_implemented')
  );
end;
$$;
revoke all on function public.merchant_plan_summary() from public,anon;
grant execute on function public.merchant_plan_summary() to authenticated;

-- Public catalog is read-only. It exposes active plans but never subscriptions,
-- organization data, assignment notes, provider identifiers or private admin data.
create function public.platform_public_plans() returns setof jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('code',p.code,'name',p.name,'description',p.description,'currency',p.currency,
    'monthly_price_minor',p.monthly_price_minor,'annual_price_minor',p.annual_price_minor,
    'entitlements',p.entitlements)
  from public.platform_plans p where p.active and p.monthly_price_minor=0 and p.annual_price_minor=0
  order by p.monthly_price_minor,p.name
$$;
revoke all on function public.platform_public_plans() from public;
grant execute on function public.platform_public_plans() to anon,authenticated;

-- Enforce the configured store cap in PostgreSQL for every insert path. Locking
-- the organization serializes concurrent store creation. Existing stores and edits
-- are never removed or blocked if a later plan assignment lowers the limit.
create function public.enforce_organization_store_limit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare plan_entitlements jsonb; plan_code text; store_limit integer; store_usage bigint;
begin
  if tg_op='UPDATE' and new.organization_id=old.organization_id then return new; end if;
  perform 1 from public.organizations o where o.id=new.organization_id for update;
  if not found then raise exception 'Organization not found'; end if;
  select p.entitlements,p.code into plan_entitlements,plan_code
  from public.platform_subscriptions s join public.platform_plans p on p.id=s.plan_id
  where s.organization_id=new.organization_id and s.status in ('active','trialing','past_due')
    and (s.assignment_type not in ('trial','promotion') or s.entitlement_expires_at is null or s.entitlement_expires_at>now())
  order by s.started_at desc,s.created_at desc limit 1;
  if plan_entitlements is null then
    select p.entitlements,p.code into plan_entitlements,plan_code from public.platform_plans p where p.code='starter' and p.active;
  end if;
  store_limit:=coalesce(nullif(plan_entitlements #>> '{limits,stores}','')::integer,
    nullif(plan_entitlements->>'stores','')::integer);
  if store_limit is null or store_limit<1 then raise exception 'Plan store limit is not configured'; end if;
  if tg_op='INSERT' then
    select count(*) into store_usage from public.stores s where s.organization_id=new.organization_id;
  else
    select count(*) into store_usage from public.stores s where s.organization_id=new.organization_id and s.id<>old.id;
  end if;
  if store_usage>=store_limit then
    raise exception using errcode='P0001',message='Plan store limit reached',detail=format('plan=%s;limit=%s;usage=%s',plan_code,store_limit,store_usage);
  end if;
  return new;
end;
$$;
revoke all on function public.enforce_organization_store_limit() from public,anon,authenticated;
create trigger stores_enforce_plan_limit
before insert or update of organization_id on public.stores
for each row execute function public.enforce_organization_store_limit();

-- Super-admin-only assignment workflow. No provider is contacted and no paid
-- standard assignment is allowed until billing is configured. Lowering a limit
-- never deletes or disables existing resources.
create function public.platform_assign_organization_plan(
  p_organization_id uuid,p_plan_id uuid,p_assignment_type text,p_reason text default null,p_entitlement_expires_at timestamptz default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare caller uuid:=auth.uid(); target_plan record; previous_plan_id uuid; new_subscription_id uuid; next_status text;
begin
  perform public.platform_require_super_admin();
  if p_assignment_type is null or p_assignment_type not in ('standard','promotion','trial') then raise exception 'Invalid plan assignment type'; end if;
  if p_assignment_type in ('promotion','trial') and char_length(trim(coalesce(p_reason,''))) not between 5 and 500 then
    raise exception 'Promotional and trial assignments require an audit reason';
  end if;
  if p_assignment_type='trial' and (p_entitlement_expires_at is null or p_entitlement_expires_at<=now()) then
    raise exception 'A future expiry is required for a trial';
  end if;
  if p_assignment_type='promotion' and p_entitlement_expires_at is not null and p_entitlement_expires_at<=now() then
    raise exception 'Promotional entitlement expiry must be in the future';
  end if;
  if p_assignment_type='standard' and p_entitlement_expires_at is not null then raise exception 'Standard plans cannot have an entitlement expiry'; end if;
  perform 1 from public.organizations o where o.id=p_organization_id for update;
  if not found then raise exception 'Organization not found'; end if;
  select p.id,p.code,p.name,p.monthly_price_minor,p.annual_price_minor into target_plan
    from public.platform_plans p where p.id=p_plan_id and p.active;
  if target_plan.id is null then raise exception 'An active plan is required'; end if;
  if p_assignment_type='standard' and (target_plan.monthly_price_minor<>0 or target_plan.annual_price_minor<>0) then
    raise exception 'Paid plan assignment requires a configured billing provider or an explicit promotion/trial';
  end if;
  select plan_id into previous_plan_id from public.platform_subscriptions
    where organization_id=p_organization_id and status in ('active','trialing','past_due')
    order by started_at desc,created_at desc limit 1;
  update public.platform_subscriptions set status='cancelled',cancelled_at=now(),updated_at=now()
    where organization_id=p_organization_id and status in ('active','trialing','past_due');
  next_status:=case when p_assignment_type='trial' then 'trialing' else 'active' end;
  insert into public.platform_subscriptions(organization_id,plan_id,status,billing_provider,external_subscription_id,
    started_at,assignment_type,assigned_by,assignment_reason,entitlement_expires_at)
  values(p_organization_id,p_plan_id,next_status,null,null,now(),p_assignment_type,caller,
    nullif(trim(coalesce(p_reason,'')),''),p_entitlement_expires_at)
  returning id into new_subscription_id;
  insert into public.platform_audit_logs(actor_user_id,action,target_type,target_id,metadata)
  values(caller,'plan.assigned','organization',p_organization_id::text,
    jsonb_build_object('from_plan_id',previous_plan_id,'to_plan_id',p_plan_id,'plan_code',target_plan.code,
      'assignment_type',p_assignment_type,'reason',nullif(trim(coalesce(p_reason,'')),''),
      'entitlement_expires_at',p_entitlement_expires_at));
  return new_subscription_id;
end;
$$;
revoke all on function public.platform_assign_organization_plan(uuid,uuid,text,text,timestamptz) from public,anon;
grant execute on function public.platform_assign_organization_plan(uuid,uuid,text,text,timestamptz) to authenticated;

create or replace function public.platform_list_subscriptions() returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.platform_require_admin();
  return query select jsonb_build_object('id',s.id,'organization_id',s.organization_id,'organization_name',o.name,'plan_id',p.id,'plan_name',p.name,
    'status',s.status,'assignment_type',s.assignment_type,'assignment_reason',s.assignment_reason,
    'entitlement_expires_at',s.entitlement_expires_at,'billing_provider',s.billing_provider,
    'external_subscription_id',s.external_subscription_id,'started_at',s.started_at,
    'current_period_ends_at',s.current_period_ends_at,'cancelled_at',s.cancelled_at)
  from public.platform_subscriptions s join public.organizations o on o.id=s.organization_id join public.platform_plans p on p.id=s.plan_id
  order by s.created_at desc limit 200;
end;
$$;
revoke all on function public.platform_list_subscriptions() from public,anon;
grant execute on function public.platform_list_subscriptions() to authenticated;

create function public.platform_list_plan_assignments() returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.platform_require_admin();
  return query
  select jsonb_build_object('organization_id',o.id,'organization_name',o.name,'plan_id',p.id,'plan_code',p.code,
    'plan_name',p.name,'subscription_id',s.id,'subscription_status',coalesce(s.status,'active'),
    'assignment_type',coalesce(s.assignment_type,'standard'),'assignment_reason',s.assignment_reason,
    'entitlement_expires_at',s.entitlement_expires_at,'billing_provider',s.billing_provider,
    'limits',coalesce(p.entitlements->'limits','{}'::jsonb),
    'usage',jsonb_build_object('stores',(select count(*) from public.stores x where x.organization_id=o.id),
      'products',(select count(*) from public.merchant_products x where x.organization_id=o.id),
      'members',(select count(*) from public.organization_members x where x.organization_id=o.id),
      'staff',(select count(*) from public.organization_members x where x.organization_id=o.id and x.role<>'owner'),
      'storage_mb',null,'monthly_orders',null))
  from public.organizations o
  left join lateral (
    select current_s.* from public.platform_subscriptions current_s
    where current_s.organization_id=o.id and current_s.status in ('active','trialing','past_due')
      and (current_s.assignment_type not in ('trial','promotion') or current_s.entitlement_expires_at is null or current_s.entitlement_expires_at>now())
    order by current_s.started_at desc,current_s.created_at desc limit 1
  ) s on true
  join public.platform_plans p on p.id=coalesce(s.plan_id,(select starter.id from public.platform_plans starter where starter.code='starter'))
  order by o.created_at desc limit 200;
end;
$$;
revoke all on function public.platform_list_plan_assignments() from public,anon;
grant execute on function public.platform_list_plan_assignments() to authenticated;
