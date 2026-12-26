create function public.create_checkout_session_with_customer(
  p_store_slug text,
  p_items jsonb,
  p_buyer_email text,
  p_buyer_name text,
  p_shipping_address jsonb,
  p_shipping_method_code text,
  p_provider_code text,
  p_idempotency_key text,
  p_buyer_phone text default null, p_order_notes text default null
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
  business_settings public.organization_settings%rowtype;
  clean_phone text := nullif(trim(coalesce(p_buyer_phone, '')), '');
  clean_notes text := trim(coalesce(p_order_notes, ''));
  tax_amount bigint := 0;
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
  clean_address := jsonb_set(clean_address, '{country}',
    to_jsonb(coalesce(public.commerce_normalize_country(clean_address ->> 'country'), '')), true);
  if clean_address ->> 'country' = '' then
    raise exception 'Country must be a valid ISO-2 country or legacy country name';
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
  -- Enforce delivery-zone rules in the shared implementation so every public
  -- checkout wrapper, including the legacy eight-argument and wallet APIs,
  -- receives the same protection as the business-aware entry point.
  if not public.shipping_zone_allows_checkout(p_store_slug, p_shipping_method_code, clean_address) then
    raise exception 'The selected shipping method is not available for this delivery address';
  end if;
  select * into business_settings from public.organization_settings
    where organization_id = org_id;
  if business_settings.guest_checkout = false then
    if auth.uid() is null then
      raise exception 'Guest checkout is disabled for this store';
    end if;
    if not exists (select 1 from auth.users u
      where u.id = auth.uid() and lower(u.email) = clean_email) then
      raise exception 'Sign in with the email address used for this order';
    end if;
  end if;
  if business_settings.require_phone = true and clean_phone is null then
    raise exception 'A phone number is required for this store';
  end if;
  if clean_phone is not null and (char_length(clean_phone) not between 5 and 32
    or clean_phone !~ '^[+0-9() ./-]+$') then
    raise exception 'Enter a valid phone number';
  end if;
  if char_length(clean_notes) > 1000 then
    raise exception 'Order notes must be 1000 characters or fewer';
  end if;
  if clean_notes <> '' and business_settings.order_notes_enabled = false then
    raise exception 'Order notes are disabled for this store';
  end if;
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

  fingerprint := encode(sha256(convert_to((jsonb_build_object(
    'store', store_row.id,
    'items', normalized_items,
    'email', clean_email,
    'name', clean_name,
    'address', clean_address,
    'method', clean_method,
    'provider', clean_provider
  ) || case when clean_phone is null and clean_notes = '' then '{}'::jsonb
    else jsonb_build_object('phone', clean_phone, 'notes', clean_notes) end)::text, 'UTF8')), 'hex');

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
  tax_amount := floor(subtotal * coalesce(business_settings.default_tax_rate_bps, 0)::numeric / 10000)::bigint;
  total_amount := subtotal + shipping_amount + tax_amount;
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
    null, false, item_currency, subtotal, tax_amount,
    shipping_amount, 0, total_amount, total_qty, clean_key,
    fingerprint, null
  ) returning id into new_order_id;

  insert into public.order_customer_snapshots (
    order_id, organization_id, customer_id, full_name_snapshot, email_snapshot,
    phone_snapshot, shipping_address_snapshot, notes_snapshot
  ) values (new_order_id, org_id, null, clean_name, clean_email, clean_phone, clean_address, clean_notes);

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


-- The original eight-argument API remains available, but delegates to the
-- settings-aware implementation. Existing callers keep their signature.
create or replace function public.create_checkout_session(
  p_store_slug text, p_items jsonb, p_buyer_email text, p_buyer_name text,
  p_shipping_address jsonb, p_shipping_method_code text, p_provider_code text,
  p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  return public.create_checkout_session_with_customer(
    p_store_slug, p_items, p_buyer_email, p_buyer_name, p_shipping_address,
    p_shipping_method_code, p_provider_code, p_idempotency_key, null, null);
end;
$$;
revoke all on function public.create_checkout_session(text, jsonb, text, text, jsonb, text, text, text) from public, anon, authenticated;
grant execute on function public.create_checkout_session(text, jsonb, text, text, jsonb, text, text, text) to anon, authenticated;

create function public.apply_checkout_wallet_context(
  p_result jsonb, p_store_slug text, p_provider_code text,
  p_wallet_code text default null, p_flow_type text default null,
  p_customer_country text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  clean_wallet text := nullif(trim(coalesce(p_wallet_code,'')), '');
  clean_flow text := nullif(trim(coalesce(p_flow_type,'')), '');
  clean_country text := nullif(upper(trim(coalesce(p_customer_country,''))), '');
  w public.wallet_methods%rowtype;
  cs_id uuid;
  conn_id uuid;
  store_org uuid;
begin
  cs_id := (p_result ->> 'checkout_session_id')::uuid;
  if cs_id is null then return p_result; end if;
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
  return p_result || jsonb_build_object('wallet_code', clean_wallet, 'flow_type', clean_flow);
end;
$$;


-- Keep the existing wallet API as a thin wrapper around the shared context
-- helper. The storefront uses the customer-aware entry point below.
create or replace function public.create_checkout_session_with_wallet(
  p_store_slug text, p_items jsonb, p_buyer_email text, p_buyer_name text,
  p_shipping_address jsonb, p_shipping_method_code text, p_provider_code text,
  p_idempotency_key text, p_wallet_code text default null, p_flow_type text default null,
  p_customer_country text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare result jsonb;
begin
  result := public.create_checkout_session(
    p_store_slug, p_items, p_buyer_email, p_buyer_name, p_shipping_address,
    p_shipping_method_code, p_provider_code, p_idempotency_key);
  return public.apply_checkout_wallet_context(result, p_store_slug, p_provider_code,
    p_wallet_code, p_flow_type, p_customer_country);
end;
$$;
revoke all on function public.create_checkout_session_with_wallet(text, jsonb, text, text, jsonb, text, text, text, text, text, text) from public, authenticated;
grant execute on function public.create_checkout_session_with_wallet(text, jsonb, text, text, jsonb, text, text, text, text, text, text) to anon, authenticated;

-- Customer-aware checkout used by the storefront. Phone and notes are stored
-- only in the order snapshot; tax is calculated from the workspace setting.
create function public.create_checkout_session_with_business(
  p_store_slug text, p_items jsonb, p_buyer_email text, p_buyer_name text,
  p_shipping_address jsonb, p_shipping_method_code text, p_provider_code text,
  p_idempotency_key text, p_wallet_code text default null, p_flow_type text default null,
  p_customer_country text default null, p_promotion_code text default '',
  p_buyer_phone text default null, p_order_notes text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare result jsonb; applied jsonb; token text;
begin
  if not public.shipping_zone_allows_checkout(p_store_slug, p_shipping_method_code, coalesce(p_shipping_address, '{}'::jsonb)) then
    raise exception 'The selected shipping method is not available for this delivery address';
  end if;
  result := public.create_checkout_session_with_customer(
    p_store_slug, p_items, p_buyer_email, p_buyer_name, p_shipping_address,
    p_shipping_method_code, p_provider_code, p_idempotency_key, p_buyer_phone, p_order_notes);
  result := public.apply_checkout_wallet_context(result, p_store_slug, p_provider_code,
    p_wallet_code, p_flow_type, p_customer_country);
  token := result ->> 'checkout_token';
  if token is not null then
    applied := public.apply_promotion_to_checkout(token, coalesce(p_promotion_code, ''));
    result := result || applied;
  end if;
  return result;
end;
$$;
revoke all on function public.create_checkout_session_with_business(text, jsonb, text, text, jsonb, text, text, text, text, text, text, text, text, text) from public, authenticated;
grant execute on function public.create_checkout_session_with_business(text, jsonb, text, text, jsonb, text, text, text, text, text, text, text, text, text) to anon, authenticated;

-- Preserve the original promotion API while routing it through the same rules.
create or replace function public.create_checkout_session_with_promotion(
  p_store_slug text, p_items jsonb, p_buyer_email text, p_buyer_name text, p_shipping_address jsonb,
  p_shipping_method_code text, p_provider_code text, p_idempotency_key text, p_wallet_code text default null,
  p_flow_type text default null, p_customer_country text default null, p_promotion_code text default ''
) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  return public.create_checkout_session_with_business(
    p_store_slug, p_items, p_buyer_email, p_buyer_name, p_shipping_address,
    p_shipping_method_code, p_provider_code, p_idempotency_key, p_wallet_code,
    p_flow_type, p_customer_country, p_promotion_code, null, null);
end;
$$;
revoke all on function public.create_checkout_session_with_promotion(text, jsonb, text, text, jsonb, text, text, text, text, text, text, text) from public, authenticated;
grant execute on function public.create_checkout_session_with_promotion(text, jsonb, text, text, jsonb, text, text, text, text, text, text, text) to anon, authenticated;

-- Only non-sensitive checkout preferences are exposed to the public form.
create function public.get_published_checkout_preferences(p_store_slug text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when s.id is null or s.status <> 'published' or exists (
      select 1 from public.organization_controls c where c.organization_id = s.organization_id and c.status = 'suspended'
    ) then null else jsonb_build_object(
      'guest_checkout', coalesce(os.guest_checkout, true),
      'require_phone', coalesce(os.require_phone, false),
      'order_notes_enabled', coalesce(os.order_notes_enabled, true),
      'default_tax_rate_bps', coalesce(os.default_tax_rate_bps, 0),
      'terms_url', os.terms_url
    ) end
  from public.stores s
  left join public.organization_settings os on os.organization_id = s.organization_id
  where s.slug = p_store_slug limit 1
$$;
revoke all on function public.get_published_checkout_preferences(text) from public, anon, authenticated;
grant execute on function public.get_published_checkout_preferences(text) to anon, authenticated;

-- A generic HTTP response is reachability evidence, not authenticated delivery.
-- Keep the integration pending instead of falsely marking it connected.
create or replace function public.record_merchant_integration_test(
  p_integration_id uuid, p_actor_user_id uuid, p_ok boolean, p_response_code integer, p_message text
) returns void language plpgsql security definer set search_path = '' as $$
declare i public.merchant_integrations%rowtype;
begin
  select * into i from public.merchant_integrations where id = p_integration_id for update;
  if not found then raise exception 'Integration not found'; end if;
  if p_actor_user_id is null or not exists (select 1 from public.organization_members m
    where m.organization_id = i.organization_id and m.user_id = p_actor_user_id and m.role in ('owner', 'admin')) then
    raise exception 'Integration access denied';
  end if;
  update public.merchant_integrations set status = case when coalesce(p_ok, false) and i.enabled then 'pending' else 'error' end,
    last_test_at = now(), last_test_result = left(coalesce(p_message, ''), 500), updated_by = p_actor_user_id, updated_at = now()
  where id = i.id;
  insert into public.merchant_integration_events (organization_id, integration_id, event_type, status, response_code, message)
  values (i.organization_id, i.id, 'connection_test', case when coalesce(p_ok, false) then 'succeeded' else 'failed' end,
    p_response_code, left(coalesce(p_message, ''), 500));
end;
$$;
revoke all on function public.record_merchant_integration_test(uuid, uuid, boolean, integer, text) from public, anon, authenticated;
grant execute on function public.record_merchant_integration_test(uuid, uuid, boolean, integer, text) to service_role;

-- Internal implementations are callable only by the security-definer wrappers.
-- PostgreSQL otherwise grants EXECUTE to PUBLIC when a function is created.
revoke all on function public.create_checkout_session_with_customer(text, jsonb, text, text, jsonb, text, text, text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.apply_checkout_wallet_context(jsonb, text, text, text, text, text) from public, anon, authenticated, service_role;

-- Analytics remains trigger-only for checkout/completion events.
revoke execute on function public.record_store_analytics_event(text, text, text, text) from service_role;
