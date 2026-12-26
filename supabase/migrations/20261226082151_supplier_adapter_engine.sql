-- Phase 6: Universal Supplier Adapter Engine.
-- Adds encrypted credential storage references, connection lifecycle columns,
-- operation logs, supplier orders and webhook dedupe records. All writes go
-- through SECURITY DEFINER RPCs that re-validate organization membership and
-- ownership. RLS remains enabled on every tenant table.

alter table public.supplier_connections
  add column credentials_encrypted jsonb,
  add column credential_hint text check (credential_hint is null or char_length(credential_hint) <= 80),
  add column webhook_secret_encrypted jsonb,
  add column webhook_secret_hint text check (webhook_secret_hint is null or char_length(webhook_secret_hint) <= 80),
  add column api_mode text check (api_mode is null or api_mode in ('test', 'live')),
  add column integration_status text check (integration_status is null or integration_status in ('live_and_verified', 'adapter_implemented', 'sandbox_tested', 'foundation', 'partnership_required', 'unsupported')),
  add column region text check (region is null or char_length(region) between 2 and 80),
  add column provider_account_id text check (provider_account_id is null or char_length(provider_account_id) <= 200),
  add column last_connection_test_at timestamptz,
  add column last_connection_test_ok boolean,
  add column webhook_path text check (webhook_path is null or char_length(webhook_path) <= 200),
  add column sync_cursor text check (sync_cursor is null or char_length(sync_cursor) <= 200);

alter table public.supplier_product_mappings
  add column price_rule jsonb not null default '{}'::jsonb check (jsonb_typeof(price_rule) = 'object'),
  add column auto_sync_inventory boolean not null default false,
  add column auto_submit_orders boolean not null default false,
  add column updated_at timestamptz not null default now();

alter table public.supplier_sync_runs
  add column attempts integer not null default 1 check (attempts between 1 and 10),
  add column next_retry_at timestamptz;

alter table public.supplier_sync_runs drop constraint if exists supplier_sync_runs_operation_check;
alter table public.supplier_sync_runs add constraint supplier_sync_runs_operation_check
  check (operation in ('catalog_import', 'product_sync', 'inventory_sync', 'connection_test', 'order_submit', 'order_sync', 'webhook'));

create table public.supplier_operation_logs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  connection_id uuid not null,
  operation text not null check (operation in ('catalog_import', 'product_sync', 'inventory_sync', 'connection_test', 'order_submit', 'order_sync', 'webhook')),
  level text not null check (level in ('info', 'warning', 'error')),
  message text not null check (char_length(message) between 1 and 500),
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now(),
  foreign key (connection_id, organization_id) references public.supplier_connections(id, organization_id) on delete cascade
);
create index supplier_operation_logs_org_created_idx on public.supplier_operation_logs(organization_id, created_at desc);
alter table public.supplier_operation_logs enable row level security;
create policy "organization members read supplier logs" on public.supplier_operation_logs
  for select to authenticated using (exists (
    select 1 from public.organization_members m where m.organization_id = supplier_operation_logs.organization_id and m.user_id = (select auth.uid())
  ));
revoke all on public.supplier_operation_logs from public, anon, authenticated;
grant select on public.supplier_operation_logs to authenticated;

create table public.supplier_orders (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  connection_id uuid not null,
  order_id uuid not null,
  external_order_id text not null check (char_length(external_order_id) between 1 and 200),
  status text not null check (status in ('pending', 'accepted', 'processing', 'shipped', 'delivered', 'cancelled', 'failed', 'unknown')),
  tracking_number text check (tracking_number is null or char_length(tracking_number) <= 200),
  tracking_url text check (tracking_url is null or char_length(tracking_url) <= 2048),
  carrier text check (carrier is null or char_length(carrier) <= 100),
  items jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array'),
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 200),
  submitted_at timestamptz not null default now(),
  last_sync_at timestamptz,
  provider_metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(provider_metadata) = 'object'),
  safe_error text check (safe_error is null or char_length(safe_error) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (connection_id, idempotency_key),
  unique (connection_id, order_id),
  unique (id, organization_id),
  foreign key (connection_id, organization_id) references public.supplier_connections(id, organization_id) on delete cascade,
  foreign key (order_id, organization_id) references public.orders(id, organization_id) on delete restrict
);
create index supplier_orders_org_created_idx on public.supplier_orders(organization_id, created_at desc);
create index supplier_orders_connection_idx on public.supplier_orders(connection_id, status);
alter table public.supplier_orders enable row level security;
create policy "organization members read supplier orders" on public.supplier_orders
  for select to authenticated using (exists (
    select 1 from public.organization_members m where m.organization_id = supplier_orders.organization_id and m.user_id = (select auth.uid())
  ));
revoke all on public.supplier_orders from public, anon, authenticated;
grant select on public.supplier_orders to authenticated;

create table public.supplier_webhook_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  connection_id uuid not null,
  event_id text check (event_id is null or char_length(event_id) between 1 and 255),
  event_type text not null check (char_length(event_type) between 1 and 120),
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
  status text not null default 'received' check (status in ('received', 'processed', 'ignored', 'failed')),
  safe_error text check (safe_error is null or char_length(safe_error) <= 500),
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  unique (connection_id, event_id),
  unique (id, organization_id),
  foreign key (connection_id, organization_id) references public.supplier_connections(id, organization_id) on delete cascade
);
create index supplier_webhook_events_org_received_idx on public.supplier_webhook_events(organization_id, received_at desc);
create index supplier_webhook_events_connection_idx on public.supplier_webhook_events(connection_id, status);
alter table public.supplier_webhook_events enable row level security;
create policy "organization members read supplier webhook events" on public.supplier_webhook_events
  for select to authenticated using (exists (
    select 1 from public.organization_members m where m.organization_id = supplier_webhook_events.organization_id and m.user_id = (select auth.uid())
  ));
revoke all on public.supplier_webhook_events from public, anon, authenticated;
grant select on public.supplier_webhook_events to authenticated;

-- ---------------------------------------------------------------------------
-- Connection lifecycle
-- ---------------------------------------------------------------------------

create or replace function public.save_supplier_connection(
  p_organization_id uuid,
  p_provider_key text,
  p_display_name text,
  p_supplier_type text,
  p_credentials_encrypted jsonb,
  p_credential_hint text,
  p_api_mode text,
  p_region text,
  p_settings jsonb,
  p_actor_user_id uuid
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  clean_key text := lower(trim(coalesce(p_provider_key, '')));
  clean_name text := trim(coalesce(p_display_name, ''));
  clean_type text := coalesce(p_supplier_type, 'custom');
  clean_mode text := nullif(coalesce(p_api_mode, ''), '');
  clean_region text := nullif(trim(coalesce(p_region, '')), '');
  clean_settings jsonb := coalesce(p_settings, '{}'::jsonb);
  saved_id uuid;
begin
  if p_actor_user_id is null or not exists (
    select 1 from public.organization_members m
    where m.organization_id = p_organization_id and m.user_id = p_actor_user_id and m.role in ('owner', 'admin')
  ) then raise exception 'Only an owner or admin may manage supplier connections'; end if;
  if clean_key !~ '^[a-z][a-z0-9_-]{1,63}$' then raise exception 'Invalid supplier provider key'; end if;
  if char_length(clean_name) not between 1 and 100 then raise exception 'Supplier display name must be 1-100 characters'; end if;
  if clean_type not in ('print_on_demand', 'wholesale', 'dropshipping', 'manufacturer', 'regional', 'custom') then
    raise exception 'Invalid supplier type'; end if;
  if clean_mode is not null and clean_mode not in ('test', 'live') then raise exception 'Invalid supplier API mode'; end if;
  if clean_region is not null and char_length(clean_region) > 80 then raise exception 'Supplier region is too long'; end if;
  if jsonb_typeof(clean_settings) <> 'object' or octet_length(clean_settings::text) > 20000 then
    raise exception 'Invalid supplier settings'; end if;
  if p_credentials_encrypted is not null and (
    jsonb_typeof(p_credentials_encrypted) <> 'object'
    or exists (select 1 from jsonb_each(p_credentials_encrypted) as e where jsonb_typeof(e.value) <> 'string')
  ) then raise exception 'Invalid encrypted credential envelope'; end if;

  insert into public.supplier_connections (
    organization_id, provider_key, display_name, supplier_type, credentials_encrypted,
    credential_hint, api_mode, region, settings, integration_status
  ) values (
    p_organization_id, clean_key, clean_name, clean_type, p_credentials_encrypted,
    left(coalesce(p_credential_hint, ''), 80), clean_mode, clean_region, clean_settings,
    case when clean_mode = 'live' then 'adapter_implemented' else 'sandbox_tested' end
  ) on conflict (organization_id, provider_key) do update set
    display_name = excluded.display_name,
    supplier_type = excluded.supplier_type,
    credentials_encrypted = coalesce(excluded.credentials_encrypted, public.supplier_connections.credentials_encrypted),
    credential_hint = coalesce(excluded.credential_hint, public.supplier_connections.credential_hint),
    api_mode = coalesce(excluded.api_mode, public.supplier_connections.api_mode),
    region = coalesce(excluded.region, public.supplier_connections.region),
    settings = excluded.settings,
    updated_at = now()
  returning id into saved_id;
  return saved_id;
end;
$$;
revoke all on function public.save_supplier_connection(uuid, text, text, text, jsonb, text, text, text, jsonb, uuid) from public, anon;
grant execute on function public.save_supplier_connection(uuid, text, text, text, jsonb, text, text, text, jsonb, uuid) to authenticated, service_role;

create or replace function public.update_supplier_connection(
  p_connection_id uuid,
  p_organization_id uuid,
  p_display_name text,
  p_enabled boolean,
  p_automatic_sync_enabled boolean,
  p_sync_interval_minutes integer,
  p_settings jsonb,
  p_credentials_encrypted jsonb default null,
  p_credential_hint text default null,
  p_webhook_secret_encrypted jsonb default null,
  p_webhook_secret_hint text default null,
  p_api_mode text default null,
  p_region text default null,
  p_actor_user_id uuid default null
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  connection public.supplier_connections%rowtype;
  clean_name text := trim(coalesce(p_display_name, ''));
  clean_settings jsonb := coalesce(p_settings, '{}'::jsonb);
  clean_interval integer := p_sync_interval_minutes;
begin
  select * into connection from public.supplier_connections
    where id = p_connection_id and organization_id = p_organization_id for update;
  if not found then raise exception 'Supplier connection not found'; end if;
  if p_actor_user_id is null or not exists (
    select 1 from public.organization_members m
    where m.organization_id = p_organization_id and m.user_id = p_actor_user_id and m.role in ('owner', 'admin')
  ) then raise exception 'Only an owner or admin may manage supplier connections'; end if;
  if char_length(clean_name) not between 1 and 100 then raise exception 'Supplier display name must be 1-100 characters'; end if;
  if jsonb_typeof(clean_settings) <> 'object' or octet_length(clean_settings::text) > 20000 then
    raise exception 'Invalid supplier settings'; end if;
  if coalesce(p_automatic_sync_enabled, false) and (not coalesce(p_enabled, connection.enabled) or clean_interval is null) then
    raise exception 'Automatic sync requires the connection to be enabled and an interval'; end if;
  if clean_interval is not null and clean_interval not between 60 and 10080 then
    raise exception 'Sync interval must be 60-10080 minutes'; end if;
  if p_credentials_encrypted is not null and (
    jsonb_typeof(p_credentials_encrypted) <> 'object'
    or exists (select 1 from jsonb_each(p_credentials_encrypted) as e where jsonb_typeof(e.value) <> 'string')
  ) then raise exception 'Invalid encrypted credential envelope'; end if;
  if p_webhook_secret_encrypted is not null and (
    jsonb_typeof(p_webhook_secret_encrypted) <> 'object'
    or exists (select 1 from jsonb_each(p_webhook_secret_encrypted) as e where jsonb_typeof(e.value) <> 'string')
  ) then raise exception 'Invalid encrypted webhook-secret envelope'; end if;

  update public.supplier_connections set
    display_name = clean_name,
    enabled = coalesce(p_enabled, enabled),
    automatic_sync_enabled = coalesce(p_automatic_sync_enabled, automatic_sync_enabled),
    sync_interval_minutes = coalesce(clean_interval, sync_interval_minutes),
    settings = clean_settings,
    credentials_encrypted = coalesce(p_credentials_encrypted, credentials_encrypted),
    credential_hint = coalesce(p_credential_hint, credential_hint),
    webhook_secret_encrypted = coalesce(p_webhook_secret_encrypted, webhook_secret_encrypted),
    webhook_secret_hint = coalesce(p_webhook_secret_hint, webhook_secret_hint),
    api_mode = coalesce(nullif(coalesce(p_api_mode, ''), ''), api_mode),
    region = coalesce(nullif(trim(coalesce(p_region, '')), ''), region),
    updated_at = now()
  where id = p_connection_id and organization_id = p_organization_id;
end;
$$;
revoke all on function public.update_supplier_connection(uuid, uuid, text, boolean, boolean, integer, jsonb, jsonb, text, jsonb, text, text, text, uuid) from public, anon;
grant execute on function public.update_supplier_connection(uuid, uuid, text, boolean, boolean, integer, jsonb, jsonb, text, jsonb, text, text, text, uuid) to authenticated, service_role;

create or replace function public.delete_supplier_connection(p_connection_id uuid, p_organization_id uuid, p_actor_user_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_actor_user_id is null or not exists (
    select 1 from public.organization_members m
    where m.organization_id = p_organization_id and m.user_id = p_actor_user_id and m.role in ('owner', 'admin')
  ) then raise exception 'Only an owner or admin may manage supplier connections'; end if;
  delete from public.supplier_connections
    where id = p_connection_id and organization_id = p_organization_id;
  if not found then raise exception 'Supplier connection not found'; end if;
end;
$$;
revoke all on function public.delete_supplier_connection(uuid, uuid, uuid) from public, anon;
grant execute on function public.delete_supplier_connection(uuid, uuid, uuid) to authenticated, service_role;

create or replace function public.get_supplier_connection_credentials(p_connection_id uuid)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'connection_id', c.id, 'organization_id', c.organization_id, 'provider_key', c.provider_key,
    'supplier_type', c.supplier_type, 'api_mode', c.api_mode, 'status', c.status, 'enabled', c.enabled,
    'credentials_encrypted', c.credentials_encrypted, 'webhook_secret_encrypted', c.webhook_secret_encrypted,
    'settings', c.settings, 'region', c.region, 'integration_status', c.integration_status
  )
  from public.supplier_connections c where c.id = p_connection_id
$$;
revoke all on function public.get_supplier_connection_credentials(uuid) from public, anon, authenticated;
grant execute on function public.get_supplier_connection_credentials(uuid) to service_role;

create or replace function public.mark_supplier_connection_tested(
  p_connection_id uuid, p_ok boolean, p_message text, p_actor_user_id uuid
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  connection public.supplier_connections%rowtype;
begin
  select * into connection from public.supplier_connections where id = p_connection_id for update;
  if not found then raise exception 'Supplier connection not found'; end if;
  if p_actor_user_id is null or not exists (
    select 1 from public.organization_members m
    where m.organization_id = connection.organization_id and m.user_id = p_actor_user_id and m.role in ('owner', 'admin')
  ) then raise exception 'Only an owner or admin may record a supplier connection test'; end if;
  update public.supplier_connections set
    last_connection_test_at = now(),
    last_connection_test_ok = p_ok,
    status = case when p_ok then 'connected' else 'error' end,
    verified_at = case when p_ok then coalesce(verified_at, now()) else verified_at end,
    last_error = left(coalesce(p_message, ''), 500),
    updated_at = now()
  where id = p_connection_id;
  return jsonb_build_object('connection_id', p_connection_id, 'ok', p_ok, 'message', left(coalesce(p_message, ''), 500));
end;
$$;
revoke all on function public.mark_supplier_connection_tested(uuid, boolean, text, uuid) from public, anon;
grant execute on function public.mark_supplier_connection_tested(uuid, boolean, text, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Sync runs and logs
-- ---------------------------------------------------------------------------

create or replace function public.record_supplier_sync_run(
  p_connection_id uuid,
  p_operation text,
  p_idempotency_key text,
  p_status text,
  p_items_seen integer,
  p_items_updated integer,
  p_safe_error text,
  p_attempts integer,
  p_actor_user_id uuid
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  connection public.supplier_connections%rowtype;
  run_id uuid;
  clean_status text := p_status;
  clean_error text := left(coalesce(p_safe_error, ''), 500);
begin
  select * into connection from public.supplier_connections where id = p_connection_id for update;
  if not found then raise exception 'Supplier connection not found'; end if;
  if p_actor_user_id is null or not exists (
    select 1 from public.organization_members m
    where m.organization_id = connection.organization_id and m.user_id = p_actor_user_id and m.role in ('owner', 'admin')
  ) then raise exception 'Only an owner or admin may record supplier synchronization'; end if;
  if p_operation not in ('catalog_import', 'product_sync', 'inventory_sync', 'connection_test', 'order_submit', 'order_sync', 'webhook') then
    raise exception 'Invalid supplier sync operation'; end if;
  if char_length(coalesce(p_idempotency_key, '')) not between 8 and 200 then
    raise exception 'Invalid supplier sync idempotency key'; end if;
  if clean_status not in ('running', 'succeeded', 'partial', 'failed') then raise exception 'Invalid supplier sync status'; end if;
  if coalesce(p_items_seen, 0) < 0 or coalesce(p_items_updated, 0) < 0 or coalesce(p_attempts, 1) not between 1 and 10 then
    raise exception 'Invalid supplier sync counters'; end if;

  select id into run_id from public.supplier_sync_runs
    where connection_id = p_connection_id and idempotency_key = p_idempotency_key;
  if found then
    if clean_status not in ('succeeded', 'partial') then
      update public.supplier_sync_runs set
        status = clean_status, items_seen = coalesce(p_items_seen, items_seen),
        items_updated = coalesce(p_items_updated, items_updated),
        safe_error = clean_error, attempts = coalesce(p_attempts, attempts),
        completed_at = case when clean_status in ('succeeded', 'partial', 'failed') then now() else null end,
        next_retry_at = case when clean_status = 'failed' then now() + interval '15 minutes' else null end
      where id = run_id;
    end if;
    return run_id;
  end if;

  insert into public.supplier_sync_runs (
    organization_id, connection_id, operation, idempotency_key, status,
    items_seen, items_updated, safe_error, attempts, next_retry_at
  ) values (
    connection.organization_id, p_connection_id, p_operation, p_idempotency_key, clean_status,
    coalesce(p_items_seen, 0), coalesce(p_items_updated, 0), clean_error, coalesce(p_attempts, 1),
    case when clean_status = 'failed' then now() + interval '15 minutes' else null end
  ) returning id into run_id;

  if clean_status in ('succeeded', 'partial') then
    update public.supplier_connections set
      last_sync_at = now(),
      last_sync_status = clean_status,
      last_error = clean_error,
      updated_at = now()
    where id = p_connection_id;
  elsif clean_status = 'failed' then
    update public.supplier_connections set last_error = clean_error, updated_at = now() where id = p_connection_id;
  end if;
  return run_id;
end;
$$;
revoke all on function public.record_supplier_sync_run(uuid, text, text, text, integer, integer, text, integer, uuid) from public, anon;
grant execute on function public.record_supplier_sync_run(uuid, text, text, text, integer, integer, text, integer, uuid) to authenticated, service_role;

create or replace function public.record_supplier_operation_log(
  p_connection_id uuid,
  p_operation text,
  p_level text,
  p_message text,
  p_metadata jsonb,
  p_actor_user_id uuid
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  connection public.supplier_connections%rowtype;
  log_id uuid;
begin
  select * into connection from public.supplier_connections where id = p_connection_id;
  if not found then raise exception 'Supplier connection not found'; end if;
  if p_actor_user_id is null or not exists (
    select 1 from public.organization_members m
    where m.organization_id = connection.organization_id and m.user_id = p_actor_user_id and m.role in ('owner', 'admin')
  ) then raise exception 'Only an owner or admin may write supplier logs'; end if;
  if p_operation not in ('catalog_import', 'product_sync', 'inventory_sync', 'connection_test', 'order_submit', 'order_sync', 'webhook') then
    raise exception 'Invalid supplier operation'; end if;
  if p_level not in ('info', 'warning', 'error') then raise exception 'Invalid supplier log level'; end if;
  if char_length(coalesce(p_message, '')) not between 1 and 500 then raise exception 'Supplier log message must be 1-500 characters'; end if;
  insert into public.supplier_operation_logs (organization_id, connection_id, operation, level, message, metadata)
  values (connection.organization_id, p_connection_id, p_operation, p_level, p_message, coalesce(p_metadata, '{}'::jsonb))
  returning id into log_id;
  return log_id;
end;
$$;
revoke all on function public.record_supplier_operation_log(uuid, text, text, text, jsonb, uuid) from public, anon;
grant execute on function public.record_supplier_operation_log(uuid, text, text, text, jsonb, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Catalog, inventory and mapping
-- ---------------------------------------------------------------------------

create or replace function public.save_supplier_product(
  p_connection_id uuid,
  p_organization_id uuid,
  p_external_product_id text,
  p_name text,
  p_description text,
  p_images jsonb,
  p_sku text,
  p_cost_minor bigint,
  p_currency text,
  p_availability text,
  p_shipping_information jsonb,
  p_provider_metadata jsonb,
  p_external_updated_at timestamptz,
  p_actor_user_id uuid
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  connection public.supplier_connections%rowtype;
  product_id uuid;
begin
  select * into connection from public.supplier_connections
    where id = p_connection_id and organization_id = p_organization_id;
  if not found then raise exception 'Supplier connection not found'; end if;
  if p_actor_user_id is null or not exists (
    select 1 from public.organization_members m
    where m.organization_id = p_organization_id and m.user_id = p_actor_user_id and m.role in ('owner', 'admin')
  ) then raise exception 'Only an owner or admin may import supplier products'; end if;
  if char_length(coalesce(p_external_product_id, '')) not between 1 and 255 then raise exception 'Invalid external product id'; end if;
  if char_length(coalesce(p_name, '')) not between 1 and 250 then raise exception 'Invalid supplier product name'; end if;
  if p_availability not in ('available', 'unavailable', 'unknown') then raise exception 'Invalid supplier availability'; end if;

  insert into public.supplier_products (
    organization_id, connection_id, external_product_id, name, description, images, sku,
    cost_minor, currency, availability, shipping_information, provider_metadata, external_updated_at
  ) values (
    p_organization_id, p_connection_id, p_external_product_id, p_name, coalesce(p_description, ''),
    coalesce(p_images, '[]'::jsonb), left(coalesce(p_sku, ''), 128), p_cost_minor,
    nullif(coalesce(p_currency, ''), ''), p_availability,
    coalesce(p_shipping_information, '{}'::jsonb), coalesce(p_provider_metadata, '{}'::jsonb), p_external_updated_at
  ) on conflict (connection_id, external_product_id) do update set
    name = excluded.name, description = excluded.description, images = excluded.images,
    sku = excluded.sku, cost_minor = excluded.cost_minor, currency = excluded.currency,
    availability = excluded.availability, shipping_information = excluded.shipping_information,
    provider_metadata = excluded.provider_metadata, external_updated_at = excluded.external_updated_at,
    imported_at = now()
  returning id into product_id;
  return product_id;
end;
$$;
revoke all on function public.save_supplier_product(uuid, uuid, text, text, text, jsonb, text, bigint, text, text, jsonb, jsonb, timestamptz, uuid) from public, anon;
grant execute on function public.save_supplier_product(uuid, uuid, text, text, text, jsonb, text, bigint, text, text, jsonb, jsonb, timestamptz, uuid) to authenticated, service_role;

create or replace function public.save_supplier_variant(
  p_supplier_product_id uuid,
  p_organization_id uuid,
  p_external_variant_id text,
  p_sku text,
  p_name text,
  p_options jsonb,
  p_cost_minor bigint,
  p_currency text,
  p_inventory_quantity integer,
  p_availability text,
  p_actor_user_id uuid
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  product public.supplier_products%rowtype;
  variant_id uuid;
begin
  select * into product from public.supplier_products
    where id = p_supplier_product_id and organization_id = p_organization_id;
  if not found then raise exception 'Supplier product not found'; end if;
  if p_actor_user_id is null or not exists (
    select 1 from public.organization_members m
    where m.organization_id = p_organization_id and m.user_id = p_actor_user_id and m.role in ('owner', 'admin')
  ) then raise exception 'Only an owner or admin may import supplier variants'; end if;
  if char_length(coalesce(p_external_variant_id, '')) not between 1 and 255 then raise exception 'Invalid external variant id'; end if;
  if char_length(coalesce(p_name, '')) not between 1 and 250 then raise exception 'Invalid supplier variant name'; end if;
  if p_availability not in ('available', 'unavailable', 'unknown') then raise exception 'Invalid supplier availability'; end if;

  insert into public.supplier_variants (
    organization_id, supplier_product_id, external_variant_id, sku, name, options,
    cost_minor, currency, inventory_quantity, availability, updated_at
  ) values (
    p_organization_id, p_supplier_product_id, p_external_variant_id, left(coalesce(p_sku, ''), 128),
    p_name, coalesce(p_options, '{}'::jsonb), p_cost_minor, nullif(coalesce(p_currency, ''), ''),
    p_inventory_quantity, p_availability, now()
  ) on conflict (supplier_product_id, external_variant_id) do update set
    sku = excluded.sku, name = excluded.name, options = excluded.options,
    cost_minor = excluded.cost_minor, currency = excluded.currency,
    inventory_quantity = excluded.inventory_quantity, availability = excluded.availability,
    updated_at = now()
  returning id into variant_id;
  return variant_id;
end;
$$;
revoke all on function public.save_supplier_variant(uuid, uuid, text, text, text, jsonb, bigint, text, integer, text, uuid) from public, anon;
grant execute on function public.save_supplier_variant(uuid, uuid, text, text, text, jsonb, bigint, text, integer, text, uuid) to authenticated, service_role;

create or replace function public.save_supplier_inventory(
  p_supplier_variant_id uuid,
  p_organization_id uuid,
  p_quantity integer,
  p_availability text,
  p_source_updated_at timestamptz,
  p_actor_user_id uuid
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  variant public.supplier_variants%rowtype;
begin
  select * into variant from public.supplier_variants
    where id = p_supplier_variant_id and organization_id = p_organization_id;
  if not found then raise exception 'Supplier variant not found'; end if;
  if p_actor_user_id is null or not exists (
    select 1 from public.organization_members m
    where m.organization_id = p_organization_id and m.user_id = p_actor_user_id and m.role in ('owner', 'admin')
  ) then raise exception 'Only an owner or admin may synchronize supplier inventory'; end if;
  if p_availability not in ('available', 'unavailable', 'unknown') then raise exception 'Invalid supplier availability'; end if;
  if p_quantity is not null and p_quantity < 0 then raise exception 'Inventory quantity cannot be negative'; end if;

  insert into public.supplier_inventory (organization_id, supplier_variant_id, quantity, availability, source_updated_at, synced_at)
  values (p_organization_id, p_supplier_variant_id, p_quantity, p_availability, p_source_updated_at, now())
  on conflict (supplier_variant_id) do update set
    quantity = excluded.quantity, availability = excluded.availability,
    source_updated_at = excluded.source_updated_at, synced_at = now();
  update public.supplier_variants set
    inventory_quantity = coalesce(p_quantity, inventory_quantity),
    availability = p_availability,
    updated_at = now()
  where id = p_supplier_variant_id;
end;
$$;
revoke all on function public.save_supplier_inventory(uuid, uuid, integer, text, timestamptz, uuid) from public, anon;
grant execute on function public.save_supplier_inventory(uuid, uuid, integer, text, timestamptz, uuid) to authenticated, service_role;

create or replace function public.save_supplier_mapping(
  p_merchant_product_id uuid,
  p_supplier_variant_id uuid,
  p_organization_id uuid,
  p_price_rule jsonb,
  p_auto_sync_inventory boolean,
  p_auto_submit_orders boolean,
  p_actor_user_id uuid
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.merchant_products where id = p_merchant_product_id and organization_id = p_organization_id) then
    raise exception 'Merchant product not found'; end if;
  if not exists (select 1 from public.supplier_variants where id = p_supplier_variant_id and organization_id = p_organization_id) then
    raise exception 'Supplier variant not found'; end if;
  if p_actor_user_id is null or not exists (
    select 1 from public.organization_members m
    where m.organization_id = p_organization_id and m.user_id = p_actor_user_id and m.role in ('owner', 'admin')
  ) then raise exception 'Only an owner or admin may manage supplier mappings'; end if;
  if jsonb_typeof(coalesce(p_price_rule, '{}'::jsonb)) <> 'object' then raise exception 'Invalid supplier price rule'; end if;

  insert into public.supplier_product_mappings (
    organization_id, merchant_product_id, supplier_variant_id, price_rule,
    auto_sync_inventory, auto_submit_orders, updated_at
  ) values (
    p_organization_id, p_merchant_product_id, p_supplier_variant_id, coalesce(p_price_rule, '{}'::jsonb),
    coalesce(p_auto_sync_inventory, false), coalesce(p_auto_submit_orders, false), now()
  ) on conflict (merchant_product_id, supplier_variant_id) do update set
    price_rule = excluded.price_rule,
    auto_sync_inventory = excluded.auto_sync_inventory,
    auto_submit_orders = excluded.auto_submit_orders,
    updated_at = now();
end;
$$;
revoke all on function public.save_supplier_mapping(uuid, uuid, uuid, jsonb, boolean, boolean, uuid) from public, anon;
grant execute on function public.save_supplier_mapping(uuid, uuid, uuid, jsonb, boolean, boolean, uuid) to authenticated, service_role;

create or replace function public.delete_supplier_mapping(
  p_merchant_product_id uuid, p_supplier_variant_id uuid, p_organization_id uuid, p_actor_user_id uuid
) returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_actor_user_id is null or not exists (
    select 1 from public.organization_members m
    where m.organization_id = p_organization_id and m.user_id = p_actor_user_id and m.role in ('owner', 'admin')
  ) then raise exception 'Only an owner or admin may manage supplier mappings'; end if;
  delete from public.supplier_product_mappings
    where merchant_product_id = p_merchant_product_id and supplier_variant_id = p_supplier_variant_id
      and organization_id = p_organization_id;
end;
$$;
revoke all on function public.delete_supplier_mapping(uuid, uuid, uuid, uuid) from public, anon;
grant execute on function public.delete_supplier_mapping(uuid, uuid, uuid, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Supplier orders and webhooks
-- ---------------------------------------------------------------------------

create or replace function public.record_supplier_order(
  p_connection_id uuid,
  p_organization_id uuid,
  p_order_id uuid,
  p_external_order_id text,
  p_status text,
  p_tracking_number text,
  p_tracking_url text,
  p_carrier text,
  p_items jsonb,
  p_idempotency_key text,
  p_provider_metadata jsonb,
  p_safe_error text,
  p_actor_user_id uuid
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  connection public.supplier_connections%rowtype;
  order_row public.orders%rowtype;
  supplier_order_id uuid;
begin
  select * into connection from public.supplier_connections
    where id = p_connection_id and organization_id = p_organization_id;
  if not found then raise exception 'Supplier connection not found'; end if;
  select * into order_row from public.orders where id = p_order_id and organization_id = p_organization_id;
  if not found then raise exception 'Order not found'; end if;
  if p_actor_user_id is null or not exists (
    select 1 from public.organization_members m
    where m.organization_id = p_organization_id and m.user_id = p_actor_user_id and m.role in ('owner', 'admin')
  ) then raise exception 'Only an owner or admin may submit supplier orders'; end if;
  if char_length(coalesce(p_external_order_id, '')) not between 1 and 200 then raise exception 'Invalid external order id'; end if;
  if char_length(coalesce(p_idempotency_key, '')) not between 8 and 200 then raise exception 'Invalid supplier order idempotency key'; end if;
  if p_status not in ('pending', 'accepted', 'processing', 'shipped', 'delivered', 'cancelled', 'failed', 'unknown') then
    raise exception 'Invalid supplier order status'; end if;

  insert into public.supplier_orders (
    organization_id, connection_id, order_id, external_order_id, status,
    tracking_number, tracking_url, carrier, items, idempotency_key,
    provider_metadata, safe_error, submitted_at, last_sync_at
  ) values (
    p_organization_id, p_connection_id, p_order_id, p_external_order_id, p_status,
    left(coalesce(p_tracking_number, ''), 200), left(coalesce(p_tracking_url, ''), 2048),
    left(coalesce(p_carrier, ''), 100), coalesce(p_items, '[]'::jsonb), p_idempotency_key,
    coalesce(p_provider_metadata, '{}'::jsonb), left(coalesce(p_safe_error, ''), 500), now(), now()
  ) on conflict (connection_id, idempotency_key) do update set
    status = excluded.status,
    tracking_number = coalesce(excluded.tracking_number, public.supplier_orders.tracking_number),
    tracking_url = coalesce(excluded.tracking_url, public.supplier_orders.tracking_url),
    carrier = coalesce(excluded.carrier, public.supplier_orders.carrier),
    items = excluded.items,
    provider_metadata = excluded.provider_metadata,
    safe_error = excluded.safe_error,
    last_sync_at = now(),
    updated_at = now()
  returning id into supplier_order_id;
  return supplier_order_id;
end;
$$;
revoke all on function public.record_supplier_order(uuid, uuid, uuid, text, text, text, text, text, jsonb, text, jsonb, text, uuid) from public, anon;
grant execute on function public.record_supplier_order(uuid, uuid, uuid, text, text, text, text, text, jsonb, text, jsonb, text, uuid) to authenticated, service_role;

create or replace function public.update_supplier_order(
  p_connection_id uuid,
  p_external_order_id text,
  p_status text,
  p_tracking_number text,
  p_tracking_url text,
  p_carrier text,
  p_provider_metadata jsonb,
  p_safe_error text,
  p_actor_user_id uuid
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  connection public.supplier_connections%rowtype;
begin
  select * into connection from public.supplier_connections where id = p_connection_id;
  if not found then raise exception 'Supplier connection not found'; end if;
  if p_actor_user_id is null or not exists (
    select 1 from public.organization_members m
    where m.organization_id = connection.organization_id and m.user_id = p_actor_user_id and m.role in ('owner', 'admin')
  ) then raise exception 'Only an owner or admin may update supplier orders'; end if;
  if p_status not in ('pending', 'accepted', 'processing', 'shipped', 'delivered', 'cancelled', 'failed', 'unknown') then
    raise exception 'Invalid supplier order status'; end if;
  update public.supplier_orders set
    status = p_status,
    tracking_number = coalesce(nullif(trim(coalesce(p_tracking_number, '')), ''), tracking_number),
    tracking_url = coalesce(nullif(trim(coalesce(p_tracking_url, '')), ''), tracking_url),
    carrier = coalesce(nullif(trim(coalesce(p_carrier, '')), ''), carrier),
    provider_metadata = coalesce(p_provider_metadata, provider_metadata),
    safe_error = left(coalesce(p_safe_error, ''), 500),
    last_sync_at = now(),
    updated_at = now()
  where connection_id = p_connection_id and external_order_id = p_external_order_id;
  if not found then raise exception 'Supplier order not found'; end if;
end;
$$;
revoke all on function public.update_supplier_order(uuid, text, text, text, text, text, jsonb, text, uuid) from public, anon;
grant execute on function public.update_supplier_order(uuid, text, text, text, text, text, jsonb, text, uuid) to authenticated, service_role;

create or replace function public.record_supplier_webhook_event(
  p_connection_id uuid,
  p_organization_id uuid,
  p_event_id text,
  p_event_type text,
  p_payload jsonb,
  p_status text,
  p_safe_error text,
  p_actor_user_id uuid
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  connection public.supplier_connections%rowtype;
  event_row_id uuid;
begin
  select * into connection from public.supplier_connections
    where id = p_connection_id and organization_id = p_organization_id;
  if not found then raise exception 'Supplier connection not found'; end if;
  if p_actor_user_id is not null and not exists (
    select 1 from public.organization_members m
    where m.organization_id = p_organization_id and m.user_id = p_actor_user_id and m.role in ('owner', 'admin')
  ) then raise exception 'Only an owner or admin may record supplier webhooks'; end if;
  if char_length(coalesce(p_event_type, '')) not between 1 and 120 then raise exception 'Invalid supplier webhook event type'; end if;
  if p_status not in ('received', 'processed', 'ignored', 'failed') then raise exception 'Invalid supplier webhook status'; end if;

  insert into public.supplier_webhook_events (
    organization_id, connection_id, event_id, event_type, payload, status, safe_error, received_at
  ) values (
    p_organization_id, p_connection_id, left(coalesce(p_event_id, ''), 255), p_event_type,
    coalesce(p_payload, '{}'::jsonb), p_status, left(coalesce(p_safe_error, ''), 500), now()
  ) on conflict (connection_id, event_id) do update set
    status = excluded.status,
    safe_error = excluded.safe_error,
    payload = excluded.payload,
    processed_at = case when excluded.status in ('processed', 'ignored', 'failed') then now() else public.supplier_webhook_events.processed_at end
  returning id into event_row_id;
  return event_row_id;
end;
$$;
revoke all on function public.record_supplier_webhook_event(uuid, uuid, text, text, jsonb, text, text, uuid) from public, anon;
grant execute on function public.record_supplier_webhook_event(uuid, uuid, text, text, jsonb, text, text, uuid) to authenticated, service_role;

create or replace function public.mark_supplier_webhook_processed(
  p_connection_id uuid, p_event_id text, p_status text, p_safe_error text
) returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_status not in ('processed', 'ignored', 'failed') then raise exception 'Invalid supplier webhook status'; end if;
  update public.supplier_webhook_events set
    status = p_status, safe_error = left(coalesce(p_safe_error, ''), 500), processed_at = now()
  where connection_id = p_connection_id and event_id = p_event_id;
  if not found then raise exception 'Supplier webhook event not found'; end if;
end;
$$;
revoke all on function public.mark_supplier_webhook_processed(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.mark_supplier_webhook_processed(uuid, text, text, text) to service_role;

create or replace function public.save_supplier_sync_cursor(
  p_connection_id uuid, p_cursor text, p_actor_user_id uuid
) returns void language plpgsql security definer set search_path = '' as $$
declare
  connection public.supplier_connections%rowtype;
begin
  select * into connection from public.supplier_connections where id = p_connection_id;
  if not found then raise exception 'Supplier connection not found'; end if;
  if p_actor_user_id is null or not exists (
    select 1 from public.organization_members m
    where m.organization_id = connection.organization_id and m.user_id = p_actor_user_id and m.role in ('owner', 'admin')
  ) then raise exception 'Only an owner or admin may update supplier sync state'; end if;
  update public.supplier_connections set
    sync_cursor = left(coalesce(p_cursor, ''), 200), updated_at = now()
  where id = p_connection_id;
end;
$$;
revoke all on function public.save_supplier_sync_cursor(uuid, text, uuid) from public, anon;
grant execute on function public.save_supplier_sync_cursor(uuid, text, uuid) to authenticated, service_role;

create or replace function public.get_due_supplier_syncs()
returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'connection_id', c.id, 'organization_id', c.organization_id, 'provider_key', c.provider_key,
    'display_name', c.display_name, 'supplier_type', c.supplier_type, 'sync_interval_minutes', c.sync_interval_minutes,
    'last_sync_at', c.last_sync_at, 'settings', c.settings
  ) order by c.created_at), '[]'::jsonb)
  from public.supplier_connections c
  where c.enabled and c.status = 'connected' and c.automatic_sync_enabled
    and c.sync_interval_minutes is not null
    and (c.last_sync_at is null or c.last_sync_at + (c.sync_interval_minutes || ' minutes')::interval <= now())
$$;
revoke all on function public.get_due_supplier_syncs() from public, anon, authenticated;
grant execute on function public.get_due_supplier_syncs() to service_role;
