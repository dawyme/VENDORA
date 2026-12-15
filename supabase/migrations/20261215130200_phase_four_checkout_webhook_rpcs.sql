-- Phase 4 (3/4): Public checkout, payment session creation, and verified webhook
-- processing. All prices, currencies, shipping rates, stock and order totals are
-- recomputed from database records; client input is never trusted for money.

create function public.commerce_safe_bigint(p_value text)
returns bigint
language plpgsql immutable set search_path = '' as $$
begin
  return nullif(trim(coalesce(p_value, '')), '')::bigint;
exception when others then
  return null;
end;
$$;
revoke all on function public.commerce_safe_bigint(text) from public, anon, authenticated;

create function public.commerce_safe_uuid(p_value text)
returns uuid
language plpgsql immutable set search_path = '' as $$
begin
  if p_value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return p_value::uuid;
  end if;
  return null;
exception when others then
  return null;
end;
$$;
revoke all on function public.commerce_safe_uuid(text) from public, anon, authenticated;

create function public.commerce_token_hash(p_token text)
returns text
language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
$$;
revoke all on function public.commerce_token_hash(text) from public, anon, authenticated;

-- Buyer-facing checkout. SECURITY DEFINER is required because the buyer is
-- anonymous; this function is the ONLY anonymous write path and is restricted to
-- published stores/products with hard limits and server-side pricing.
create function public.create_checkout_session(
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
  if clean_provider not in ('stripe', 'sandbox') then
    raise exception 'Unsupported payment provider';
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

-- Curated, token-gated buyer view. Returns no PII and no tenant identifiers.
create function public.get_checkout_session(p_public_token text)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  cs public.checkout_sessions%rowtype;
  store_row public.stores%rowtype;
  order_row public.orders%rowtype;
begin
  if char_length(coalesce(p_public_token, '')) <> 64 or p_public_token !~ '^[0-9a-f]+$' then
    return null;
  end if;
  select * into cs from public.checkout_sessions
  where public_token_hash = public.commerce_token_hash(p_public_token);
  if not found then return null; end if;
  select * into store_row from public.stores where id = cs.store_id;
  select * into order_row from public.orders where id = cs.order_id;
  return jsonb_build_object(
    'store_name', store_row.name,
    'store_slug', store_row.slug,
    'order_number', order_row.order_number,
    'total_minor', cs.total_minor,
    'currency', cs.currency,
    'status', cs.status,
    'payment_status', order_row.payment_status,
    'provider_code', cs.provider_code,
    'expires_at', cs.expires_at,
    'is_expired', cs.expires_at <= now(),
    'created_at', cs.created_at
  );
end;
$$;
revoke all on function public.get_checkout_session(text) from public;
grant execute on function public.get_checkout_session(text) to anon, authenticated;

-- Buyer requests a provider payment session. Returns only data required to start
-- the provider flow; it never marks anything paid.
create function public.request_payment_session(p_public_token text, p_provider_code text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  cs public.checkout_sessions%rowtype;
  cfg public.payment_provider_configs%rowtype;
  clean_provider text := trim(coalesce(p_provider_code, ''));
  next_attempt integer;
  new_session_id uuid;
begin
  if char_length(coalesce(p_public_token, '')) <> 64 or p_public_token !~ '^[0-9a-f]+$' then
    raise exception 'Invalid checkout token';
  end if;
  select * into cs from public.checkout_sessions
  where public_token_hash = public.commerce_token_hash(p_public_token) for update;
  if not found or cs.expires_at <= now() or cs.status in ('paid', 'cancelled', 'expired') then
    raise exception 'This checkout session is no longer available';
  end if;
  if clean_provider not in ('stripe', 'sandbox') or clean_provider <> cs.provider_code then
    raise exception 'Unsupported payment provider for this checkout';
  end if;
  select * into cfg from public.payment_provider_configs
  where organization_id = cs.organization_id and provider_code = clean_provider and enabled;
  if not found or not (cfg.supported_currencies @> array[cs.currency]) then
    raise exception 'Online payments are not configured for this currency';
  end if;

  -- Reuse an open attempt so a double-click cannot create duplicate charges.
  select ps.id into new_session_id from public.payment_sessions ps
  where ps.checkout_session_id = cs.id and ps.provider_code = clean_provider
    and ps.status in ('created', 'pending') and ps.created_at > now() - interval '30 minutes'
  order by ps.created_at desc limit 1;
  if new_session_id is not null then
    update public.checkout_sessions set status = 'payment_pending', provider_code = clean_provider, updated_at = now()
    where id = cs.id;
    return (select jsonb_build_object(
      'payment_session_id', ps.id, 'amount_minor', ps.amount_minor, 'currency', ps.currency,
      'provider_code', ps.provider_code, 'mode', ps.mode, 'attempt', ps.attempt, 'reused', true
    ) from public.payment_sessions ps where ps.id = new_session_id);
  end if;

  select coalesce(max(attempt), 0) + 1 into next_attempt from public.payment_sessions
  where checkout_session_id = cs.id and provider_code = clean_provider;
  insert into public.payment_sessions (
    organization_id, checkout_session_id, order_id, provider_code, mode, status,
    attempt, amount_minor, currency, idempotency_key
  ) values (
    cs.organization_id, cs.id, cs.order_id, clean_provider, cfg.mode, 'created',
    next_attempt, cs.total_minor, cs.currency,
    'ps:' || cs.id::text || ':' || clean_provider || ':' || next_attempt::text
  ) returning id into new_session_id;

  update public.checkout_sessions
  set status = 'payment_pending', provider_code = clean_provider, updated_at = now()
  where id = cs.id;

  return jsonb_build_object(
    'payment_session_id', new_session_id, 'amount_minor', cs.total_minor,
    'currency', cs.currency, 'provider_code', clean_provider, 'mode', cfg.mode,
    'attempt', next_attempt, 'reused', false
  );
end;
$$;
revoke all on function public.request_payment_session(text, text) from public;
grant execute on function public.request_payment_session(text, text) to anon, authenticated;

-- Privileged server-only attachment of provider session details. The browser can
-- never call this function; it is invoked after the provider API responds.
create function public.attach_payment_provider_session(
  p_payment_session_id uuid,
  p_provider_session_id text,
  p_checkout_url text,
  p_provider_payment_intent_id text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  ps public.payment_sessions%rowtype;
begin
  select * into ps from public.payment_sessions where id = p_payment_session_id for update;
  if not found then raise exception 'Payment session not found'; end if;
  if ps.status = 'succeeded' then
    return jsonb_build_object('payment_session_id', ps.id, 'status', ps.status, 'unchanged', true);
  end if;
  if char_length(trim(coalesce(p_provider_session_id, ''))) not between 1 and 255 then
    raise exception 'A valid provider session reference is required';
  end if;
  if p_checkout_url is not null and p_checkout_url !~ '^https://' then
    raise exception 'Provider checkout URL must use HTTPS';
  end if;
  update public.payment_sessions
  set provider_session_id = trim(p_provider_session_id),
      provider_payment_intent_id = nullif(trim(coalesce(p_provider_payment_intent_id, '')), ''),
      checkout_url = p_checkout_url,
      status = 'pending',
      updated_at = now()
  where id = ps.id;
  return jsonb_build_object('payment_session_id', ps.id, 'status', 'pending');
end;
$$;
revoke all on function public.attach_payment_provider_session(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.attach_payment_provider_session(uuid, text, text, text) to service_role;

create function public.fail_payment_session(
  p_payment_session_id uuid,
  p_failure_code text,
  p_failure_message text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  ps public.payment_sessions%rowtype;
begin
  select * into ps from public.payment_sessions where id = p_payment_session_id for update;
  if not found then raise exception 'Payment session not found'; end if;
  if ps.status = 'succeeded' then
    return jsonb_build_object('payment_session_id', ps.id, 'status', ps.status, 'unchanged', true);
  end if;
  update public.payment_sessions
  set status = 'failed', failure_code = left(coalesce(p_failure_code, 'provider_unavailable'), 80),
    failure_message = left(coalesce(p_failure_message, 'Payment provider unavailable'), 300), updated_at = now()
  where id = ps.id;
  update public.checkout_sessions set status = 'failed', updated_at = now()
  where id = ps.checkout_session_id and status <> 'paid';
  return jsonb_build_object('payment_session_id', ps.id, 'status', 'failed');
end;
$$;
revoke all on function public.fail_payment_session(uuid, text, text) from public, anon, authenticated;
grant execute on function public.fail_payment_session(uuid, text, text) to service_role;

create function public.record_payment_webhook_rejection(
  p_provider_code text,
  p_provider_event_id text,
  p_reason text,
  p_payload_hash text
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.payment_webhook_deliveries (
    provider_code, provider_event_id, outcome, reason, payload_hash
  ) values (
    case when p_provider_code in ('stripe', 'sandbox') then p_provider_code else 'stripe' end,
    nullif(left(coalesce(p_provider_event_id, ''), 255), ''),
    'rejected', left(coalesce(p_reason, 'invalid signature'), 200),
    case when p_payload_hash ~ '^[0-9a-f]{64}$' then p_payload_hash else null end
  );
end;
$$;
revoke all on function public.record_payment_webhook_rejection(text, text, text, text) from public, anon, authenticated;
grant execute on function public.record_payment_webhook_rejection(text, text, text, text) to service_role;

-- The ONLY function that may mark an order paid. Executable exclusively by the
-- server-side service role after the route handler verified the provider HMAC.
create function public.process_payment_webhook(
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
  ps public.payment_sessions%rowtype;
  order_row public.orders%rowtype;
  refund_row public.refunds%rowtype;
  tx_id uuid;
  paid_amount bigint;
  refunded_amount bigint;
begin
  if p_provider_code not in ('stripe', 'sandbox') then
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
    provider_code, provider_event_id, event_type, processing_status, payload_hash
  ) values (
    p_provider_code, trim(p_provider_event_id), trim(p_event_type), 'processed', p_payload_hash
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
  if p_event_type in ('checkout.session.completed', 'payment_intent.succeeded', 'sandbox.payment.succeeded') then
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
      amount_minor, currency, provider_code, provider_reference, idempotency_key, metadata, actor_user_id
    ) values (
      ps.organization_id, ps.order_id, ps.id, 'payment', 'succeeded', 'debit',
      ps.amount_minor, ps.currency, p_provider_code,
      coalesce(payment_intent, session_ref, trim(p_provider_event_id)),
      'payment:' || ps.id::text,
      jsonb_build_object('event_id', trim(p_provider_event_id), 'event_type', trim(p_event_type)), null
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
  if p_event_type in ('payment_intent.payment_failed', 'checkout.session.expired', 'sandbox.payment.failed') then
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
      set status = case when p_event_type = 'checkout.session.expired' then 'expired' else 'failed' end,
          failure_code = left(p_event_type, 80),
          failure_message = 'Provider reported an unsuccessful payment', updated_at = now()
      where id = ps.id;
      insert into public.payment_transactions (
        organization_id, order_id, payment_session_id, transaction_type, status, direction,
        amount_minor, currency, provider_code, provider_reference, idempotency_key, metadata
      ) values (
        ps.organization_id, ps.order_id, ps.id, 'payment_failed', 'failed', 'debit',
        ps.amount_minor, ps.currency, p_provider_code, trim(p_provider_event_id),
        'failure:' || event_row_id::text,
        jsonb_build_object('event_id', trim(p_provider_event_id), 'event_type', trim(p_event_type))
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
  if p_event_type in ('charge.refunded', 'refund.updated', 'sandbox.refund.succeeded') then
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
        amount_minor, currency, provider_code, provider_reference, idempotency_key, metadata
      ) values (
        refund_row.organization_id, refund_row.order_id, refund_row.id, 'refund', 'succeeded', 'credit',
        refund_row.amount_minor, refund_row.currency, p_provider_code, coalesce(refund_ref, trim(p_provider_event_id)),
        'refund:' || refund_row.id::text,
        jsonb_build_object('event_id', trim(p_provider_event_id), 'event_type', trim(p_event_type))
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

create function public.attach_refund_provider_reference(p_refund_id uuid, p_provider_refund_id text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r public.refunds%rowtype;
begin
  select * into r from public.refunds where id = p_refund_id for update;
  if not found then raise exception 'Refund not found'; end if;
  if char_length(trim(coalesce(p_provider_refund_id, ''))) not between 1 and 255 then
    raise exception 'A valid provider refund reference is required';
  end if;
  if r.status <> 'pending' then
    return jsonb_build_object('refund_id', r.id, 'status', r.status, 'unchanged', true);
  end if;
  update public.refunds set provider_refund_id = trim(p_provider_refund_id), updated_at = now()
  where id = r.id;
  return jsonb_build_object('refund_id', r.id, 'status', r.status);
end;
$$;
revoke all on function public.attach_refund_provider_reference(uuid, text) from public, anon, authenticated;
grant execute on function public.attach_refund_provider_reference(uuid, text) to service_role;

-- Narrow server-only projection used by the DEV/Preview sandbox simulator.
-- Returns no buyer PII, no tenant IDs and no token material.
create function public.get_sandbox_payment_context(p_public_token_hash text)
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
    'status', ps.status
  );
end;
$$;
revoke all on function public.get_sandbox_payment_context(text) from public, anon, authenticated;
grant execute on function public.get_sandbox_payment_context(text) to service_role;
