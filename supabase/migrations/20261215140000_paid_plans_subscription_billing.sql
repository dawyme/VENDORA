-- Additive paid-plan catalog and subscription billing foundation.
-- No customer-store payment tables or production payment settings are modified.

alter table public.platform_plans
  add column if not exists monthly_price_label text,
  add column if not exists annual_price_label text,
  add column if not exists quote_only boolean not null default false,
  add column if not exists limits_configurable boolean not null default false;

alter table public.platform_subscriptions
  add column if not exists billing_period text,
  add column if not exists billing_currency text,
  add column if not exists billing_amount_minor bigint,
  add column if not exists cancel_at_period_end boolean not null default false,
  add column if not exists grace_period_ends_at timestamptz,
  add column if not exists provider_customer_id text,
  add column if not exists quote_reference text,
  add column if not exists pending_plan_id uuid references public.platform_plans(id) on delete restrict,
  add column if not exists pending_billing_period text,
  add column if not exists pending_billing_amount_minor bigint,
  add column if not exists pending_provider_plan_id text;

alter table public.platform_subscriptions
  add constraint platform_subscriptions_billing_period_check
    check (billing_period is null or billing_period in ('month','year')),
  add constraint platform_subscriptions_billing_currency_check
    check (billing_currency is null or billing_currency ~ '^[A-Z]{3}$'),
  add constraint platform_subscriptions_billing_amount_check
    check (billing_amount_minor is null or billing_amount_minor >= 0),
  add constraint platform_subscriptions_quote_reference_check
    check (quote_reference is null or char_length(quote_reference) <= 120),
  add constraint platform_subscriptions_pending_period_check
    check (pending_billing_period is null or pending_billing_period in ('month','year')),
  add constraint platform_subscriptions_pending_amount_check
    check (pending_billing_amount_minor is null or pending_billing_amount_minor>0),
  add constraint platform_subscriptions_pending_plan_complete_check
    check ((pending_plan_id is null and pending_billing_period is null and pending_billing_amount_minor is null and pending_provider_plan_id is null)
      or (pending_plan_id is not null and pending_billing_period is not null and pending_billing_amount_minor is not null and pending_provider_plan_id is not null));

-- Existing Growth was a zero-price placeholder. Reuse its plan row only when no
-- subscription history points to it; otherwise leave it untouched as a legacy
-- row and create the canonical Professional plan below.
do $$
declare growth_id uuid;
begin
  select id into growth_id from public.platform_plans where code='growth';
  if growth_id is not null and not exists(select 1 from public.platform_subscriptions where plan_id=growth_id)
    and not exists(select 1 from public.platform_plans where code='professional') then
    update public.platform_plans set code='professional',name='Professional',updated_at=now() where id=growth_id;
  end if;
end;
$$;

-- The three reserved rows are known inactive zero-price placeholders from the
-- Free Starter migration. Update only those placeholders; if an installation
-- already has a customized paid tier, retain that configuration for review.
update public.platform_plans p set
  name='Business', description='For growing teams that need room to scale.', currency='USD',
  monthly_price_minor=1900, annual_price_minor=19000,
  monthly_price_label='$19', annual_price_label='$190', quote_only=false, limits_configurable=false,
  entitlements='{"limits":{"organizations":1,"stores":3,"products":500,"staff":5,"storage_mb":5120,"monthly_orders":5000},"features":{"storefront":"available","store_customization":"available","vendora_subdomain":"available","merchant_dashboard":"available","product_management":"available","inventory_management":"available","orders":"available","customers":"available","standard_checkout":"available","sales_analytics":"available","custom_domains":"planned","priority_support":"planned"}}'::jsonb,
  active=true, updated_at=now()
where p.code='business' and p.active=false and p.monthly_price_minor=0 and p.annual_price_minor=0
  and not exists(select 1 from public.platform_subscriptions s where s.plan_id=p.id);

update public.platform_plans p set
  name='Enterprise', description='For high-volume commerce with negotiated service and limits.', currency='USD',
  monthly_price_minor=14900, annual_price_minor=149000,
  monthly_price_label='From $149', annual_price_label='From $1,490', quote_only=true, limits_configurable=true,
  entitlements='{"limits":{"organizations":1,"stores":100,"products":100000,"staff":100,"storage_mb":100000,"monthly_orders":100000},"features":{"storefront":"available","store_customization":"available","vendora_subdomain":"available","merchant_dashboard":"available","product_management":"available","inventory_management":"available","orders":"available","customers":"available","standard_checkout":"available","sales_analytics":"available","custom_domains":"planned","priority_support":"planned","negotiated_terms":"available"}}'::jsonb,
  active=true, updated_at=now()
where p.code='enterprise' and p.active=false and p.monthly_price_minor=0 and p.annual_price_minor=0
  and not exists(select 1 from public.platform_subscriptions s where s.plan_id=p.id);

-- If the legacy Growth row was preserved for history, or a canonical tier was
-- already independently configured, insert the missing canonical catalog row.
insert into public.platform_plans(code,name,description,currency,monthly_price_minor,annual_price_minor,
  monthly_price_label,annual_price_label,quote_only,limits_configurable,entitlements,active)
select 'professional','Professional','For established commerce operations.','USD',4900,49000,'$49','$490',false,false,
  '{"limits":{"organizations":1,"stores":10,"products":5000,"staff":15,"storage_mb":51200,"monthly_orders":50000},"features":{"storefront":"available","store_customization":"available","vendora_subdomain":"available","merchant_dashboard":"available","product_management":"available","inventory_management":"available","orders":"available","customers":"available","standard_checkout":"available","sales_analytics":"available","custom_domains":"planned","priority_support":"planned"}}'::jsonb,true
where not exists(select 1 from public.platform_plans where code='professional');
insert into public.platform_plans(code,name,description,currency,monthly_price_minor,annual_price_minor,
  monthly_price_label,annual_price_label,quote_only,limits_configurable,entitlements,active)
select 'business','Business','For growing teams that need room to scale.','USD',1900,19000,'$19','$190',false,false,
  '{"limits":{"organizations":1,"stores":3,"products":500,"staff":5,"storage_mb":5120,"monthly_orders":5000},"features":{"storefront":"available","store_customization":"available","vendora_subdomain":"available","merchant_dashboard":"available","product_management":"available","inventory_management":"available","orders":"available","customers":"available","standard_checkout":"available","sales_analytics":"available","custom_domains":"planned","priority_support":"planned"}}'::jsonb,true
where not exists(select 1 from public.platform_plans where code='business');
insert into public.platform_plans(code,name,description,currency,monthly_price_minor,annual_price_minor,
  monthly_price_label,annual_price_label,quote_only,limits_configurable,entitlements,active)
select 'enterprise','Enterprise','For high-volume commerce with negotiated service and limits.','USD',14900,149000,'From $149','From $1,490',true,true,
  '{"limits":{"organizations":1,"stores":100,"products":100000,"staff":100,"storage_mb":100000,"monthly_orders":100000},"features":{"storefront":"available","store_customization":"available","vendora_subdomain":"available","merchant_dashboard":"available","product_management":"available","inventory_management":"available","orders":"available","customers":"available","standard_checkout":"available","sales_analytics":"available","custom_domains":"planned","priority_support":"planned","negotiated_terms":"available"}}'::jsonb,true
where not exists(select 1 from public.platform_plans where code='enterprise');

-- Starter stays permanently free; add only entitlement defaults, never replace
-- its already-live feature flags.
update public.platform_plans set
  monthly_price_label='Free', annual_price_label='Free', quote_only=false, limits_configurable=false,
  entitlements=jsonb_set(
    jsonb_set(
      jsonb_set(
        jsonb_set(
          jsonb_set(
            jsonb_set(coalesce(entitlements,'{}'::jsonb),'{limits}',
              jsonb_build_object('organizations',1,'stores',1,'products',50,'staff',2,'storage_mb',512,'monthly_orders',100),true),
            '{features,product_management}','"available"'::jsonb,true),
          '{features,inventory_management}','"available"'::jsonb,true),
        '{features,orders}','"available"'::jsonb,true),
      '{features,customers}','"available"'::jsonb,true),
    '{features,standard_checkout}','"available"'::jsonb,true),
  updated_at=now()
where code='starter' and monthly_price_minor=0 and annual_price_minor=0;

-- For exact catalogs installed from the previous migration, fill in approved
-- prices/labels without touching any plan row that already has non-placeholder
-- configuration. Existing subscriptions retain their records and are never
-- switched or cancelled by this migration.
update public.platform_plans set monthly_price_label='$49',annual_price_label='$490',quote_only=false,limits_configurable=false,
  name='Professional',description='For established commerce operations.',currency='USD',monthly_price_minor=4900,annual_price_minor=49000,
  entitlements='{"limits":{"organizations":1,"stores":10,"products":5000,"staff":15,"storage_mb":51200,"monthly_orders":50000},"features":{"storefront":"available","store_customization":"available","vendora_subdomain":"available","merchant_dashboard":"available","product_management":"available","inventory_management":"available","orders":"available","customers":"available","standard_checkout":"available","sales_analytics":"available","custom_domains":"planned","priority_support":"planned"}}'::jsonb,
  active=true,updated_at=now()
where code='professional' and (monthly_price_minor=0 or annual_price_minor=0)
  and not exists(select 1 from public.platform_subscriptions s where s.plan_id=platform_plans.id);

do $$
begin
  if exists(select 1 from (values
    ('starter',0::bigint,0::bigint,false,false),
    ('business',1900::bigint,19000::bigint,false,false),
    ('professional',4900::bigint,49000::bigint,false,false),
    ('enterprise',14900::bigint,149000::bigint,true,true)
  ) expected(code,monthly_minor,annual_minor,quote_only,limits_configurable)
  left join public.platform_plans actual using(code)
  where actual.id is null or not actual.active or actual.monthly_price_minor<>expected.monthly_minor
    or actual.annual_price_minor<>expected.annual_minor or actual.quote_only<>expected.quote_only
    or actual.limits_configurable<>expected.limits_configurable)
  then raise exception 'Canonical paid plan catalog requires reviewed reconciliation; no subscription rows were changed'; end if;
end;
$$;

-- Provider recurring eligibility is deliberately separate from the checkout
-- provider directory. A one-time PSP/wallet cannot be marked recurring by inference.
create table public.platform_subscription_provider_status (
  provider_code text primary key check(provider_code ~ '^[a-z][a-z0-9_.-]{1,59}$'),
  display_name text not null check(char_length(display_name) between 2 and 100),
  status text not null check(status in ('live_and_verified','sandbox_tested','awaiting_credentials','awaiting_provider_approval','partnership_required','under_development','unsupported')),
  recurring_supported boolean not null default false,
  countries text[] not null default '{}',
  currencies text[] not null default '{}',
  evidence_url text,
  notes text not null default '' check(char_length(notes)<=1000),
  updated_at timestamptz not null default now()
);
alter table public.platform_subscription_provider_status enable row level security;
revoke all on public.platform_subscription_provider_status from public,anon,authenticated;
insert into public.platform_subscription_provider_status(provider_code,display_name,status,recurring_supported,countries,currencies,evidence_url,notes) values
 ('paypal','PayPal Subscriptions','awaiting_credentials',true,array['TT','JM','BB','GY'],array['USD'], 'https://developer.paypal.com/docs/subscriptions/', 'Official Subscriptions API and webhook lifecycle documented. Trinidad and Tobago is listed for REST APIs; account eligibility, receiving and withdrawal methods are account-specific. Needs platform sandbox credentials, approved business account, webhook ID and country-specific account review.'),
 ('stripe','Stripe Billing','unsupported',true,array[]::text[],array['USD'], 'https://docs.stripe.com/api/checkout/sessions', 'Stripe Billing supports recurring Checkout, but Stripe does not list Trinidad and Tobago as a directly supported merchant country. Optional only for eligible merchants operating through a supported Stripe country; no platform account or credential is configured.'),
 ('wipay','WiPay','under_development',false,array['TT','JM','BB','GY'],array['TTD','USD','JMD','BBD'], 'https://docs.wipayfinancial.com/payments-api', 'Published Payments API documents hosted one-time payment requests and signed responses; no merchant subscription API or tokenized recurring contract was found. Keep one-time payments separate.'),
 ('powertranz','Powertranz / First Atlantic Commerce','awaiting_provider_approval',true,array['TT','JM','BB','GY'],array['TTD','USD'], 'https://www.firstcitizensgroup.com/tt/e-commerce/', 'Recurring capability is referenced by regional acquiring partners, but no public subscription API contract or sandbox credentials were available. Requires acquiring bank and gateway approval, official integration specification and test MID.'),
 ('republic_epay','Republic ePay','awaiting_provider_approval',true,array['TT'],array['TTD','USD'], 'https://www.rfhl.com/trinidad-and-tobago/en/bank/business/payment-solutions/epay', 'Republic Bank advertises recurring billing and tokenisation; API integration, merchant approval, recurring terms and sandbox credentials must be obtained directly from Merchant Services.'),
 ('first_citizens','First Citizens e-Commerce','awaiting_provider_approval',false,array['TT'],array['TTD','USD'], 'https://www.firstcitizensgroup.com/tt/e-commerce/', 'Official product page confirms hosted e-commerce gateway, not recurring subscription API support. Obtain current gateway/acquirer documentation before implementation.'),
 ('paywise','PayWise','unsupported',false,array['TT'],array['TTD'], 'https://docs.paywise.co/api-reference', 'Public API documents bill payment transactions, not merchant-initiated recurring subscription collection.'),
 ('pesh','PESH','partnership_required',false,array['TT'],array['TTD'], 'https://www.peshmoney.com/', 'Wallet/EMI status is not evidence of a recurring merchant collection API. Needs a formal merchant partnership and technical documentation.'),
 ('endcash','Endcash','unsupported',false,array['TT'],array['TTD'], 'https://business.endcash.com/home/faq', 'Business wallet/QR and card tokenization through a third-party gateway are not a documented platform subscription API.'),
 ('republic_bank','Republic Bank merchant services','partnership_required',false,array['TT'],array['TTD','USD'], 'https://www.rfhl.com/trinidad-and-tobago/en/bank/business/payment-solutions/epay', 'Requires bank merchant agreement and documented recurring API; QR wallet acceptance alone is not recurring billing.')
on conflict(provider_code) do nothing;

create table public.subscription_provider_plans (
  provider_code text not null references public.platform_subscription_provider_status(provider_code) on delete restrict,
  plan_id uuid not null references public.platform_plans(id) on delete restrict,
  billing_period text not null check(billing_period in ('month','year')),
  external_plan_id text not null check(char_length(external_plan_id) between 1 and 255),
  status text not null default 'active' check(status in ('active','inactive')),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key(provider_code,plan_id,billing_period),
  unique(provider_code,external_plan_id)
);
alter table public.subscription_provider_plans enable row level security;
revoke all on public.subscription_provider_plans from public,anon,authenticated;

create table public.billing_checkout_intents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete restrict,
  subscription_id uuid not null references public.platform_subscriptions(id) on delete restrict,
  plan_id uuid not null references public.platform_plans(id) on delete restrict,
  provider_code text not null references public.platform_subscription_provider_status(provider_code) on delete restrict,
  billing_period text not null check(billing_period in ('month','year')),
  amount_minor bigint not null check(amount_minor>0),
  currency text not null check(currency ~ '^[A-Z]{3}$'),
  idempotency_key text not null check(char_length(idempotency_key) between 8 and 160),
  provider_plan_id text not null,
  provider_subscription_id text,
  approval_url text,
  status text not null default 'created' check(status in ('created','redirect_ready','approved','failed','expired')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(organization_id,idempotency_key),
  unique(provider_code,provider_subscription_id)
);
create index billing_checkout_intents_org_idx on public.billing_checkout_intents(organization_id,created_at desc);
alter table public.billing_checkout_intents enable row level security;
revoke all on public.billing_checkout_intents from public,anon,authenticated;

create table public.subscription_change_requests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete restrict,
  subscription_id uuid not null references public.platform_subscriptions(id) on delete restrict,
  from_plan_id uuid not null references public.platform_plans(id) on delete restrict,
  to_plan_id uuid not null references public.platform_plans(id) on delete restrict,
  billing_period text not null check(billing_period in ('month','year')),
  amount_minor bigint not null check(amount_minor>0),
  currency text not null check(currency='USD'),
  provider_code text not null references public.platform_subscription_provider_status(provider_code) on delete restrict,
  external_subscription_id text not null,
  external_plan_id text not null,
  idempotency_key text not null check(char_length(idempotency_key) between 8 and 160),
  approval_url text,
  status text not null default 'created' check(status in ('created','approval_ready','approved','applied','failed','cancelled')),
  requested_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(organization_id,idempotency_key)
);
create index subscription_change_requests_org_idx on public.subscription_change_requests(organization_id,created_at desc);
alter table public.subscription_change_requests enable row level security;
revoke all on public.subscription_change_requests from public,anon,authenticated;

create table public.billing_webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider_code text not null references public.platform_subscription_provider_status(provider_code) on delete restrict,
  provider_event_id text not null check(char_length(provider_event_id) between 1 and 255),
  event_type text not null check(char_length(event_type) between 1 and 120),
  payload_hash text not null check(payload_hash ~ '^[0-9a-f]{64}$'),
  processed boolean not null default false,
  outcome text not null default 'received' check(outcome in ('received','applied','duplicate','rejected','ignored')),
  created_at timestamptz not null default now(),
  processed_at timestamptz,
  unique(provider_code,provider_event_id)
);
alter table public.billing_webhook_events enable row level security;
revoke all on public.billing_webhook_events from public,anon,authenticated;

create table public.billing_transactions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete restrict,
  subscription_id uuid not null references public.platform_subscriptions(id) on delete restrict,
  provider_code text not null references public.platform_subscription_provider_status(provider_code) on delete restrict,
  provider_event_id text not null,
  provider_transaction_id text,
  transaction_type text not null check(transaction_type in ('initial','renewal','refund','reversal','adjustment')),
  status text not null check(status in ('pending','succeeded','failed','refunded','reversed')),
  amount_minor bigint not null check(amount_minor>=0),
  currency text not null check(currency ~ '^[A-Z]{3}$'),
  invoice_number text not null unique,
  description text not null,
  metadata jsonb not null default '{}'::jsonb check(jsonb_typeof(metadata)='object'),
  created_at timestamptz not null default now(),
  settled_at timestamptz,
  unique(provider_code,provider_event_id)
);
create index billing_transactions_org_idx on public.billing_transactions(organization_id,created_at desc);
create unique index billing_transactions_provider_transaction_uidx on public.billing_transactions(provider_code,provider_transaction_id)
  where provider_transaction_id is not null;
alter table public.billing_transactions enable row level security;
revoke all on public.billing_transactions from public,anon,authenticated;

create table public.platform_billing_settings (
  singleton boolean primary key default true check(singleton),
  grace_period_days integer not null default 7 check(grace_period_days between 0 and 60),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table public.platform_billing_settings enable row level security;
revoke all on public.platform_billing_settings from public,anon,authenticated;
insert into public.platform_billing_settings(singleton,grace_period_days) values(true,7) on conflict(singleton) do nothing;

create function public.billing_period_amount(p_plan_id uuid,p_period text) returns bigint
language sql stable security definer set search_path = '' as $$
  select case p_period when 'month' then monthly_price_minor when 'year' then annual_price_minor end
  from public.platform_plans where id=p_plan_id and active
$$;
revoke all on function public.billing_period_amount(uuid,text) from public,anon,authenticated;

-- Central live entitlement resolver. Past-due entitlements remain valid only
-- through the configured grace window; paused/cancelled rows never grant access.
create function public.commerce_active_plan_id(p_organization_id uuid) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare result uuid; grace_days integer;
begin
  select grace_period_days into grace_days from public.platform_billing_settings where singleton=true;
  select s.plan_id into result
  from public.platform_subscriptions s
  where s.organization_id=p_organization_id
    and ((s.status in ('active','trialing') and (not s.cancel_at_period_end or s.current_period_ends_at>now()))
      or (s.status='past_due' and coalesce(s.grace_period_ends_at,s.current_period_ends_at+make_interval(days=>coalesce(grace_days,7)))>now()))
    and (s.assignment_type not in ('trial','promotion') or s.entitlement_expires_at is null or s.entitlement_expires_at>now())
  order by s.started_at desc,s.created_at desc limit 1;
  if result is null then select id into result from public.platform_plans where code='starter' and active; end if;
  return result;
end;
$$;
revoke all on function public.commerce_active_plan_id(uuid) from public,anon,authenticated;

create or replace function public.commerce_organization_plan_limit(p_organization_id uuid,p_limit_key text)
returns integer language plpgsql security definer set search_path = '' as $$
declare plan_entitlements jsonb; raw_limit text; limit_val numeric;
begin
  perform 1 from public.organizations o where o.id=p_organization_id for update;
  if not found then raise exception 'Organization not found'; end if;
  select entitlements into plan_entitlements from public.platform_plans where id=public.commerce_active_plan_id(p_organization_id);
  if plan_entitlements is null or jsonb_typeof(plan_entitlements->'limits')<>'object' then raise exception using errcode='P0001',message='Plan entitlement enforcement unavailable'; end if;
  if jsonb_typeof(plan_entitlements #> array['limits',p_limit_key])<>'number' then raise exception using errcode='P0001',message=format('Plan limit %s is not configured',p_limit_key); end if;
  raw_limit:=plan_entitlements #>> array['limits',p_limit_key]; limit_val:=raw_limit::numeric;
  if limit_val<0 or limit_val>2147483647 or limit_val<>trunc(limit_val) then raise exception using errcode='P0001',message=format('Plan limit %s is invalid',p_limit_key); end if;
  return limit_val::integer;
end;
$$;
revoke all on function public.commerce_organization_plan_limit(uuid,text) from public,anon,authenticated;

create function public.commerce_organization_feature(p_organization_id uuid,p_feature_key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((p.entitlements #>> array['features',p_feature_key])='available',false)
  from public.platform_plans p where p.id=public.commerce_active_plan_id(p_organization_id)
$$;
revoke all on function public.commerce_organization_feature(uuid,text) from public,anon,authenticated;

create function public.guard_plan_feature_and_quota() returns trigger
language plpgsql security definer set search_path = '' as $$
declare org_id uuid:=new.organization_id; feature_key text:=tg_argv[0]; limit_key text:=tg_argv[1]; quota integer; usage bigint; storage_limit bigint; used_bytes bigint;
begin
  if not public.commerce_organization_feature(org_id,feature_key) then
    raise exception using errcode='P0001',message=format('Plan feature %s is not included',feature_key),detail='Upgrade your plan at /dashboard/plan to access this feature.';
  end if;
  if limit_key is null or limit_key='' then return new; end if;
  perform 1 from public.organizations where id=org_id for update;
  quota:=public.commerce_organization_plan_limit(org_id,limit_key);
  if tg_table_name='merchant_products' then
    select count(*) into usage from public.merchant_products where organization_id=org_id and status<>'archived';
  elsif tg_table_name='orders' then
    select count(*) into usage from public.orders where organization_id=org_id and created_at>=date_trunc('month',now() at time zone 'UTC') at time zone 'UTC';
  elsif tg_table_name='product_images' then
    storage_limit:=quota::bigint*1048576;
    select coalesce(sum(file_size_bytes),0) into used_bytes from public.product_images where organization_id=org_id;
    if used_bytes+new.file_size_bytes>storage_limit then
      raise exception using errcode='P0001',message='Plan storage limit reached',detail=format('limit_mb=%s;upgrade at /dashboard/plan',quota);
    end if;
    return new;
  else
    return new;
  end if;
  if usage>=quota then raise exception using errcode='P0001',message=format('Plan %s limit reached',limit_key),detail=format('limit=%s;usage=%s;upgrade at /dashboard/plan',quota,usage); end if;
  return new;
end;
$$;
revoke all on function public.guard_plan_feature_and_quota() from public,anon,authenticated;
create trigger stores_plan_feature before insert on public.stores
for each row execute function public.guard_plan_feature_and_quota('storefront','');
create trigger merchant_products_plan_entitlement before insert on public.merchant_products
for each row execute function public.guard_plan_feature_and_quota('product_management','products');
create trigger orders_plan_entitlement before insert on public.orders
for each row execute function public.guard_plan_feature_and_quota('orders','monthly_orders');
create trigger product_images_plan_entitlement before insert on public.product_images
for each row execute function public.guard_plan_feature_and_quota('product_management','storage_mb');
create trigger customers_plan_feature before insert on public.customers
for each row execute function public.guard_plan_feature_and_quota('customers','');
create trigger inventory_movements_plan_feature before insert on public.inventory_movements
for each row execute function public.guard_plan_feature_and_quota('inventory_management','');

-- Protect every membership creation path; the owner seat is excluded from the
-- configured staff quota. Updates and removals remain possible over quota.
create function public.enforce_organization_staff_limit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare staff_limit integer; staff_usage bigint;
begin
  if tg_op='UPDATE' and new.organization_id=old.organization_id and new.role=old.role then return new; end if;
  if new.role='owner' then return new; end if;
  perform 1 from public.organizations where id=new.organization_id for update;
  if not found then raise exception 'Organization not found'; end if;
  staff_limit:=public.commerce_organization_plan_limit(new.organization_id,'staff');
  if tg_op='INSERT' then
    select count(*) into staff_usage from public.organization_members m where m.organization_id=new.organization_id and m.role<>'owner';
  else
    select count(*) into staff_usage from public.organization_members m where m.organization_id=new.organization_id and m.role<>'owner' and m.user_id<>old.user_id;
  end if;
  if staff_usage>=staff_limit then raise exception using errcode='P0001',message='Plan staff limit reached',detail=format('limit=%s;usage=%s;upgrade at /dashboard/plan',staff_limit,staff_usage); end if;
  return new;
end;
$$;
revoke all on function public.enforce_organization_staff_limit() from public,anon,authenticated;
create trigger organization_members_enforce_staff_limit before insert or update of organization_id,role on public.organization_members
for each row execute function public.enforce_organization_staff_limit();

-- Safe migration replacement for merchant summary: counts existing usage and
-- returns billing fields without exposing another tenant's rows or provider IDs.
create or replace function public.enforce_organization_store_limit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare plan_entitlements jsonb; plan_code text; store_limit integer; store_usage bigint; selected_plan uuid;
begin
  if tg_op='UPDATE' and new.organization_id=old.organization_id then return new; end if;
  perform 1 from public.organizations o where o.id=new.organization_id for update;
  if not found then raise exception 'Organization not found'; end if;
  selected_plan:=public.commerce_active_plan_id(new.organization_id);
  select entitlements,code into plan_entitlements,plan_code from public.platform_plans where id=selected_plan;
  store_limit:=nullif(plan_entitlements #>> '{limits,stores}','')::integer;
  if store_limit is null or store_limit<1 then raise exception 'Plan store limit is not configured'; end if;
  if tg_op='INSERT' then select count(*) into store_usage from public.stores where organization_id=new.organization_id;
  else select count(*) into store_usage from public.stores where organization_id=new.organization_id and id<>old.id; end if;
  if store_usage>=store_limit then raise exception using errcode='P0001',message='Plan store limit reached',detail=format('plan=%s;limit=%s;usage=%s;upgrade at /dashboard/plan',plan_code,store_limit,store_usage); end if;
  return new;
end;
$$;
revoke all on function public.enforce_organization_store_limit() from public,anon,authenticated;

create or replace function public.merchant_plan_summary() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare caller uuid:=auth.uid(); org_id uuid; plan_row record; ent jsonb; organization_count bigint; store_count bigint;
 product_count bigint; archived_product_count bigint; member_count bigint; staff_count bigint; storage_bytes bigint; orders_count bigint;
begin
  if caller is null or not public.platform_user_is_active() or not exists(select 1 from auth.users u where u.id=caller and u.email_confirmed_at is not null) then raise exception 'A verified active account is required'; end if;
  select i.organization_id into org_id from public.initial_merchant_onboardings i where i.user_id=caller;
  select count(*) into organization_count from public.initial_merchant_onboardings i where i.user_id=caller;
  if organization_count<>1 or org_id is null or not exists(select 1 from public.organization_members m where m.organization_id=org_id and m.user_id=caller) then raise exception 'Merchant organization required'; end if;
  select p.*,s.status as subscription_status,s.assignment_type,s.entitlement_expires_at,s.assignment_reason,s.billing_provider,
    s.billing_period,s.billing_amount_minor,s.billing_currency,s.current_period_ends_at,s.cancel_at_period_end,s.grace_period_ends_at,s.id as subscription_id,
    s.pending_plan_id,s.pending_billing_period,s.pending_billing_amount_minor
    into plan_row from public.platform_subscriptions s join public.platform_plans p on p.id=s.plan_id
  where s.organization_id=org_id and s.id=(select id from public.platform_subscriptions active_s where active_s.organization_id=org_id
    and ((active_s.status in ('active','trialing') and (not active_s.cancel_at_period_end or active_s.current_period_ends_at>now()))
      or (active_s.status='past_due' and coalesce(active_s.grace_period_ends_at,active_s.current_period_ends_at+interval '7 days')>now()))
    and (active_s.assignment_type not in ('trial','promotion') or active_s.entitlement_expires_at is null or active_s.entitlement_expires_at>now())
    order by active_s.started_at desc,active_s.created_at desc limit 1);
  if plan_row.id is null then select p.*,'active'::text as subscription_status,'standard'::text as assignment_type,null::timestamptz as entitlement_expires_at,
    null::text as assignment_reason,null::text as billing_provider,null::text as billing_period,null::bigint as billing_amount_minor,
    null::text as billing_currency,null::timestamptz as current_period_ends_at,false as cancel_at_period_end,null::timestamptz as grace_period_ends_at,null::uuid as subscription_id,
    null::uuid as pending_plan_id,null::text as pending_billing_period,null::bigint as pending_billing_amount_minor
    into plan_row from public.platform_plans p where p.code='starter' and p.active; end if;
  if plan_row.id is null then raise exception 'No active plan is configured for this organization'; end if;
  ent:=plan_row.entitlements;
  select count(*) into store_count from public.stores where organization_id=org_id;
  select count(*) filter(where status<>'archived'),count(*) filter(where status='archived') into product_count,archived_product_count
    from public.merchant_products where organization_id=org_id;
  select count(*),count(*) filter(where role<>'owner') into member_count,staff_count from public.organization_members where organization_id=org_id;
  select coalesce(sum(i.file_size_bytes),0) into storage_bytes from public.product_images i where i.organization_id=org_id;
  select count(*) into orders_count from public.orders where organization_id=org_id and created_at>=date_trunc('month',now() at time zone 'UTC') at time zone 'UTC';
  return jsonb_build_object('organization_id',org_id,
    'plan',jsonb_build_object('id',plan_row.id,'code',plan_row.code,'name',plan_row.name,'description',plan_row.description,'currency',plan_row.currency,
      'monthly_price_minor',plan_row.monthly_price_minor,'annual_price_minor',plan_row.annual_price_minor,
      'monthly_price_label',coalesce(plan_row.monthly_price_label,case when plan_row.monthly_price_minor=0 then 'Free' else null end),
      'annual_price_label',coalesce(plan_row.annual_price_label,case when plan_row.annual_price_minor=0 then 'Free' else null end),
      'quote_only',coalesce(plan_row.quote_only,false)),
    'subscription',jsonb_build_object('id',plan_row.subscription_id,'status',plan_row.subscription_status,'assignment_type',plan_row.assignment_type,
      'entitlement_expires_at',plan_row.entitlement_expires_at,'assignment_reason',plan_row.assignment_reason,'billing_provider',coalesce(plan_row.billing_provider,'none'),
      'billing_period',plan_row.billing_period,'billing_amount_minor',plan_row.billing_amount_minor,'billing_currency',plan_row.billing_currency,
      'current_period_ends_at',plan_row.current_period_ends_at,'cancel_at_period_end',coalesce(plan_row.cancel_at_period_end,false),'grace_period_ends_at',plan_row.grace_period_ends_at,
      'pending_plan_id',plan_row.pending_plan_id,'pending_billing_period',plan_row.pending_billing_period,'pending_billing_amount_minor',plan_row.pending_billing_amount_minor),
    'limits',coalesce(ent->'limits','{}'::jsonb),'features',coalesce(ent->'features','{}'::jsonb),
    'usage',jsonb_build_object('organizations',organization_count,'stores',store_count,'products',product_count,'archived_products',archived_product_count,'members',member_count,'staff',staff_count,
      'storage_mb',ceil(storage_bytes::numeric/1048576)::bigint,'monthly_orders',orders_count),
    'metering',jsonb_build_object('storage','product_images_bytes','orders','utc_calendar_month'));
end;
$$;
revoke all on function public.merchant_plan_summary() from public,anon;
grant execute on function public.merchant_plan_summary() to authenticated;

-- Public plan catalog is the sole source of advertised prices and entitlements.
create or replace function public.platform_public_plans() returns setof jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('code',p.code,'name',p.name,'description',p.description,'currency',p.currency,
    'monthly_price_minor',p.monthly_price_minor,'annual_price_minor',p.annual_price_minor,
    'monthly_price_label',coalesce(p.monthly_price_label,case when p.monthly_price_minor=0 then 'Free' else null end),
    'annual_price_label',coalesce(p.annual_price_label,case when p.annual_price_minor=0 then 'Free' else null end),
    'quote_only',p.quote_only,'limits_configurable',p.limits_configurable,'entitlements',p.entitlements)
  from public.platform_plans p where p.active order by p.monthly_price_minor,p.name
$$;
revoke all on function public.platform_public_plans() from public;
grant execute on function public.platform_public_plans() to anon,authenticated;

-- Checkout intent creation is tenant-scoped; provider plan and amount come from
-- the database. No customer-store checkout/payment rows are involved.
create function public.merchant_begin_subscription_checkout(p_plan_code text,p_billing_period text,p_idempotency_key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare caller uuid:=auth.uid(); org_id uuid; plan_row public.platform_plans%rowtype; provider_plan text; amount bigint; intent_id uuid; sub_id uuid; prior public.billing_checkout_intents%rowtype;
begin
  if caller is null or not public.platform_user_is_active() or not exists(select 1 from auth.users where id=caller and email_confirmed_at is not null) then raise exception 'Verified active merchant required'; end if;
  select i.organization_id into org_id from public.initial_merchant_onboardings i where i.user_id=caller;
  if org_id is null or not exists(select 1 from public.organization_members where organization_id=org_id and user_id=caller and role in ('owner','admin')) then raise exception 'Organization billing owner required'; end if;
  if not public.platform_organization_is_active(org_id) then raise exception 'Organization is suspended'; end if;
  if p_billing_period not in ('month','year') or char_length(trim(coalesce(p_idempotency_key,''))) not between 8 and 160 then raise exception 'Invalid billing period or idempotency key'; end if;
  select * into plan_row from public.platform_plans where code=p_plan_code and active;
  if not found or plan_row.code='starter' then raise exception 'Select an available paid plan'; end if;
  if plan_row.quote_only then raise exception 'Enterprise requires a negotiated quotation. Contact VENDORA sales.'; end if;
  amount:=case p_billing_period when 'month' then plan_row.monthly_price_minor else plan_row.annual_price_minor end;
  if amount<=0 or plan_row.currency<>'USD' then raise exception 'Plan billing price is unavailable'; end if;
  perform 1 from public.organizations where id=org_id for update;
  select * into prior from public.billing_checkout_intents where organization_id=org_id and idempotency_key=p_idempotency_key;
  if found then
    if prior.plan_id<>plan_row.id or prior.billing_period<>p_billing_period then raise exception 'Idempotency key belongs to another plan selection'; end if;
    return jsonb_build_object('intent_id',prior.id,'subscription_id',prior.subscription_id,'amount_minor',prior.amount_minor,'currency',prior.currency,
      'provider_plan_id',prior.provider_plan_id,'provider_subscription_id',prior.provider_subscription_id,'approval_url',prior.approval_url,'status',prior.status,'replayed',true);
  end if;
  select i.* into prior from public.billing_checkout_intents i join public.platform_subscriptions s on s.id=i.subscription_id
    where i.organization_id=org_id and s.status='incomplete' and i.status in ('created','redirect_ready')
    order by i.created_at desc limit 1 for update of i;
  if found then
    if prior.plan_id<>plan_row.id or prior.billing_period<>p_billing_period then raise exception 'An existing subscription checkout must be completed before selecting a different plan'; end if;
    return jsonb_build_object('intent_id',prior.id,'subscription_id',prior.subscription_id,'amount_minor',prior.amount_minor,'currency',prior.currency,
      'provider_plan_id',prior.provider_plan_id,'provider_subscription_id',prior.provider_subscription_id,'approval_url',prior.approval_url,
      'status',prior.status,'replayed',true);
  end if;
  select external_plan_id into provider_plan from public.subscription_provider_plans sp join public.platform_subscription_provider_status ps using(provider_code)
   where sp.provider_code='paypal' and sp.plan_id=plan_row.id and sp.billing_period=p_billing_period and sp.status='active'
    and ps.status in ('sandbox_tested','live_and_verified') and ps.recurring_supported;
  if provider_plan is null then raise exception 'PayPal recurring checkout is not configured for this plan and billing period'; end if;
  if exists(select 1 from public.platform_subscriptions s join public.platform_plans old_plan on old_plan.id=s.plan_id
    where s.organization_id=org_id and s.status in ('incomplete','active','trialing','past_due') and old_plan.code<>'starter')
  then raise exception 'An existing paid subscription must be resolved before changing plans. Contact support to schedule the transition.'; end if;
  insert into public.platform_subscriptions(organization_id,plan_id,status,billing_provider,started_at,billing_period,billing_currency,billing_amount_minor)
   values(org_id,plan_row.id,'incomplete','paypal',now(),p_billing_period,plan_row.currency,amount) returning id into sub_id;
  insert into public.billing_checkout_intents(organization_id,subscription_id,plan_id,provider_code,billing_period,amount_minor,currency,idempotency_key,provider_plan_id)
   values(org_id,sub_id,plan_row.id,'paypal',p_billing_period,amount,plan_row.currency,p_idempotency_key,provider_plan) returning id into intent_id;
  insert into public.platform_audit_logs(actor_user_id,action,target_type,target_id,metadata)
   values(caller,'subscription.checkout_started','organization',org_id::text,jsonb_build_object('intent_id',intent_id,'plan_code',plan_row.code,'period',p_billing_period,'amount_minor',amount,'currency',plan_row.currency));
  return jsonb_build_object('intent_id',intent_id,'subscription_id',sub_id,'amount_minor',amount,'currency',plan_row.currency,'provider_plan_id',provider_plan,'status','created','replayed',false);
end;
$$;
revoke all on function public.merchant_begin_subscription_checkout(text,text,text) from public,anon;
grant execute on function public.merchant_begin_subscription_checkout(text,text,text) to authenticated;

create function public.merchant_begin_subscription_change(p_plan_code text,p_billing_period text,p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare caller uuid:=auth.uid(); org_id uuid; sub public.platform_subscriptions%rowtype; target public.platform_plans%rowtype; provider_plan text; amount bigint; request_row public.subscription_change_requests%rowtype;
begin
  if caller is null or not public.platform_user_is_active() or not exists(select 1 from auth.users where id=caller and email_confirmed_at is not null) then raise exception 'Verified active merchant required'; end if;
  select organization_id into org_id from public.initial_merchant_onboardings where user_id=caller;
  if org_id is null or not exists(select 1 from public.organization_members where organization_id=org_id and user_id=caller and role in ('owner','admin')) then raise exception 'Organization billing owner required'; end if;
  if p_billing_period not in ('month','year') or char_length(trim(coalesce(p_idempotency_key,''))) not between 8 and 160 then raise exception 'Invalid billing period or idempotency key'; end if;
  select * into target from public.platform_plans where code=p_plan_code and active;
  if not found or target.code='starter' or target.quote_only then raise exception 'Choose a fixed-price paid plan; Enterprise requires a negotiated quote'; end if;
  amount:=case p_billing_period when 'month' then target.monthly_price_minor else target.annual_price_minor end;
  if amount<=0 or target.currency<>'USD' then raise exception 'Plan billing price is unavailable'; end if;
  select * into request_row from public.subscription_change_requests where organization_id=org_id and idempotency_key=p_idempotency_key;
  if found then
    if request_row.to_plan_id<>target.id or request_row.billing_period<>p_billing_period then raise exception 'Idempotency key belongs to another plan change'; end if;
    return jsonb_build_object('request_id',request_row.id,'external_subscription_id',request_row.external_subscription_id,'external_plan_id',request_row.external_plan_id,
      'approval_url',request_row.approval_url,'status',request_row.status,'amount_minor',request_row.amount_minor,'currency',request_row.currency,
      'billing_period',request_row.billing_period,'idempotency_key',request_row.idempotency_key,'replayed',true);
  end if;
  select * into sub from public.platform_subscriptions where organization_id=org_id and billing_provider='paypal' and status='active'
    and current_period_ends_at>now() and not cancel_at_period_end order by started_at desc,created_at desc limit 1 for update;
  if not found then raise exception 'An active PayPal subscription is required for a plan change'; end if;
  if sub.plan_id=target.id and sub.billing_period=p_billing_period then raise exception 'This plan and billing period are already active'; end if;
  if sub.pending_plan_id is not null then raise exception 'A subscription plan change is already pending'; end if;
  select * into request_row from public.subscription_change_requests where subscription_id=sub.id and status in ('created','approval_ready','approved')
    order by created_at desc limit 1 for update;
  if found then
    if request_row.to_plan_id=target.id and request_row.billing_period=p_billing_period and request_row.status='created' then
      return jsonb_build_object('request_id',request_row.id,'external_subscription_id',request_row.external_subscription_id,
        'external_plan_id',request_row.external_plan_id,'approval_url',request_row.approval_url,'status',request_row.status,
        'amount_minor',request_row.amount_minor,'currency',request_row.currency,'billing_period',request_row.billing_period,
        'idempotency_key',request_row.idempotency_key,'replayed',true);
    end if;
    raise exception 'A subscription plan change is already pending';
  end if;
  select external_plan_id into provider_plan from public.subscription_provider_plans m join public.platform_subscription_provider_status s using(provider_code)
    where m.provider_code='paypal' and m.plan_id=target.id and m.billing_period=p_billing_period and m.status='active'
      and s.status='sandbox_tested' and s.recurring_supported;
  if provider_plan is null then raise exception 'PayPal sandbox plan mapping is unavailable for this plan and period'; end if;
  insert into public.subscription_change_requests(organization_id,subscription_id,from_plan_id,to_plan_id,billing_period,amount_minor,currency,
    provider_code,external_subscription_id,external_plan_id,idempotency_key,requested_by)
  values(org_id,sub.id,sub.plan_id,target.id,p_billing_period,amount,target.currency,'paypal',sub.external_subscription_id,provider_plan,p_idempotency_key,caller)
  returning * into request_row;
  insert into public.platform_audit_logs(actor_user_id,action,target_type,target_id,metadata)
  values(caller,'subscription.plan_change_requested','organization',org_id::text,jsonb_build_object('request_id',request_row.id,'from_plan_id',sub.plan_id,'to_plan_id',target.id,
    'billing_period',p_billing_period,'amount_minor',amount,'effective_rule','next provider billing cycle; no proration'));
  return jsonb_build_object('request_id',request_row.id,'external_subscription_id',request_row.external_subscription_id,'external_plan_id',request_row.external_plan_id,
    'status',request_row.status,'amount_minor',request_row.amount_minor,'currency',request_row.currency,'billing_period',request_row.billing_period,
    'idempotency_key',request_row.idempotency_key,'replayed',false);
end;
$$;
revoke all on function public.merchant_begin_subscription_change(text,text,text) from public,anon;
grant execute on function public.merchant_begin_subscription_change(text,text,text) to authenticated;

create function public.billing_attach_paypal_plan_change(p_request_id uuid,p_approval_url text) returns void
language plpgsql security definer set search_path = '' as $$
declare request_row public.subscription_change_requests%rowtype;
begin
  if coalesce(current_setting('request.jwt.claim.role',true),'')<>'service_role' then raise exception 'Billing service role required'; end if;
  if p_approval_url is null or char_length(p_approval_url)>2048 or p_approval_url !~ '^https://(www\.)?paypal\.com/' then raise exception 'Invalid PayPal approval response'; end if;
  select * into request_row from public.subscription_change_requests where id=p_request_id for update;
  if not found then raise exception 'Subscription change request not found'; end if;
  if request_row.status='approval_ready' then return; end if;
  if request_row.status<>'created' then raise exception 'Subscription change request is no longer open'; end if;
  update public.subscription_change_requests set approval_url=p_approval_url,status='approval_ready',updated_at=now() where id=p_request_id;
end;
$$;
revoke all on function public.billing_attach_paypal_plan_change(uuid,text) from public,anon,authenticated;
grant execute on function public.billing_attach_paypal_plan_change(uuid,text) to service_role;

create function public.process_subscription_plan_update(p_provider_code text,p_event_id text,p_external_subscription_id text,p_external_plan_id text,p_payload_hash text,p_signature_verified boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare event_row uuid; sub_row public.platform_subscriptions%rowtype; request_row public.subscription_change_requests%rowtype;
begin
  if coalesce(current_setting('request.jwt.claim.role',true),'')<>'service_role' or p_provider_code<>'paypal' then raise exception 'Subscription billing service role required'; end if;
  if p_signature_verified is not true then raise exception 'Verified provider signature required'; end if;
  if p_event_id is null or char_length(p_event_id) not between 1 and 255 or p_payload_hash !~ '^[0-9a-f]{64}$' then raise exception 'Invalid subscription webhook envelope'; end if;
  insert into public.billing_webhook_events(provider_code,provider_event_id,event_type,payload_hash)
   values('paypal',p_event_id,'BILLING.SUBSCRIPTION.UPDATED',p_payload_hash) on conflict(provider_code,provider_event_id) do nothing returning id into event_row;
  if event_row is null then return jsonb_build_object('duplicate',true,'processed',false); end if;
  select * into sub_row from public.platform_subscriptions where billing_provider='paypal' and external_subscription_id=p_external_subscription_id for update;
  if not found then update public.billing_webhook_events set outcome='ignored',processed=true,processed_at=now() where id=event_row; return jsonb_build_object('processed',false,'ignored',true); end if;
  select * into request_row from public.subscription_change_requests where subscription_id=sub_row.id and external_subscription_id=p_external_subscription_id
    and external_plan_id=p_external_plan_id and status='approval_ready' order by created_at desc limit 1 for update;
  if not found then update public.billing_webhook_events set outcome='ignored',processed=true,processed_at=now() where id=event_row; return jsonb_build_object('processed',false,'ignored',true); end if;
  update public.platform_subscriptions set pending_plan_id=request_row.to_plan_id,pending_billing_period=request_row.billing_period,
    pending_billing_amount_minor=request_row.amount_minor,pending_provider_plan_id=request_row.external_plan_id,updated_at=now() where id=sub_row.id;
  update public.subscription_change_requests set status='approved',updated_at=now() where id=request_row.id;
  update public.billing_webhook_events set outcome='applied',processed=true,processed_at=now() where id=event_row;
  insert into public.platform_audit_logs(action,target_type,target_id,metadata)
    values('subscription.plan_change_approved','organization',sub_row.organization_id::text,jsonb_build_object('request_id',request_row.id,'target_plan_id',request_row.to_plan_id,
      'effective_at',sub_row.current_period_ends_at,'proration_minor',0));
  return jsonb_build_object('processed',true,'approved',true,'effective_at',sub_row.current_period_ends_at);
end;
$$;
revoke all on function public.process_subscription_plan_update(text,text,text,text,text,boolean) from public,anon,authenticated;
grant execute on function public.process_subscription_plan_update(text,text,text,text,text,boolean) to service_role;

create function public.platform_list_subscription_change_requests() returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.platform_require_admin();
  return query select jsonb_build_object('id',r.id,'organization_id',r.organization_id,'organization_name',o.name,'subscription_id',r.subscription_id,
    'from_plan',old_plan.name,'to_plan',new_plan.name,'billing_period',r.billing_period,'amount_minor',r.amount_minor,'currency',r.currency,
    'effective_at',s.current_period_ends_at,'status',r.status,'approval_url',r.approval_url,'created_at',r.created_at)
   from public.subscription_change_requests r join public.organizations o on o.id=r.organization_id
    join public.platform_plans old_plan on old_plan.id=r.from_plan_id join public.platform_plans new_plan on new_plan.id=r.to_plan_id
    join public.platform_subscriptions s on s.id=r.subscription_id order by r.created_at desc limit 500;
end;
$$;
revoke all on function public.platform_list_subscription_change_requests() from public,anon;
grant execute on function public.platform_list_subscription_change_requests() to authenticated;

create function public.billing_attach_paypal_checkout(p_intent_id uuid,p_provider_subscription_id text,p_approval_url text)
returns void language plpgsql security definer set search_path = '' as $$
declare row public.billing_checkout_intents%rowtype;
begin
  if coalesce(current_setting('request.jwt.claim.role',true),'')<>'service_role' then raise exception 'Billing service role required'; end if;
  if p_provider_subscription_id is null or char_length(p_provider_subscription_id) not between 1 and 255
   or p_approval_url is null or char_length(p_approval_url)>2048 or p_approval_url !~ '^https://(www\.)?paypal\.com/' then raise exception 'Invalid PayPal approval response'; end if;
  select * into row from public.billing_checkout_intents where id=p_intent_id for update;
  if not found then raise exception 'Billing intent not found'; end if;
  if row.provider_subscription_id is not null and row.provider_subscription_id<>p_provider_subscription_id then raise exception 'Intent already attached to another PayPal subscription'; end if;
  update public.billing_checkout_intents set provider_subscription_id=p_provider_subscription_id,approval_url=p_approval_url,status='redirect_ready',updated_at=now() where id=row.id;
  update public.platform_subscriptions set external_subscription_id=p_provider_subscription_id,updated_at=now() where id=row.subscription_id and status='incomplete';
end;
$$;
revoke all on function public.billing_attach_paypal_checkout(uuid,text,text) from public,anon,authenticated;
grant execute on function public.billing_attach_paypal_checkout(uuid,text,text) to service_role;

-- Apply only cryptographically verified PayPal Subscriptions notifications.
-- Payment success requires a completed sale matching the immutable DB price;
-- subscription activation/update notifications alone never mark a payment paid.
create function public.process_subscription_billing_webhook(p_provider_code text,p_event_id text,p_event_type text,
 p_subscription_id text,p_transaction_id text,p_amount_minor bigint,p_currency text,p_payload_hash text,p_signature_verified boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare event_row uuid; sub public.platform_subscriptions%rowtype; checkout public.billing_checkout_intents%rowtype; settings_days integer; cycle_end timestamptz;
  target_plan_id uuid; target_period text; target_amount bigint; transition_now boolean:=false; cycle_base timestamptz; transaction_row uuid;
begin
  if coalesce(current_setting('request.jwt.claim.role',true),'')<>'service_role' or p_provider_code<>'paypal' then raise exception 'Subscription billing service role required'; end if;
  if p_signature_verified is not true then raise exception 'Verified provider signature required'; end if;
  if p_event_id is null or char_length(p_event_id) not between 1 and 255 or p_event_type is null or char_length(p_event_type)>120
    or p_payload_hash !~ '^[0-9a-f]{64}$' then raise exception 'Invalid subscription webhook envelope'; end if;
  insert into public.billing_webhook_events(provider_code,provider_event_id,event_type,payload_hash)
    values(p_provider_code,p_event_id,p_event_type,p_payload_hash) on conflict(provider_code,provider_event_id) do nothing returning id into event_row;
  if event_row is null then return jsonb_build_object('duplicate',true,'processed',false); end if;
  select * into sub from public.platform_subscriptions where billing_provider='paypal' and external_subscription_id=p_subscription_id for update;
  if not found then
    update public.billing_webhook_events set outcome='ignored',processed=true,processed_at=now() where id=event_row;
    return jsonb_build_object('processed',false,'ignored',true);
  end if;
  if p_event_type in ('PAYMENT.SALE.COMPLETED','PAYMENT.CAPTURE.COMPLETED') then
    transition_now:=sub.pending_plan_id is not null and p_amount_minor=sub.pending_billing_amount_minor
      and coalesce(sub.current_period_ends_at,now())<=now()+interval '1 day';
    target_plan_id:=case when transition_now then sub.pending_plan_id else sub.plan_id end;
    target_period:=case when transition_now then sub.pending_billing_period else sub.billing_period end;
    target_amount:=case when transition_now then sub.pending_billing_amount_minor else sub.billing_amount_minor end;
    if p_amount_minor is null or p_amount_minor<>target_amount or upper(coalesce(p_currency,''))<>coalesce(sub.billing_currency,'USD') then
      update public.billing_webhook_events set outcome='rejected',processed=true,processed_at=now() where id=event_row;
      insert into public.platform_audit_logs(action,target_type,target_id,metadata) values('subscription.payment_mismatch','plan',sub.id::text,
        jsonb_build_object('provider','paypal','event_id',p_event_id,'expected_minor',target_amount,'received_minor',p_amount_minor,
          'expected_currency',coalesce(sub.billing_currency,'USD'),'received_currency',p_currency,'scheduled_change',transition_now));
      return jsonb_build_object('processed',false,'rejected',true,'reason','amount_or_currency_mismatch');
    end if;
    select * into checkout from public.billing_checkout_intents where provider_code='paypal' and provider_subscription_id=p_subscription_id order by created_at desc limit 1;
    if exists(select 1 from public.billing_transactions where provider_code='paypal' and provider_event_id=p_event_id) then
      update public.billing_webhook_events set outcome='duplicate',processed=true,processed_at=now() where id=event_row;
      return jsonb_build_object('processed',false,'duplicate',true);
    end if;
    insert into public.billing_transactions(organization_id,subscription_id,provider_code,provider_event_id,provider_transaction_id,
      transaction_type,status,amount_minor,currency,invoice_number,description,metadata,settled_at)
    values(sub.organization_id,sub.id,'paypal',p_event_id,nullif(p_transaction_id,''),case when sub.status='incomplete' then 'initial' else 'renewal' end,
      'succeeded',p_amount_minor,upper(p_currency),'VND-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,12)),
      'VENDORA subscription payment',jsonb_build_object('period',target_period,'plan_id',target_plan_id),now())
      on conflict(provider_code,provider_transaction_id) where provider_transaction_id is not null do nothing returning id into transaction_row;
    if transaction_row is null then
      update public.billing_webhook_events set outcome='duplicate',processed=true,processed_at=now() where id=event_row;
      return jsonb_build_object('processed',false,'duplicate',true);
    end if;
    cycle_base:=case when transition_now or sub.status not in ('incomplete','trialing') then coalesce(sub.current_period_ends_at,now()) else now() end;
    cycle_end:=case when target_period='year' then cycle_base+interval '1 year' else cycle_base+interval '1 month' end;
    update public.platform_subscriptions set status='cancelled',cancelled_at=now(),updated_at=now()
      where organization_id=sub.organization_id and id<>sub.id and status in ('active','trialing','past_due')
        and exists(select 1 from public.platform_plans old_plan where old_plan.id=platform_subscriptions.plan_id and old_plan.code='starter');
    update public.platform_subscriptions set status='active',started_at=case when status='incomplete' then now() else started_at end,
      plan_id=case when transition_now then target_plan_id else plan_id end,
      billing_period=case when transition_now then target_period else billing_period end,
      billing_amount_minor=case when transition_now then target_amount else billing_amount_minor end,
      current_period_ends_at=cycle_end,grace_period_ends_at=null,cancelled_at=null,cancel_at_period_end=false,
      pending_plan_id=case when transition_now then null else pending_plan_id end,
      pending_billing_period=case when transition_now then null else pending_billing_period end,
      pending_billing_amount_minor=case when transition_now then null else pending_billing_amount_minor end,
      pending_provider_plan_id=case when transition_now then null else pending_provider_plan_id end,updated_at=now() where id=sub.id;
    if transition_now then
      update public.subscription_change_requests set status='applied',updated_at=now() where subscription_id=sub.id and status='approved' and to_plan_id=target_plan_id;
      insert into public.platform_audit_logs(action,target_type,target_id,metadata) values('subscription.plan_change_applied','organization',sub.organization_id::text,
        jsonb_build_object('provider','paypal','event_id',p_event_id,'plan_id',target_plan_id,'billing_period',target_period,'amount_minor',target_amount,'effective_at',cycle_base));
    end if;
    if checkout.id is not null then update public.billing_checkout_intents set status='approved',updated_at=now() where id=checkout.id; end if;
    update public.billing_webhook_events set outcome='applied',processed=true,processed_at=now() where id=event_row;
    insert into public.platform_audit_logs(action,target_type,target_id,metadata) values('subscription.payment_succeeded','plan',sub.id::text,
      jsonb_build_object('provider','paypal','event_id',p_event_id,'amount_minor',p_amount_minor,'currency',upper(p_currency)));
    return jsonb_build_object('processed',true,'payment_verified',true);
  elsif p_event_type in ('BILLING.SUBSCRIPTION.CANCELLED','BILLING.SUBSCRIPTION.EXPIRED') then
    update public.platform_subscriptions set status=case when cancel_at_period_end and current_period_ends_at>now() then 'active' else 'cancelled' end,
      cancelled_at=now(),cancel_at_period_end=(cancel_at_period_end and current_period_ends_at>now()),updated_at=now() where id=sub.id;
    update public.billing_webhook_events set outcome='applied',processed=true,processed_at=now() where id=event_row;
    return jsonb_build_object('processed',true,'status','cancelled');
  elsif p_event_type='BILLING.SUBSCRIPTION.SUSPENDED' and sub.cancel_at_period_end then
    update public.platform_subscriptions set status='active',updated_at=now() where id=sub.id;
    update public.billing_webhook_events set outcome='applied',processed=true,processed_at=now() where id=event_row;
    return jsonb_build_object('processed',true,'status','cancellation_scheduled');
  elsif p_event_type in ('BILLING.SUBSCRIPTION.SUSPENDED','BILLING.SUBSCRIPTION.PAYMENT.FAILED','PAYMENT.SALE.DENIED') then
    select grace_period_days into settings_days from public.platform_billing_settings where singleton=true;
    update public.platform_subscriptions set status='past_due',grace_period_ends_at=coalesce(current_period_ends_at,now())+make_interval(days=>coalesce(settings_days,7)),updated_at=now() where id=sub.id;
    insert into public.billing_transactions(organization_id,subscription_id,provider_code,provider_event_id,provider_transaction_id,
      transaction_type,status,amount_minor,currency,invoice_number,description,metadata)
    values(sub.organization_id,sub.id,'paypal',p_event_id,nullif(p_transaction_id,''),'renewal','failed',coalesce(p_amount_minor,sub.billing_amount_minor),
      coalesce(nullif(upper(p_currency),''),sub.billing_currency),'VND-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,12)),
      'VENDORA subscription payment failed',jsonb_build_object('provider_event',p_event_type,'period',sub.billing_period,'plan_id',sub.plan_id,
        'grace_period_ends_at',coalesce(sub.current_period_ends_at,now())+make_interval(days=>coalesce(settings_days,7))))
      on conflict(provider_code,provider_transaction_id) where provider_transaction_id is not null do nothing returning id into transaction_row;
    if transaction_row is null then
      update public.billing_webhook_events set outcome='duplicate',processed=true,processed_at=now() where id=event_row;
      return jsonb_build_object('processed',false,'duplicate',true);
    end if;
    update public.billing_webhook_events set outcome='applied',processed=true,processed_at=now() where id=event_row;
    return jsonb_build_object('processed',true,'status','past_due');
  else
    update public.billing_webhook_events set outcome='ignored',processed=true,processed_at=now() where id=event_row;
    return jsonb_build_object('processed',false,'ignored',true);
  end if;
end;
$$;
revoke all on function public.process_subscription_billing_webhook(text,text,text,text,text,bigint,text,text,boolean) from public,anon,authenticated;
grant execute on function public.process_subscription_billing_webhook(text,text,text,text,text,bigint,text,text,boolean) to service_role;

create function public.merchant_billing_history() returns setof jsonb language plpgsql stable security definer set search_path = '' as $$
declare caller uuid:=auth.uid(); org_id uuid;
begin
  select organization_id into org_id from public.initial_merchant_onboardings where user_id=caller;
  if caller is null or not public.platform_user_is_active() or not exists(select 1 from auth.users where id=caller and email_confirmed_at is not null)
    or org_id is null or not exists(select 1 from public.organization_members where organization_id=org_id and user_id=caller) then raise exception 'Verified active merchant organization required'; end if;
  return query select jsonb_build_object('id',t.id,'subscription_id',t.subscription_id,'transaction_type',t.transaction_type,'status',t.status,
    'amount_minor',t.amount_minor,'currency',t.currency,'invoice_number',t.invoice_number,'description',t.description,'created_at',t.created_at,'settled_at',t.settled_at)
   from public.billing_transactions t where t.organization_id=org_id order by t.created_at desc limit 100;
end;
$$;
revoke all on function public.merchant_billing_history() from public,anon;
grant execute on function public.merchant_billing_history() to authenticated;

create function public.platform_set_subscription_provider_plan(p_provider_code text,p_plan_code text,p_period text,p_external_plan_id text,p_active boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare plan_id_value uuid; caller uuid:=auth.uid();
begin
  perform public.platform_require_super_admin();
  if p_period not in ('month','year') or char_length(trim(coalesce(p_external_plan_id,''))) not between 1 and 255 then raise exception 'Invalid provider plan mapping'; end if;
  select id into plan_id_value from public.platform_plans where code=p_plan_code and active and code<>'starter' and not quote_only;
  if plan_id_value is null then raise exception 'Active paid plan not found'; end if;
  if not exists(select 1 from public.platform_subscription_provider_status where provider_code=p_provider_code and recurring_supported) then raise exception 'Provider recurring capability is not approved'; end if;
  insert into public.subscription_provider_plans(provider_code,plan_id,billing_period,external_plan_id,status,updated_by,updated_at)
   values(p_provider_code,plan_id_value,p_period,trim(p_external_plan_id),case when p_active then 'active' else 'inactive' end,caller,now())
   on conflict(provider_code,plan_id,billing_period) do update set external_plan_id=excluded.external_plan_id,status=excluded.status,updated_by=caller,updated_at=now();
  insert into public.platform_audit_logs(actor_user_id,action,target_type,target_id,metadata)
   values(caller,'subscription.provider_plan_configured','plan',plan_id_value::text,jsonb_build_object('provider',p_provider_code,'period',p_period,'active',p_active));
end;
$$;
revoke all on function public.platform_set_subscription_provider_plan(text,text,text,text,boolean) from public,anon;
grant execute on function public.platform_set_subscription_provider_plan(text,text,text,text,boolean) to authenticated;

create function public.platform_set_billing_grace_period(p_days integer,p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare caller uuid:=auth.uid();
begin
  perform public.platform_require_super_admin();
  if p_days not between 0 and 60 or char_length(trim(coalesce(p_reason,''))) not between 5 and 500 then raise exception 'Grace period and audit reason are required'; end if;
  update public.platform_billing_settings set grace_period_days=p_days,updated_by=caller,updated_at=now() where singleton=true;
  insert into public.platform_audit_logs(actor_user_id,action,target_type,target_id,metadata) values(caller,'subscription.grace_period_changed','platform','billing',jsonb_build_object('grace_period_days',p_days,'reason',trim(p_reason)));
end;
$$;
revoke all on function public.platform_set_billing_grace_period(integer,text) from public,anon;
grant execute on function public.platform_set_billing_grace_period(integer,text) to authenticated;

create function public.platform_subscription_billing_overview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.platform_require_admin();
  return jsonb_build_object(
   'subscriptions',(select count(*) from public.platform_subscriptions where billing_provider is not null and status in ('active','trialing','past_due','incomplete')),
   'active',(select count(*) from public.platform_subscriptions where billing_provider is not null and status='active'),
   'past_due',(select count(*) from public.platform_subscriptions where billing_provider is not null and status='past_due'),
   'cancelled',(select count(*) from public.platform_subscriptions where billing_provider is not null and status='cancelled'),
   'failed_payments',(select count(*) from public.billing_transactions where status='failed'),
   'revenue_minor',(select coalesce(sum(amount_minor),0) from public.billing_transactions where status='succeeded' and transaction_type in ('initial','renewal')),
   'grace_period_days',(select grace_period_days from public.platform_billing_settings where singleton=true),
   'providers',(select coalesce(jsonb_agg(jsonb_build_object('provider_code',provider_code,'display_name',display_name,'status',status,
      'recurring_supported',recurring_supported,'countries',countries,'currencies',currencies,'notes',notes) order by display_name),'[]'::jsonb) from public.platform_subscription_provider_status));
end;
$$;
revoke all on function public.platform_subscription_billing_overview() from public,anon;
grant execute on function public.platform_subscription_billing_overview() to authenticated;

create function public.platform_list_billing_transactions(p_organization_id uuid default null) returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.platform_require_admin();
  return query select jsonb_build_object('id',t.id,'organization_id',t.organization_id,'organization_name',o.name,'subscription_id',t.subscription_id,
    'invoice_number',t.invoice_number,'transaction_type',t.transaction_type,'status',t.status,'amount_minor',t.amount_minor,'currency',t.currency,
    'provider_code',t.provider_code,'description',t.description,'created_at',t.created_at,'settled_at',t.settled_at)
   from public.billing_transactions t join public.organizations o on o.id=t.organization_id
   where p_organization_id is null or t.organization_id=p_organization_id order by t.created_at desc limit 500;
end;
$$;
revoke all on function public.platform_list_billing_transactions(uuid) from public,anon;
grant execute on function public.platform_list_billing_transactions(uuid) to authenticated;

create function public.billing_expire_grace_periods() returns integer language plpgsql security definer set search_path = '' as $$
declare changed integer;
begin
  if coalesce(current_setting('request.jwt.claim.role',true),'')<>'service_role' then raise exception 'Billing service role required'; end if;
  update public.platform_subscriptions set status='paused',updated_at=now()
   where status='past_due' and coalesce(grace_period_ends_at,current_period_ends_at)<=now();
  get diagnostics changed=row_count;
  update public.platform_subscriptions set status='cancelled',cancelled_at=coalesce(cancelled_at,current_period_ends_at),updated_at=now()
   where status='active' and cancel_at_period_end and current_period_ends_at<=now();
  get diagnostics changed=row_count;
  return changed;
end;
$$;
revoke all on function public.billing_expire_grace_periods() from public,anon,authenticated;
grant execute on function public.billing_expire_grace_periods() to service_role;

create function public.merchant_subscription_control_context() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare caller uuid:=auth.uid(); org_id uuid; sub public.platform_subscriptions%rowtype;
begin
  select organization_id into org_id from public.initial_merchant_onboardings where user_id=caller;
  if caller is null or not public.platform_user_is_active() or not exists(select 1 from auth.users where id=caller and email_confirmed_at is not null)
    or org_id is null or not exists(select 1 from public.organization_members where organization_id=org_id and user_id=caller and role in ('owner','admin')) then raise exception 'Verified active organization billing owner required'; end if;
  select * into sub from public.platform_subscriptions where organization_id=org_id and billing_provider='paypal'
   and status in ('active','past_due') order by started_at desc,created_at desc limit 1;
  if not found then raise exception 'No manageable paid subscription exists'; end if;
  if sub.external_subscription_id is null or sub.current_period_ends_at is null then raise exception 'Provider subscription is not fully configured'; end if;
  return jsonb_build_object('subscription_id',sub.id,'provider_code',sub.billing_provider,'external_subscription_id',sub.external_subscription_id,
   'status',sub.status,'cancel_at_period_end',sub.cancel_at_period_end,'current_period_ends_at',sub.current_period_ends_at,
   'can_cancel',sub.status='active' and not sub.cancel_at_period_end and sub.current_period_ends_at>now(),
   'can_reactivate',sub.status='active' and sub.cancel_at_period_end and sub.current_period_ends_at>now());
end;
$$;
revoke all on function public.merchant_subscription_control_context() from public,anon;
grant execute on function public.merchant_subscription_control_context() to authenticated;

create function public.merchant_set_subscription_cancel_at_period_end(p_cancel boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare caller uuid:=auth.uid(); org_id uuid; sub public.platform_subscriptions%rowtype;
begin
  select organization_id into org_id from public.initial_merchant_onboardings where user_id=caller;
  if caller is null or not public.platform_user_is_active() or not exists(select 1 from auth.users where id=caller and email_confirmed_at is not null)
    or org_id is null or not exists(select 1 from public.organization_members where organization_id=org_id and user_id=caller and role in ('owner','admin')) then raise exception 'Verified active organization billing owner required'; end if;
  select * into sub from public.platform_subscriptions where organization_id=org_id and billing_provider='paypal' and status='active'
    order by started_at desc,created_at desc limit 1 for update;
  if not found or sub.external_subscription_id is null or sub.current_period_ends_at<=now() then raise exception 'No current PayPal subscription can be changed'; end if;
  if p_cancel and sub.cancel_at_period_end then return; end if;
  if not p_cancel and not sub.cancel_at_period_end then raise exception 'Subscription is not scheduled to cancel'; end if;
  update public.platform_subscriptions set cancel_at_period_end=p_cancel,updated_at=now() where id=sub.id;
  insert into public.platform_audit_logs(actor_user_id,action,target_type,target_id,metadata)
   values(caller,case when p_cancel then 'subscription.cancel_scheduled' else 'subscription.reactivated' end,'plan',sub.id::text,
    jsonb_build_object('provider','paypal','current_period_ends_at',sub.current_period_ends_at));
end;
$$;
revoke all on function public.merchant_set_subscription_cancel_at_period_end(boolean) from public,anon;
grant execute on function public.merchant_set_subscription_cancel_at_period_end(boolean) to authenticated;

create function public.merchant_billing_receipt(p_transaction_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare caller uuid:=auth.uid(); org_id uuid; result jsonb;
begin
  select organization_id into org_id from public.initial_merchant_onboardings where user_id=caller;
  if caller is null or not public.platform_user_is_active() or not exists(select 1 from auth.users where id=caller and email_confirmed_at is not null)
    or org_id is null or not exists(select 1 from public.organization_members where organization_id=org_id and user_id=caller) then raise exception 'Verified active merchant organization required'; end if;
  select jsonb_build_object('invoice_number',t.invoice_number,'transaction_type',t.transaction_type,'status',t.status,'amount_minor',t.amount_minor,
    'currency',t.currency,'description',t.description,'created_at',t.created_at,'settled_at',t.settled_at,'plan_name',p.name,'billing_period',coalesce(t.metadata->>'period',s.billing_period),
    'organization_name',o.name,'organization_id',o.id)
   into result from public.billing_transactions t join public.platform_subscriptions s on s.id=t.subscription_id
   join public.platform_plans p on p.id=case when t.metadata->>'plan_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then (t.metadata->>'plan_id')::uuid else s.plan_id end
   join public.organizations o on o.id=t.organization_id
   where t.id=p_transaction_id and t.organization_id=org_id;
  if result is null then raise exception 'Billing receipt not found'; end if;
  return result;
end;
$$;
revoke all on function public.merchant_billing_receipt(uuid) from public,anon;
grant execute on function public.merchant_billing_receipt(uuid) to authenticated;

create function public.platform_list_subscription_provider_plans() returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.platform_require_admin();
  return query select jsonb_build_object('provider_code',s.provider_code,'display_name',p.display_name,'plan_code',pl.code,
    'plan_name',pl.name,'billing_period',s.billing_period,'external_plan_id',s.external_plan_id,'mapping_status',s.status,
    'provider_status',p.status,'updated_at',s.updated_at)
   from public.subscription_provider_plans s join public.platform_subscription_provider_status p using(provider_code)
   join public.platform_plans pl on pl.id=s.plan_id order by p.display_name,pl.monthly_price_minor,s.billing_period;
end;
$$;
revoke all on function public.platform_list_subscription_provider_plans() from public,anon;
grant execute on function public.platform_list_subscription_provider_plans() to authenticated;

create function public.guard_billing_transaction_append_only() returns trigger
language plpgsql set search_path = '' as $$
begin raise exception 'Subscription billing transactions are append-only'; end;
$$;
revoke all on function public.guard_billing_transaction_append_only() from public,anon,authenticated;
create trigger billing_transactions_append_only before update or delete on public.billing_transactions
for each row execute function public.guard_billing_transaction_append_only();

create function public.platform_save_plan_v2(p_plan_id uuid,p_code text,p_name text,p_description text,p_currency text,
 p_monthly_price_minor bigint,p_annual_price_minor bigint,p_monthly_price_label text,p_annual_price_label text,
 p_quote_only boolean,p_limits_configurable boolean,p_entitlements jsonb,p_active boolean)
returns uuid language plpgsql security definer set search_path = '' as $$
declare caller uuid:=auth.uid(); saved_id uuid; existing_code text;
begin
  perform public.platform_require_super_admin();
  if p_code !~ '^[a-z][a-z0-9_-]{1,47}$' or char_length(trim(p_name)) not between 2 and 80 or char_length(coalesce(p_description,''))>500
   or p_currency<>'USD' or p_monthly_price_minor<0 or p_annual_price_minor<0 or p_monthly_price_minor>100000000 or p_annual_price_minor>100000000
   or p_annual_price_minor<>p_monthly_price_minor*10 or char_length(coalesce(p_monthly_price_label,'')) not between 1 and 40
   or (p_code='business' and (p_name<>'Business' or p_monthly_price_minor<>1900 or p_annual_price_minor<>19000 or p_monthly_price_label<>'$19' or p_annual_price_label<>'$190' or p_quote_only or p_limits_configurable))
   or (p_code='professional' and (p_name<>'Professional' or p_monthly_price_minor<>4900 or p_annual_price_minor<>49000 or p_monthly_price_label<>'$49' or p_annual_price_label<>'$490' or p_quote_only or p_limits_configurable))
   or (p_code='enterprise' and (p_name<>'Enterprise' or p_monthly_price_minor<>14900 or p_annual_price_minor<>149000 or p_monthly_price_label<>'From $149' or p_annual_price_label<>'From $1,490' or not p_quote_only or not p_limits_configurable))
   or char_length(coalesce(p_annual_price_label,'')) not between 1 and 40 or jsonb_typeof(p_entitlements)<>'object'
   or jsonb_typeof(p_entitlements->'limits')<>'object' or jsonb_typeof(p_entitlements->'features')<>'object'
   or coalesce(p_entitlements #>> '{limits,stores}','') !~ '^[0-9]+$'
   or coalesce(p_entitlements #>> '{limits,products}','') !~ '^[0-9]+$'
   or coalesce(p_entitlements #>> '{limits,staff}','') !~ '^[0-9]+$'
   or (p_quote_only and (p_monthly_price_label not ilike 'From %' or p_annual_price_label not ilike 'From %'))
  then raise exception 'Invalid plan configuration or annual pricing (annual must equal ten monthly payments)'; end if;
  select code into existing_code from public.platform_plans where id=p_plan_id;
  if p_plan_id is null then
    if p_code='starter' then raise exception 'Starter is a permanent seeded plan'; end if;
    insert into public.platform_plans(code,name,description,currency,monthly_price_minor,annual_price_minor,entitlements,active,created_by,
      monthly_price_label,annual_price_label,quote_only,limits_configurable)
    values(p_code,trim(p_name),coalesce(p_description,''),p_currency,p_monthly_price_minor,p_annual_price_minor,p_entitlements,p_active,caller,
      trim(p_monthly_price_label),trim(p_annual_price_label),p_quote_only,p_limits_configurable) returning id into saved_id;
  else
    if existing_code is null then raise exception 'Plan not found'; end if;
    if existing_code='starter' and (p_code<>'starter' or p_name<>'Starter' or p_currency<>'USD' or p_monthly_price_minor<>0 or p_annual_price_minor<>0
      or p_monthly_price_label<>'Free' or p_annual_price_label<>'Free' or not p_active or p_quote_only) then raise exception 'Starter remains permanently free and active'; end if;
    if exists(select 1 from public.platform_subscriptions s where s.plan_id=p_plan_id and s.status in ('active','trialing','past_due')
      and (s.billing_amount_minor is not null and s.billing_amount_minor<>case s.billing_period when 'year' then p_annual_price_minor else p_monthly_price_minor end))
    then raise exception 'Active subscription price snapshots must be reconciled before changing this plan price'; end if;
    update public.platform_plans set code=p_code,name=trim(p_name),description=coalesce(p_description,''),currency=p_currency,
      monthly_price_minor=p_monthly_price_minor,annual_price_minor=p_annual_price_minor,entitlements=p_entitlements,active=p_active,
      monthly_price_label=trim(p_monthly_price_label),annual_price_label=trim(p_annual_price_label),quote_only=p_quote_only,
      limits_configurable=p_limits_configurable,updated_at=now() where id=p_plan_id returning id into saved_id;
  end if;
  insert into public.platform_audit_logs(actor_user_id,action,target_type,target_id,metadata)
   values(caller,'plan.saved','plan',saved_id::text,jsonb_build_object('code',p_code,'active',p_active,'monthly_price_minor',p_monthly_price_minor,
     'annual_price_minor',p_annual_price_minor,'quote_only',p_quote_only));
  return saved_id;
end;
$$;
revoke all on function public.platform_save_plan_v2(uuid,text,text,text,text,bigint,bigint,text,text,boolean,boolean,jsonb,boolean) from public,anon;
grant execute on function public.platform_save_plan_v2(uuid,text,text,text,text,bigint,bigint,text,text,boolean,boolean,jsonb,boolean) to authenticated;

create function public.platform_set_subscription_provider_status(p_provider_code text,p_status text,p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare caller uuid:=auth.uid(); current_status text;
begin
  perform public.platform_require_super_admin();
  if p_status not in ('live_and_verified','sandbox_tested','awaiting_credentials','awaiting_provider_approval','partnership_required','under_development','unsupported')
   or char_length(trim(coalesce(p_reason,''))) not between 5 and 500 then raise exception 'Provider status and audit reason are required'; end if;
  select status into current_status from public.platform_subscription_provider_status where provider_code=p_provider_code for update;
  if current_status is null then raise exception 'Subscription provider not found'; end if;
  if p_status='live_and_verified' then raise exception 'Live recurring billing is disabled in this environment; sandbox readiness only'; end if;
  update public.platform_subscription_provider_status set status=p_status,updated_at=now() where provider_code=p_provider_code;
  insert into public.platform_audit_logs(actor_user_id,action,target_type,target_id,metadata)
   values(caller,'subscription.provider_status_changed','system',p_provider_code,jsonb_build_object('from',current_status,'to',p_status,'reason',trim(p_reason)));
end;
$$;
revoke all on function public.platform_set_subscription_provider_status(text,text,text) from public,anon;
grant execute on function public.platform_set_subscription_provider_status(text,text,text) to authenticated;

create or replace function public.platform_list_plans() returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.platform_require_admin();
  return query select jsonb_build_object('id',p.id,'code',p.code,'name',p.name,'description',p.description,'currency',p.currency,
    'monthly_price_minor',p.monthly_price_minor,'annual_price_minor',p.annual_price_minor,'monthly_price_label',p.monthly_price_label,
    'annual_price_label',p.annual_price_label,'quote_only',p.quote_only,'limits_configurable',p.limits_configurable,
    'entitlements',p.entitlements,'active',p.active,
    'subscription_count',(select count(*) from public.platform_subscriptions s where s.plan_id=p.id))
   from public.platform_plans p order by p.created_at;
end;
$$;
revoke all on function public.platform_list_plans() from public,anon;
grant execute on function public.platform_list_plans() to authenticated;

create or replace function public.platform_list_subscriptions() returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.platform_require_admin();
  return query select jsonb_build_object('id',s.id,'organization_id',s.organization_id,'organization_name',o.name,'plan_id',p.id,'plan_name',p.name,
    'status',s.status,'assignment_type',s.assignment_type,'assignment_reason',s.assignment_reason,'entitlement_expires_at',s.entitlement_expires_at,
    'billing_provider',s.billing_provider,'external_subscription_id',s.external_subscription_id,'started_at',s.started_at,
    'current_period_ends_at',s.current_period_ends_at,'cancelled_at',s.cancelled_at,'billing_period',s.billing_period,
    'billing_amount_minor',s.billing_amount_minor,'billing_currency',s.billing_currency,'cancel_at_period_end',s.cancel_at_period_end,
    'grace_period_ends_at',s.grace_period_ends_at)
   from public.platform_subscriptions s join public.organizations o on o.id=s.organization_id join public.platform_plans p on p.id=s.plan_id
   order by s.created_at desc limit 500;
end;
$$;
revoke all on function public.platform_list_subscriptions() from public,anon;
grant execute on function public.platform_list_subscriptions() to authenticated;

comment on table public.billing_transactions is 'Append-only subscription billing transactions and invoice references; separate from customer store orders and payment ledger.';
comment on table public.billing_checkout_intents is 'Idempotent subscription checkout state; never represents a customer store purchase.';
comment on table public.platform_subscription_provider_status is 'Recurring subscription provider capability and readiness; distinct from one-time payment acceptance.';
