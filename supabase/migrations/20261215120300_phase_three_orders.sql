-- Phase 3 (4/4): Order management foundation with unique order numbers, immutable
-- product/variant & customer snapshots, segregated customer PII (owner/admin only),
-- idempotency keys, deterministic inventory locking, monthly order limits, and
-- strict Phase 3 unpaid guards (no live payments or false paid statuses).
-- Also updates merchant_plan_summary() and platform_list_plan_assignments() with
-- real active-product, image-storage, and UTC-month order usage counts.

create table public.organization_order_counters (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  last_number bigint not null default 0 check (last_number >= 0)
);
alter table public.organization_order_counters enable row level security;
revoke all on public.organization_order_counters from public, anon, authenticated;

-- Non-PII order core table readable by owner/admin/staff.
-- Customer PII, shipping address, and private notes live strictly in order_customer_snapshots.
create table public.orders (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  store_id uuid not null,
  order_number text not null check (order_number ~ '^VND-[0-9]{6,}$'),
  status text not null default 'pending' check (status in ('draft', 'pending', 'confirmed', 'fulfilled', 'cancelled')),
  -- Phase 3 structural guard: orders cannot represent payments as completed.
  payment_status text not null default 'unpaid' check (payment_status in ('unpaid', 'pending_verification')),
  payment_provider text not null default 'not_configured' check (payment_provider = 'not_configured'),
  payment_verified_at timestamptz check (payment_verified_at is null),
  inventory_reserved boolean not null default false,
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  subtotal_minor bigint not null check (subtotal_minor >= 0),
  tax_minor bigint not null default 0 check (tax_minor >= 0),
  shipping_minor bigint not null default 0 check (shipping_minor >= 0),
  discount_minor bigint not null default 0 check (discount_minor >= 0),
  total_minor bigint not null check (total_minor >= 0),
  item_count integer not null default 0 check (item_count >= 0),
  idempotency_key text not null check (char_length(trim(idempotency_key)) between 8 and 160),
  request_fingerprint text not null check (char_length(request_fingerprint) = 64),
  created_by uuid references auth.users(id) on delete set null,
  confirmed_at timestamptz,
  fulfilled_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, order_number),
  unique (organization_id, idempotency_key),
  unique (id, organization_id),
  foreign key (store_id, organization_id) references public.stores(id, organization_id) on delete restrict,
  check (total_minor = subtotal_minor + tax_minor + shipping_minor - discount_minor)
);
create index orders_org_created_idx on public.orders(organization_id, created_at desc);
create index orders_org_status_created_idx on public.orders(organization_id, status, created_at desc);
create index orders_store_created_idx on public.orders(store_id, created_at desc);
alter table public.orders enable row level security;
create policy "organization members read orders" on public.orders
  for select to authenticated using (public.commerce_is_org_member(organization_id));
revoke all on public.orders from public, anon, authenticated;
grant select on public.orders to authenticated;

-- Segregated, immutable customer snapshot table: OWNER / ADMIN ONLY (staff blocked by RLS).
create table public.order_customer_snapshots (
  order_id uuid primary key,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  customer_id uuid,
  full_name_snapshot text not null check (char_length(trim(full_name_snapshot)) between 1 and 120),
  email_snapshot text,
  phone_snapshot text,
  shipping_address_snapshot jsonb not null default '{}'::jsonb check (public.commerce_valid_shipping_address(shipping_address_snapshot)),
  notes_snapshot text not null default '' check (char_length(notes_snapshot) <= 1000),
  created_at timestamptz not null default now(),
  foreign key (order_id, organization_id) references public.orders(id, organization_id) on delete cascade,
  foreign key (customer_id, organization_id) references public.customers(id, organization_id) on delete restrict
);
create index order_customer_snapshots_org_customer_idx on public.order_customer_snapshots(organization_id, customer_id, created_at desc);
alter table public.order_customer_snapshots enable row level security;
create policy "organization managers read order customer snapshots" on public.order_customer_snapshots
  for select to authenticated using (public.commerce_is_org_manager(organization_id));
revoke all on public.order_customer_snapshots from public, anon, authenticated;
grant select on public.order_customer_snapshots to authenticated;

create trigger order_customer_snapshots_immutable_update
before update on public.order_customer_snapshots
for each row execute function public.prevent_immutable_row_update();

-- Immutable line-item snapshots (non-PII; readable by owner/admin/staff).
create table public.order_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  order_id uuid not null,
  product_id uuid,
  variant_id uuid,
  product_name_snapshot text not null check (char_length(trim(product_name_snapshot)) between 1 and 200),
  variant_title_snapshot text not null check (char_length(trim(variant_title_snapshot)) between 1 and 160),
  sku_snapshot text,
  options_snapshot jsonb not null default '{}'::jsonb check (jsonb_typeof(options_snapshot) = 'object'),
  unit_price_minor bigint not null check (unit_price_minor >= 0),
  quantity integer not null check (quantity between 1 and 10000),
  line_total_minor bigint not null check (line_total_minor = unit_price_minor * quantity),
  created_at timestamptz not null default now(),
  foreign key (order_id, organization_id) references public.orders(id, organization_id) on delete cascade,
  foreign key (product_id, organization_id) references public.merchant_products(id, organization_id) on delete restrict,
  foreign key (variant_id, organization_id) references public.product_variants(id, organization_id) on delete restrict
);
create index order_items_order_idx on public.order_items(order_id, created_at);
create index order_items_org_variant_idx on public.order_items(organization_id, variant_id);
alter table public.order_items enable row level security;
create policy "organization members read order items" on public.order_items
  for select to authenticated using (public.commerce_is_org_member(organization_id));
revoke all on public.order_items from public, anon, authenticated;
grant select on public.order_items to authenticated;

create trigger order_items_immutable_update
before update on public.order_items
for each row execute function public.prevent_immutable_row_update();

-- Append-only order status history (non-PII; readable by owner/admin/staff).
create table public.order_status_history (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  order_id uuid not null,
  from_status text check (from_status is null or from_status in ('draft', 'pending', 'confirmed', 'fulfilled', 'cancelled')),
  to_status text not null check (to_status in ('draft', 'pending', 'confirmed', 'fulfilled', 'cancelled')),
  note text not null default '' check (char_length(note) <= 300),
  actor_user_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (order_id, organization_id) references public.orders(id, organization_id) on delete cascade
);
create index order_status_history_order_idx on public.order_status_history(order_id, created_at asc);
alter table public.order_status_history enable row level security;
create policy "organization members read order status history" on public.order_status_history
  for select to authenticated using (public.commerce_is_org_member(organization_id));
revoke all on public.order_status_history from public, anon, authenticated;
grant select on public.order_status_history to authenticated;

create trigger order_status_history_immutable_update
before update on public.order_status_history
for each row execute function public.prevent_immutable_row_update();

-- Prevent deleting order_items directly while allowing org-cascade cleanup.
create function public.prevent_order_item_delete()
returns trigger
language plpgsql set search_path = '' as $$
begin
  if exists (select 1 from public.orders where id = old.order_id) then
    raise exception using errcode = '42501', message = 'Order line items are immutable and cannot be deleted';
  end if;
  return old;
end;
$$;
revoke all on function public.prevent_order_item_delete() from public, anon, authenticated;

create trigger order_items_immutable_delete
before delete on public.order_items
for each row execute function public.prevent_order_item_delete();

-- Transactional order creation with idempotency, monthly plan limit enforcement,
-- authoritative server-side pricing, immutable snapshots, sequential order numbering,
-- and deadlock-free sorted variant locking for inventory reservation.
create function public.create_order(
  p_organization_id uuid,
  p_store_id uuid,
  p_customer_id uuid,
  p_status text,
  p_items jsonb,
  p_tax_minor bigint default 0,
  p_shipping_minor bigint default 0,
  p_discount_minor bigint default 0,
  p_notes text default '',
  p_idempotency_key text default null,
  p_reserve_inventory boolean default true
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  clean_key text := trim(coalesce(p_idempotency_key, ''));
  clean_notes text := trim(coalesce(p_notes, ''));
  target_status text := coalesce(nullif(trim(p_status), ''), 'pending');
  fingerprint text;
  existing_order public.orders%rowtype;
  monthly_limit integer;
  monthly_usage bigint;
  month_start timestamptz := date_trunc('month', now() at time zone 'UTC') at time zone 'UTC';
  customer_row public.customers%rowtype;
  item_record record;
  normalized_items jsonb;
  seen_variants uuid[] := array[]::uuid[];
  v_row record;
  v_currency text;
  unit_price bigint;
  line_total bigint;
  subtotal bigint := 0;
  total_amount bigint;
  total_qty integer := 0;
  next_order_num bigint;
  order_num_text text;
  new_order_id uuid;
  should_reserve boolean;
  reserved_any boolean := false;
begin
  perform public.commerce_assert_org_manager(p_organization_id);

  if char_length(clean_key) not between 8 and 160 then
    raise exception 'An idempotency key between 8 and 160 characters is required';
  end if;
  if target_status not in ('draft', 'pending') then
    raise exception 'New orders must start as draft or pending';
  end if;
  if coalesce(p_tax_minor, 0) < 0 or coalesce(p_shipping_minor, 0) < 0 or coalesce(p_discount_minor, 0) < 0 then
    raise exception 'Tax, shipping, and discount amounts cannot be negative';
  end if;
  if char_length(clean_notes) > 1000 then
    raise exception 'Order notes must be 1,000 characters or fewer';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 100 then
    raise exception 'Orders must include between 1 and 100 line items';
  end if;

  -- Canonicalize item ordering for deterministic idempotency fingerprinting & deadlock-free locking.
  select jsonb_agg(
    jsonb_build_object(
      'variant_id', (entry ->> 'variant_id')::uuid,
      'quantity', (entry ->> 'quantity')::integer
    ) order by (entry ->> 'variant_id')::uuid
  )
  into normalized_items
  from jsonb_array_elements(p_items) as entry;

  for item_record in
    select (entry ->> 'variant_id')::uuid as variant_id, (entry ->> 'quantity')::integer as quantity
    from jsonb_array_elements(normalized_items) as entry
  loop
    if item_record.variant_id is null then
      raise exception 'Each order item requires a valid variant_id';
    end if;
    if item_record.quantity is null or item_record.quantity not between 1 and 10000 then
      raise exception 'Item quantity must be between 1 and 10000';
    end if;
    if item_record.variant_id = any(seen_variants) then
      raise exception 'Duplicate variant in order items; combine quantities into one line item';
    end if;
    seen_variants := array_append(seen_variants, item_record.variant_id);
  end loop;

  fingerprint := encode(
    sha256(convert_to(
      jsonb_build_object(
        'org', p_organization_id,
        'store', p_store_id,
        'customer', p_customer_id,
        'status', target_status,
        'items', normalized_items,
        'tax', coalesce(p_tax_minor, 0),
        'shipping', coalesce(p_shipping_minor, 0),
        'discount', coalesce(p_discount_minor, 0),
        'notes', clean_notes,
        'reserve', coalesce(p_reserve_inventory, true)
      )::text,
      'UTF8'
    )),
    'hex'
  );

  -- Step 1 of lock hierarchy: lock organization row FIRST (serializes limit check, idempotency, and order creation).
  perform 1 from public.organizations where id = p_organization_id for update;
  if not found then
    raise exception 'Organization not found';
  end if;

  -- Idempotency check BEFORE plan limit check so replays never fail at quota boundary.
  select * into existing_order
  from public.orders o
  where o.organization_id = p_organization_id and o.idempotency_key = clean_key;

  if found then
    if existing_order.request_fingerprint <> fingerprint then
      raise exception using errcode = 'P2002', message = 'Idempotency key was already used for a different order payload';
    end if;
    return jsonb_build_object(
      'order_id', existing_order.id,
      'order_number', existing_order.order_number,
      'status', existing_order.status,
      'payment_status', existing_order.payment_status,
      'total_minor', existing_order.total_minor,
      'currency', existing_order.currency,
      'replayed', true
    );
  end if;

  -- Enforce monthly new-order limit (UTC calendar month).
  monthly_limit := public.commerce_organization_plan_limit(p_organization_id, 'monthly_orders');
  select count(*) into monthly_usage
  from public.orders o
  where o.organization_id = p_organization_id and o.created_at >= month_start;
  if monthly_usage >= monthly_limit then
    raise exception using errcode = 'P0001', message = 'Plan monthly order limit reached';
  end if;

  if not exists (
    select 1 from public.stores s where s.id = p_store_id and s.organization_id = p_organization_id
  ) then
    raise exception 'Store not found in this organization';
  end if;

  if p_customer_id is not null then
    select * into customer_row
    from public.customers c
    where c.id = p_customer_id and c.organization_id = p_organization_id;
    if not found then
      raise exception 'Customer not found in this organization';
    end if;
    if customer_row.status <> 'active' then
      raise exception 'Archived customers cannot be assigned to new orders';
    end if;
  end if;

  -- Step 2 of lock hierarchy: lock all referenced variants in sorted UUID order to prevent deadlocks.
  for item_record in
    select (entry ->> 'variant_id')::uuid as variant_id, (entry ->> 'quantity')::integer as quantity
    from jsonb_array_elements(normalized_items) as entry
    order by (entry ->> 'variant_id')::uuid
  loop
    select
      v.id as variant_id,
      v.product_id,
      v.title as variant_title,
      v.sku as variant_sku,
      v.price_minor as variant_price,
      v.currency as variant_currency,
      v.status as variant_status,
      p.name as product_name,
      p.sku as product_sku,
      p.price_minor as product_price,
      p.status as product_status,
      p.store_id as product_store_id,
      p.track_inventory
    into v_row
    from public.product_variants v
    join public.merchant_products p
      on p.id = v.product_id and p.organization_id = v.organization_id
    where v.id = item_record.variant_id and v.organization_id = p_organization_id
    for update of v
    for share of p;

    if not found then
      raise exception 'One or more selected variants were not found in this organization';
    end if;
    if v_row.product_store_id <> p_store_id then
      raise exception 'All order items must belong to the selected store';
    end if;
    if v_row.product_status = 'archived' or v_row.variant_status <> 'active' then
      raise exception 'Archived products or variants cannot be added to new orders';
    end if;

    unit_price := coalesce(v_row.variant_price, v_row.product_price);
    if unit_price is null or unit_price < 0 then
      raise exception 'Product variant "%" does not have a valid price configured', v_row.variant_title;
    end if;

    if v_currency is null then
      v_currency := v_row.variant_currency;
    elsif v_currency <> v_row.variant_currency then
      raise exception 'All items in an order must use the same currency';
    end if;

    line_total := unit_price * item_record.quantity;
    subtotal := subtotal + line_total;
    total_qty := total_qty + item_record.quantity;
  end loop;

  total_amount := subtotal + coalesce(p_tax_minor, 0) + coalesce(p_shipping_minor, 0) - coalesce(p_discount_minor, 0);
  if total_amount < 0 then
    raise exception 'Order discount cannot exceed order subtotal, tax, and shipping';
  end if;

  -- Race-free sequential order number per organization.
  insert into public.organization_order_counters (organization_id, last_number)
  values (p_organization_id, 1)
  on conflict (organization_id) do update
    set last_number = public.organization_order_counters.last_number + 1
  returning last_number into next_order_num;
  order_num_text := 'VND-' || lpad(next_order_num::text, 6, '0');

  should_reserve := coalesce(p_reserve_inventory, true) and target_status = 'pending';

  insert into public.orders (
    organization_id, store_id, order_number, status, payment_status, payment_provider,
    payment_verified_at, inventory_reserved, currency, subtotal_minor, tax_minor,
    shipping_minor, discount_minor, total_minor, item_count, idempotency_key,
    request_fingerprint, created_by
  ) values (
    p_organization_id, p_store_id, order_num_text, target_status, 'unpaid', 'not_configured',
    null, false, coalesce(v_currency, 'USD'), subtotal, coalesce(p_tax_minor, 0),
    coalesce(p_shipping_minor, 0), coalesce(p_discount_minor, 0), total_amount, total_qty,
    clean_key, fingerprint, caller
  )
  returning id into new_order_id;

  -- Immutable customer snapshot (segregated for owner/admin RLS only).
  insert into public.order_customer_snapshots (
    order_id, organization_id, customer_id, full_name_snapshot, email_snapshot,
    phone_snapshot, shipping_address_snapshot, notes_snapshot
  ) values (
    new_order_id,
    p_organization_id,
    case when p_customer_id is not null then customer_row.id else null end,
    case when p_customer_id is not null then customer_row.full_name else 'Unassigned customer' end,
    case when p_customer_id is not null then customer_row.email else null end,
    case when p_customer_id is not null then customer_row.phone else null end,
    case when p_customer_id is not null then customer_row.shipping_address else '{}'::jsonb end,
    clean_notes
  );

  -- Insert immutable line items & reserve tracked inventory in sorted variant UUID order.
  for item_record in
    select (entry ->> 'variant_id')::uuid as variant_id, (entry ->> 'quantity')::integer as quantity
    from jsonb_array_elements(normalized_items) as entry
    order by (entry ->> 'variant_id')::uuid
  loop
    select
      v.id as variant_id,
      v.product_id,
      v.title as variant_title,
      coalesce(v.sku, p.sku) as sku,
      coalesce(v.price_minor, p.price_minor) as unit_price,
      p.name as product_name,
      p.track_inventory,
      coalesce((
        select jsonb_object_agg(o.name, ov.value order by o.position)
        from public.product_variant_option_values vov
        join public.product_options o on o.id = vov.option_id
        join public.product_option_values ov on ov.id = vov.option_value_id
        where vov.variant_id = v.id
      ), '{}'::jsonb) as options_map
    into v_row
    from public.product_variants v
    join public.merchant_products p
      on p.id = v.product_id and p.organization_id = v.organization_id
    where v.id = item_record.variant_id and v.organization_id = p_organization_id;

    insert into public.order_items (
      organization_id, order_id, product_id, variant_id,
      product_name_snapshot, variant_title_snapshot, sku_snapshot,
      options_snapshot, unit_price_minor, quantity, line_total_minor
    ) values (
      p_organization_id, new_order_id, v_row.product_id, v_row.variant_id,
      v_row.product_name, v_row.variant_title, v_row.sku,
      v_row.options_map, v_row.unit_price, item_record.quantity, v_row.unit_price * item_record.quantity
    );

    if should_reserve and v_row.track_inventory then
      perform public.commerce_apply_inventory_delta(
        p_organization_id,
        v_row.variant_id,
        -item_record.quantity,
        'order_reserved',
        'order',
        new_order_id,
        new_order_id::text || ':reserve:' || v_row.variant_id::text,
        'Reserved for order ' || order_num_text,
        caller
      );
      reserved_any := true;
    end if;
  end loop;

  if reserved_any then
    update public.orders set inventory_reserved = true where id = new_order_id;
  end if;

  insert into public.order_status_history (organization_id, order_id, from_status, to_status, note, actor_user_id)
  values (
    p_organization_id, new_order_id, null, target_status,
    case when target_status = 'draft' then 'Draft order created (unpaid)' else 'Order created (unpaid)' end,
    caller
  );

  insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (
    p_organization_id, caller, 'order.created', 'order', new_order_id,
    jsonb_build_object(
      'order_number', order_num_text,
      'status', target_status,
      'payment_status', 'unpaid',
      'total_minor', total_amount,
      'currency', coalesce(v_currency, 'USD'),
      'item_count', total_qty,
      'inventory_reserved', reserved_any
    )
  );

  return jsonb_build_object(
    'order_id', new_order_id,
    'order_number', order_num_text,
    'status', target_status,
    'payment_status', 'unpaid',
    'total_minor', total_amount,
    'currency', coalesce(v_currency, 'USD'),
    'replayed', false
  );
end;
$$;
revoke all on function public.create_order(uuid, uuid, uuid, text, jsonb, bigint, bigint, bigint, text, text, boolean) from public, anon;
grant execute on function public.create_order(uuid, uuid, uuid, text, jsonb, bigint, bigint, bigint, text, text, boolean) to authenticated;

-- Transactional order state transitions with atomic inventory reserve/restore.
-- Does NOT mark orders as paid (payments remain unconfigured in Phase 3).
create function public.transition_order_status(
  p_organization_id uuid,
  p_order_id uuid,
  p_to_status text,
  p_note text default ''
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  o_row public.orders%rowtype;
  clean_note text := trim(coalesce(p_note, ''));
  allowed boolean := false;
  item_row record;
  next_reserved boolean;
  reserved_any boolean := false;
begin
  perform public.commerce_assert_org_manager(p_organization_id);

  if p_to_status is null or p_to_status not in ('draft', 'pending', 'confirmed', 'fulfilled', 'cancelled') then
    raise exception 'Invalid target order status';
  end if;
  if char_length(clean_note) > 300 then
    raise exception 'Status note must be 300 characters or fewer';
  end if;

  select * into o_row
  from public.orders
  where id = p_order_id and organization_id = p_organization_id
  for update;

  if not found then
    raise exception 'Order not found';
  end if;

  if o_row.status = p_to_status then
    return jsonb_build_object('order_id', o_row.id, 'status', o_row.status, 'changed', false);
  end if;

  allowed := (o_row.status = 'draft' and p_to_status in ('pending', 'cancelled'))
    or (o_row.status = 'pending' and p_to_status in ('confirmed', 'cancelled'))
    or (o_row.status = 'confirmed' and p_to_status in ('fulfilled', 'cancelled'));

  if not allowed then
    raise exception 'Order cannot move from % to %', o_row.status, p_to_status;
  end if;

  next_reserved := o_row.inventory_reserved;

  -- Reserving inventory when promoting draft -> pending.
  if o_row.status = 'draft' and p_to_status = 'pending' and not o_row.inventory_reserved then
    for item_row in
      select oi.variant_id, oi.quantity, coalesce(p.track_inventory, false) as track_inventory
      from public.order_items oi
      left join public.merchant_products p
        on p.id = oi.product_id and p.organization_id = oi.organization_id
      where oi.order_id = p_order_id and oi.organization_id = p_organization_id and oi.variant_id is not null
      order by oi.variant_id
    loop
      if item_row.track_inventory then
        perform public.commerce_apply_inventory_delta(
          p_organization_id,
          item_row.variant_id,
          -item_row.quantity,
          'order_reserved',
          'order',
          p_order_id,
          p_order_id::text || ':reserve:' || item_row.variant_id::text,
          'Reserved for order ' || o_row.order_number,
          caller
        );
        reserved_any := true;
      end if;
    end loop;
    next_reserved := reserved_any;
  end if;

  -- Restoring reserved inventory once on cancellation.
  if p_to_status = 'cancelled' and o_row.inventory_reserved then
    for item_row in
      select oi.variant_id, oi.quantity
      from public.order_items oi
      where oi.order_id = p_order_id and oi.organization_id = p_organization_id and oi.variant_id is not null
      order by oi.variant_id
    loop
      if exists (
        select 1 from public.inventory_movements mv
        where mv.organization_id = p_organization_id
          and mv.idempotency_key = p_order_id::text || ':reserve:' || item_row.variant_id::text
      ) then
        perform public.commerce_apply_inventory_delta(
          p_organization_id,
          item_row.variant_id,
          item_row.quantity,
          'order_cancelled',
          'order',
          p_order_id,
          p_order_id::text || ':cancel:' || item_row.variant_id::text,
          'Restored after cancelling order ' || o_row.order_number,
          caller
        );
      end if;
    end loop;
    next_reserved := false;
  end if;

  update public.orders
  set status = p_to_status,
      inventory_reserved = next_reserved,
      confirmed_at = case when p_to_status = 'confirmed' then coalesce(confirmed_at, now()) else confirmed_at end,
      fulfilled_at = case when p_to_status = 'fulfilled' then coalesce(fulfilled_at, now()) else fulfilled_at end,
      cancelled_at = case when p_to_status = 'cancelled' then coalesce(cancelled_at, now()) else cancelled_at end,
      updated_at = now()
  where id = p_order_id and organization_id = p_organization_id;

  insert into public.order_status_history (organization_id, order_id, from_status, to_status, note, actor_user_id)
  values (p_organization_id, p_order_id, o_row.status, p_to_status, clean_note, caller);

  insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (
    p_organization_id, caller, 'order.status_changed', 'order', p_order_id,
    jsonb_build_object('order_number', o_row.order_number, 'from', o_row.status, 'to', p_to_status, 'inventory_reserved', next_reserved)
  );

  return jsonb_build_object('order_id', o_row.id, 'status', p_to_status, 'inventory_reserved', next_reserved, 'changed', true);
end;
$$;
revoke all on function public.transition_order_status(uuid, uuid, text, text) from public, anon;
grant execute on function public.transition_order_status(uuid, uuid, text, text) to authenticated;

-- Update merchant_plan_summary() to report real non-archived product usage,
-- archived product count separately, product-image storage bytes/MB, and UTC-month orders.
create or replace function public.merchant_plan_summary() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  org_id uuid;
  plan_row record;
  ent jsonb;
  organization_count bigint;
  store_count bigint;
  active_product_count bigint;
  archived_product_count bigint;
  member_count bigint;
  staff_count bigint;
  storage_bytes bigint;
  storage_mb_val numeric;
  monthly_order_count bigint;
  month_start timestamptz := date_trunc('month', now() at time zone 'UTC') at time zone 'UTC';
begin
  if caller is null or not public.platform_user_is_active()
    or not exists(select 1 from auth.users u where u.id = caller and u.email_confirmed_at is not null) then
    raise exception 'A verified active account is required';
  end if;
  select i.organization_id into org_id from public.initial_merchant_onboardings i where i.user_id = caller;
  select count(*) into organization_count from public.initial_merchant_onboardings i where i.user_id = caller;
  if organization_count <> 1 or org_id is null or not exists (
    select 1 from public.organization_members m where m.organization_id = org_id and m.user_id = caller
  ) then
    raise exception 'Merchant organization required';
  end if;

  select p.id, p.code, p.name, p.description, p.currency, p.monthly_price_minor, p.annual_price_minor,
    p.entitlements, s.status, s.assignment_type, s.entitlement_expires_at, s.assignment_reason
    into plan_row
  from public.platform_subscriptions s join public.platform_plans p on p.id = s.plan_id
  where s.organization_id = org_id and s.status in ('active', 'trialing', 'past_due')
    and (s.assignment_type not in ('trial', 'promotion') or s.entitlement_expires_at is null or s.entitlement_expires_at > now())
  order by s.started_at desc, s.created_at desc limit 1;
  if plan_row.id is null then
    select p.id, p.code, p.name, p.description, p.currency, p.monthly_price_minor, p.annual_price_minor,
      p.entitlements, 'active'::text as status, 'standard'::text as assignment_type,
      null::timestamptz as entitlement_expires_at, null::text as assignment_reason
      into plan_row from public.platform_plans p where p.code = 'starter' and p.active;
  end if;
  if plan_row.id is null then raise exception 'No active plan is configured for this organization'; end if;
  ent := plan_row.entitlements;

  select count(*) into store_count from public.stores s where s.organization_id = org_id;
  select
    count(*) filter (where p.status <> 'archived'),
    count(*) filter (where p.status = 'archived')
    into active_product_count, archived_product_count
  from public.merchant_products p where p.organization_id = org_id;
  select count(*), count(*) filter (where m.role <> 'owner') into member_count, staff_count
    from public.organization_members m where m.organization_id = org_id;
  select coalesce(sum(img.file_size_bytes), 0) into storage_bytes
    from public.product_images img where img.organization_id = org_id;
  storage_mb_val := round(storage_bytes::numeric / 1048576.0, 2);
  select count(*) into monthly_order_count
    from public.orders o where o.organization_id = org_id and o.created_at >= month_start;

  return jsonb_build_object(
    'organization_id', org_id,
    'plan', jsonb_build_object(
      'id', plan_row.id, 'code', plan_row.code, 'name', plan_row.name, 'description', plan_row.description,
      'currency', plan_row.currency, 'monthly_price_minor', plan_row.monthly_price_minor,
      'annual_price_minor', plan_row.annual_price_minor
    ),
    'subscription', jsonb_build_object(
      'status', plan_row.status, 'assignment_type', plan_row.assignment_type,
      'entitlement_expires_at', plan_row.entitlement_expires_at, 'assignment_reason', plan_row.assignment_reason,
      'billing_provider', 'not_configured'
    ),
    'limits', coalesce(ent -> 'limits', '{}'::jsonb),
    'features', coalesce(ent -> 'features', '{}'::jsonb),
    'usage', jsonb_build_object(
      'organizations', organization_count,
      'stores', store_count,
      'products', active_product_count,
      'archived_products', archived_product_count,
      'members', member_count,
      'staff', staff_count,
      'storage_bytes', storage_bytes,
      'storage_mb', storage_mb_val,
      'monthly_orders', monthly_order_count
    ),
    'metering', jsonb_build_object('storage', 'product_images_bytes', 'orders', 'utc_calendar_month')
  );
end;
$$;
revoke all on function public.merchant_plan_summary() from public, anon;
grant execute on function public.merchant_plan_summary() to authenticated;

create or replace function public.platform_list_plan_assignments() returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  month_start timestamptz := date_trunc('month', now() at time zone 'UTC') at time zone 'UTC';
begin
  perform public.platform_require_admin();
  return query
  select jsonb_build_object(
    'organization_id', o.id,
    'organization_name', o.name,
    'plan_id', p.id,
    'plan_code', p.code,
    'plan_name', p.name,
    'subscription_id', s.id,
    'subscription_status', coalesce(s.status, 'active'),
    'assignment_type', coalesce(s.assignment_type, 'standard'),
    'assignment_reason', s.assignment_reason,
    'entitlement_expires_at', s.entitlement_expires_at,
    'billing_provider', s.billing_provider,
    'limits', coalesce(p.entitlements -> 'limits', '{}'::jsonb),
    'usage', jsonb_build_object(
      'stores', (select count(*) from public.stores x where x.organization_id = o.id),
      'products', (select count(*) from public.merchant_products x where x.organization_id = o.id and x.status <> 'archived'),
      'archived_products', (select count(*) from public.merchant_products x where x.organization_id = o.id and x.status = 'archived'),
      'members', (select count(*) from public.organization_members x where x.organization_id = o.id),
      'staff', (select count(*) from public.organization_members x where x.organization_id = o.id and x.role <> 'owner'),
      'storage_bytes', (select coalesce(sum(img.file_size_bytes), 0) from public.product_images img where img.organization_id = o.id),
      'storage_mb', (select round(coalesce(sum(img.file_size_bytes), 0)::numeric / 1048576.0, 2) from public.product_images img where img.organization_id = o.id),
      'monthly_orders', (select count(*) from public.orders ord where ord.organization_id = o.id and ord.created_at >= month_start)
    )
  )
  from public.organizations o
  left join lateral (
    select current_s.* from public.platform_subscriptions current_s
    where current_s.organization_id = o.id and current_s.status in ('active', 'trialing', 'past_due')
      and (current_s.assignment_type not in ('trial', 'promotion') or current_s.entitlement_expires_at is null or current_s.entitlement_expires_at > now())
    order by current_s.started_at desc, current_s.created_at desc limit 1
  ) s on true
  join public.platform_plans p on p.id = coalesce(s.plan_id, (select starter.id from public.platform_plans starter where starter.code = 'starter'))
  order by o.created_at desc limit 200;
end;
$$;
revoke all on function public.platform_list_plan_assignments() from public, anon;
grant execute on function public.platform_list_plan_assignments() to authenticated;
