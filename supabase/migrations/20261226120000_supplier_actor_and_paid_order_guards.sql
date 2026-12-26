-- Phase 6 hardening: supplier RPC actor resolution and paid-order guard.
-- Follow-up to 20261226082151_supplier_adapter_engine.sql (already applied in
-- Preview; intentionally not edited). Every supplier RPC that accepted a
-- caller-supplied p_actor_user_id is dropped and recreated with the same
-- signature (plus a default) and the same body, except that the actor is now
-- resolved server-side:
--   * signed-in (authenticated) callers are identified ONLY by auth.uid();
--     a supplied p_actor_user_id that does not match auth.uid() is rejected
--     and a supplied ID is never used for authorization;
--   * only the service role (request.jwt.claim.role = 'service_role') may
--     pass an actor ID, which is then validated against organization
--     membership exactly as before;
--   * only the service role may omit the actor entirely, and only where the
--     operation is a system record (webhook events, operation logs).
-- record_supplier_order additionally re-validates, in the database, that the
-- order is verified paid, not cancelled and not fully refunded.
-- Additive/security-only: no tables, columns or data are changed.

create or replace function public.supplier_effective_actor(p_actor_user_id uuid default null)
returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
begin
  if coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role' then
    return p_actor_user_id;
  end if;
  if v_uid is not null and p_actor_user_id is not null and p_actor_user_id <> v_uid then
    raise exception 'Supplier actor does not match the authenticated user';
  end if;
  return v_uid;
end;
$$;
revoke all on function public.supplier_effective_actor(uuid) from public, anon, authenticated;
grant execute on function public.supplier_effective_actor(uuid) to service_role;

create or replace function public.assert_supplier_org_manager(
  p_organization_id uuid,
  p_actor_user_id uuid default null,
  p_message text default 'Only an owner or admin may manage supplier connections',
  p_allow_service_without_actor boolean default false
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := public.supplier_effective_actor(p_actor_user_id);
begin
  if p_allow_service_without_actor
     and coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role'
     and v_actor is null then
    return;
  end if;
  if v_actor is null or not exists (
    select 1 from public.organization_members m
    where m.organization_id = p_organization_id and m.user_id = v_actor and m.role in ('owner', 'admin')
  ) then raise exception '%', p_message; end if;
end;
$$;
revoke all on function public.assert_supplier_org_manager(uuid, uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.assert_supplier_org_manager(uuid, uuid, text, boolean) to service_role;

drop function if exists public.save_supplier_connection(uuid, text, text, text, jsonb, text, text, text, jsonb, uuid);
drop function if exists public.update_supplier_connection(uuid, uuid, text, boolean, boolean, integer, jsonb, jsonb, text, jsonb, text, text, text, uuid);
drop function if exists public.delete_supplier_connection(uuid, uuid, uuid);
drop function if exists public.mark_supplier_connection_tested(uuid, boolean, text, uuid);
drop function if exists public.record_supplier_sync_run(uuid, text, text, text, integer, integer, text, integer, uuid);
drop function if exists public.record_supplier_operation_log(uuid, text, text, text, jsonb, uuid);
drop function if exists public.save_supplier_product(uuid, uuid, text, text, text, jsonb, text, bigint, text, text, jsonb, jsonb, timestamptz, uuid);
drop function if exists public.save_supplier_variant(uuid, uuid, text, text, text, jsonb, bigint, text, integer, text, uuid);
drop function if exists public.save_supplier_inventory(uuid, uuid, integer, text, timestamptz, uuid);
drop function if exists public.save_supplier_mapping(uuid, uuid, uuid, jsonb, boolean, boolean, uuid);
drop function if exists public.delete_supplier_mapping(uuid, uuid, uuid, uuid);
drop function if exists public.record_supplier_order(uuid, uuid, uuid, text, text, text, text, text, jsonb, text, jsonb, text, uuid);
drop function if exists public.update_supplier_order(uuid, text, text, text, text, text, jsonb, text, uuid);
drop function if exists public.record_supplier_webhook_event(uuid, uuid, text, text, jsonb, text, text, uuid);
drop function if exists public.save_supplier_sync_cursor(uuid, text, uuid);

create function public.save_supplier_connection(
  p_organization_id uuid,
  p_provider_key text,
  p_display_name text,
  p_supplier_type text,
  p_credentials_encrypted jsonb,
  p_credential_hint text,
  p_api_mode text,
  p_region text,
  p_settings jsonb,
  p_actor_user_id uuid default null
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
  perform public.assert_supplier_org_manager(p_organization_id, p_actor_user_id, 'Only an owner or admin may manage supplier connections');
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
create function public.update_supplier_connection(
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
  perform public.assert_supplier_org_manager(p_organization_id, p_actor_user_id, 'Only an owner or admin may manage supplier connections');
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
create function public.delete_supplier_connection(p_connection_id uuid, p_organization_id uuid, p_actor_user_id uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.assert_supplier_org_manager(p_organization_id, p_actor_user_id, 'Only an owner or admin may manage supplier connections');
  delete from public.supplier_connections
    where id = p_connection_id and organization_id = p_organization_id;
  if not found then raise exception 'Supplier connection not found'; end if;
end;
$$;
revoke all on function public.delete_supplier_connection(uuid, uuid, uuid) from public, anon;
grant execute on function public.delete_supplier_connection(uuid, uuid, uuid) to authenticated, service_role;
create function public.mark_supplier_connection_tested(
  p_connection_id uuid, p_ok boolean, p_message text, p_actor_user_id uuid default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  connection public.supplier_connections%rowtype;
begin
  select * into connection from public.supplier_connections where id = p_connection_id for update;
  if not found then raise exception 'Supplier connection not found'; end if;
  perform public.assert_supplier_org_manager(connection.organization_id, p_actor_user_id, 'Only an owner or admin may record a supplier connection test');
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
create function public.record_supplier_sync_run(
  p_connection_id uuid,
  p_operation text,
  p_idempotency_key text,
  p_status text,
  p_items_seen integer,
  p_items_updated integer,
  p_safe_error text,
  p_attempts integer,
  p_actor_user_id uuid default null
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
  perform public.assert_supplier_org_manager(connection.organization_id, p_actor_user_id, 'Only an owner or admin may record supplier synchronization');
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
create function public.record_supplier_operation_log(
  p_connection_id uuid,
  p_operation text,
  p_level text,
  p_message text,
  p_metadata jsonb,
  p_actor_user_id uuid default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  connection public.supplier_connections%rowtype;
  log_id uuid;
begin
  select * into connection from public.supplier_connections where id = p_connection_id;
  if not found then raise exception 'Supplier connection not found'; end if;
  perform public.assert_supplier_org_manager(connection.organization_id, p_actor_user_id, 'Only an owner or admin may write supplier logs', true);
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
create function public.save_supplier_product(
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
  p_actor_user_id uuid default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  connection public.supplier_connections%rowtype;
  product_id uuid;
begin
  select * into connection from public.supplier_connections
    where id = p_connection_id and organization_id = p_organization_id;
  if not found then raise exception 'Supplier connection not found'; end if;
  perform public.assert_supplier_org_manager(p_organization_id, p_actor_user_id, 'Only an owner or admin may import supplier products');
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
create function public.save_supplier_variant(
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
  p_actor_user_id uuid default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  product public.supplier_products%rowtype;
  variant_id uuid;
begin
  select * into product from public.supplier_products
    where id = p_supplier_product_id and organization_id = p_organization_id;
  if not found then raise exception 'Supplier product not found'; end if;
  perform public.assert_supplier_org_manager(p_organization_id, p_actor_user_id, 'Only an owner or admin may import supplier variants');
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
create function public.save_supplier_inventory(
  p_supplier_variant_id uuid,
  p_organization_id uuid,
  p_quantity integer,
  p_availability text,
  p_source_updated_at timestamptz,
  p_actor_user_id uuid default null
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  variant public.supplier_variants%rowtype;
begin
  select * into variant from public.supplier_variants
    where id = p_supplier_variant_id and organization_id = p_organization_id;
  if not found then raise exception 'Supplier variant not found'; end if;
  perform public.assert_supplier_org_manager(p_organization_id, p_actor_user_id, 'Only an owner or admin may synchronize supplier inventory');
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
create function public.save_supplier_mapping(
  p_merchant_product_id uuid,
  p_supplier_variant_id uuid,
  p_organization_id uuid,
  p_price_rule jsonb,
  p_auto_sync_inventory boolean,
  p_auto_submit_orders boolean,
  p_actor_user_id uuid default null
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.merchant_products where id = p_merchant_product_id and organization_id = p_organization_id) then
    raise exception 'Merchant product not found'; end if;
  if not exists (select 1 from public.supplier_variants where id = p_supplier_variant_id and organization_id = p_organization_id) then
    raise exception 'Supplier variant not found'; end if;
  perform public.assert_supplier_org_manager(p_organization_id, p_actor_user_id, 'Only an owner or admin may manage supplier mappings');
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
create function public.delete_supplier_mapping(
  p_merchant_product_id uuid, p_supplier_variant_id uuid, p_organization_id uuid, p_actor_user_id uuid default null
) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.assert_supplier_org_manager(p_organization_id, p_actor_user_id, 'Only an owner or admin may manage supplier mappings');
  delete from public.supplier_product_mappings
    where merchant_product_id = p_merchant_product_id and supplier_variant_id = p_supplier_variant_id
      and organization_id = p_organization_id;
end;
$$;
revoke all on function public.delete_supplier_mapping(uuid, uuid, uuid, uuid) from public, anon;
grant execute on function public.delete_supplier_mapping(uuid, uuid, uuid, uuid) to authenticated, service_role;
create function public.record_supplier_order(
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
  p_actor_user_id uuid default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  connection public.supplier_connections%rowtype;
  order_row public.orders%rowtype;
  supplier_order_id uuid;
  paid_minor bigint := 0;
  refunded_minor bigint := 0;
begin
  select * into connection from public.supplier_connections
    where id = p_connection_id and organization_id = p_organization_id;
  if not found then raise exception 'Supplier connection not found'; end if;
  select * into order_row from public.orders where id = p_order_id and organization_id = p_organization_id;
  if not found then raise exception 'Order not found'; end if;
  perform public.assert_supplier_org_manager(p_organization_id, p_actor_user_id, 'Only an owner or admin may submit supplier orders');
  -- Paid-order guard (defense in depth behind engine.assertFulfillablePaidOrder):
  -- a supplier order can only be recorded for a verified, paid, non-cancelled
  -- order that has not been fully refunded in the payment ledger.
  if order_row.payment_status <> 'paid' or order_row.payment_verified_at is null or order_row.status = 'cancelled' then
    raise exception 'Only verified, paid, non-cancelled orders can be submitted to a supplier';
  end if;
  select coalesce(sum(amount_minor), 0) into paid_minor from public.payment_transactions
    where order_id = p_order_id and transaction_type = 'payment' and status = 'succeeded';
  select coalesce(sum(amount_minor), 0) into refunded_minor from public.payment_transactions
    where order_id = p_order_id and transaction_type = 'refund' and status = 'succeeded';
  if paid_minor > 0 and refunded_minor >= paid_minor then
    raise exception 'Refunded orders cannot be submitted to a supplier';
  end if;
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
create function public.update_supplier_order(
  p_connection_id uuid,
  p_external_order_id text,
  p_status text,
  p_tracking_number text,
  p_tracking_url text,
  p_carrier text,
  p_provider_metadata jsonb,
  p_safe_error text,
  p_actor_user_id uuid default null
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  connection public.supplier_connections%rowtype;
begin
  select * into connection from public.supplier_connections where id = p_connection_id;
  if not found then raise exception 'Supplier connection not found'; end if;
  perform public.assert_supplier_org_manager(connection.organization_id, p_actor_user_id, 'Only an owner or admin may update supplier orders');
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
create function public.record_supplier_webhook_event(
  p_connection_id uuid,
  p_organization_id uuid,
  p_event_id text,
  p_event_type text,
  p_payload jsonb,
  p_status text,
  p_safe_error text,
  p_actor_user_id uuid default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  connection public.supplier_connections%rowtype;
  event_row_id uuid;
begin
  select * into connection from public.supplier_connections
    where id = p_connection_id and organization_id = p_organization_id;
  if not found then raise exception 'Supplier connection not found'; end if;
  perform public.assert_supplier_org_manager(p_organization_id, p_actor_user_id, 'Only an owner or admin may record supplier webhooks', true);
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
create function public.save_supplier_sync_cursor(
  p_connection_id uuid, p_cursor text, p_actor_user_id uuid default null
) returns void language plpgsql security definer set search_path = '' as $$
declare
  connection public.supplier_connections%rowtype;
begin
  select * into connection from public.supplier_connections where id = p_connection_id;
  if not found then raise exception 'Supplier connection not found'; end if;
  perform public.assert_supplier_org_manager(connection.organization_id, p_actor_user_id, 'Only an owner or admin may update supplier sync state');
  update public.supplier_connections set
    sync_cursor = left(coalesce(p_cursor, ''), 200), updated_at = now()
  where id = p_connection_id;
end;
$$;
revoke all on function public.save_supplier_sync_cursor(uuid, text, uuid) from public, anon;
grant execute on function public.save_supplier_sync_cursor(uuid, text, uuid) to authenticated, service_role;
