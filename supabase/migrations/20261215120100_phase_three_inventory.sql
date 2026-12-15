-- Phase 3 (2/4): Atomic inventory tracking, append-only movement ledger,
-- non-negative stock invariants, idempotency protection, and org-scoped reporting.

create table public.inventory_movements (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  variant_id uuid not null,
  delta integer not null check (delta <> 0),
  quantity_before integer not null check (quantity_before >= 0),
  quantity_after integer not null check (quantity_after >= 0),
  reason text not null check (reason in (
    'initial_stock',
    'manual_adjustment',
    'restock',
    'damage_loss',
    'order_reserved',
    'order_cancelled',
    'return_restock',
    'correction'
  )),
  reference_type text check (reference_type is null or reference_type in ('order', 'variant', 'manual')),
  reference_id uuid,
  idempotency_key text check (idempotency_key is null or char_length(trim(idempotency_key)) between 8 and 160),
  note text not null default '' check (char_length(note) <= 300),
  actor_user_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  check (quantity_after = quantity_before + delta),
  foreign key (variant_id, organization_id) references public.product_variants(id, organization_id) on delete cascade
);
create unique index inventory_movements_org_idempotency_uidx
  on public.inventory_movements(organization_id, idempotency_key)
  where idempotency_key is not null;
create index inventory_movements_org_created_idx on public.inventory_movements(organization_id, created_at desc);
create index inventory_movements_variant_created_idx on public.inventory_movements(variant_id, created_at desc);
alter table public.inventory_movements enable row level security;
create policy "organization members read inventory movements" on public.inventory_movements
  for select to authenticated using (public.commerce_is_org_member(organization_id));
revoke all on public.inventory_movements from public, anon, authenticated;
grant select on public.inventory_movements to authenticated;

create trigger inventory_movements_immutable_update
before update on public.inventory_movements
for each row execute function public.prevent_immutable_row_update();

-- Internal atomic helper. Caller must already authorize the org/actor.
-- Locks the variant row FOR UPDATE so concurrent adjustments or orders cannot oversell.
create function public.commerce_apply_inventory_delta(
  p_organization_id uuid,
  p_variant_id uuid,
  p_delta integer,
  p_reason text,
  p_reference_type text,
  p_reference_id uuid,
  p_idempotency_key text,
  p_note text,
  p_actor_user_id uuid
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  clean_key text := nullif(trim(coalesce(p_idempotency_key, '')), '');
  clean_note text := trim(coalesce(p_note, ''));
  existing_mv public.inventory_movements%rowtype;
  v_row public.product_variants%rowtype;
  next_qty integer;
  mv_id uuid;
begin
  if p_delta is null or p_delta = 0 then
    raise exception 'Inventory delta must be a non-zero integer';
  end if;
  if p_reason is null or p_reason not in (
    'initial_stock', 'manual_adjustment', 'restock', 'damage_loss',
    'order_reserved', 'order_cancelled', 'return_restock', 'correction'
  ) then
    raise exception 'Invalid inventory movement reason';
  end if;
  if clean_key is not null and char_length(clean_key) not between 8 and 160 then
    raise exception 'Idempotency key must be between 8 and 160 characters';
  end if;
  if char_length(clean_note) > 300 then
    raise exception 'Inventory note must be 300 characters or fewer';
  end if;

  -- Lock variant row first to serialize concurrent stock changes on the SKU.
  select * into v_row
  from public.product_variants
  where id = p_variant_id and organization_id = p_organization_id
  for update;

  if not found then
    raise exception 'Variant not found in this organization';
  end if;

  if clean_key is not null then
    select * into existing_mv
    from public.inventory_movements
    where organization_id = p_organization_id and idempotency_key = clean_key;

    if found then
      if existing_mv.variant_id <> p_variant_id
        or existing_mv.delta <> p_delta
        or existing_mv.reason <> p_reason then
        raise exception using errcode = 'P2002', message = 'Idempotency key was already used for a different inventory movement';
      end if;
      return jsonb_build_object(
        'movement_id', existing_mv.id,
        'variant_id', existing_mv.variant_id,
        'quantity_before', existing_mv.quantity_before,
        'quantity_after', existing_mv.quantity_after,
        'delta', existing_mv.delta,
        'replayed', true
      );
    end if;
  end if;

  next_qty := v_row.stock_quantity + p_delta;
  if next_qty < 0 then
    raise exception using errcode = 'P2001',
      message = 'Insufficient stock: inventory cannot become negative',
      detail = format('variant=%s;available=%s;requested_delta=%s', p_variant_id, v_row.stock_quantity, p_delta);
  end if;

  update public.product_variants
  set stock_quantity = next_qty,
      updated_at = now()
  where id = p_variant_id and organization_id = p_organization_id;

  insert into public.inventory_movements (
    organization_id, variant_id, delta, quantity_before, quantity_after,
    reason, reference_type, reference_id, idempotency_key, note, actor_user_id
  ) values (
    p_organization_id, p_variant_id, p_delta, v_row.stock_quantity, next_qty,
    p_reason, p_reference_type, p_reference_id, clean_key, clean_note, p_actor_user_id
  )
  returning id into mv_id;

  return jsonb_build_object(
    'movement_id', mv_id,
    'variant_id', p_variant_id,
    'quantity_before', v_row.stock_quantity,
    'quantity_after', next_qty,
    'delta', p_delta,
    'replayed', false
  );
end;
$$;
revoke all on function public.commerce_apply_inventory_delta(uuid, uuid, integer, text, text, uuid, text, text, uuid) from public, anon, authenticated;

-- Owner/admin RPC: manual relative stock adjustment (cannot spoof order_* movements).
create function public.adjust_variant_inventory(
  p_organization_id uuid,
  p_variant_id uuid,
  p_delta integer,
  p_reason text,
  p_idempotency_key text,
  p_note text default ''
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  result jsonb;
begin
  perform public.commerce_assert_org_manager(p_organization_id);

  if p_reason is null or p_reason not in (
    'initial_stock', 'manual_adjustment', 'restock', 'damage_loss', 'return_restock', 'correction'
  ) then
    raise exception 'Invalid manual inventory adjustment reason';
  end if;
  if nullif(trim(coalesce(p_idempotency_key, '')), '') is null then
    raise exception 'An idempotency key is required for inventory adjustments';
  end if;

  result := public.commerce_apply_inventory_delta(
    p_organization_id, p_variant_id, p_delta, p_reason, 'manual', null, p_idempotency_key, p_note, caller
  );

  if not coalesce((result ->> 'replayed')::boolean, false) then
    insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (
      p_organization_id, caller, 'inventory.adjusted', 'inventory', p_variant_id,
      jsonb_build_object(
        'movement_id', result ->> 'movement_id',
        'delta', (result ->> 'delta')::integer,
        'quantity_before', (result ->> 'quantity_before')::integer,
        'quantity_after', (result ->> 'quantity_after')::integer,
        'reason', p_reason
      )
    );
  end if;

  return result;
end;
$$;
revoke all on function public.adjust_variant_inventory(uuid, uuid, integer, text, text, text) from public, anon;
grant execute on function public.adjust_variant_inventory(uuid, uuid, integer, text, text, text) to authenticated;

-- Owner/admin RPC: set exact stock count (computes locked delta atomically).
create function public.set_variant_stock_quantity(
  p_organization_id uuid,
  p_variant_id uuid,
  p_target_quantity integer,
  p_reason text,
  p_idempotency_key text,
  p_note text default ''
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  current_qty integer;
  delta integer;
  result jsonb;
begin
  perform public.commerce_assert_org_manager(p_organization_id);

  if p_target_quantity is null or p_target_quantity < 0 then
    raise exception 'Stock quantity cannot be negative';
  end if;
  if p_reason is null or p_reason not in (
    'initial_stock', 'manual_adjustment', 'restock', 'damage_loss', 'return_restock', 'correction'
  ) then
    raise exception 'Invalid inventory reason';
  end if;
  if nullif(trim(coalesce(p_idempotency_key, '')), '') is null then
    raise exception 'An idempotency key is required';
  end if;

  select stock_quantity into current_qty
  from public.product_variants
  where id = p_variant_id and organization_id = p_organization_id
  for update;

  if not found then
    raise exception 'Variant not found in this organization';
  end if;

  delta := p_target_quantity - current_qty;
  if delta = 0 then
    return jsonb_build_object(
      'movement_id', null,
      'variant_id', p_variant_id,
      'quantity_before', current_qty,
      'quantity_after', current_qty,
      'delta', 0,
      'replayed', false
    );
  end if;

  result := public.commerce_apply_inventory_delta(
    p_organization_id, p_variant_id, delta, p_reason, 'manual', null, p_idempotency_key, p_note, caller
  );

  if not coalesce((result ->> 'replayed')::boolean, false) then
    insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (
      p_organization_id, caller, 'inventory.adjusted', 'inventory', p_variant_id,
      jsonb_build_object(
        'movement_id', result ->> 'movement_id',
        'delta', (result ->> 'delta')::integer,
        'quantity_before', (result ->> 'quantity_before')::integer,
        'quantity_after', (result ->> 'quantity_after')::integer,
        'reason', p_reason
      )
    );
  end if;

  return result;
end;
$$;
revoke all on function public.set_variant_stock_quantity(uuid, uuid, integer, text, text, text) from public, anon;
grant execute on function public.set_variant_stock_quantity(uuid, uuid, integer, text, text, text) to authenticated;

-- Atomic helper RPC for creating a new variant together with its opening stock movement.
create function public.create_product_variant_with_stock(
  p_organization_id uuid,
  p_product_id uuid,
  p_title text,
  p_sku text,
  p_price_minor bigint,
  p_compare_at_price_minor bigint,
  p_currency text,
  p_initial_stock integer,
  p_low_stock_threshold integer,
  p_allow_backorder boolean,
  p_is_default boolean,
  p_option_value_ids uuid[] default array[]::uuid[],
  p_idempotency_key text default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  variant_id uuid;
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if coalesce(p_initial_stock, 0) < 0 then
    raise exception 'Initial stock cannot be negative';
  end if;

  variant_id := public.save_product_variant(
    null, p_organization_id, p_product_id, p_title, p_sku, p_price_minor,
    p_compare_at_price_minor, p_currency, p_low_stock_threshold, p_allow_backorder,
    p_is_default, p_option_value_ids
  );

  if coalesce(p_initial_stock, 0) > 0 then
    perform public.commerce_apply_inventory_delta(
      p_organization_id,
      variant_id,
      p_initial_stock,
      'initial_stock',
      'variant',
      variant_id,
      coalesce(nullif(trim(p_idempotency_key), ''), variant_id::text || ':initial_stock'),
      'Opening stock on variant creation',
      caller
    );
  end if;

  return variant_id;
end;
$$;
revoke all on function public.create_product_variant_with_stock(uuid, uuid, text, text, bigint, bigint, text, integer, integer, boolean, boolean, uuid[], text) from public, anon;
grant execute on function public.create_product_variant_with_stock(uuid, uuid, text, text, bigint, bigint, text, integer, integer, boolean, boolean, uuid[], text) to authenticated;

-- Organization-scoped inventory summary (read-only for owner/admin/staff).
create function public.get_inventory_summary(p_organization_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.commerce_assert_org_member(p_organization_id);
  return (
    select jsonb_build_object(
      'total_variants', count(*) filter (where v.status = 'active'),
      'tracked_variants', count(*) filter (where v.status = 'active' and p.track_inventory and p.status <> 'archived'),
      'total_units', coalesce(sum(v.stock_quantity) filter (where v.status = 'active' and p.status <> 'archived'), 0),
      'in_stock_count', count(*) filter (where v.status = 'active' and p.status <> 'archived' and (not p.track_inventory or v.stock_quantity > v.low_stock_threshold)),
      'low_stock_count', count(*) filter (where v.status = 'active' and p.status <> 'archived' and p.track_inventory and v.stock_quantity > 0 and v.stock_quantity <= v.low_stock_threshold),
      'out_of_stock_count', count(*) filter (where v.status = 'active' and p.status <> 'archived' and p.track_inventory and v.stock_quantity = 0),
      'archived_variants', count(*) filter (where v.status = 'archived' or p.status = 'archived')
    )
    from public.product_variants v
    join public.merchant_products p
      on p.id = v.product_id and p.organization_id = v.organization_id
    where v.organization_id = p_organization_id
  );
end;
$$;
revoke all on function public.get_inventory_summary(uuid) from public, anon;
grant execute on function public.get_inventory_summary(uuid) to authenticated;
