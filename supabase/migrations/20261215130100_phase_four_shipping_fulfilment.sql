-- Phase 4 (2/4): Shipping configuration, immutable address snapshots,
-- fulfilment/shipment records, partial shipments, tracking and history.
-- Payment state, order state and shipment state are stored independently.

create table public.shipping_configurations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  store_id uuid not null,
  origin_address jsonb not null default '{}'::jsonb check (public.commerce_valid_shipping_address(origin_address)),
  handling_days integer not null default 1 check (handling_days between 0 and 60),
  default_currency text not null default 'USD' check (default_currency ~ '^[A-Z]{3}$'),
  notes text not null default '' check (char_length(notes) <= 500),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, store_id),
  foreign key (store_id, organization_id) references public.stores(id, organization_id) on delete cascade
);
alter table public.shipping_configurations enable row level security;
create policy "organization members read shipping configurations" on public.shipping_configurations
  for select to authenticated using (public.commerce_is_org_member(organization_id));
revoke all on public.shipping_configurations from public, anon, authenticated;
grant select on public.shipping_configurations to authenticated;

create table public.shipping_methods (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  store_id uuid not null,
  code text not null check (code ~ '^[a-z][a-z0-9_-]{0,59}$'),
  name text not null check (char_length(trim(name)) between 2 and 80),
  description text not null default '' check (char_length(description) <= 300),
  rate_minor bigint not null default 0 check (rate_minor >= 0),
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  estimated_days_min integer not null default 1 check (estimated_days_min between 0 and 90),
  estimated_days_max integer not null default 5 check (estimated_days_max between 0 and 90),
  active boolean not null default true,
  position integer not null default 0 check (position between 0 and 1000),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, store_id, code),
  check (estimated_days_max >= estimated_days_min),
  foreign key (store_id, organization_id) references public.stores(id, organization_id) on delete cascade
);
create index shipping_methods_store_active_idx on public.shipping_methods(store_id, active, position);
alter table public.shipping_methods add constraint shipping_methods_id_org_unique unique (id, organization_id);
alter table public.order_items add constraint order_items_id_org_unique unique (id, organization_id);
alter table public.shipping_methods enable row level security;
create policy "organization members read shipping methods" on public.shipping_methods
  for select to authenticated using (public.commerce_is_org_member(organization_id));
revoke all on public.shipping_methods from public, anon, authenticated;
grant select on public.shipping_methods to authenticated;

-- Immutable customer address snapshot. PII is visible to owner/admin only.
create table public.order_shipping_addresses (
  order_id uuid primary key,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  full_name text not null check (char_length(trim(full_name)) between 1 and 120),
  address jsonb not null check (public.commerce_valid_shipping_address(address)),
  shipping_method_code text check (shipping_method_code is null or char_length(shipping_method_code) <= 60),
  created_at timestamptz not null default now(),
  foreign key (order_id, organization_id) references public.orders(id, organization_id) on delete cascade
);
alter table public.order_shipping_addresses enable row level security;
create policy "organization managers read order shipping addresses" on public.order_shipping_addresses
  for select to authenticated using (public.commerce_is_org_manager(organization_id));
revoke all on public.order_shipping_addresses from public, anon, authenticated;
grant select on public.order_shipping_addresses to authenticated;
create trigger order_shipping_addresses_immutable_update
before update on public.order_shipping_addresses
for each row execute function public.prevent_immutable_row_update();

create table public.fulfilments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  order_id uuid not null,
  shipment_number integer not null check (shipment_number between 1 and 10000),
  status text not null default 'pending' check (status in ('pending', 'packed', 'shipped', 'in_transit', 'delivered', 'cancelled')),
  shipping_method_id uuid references public.shipping_methods(id) on delete set null,
  carrier text check (carrier is null or char_length(carrier) <= 80),
  tracking_number text check (tracking_number is null or char_length(tracking_number) <= 120),
  tracking_url text check (tracking_url is null or char_length(tracking_url) <= 500),
  note text not null default '' check (char_length(note) <= 500),
  -- Reserved for Phase 6 supplier fulfilment: merchant shipments use 'merchant'.
  fulfilment_source text not null default 'merchant' check (fulfilment_source in ('merchant', 'supplier')),
  supplier_connection_id uuid,
  idempotency_key text not null check (char_length(trim(idempotency_key)) between 8 and 160),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, order_id, shipment_number),
  unique (organization_id, idempotency_key),
  foreign key (order_id, organization_id) references public.orders(id, organization_id) on delete cascade,
  foreign key (shipping_method_id, organization_id) references public.shipping_methods(id, organization_id) on delete set null,
  check (fulfilment_source = 'merchant' or supplier_connection_id is not null)
);
create index fulfilments_org_created_idx on public.fulfilments(organization_id, created_at desc);
create index fulfilments_order_idx on public.fulfilments(order_id, created_at asc);
alter table public.fulfilments enable row level security;
create policy "organization members read fulfilments" on public.fulfilments
  for select to authenticated using (public.commerce_is_org_member(organization_id));
revoke all on public.fulfilments from public, anon, authenticated;
grant select on public.fulfilments to authenticated;

create table public.fulfilment_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  fulfilment_id uuid not null references public.fulfilments(id) on delete cascade,
  order_item_id uuid not null references public.order_items(id) on delete restrict,
  quantity integer not null check (quantity between 1 and 10000),
  created_at timestamptz not null default now(),
  unique (fulfilment_id, order_item_id),
  foreign key (order_item_id, organization_id) references public.order_items(id, organization_id) on delete restrict
);
create index fulfilment_items_order_item_idx on public.fulfilment_items(order_item_id);
alter table public.fulfilment_items enable row level security;
create policy "organization members read fulfilment items" on public.fulfilment_items
  for select to authenticated using (public.commerce_is_org_member(organization_id));
revoke all on public.fulfilment_items from public, anon, authenticated;
grant select on public.fulfilment_items to authenticated;
create trigger fulfilment_items_immutable_update
before update on public.fulfilment_items
for each row execute function public.prevent_immutable_row_update();

create table public.fulfilment_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  fulfilment_id uuid not null references public.fulfilments(id) on delete cascade,
  event_type text not null check (event_type in ('created', 'status_changed', 'tracking_updated', 'cancelled')),
  from_status text check (from_status is null or from_status in ('pending', 'packed', 'shipped', 'in_transit', 'delivered', 'cancelled')),
  to_status text check (to_status is null or to_status in ('pending', 'packed', 'shipped', 'in_transit', 'delivered', 'cancelled')),
  note text not null default '' check (char_length(note) <= 300),
  actor_user_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index fulfilment_events_fulfilment_idx on public.fulfilment_events(fulfilment_id, created_at asc);
alter table public.fulfilment_events enable row level security;
create policy "organization members read fulfilment events" on public.fulfilment_events
  for select to authenticated using (public.commerce_is_org_member(organization_id));
revoke all on public.fulfilment_events from public, anon, authenticated;
grant select on public.fulfilment_events to authenticated;
create trigger fulfilment_events_immutable_update
before update on public.fulfilment_events
for each row execute function public.prevent_immutable_row_update();

-- Install the order guard only after its fulfilment dependency exists.
create trigger orders_phase4_payment_guard
before insert or update on public.orders
for each row execute function public.orders_phase4_payment_guard();

-- Curated public projections: published store + published products only.
create function public.get_published_checkout_catalog(p_store_slug text)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'product_slug', p.slug,
        'name', p.name,
        'currency', coalesce(p.currency, 'USD'),
        'variants', coalesce((
          select jsonb_agg(jsonb_build_object(
            'variant_id', v.id,
            'title', v.title,
            'price_minor', coalesce(v.price_minor, p.price_minor),
            'currency', v.currency,
            'availability', case
              when not p.track_inventory then 'in_stock'
              when v.stock_quantity > v.low_stock_threshold then 'in_stock'
              when v.stock_quantity > 0 then 'low_stock'
              when v.allow_backorder then 'backorder'
              else 'out_of_stock'
            end
          ) order by v.position asc, v.created_at asc)
          from public.product_variants v
          where v.product_id = p.id and v.status = 'active'
        ), '[]'::jsonb)
      ) order by p.published_at desc nulls last, p.created_at desc
    )
    from public.merchant_products p
    join public.stores s on s.id = p.store_id and s.organization_id = p.organization_id
    where s.slug = p_store_slug
      and s.status = 'published'
      and p.status = 'published'
      and not exists (
        select 1 from public.organization_controls c
        where c.organization_id = s.organization_id and c.status = 'suspended'
      )
  ), '[]'::jsonb)
$$;
revoke all on function public.get_published_checkout_catalog(text) from public;
grant execute on function public.get_published_checkout_catalog(text) to anon, authenticated;

create function public.get_published_shipping_methods(p_store_slug text)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select jsonb_agg(jsonb_build_object(
      'code', m.code,
      'name', m.name,
      'description', m.description,
      'rate_minor', m.rate_minor,
      'currency', m.currency,
      'estimated_days_min', m.estimated_days_min,
      'estimated_days_max', m.estimated_days_max
    ) order by m.position asc, m.created_at asc)
    from public.shipping_methods m
    join public.stores s on s.id = m.store_id and s.organization_id = m.organization_id
    where s.slug = p_store_slug and s.status = 'published' and m.active
      and not exists (
        select 1 from public.organization_controls c
        where c.organization_id = s.organization_id and c.status = 'suspended'
      )
  ), '[]'::jsonb)
$$;
revoke all on function public.get_published_shipping_methods(text) from public;
grant execute on function public.get_published_shipping_methods(text) to anon, authenticated;

create function public.get_published_checkout_options(p_store_slug text)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when s.id is null or s.status <> 'published' or exists (
      select 1 from public.organization_controls c
      where c.organization_id = s.organization_id and c.status = 'suspended'
    ) then null else jsonb_build_object(
      'store', jsonb_build_object('slug', s.slug, 'name', s.name, 'theme_key', s.theme_key,
        'primary_color', s.primary_color, 'accent_color', s.accent_color),
      'catalog', public.get_published_checkout_catalog(p_store_slug),
      'shipping_methods', public.get_published_shipping_methods(p_store_slug),
      'providers', coalesce((
        select jsonb_agg(jsonb_build_object('code', c.provider_code, 'mode', c.mode, 'display_name', c.display_name)
          order by c.provider_code)
        from public.payment_provider_configs c
        where c.organization_id = s.organization_id and c.enabled
      ), '[]'::jsonb)
    ) end
  from public.stores s where s.slug = p_store_slug limit 1
$$;
revoke all on function public.get_published_checkout_options(text) from public;
grant execute on function public.get_published_checkout_options(text) to anon, authenticated;
