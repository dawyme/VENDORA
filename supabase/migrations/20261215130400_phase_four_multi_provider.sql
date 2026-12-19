-- Phase 4 multi-provider extension: provider catalog, external wallet catalog,
-- encrypted merchant credentials, merchant wallet activation, settlement records,
-- Admin Provider Directory, and catalog-aware replacements for Phase 4 RPCs.
--
-- Security model:
--   * The catalog is metadata only. A provider is not live because it is listed.
--   * Merchant credentials are AES-256-GCM envelopes created server-side; the
--     database stores ciphertext only and no client role can select the envelope.
--   * Buyer checkout sees only eligible, enabled, published methods.
--   * Only verified provider webhooks processed by service_role can mark paid.
--   * Browser redirects, wallet callbacks and query strings never write paid state.

create table public.payment_provider_catalog (
  code text primary key check (code ~ '^[a-z][a-z0-9_.-]{1,59}$'),
  display_name text not null check (char_length(trim(display_name)) between 2 and 120),
  provider_kind text not null check (provider_kind in (
    'gateway','card_processor','digital_wallet','mobile_wallet','bank_wallet','bank_gateway',
    'bill_payment_psp','payment_psp','e_money_issuer','qr_payment','regional_system',
    'payout_platform','payment_system_operator','card_wallet','mobile_money','simulator',
    'internal_wallet_placeholder'
  )),
  region text not null check (region in ('caribbean','international','internal')),
  merchant_countries text[] not null default array[]::text[],
  customer_countries text[] not null default array[]::text[],
  currencies text[] not null default array[]::text[],
  payment_methods text[] not null default array[]::text[],
  flows text[] not null default array[]::text[],
  refund_support text not null default 'unknown',
  settlement_support text not null default 'unknown',
  sandbox_access text not null default 'unknown',
  production_access text not null default 'unknown',
  integration_status text not null check (integration_status in (
    'live_and_verified','sandbox_tested','awaiting_credentials','awaiting_provider_approval',
    'partnership_required','under_development','unavailable_or_discontinued'
  )),
  adapter_profile text not null default 'none',
  webhook_profile text not null default 'none',
  session_profile text not null default 'none',
  docs_url text not null check (char_length(docs_url) between 1 and 500),
  regulatory_url text,
  onboarding text not null default '',
  dependencies text not null default '',
  notes text not null default '',
  health_status text not null default 'unconfigured' check (health_status in ('healthy','degraded','unconfigured','unavailable')),
  last_health_checked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (integration_status <> 'live_and_verified' or (adapter_profile <> 'none' and webhook_profile <> 'none')),
  check (code <> 'vendora_internal_wallet' or integration_status = 'unavailable_or_discontinued')
);
alter table public.payment_provider_catalog enable row level security;
revoke all on public.payment_provider_catalog from public, anon, authenticated;

alter table public.payment_provider_catalog add constraint payment_provider_catalog_live_requires_session_profile
  check (integration_status <> 'live_and_verified' or session_profile <> 'none');

create table public.wallet_methods (
  code text primary key references public.payment_provider_catalog(code),
  display_name text not null,
  provider_code text not null references public.payment_provider_catalog(code),
  wallet_kind text not null,
  region text not null,
  merchant_countries text[] not null default array[]::text[],
  customer_countries text[] not null default array[]::text[],
  currencies text[] not null default array[]::text[],
  flows text[] not null default array[]::text[],
  refund_support text not null default 'unknown',
  integration_status text not null,
  requires_processor boolean not null default false,
  processor_codes text[] not null default array[]::text[],
  docs_url text not null,
  notes text not null default '',
  created_at timestamptz not null default now()
);
alter table public.wallet_methods enable row level security;
revoke all on public.wallet_methods from public, anon, authenticated;

create table public.merchant_payment_preferences (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  merchant_country text not null default 'TT' check (merchant_country ~ '^[A-Z]{2}$'),
  default_currency text not null default 'USD' check (default_currency ~ '^[A-Z]{3}$'),
  test_mode_enabled boolean not null default true,
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table public.merchant_payment_preferences enable row level security;
revoke all on public.merchant_payment_preferences from public, anon, authenticated;

create table public.merchant_payment_provider_connections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  provider_code text not null references public.payment_provider_catalog(code),
  mode text not null check (mode in ('test','live')),
  status text not null check (status in (
    'live_and_verified','sandbox_tested','awaiting_credentials','awaiting_provider_approval',
    'partnership_required','under_development','unavailable_or_discontinued'
  )),
  enabled boolean not null default false,
  display_name text not null default 'Payment provider' check (char_length(trim(display_name)) between 2 and 80),
  currencies text[] not null default array['USD']::text[],
  credentials_encrypted jsonb not null default '{}'::jsonb,
  webhook_secret_encrypted jsonb not null default '{}'::jsonb,
  credential_hint text not null default '',
  webhook_secret_hint text not null default '',
  settlement_currency text,
  settlement_reference text,
  last_sandbox_test_at timestamptz,
  last_sandbox_test_result text,
  live_verified_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, provider_code, mode),
  check (jsonb_typeof(credentials_encrypted) = 'object'),
  check (jsonb_typeof(webhook_secret_encrypted) = 'object'),
  check (credentials_encrypted = '{}'::jsonb or (
    credentials_encrypted ? 'ciphertext' and credentials_encrypted ? 'nonce' and
    credentials_encrypted ? 'tag' and credentials_encrypted ? 'keyVersion' and
    not (credentials_encrypted ? 'apiKey' or credentials_encrypted ? 'apiSecret' or credentials_encrypted ? 'clientSecret')
  )),
  check (webhook_secret_encrypted = '{}'::jsonb or (
    webhook_secret_encrypted ? 'ciphertext' and webhook_secret_encrypted ? 'nonce' and
    webhook_secret_encrypted ? 'tag' and webhook_secret_encrypted ? 'keyVersion'
  )),
  check (not enabled or credentials_encrypted <> '{}'::jsonb),
  check (not enabled or webhook_secret_encrypted <> '{}'::jsonb),
  check (mode <> 'live' or status = 'live_and_verified')
);
create index merchant_payment_provider_connections_org_idx on public.merchant_payment_provider_connections(organization_id);
alter table public.merchant_payment_provider_connections enable row level security;
revoke all on public.merchant_payment_provider_connections from public, anon, authenticated;

create table public.merchant_wallet_methods (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  provider_code text not null references public.payment_provider_catalog(code),
  wallet_code text not null references public.wallet_methods(code),
  enabled boolean not null default false,
  currencies text[] not null default array[]::text[],
  configuration jsonb not null default '{}'::jsonb check (jsonb_typeof(configuration) = 'object'),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, provider_code, wallet_code)
);
alter table public.merchant_wallet_methods enable row level security;
revoke all on public.merchant_wallet_methods from public, anon, authenticated;

create table public.payment_provider_settlements (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  connection_id uuid references public.merchant_payment_provider_connections(id) on delete set null,
  provider_code text not null,
  mode text not null check (mode in ('test','live')),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  gross_minor bigint not null check (gross_minor >= 0),
  fee_minor bigint not null default 0 check (fee_minor >= 0),
  net_minor bigint not null check (net_minor >= 0),
  settlement_reference text not null check (char_length(trim(settlement_reference)) between 1 and 255),
  period_start timestamptz,
  period_end timestamptz,
  status text not null default 'reported' check (status in ('reported','matched','discrepancy')),
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now(),
  unique (provider_code, settlement_reference)
);
create index payment_provider_settlements_org_idx on public.payment_provider_settlements(organization_id, created_at desc);
alter table public.payment_provider_settlements enable row level security;
revoke all on public.payment_provider_settlements from public, anon, authenticated;

create table public.payment_provider_directory_events (
  id uuid primary key default gen_random_uuid(),
  provider_code text not null references public.payment_provider_catalog(code),
  previous_status text not null,
  new_status text not null,
  reason text not null check (char_length(trim(reason)) between 3 and 500),
  actor_user_id uuid references auth.users(id) on delete set null,
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now()
);
alter table public.payment_provider_directory_events enable row level security;
revoke all on public.payment_provider_directory_events from public, anon, authenticated;

create function public.payment_provider_settlements_append_only() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'Table payment_provider_settlements is append-only';
end;
$$;
create trigger payment_provider_settlements_no_mutation
before update or delete on public.payment_provider_settlements
for each row execute function public.payment_provider_settlements_append_only();

create function public.payment_provider_directory_events_append_only() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'Table payment_provider_directory_events is append-only';
end;
$$;
create trigger payment_provider_directory_events_no_mutation
before update or delete on public.payment_provider_directory_events
for each row execute function public.payment_provider_directory_events_append_only();

-- Extend reconciliation finding types for append-only provider settlements.
do $$
begin
  if exists (
    select 1 from pg_constraint
    where conname = 'reconciliation_findings_finding_type_check'
      and conrelid = 'public.reconciliation_findings'::regclass
  ) then
    alter table public.reconciliation_findings
      drop constraint reconciliation_findings_finding_type_check;
  end if;
end
$$;
alter table public.reconciliation_findings
  add constraint reconciliation_findings_finding_type_check
  check (finding_type in (
    'paid_order_without_transaction', 'transaction_without_processed_webhook',
    'amount_mismatch', 'duplicate_provider_reference', 'orphaned_payment_session',
    'provider_settlement_mismatch'
  ));

-- Widen the original two-provider check constraints without rewriting history.
do $$
declare r record;
begin
  for r in
    select c.conrelid::regclass::text as table_name, c.conname
    from pg_constraint c
    where c.contype = 'c'
      and c.conrelid in (
        'public.payment_provider_configs'::regclass,
        'public.checkout_sessions'::regclass,
        'public.payment_sessions'::regclass,
        'public.refunds'::regclass,
        'public.payment_webhook_events'::regclass,
        'public.payment_webhook_deliveries'::regclass
      )
      and pg_get_constraintdef(c.oid) like '%sandbox%'
  loop
    execute format('alter table %s drop constraint %I', r.table_name, r.conname);
  end loop;
end
$$;

alter table public.payment_provider_configs
  add constraint payment_provider_configs_provider_code_check
  check (provider_code ~ '^[a-z][a-z0-9_.-]{1,59}$');
alter table public.checkout_sessions
  add constraint checkout_sessions_provider_code_check
  check (provider_code is null or provider_code ~ '^[a-z][a-z0-9_.-]{1,59}$');
alter table public.payment_sessions
  add constraint payment_sessions_provider_code_check
  check (provider_code ~ '^[a-z][a-z0-9_.-]{1,59}$');
alter table public.refunds
  add constraint refunds_provider_code_check
  check (provider_code is null or provider_code ~ '^[a-z][a-z0-9_.-]{1,59}$');
alter table public.payment_webhook_events
  add constraint payment_webhook_events_provider_code_check
  check (provider_code ~ '^[a-z][a-z0-9_.-]{1,59}$');
alter table public.payment_webhook_deliveries
  add constraint payment_webhook_deliveries_provider_code_check
  check (provider_code ~ '^[a-z][a-z0-9_.-]{1,59}$');

alter table public.payment_provider_configs add column if not exists connection_id uuid references public.merchant_payment_provider_connections(id) on delete set null;
alter table public.checkout_sessions add column if not exists wallet_code text;
alter table public.checkout_sessions add column if not exists flow_type text;
alter table public.checkout_sessions add column if not exists connection_id uuid;
alter table public.checkout_sessions add column if not exists customer_country text;
alter table public.payment_sessions add column if not exists wallet_code text;
alter table public.payment_sessions add column if not exists flow_type text;
alter table public.payment_sessions add column if not exists connection_id uuid;
alter table public.payment_sessions add column if not exists provider_mode text;
alter table public.payment_sessions add column if not exists customer_country text;
alter table public.payment_transactions add column if not exists wallet_code text;
alter table public.payment_transactions add column if not exists flow_type text;
alter table public.payment_transactions add column if not exists provider_mode text;
alter table public.payment_transactions add column if not exists settlement_reference text;
alter table public.payment_transactions add column if not exists connection_id uuid;
alter table public.refunds add column if not exists connection_id uuid;
alter table public.refunds add column if not exists wallet_code text;
alter table public.payment_webhook_events add column if not exists connection_id uuid;
alter table public.payment_webhook_deliveries add column if not exists connection_id uuid;

alter table public.commerce_audit_logs drop constraint if exists commerce_audit_logs_entity_type_check;
alter table public.commerce_audit_logs add constraint commerce_audit_logs_entity_type_check
check (entity_type in (
  'product','variant','product_option','product_image','inventory','customer','order',
  'payment','refund','shipping','fulfilment','checkout','reconciliation',
  'provider_connection','wallet_method','provider_settlement'
));

-- Helper: a provider is ready only when a matching enabled merchant connection
-- and a server-verifiable webhook profile exist. The sandbox simulator is a
-- special non-live case; all other providers require encrypted credentials.
create or replace function public.merchant_provider_connection_ready(p_organization_id uuid, p_provider_code text, p_mode text)
returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.merchant_payment_provider_connections c
    join public.payment_provider_catalog d on d.code = c.provider_code
    where c.organization_id = p_organization_id
      and c.provider_code = p_provider_code
      and c.mode = p_mode
      and c.enabled
      and c.status not in ('unavailable_or_discontinued','partnership_required','under_development')
      and d.adapter_profile <> 'none'
      and d.webhook_profile <> 'none'
      and d.session_profile <> 'none'
  ) or (p_provider_code = 'sandbox' and p_mode = 'test');
$$;
revoke all on function public.merchant_provider_connection_ready(uuid, text, text) from public, anon, authenticated;
grant execute on function public.merchant_provider_connection_ready(uuid, text, text) to service_role;

create or replace function public.save_merchant_payment_preferences(
  p_organization_id uuid, p_merchant_country text, p_default_currency text, p_test_mode_enabled boolean
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid(); saved_id uuid;
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if upper(trim(coalesce(p_merchant_country,''))) !~ '^[A-Z]{2}$' then raise exception 'Merchant country must be a two-letter ISO code'; end if;
  if upper(trim(coalesce(p_default_currency,''))) !~ '^[A-Z]{3}$' then raise exception 'Default currency must be a three-letter ISO code'; end if;
  insert into public.merchant_payment_preferences (organization_id, merchant_country, default_currency, test_mode_enabled, updated_by)
  values (p_organization_id, upper(trim(p_merchant_country)), upper(trim(p_default_currency)), coalesce(p_test_mode_enabled,true), caller)
  on conflict (organization_id) do update set
    merchant_country = excluded.merchant_country, default_currency = excluded.default_currency,
    test_mode_enabled = excluded.test_mode_enabled, updated_by = caller, updated_at = now()
  returning organization_id into saved_id;
  return saved_id;
end;
$$;
revoke all on function public.save_merchant_payment_preferences(uuid, text, text, boolean) from public, anon;
grant execute on function public.save_merchant_payment_preferences(uuid, text, text, boolean) to authenticated;

create or replace function public.get_merchant_payment_preferences(p_organization_id uuid)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'merchant_country', coalesce(p.merchant_country,'TT'),
    'default_currency', coalesce(p.default_currency,'USD'),
    'test_mode_enabled', coalesce(p.test_mode_enabled,true)
  ) from (select 1) x
  left join public.merchant_payment_preferences p on p.organization_id = p_organization_id
  where exists (select 1 from public.organization_members m where m.organization_id = p_organization_id and m.user_id = (select auth.uid()))
$$;
revoke all on function public.get_merchant_payment_preferences(uuid) from public, anon;
grant execute on function public.get_merchant_payment_preferences(uuid) to authenticated;

create or replace function public.save_merchant_provider_connection(
  p_organization_id uuid, p_provider_code text, p_mode text, p_enabled boolean,
  p_display_name text, p_currencies text[], p_credentials_encrypted jsonb,
  p_webhook_secret_encrypted jsonb, p_credential_hint text, p_webhook_secret_hint text,
  p_settlement_currency text, p_actor_user_id uuid
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  clean_code text := trim(coalesce(p_provider_code,''));
  clean_mode text := trim(coalesce(p_mode,'test'));
  clean_name text := trim(coalesce(p_display_name,'Payment provider'));
  catalog_row public.payment_provider_catalog%rowtype;
  currencies text[] := array[]::text[];
  c text;
  saved_id uuid;
begin
  if p_actor_user_id is null or not exists (
    select 1 from public.organization_members m
    where m.organization_id = p_organization_id and m.user_id = p_actor_user_id and m.role in ('owner','admin')
  ) then raise exception 'Only an owner/admin can save provider credentials'; end if;
  select * into catalog_row from public.payment_provider_catalog where code = clean_code;
  if not found then raise exception 'Unknown payment provider'; end if;
  if catalog_row.integration_status in ('unavailable_or_discontinued','partnership_required','under_development') then
    raise exception 'This provider is not available for merchant connection';
  end if;
  if clean_mode not in ('test','live') then raise exception 'Invalid provider mode'; end if;
  if clean_mode = 'live' and (catalog_row.integration_status <> 'live_and_verified' or catalog_row.session_profile = 'none') then
    raise exception 'Live mode requires a live-and-verified provider directory status with a session profile';
  end if;
  if char_length(clean_name) not between 2 and 80 then raise exception 'Display name must be 2–80 characters'; end if;
  if coalesce(array_length(p_currencies,1),0) not between 1 and 20 then raise exception 'Configure 1–20 currencies'; end if;
  foreach c in array p_currencies loop
    c := upper(trim(coalesce(c,'')));
    if c !~ '^[A-Z]{3}$' then raise exception 'Currencies must be 3-letter ISO codes'; end if;
    if not (c = any(currencies)) then currencies := array_append(currencies,c); end if;
  end loop;
  if p_credentials_encrypted is null or jsonb_typeof(p_credentials_encrypted) <> 'object' then raise exception 'Invalid encrypted credential envelope'; end if;
  if p_webhook_secret_encrypted is null or jsonb_typeof(p_webhook_secret_encrypted) <> 'object' then raise exception 'Invalid encrypted webhook-secret envelope'; end if;

  insert into public.merchant_payment_provider_connections (
    organization_id, provider_code, mode, status, enabled, display_name, currencies,
    credentials_encrypted, webhook_secret_encrypted, credential_hint, webhook_secret_hint,
    settlement_currency, created_by, updated_by
  ) values (
    p_organization_id, clean_code, clean_mode, catalog_row.integration_status, coalesce(p_enabled,false),
    clean_name, currencies, p_credentials_encrypted, p_webhook_secret_encrypted,
    left(coalesce(p_credential_hint,''),80), left(coalesce(p_webhook_secret_hint,''),80),
    nullif(upper(trim(coalesce(p_settlement_currency,''))),''), p_actor_user_id, p_actor_user_id
  ) on conflict (organization_id, provider_code, mode) do update set
    status = excluded.status, enabled = excluded.enabled, display_name = excluded.display_name,
    currencies = excluded.currencies, credentials_encrypted = excluded.credentials_encrypted,
    webhook_secret_encrypted = excluded.webhook_secret_encrypted, credential_hint = excluded.credential_hint,
    webhook_secret_hint = excluded.webhook_secret_hint, settlement_currency = excluded.settlement_currency,
    updated_by = p_actor_user_id, updated_at = now()
  returning id into saved_id;

  insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (p_organization_id, p_actor_user_id, 'provider.connection_saved', 'provider_connection', saved_id,
    jsonb_build_object('provider', clean_code, 'mode', clean_mode, 'enabled', coalesce(p_enabled,false), 'currencies', currencies));
  return saved_id;
end;
$$;
revoke all on function public.save_merchant_provider_connection(uuid, text, text, boolean, text, text[], jsonb, jsonb, text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.save_merchant_provider_connection(uuid, text, text, boolean, text, text[], jsonb, jsonb, text, text, text, uuid) to service_role;

create or replace function public.get_merchant_provider_connections(p_organization_id uuid)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id, 'provider_code', c.provider_code, 'mode', c.mode, 'status', c.status,
    'enabled', c.enabled, 'display_name', c.display_name, 'currencies', c.currencies,
    'credential_hint', c.credential_hint, 'webhook_secret_hint', c.webhook_secret_hint,
    'settlement_currency', c.settlement_currency, 'last_sandbox_test_at', c.last_sandbox_test_at,
    'last_sandbox_test_result', c.last_sandbox_test_result, 'live_verified_at', c.live_verified_at,
    'refund_support', d.refund_support, 'settlement_support', d.settlement_support,
    'integration_status', d.integration_status, 'adapter_profile', d.adapter_profile,
    'webhook_profile', d.webhook_profile, 'docs_url', d.docs_url, 'dependencies', d.dependencies
  ) order by c.provider_code, c.mode), '[]'::jsonb)
  from public.merchant_payment_provider_connections c
  join public.payment_provider_catalog d on d.code = c.provider_code
  where c.organization_id = p_organization_id
    and exists (select 1 from public.organization_members m where m.organization_id = p_organization_id and m.user_id = (select auth.uid()))
$$;
revoke all on function public.get_merchant_provider_connections(uuid) from public, anon;
grant execute on function public.get_merchant_provider_connections(uuid) to authenticated;

create or replace function public.get_payment_provider_credentials(p_connection_id uuid, p_provider_code text)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c public.merchant_payment_provider_connections%rowtype;
begin
  select * into c from public.merchant_payment_provider_connections
  where id = p_connection_id and provider_code = p_provider_code and enabled;
  if not found then return null; end if;
  return jsonb_build_object(
    'connection_id', c.id, 'organization_id', c.organization_id, 'provider_code', c.provider_code,
    'mode', c.mode, 'status', c.status, 'credentials_encrypted', c.credentials_encrypted,
    'webhook_secret_encrypted', c.webhook_secret_encrypted, 'settlement_currency', c.settlement_currency
  );
end;
$$;
revoke all on function public.get_payment_provider_credentials(uuid, text) from public, anon, authenticated;
grant execute on function public.get_payment_provider_credentials(uuid, text) to service_role;

create or replace function public.mark_merchant_provider_connection_tested(
  p_connection_id uuid, p_ok boolean, p_message text, p_actor_user_id uuid
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c public.merchant_payment_provider_connections%rowtype;
begin
  select * into c from public.merchant_payment_provider_connections where id = p_connection_id for update;
  if not found then raise exception 'Provider connection not found'; end if;
  if p_actor_user_id is null or not exists (
    select 1 from public.organization_members m
    where m.organization_id = c.organization_id and m.user_id = p_actor_user_id and m.role in ('owner','admin')
  ) then raise exception 'Only an owner/admin of this connection may record a provider test'; end if;
  update public.merchant_payment_provider_connections
  set last_sandbox_test_at = now(), last_sandbox_test_result = left(coalesce(p_message,''),300),
      status = case when coalesce(p_ok,false) and mode = 'test' then 'sandbox_tested' else status end,
      updated_by = p_actor_user_id, updated_at = now()
  where id = c.id;
  insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (c.organization_id, p_actor_user_id, 'provider.sandbox_tested', 'provider_connection', c.id,
    jsonb_build_object('provider', c.provider_code, 'mode', c.mode, 'ok', coalesce(p_ok,false), 'message', left(coalesce(p_message,''),300)));
  return jsonb_build_object('connection_id', c.id, 'ok', coalesce(p_ok,false), 'message', left(coalesce(p_message,''),300));
end;
$$;
revoke all on function public.mark_merchant_provider_connection_tested(uuid, boolean, text, uuid) from public, anon, authenticated;
grant execute on function public.mark_merchant_provider_connection_tested(uuid, boolean, text, uuid) to service_role;

create or replace function public.save_merchant_wallet_method(
  p_organization_id uuid, p_provider_code text, p_wallet_code text,
  p_enabled boolean, p_currencies text[], p_configuration jsonb
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  w public.wallet_methods%rowtype;
  currencies text[] := array[]::text[];
  c text;
  saved_id uuid;
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  select * into w from public.wallet_methods where code = trim(coalesce(p_wallet_code,''));
  if not found then raise exception 'Unknown wallet method'; end if;
  if not exists (select 1 from public.payment_provider_configs c where c.organization_id = p_organization_id and c.provider_code = p_provider_code and c.enabled) then
    raise exception 'Enable the underlying provider before activating a wallet';
  end if;
  if coalesce(array_length(p_currencies,1),0) not between 1 and 20 then raise exception 'Configure 1–20 currencies'; end if;
  foreach c in array p_currencies loop
    c := upper(trim(coalesce(c,'')));
    if c !~ '^[A-Z]{3}$' then raise exception 'Currencies must be 3-letter ISO codes'; end if;
    if not (c = any(currencies)) then currencies := array_append(currencies,c); end if;
  end loop;
  insert into public.merchant_wallet_methods (
    organization_id, provider_code, wallet_code, enabled, currencies, configuration, created_by, updated_by
  ) values (
    p_organization_id, trim(p_provider_code), w.code, coalesce(p_enabled,false), currencies,
    coalesce(p_configuration,'{}'::jsonb), caller, caller
  ) on conflict (organization_id, provider_code, wallet_code) do update set
    enabled = excluded.enabled, currencies = excluded.currencies, configuration = excluded.configuration,
    updated_by = caller, updated_at = now()
  returning id into saved_id;
  insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (p_organization_id, caller, 'wallet.method_saved', 'wallet_method', saved_id,
    jsonb_build_object('provider', p_provider_code, 'wallet', w.code, 'enabled', coalesce(p_enabled,false), 'currencies', currencies));
  return saved_id;
end;
$$;
revoke all on function public.save_merchant_wallet_method(uuid, text, text, boolean, text[], jsonb) from public, anon;
grant execute on function public.save_merchant_wallet_method(uuid, text, text, boolean, text[], jsonb) to authenticated;

create or replace function public.get_published_wallet_methods(p_store_slug text)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when s.id is null or s.status <> 'published' or exists (
      select 1 from public.organization_controls c where c.organization_id = s.organization_id and c.status = 'suspended'
    ) then '[]'::jsonb else coalesce((
      select jsonb_agg(jsonb_build_object(
        'code', w.code, 'name', w.display_name, 'provider_code', m.provider_code,
        'kind', w.wallet_kind, 'region', w.region, 'customer_countries', w.customer_countries,
        'merchant_countries', w.merchant_countries, 'currencies', m.currencies,
        'flows', w.flows, 'refund_support', w.refund_support, 'requires_processor', w.requires_processor,
        'processor_codes', w.processor_codes, 'status', w.integration_status, 'docs_url', w.docs_url
      ) order by w.display_name)
      from public.merchant_wallet_methods m
      join public.wallet_methods w on w.code = m.wallet_code
      join public.payment_provider_configs c on c.organization_id = m.organization_id and c.provider_code = m.provider_code and c.enabled
      where m.organization_id = s.organization_id and m.enabled
    ), '[]'::jsonb) end
  from public.stores s where s.slug = p_store_slug limit 1
$$;
revoke all on function public.get_published_wallet_methods(text) from public;
grant execute on function public.get_published_wallet_methods(text) to anon, authenticated;

create or replace function public.get_published_checkout_options(p_store_slug text)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when s.id is null or s.status <> 'published' or exists (
      select 1 from public.organization_controls c where c.organization_id = s.organization_id and c.status = 'suspended'
    ) then null else jsonb_build_object(
      'store', jsonb_build_object('slug', s.slug, 'name', s.name, 'theme_key', s.theme_key,
        'primary_color', s.primary_color, 'accent_color', s.accent_color),
      'catalog', public.get_published_checkout_catalog(p_store_slug),
      'shipping_methods', public.get_published_shipping_methods(p_store_slug),
      'providers', coalesce((
        select jsonb_agg(jsonb_build_object('code', c.provider_code, 'mode', c.mode, 'display_name', c.display_name)
          order by c.provider_code)
        from public.payment_provider_configs c
        join public.payment_provider_catalog d on d.code = c.provider_code
        where c.organization_id = s.organization_id and c.enabled
          and d.adapter_profile <> 'none' and d.webhook_profile <> 'none' and d.session_profile <> 'none'
          and d.integration_status not in ('unavailable_or_discontinued','partnership_required','under_development')
      ), '[]'::jsonb),
      'wallet_methods', public.get_published_wallet_methods(p_store_slug)
    ) end
  from public.stores s where s.slug = p_store_slug limit 1
$$;
revoke all on function public.get_published_checkout_options(text) from public;
grant execute on function public.get_published_checkout_options(text) to anon, authenticated;

-- Catalog-aware provider activation. A non-sandbox provider needs a matching
-- encrypted connection; a provider cannot be enabled just from a dropdown.
create or replace function public.save_payment_provider_config(
  p_organization_id uuid, p_provider_code text, p_mode text, p_enabled boolean,
  p_display_name text, p_supported_currencies text[]
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  clean_code text := trim(coalesce(p_provider_code, ''));
  clean_mode text := trim(coalesce(p_mode, 'disabled'));
  clean_name text := trim(coalesce(p_display_name, 'Online payment'));
  currencies text[] := array[]::text[];
  c text;
  d public.payment_provider_catalog%rowtype;
  conn_id uuid;
  saved_id uuid;
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  select * into d from public.payment_provider_catalog where code = clean_code;
  if not found then raise exception 'Unknown payment provider'; end if;
  if d.integration_status in ('unavailable_or_discontinued','partnership_required','under_development') then
    raise exception 'This provider is not available for activation';
  end if;
  if clean_mode not in ('disabled', 'test', 'live') then raise exception 'Invalid provider mode'; end if;
  if clean_code = 'sandbox' and clean_mode = 'live' then raise exception 'Sandbox cannot be enabled in live mode'; end if;
  if clean_mode = 'live' and (d.integration_status <> 'live_and_verified' or d.session_profile = 'none') then
    raise exception 'Live mode requires a live-and-verified provider directory status with a session profile';
  end if;
  if coalesce(p_enabled, false) and clean_mode = 'disabled' then
    raise exception 'Select a test or live mode before enabling a provider';
  end if;
  if char_length(clean_name) not between 2 and 80 then raise exception 'Provider display name must be 2–80 characters'; end if;
  if coalesce(array_length(p_supported_currencies, 1), 0) not between 1 and 20 then
    raise exception 'Configure between 1 and 20 supported currencies'; end if;
  foreach c in array p_supported_currencies loop
    c := upper(trim(coalesce(c, '')));
    if c !~ '^[A-Z]{3}$' then raise exception 'Currencies must be 3-letter ISO codes'; end if;
    if not (c = any(currencies)) then currencies := array_append(currencies, c); end if;
  end loop;

  if coalesce(p_enabled,false) and clean_code <> 'sandbox' then
    if not public.merchant_provider_connection_ready(p_organization_id, clean_code, clean_mode) then
      raise exception 'Save and enable encrypted merchant credentials for this provider first';
    end if;
    select id into conn_id from public.merchant_payment_provider_connections
    where organization_id = p_organization_id and provider_code = clean_code and mode = clean_mode and enabled
    limit 1;
  end if;

  insert into public.payment_provider_configs (
    organization_id, provider_code, mode, enabled, display_name, supported_currencies, connection_id, created_by, updated_by
  ) values (
    p_organization_id, clean_code, clean_mode, coalesce(p_enabled, false), clean_name, currencies, conn_id, caller, caller
  ) on conflict (organization_id, provider_code) do update
    set mode = excluded.mode, enabled = excluded.enabled, display_name = excluded.display_name,
      supported_currencies = excluded.supported_currencies, connection_id = excluded.connection_id,
      updated_by = caller, updated_at = now()
  returning id into saved_id;

  insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (p_organization_id, caller, 'payment.config_saved', 'payment', saved_id,
    jsonb_build_object('provider', clean_code, 'mode', clean_mode, 'enabled', coalesce(p_enabled, false),
      'currencies', currencies, 'connection_id', conn_id));
  return saved_id;
end;
$$;
revoke all on function public.save_payment_provider_config(uuid, text, text, boolean, text, text[]) from public, anon;
grant execute on function public.save_payment_provider_config(uuid, text, text, boolean, text, text[]) to authenticated;

-- Buyer checkout with optional wallet method. Calls the original pricing/order
-- RPC, then records only the selected wallet/flow on the new checkout columns.
create or replace function public.create_checkout_session_with_wallet(
  p_store_slug text, p_items jsonb, p_buyer_email text, p_buyer_name text,
  p_shipping_address jsonb, p_shipping_method_code text, p_provider_code text,
  p_idempotency_key text, p_wallet_code text default null, p_flow_type text default null,
  p_customer_country text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  result jsonb;
  clean_wallet text := nullif(trim(coalesce(p_wallet_code,'')), '');
  clean_flow text := nullif(trim(coalesce(p_flow_type,'')), '');
  clean_country text := nullif(upper(trim(coalesce(p_customer_country,''))), '');
  w public.wallet_methods%rowtype;
  cs_id uuid;
  conn_id uuid;
  store_org uuid;
begin
  result := public.create_checkout_session(
    p_store_slug, p_items, p_buyer_email, p_buyer_name, p_shipping_address,
    p_shipping_method_code, p_provider_code, p_idempotency_key
  );
  cs_id := (result ->> 'checkout_session_id')::uuid;
  if cs_id is null then return result; end if;
  select s.organization_id into store_org from public.stores s where s.slug = trim(coalesce(p_store_slug,''));
  if clean_wallet is not null then
    select * into w from public.wallet_methods where code = clean_wallet;
    if not found then raise exception 'Unknown wallet method'; end if;
    if clean_flow is null or not (clean_flow = any(w.flows)) then raise exception 'Unsupported wallet flow'; end if;
    if clean_country is not null and array_length(w.customer_countries,1) > 0
       and not (clean_country = any(w.customer_countries) or 'GLOBAL' = any(w.customer_countries)) then
      raise exception 'This wallet is not available for the customer country';
    end if;
    if not exists (
      select 1 from public.merchant_wallet_methods m
      where m.organization_id = store_org and m.wallet_code = clean_wallet
        and m.provider_code = trim(coalesce(p_provider_code,'')) and m.enabled
    ) then raise exception 'This wallet is not enabled for this store'; end if;
  end if;
  select connection_id into conn_id from public.payment_provider_configs
  where organization_id = store_org and provider_code = trim(coalesce(p_provider_code,''));
  update public.checkout_sessions
  set wallet_code = clean_wallet, flow_type = clean_flow, connection_id = conn_id,
      customer_country = clean_country
  where id = cs_id;
  return result || jsonb_build_object('wallet_code', clean_wallet, 'flow_type', clean_flow);
end;
$$;
revoke all on function public.create_checkout_session_with_wallet(text, jsonb, text, text, jsonb, text, text, text, text, text, text) from public, authenticated;
grant execute on function public.create_checkout_session_with_wallet(text, jsonb, text, text, jsonb, text, text, text, text, text, text) to anon, authenticated;

create or replace function public.get_checkout_session(p_public_token text)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  cs public.checkout_sessions%rowtype;
  store_row public.stores%rowtype;
  order_row public.orders%rowtype;
begin
  if char_length(coalesce(p_public_token, '')) <> 64 or p_public_token !~ '^[0-9a-f]+$' then return null; end if;
  select * into cs from public.checkout_sessions where public_token_hash = public.commerce_token_hash(p_public_token);
  if not found then return null; end if;
  select * into store_row from public.stores where id = cs.store_id;
  select * into order_row from public.orders where id = cs.order_id;
  return jsonb_build_object(
    'store_name', store_row.name, 'store_slug', store_row.slug,
    'order_number', order_row.order_number, 'total_minor', cs.total_minor,
    'currency', cs.currency, 'status', cs.status, 'payment_status', order_row.payment_status,
    'provider_code', cs.provider_code, 'wallet_code', cs.wallet_code, 'flow_type', cs.flow_type,
    'connection_id', cs.connection_id,
    'customer_country', cs.customer_country,
    'expires_at', cs.expires_at, 'is_expired', cs.expires_at <= now(), 'created_at', cs.created_at
  );
end;
$$;
revoke all on function public.get_checkout_session(text) from public;
grant execute on function public.get_checkout_session(text) to anon, authenticated;

-- Catalog-aware payment-session request. Returns connection/wallet context for
-- server-side credential loading; it never marks anything paid.
create or replace function public.request_payment_session(p_public_token text, p_provider_code text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  cs public.checkout_sessions%rowtype;
  cfg public.payment_provider_configs%rowtype;
  clean_provider text := trim(coalesce(p_provider_code, ''));
  next_attempt integer;
  new_session_id uuid;
begin
  if char_length(coalesce(p_public_token, '')) <> 64 or p_public_token !~ '^[0-9a-f]+$' then raise exception 'Invalid checkout token'; end if;
  select * into cs from public.checkout_sessions where public_token_hash = public.commerce_token_hash(p_public_token) for update;
  if not found or cs.expires_at <= now() or cs.status in ('paid','cancelled','expired') then
    raise exception 'This checkout session is no longer available';
  end if;
  if clean_provider <> cs.provider_code or not exists (
    select 1 from public.payment_provider_catalog
    where code = clean_provider and adapter_profile <> 'none' and webhook_profile <> 'none' and session_profile <> 'none'
  ) then
    raise exception 'Unsupported payment provider for this checkout';
  end if;
  select * into cfg from public.payment_provider_configs
  where organization_id = cs.organization_id and provider_code = clean_provider and enabled;
  if not found or not (cfg.supported_currencies @> array[cs.currency]) then
    raise exception 'Online payments are not configured for this currency';
  end if;
  if not public.merchant_provider_connection_ready(cs.organization_id, clean_provider, cfg.mode) then
    raise exception 'Provider credentials are not ready for this checkout';
  end if;

  select ps.id into new_session_id from public.payment_sessions ps
  where ps.checkout_session_id = cs.id and ps.provider_code = clean_provider
    and ps.status in ('created','pending') and ps.created_at > now() - interval '30 minutes'
  order by ps.created_at desc limit 1;
  if new_session_id is not null then
    update public.checkout_sessions set status = 'payment_pending', provider_code = clean_provider, updated_at = now() where id = cs.id;
    return (select jsonb_build_object(
      'payment_session_id', ps.id, 'amount_minor', ps.amount_minor, 'currency', ps.currency,
      'provider_code', ps.provider_code, 'mode', ps.mode, 'attempt', ps.attempt, 'reused', true,
      'connection_id', ps.connection_id, 'wallet_code', ps.wallet_code, 'flow_type', ps.flow_type,
      'customer_country', ps.customer_country
    ) from public.payment_sessions ps where ps.id = new_session_id);
  end if;

  select coalesce(max(attempt),0)+1 into next_attempt from public.payment_sessions
  where checkout_session_id = cs.id and provider_code = clean_provider;
  insert into public.payment_sessions (
    organization_id, checkout_session_id, order_id, provider_code, mode, status,
    attempt, amount_minor, currency, idempotency_key, connection_id, wallet_code, flow_type, provider_mode, customer_country
  ) values (
    cs.organization_id, cs.id, cs.order_id, clean_provider, cfg.mode, 'created',
    next_attempt, cs.total_minor, cs.currency,
    'ps:' || cs.id::text || ':' || clean_provider || ':' || next_attempt::text,
    cs.connection_id, cs.wallet_code, cs.flow_type, cfg.mode, cs.customer_country
  ) returning id into new_session_id;
  update public.checkout_sessions set status = 'payment_pending', provider_code = clean_provider, updated_at = now() where id = cs.id;
  return jsonb_build_object(
    'payment_session_id', new_session_id, 'amount_minor', cs.total_minor, 'currency', cs.currency,
    'provider_code', clean_provider, 'mode', cfg.mode, 'attempt', next_attempt, 'reused', false,
    'connection_id', cs.connection_id, 'wallet_code', cs.wallet_code, 'flow_type', cs.flow_type,
    'customer_country', cs.customer_country
  );
end;
$$;
revoke all on function public.request_payment_session(text, text) from public;
grant execute on function public.request_payment_session(text, text) to anon, authenticated;

create or replace function public.record_payment_webhook_rejection(
  p_provider_code text, p_provider_event_id text, p_reason text, p_payload_hash text
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.payment_webhook_deliveries (
    provider_code, provider_event_id, outcome, reason, payload_hash
  ) values (
    left(trim(coalesce(p_provider_code,'unknown')),60),
    nullif(left(coalesce(p_provider_event_id,''),255),''),
    'rejected', left(coalesce(p_reason,'invalid signature'),200),
    case when p_payload_hash ~ '^[0-9a-f]{64}$' then p_payload_hash else null end
  );
end;
$$;
revoke all on function public.record_payment_webhook_rejection(text, text, text, text) from public, anon, authenticated;
grant execute on function public.record_payment_webhook_rejection(text, text, text, text) to service_role;

-- Catalog-aware replacements of the tested Phase 4 RPCs. The bodies below are
-- generated from the original migrations with only the provider gate, canonical
-- event names and provider-context columns changed.

create or replace function public.create_checkout_session(
  p_store_slug text,
  p_items jsonb,
  p_buyer_email text,
  p_buyer_name text,
  p_shipping_address jsonb,
  p_shipping_method_code text,
  p_provider_code text,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  store_row public.stores%rowtype;
  org_id uuid;
  clean_email text := lower(trim(coalesce(p_buyer_email, '')));
  clean_name text := trim(coalesce(p_buyer_name, ''));
  clean_key text := trim(coalesce(p_idempotency_key, ''));
  clean_method text := trim(coalesce(p_shipping_method_code, ''));
  clean_provider text := trim(coalesce(p_provider_code, ''));
  clean_address jsonb := coalesce(p_shipping_address, '{}'::jsonb);
  normalized_items jsonb;
  fingerprint text;
  existing public.checkout_sessions%rowtype;
  method_row public.shipping_methods%rowtype;
  provider_row public.payment_provider_configs%rowtype;
  item_record record;
  v_row record;
  seen_variants uuid[] := array[]::uuid[];
  subtotal bigint := 0;
  total_qty integer := 0;
  item_currency text;
  shipping_amount bigint;
  total_amount bigint;
  next_number bigint;
  order_number text;
  new_order_id uuid;
  new_checkout_id uuid;
  raw_token text;
  token_hash text;
  reserved_any boolean := false;
  hourly_attempts integer;
  monthly_limit integer;
  monthly_usage bigint;
  month_start timestamptz := date_trunc('month', now() at time zone 'UTC') at time zone 'UTC';
begin
  if char_length(clean_key) not between 8 and 160 then
    raise exception 'A checkout idempotency key between 8 and 160 characters is required';
  end if;
  if char_length(clean_email) not between 3 and 254
    or clean_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'Enter a valid email address';
  end if;
  if char_length(clean_name) not between 1 and 120 then
    raise exception 'Enter a valid full name';
  end if;
  if not public.commerce_valid_shipping_address(clean_address)
    or char_length(trim(coalesce(clean_address ->> 'line1', ''))) < 1
    or char_length(trim(coalesce(clean_address ->> 'city', ''))) < 1
    or char_length(trim(coalesce(clean_address ->> 'country', ''))) < 1 then
    raise exception 'A shipping address with street, city and country is required';
  end if;
  if not exists (
    select 1 from public.payment_provider_catalog d
    where d.code = clean_provider and d.adapter_profile <> 'none' and d.webhook_profile <> 'none'
      and d.session_profile <> 'none'
      and d.integration_status not in ('unavailable_or_discontinued','partnership_required','under_development')
  ) then
    raise exception 'Unsupported or unavailable payment provider';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 100 then
    raise exception 'Checkout requires between 1 and 100 line items';
  end if;

  select * into store_row from public.stores s where s.slug = trim(coalesce(p_store_slug, '')) and s.status = 'published';
  if not found then
    raise exception 'Published store not found';
  end if;
  org_id := store_row.organization_id;
  if exists (
    select 1 from public.organization_controls c where c.organization_id = org_id and c.status = 'suspended'
  ) then
    raise exception 'This store is not accepting orders';
  end if;

  -- Coarse abuse guard: bound repeated anonymous checkout attempts per buyer/store.
  select count(*) into hourly_attempts from public.checkout_sessions cs
  where cs.store_id = store_row.id and cs.buyer_email = clean_email and cs.created_at > now() - interval '1 hour';
  if hourly_attempts >= 20 then
    raise exception 'Too many checkout attempts. Please try again later';
  end if;

  select jsonb_agg(jsonb_build_object(
    'variant_id', public.commerce_safe_uuid(entry ->> 'variant_id'),
    'quantity', public.commerce_safe_bigint(entry ->> 'quantity')
  ) order by public.commerce_safe_uuid(entry ->> 'variant_id') nulls last)
  into normalized_items
  from jsonb_array_elements(p_items) as entry;

  for item_record in
    select public.commerce_safe_uuid(entry ->> 'variant_id') as variant_id,
      public.commerce_safe_bigint(entry ->> 'quantity') as quantity
    from jsonb_array_elements(normalized_items) as entry
  loop
    if item_record.variant_id is null or item_record.quantity is null or item_record.quantity not between 1 and 10000 then
      raise exception 'Each checkout item requires a valid variant and quantity (1–10000)';
    end if;
    if item_record.variant_id = any(seen_variants) then
      raise exception 'Duplicate variant in checkout items';
    end if;
    seen_variants := array_append(seen_variants, item_record.variant_id);
  end loop;

  fingerprint := encode(sha256(convert_to(jsonb_build_object(
    'store', store_row.id,
    'items', normalized_items,
    'email', clean_email,
    'name', clean_name,
    'address', clean_address,
    'method', clean_method,
    'provider', clean_provider
  )::text, 'UTF8')), 'hex');

  raw_token := encode(sha256(convert_to(
    gen_random_uuid()::text || gen_random_uuid()::text || clock_timestamp()::text || random()::text, 'UTF8'
  )), 'hex');
  token_hash := public.commerce_token_hash(raw_token);

  -- Serialize idempotency and monthly order limits on the organization row.
  perform 1 from public.organizations where id = org_id for update;
  select * into existing from public.checkout_sessions cs
  where cs.organization_id = org_id and cs.idempotency_key = clean_key;
  if found then
    if existing.request_fingerprint <> fingerprint then
      raise exception 'Idempotency key was already used for a different checkout payload';
    end if;
    update public.checkout_sessions
      set public_token_hash = token_hash, expires_at = now() + interval '2 hours', updated_at = now()
    where id = existing.id;
    return jsonb_build_object(
      'checkout_token', raw_token,
      'order_number', (select o.order_number from public.orders o where o.id = existing.order_id),
      'total_minor', existing.total_minor,
      'currency', existing.currency,
      'provider_code', existing.provider_code,
      'expires_at', now() + interval '2 hours',
      'replayed', true
    );
  end if;

  monthly_limit := public.commerce_organization_plan_limit(org_id, 'monthly_orders');
  select count(*) into monthly_usage from public.orders o
  where o.organization_id = org_id and o.created_at >= month_start;
  if monthly_usage >= monthly_limit then
    raise exception 'Plan monthly order limit reached';
  end if;

  select * into method_row from public.shipping_methods m
  where m.store_id = store_row.id and m.organization_id = org_id and m.code = clean_method and m.active;
  if not found then
    raise exception 'Select an available shipping method';
  end if;
  shipping_amount := method_row.rate_minor;

  select * into provider_row from public.payment_provider_configs c
  where c.organization_id = org_id and c.provider_code = clean_provider and c.enabled;
  if not found then
    raise exception 'Online payments are not enabled for this store';
  end if;

  -- Lock and price each published, active variant in deterministic UUID order.
  for item_record in
    select public.commerce_safe_uuid(entry ->> 'variant_id') as variant_id,
      public.commerce_safe_bigint(entry ->> 'quantity') as quantity
    from jsonb_array_elements(normalized_items) as entry
    order by public.commerce_safe_uuid(entry ->> 'variant_id')
  loop
    select v.id, v.product_id, v.title as variant_title, coalesce(v.sku, p.sku) as sku,
      coalesce(v.price_minor, p.price_minor) as unit_price, v.currency, p.name as product_name,
      p.track_inventory, v.allow_backorder, v.stock_quantity
    into v_row
    from public.product_variants v
    join public.merchant_products p on p.id = v.product_id and p.organization_id = v.organization_id
    where v.id = item_record.variant_id and v.organization_id = org_id
      and p.store_id = store_row.id and p.status = 'published' and v.status = 'active'
    for update of v;
    if not found then
      raise exception 'One or more selected items are unavailable';
    end if;
    if v_row.unit_price is null or v_row.unit_price < 0 then
      raise exception 'A selected item does not have a valid price';
    end if;
    if v_row.track_inventory and v_row.stock_quantity < item_record.quantity and not v_row.allow_backorder then
      raise exception 'Insufficient stock for a selected item';
    end if;
    if item_currency is null then
      item_currency := v_row.currency;
    elsif item_currency <> v_row.currency then
      raise exception 'All items in an order must use the same currency';
    end if;
    subtotal := subtotal + (v_row.unit_price * item_record.quantity);
    total_qty := total_qty + item_record.quantity;
  end loop;

  item_currency := coalesce(item_currency, 'USD');
  if method_row.currency <> item_currency then
    raise exception 'Shipping method currency does not match the order currency';
  end if;
  if not (provider_row.supported_currencies @> array[item_currency]) then
    raise exception 'The selected provider does not support this order currency';
  end if;
  total_amount := subtotal + shipping_amount;
  if total_amount <= 0 then
    raise exception 'Checkout total must be greater than zero';
  end if;

  insert into public.organization_order_counters (organization_id, last_number)
  values (org_id, 1)
  on conflict (organization_id) do update
    set last_number = public.organization_order_counters.last_number + 1
  returning last_number into next_number;
  order_number := 'VND-' || lpad(next_number::text, 6, '0');

  insert into public.orders (
    organization_id, store_id, order_number, status, payment_status, payment_provider,
    payment_verified_at, inventory_reserved, currency, subtotal_minor, tax_minor,
    shipping_minor, discount_minor, total_minor, item_count, idempotency_key,
    request_fingerprint, created_by
  ) values (
    org_id, store_row.id, order_number, 'pending', 'unpaid', 'none',
    null, false, item_currency, subtotal, 0,
    shipping_amount, 0, total_amount, total_qty, clean_key,
    fingerprint, null
  ) returning id into new_order_id;

  insert into public.order_customer_snapshots (
    order_id, organization_id, customer_id, full_name_snapshot, email_snapshot,
    phone_snapshot, shipping_address_snapshot, notes_snapshot
  ) values (new_order_id, org_id, null, clean_name, clean_email, null, clean_address, '');

  insert into public.order_shipping_addresses (order_id, organization_id, full_name, address, shipping_method_code)
  values (new_order_id, org_id, clean_name, clean_address, clean_method);

  for item_record in
    select public.commerce_safe_uuid(entry ->> 'variant_id') as variant_id,
      public.commerce_safe_bigint(entry ->> 'quantity') as quantity
    from jsonb_array_elements(normalized_items) as entry
    order by public.commerce_safe_uuid(entry ->> 'variant_id')
  loop
    select v.id, v.product_id, v.title as variant_title, coalesce(v.sku, p.sku) as sku,
      coalesce(v.price_minor, p.price_minor) as unit_price, p.name as product_name, p.track_inventory,
      coalesce((
        select jsonb_object_agg(o.name, ov.value order by o.position)
        from public.product_variant_option_values vov
        join public.product_options o on o.id = vov.option_id
        join public.product_option_values ov on ov.id = vov.option_value_id
        where vov.variant_id = v.id
      ), '{}'::jsonb) as options_map
    into v_row
    from public.product_variants v
    join public.merchant_products p on p.id = v.product_id and p.organization_id = v.organization_id
    where v.id = item_record.variant_id and v.organization_id = org_id;

    insert into public.order_items (
      organization_id, order_id, product_id, variant_id, product_name_snapshot,
      variant_title_snapshot, sku_snapshot, options_snapshot, unit_price_minor, quantity, line_total_minor
    ) values (
      org_id, new_order_id, v_row.product_id, v_row.id, v_row.product_name,
      v_row.variant_title, v_row.sku, v_row.options_map, v_row.unit_price,
      item_record.quantity, v_row.unit_price * item_record.quantity
    );

    if v_row.track_inventory then
      perform public.commerce_apply_inventory_delta(
        org_id, v_row.id, -item_record.quantity::integer, 'order_reserved', 'order', new_order_id,
        new_order_id::text || ':reserve:' || v_row.id::text,
        'Reserved for checkout ' || order_number, null
      );
      reserved_any := true;
    end if;
  end loop;

  if reserved_any then
    update public.orders set inventory_reserved = true where id = new_order_id;
  end if;

  insert into public.order_status_history (organization_id, order_id, from_status, to_status, note, actor_user_id)
  values (org_id, new_order_id, null, 'pending', 'Customer checkout created (unpaid)', null);

  insert into public.checkout_sessions (
    organization_id, store_id, order_id, public_token_hash, buyer_email, buyer_name,
    shipping_address_snapshot, shipping_method_code, shipping_amount_minor, currency,
    total_minor, status, provider_code, idempotency_key, request_fingerprint, expires_at
  ) values (
    org_id, store_row.id, new_order_id, token_hash, clean_email, clean_name,
    clean_address, clean_method, shipping_amount, item_currency,
    total_amount, 'created', clean_provider, clean_key, fingerprint, now() + interval '2 hours'
  ) returning id into new_checkout_id;

  insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (org_id, null, 'checkout.created', 'checkout', new_checkout_id,
    jsonb_build_object('order_id', new_order_id, 'order_number', order_number,
      'total_minor', total_amount, 'currency', item_currency, 'provider', clean_provider));

  return jsonb_build_object(
    'checkout_token', raw_token,
    'checkout_session_id', new_checkout_id,
    'order_id', new_order_id,
    'order_number', order_number,
    'total_minor', total_amount,
    'currency', item_currency,
    'provider_code', clean_provider,
    'expires_at', now() + interval '2 hours',
    'replayed', false
  );
end;
$$;
revoke all on function public.create_checkout_session(text, jsonb, text, text, jsonb, text, text, text) from public, authenticated;
grant execute on function public.create_checkout_session(text, jsonb, text, text, jsonb, text, text, text) to anon, authenticated;

create or replace function public.process_payment_webhook(
  p_provider_code text,
  p_provider_event_id text,
  p_event_type text,
  p_payload jsonb,
  p_payload_hash text,
  p_signature_verified boolean default false
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  event_row_id uuid;
  obj jsonb := coalesce(p_payload -> 'data' -> 'object', p_payload);
  session_ref text := nullif(obj ->> 'id', '');
  payment_intent text := nullif(obj ->> 'payment_intent', '');
  metadata_ps text := nullif(obj -> 'metadata' ->> 'payment_session_id', '');
  metadata_refund text := nullif(obj -> 'metadata' ->> 'refund_id', '');
  amount bigint := coalesce(
    public.commerce_safe_bigint(obj ->> 'amount_total'),
    public.commerce_safe_bigint(obj ->> 'amount'),
    public.commerce_safe_bigint(obj ->> 'amount_received')
  );
  event_currency text := upper(coalesce(nullif(obj ->> 'currency', ''), ''));
  refund_ref text;
  v_connection_id uuid := public.commerce_safe_uuid(obj -> 'metadata' ->> 'connection_id');
  v_wallet_code text := nullif(obj -> 'metadata' ->> 'wallet_code', '');
  v_flow_type text := nullif(obj -> 'metadata' ->> 'flow_type', '');
  v_provider_mode text := nullif(obj -> 'metadata' ->> 'provider_mode', '');
  v_settlement_reference text := nullif(obj -> 'metadata' ->> 'settlement_reference', '');
  ps public.payment_sessions%rowtype;
  order_row public.orders%rowtype;
  refund_row public.refunds%rowtype;
  tx_id uuid;
  paid_amount bigint;
  refunded_amount bigint;
begin
  if not exists (
    select 1 from public.payment_provider_catalog d
    where d.code = p_provider_code and d.webhook_profile <> 'none'
      and d.integration_status <> 'unavailable_or_discontinued'
  ) then
    raise exception 'Unsupported payment provider';
  end if;
  if char_length(trim(coalesce(p_provider_event_id, ''))) not between 1 and 255
    or char_length(trim(coalesce(p_event_type, ''))) not between 1 and 120
    or p_payload is null or jsonb_typeof(p_payload) <> 'object'
    or p_payload_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid verified webhook envelope';
  end if;
  if coalesce(p_signature_verified, false) is not true then
    perform public.record_payment_webhook_rejection(p_provider_code, p_provider_event_id,
      'signature not verified', p_payload_hash);
    return jsonb_build_object('processed', false, 'rejected', true);
  end if;

  -- Canonical provider event id is the deduplication key across all deliveries.
  insert into public.payment_webhook_events (
    provider_code, provider_event_id, event_type, processing_status, payload_hash, connection_id
  ) values (
    p_provider_code, trim(p_provider_event_id), trim(p_event_type), 'processed', p_payload_hash,
    coalesce(v_connection_id, (select session_row.connection_id from public.payment_sessions session_row where session_row.id = public.commerce_safe_uuid(metadata_ps)))
  ) on conflict (provider_code, provider_event_id) do nothing
  returning id into event_row_id;

  if event_row_id is null then
    insert into public.payment_webhook_deliveries (
      provider_code, webhook_event_id, provider_event_id, outcome, reason, payload_hash
    )
    select p_provider_code, e.id, trim(p_provider_event_id), 'duplicate', 'Duplicate provider event', p_payload_hash
    from public.payment_webhook_events e
    where e.provider_code = p_provider_code and e.provider_event_id = trim(p_provider_event_id);
    return jsonb_build_object('processed', false, 'duplicate', true);
  end if;

  -- Both markers are set inside the service_role-only, signature-verified RPC.
  -- The order guard requires them before any transition into the paid state.
  perform set_config('vendora.payment_webhook_verified', 'on', true);
  perform set_config('request.jwt.claim.role', 'service_role', true);

  -- Success events -------------------------------------------------------
  if p_event_type in (
    'checkout.session.completed', 'payment_intent.succeeded', 'sandbox.payment.succeeded',
    'payment.succeeded', 'payment.captured', 'wallet.payment.succeeded',
    'qr.payment.succeeded', 'bank.payment.succeeded'
  ) then
    select * into ps from public.payment_sessions
    where provider_code = p_provider_code
      and (
        id = public.commerce_safe_uuid(metadata_ps)
        or (session_ref is not null and provider_session_id = session_ref)
        or (payment_intent is not null and provider_payment_intent_id = payment_intent)
      )
    order by created_at desc limit 1 for update;

    if found and ps.status = 'succeeded' then
      update public.payment_webhook_events
      set processing_status = 'ignored', error_code = 'duplicate_payment_session', processed_at = now()
      where id = event_row_id;
      insert into public.payment_webhook_deliveries (provider_code, webhook_event_id, provider_event_id, outcome, reason, payload_hash)
      values (p_provider_code, event_row_id, trim(p_provider_event_id), 'duplicate', 'Payment session already succeeded', p_payload_hash);
      return jsonb_build_object('processed', false, 'duplicate', true);
    end if;

    if not found then
      update public.payment_webhook_events
      set processing_status = 'ignored', error_code = 'session_not_found', processed_at = now()
      where id = event_row_id;
      insert into public.payment_webhook_deliveries (provider_code, webhook_event_id, provider_event_id, outcome, reason, payload_hash)
      values (p_provider_code, event_row_id, trim(p_provider_event_id), 'ignored', 'No matching payment session', p_payload_hash);
      return jsonb_build_object('processed', false, 'ignored', true);
    end if;

    if amount is null or amount <> ps.amount_minor or event_currency <> ps.currency then
      update public.payment_webhook_events
      set processing_status = 'failed', error_code = 'amount_or_currency_mismatch', processed_at = now()
      where id = event_row_id;
      insert into public.payment_webhook_deliveries (provider_code, webhook_event_id, provider_event_id, outcome, reason, payload_hash)
      values (p_provider_code, event_row_id, trim(p_provider_event_id), 'failed', 'Amount or currency mismatch', p_payload_hash);
      update public.payment_webhook_events set organization_id = ps.organization_id,
        payment_session_id = ps.id, order_id = ps.order_id where id = event_row_id;
      return jsonb_build_object('processed', false, 'failed', true, 'reason', 'amount_or_currency_mismatch');
    end if;

    update public.payment_sessions
    set status = 'succeeded',
        provider_session_id = coalesce(provider_session_id, session_ref),
        provider_payment_intent_id = coalesce(provider_payment_intent_id, payment_intent),
        updated_at = now()
    where id = ps.id;

    insert into public.payment_transactions (
      organization_id, order_id, payment_session_id, transaction_type, status, direction,
      amount_minor, currency, provider_code, provider_reference, idempotency_key, metadata, actor_user_id,
      wallet_code, flow_type, provider_mode, settlement_reference, connection_id
    ) values (
      ps.organization_id, ps.order_id, ps.id, 'payment', 'succeeded', 'debit',
      ps.amount_minor, ps.currency, p_provider_code,
      coalesce(payment_intent, session_ref, trim(p_provider_event_id)),
      'payment:' || ps.id::text,
      jsonb_build_object('event_id', trim(p_provider_event_id), 'event_type', trim(p_event_type)), null,
      coalesce(v_wallet_code, ps.wallet_code), coalesce(v_flow_type, ps.flow_type),
      coalesce(v_provider_mode, ps.provider_mode), v_settlement_reference,
      coalesce(v_connection_id, ps.connection_id)
    ) on conflict (organization_id, idempotency_key) do nothing
    returning id into tx_id;

    select * into order_row from public.orders where id = ps.order_id for update;
    update public.orders
    set payment_status = 'paid',
        payment_provider = p_provider_code,
        payment_verified_at = now(),
        status = case when status = 'pending' then 'confirmed' else status end,
        confirmed_at = case when status = 'pending' then now() else confirmed_at end,
        updated_at = now()
    where id = ps.order_id
      and payment_status not in ('paid', 'partially_refunded', 'refunded');

    if found then
      insert into public.order_status_history (organization_id, order_id, from_status, to_status, note, actor_user_id)
      values (ps.organization_id, ps.order_id, order_row.status,
        case when order_row.status = 'pending' then 'confirmed' else order_row.status end,
        'Payment verified by provider webhook', null);
    end if;

    update public.checkout_sessions set status = 'paid', updated_at = now()
    where id = ps.checkout_session_id and status <> 'cancelled';

    update public.payment_webhook_events
    set organization_id = ps.organization_id, payment_session_id = ps.id, order_id = ps.order_id,
        processed_at = now()
    where id = event_row_id;
    insert into public.payment_webhook_deliveries (provider_code, webhook_event_id, provider_event_id, outcome, reason, payload_hash)
    values (p_provider_code, event_row_id, trim(p_provider_event_id), 'processed', 'Payment verified', p_payload_hash);
    insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (ps.organization_id, null, 'payment.verified', 'payment', ps.order_id,
      jsonb_build_object('event_id', trim(p_provider_event_id), 'amount_minor', ps.amount_minor,
        'currency', ps.currency, 'provider', p_provider_code, 'payment_session_id', ps.id));

    return jsonb_build_object('processed', true, 'duplicate', false, 'order_id', ps.order_id,
      'payment_status', 'paid', 'amount_minor', ps.amount_minor);
  end if;

  -- Failure / expiry events ----------------------------------------------
  if p_event_type in (
    'payment_intent.payment_failed', 'checkout.session.expired', 'sandbox.payment.failed',
    'payment.failed', 'payment.expired', 'payment.cancelled', 'wallet.payment.failed',
    'qr.payment.failed', 'bank.payment.failed'
  ) then
    select * into ps from public.payment_sessions
    where provider_code = p_provider_code
      and (
        id = public.commerce_safe_uuid(metadata_ps)
        or (session_ref is not null and provider_session_id = session_ref)
        or (payment_intent is not null and provider_payment_intent_id = payment_intent)
      )
    order by created_at desc limit 1 for update;
    if found then
      update public.payment_sessions
      set status = case when p_event_type in ('checkout.session.expired','payment.expired','payment.cancelled') then 'expired' else 'failed' end,
          failure_code = left(p_event_type, 80),
          failure_message = 'Provider reported an unsuccessful payment', updated_at = now()
      where id = ps.id;
      insert into public.payment_transactions (
        organization_id, order_id, payment_session_id, transaction_type, status, direction,
        amount_minor, currency, provider_code, provider_reference, idempotency_key, metadata,
        wallet_code, flow_type, provider_mode, connection_id
      ) values (
        ps.organization_id, ps.order_id, ps.id, 'payment_failed', 'failed', 'debit',
        ps.amount_minor, ps.currency, p_provider_code, trim(p_provider_event_id),
        'failure:' || event_row_id::text,
        jsonb_build_object('event_id', trim(p_provider_event_id), 'event_type', trim(p_event_type)),
        coalesce(v_wallet_code, ps.wallet_code), coalesce(v_flow_type, ps.flow_type),
        coalesce(v_provider_mode, ps.provider_mode), coalesce(v_connection_id, ps.connection_id)
      ) on conflict (organization_id, idempotency_key) do nothing;
      update public.orders set payment_status = 'failed', updated_at = now()
      where id = ps.order_id and payment_status in ('unpaid', 'pending', 'pending_verification');
      update public.checkout_sessions set status = 'failed', updated_at = now()
      where id = ps.checkout_session_id and status <> 'paid';
      update public.payment_webhook_events
      set organization_id = ps.organization_id, payment_session_id = ps.id, order_id = ps.order_id,
          processed_at = now()
      where id = event_row_id;
    else
      update public.payment_webhook_events set processing_status = 'ignored',
        error_code = 'session_not_found', processed_at = now() where id = event_row_id;
    end if;
    insert into public.payment_webhook_deliveries (provider_code, webhook_event_id, provider_event_id, outcome, reason, payload_hash)
    values (p_provider_code, event_row_id, trim(p_provider_event_id), 'processed', 'Failure event recorded', p_payload_hash);
    return jsonb_build_object('processed', true, 'failure', true);
  end if;

  -- Refund confirmation events ------------------------------------------
  if p_event_type in (
    'charge.refunded', 'refund.updated', 'sandbox.refund.succeeded',
    'refund.succeeded', 'wallet.refund.succeeded', 'payment.refund.succeeded'
  ) then
    refund_ref := coalesce(
      nullif(obj -> 'metadata' ->> 'provider_refund_id', ''),
      nullif(obj -> 'refunds' -> 'data' -> 0 ->> 'id', ''),
      session_ref
    );
    select * into refund_row from public.refunds
    where (
      id = public.commerce_safe_uuid(metadata_refund)
      or (refund_ref is not null and provider_refund_id = refund_ref)
    )
    order by created_at desc limit 1 for update;
    if found and refund_row.status = 'pending'
      and amount = refund_row.amount_minor and event_currency = refund_row.currency then
      update public.refunds
      set status = 'succeeded', provider_refund_id = coalesce(provider_refund_id, refund_ref), updated_at = now()
      where id = refund_row.id;
      insert into public.payment_transactions (
        organization_id, order_id, refund_id, transaction_type, status, direction,
        amount_minor, currency, provider_code, provider_reference, idempotency_key, metadata,
        wallet_code, connection_id
      ) values (
        refund_row.organization_id, refund_row.order_id, refund_row.id, 'refund', 'succeeded', 'credit',
        refund_row.amount_minor, refund_row.currency, p_provider_code, coalesce(refund_ref, trim(p_provider_event_id)),
        'refund:' || refund_row.id::text,
        jsonb_build_object('event_id', trim(p_provider_event_id), 'event_type', trim(p_event_type)),
        refund_row.wallet_code, refund_row.connection_id
      ) on conflict (organization_id, idempotency_key) do nothing;
      insert into public.refund_events (organization_id, refund_id, from_status, to_status, note, actor_user_id)
      values (refund_row.organization_id, refund_row.id, refund_row.status, 'succeeded',
        'Provider confirmed refund', null);
      select coalesce(sum(amount_minor), 0) into paid_amount from public.payment_transactions
      where order_id = refund_row.order_id and transaction_type = 'payment' and status = 'succeeded';
      select coalesce(sum(amount_minor), 0) into refunded_amount from public.payment_transactions
      where order_id = refund_row.order_id and transaction_type = 'refund' and status = 'succeeded';
      update public.orders
      set payment_status = case when refunded_amount >= paid_amount then 'refunded' else 'partially_refunded' end,
          updated_at = now()
      where id = refund_row.order_id and payment_status in ('paid', 'partially_refunded');
      -- A fully refunded, unshipped order releases its reserved stock exactly once.
      if refunded_amount >= paid_amount then
        perform public.commerce_restore_reserved_inventory(refund_row.order_id, refund_row.id);
      end if;
      update public.payment_webhook_events
      set organization_id = refund_row.organization_id, order_id = refund_row.order_id, processed_at = now()
      where id = event_row_id;
      insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
      values (refund_row.organization_id, null, 'refund.confirmed', 'refund', refund_row.id,
        jsonb_build_object('event_id', trim(p_provider_event_id), 'amount_minor', refund_row.amount_minor));
    else
      update public.payment_webhook_events set processing_status = 'ignored',
        error_code = 'refund_not_found_or_already_succeeded', processed_at = now()
      where id = event_row_id;
    end if;
    insert into public.payment_webhook_deliveries (provider_code, webhook_event_id, provider_event_id, outcome, reason, payload_hash)
    values (p_provider_code, event_row_id, trim(p_provider_event_id), 'processed', 'Refund event recorded', p_payload_hash);
    return jsonb_build_object('processed', true, 'refund', true);
  end if;

  update public.payment_webhook_events set processing_status = 'ignored',
    error_code = 'unhandled_event_type', processed_at = now() where id = event_row_id;
  insert into public.payment_webhook_deliveries (provider_code, webhook_event_id, provider_event_id, outcome, reason, payload_hash)
  values (p_provider_code, event_row_id, trim(p_provider_event_id), 'ignored', 'Unhandled event type', p_payload_hash);
  return jsonb_build_object('processed', false, 'ignored', true);
end;
$$;
revoke all on function public.process_payment_webhook(text, text, text, jsonb, text, boolean) from public, anon, authenticated;
grant execute on function public.process_payment_webhook(text, text, text, jsonb, text, boolean) to service_role;

create or replace function public.create_refund(
  p_organization_id uuid,
  p_order_id uuid,
  p_amount_minor bigint,
  p_reason text,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  clean_key text := trim(coalesce(p_idempotency_key, ''));
  clean_reason text := trim(coalesce(p_reason, ''));
  o public.orders%rowtype;
  existing public.refunds%rowtype;
  captured bigint;
  refunded bigint;
  pending_amount bigint;
  available bigint;
  provider_code text;
  payment_intent text;
  refund_connection_id uuid;
  refund_wallet_code text;
  new_refund_id uuid;
  tx_id uuid;
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if char_length(clean_key) not between 8 and 160 then
    raise exception 'A refund idempotency key between 8 and 160 characters is required';
  end if;
  if char_length(clean_reason) > 500 then raise exception 'Refund reason must be 500 characters or fewer'; end if;
  if coalesce(p_amount_minor, 0) <= 0 then raise exception 'Refund amount must be greater than zero'; end if;

  select * into o from public.orders where id = p_order_id and organization_id = p_organization_id for update;
  if not found then raise exception 'Order not found in this organization'; end if;
  if o.status = 'cancelled' then raise exception 'Cancelled orders cannot be refunded again'; end if;

  select * into existing from public.refunds
  where organization_id = p_organization_id and idempotency_key = clean_key;
  if found then
    if existing.order_id <> p_order_id or existing.amount_minor <> p_amount_minor then
      raise exception 'Idempotency key was already used for a different refund';
    end if;
    return jsonb_build_object('refund_id', existing.id, 'status', existing.status,
      'amount_minor', existing.amount_minor, 'currency', existing.currency, 'replayed', true);
  end if;

  select coalesce(sum(amount_minor), 0) into captured from public.payment_transactions t
  where t.order_id = p_order_id and t.transaction_type = 'payment' and t.status = 'succeeded';
  if captured <= 0 then raise exception 'Only orders with a verified captured payment can be refunded'; end if;
  select coalesce(sum(amount_minor), 0) into refunded from public.payment_transactions t
  where t.order_id = p_order_id and t.transaction_type = 'refund' and t.status = 'succeeded';
  select coalesce(sum(amount_minor), 0) into pending_amount from public.refunds r
  where r.order_id = p_order_id and r.status = 'pending';
  available := captured - refunded - pending_amount;
  if p_amount_minor > available then
    raise exception 'Refund amount exceeds the remaining refundable balance';
  end if;
  if p_amount_minor > o.total_minor then
    raise exception 'Refund amount cannot exceed the order total';
  end if;

  select ps.provider_code, ps.provider_payment_intent_id, ps.connection_id, ps.wallet_code
    into provider_code, payment_intent, refund_connection_id, refund_wallet_code
  from public.payment_sessions ps
  where ps.order_id = p_order_id and ps.status = 'succeeded'
  order by ps.created_at desc limit 1;
  if provider_code is null then raise exception 'No verified payment session exists for this order'; end if;

  insert into public.refunds (
    organization_id, order_id, amount_minor, currency, reason, status,
    provider_code, idempotency_key, created_by, connection_id, wallet_code
  ) values (
    p_organization_id, p_order_id, p_amount_minor, o.currency, clean_reason, 'pending',
    provider_code, clean_key, caller, refund_connection_id, refund_wallet_code
  ) returning id into new_refund_id;

  insert into public.payment_transactions (
    organization_id, order_id, refund_id, transaction_type, status, direction,
    amount_minor, currency, provider_code, idempotency_key, metadata, actor_user_id
  ) values (
    p_organization_id, p_order_id, new_refund_id, 'refund', 'pending', 'credit',
    p_amount_minor, o.currency, provider_code, 'refund-pending:' || new_refund_id::text,
    jsonb_build_object('reason', clean_reason), caller
  ) returning id into tx_id;

  insert into public.refund_events (organization_id, refund_id, from_status, to_status, note, actor_user_id)
  values (p_organization_id, new_refund_id, null, 'pending', 'Refund requested', caller);
  insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (p_organization_id, caller, 'refund.created', 'refund', new_refund_id,
    jsonb_build_object('order_id', p_order_id, 'amount_minor', p_amount_minor,
      'currency', o.currency, 'provider', provider_code));

  return jsonb_build_object(
    'refund_id', new_refund_id, 'status', 'pending', 'amount_minor', p_amount_minor,
    'currency', o.currency, 'provider_code', provider_code,
    'provider_payment_intent_id', payment_intent, 'replayed', false
  );
end;
$$;
revoke all on function public.create_refund(uuid, uuid, bigint, text, text) from public, anon;
grant execute on function public.create_refund(uuid, uuid, bigint, text, text) to authenticated;

create or replace function public.platform_run_reconciliation(p_reason text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  clean_reason text := trim(coalesce(p_reason, ''));
  v_run_id uuid;
  finding_count integer;
  run_status text;
begin
  perform public.platform_require_super_admin();
  if char_length(clean_reason) not between 3 and 300 then
    raise exception 'A reconciliation reason between 3 and 300 characters is required';
  end if;
  insert into public.reconciliation_runs (actor_user_id, reason, status, summary)
  values (caller, clean_reason, 'matched', '{}'::jsonb)
  returning id into v_run_id;

  insert into public.reconciliation_findings (run_id, organization_id, finding_type, severity, entity_id, detail)
  select v_run_id, o.organization_id, 'paid_order_without_transaction', 'critical', o.id,
    jsonb_build_object('order_number', o.order_number, 'payment_status', o.payment_status)
  from public.orders o
  where o.payment_status in ('paid', 'partially_refunded', 'refunded')
    and not exists (
      select 1 from public.payment_transactions t
      where t.order_id = o.id and t.transaction_type = 'payment' and t.status = 'succeeded'
    );

  insert into public.reconciliation_findings (run_id, organization_id, finding_type, severity, entity_id, detail)
  select v_run_id, t.organization_id, 'transaction_without_processed_webhook', 'critical', t.id,
    jsonb_build_object('provider_reference', t.provider_reference, 'amount_minor', t.amount_minor)
  from public.payment_transactions t
  where t.transaction_type = 'payment' and t.status = 'succeeded'
    and not exists (
      select 1 from public.payment_webhook_events e
      where e.payment_session_id = t.payment_session_id and e.processing_status = 'processed'
    );

  insert into public.reconciliation_findings (run_id, organization_id, finding_type, severity, entity_id, detail)
  select v_run_id, o.organization_id, 'amount_mismatch', 'warning', o.id,
    jsonb_build_object('order_total_minor', o.total_minor, 'captured_minor', sums.captured)
  from public.orders o
  join (
    select order_id, sum(amount_minor) as captured from public.payment_transactions
    where transaction_type = 'payment' and status = 'succeeded' group by order_id
  ) sums on sums.order_id = o.id
  where sums.captured <> o.total_minor;

  insert into public.reconciliation_findings (run_id, organization_id, finding_type, severity, entity_id, detail)
  select v_run_id, t.organization_id, 'duplicate_provider_reference', 'critical',
    (array_agg(t.id order by t.created_at, t.id))[1],
    jsonb_build_object('provider_code', t.provider_code, 'provider_reference', t.provider_reference, 'count', count(*))
  from public.payment_transactions t
  where t.status = 'succeeded' and t.provider_reference is not null
  group by t.organization_id, t.provider_code, t.provider_reference, t.transaction_type
  having count(*) > 1;

  insert into public.reconciliation_findings (run_id, organization_id, finding_type, severity, entity_id, detail)
  select v_run_id, ps.organization_id, 'orphaned_payment_session', 'warning', ps.id,
    jsonb_build_object('provider_code', ps.provider_code, 'status', ps.status, 'created_at', ps.created_at)
  from public.payment_sessions ps
  where ps.status in ('created', 'pending') and ps.created_at < now() - interval '1 hour'
    and not exists (
      select 1 from public.payment_webhook_events e where e.payment_session_id = ps.id
    );

  insert into public.reconciliation_findings (run_id, organization_id, finding_type, severity, entity_id, detail)
  select v_run_id, s.organization_id, 'provider_settlement_mismatch', 'warning', s.id,
    jsonb_build_object('provider_code', s.provider_code, 'settlement_reference', s.settlement_reference,
      'settlement_net_minor', s.net_minor, 'ledger_net_minor', coalesce(l.ledger_net_minor, 0),
      'currency', s.currency)
  from public.payment_provider_settlements s
  left join (
    select t.organization_id, t.provider_code, t.currency, t.settlement_reference,
      sum(case when t.transaction_type = 'payment' and t.status = 'succeeded' then t.amount_minor else 0 end)
      - sum(case when t.transaction_type = 'refund' and t.status = 'succeeded' then t.amount_minor else 0 end)
      - sum(case when t.transaction_type = 'fee' and t.status = 'succeeded' then t.amount_minor else 0 end) as ledger_net_minor
    from public.payment_transactions t
    where t.settlement_reference is not null
    group by t.organization_id, t.provider_code, t.currency, t.settlement_reference
  ) l on l.organization_id = s.organization_id and l.provider_code = s.provider_code
    and l.currency = s.currency and l.settlement_reference = s.settlement_reference
  where s.mode = 'live' and s.net_minor <> coalesce(l.ledger_net_minor, 0);

  select count(*) into finding_count from public.reconciliation_findings f where f.run_id = v_run_id;
  run_status := case when finding_count > 0 then 'findings' else 'matched' end;
  update public.reconciliation_runs
  set status = run_status,
      summary = jsonb_build_object(
        'findings', finding_count,
        'orders', (select count(*) from public.orders),
        'transactions', (select count(*) from public.payment_transactions),
        'webhook_events', (select count(*) from public.payment_webhook_events)
      )
  where id = v_run_id;

  insert into public.platform_audit_logs (actor_user_id, action, target_type, target_id, metadata)
  values (caller, 'reconciliation.run', 'system', v_run_id::text,
    jsonb_build_object('reason', clean_reason, 'status', run_status, 'findings', finding_count));

  return jsonb_build_object('run_id', v_run_id, 'status', run_status, 'findings', finding_count);
end;
$$;
revoke all on function public.platform_run_reconciliation(text) from public, anon;
grant execute on function public.platform_run_reconciliation(text) to authenticated;



-- Admin Provider Directory: read-only metadata plus dependency-honest statuses.
create or replace function public.get_payment_provider_directory()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.platform_require_admin();
  return jsonb_build_object(
    'providers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'code', d.code, 'display_name', d.display_name, 'provider_kind', d.provider_kind,
        'region', d.region, 'merchant_countries', d.merchant_countries,
        'customer_countries', d.customer_countries, 'currencies', d.currencies,
        'payment_methods', d.payment_methods, 'flows', d.flows,
        'refund_support', d.refund_support, 'settlement_support', d.settlement_support,
        'sandbox_access', d.sandbox_access, 'production_access', d.production_access,
        'integration_status', d.integration_status, 'adapter_profile', d.adapter_profile,
        'webhook_profile', d.webhook_profile, 'session_profile', d.session_profile,
        'docs_url', d.docs_url, 'regulatory_url', d.regulatory_url,
        'onboarding', d.onboarding, 'dependencies', d.dependencies, 'notes', d.notes,
        'health_status', d.health_status, 'last_health_checked_at', d.last_health_checked_at,
        'merchant_connections', (select count(*) from public.merchant_payment_provider_connections c where c.provider_code = d.code),
        'enabled_merchant_connections', (select count(*) from public.merchant_payment_provider_connections c where c.provider_code = d.code and c.enabled)
      ) order by d.region, d.display_name)
      from public.payment_provider_catalog d
    ), '[]'::jsonb),
    'wallets', coalesce((
      select jsonb_agg(jsonb_build_object(
        'code', w.code, 'display_name', w.display_name, 'provider_code', w.provider_code,
        'wallet_kind', w.wallet_kind, 'region', w.region,
        'merchant_countries', w.merchant_countries, 'customer_countries', w.customer_countries,
        'currencies', w.currencies, 'flows', w.flows, 'refund_support', w.refund_support,
        'integration_status', w.integration_status, 'requires_processor', w.requires_processor,
        'processor_codes', w.processor_codes, 'docs_url', w.docs_url, 'notes', w.notes
      ) order by w.region, w.display_name)
      from public.wallet_methods w
    ), '[]'::jsonb),
    'status_counts', (
      select jsonb_object_agg(status, count) from (
        select integration_status as status, count(*) from public.payment_provider_catalog group by integration_status
      ) s
    ),
    'generated_at', now()
  );
end;
$$;
revoke all on function public.get_payment_provider_directory() from public, anon;
grant execute on function public.get_payment_provider_directory() to authenticated;

create or replace function public.update_payment_provider_directory_status(
  p_provider_code text, p_new_status text, p_reason text, p_health_status text default 'unconfigured'
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  d public.payment_provider_catalog%rowtype;
  clean_new text := trim(coalesce(p_new_status,''));
  clean_reason text := trim(coalesce(p_reason,''));
begin
  perform public.platform_require_admin();
  select * into d from public.payment_provider_catalog where code = trim(coalesce(p_provider_code,'')) for update;
  if not found then raise exception 'Unknown payment provider'; end if;
  if clean_new not in ('live_and_verified','sandbox_tested','awaiting_credentials','awaiting_provider_approval',
    'partnership_required','under_development','unavailable_or_discontinued') then
    raise exception 'Invalid provider directory status';
  end if;
  if char_length(clean_reason) not between 3 and 500 then raise exception 'A status-change reason is required'; end if;
  if p_health_status not in ('healthy','degraded','unconfigured','unavailable') then raise exception 'Invalid integration health'; end if;
  if clean_new = 'live_and_verified' and (d.adapter_profile = 'none' or d.webhook_profile = 'none' or d.session_profile = 'none') then
    raise exception 'A provider cannot be marked live without an adapter, verified webhook and session profile';
  end if;
  update public.payment_provider_catalog
  set integration_status = clean_new, health_status = p_health_status,
      last_health_checked_at = now(), updated_at = now()
  where code = d.code;
  insert into public.payment_provider_directory_events (
    provider_code, previous_status, new_status, reason, actor_user_id, metadata
  ) values (d.code, d.integration_status, clean_new, clean_reason, caller,
    jsonb_build_object('health_status', p_health_status, 'adapter_profile', d.adapter_profile, 'webhook_profile', d.webhook_profile));
  return jsonb_build_object('code', d.code, 'previous_status', d.integration_status,
    'status', clean_new, 'health_status', p_health_status);
end;
$$;
revoke all on function public.update_payment_provider_directory_status(text, text, text, text) from public, anon;
grant execute on function public.update_payment_provider_directory_status(text, text, text, text) to authenticated;

-- Append-only provider settlement records. Discrepancies are written as findings
-- during reconciliation; financial history and settlement records are immutable.
create or replace function public.record_payment_provider_settlement(
  p_organization_id uuid, p_connection_id uuid, p_provider_code text, p_mode text,
  p_currency text, p_gross_minor bigint, p_fee_minor bigint, p_net_minor bigint,
  p_settlement_reference text, p_period_start timestamptz, p_period_end timestamptz,
  p_metadata jsonb
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare saved_id uuid;
begin
  insert into public.payment_provider_settlements (
    organization_id, connection_id, provider_code, mode, currency, gross_minor,
    fee_minor, net_minor, settlement_reference, period_start, period_end, metadata
  ) values (
    p_organization_id, p_connection_id, trim(p_provider_code), p_mode, upper(trim(p_currency)),
    p_gross_minor, coalesce(p_fee_minor,0), p_net_minor, trim(p_settlement_reference),
    p_period_start, p_period_end, coalesce(p_metadata,'{}'::jsonb)
  ) on conflict (provider_code, settlement_reference) do nothing returning id into saved_id;
  return saved_id;
end;
$$;
revoke all on function public.record_payment_provider_settlement(uuid, uuid, text, text, text, bigint, bigint, bigint, text, timestamptz, timestamptz, jsonb) from public, anon, authenticated;
grant execute on function public.record_payment_provider_settlement(uuid, uuid, text, text, text, bigint, bigint, bigint, text, timestamptz, timestamptz, jsonb) to service_role;

create or replace function public.get_merchant_payment_reconciliation(p_organization_id uuid)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when not exists (
    select 1 from public.organization_members m
    where m.organization_id = p_organization_id and m.user_id = (select auth.uid())
  ) then '[]'::jsonb else coalesce((
    select jsonb_agg(jsonb_build_object(
      'provider_code', s.provider_code, 'mode', s.mode, 'currency', s.currency,
      'settlement_reference', s.settlement_reference, 'gross_minor', s.gross_minor,
      'fee_minor', s.fee_minor, 'net_minor', s.net_minor,
      'ledger_net_minor', coalesce(l.ledger_net_minor,0),
      'discrepancy_minor', s.net_minor - coalesce(l.ledger_net_minor,0),
      'period_start', s.period_start, 'period_end', s.period_end, 'created_at', s.created_at
    ) order by s.created_at desc)
    from public.payment_provider_settlements s
    left join (
      select t.organization_id, t.provider_code, t.currency, t.settlement_reference,
        sum(case when t.transaction_type = 'payment' and t.status = 'succeeded' then t.amount_minor else 0 end)
        - sum(case when t.transaction_type = 'refund' and t.status = 'succeeded' then t.amount_minor else 0 end) as ledger_net_minor
      from public.payment_transactions t
      where t.settlement_reference is not null
      group by t.organization_id, t.provider_code, t.currency, t.settlement_reference
    ) l on l.organization_id = s.organization_id and l.provider_code = s.provider_code
      and l.currency = s.currency and l.settlement_reference = s.settlement_reference
    where s.organization_id = p_organization_id
  ), '[]'::jsonb) end
$$;
revoke all on function public.get_merchant_payment_reconciliation(uuid) from public, anon;
grant execute on function public.get_merchant_payment_reconciliation(uuid) to authenticated;

-- Extend the sandbox context with wallet/connection metadata for ledger enrichment.
create or replace function public.get_sandbox_payment_context(p_public_token_hash text)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  cs public.checkout_sessions%rowtype;
  ps public.payment_sessions%rowtype;
begin
  if p_public_token_hash !~ '^[0-9a-f]{64}$' then return null; end if;
  select * into cs from public.checkout_sessions where public_token_hash = p_public_token_hash;
  if not found or cs.provider_code <> 'sandbox' then return null; end if;
  select * into ps from public.payment_sessions
  where checkout_session_id = cs.id and provider_code = 'sandbox'
    and status in ('created', 'pending', 'succeeded')
  order by created_at desc limit 1;
  if not found or ps.provider_session_id is null then return null; end if;
  return jsonb_build_object(
    'payment_session_id', ps.id,
    'provider_session_id', ps.provider_session_id,
    'amount_minor', ps.amount_minor,
    'currency', ps.currency,
    'status', ps.status,
    'connection_id', ps.connection_id,
    'wallet_code', ps.wallet_code,
    'flow_type', ps.flow_type,
    'customer_country', ps.customer_country
  );
end;
$$;
revoke all on function public.get_sandbox_payment_context(text) from public, anon, authenticated;
grant execute on function public.get_sandbox_payment_context(text) to service_role;

create or replace function public.get_merchant_wallet_methods(p_organization_id uuid)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when not exists (
    select 1 from public.organization_members m
    where m.organization_id = p_organization_id and m.user_id = (select auth.uid())
  ) then '[]'::jsonb else coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', m.id, 'provider_code', m.provider_code, 'wallet_code', m.wallet_code,
      'enabled', m.enabled, 'currencies', m.currencies, 'configuration', m.configuration,
      'wallet_name', w.display_name, 'wallet_kind', w.wallet_kind,
      'flows', w.flows, 'customer_countries', w.customer_countries,
      'requires_processor', w.requires_processor, 'processor_codes', w.processor_codes
    ) order by w.display_name)
    from public.merchant_wallet_methods m
    join public.wallet_methods w on w.code = m.wallet_code
    where m.organization_id = p_organization_id
  ), '[]'::jsonb) end
$$;
revoke all on function public.get_merchant_wallet_methods(uuid) from public, anon;
grant execute on function public.get_merchant_wallet_methods(uuid) to authenticated;
