-- Enterprise quote requests. Additive: no payment collection, no plan or subscription state changes.
-- Acceptance records the negotiated reference only; payment for accepted quotes is out of scope.

create table public.enterprise_quote_requests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete restrict,
  requested_by uuid not null references auth.users(id) on delete restrict,
  contact_name text not null check(char_length(trim(contact_name)) between 2 and 120),
  contact_email text not null check(char_length(contact_email) between 5 and 254 and contact_email ~ '^[^@\s]+@[^@\s]+$'),
  expected_monthly_orders integer not null check(expected_monthly_orders between 1 and 100000000),
  requirements text not null check(char_length(trim(requirements)) between 10 and 2000),
  status text not null default 'requested' check(status in ('requested','quoted','accepted','declined')),
  quoted_amount_minor bigint check(quoted_amount_minor is null or quoted_amount_minor>0),
  quoted_currency text check(quoted_currency is null or quoted_currency='USD'),
  quoted_period text check(quoted_period is null or quoted_period in ('month','year')),
  quote_terms text check(quote_terms is null or char_length(quote_terms) between 5 and 2000),
  quote_reference text check(quote_reference is null or char_length(quote_reference) between 3 and 120),
  quoted_by uuid references auth.users(id) on delete restrict,
  quoted_at timestamptz,
  responded_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check((status='requested' and quoted_amount_minor is null) or (status<>'requested' and quoted_amount_minor is not null
    and quoted_period is not null and quote_terms is not null and quote_reference is not null and quoted_by is not null and quoted_at is not null))
);
create unique index enterprise_quote_requests_one_open_uidx on public.enterprise_quote_requests(organization_id) where status in ('requested','quoted');
create unique index enterprise_quote_requests_reference_uidx on public.enterprise_quote_requests(quote_reference) where quote_reference is not null;
create index enterprise_quote_requests_org_idx on public.enterprise_quote_requests(organization_id,created_at desc);
alter table public.enterprise_quote_requests enable row level security;
revoke all on public.enterprise_quote_requests from public,anon,authenticated;

create function public.merchant_request_enterprise_quote(p_contact_name text,p_contact_email text,p_expected_monthly_orders integer,p_requirements text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare caller uuid:=auth.uid(); org_id uuid; new_id uuid;
begin
  select organization_id into org_id from public.initial_merchant_onboardings where user_id=caller;
  if caller is null or not public.platform_user_is_active() or not exists(select 1 from auth.users where id=caller and email_confirmed_at is not null)
    or org_id is null or not exists(select 1 from public.organization_members where organization_id=org_id and user_id=caller and role in ('owner','admin')) then raise exception 'Verified active organization billing owner required'; end if;
  if not exists(select 1 from public.platform_plans where code='enterprise' and active and quote_only) then raise exception 'Enterprise quotes are not available'; end if;
  if exists(select 1 from public.enterprise_quote_requests where organization_id=org_id and status in ('requested','quoted')) then raise exception 'An open Enterprise quote already exists'; end if;
  insert into public.enterprise_quote_requests(organization_id,requested_by,contact_name,contact_email,expected_monthly_orders,requirements)
   values(org_id,caller,trim(p_contact_name),trim(p_contact_email),p_expected_monthly_orders,trim(p_requirements)) returning id into new_id;
  insert into public.platform_audit_logs(actor_user_id,action,target_type,target_id,metadata)
   values(caller,'subscription.enterprise_quote_requested','organization',org_id::text,jsonb_build_object('request_id',new_id));
  return new_id;
end;
$$;
revoke all on function public.merchant_request_enterprise_quote(text,text,integer,text) from public,anon;
grant execute on function public.merchant_request_enterprise_quote(text,text,integer,text) to authenticated;

create function public.merchant_list_enterprise_quotes() returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
declare caller uuid:=auth.uid(); org_id uuid;
begin
  select organization_id into org_id from public.initial_merchant_onboardings where user_id=caller;
  if caller is null or not public.platform_user_is_active() or not exists(select 1 from auth.users where id=caller and email_confirmed_at is not null)
    or org_id is null or not exists(select 1 from public.organization_members where organization_id=org_id and user_id=caller) then raise exception 'Verified active merchant organization required'; end if;
  return query select jsonb_build_object('id',q.id,'status',q.status,'expected_monthly_orders',q.expected_monthly_orders,'requirements',q.requirements,
    'quoted_amount_minor',q.quoted_amount_minor,'quoted_currency',q.quoted_currency,'quoted_period',q.quoted_period,'quote_terms',q.quote_terms,
    'quote_reference',q.quote_reference,'quoted_at',q.quoted_at,'responded_at',q.responded_at,'created_at',q.created_at)
   from public.enterprise_quote_requests q where q.organization_id=org_id order by q.created_at desc limit 20;
end;
$$;
revoke all on function public.merchant_list_enterprise_quotes() from public,anon;
grant execute on function public.merchant_list_enterprise_quotes() to authenticated;

create function public.merchant_respond_enterprise_quote(p_request_id uuid,p_accept boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare caller uuid:=auth.uid(); org_id uuid; q public.enterprise_quote_requests%rowtype;
begin
  select organization_id into org_id from public.initial_merchant_onboardings where user_id=caller;
  if caller is null or not public.platform_user_is_active() or not exists(select 1 from auth.users where id=caller and email_confirmed_at is not null)
    or org_id is null or not exists(select 1 from public.organization_members where organization_id=org_id and user_id=caller and role in ('owner','admin')) then raise exception 'Verified active organization billing owner required'; end if;
  select * into q from public.enterprise_quote_requests where id=p_request_id and organization_id=org_id for update;
  if not found or q.status<>'quoted' then raise exception 'Quote is not awaiting a response'; end if;
  update public.enterprise_quote_requests set status=case when p_accept then 'accepted' else 'declined' end,responded_at=now(),updated_at=now() where id=q.id;
  if p_accept then
    update public.platform_subscriptions set quote_reference=q.quote_reference,updated_at=now()
     where id=(select s.id from public.platform_subscriptions s where s.organization_id=org_id order by s.started_at desc,s.created_at desc limit 1);
  end if;
  insert into public.platform_audit_logs(actor_user_id,action,target_type,target_id,metadata)
   values(caller,case when p_accept then 'subscription.enterprise_quote_accepted' else 'subscription.enterprise_quote_declined' end,'organization',org_id::text,
    jsonb_build_object('request_id',q.id,'quote_reference',q.quote_reference));
end;
$$;
revoke all on function public.merchant_respond_enterprise_quote(uuid,boolean) from public,anon;
grant execute on function public.merchant_respond_enterprise_quote(uuid,boolean) to authenticated;

create function public.platform_list_enterprise_quotes() returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.platform_require_super_admin();
  return query select jsonb_build_object('id',q.id,'organization_id',q.organization_id,'organization_name',o.name,'contact_name',q.contact_name,'contact_email',q.contact_email,
    'expected_monthly_orders',q.expected_monthly_orders,'requirements',q.requirements,'status',q.status,'quoted_amount_minor',q.quoted_amount_minor,
    'quoted_period',q.quoted_period,'quote_terms',q.quote_terms,'quote_reference',q.quote_reference,'quoted_at',q.quoted_at,'responded_at',q.responded_at,'created_at',q.created_at)
   from public.enterprise_quote_requests q join public.organizations o on o.id=q.organization_id order by q.created_at desc limit 200;
end;
$$;
revoke all on function public.platform_list_enterprise_quotes() from public,anon;
grant execute on function public.platform_list_enterprise_quotes() to authenticated;

create function public.platform_set_enterprise_quote(p_request_id uuid,p_amount_minor bigint,p_period text,p_terms text,p_reference text) returns void
language plpgsql security definer set search_path = '' as $$
declare caller uuid:=auth.uid(); q public.enterprise_quote_requests%rowtype;
begin
  perform public.platform_require_super_admin();
  if p_amount_minor is null or p_amount_minor<=0 or p_period not in ('month','year') or char_length(trim(coalesce(p_terms,''))) not between 5 and 2000
    or char_length(trim(coalesce(p_reference,''))) not between 3 and 120 then raise exception 'Valid quote amount, period, terms and reference are required'; end if;
  select * into q from public.enterprise_quote_requests where id=p_request_id for update;
  if not found or q.status not in ('requested','quoted') then raise exception 'Quote request cannot be changed'; end if;
  update public.enterprise_quote_requests set status='quoted',quoted_amount_minor=p_amount_minor,quoted_currency='USD',quoted_period=p_period,
    quote_terms=trim(p_terms),quote_reference=trim(p_reference),quoted_by=caller,quoted_at=now(),updated_at=now() where id=q.id;
  insert into public.platform_audit_logs(actor_user_id,action,target_type,target_id,metadata)
   values(caller,'subscription.enterprise_quote_issued','organization',q.organization_id::text,jsonb_build_object('request_id',q.id,'quote_reference',trim(p_reference),'amount_minor',p_amount_minor,'period',p_period));
end;
$$;
revoke all on function public.platform_set_enterprise_quote(uuid,bigint,text,text,text) from public,anon;
grant execute on function public.platform_set_enterprise_quote(uuid,bigint,text,text,text) to authenticated;
