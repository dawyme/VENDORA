-- Phase 4 (4/4): Merchant operations (provider/shipping configuration, refunds,
-- fulfilment, financial summaries) and read-only platform oversight plus an
-- explicitly authorized, audited reconciliation operation.

-- Phase 4 makes checkout/payments available in the roadmap plan definition while
-- leaving unrelated future capabilities (analytics, marketing) untouched.
update public.platform_plans
set entitlements = jsonb_set(
      jsonb_set(
        entitlements, '{features,standard_checkout}', '"available"'::jsonb, true
      ),
      '{features,payments}', '"available"'::jsonb, true
    ),
    description = 'Permanently free. Build one VENDORA-hosted storefront with products, variants, inventory, customers, checkout, verified provider payments, refunds and fulfilment. Provider credentials are configured per deployment.',
    updated_at = now()
where code = 'starter';

-- Restore reserved stock once for an order. Idempotency keys make repeated calls
-- (duplicate webhooks, retries, repeated refunds) safe.
create function public.commerce_restore_reserved_inventory(p_order_id uuid, p_reference_id uuid)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  o public.orders%rowtype;
  item_row record;
  restored integer := 0;
begin
  select * into o from public.orders where id = p_order_id for update;
  if not found or not o.inventory_reserved then return 0; end if;
  if exists (
    select 1 from public.fulfilments f
    where f.order_id = p_order_id and f.status <> 'cancelled'
  ) then
    return 0;
  end if;
  for item_row in
    select oi.variant_id, sum(oi.quantity)::integer as quantity
    from public.order_items oi
    where oi.order_id = p_order_id and oi.variant_id is not null
    group by oi.variant_id
    order by oi.variant_id
  loop
    if exists (
      select 1 from public.inventory_movements mv
      where mv.organization_id = o.organization_id
        and mv.idempotency_key = p_order_id::text || ':reserve:' || item_row.variant_id::text
    ) then
      perform public.commerce_apply_inventory_delta(
        o.organization_id, item_row.variant_id, item_row.quantity, 'order_cancelled',
        'order', p_order_id, p_order_id::text || ':restore:' || p_reference_id::text || ':' || item_row.variant_id::text,
        'Restored after cancellation or full refund', null
      );
      restored := restored + 1;
    end if;
  end loop;
  update public.orders set inventory_reserved = false, updated_at = now() where id = p_order_id;
  return restored;
end;
$$;
revoke all on function public.commerce_restore_reserved_inventory(uuid, uuid) from public, anon, authenticated;

-- Provider activation (owner/admin only). No secret is stored in the database.
create function public.save_payment_provider_config(
  p_organization_id uuid,
  p_provider_code text,
  p_mode text,
  p_enabled boolean,
  p_display_name text,
  p_supported_currencies text[]
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  clean_code text := trim(coalesce(p_provider_code, ''));
  clean_mode text := trim(coalesce(p_mode, 'disabled'));
  clean_name text := trim(coalesce(p_display_name, 'Online payment'));
  currencies text[];
  saved_id uuid;
  c text;
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if clean_code not in ('stripe', 'sandbox') then raise exception 'Unsupported payment provider'; end if;
  if clean_mode not in ('disabled', 'test', 'live') then raise exception 'Invalid provider mode'; end if;
  if clean_code = 'sandbox' and clean_mode = 'live' then raise exception 'Sandbox cannot be enabled in live mode'; end if;
  if coalesce(p_enabled, false) and clean_mode = 'disabled' then
    raise exception 'Select a test or live mode before enabling a provider';
  end if;
  if char_length(clean_name) not between 2 and 80 then raise exception 'Provider display name must be 2–80 characters'; end if;
  if coalesce(array_length(p_supported_currencies, 1), 0) not between 1 and 20 then
    raise exception 'Configure between 1 and 20 supported currencies';
  end if;
  currencies := array[]::text[];
  foreach c in array p_supported_currencies loop
    c := upper(trim(coalesce(c, '')));
    if c !~ '^[A-Z]{3}$' then raise exception 'Currencies must be 3-letter ISO codes'; end if;
    if not (c = any(currencies)) then currencies := array_append(currencies, c); end if;
  end loop;

  insert into public.payment_provider_configs (
    organization_id, provider_code, mode, enabled, display_name, supported_currencies, created_by, updated_by
  ) values (
    p_organization_id, clean_code, clean_mode, coalesce(p_enabled, false), clean_name, currencies, caller, caller
  ) on conflict (organization_id, provider_code) do update
    set mode = excluded.mode, enabled = excluded.enabled, display_name = excluded.display_name,
      supported_currencies = excluded.supported_currencies, updated_by = caller, updated_at = now()
  returning id into saved_id;

  insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (p_organization_id, caller, 'payment.config_saved', 'payment', saved_id,
    jsonb_build_object('provider', clean_code, 'mode', clean_mode, 'enabled', coalesce(p_enabled, false),
      'currencies', currencies));
  return saved_id;
end;
$$;
revoke all on function public.save_payment_provider_config(uuid, text, text, boolean, text, text[]) from public, anon;
grant execute on function public.save_payment_provider_config(uuid, text, text, boolean, text, text[]) to authenticated;

create function public.save_shipping_configuration(
  p_organization_id uuid,
  p_store_id uuid,
  p_origin_address jsonb,
  p_handling_days integer,
  p_default_currency text,
  p_notes text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  clean_currency text := upper(trim(coalesce(p_default_currency, 'USD')));
  clean_notes text := trim(coalesce(p_notes, ''));
  clean_address jsonb := coalesce(p_origin_address, '{}'::jsonb);
  saved_id uuid;
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if not exists (select 1 from public.stores s where s.id = p_store_id and s.organization_id = p_organization_id) then
    raise exception 'Store not found in this organization';
  end if;
  if not public.commerce_valid_shipping_address(clean_address) then raise exception 'Invalid origin address'; end if;
  if coalesce(p_handling_days, -1) not between 0 and 60 then raise exception 'Handling days must be 0–60'; end if;
  if clean_currency !~ '^[A-Z]{3}$' then raise exception 'Currency must be a 3-letter ISO code'; end if;
  if char_length(clean_notes) > 500 then raise exception 'Notes must be 500 characters or fewer'; end if;

  insert into public.shipping_configurations (
    organization_id, store_id, origin_address, handling_days, default_currency, notes, created_by, updated_by
  ) values (
    p_organization_id, p_store_id, clean_address, p_handling_days, clean_currency, clean_notes, caller, caller
  ) on conflict (organization_id, store_id) do update
    set origin_address = excluded.origin_address, handling_days = excluded.handling_days,
      default_currency = excluded.default_currency, notes = excluded.notes,
      updated_by = caller, updated_at = now()
  returning id into saved_id;
  insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (p_organization_id, caller, 'shipping.config_saved', 'shipping', saved_id,
    jsonb_build_object('store_id', p_store_id, 'handling_days', p_handling_days, 'currency', clean_currency));
  return saved_id;
end;
$$;
revoke all on function public.save_shipping_configuration(uuid, uuid, jsonb, integer, text, text) from public, anon;
grant execute on function public.save_shipping_configuration(uuid, uuid, jsonb, integer, text, text) to authenticated;

create function public.save_shipping_method(
  p_organization_id uuid,
  p_store_id uuid,
  p_method_id uuid,
  p_code text,
  p_name text,
  p_description text,
  p_rate_minor bigint,
  p_currency text,
  p_estimated_days_min integer,
  p_estimated_days_max integer,
  p_active boolean,
  p_position integer
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  clean_code text := lower(trim(coalesce(p_code, '')));
  clean_name text := trim(coalesce(p_name, ''));
  clean_currency text := upper(trim(coalesce(p_currency, 'USD')));
  saved_id uuid;
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if not exists (select 1 from public.stores s where s.id = p_store_id and s.organization_id = p_organization_id) then
    raise exception 'Store not found in this organization';
  end if;
  if clean_code !~ '^[a-z][a-z0-9_-]{0,59}$' then raise exception 'Method code must use lowercase letters, numbers, hyphens or underscores'; end if;
  if char_length(clean_name) not between 2 and 80 then raise exception 'Method name must be 2–80 characters'; end if;
  if char_length(trim(coalesce(p_description, ''))) > 300 then raise exception 'Description must be 300 characters or fewer'; end if;
  if coalesce(p_rate_minor, -1) < 0 then raise exception 'Shipping rate cannot be negative'; end if;
  if clean_currency !~ '^[A-Z]{3}$' then raise exception 'Currency must be a 3-letter ISO code'; end if;
  if coalesce(p_estimated_days_min, -1) not between 0 and 90
    or coalesce(p_estimated_days_max, -1) not between 0 and 90
    or p_estimated_days_max < p_estimated_days_min then
    raise exception 'Estimated delivery days must be a valid range (0–90)';
  end if;
  if coalesce(p_position, -1) not between 0 and 1000 then raise exception 'Position must be 0–1000'; end if;

  if p_method_id is not null then
    update public.shipping_methods
    set code = clean_code, name = clean_name, description = trim(coalesce(p_description, '')),
      rate_minor = p_rate_minor, currency = clean_currency,
      estimated_days_min = p_estimated_days_min, estimated_days_max = p_estimated_days_max,
      active = coalesce(p_active, true), position = p_position, updated_by = caller, updated_at = now()
    where id = p_method_id and organization_id = p_organization_id and store_id = p_store_id
    returning id into saved_id;
    if saved_id is null then raise exception 'Shipping method not found in this organization'; end if;
  else
    insert into public.shipping_methods (
      organization_id, store_id, code, name, description, rate_minor, currency,
      estimated_days_min, estimated_days_max, active, position, created_by, updated_by
    ) values (
      p_organization_id, p_store_id, clean_code, clean_name, trim(coalesce(p_description, '')),
      p_rate_minor, clean_currency, p_estimated_days_min, p_estimated_days_max,
      coalesce(p_active, true), p_position, caller, caller
    ) returning id into saved_id;
  end if;
  insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (p_organization_id, caller, 'shipping.method_saved', 'shipping', saved_id,
    jsonb_build_object('store_id', p_store_id, 'code', clean_code, 'rate_minor', p_rate_minor,
      'currency', clean_currency, 'active', coalesce(p_active, true)));
  return saved_id;
end;
$$;
revoke all on function public.save_shipping_method(uuid, uuid, uuid, text, text, text, bigint, text, integer, integer, boolean, integer) from public, anon;
grant execute on function public.save_shipping_method(uuid, uuid, uuid, text, text, text, bigint, text, integer, integer, boolean, integer) to authenticated;

-- Refunds: full and partial, duplicate protected by order row lock, pending
-- amount reservation and idempotency keys. Only owner/admin may initiate.
create function public.create_refund(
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

  select ps.provider_code, ps.provider_payment_intent_id into provider_code, payment_intent
  from public.payment_sessions ps
  where ps.order_id = p_order_id and ps.status = 'succeeded'
  order by ps.created_at desc limit 1;
  if provider_code is null then raise exception 'No verified payment session exists for this order'; end if;

  insert into public.refunds (
    organization_id, order_id, amount_minor, currency, reason, status,
    provider_code, idempotency_key, created_by
  ) values (
    p_organization_id, p_order_id, p_amount_minor, o.currency, clean_reason, 'pending',
    provider_code, clean_key, caller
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

create function public.set_refund_status(
  p_organization_id uuid,
  p_refund_id uuid,
  p_to_status text,
  p_note text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  r public.refunds%rowtype;
  clean_note text := trim(coalesce(p_note, ''));
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if p_to_status not in ('cancelled', 'failed') then
    raise exception 'Only pending refunds may be cancelled or marked failed';
  end if;
  if char_length(clean_note) > 300 then raise exception 'Note must be 300 characters or fewer'; end if;
  select * into r from public.refunds where id = p_refund_id and organization_id = p_organization_id for update;
  if not found then raise exception 'Refund not found in this organization'; end if;
  if r.status <> 'pending' then raise exception 'Only pending refunds can be cancelled or marked failed'; end if;
  update public.refunds set status = p_to_status, updated_at = now() where id = r.id;
  insert into public.refund_events (organization_id, refund_id, from_status, to_status, note, actor_user_id)
  values (p_organization_id, r.id, r.status, p_to_status, clean_note, caller);
  insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (p_organization_id, caller, 'refund.status_changed', 'refund', r.id,
    jsonb_build_object('from', r.status, 'to', p_to_status, 'amount_minor', r.amount_minor));
  return jsonb_build_object('refund_id', r.id, 'status', p_to_status);
end;
$$;
revoke all on function public.set_refund_status(uuid, uuid, text, text) from public, anon;
grant execute on function public.set_refund_status(uuid, uuid, text, text) to authenticated;

-- Fulfilment: partial shipments, state transitions, tracking and append-only history.
create function public.create_fulfilment(
  p_organization_id uuid,
  p_order_id uuid,
  p_items jsonb,
  p_shipping_method_id uuid,
  p_carrier text,
  p_tracking_number text,
  p_note text,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  clean_key text := trim(coalesce(p_idempotency_key, ''));
  clean_carrier text := nullif(trim(coalesce(p_carrier, '')), '');
  clean_tracking text := nullif(trim(coalesce(p_tracking_number, '')), '');
  clean_note text := trim(coalesce(p_note, ''));
  o public.orders%rowtype;
  existing public.fulfilments%rowtype;
  item_record record;
  oi public.order_items%rowtype;
  already integer;
  shipment_number integer;
  new_fulfilment_id uuid;
  line_count integer := 0;
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if char_length(clean_key) not between 8 and 160 then
    raise exception 'A fulfilment idempotency key between 8 and 160 characters is required';
  end if;
  if char_length(coalesce(clean_carrier, '')) > 80 or char_length(coalesce(clean_tracking, '')) > 120
    or char_length(clean_note) > 500 then
    raise exception 'Carrier, tracking number or note is too long';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 100 then
    raise exception 'A shipment requires between 1 and 100 line items';
  end if;
  select * into o from public.orders where id = p_order_id and organization_id = p_organization_id for update;
  if not found then raise exception 'Order not found in this organization'; end if;
  if o.status = 'cancelled' then raise exception 'Cancelled orders cannot be shipped'; end if;
  if o.payment_status not in ('paid', 'partially_refunded') then
    raise exception 'Only orders with a verified payment can be fulfilled';
  end if;

  select * into existing from public.fulfilments
  where organization_id = p_organization_id and idempotency_key = clean_key;
  if found then
    return jsonb_build_object('fulfilment_id', existing.id, 'shipment_number', existing.shipment_number,
      'status', existing.status, 'replayed', true);
  end if;

  if p_shipping_method_id is not null and not exists (
    select 1 from public.shipping_methods m
    where m.id = p_shipping_method_id and m.organization_id = p_organization_id and m.store_id = o.store_id
  ) then
    raise exception 'Shipping method not found in this store';
  end if;

  select coalesce(max(f.shipment_number), 0) + 1 into shipment_number from public.fulfilments f
  where f.organization_id = p_organization_id and f.order_id = p_order_id;

  insert into public.fulfilments (
    organization_id, order_id, shipment_number, status, shipping_method_id, carrier,
    tracking_number, note, fulfilment_source, idempotency_key, created_by
  ) values (
    p_organization_id, p_order_id, shipment_number, 'pending', p_shipping_method_id,
    clean_carrier, clean_tracking, clean_note, 'merchant', clean_key, caller
  ) returning id into new_fulfilment_id;

  for item_record in
    select public.commerce_safe_uuid(entry ->> 'order_item_id') as order_item_id,
      public.commerce_safe_bigint(entry ->> 'quantity') as quantity
    from jsonb_array_elements(p_items) as entry
    order by public.commerce_safe_uuid(entry ->> 'order_item_id') nulls last
  loop
    if item_record.order_item_id is null or item_record.quantity is null or item_record.quantity < 1 then
      raise exception 'Each shipment line requires a valid order item and quantity';
    end if;
    select * into oi from public.order_items
    where id = item_record.order_item_id and organization_id = p_organization_id and order_id = p_order_id;
    if not found then raise exception 'A shipment line does not belong to this order'; end if;
    select coalesce(sum(fi.quantity), 0) into already
    from public.fulfilment_items fi
    join public.fulfilments f on f.id = fi.fulfilment_id
    where fi.order_item_id = oi.id and f.order_id = p_order_id and f.status <> 'cancelled';
    if item_record.quantity > oi.quantity - already then
      raise exception 'Shipment quantity exceeds the remaining unshipped quantity for a line item';
    end if;
    insert into public.fulfilment_items (organization_id, fulfilment_id, order_item_id, quantity)
    values (p_organization_id, new_fulfilment_id, oi.id, item_record.quantity::integer);
    line_count := line_count + 1;
  end loop;

  insert into public.fulfilment_events (organization_id, fulfilment_id, event_type, to_status, note, actor_user_id)
  values (p_organization_id, new_fulfilment_id, 'created', 'pending', 'Shipment created', caller);
  insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (p_organization_id, caller, 'fulfilment.created', 'fulfilment', new_fulfilment_id,
    jsonb_build_object('order_id', p_order_id, 'shipment_number', shipment_number, 'lines', line_count));
  return jsonb_build_object('fulfilment_id', new_fulfilment_id, 'shipment_number', shipment_number,
    'status', 'pending', 'lines', line_count, 'replayed', false);
end;
$$;
revoke all on function public.create_fulfilment(uuid, uuid, jsonb, uuid, text, text, text, text) from public, anon;
grant execute on function public.create_fulfilment(uuid, uuid, jsonb, uuid, text, text, text, text) to authenticated;

create function public.update_fulfilment_status(
  p_organization_id uuid,
  p_fulfilment_id uuid,
  p_to_status text,
  p_note text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  f public.fulfilments%rowtype;
  clean_note text := trim(coalesce(p_note, ''));
  allowed boolean := false;
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if char_length(clean_note) > 300 then raise exception 'Note must be 300 characters or fewer'; end if;
  select * into f from public.fulfilments
  where id = p_fulfilment_id and organization_id = p_organization_id for update;
  if not found then raise exception 'Shipment not found in this organization'; end if;
  allowed := (f.status = 'pending' and p_to_status in ('packed', 'cancelled'))
    or (f.status = 'packed' and p_to_status in ('shipped', 'cancelled'))
    or (f.status = 'shipped' and p_to_status = 'in_transit')
    or (f.status = 'in_transit' and p_to_status = 'delivered');
  if not allowed then raise exception 'Invalid shipment status transition'; end if;
  update public.fulfilments set status = p_to_status, updated_at = now() where id = f.id;
  insert into public.fulfilment_events (
    organization_id, fulfilment_id, event_type, from_status, to_status, note, actor_user_id
  ) values (
    p_organization_id, f.id, case when p_to_status = 'cancelled' then 'cancelled' else 'status_changed' end,
    f.status, p_to_status, clean_note, caller
  );
  insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (p_organization_id, caller, 'fulfilment.status_changed', 'fulfilment', f.id,
    jsonb_build_object('from', f.status, 'to', p_to_status, 'order_id', f.order_id));
  return jsonb_build_object('fulfilment_id', f.id, 'status', p_to_status);
end;
$$;
revoke all on function public.update_fulfilment_status(uuid, uuid, text, text) from public, anon;
grant execute on function public.update_fulfilment_status(uuid, uuid, text, text) to authenticated;

create function public.update_fulfilment_tracking(
  p_organization_id uuid,
  p_fulfilment_id uuid,
  p_carrier text,
  p_tracking_number text,
  p_tracking_url text,
  p_note text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  f public.fulfilments%rowtype;
  clean_carrier text := nullif(trim(coalesce(p_carrier, '')), '');
  clean_tracking text := nullif(trim(coalesce(p_tracking_number, '')), '');
  clean_url text := nullif(trim(coalesce(p_tracking_url, '')), '');
  clean_note text := trim(coalesce(p_note, ''));
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if char_length(coalesce(clean_carrier, '')) > 80 or char_length(coalesce(clean_tracking, '')) > 120
    or char_length(coalesce(clean_url, '')) > 500 or char_length(clean_note) > 300 then
    raise exception 'Tracking details are too long';
  end if;
  if clean_url is not null and clean_url !~ '^https://' then
    raise exception 'Tracking URL must use HTTPS';
  end if;
  select * into f from public.fulfilments
  where id = p_fulfilment_id and organization_id = p_organization_id for update;
  if not found then raise exception 'Shipment not found in this organization'; end if;
  if f.status in ('cancelled', 'delivered') then
    raise exception 'Tracking cannot be changed on a cancelled or delivered shipment';
  end if;
  update public.fulfilments
  set carrier = clean_carrier, tracking_number = clean_tracking, tracking_url = clean_url, updated_at = now()
  where id = f.id;
  insert into public.fulfilment_events (organization_id, fulfilment_id, event_type, note, actor_user_id)
  values (p_organization_id, f.id, 'tracking_updated',
    trim(concat_ws(' · ', clean_carrier, clean_tracking, clean_note)), caller);
  insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (p_organization_id, caller, 'fulfilment.tracking_updated', 'fulfilment', f.id,
    jsonb_build_object('carrier', clean_carrier, 'tracking_number', clean_tracking));
  return jsonb_build_object('fulfilment_id', f.id, 'status', f.status);
end;
$$;
revoke all on function public.update_fulfilment_tracking(uuid, uuid, text, text, text, text) from public, anon;
grant execute on function public.update_fulfilment_tracking(uuid, uuid, text, text, text, text) to authenticated;

-- Merchant financial summary and transaction history (no customer PII).
create function public.merchant_finance_summary()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  org_id uuid;
begin
  if caller is null or not public.platform_user_is_active() then
    raise exception 'A verified active account is required';
  end if;
  select i.organization_id into org_id from public.initial_merchant_onboardings i where i.user_id = caller;
  if org_id is null or not public.commerce_is_org_member(org_id) then
    raise exception 'Merchant organization required';
  end if;
  return jsonb_build_object(
    'organization_id', org_id,
    'by_currency', coalesce((
      select jsonb_agg(jsonb_build_object(
        'currency', c.currency,
        'captured_minor', c.captured,
        'refunded_minor', c.refunded,
        'net_minor', c.captured - c.refunded,
        'pending_refunds_minor', c.pending_refunds,
        'failed_payments', c.failed_payments,
        'transaction_count', c.tx_count
      ) order by c.currency)
      from (
        select t.currency,
          coalesce(sum(t.amount_minor) filter (where t.transaction_type = 'payment' and t.status = 'succeeded'), 0) as captured,
          coalesce(sum(t.amount_minor) filter (where t.transaction_type = 'refund' and t.status = 'succeeded'), 0) as refunded,
          coalesce(sum(t.amount_minor) filter (where t.transaction_type = 'refund' and t.status = 'pending'), 0) as pending_refunds,
          count(*) filter (where t.transaction_type = 'payment_failed' and t.status = 'failed') as failed_payments,
          count(*) as tx_count
        from public.payment_transactions t where t.organization_id = org_id
        group by t.currency
      ) c
    ), '[]'::jsonb),
    'orders', jsonb_build_object(
      'paid', (select count(*) from public.orders o where o.organization_id = org_id and o.payment_status = 'paid'),
      'partially_refunded', (select count(*) from public.orders o where o.organization_id = org_id and o.payment_status = 'partially_refunded'),
      'refunded', (select count(*) from public.orders o where o.organization_id = org_id and o.payment_status = 'refunded'),
      'failed', (select count(*) from public.orders o where o.organization_id = org_id and o.payment_status = 'failed'),
      'unpaid', (select count(*) from public.orders o where o.organization_id = org_id and o.payment_status = 'unpaid')
    ),
    'ledger', jsonb_build_object(
      'append_only', true,
      'transactions', (select count(*) from public.payment_transactions t where t.organization_id = org_id),
      'last_transaction_at', (select max(t.created_at) from public.payment_transactions t where t.organization_id = org_id)
    )
  );
end;
$$;
revoke all on function public.merchant_finance_summary() from public, anon;
grant execute on function public.merchant_finance_summary() to authenticated;

create function public.merchant_list_transactions(p_limit integer default 50)
returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  org_id uuid;
  max_rows integer := least(greatest(coalesce(p_limit, 50), 1), 200);
begin
  if caller is null or not public.platform_user_is_active() then
    raise exception 'A verified active account is required';
  end if;
  select i.organization_id into org_id from public.initial_merchant_onboardings i where i.user_id = caller;
  if org_id is null or not public.commerce_is_org_member(org_id) then
    raise exception 'Merchant organization required';
  end if;
  return query
  select jsonb_build_object(
    'id', t.id, 'order_id', t.order_id, 'order_number', o.order_number,
    'transaction_type', t.transaction_type, 'status', t.status, 'direction', t.direction,
    'amount_minor', t.amount_minor, 'currency', t.currency, 'provider_code', t.provider_code,
    'provider_reference', t.provider_reference, 'created_at', t.created_at
  )
  from public.payment_transactions t
  join public.orders o on o.id = t.order_id
  where t.organization_id = org_id
  order by t.created_at desc, t.id desc
  limit max_rows;
end;
$$;
revoke all on function public.merchant_list_transactions(integer) from public, anon;
grant execute on function public.merchant_list_transactions(integer) to authenticated;

-- Platform oversight. All reads require platform_require_admin(); no buyer PII,
-- no payment credentials and no mutation of tenant records are exposed.
create function public.platform_payments_overview()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.platform_require_admin();
  return jsonb_build_object(
    'orders', jsonb_build_object(
      'total', (select count(*) from public.orders),
      'paid', (select count(*) from public.orders where payment_status = 'paid'),
      'failed', (select count(*) from public.orders where payment_status = 'failed'),
      'cancelled', (select count(*) from public.orders where status = 'cancelled')
    ),
    'transactions', jsonb_build_object(
      'total', (select count(*) from public.payment_transactions),
      'succeeded_payments', (select count(*) from public.payment_transactions where transaction_type = 'payment' and status = 'succeeded'),
      'succeeded_refunds', (select count(*) from public.payment_transactions where transaction_type = 'refund' and status = 'succeeded'),
      'failed_payments', (select count(*) from public.payment_transactions where transaction_type = 'payment_failed'),
      'captured_by_currency', coalesce((
        select jsonb_object_agg(currency, amount) from (
          select currency, sum(amount_minor) as amount from public.payment_transactions
          where transaction_type = 'payment' and status = 'succeeded' group by currency
        ) totals
      ), '{}'::jsonb)
    ),
    'refunds', jsonb_build_object(
      'pending', (select count(*) from public.refunds where status = 'pending'),
      'succeeded', (select count(*) from public.refunds where status = 'succeeded'),
      'failed', (select count(*) from public.refunds where status = 'failed')
    ),
    'payment_sessions', jsonb_build_object(
      'created', (select count(*) from public.payment_sessions where status = 'created'),
      'pending', (select count(*) from public.payment_sessions where status = 'pending'),
      'succeeded', (select count(*) from public.payment_sessions where status = 'succeeded'),
      'failed', (select count(*) from public.payment_sessions where status = 'failed')
    ),
    'webhooks', jsonb_build_object(
      'processed_events', (select count(*) from public.payment_webhook_events where processing_status = 'processed'),
      'failed_events', (select count(*) from public.payment_webhook_events where processing_status = 'failed'),
      'ignored_events', (select count(*) from public.payment_webhook_events where processing_status = 'ignored'),
      'rejected_24h', (select count(*) from public.payment_webhook_deliveries where outcome = 'rejected' and received_at > now() - interval '24 hours'),
      'duplicate_24h', (select count(*) from public.payment_webhook_deliveries where outcome = 'duplicate' and received_at > now() - interval '24 hours'),
      'last_event_at', (select max(received_at) from public.payment_webhook_events)
    ),
    'providers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'provider_code', p.provider_code, 'mode', p.mode,
        'enabled_organizations', p.enabled_organizations
      ) order by p.provider_code)
      from (
        select provider_code, mode, count(*) as enabled_organizations
        from public.payment_provider_configs where enabled group by provider_code, mode
      ) p
    ), '[]'::jsonb),
    'reconciliation', (
      select jsonb_build_object('run_id', r.id, 'status', r.status, 'summary', r.summary, 'created_at', r.created_at)
      from public.reconciliation_runs r order by r.created_at desc limit 1
    ),
    'generated_at', now()
  );
end;
$$;
revoke all on function public.platform_payments_overview() from public, anon;
grant execute on function public.platform_payments_overview() to authenticated;

create function public.platform_list_orders(p_limit integer default 50)
returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  max_rows integer := least(greatest(coalesce(p_limit, 50), 1), 200);
begin
  perform public.platform_require_admin();
  return query
  select jsonb_build_object(
    'order_id', o.id, 'order_number', o.order_number, 'organization_id', o.organization_id,
    'organization_name', org.name, 'status', o.status, 'payment_status', o.payment_status,
    'payment_provider', o.payment_provider, 'payment_verified_at', o.payment_verified_at,
    'total_minor', o.total_minor, 'currency', o.currency, 'created_at', o.created_at
  )
  from public.orders o join public.organizations org on org.id = o.organization_id
  order by o.created_at desc limit max_rows;
end;
$$;
revoke all on function public.platform_list_orders(integer) from public, anon;
grant execute on function public.platform_list_orders(integer) to authenticated;

create function public.platform_list_transactions(p_limit integer default 50)
returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  max_rows integer := least(greatest(coalesce(p_limit, 50), 1), 200);
begin
  perform public.platform_require_admin();
  return query
  select jsonb_build_object(
    'transaction_id', t.id, 'order_number', o.order_number, 'organization_name', org.name,
    'transaction_type', t.transaction_type, 'status', t.status, 'amount_minor', t.amount_minor,
    'currency', t.currency, 'provider_code', t.provider_code, 'provider_reference', t.provider_reference,
    'created_at', t.created_at
  )
  from public.payment_transactions t
  join public.orders o on o.id = t.order_id
  join public.organizations org on org.id = t.organization_id
  order by t.created_at desc limit max_rows;
end;
$$;
revoke all on function public.platform_list_transactions(integer) from public, anon;
grant execute on function public.platform_list_transactions(integer) to authenticated;

create function public.platform_list_webhook_events(p_limit integer default 50)
returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  max_rows integer := least(greatest(coalesce(p_limit, 50), 1), 200);
begin
  perform public.platform_require_admin();
  return query
  select jsonb_build_object(
    'event_id', e.id, 'provider_code', e.provider_code, 'provider_event_id', e.provider_event_id,
    'event_type', e.event_type, 'processing_status', e.processing_status, 'error_code', e.error_code,
    'organization_name', org.name, 'received_at', e.received_at, 'processed_at', e.processed_at
  )
  from public.payment_webhook_events e
  left join public.organizations org on org.id = e.organization_id
  order by e.received_at desc limit max_rows;
end;
$$;
revoke all on function public.platform_list_webhook_events(integer) from public, anon;
grant execute on function public.platform_list_webhook_events(integer) to authenticated;

create function public.platform_list_reconciliation_runs(p_limit integer default 20)
returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  max_rows integer := least(greatest(coalesce(p_limit, 20), 1), 100);
begin
  perform public.platform_require_admin();
  return query
  select jsonb_build_object(
    'run_id', r.id, 'status', r.status, 'reason', r.reason, 'summary', r.summary,
    'actor_user_id', r.actor_user_id, 'created_at', r.created_at,
    'findings', coalesce((
      select jsonb_agg(jsonb_build_object('finding_type', f.finding_type, 'severity', f.severity,
        'entity_id', f.entity_id, 'detail', f.detail) order by f.created_at)
      from public.reconciliation_findings f where f.run_id = r.id
    ), '[]'::jsonb)
  )
  from public.reconciliation_runs r order by r.created_at desc limit max_rows;
end;
$$;
revoke all on function public.platform_list_reconciliation_runs(integer) from public, anon;
grant execute on function public.platform_list_reconciliation_runs(integer) to authenticated;

-- Explicitly authorized, audited privileged operation. SUPER_ADMIN only.
create function public.platform_run_reconciliation(p_reason text)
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
