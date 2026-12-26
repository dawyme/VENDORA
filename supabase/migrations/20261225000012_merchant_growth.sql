-- Growth and measurement: promotions, campaigns and privacy-safe store analytics.
-- Promotion totals are recalculated on the server before a payment session starts.

create table public.promotions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  store_id uuid not null,
  code text,
  name text not null check (char_length(trim(name)) between 1 and 120),
  automatic boolean not null default false,
  kind text not null check (kind in ('percentage', 'fixed')),
  value_bps integer check (value_bps is null or value_bps between 1 and 10000),
  amount_minor bigint check (amount_minor is null or amount_minor >= 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  starts_at timestamptz not null default now(),
  ends_at timestamptz not null,
  usage_limit integer check (usage_limit is null or usage_limit > 0),
  per_customer_limit integer check (per_customer_limit is null or per_customer_limit > 0),
  status text not null default 'draft' check (status in ('draft', 'active', 'paused', 'expired')),
  eligibility jsonb not null default '{}'::jsonb check (jsonb_typeof(eligibility) = 'object'),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id),
  unique (store_id, code),
  check ((automatic and code is null) or (not automatic and code is not null)),
  check ((kind = 'percentage' and value_bps is not null and amount_minor is null) or (kind = 'fixed' and amount_minor is not null and value_bps is null)),
  check (ends_at > starts_at),
  foreign key (store_id, organization_id) references public.stores(id, organization_id) on delete cascade
);
create index promotions_org_store_idx on public.promotions(organization_id, store_id, status, starts_at);
alter table public.promotions enable row level security;
create policy "organization members read promotions" on public.promotions for select to authenticated
  using (public.commerce_is_org_member(organization_id));
revoke all on public.promotions from public, anon, authenticated;
grant select on public.promotions to authenticated;

create table public.promotion_redemptions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  promotion_id uuid not null,
  order_id uuid not null,
  discount_minor bigint not null check (discount_minor >= 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  created_at timestamptz not null default now(),
  unique (promotion_id, order_id),
  unique (order_id),
  foreign key (promotion_id, organization_id) references public.promotions(id, organization_id) on delete restrict,
  foreign key (order_id, organization_id) references public.orders(id, organization_id) on delete cascade
);
create index promotion_redemptions_org_created_idx on public.promotion_redemptions(organization_id, created_at desc);
alter table public.promotion_redemptions enable row level security;
create policy "organization members read promotion redemptions" on public.promotion_redemptions for select to authenticated
  using (public.commerce_is_org_member(organization_id));
revoke all on public.promotion_redemptions from public, anon, authenticated;
grant select on public.promotion_redemptions to authenticated;
create trigger promotion_redemptions_immutable_update before update on public.promotion_redemptions
  for each row execute function public.prevent_immutable_row_update();
create trigger promotion_redemptions_immutable_delete before delete on public.promotion_redemptions
  for each row execute function public.prevent_immutable_row_update();

create function public.promotion_eligibility_is_valid(p_eligibility jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare k text; v jsonb;
begin
  if p_eligibility is null or jsonb_typeof(p_eligibility) <> 'object' then return false; end if;
  for k, v in select key, value from jsonb_each(p_eligibility) loop
    if k not in ('customer_countries', 'customer_email_domains', 'min_subtotal_minor', 'product_ids', 'first_order') then return false; end if;
    if k in ('customer_countries', 'customer_email_domains', 'product_ids') and jsonb_typeof(v) <> 'array' then return false; end if;
    if k = 'customer_countries' and exists (select 1 from jsonb_array_elements_text(v) c where c !~ '^[A-Z]{2}$') then return false; end if;
    if k = 'customer_email_domains' and exists (select 1 from jsonb_array_elements_text(v) d where d !~ '^[a-z0-9.-]+\.[a-z]{2,}$') then return false; end if;
    if k = 'min_subtotal_minor' and (jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric < 0) then return false; end if;
    if k = 'product_ids' and exists (select 1 from jsonb_array_elements_text(v) id where id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then return false; end if;
    if k = 'first_order' and jsonb_typeof(v) <> 'boolean' then return false; end if;
  end loop;
  return true;
end;
$$;
revoke all on function public.promotion_eligibility_is_valid(jsonb) from public, anon, authenticated;

create function public.save_promotion(
  p_promotion_id uuid, p_organization_id uuid, p_store_id uuid, p_code text, p_name text,
  p_automatic boolean, p_kind text, p_value_bps integer, p_amount_minor bigint, p_currency text,
  p_starts_at timestamptz, p_ends_at timestamptz, p_usage_limit integer, p_per_customer_limit integer,
  p_status text, p_eligibility jsonb
) returns uuid language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid(); saved_id uuid; clean_code text;
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  clean_code := upper(nullif(trim(coalesce(p_code, '')), ''));
  if char_length(trim(coalesce(p_name, ''))) not between 1 and 120
    or p_kind not in ('percentage', 'fixed') or p_status not in ('draft', 'active', 'paused', 'expired')
    or p_starts_at is null or p_ends_at is null or p_ends_at <= p_starts_at
    or upper(trim(coalesce(p_currency, ''))) !~ '^[A-Z]{3}$'
    or not public.promotion_eligibility_is_valid(coalesce(p_eligibility, '{}'::jsonb))
    or (coalesce(p_usage_limit, 1) <= 0) or (coalesce(p_per_customer_limit, 1) <= 0) then
    raise exception 'Invalid promotion configuration';
  end if;
  if coalesce(p_automatic, false) then
    if clean_code is not null then raise exception 'Automatic promotions do not use a code'; end if;
  else
    if clean_code !~ '^[A-Z0-9][A-Z0-9_-]{2,39}$' then raise exception 'Promotion code must be 3–40 letters, numbers, hyphens or underscores'; end if;
  end if;
  if p_kind = 'percentage' and (p_value_bps is null or p_value_bps not between 1 and 10000 or p_amount_minor is not null) then
    raise exception 'Percentage promotions require a value from 0.01%% to 100%%';
  end if;
  if p_kind = 'fixed' and (p_amount_minor is null or p_amount_minor < 0 or p_value_bps is not null) then
    raise exception 'Fixed promotions require a non-negative amount';
  end if;
  if not exists (select 1 from public.stores s where s.id = p_store_id and s.organization_id = p_organization_id) then
    raise exception 'Store not found in this organization';
  end if;
  if p_promotion_id is null then
    insert into public.promotions (organization_id, store_id, code, name, automatic, kind, value_bps, amount_minor, currency,
      starts_at, ends_at, usage_limit, per_customer_limit, status, eligibility, created_by, updated_by)
    values (p_organization_id, p_store_id, clean_code, trim(p_name), coalesce(p_automatic, false), p_kind, p_value_bps,
      p_amount_minor, upper(trim(p_currency)), p_starts_at, p_ends_at, p_usage_limit, p_per_customer_limit, p_status,
      coalesce(p_eligibility, '{}'::jsonb), caller, caller) returning id into saved_id;
  else
    update public.promotions set store_id = p_store_id, code = clean_code, name = trim(p_name), automatic = coalesce(p_automatic, false),
      kind = p_kind, value_bps = p_value_bps, amount_minor = p_amount_minor, currency = upper(trim(p_currency)),
      starts_at = p_starts_at, ends_at = p_ends_at, usage_limit = p_usage_limit, per_customer_limit = p_per_customer_limit,
      status = p_status, eligibility = coalesce(p_eligibility, '{}'::jsonb), updated_by = caller, updated_at = now()
    where id = p_promotion_id and organization_id = p_organization_id returning id into saved_id;
    if saved_id is null then raise exception 'Promotion not found'; end if;
    if exists (select 1 from public.promotion_redemptions r where r.promotion_id = p_promotion_id) then
      raise exception 'A promotion with redemptions cannot be edited; pause or expire it instead';
    end if;
  end if;
  return saved_id;
end;
$$;
revoke all on function public.save_promotion(uuid, uuid, uuid, text, text, boolean, text, integer, bigint, text, timestamptz, timestamptz, integer, integer, text, jsonb) from public, anon;
grant execute on function public.save_promotion(uuid, uuid, uuid, text, text, boolean, text, integer, bigint, text, timestamptz, timestamptz, integer, integer, text, jsonb) to authenticated;

create function public.set_promotion_status(p_promotion_id uuid, p_organization_id uuid, p_status text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if p_status not in ('draft', 'active', 'paused', 'expired') then raise exception 'Invalid promotion status'; end if;
  update public.promotions set status = p_status, updated_by = auth.uid(), updated_at = now()
  where id = p_promotion_id and organization_id = p_organization_id;
  if not found then raise exception 'Promotion not found'; end if;
end;
$$;
revoke all on function public.set_promotion_status(uuid, uuid, text) from public, anon;
grant execute on function public.set_promotion_status(uuid, uuid, text) to authenticated;

create function public.delete_promotion(p_promotion_id uuid, p_organization_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if exists (select 1 from public.promotion_redemptions where promotion_id = p_promotion_id) then
    raise exception 'Promotion history must be retained; pause or expire this promotion instead';
  end if;
  delete from public.promotions where id = p_promotion_id and organization_id = p_organization_id;
  if not found then raise exception 'Promotion not found'; end if;
end;
$$;
revoke all on function public.delete_promotion(uuid, uuid) from public, anon;
grant execute on function public.delete_promotion(uuid, uuid) to authenticated;

-- Redemption rows are append-only audit history. A live checkout reserves a
-- promotion slot even while its payment is pending; a verified paid redemption
-- remains counted. Expiry releases an unpaid reservation; cancellation releases
-- the checkout's reservation. The latest checkout is authoritative if a legacy
-- order has multiple sessions.
create function public.promotion_redemption_is_counted(p_order_id uuid)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare order_row public.orders%rowtype; checkout_row public.checkout_sessions%rowtype;
begin
  select * into order_row from public.orders where id = p_order_id;
  if not found or order_row.status = 'cancelled' then return false; end if;
  select * into checkout_row from public.checkout_sessions cs
  where cs.order_id = order_row.id and cs.organization_id = order_row.organization_id
  order by cs.created_at desc, cs.id desc limit 1;
  if checkout_row.id is not null and checkout_row.status = 'cancelled' then return false; end if;
  if order_row.payment_status in ('paid', 'partially_refunded', 'refunded') then return true; end if;
  return checkout_row.id is not null
    and checkout_row.status not in ('expired', 'cancelled')
    and checkout_row.expires_at > now();
end;
$$;
revoke all on function public.promotion_redemption_is_counted(uuid) from public, anon, authenticated, service_role;

-- Tenant-scoped dashboard projection. It exposes the same non-PII redemption
-- fields as the table policy plus whether each row counts toward usage.
create function public.merchant_list_promotion_redemptions(p_organization_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.commerce_assert_org_member(p_organization_id);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'promotion_id', r.promotion_id,
      'order_id', r.order_id,
      'discount_minor', r.discount_minor,
      'currency', r.currency,
      'created_at', r.created_at,
      'counted', public.promotion_redemption_is_counted(r.order_id)
    ) order by r.created_at desc)
    from (
      select r.* from public.promotion_redemptions r
      where r.organization_id = p_organization_id
      order by r.created_at desc limit 500
    ) r
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.merchant_list_promotion_redemptions(uuid) from public, anon;
grant execute on function public.merchant_list_promotion_redemptions(uuid) to authenticated;

-- Apply a manual code, or the best eligible automatic promotion when the code is empty.
-- The caller must hold the raw checkout token; no tenant ID or customer PII is accepted.
create function public.apply_promotion_to_checkout(p_public_token text, p_promotion_code text default '')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare cs public.checkout_sessions%rowtype; o public.orders%rowtype; pr public.promotions%rowtype;
  clean_code text := upper(trim(coalesce(p_promotion_code, ''))); discount bigint; new_total bigint;
  usage_count bigint; customer_count bigint; eligible boolean := true; email_domain text;
  existing_redemption public.promotion_redemptions%rowtype;
begin
  if char_length(coalesce(p_public_token, '')) <> 64 or p_public_token !~ '^[0-9a-f]+$' then raise exception 'Invalid checkout token'; end if;
  select * into cs from public.checkout_sessions where public_token_hash = public.commerce_token_hash(p_public_token) for update;
  if not found or cs.status <> 'created' or cs.expires_at <= now() then raise exception 'This checkout is no longer available for discounts'; end if;
  if exists (select 1 from public.payment_sessions ps where ps.checkout_session_id = cs.id) then
    raise exception 'A payment attempt has already started; discounts cannot be changed';
  end if;
  select * into o from public.orders where id = cs.order_id and organization_id = cs.organization_id for update;
  if not found or o.payment_status <> 'unpaid' then raise exception 'Only unpaid orders can be discounted'; end if;
  if o.status = 'cancelled' then raise exception 'Cancelled orders cannot be discounted'; end if;
  select * into existing_redemption from public.promotion_redemptions where order_id = o.id;
  if found then
    return jsonb_build_object('promotion_applied', true, 'promotion_id', existing_redemption.promotion_id,
      'discount_minor', existing_redemption.discount_minor, 'total_minor', o.total_minor, 'currency', o.currency, 'replayed', true);
  end if;

  if clean_code <> '' then
    select * into pr from public.promotions where organization_id = cs.organization_id and store_id = cs.store_id and code = clean_code for update;
    if not found then raise exception 'Promotion code is not valid for this store'; end if;
  else
    -- Automatic promotions are selected deterministically and locked like manual codes.
    select * into pr from public.promotions p where p.organization_id = cs.organization_id and p.store_id = cs.store_id
      and p.automatic and p.status = 'active' and p.starts_at <= now() and p.ends_at > now()
      order by p.created_at, p.id limit 1 for update;
    if not found then
      return jsonb_build_object('promotion_applied', false, 'discount_minor', o.discount_minor,
        'total_minor', o.total_minor, 'currency', o.currency);
    end if;
  end if;
  if pr.status <> 'active' or pr.starts_at > now() or pr.ends_at <= now() then raise exception 'This promotion is not currently active'; end if;
  if pr.currency <> o.currency then raise exception 'Promotion currency does not match the order'; end if;
  select count(*) into usage_count from public.promotion_redemptions r
  where r.promotion_id = pr.id and public.promotion_redemption_is_counted(r.order_id);
  if pr.usage_limit is not null and usage_count >= pr.usage_limit then raise exception 'This promotion has reached its usage limit'; end if;
  if pr.per_customer_limit is not null then
    select count(*) into customer_count from public.promotion_redemptions r
    where r.promotion_id = pr.id
      and public.promotion_redemption_is_counted(r.order_id)
      and lower(coalesce(
        (select s.email_snapshot from public.order_customer_snapshots s where s.order_id = r.order_id limit 1),
        (select c.buyer_email from public.checkout_sessions c
          where c.order_id = r.order_id order by c.created_at desc, c.id desc limit 1),
        ''
      )) = lower(cs.buyer_email);
    if customer_count >= pr.per_customer_limit then raise exception 'This promotion has reached its per-customer limit'; end if;
  end if;

  if pr.eligibility ? 'customer_countries' then
    eligible := coalesce(cs.customer_country, upper(cs.shipping_address_snapshot ->> 'country')) = any(
      array(select jsonb_array_elements_text(pr.eligibility -> 'customer_countries')));
  end if;
  email_domain := split_part(lower(cs.buyer_email), '@', 2);
  if pr.eligibility ? 'customer_email_domains' then
    eligible := eligible and (email_domain = any(array(select jsonb_array_elements_text(pr.eligibility -> 'customer_email_domains'))));
  end if;
  if pr.eligibility ? 'min_subtotal_minor' then
    eligible := eligible and o.subtotal_minor >= (pr.eligibility ->> 'min_subtotal_minor')::bigint;
  end if;
  if pr.eligibility ? 'product_ids' then
    eligible := eligible and exists (select 1 from public.order_items oi where oi.order_id = o.id
      and oi.product_id = any(array(select (value)::uuid from jsonb_array_elements_text(pr.eligibility -> 'product_ids'))));
  end if;
  if pr.eligibility ? 'first_order' and (pr.eligibility ->> 'first_order')::boolean then
    eligible := eligible and not exists (select 1 from public.checkout_sessions prior
      where prior.organization_id = cs.organization_id and lower(prior.buyer_email) = lower(cs.buyer_email)
        and prior.order_id <> o.id and prior.created_at < cs.created_at);
  end if;
  if not eligible then
    if clean_code <> '' then raise exception 'This promotion is not eligible for the checkout details'; end if;
    return jsonb_build_object('promotion_applied', false, 'discount_minor', o.discount_minor,
      'total_minor', o.total_minor, 'currency', o.currency);
  end if;

  if pr.kind = 'percentage' then
    discount := floor(o.subtotal_minor * pr.value_bps::numeric / 10000)::bigint;
  else
    discount := least(pr.amount_minor, o.subtotal_minor);
  end if;
  new_total := o.subtotal_minor + o.tax_minor + o.shipping_minor - discount;
  if new_total <= 0 then raise exception 'A promotion must leave a positive checkout total'; end if;
  update public.orders set discount_minor = discount, total_minor = new_total, updated_at = now() where id = o.id;
  update public.checkout_sessions set total_minor = new_total, updated_at = now() where id = cs.id;
  insert into public.promotion_redemptions (organization_id, promotion_id, order_id, discount_minor, currency)
  values (cs.organization_id, pr.id, o.id, discount, o.currency);
  insert into public.order_status_history (organization_id, order_id, from_status, to_status, note, actor_user_id)
  values (cs.organization_id, o.id, o.status, o.status, 'Promotion ' || coalesce(pr.code, pr.name) || ' applied', null);
  insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (cs.organization_id, null, 'checkout.promotion_applied', 'checkout', cs.id,
    jsonb_build_object('order_id', o.id, 'promotion_id', pr.id, 'discount_minor', discount, 'currency', o.currency));
  return jsonb_build_object('promotion_applied', true, 'promotion_id', pr.id, 'promotion_code', pr.code,
    'promotion_name', pr.name, 'discount_minor', discount, 'total_minor', new_total, 'currency', o.currency, 'replayed', false);
end;
$$;
revoke all on function public.apply_promotion_to_checkout(text, text) from public, anon, authenticated;
grant execute on function public.apply_promotion_to_checkout(text, text) to anon, authenticated;

-- Catalog/wallet-aware checkout wrapper with optional promotion support. The
-- original Phase 4 wrapper remains available for existing callers and tests.
create function public.create_checkout_session_with_promotion(
  p_store_slug text, p_items jsonb, p_buyer_email text, p_buyer_name text, p_shipping_address jsonb,
  p_shipping_method_code text, p_provider_code text, p_idempotency_key text, p_wallet_code text default null,
  p_flow_type text default null, p_customer_country text default null, p_promotion_code text default ''
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare result jsonb; applied jsonb; token text;
begin
  result := public.create_checkout_session_with_wallet(p_store_slug, p_items, p_buyer_email, p_buyer_name,
    p_shipping_address, p_shipping_method_code, p_provider_code, p_idempotency_key, p_wallet_code, p_flow_type, p_customer_country);
  token := result ->> 'checkout_token';
  if token is not null then
    applied := public.apply_promotion_to_checkout(token, coalesce(p_promotion_code, ''));
    result := result || applied;
  end if;
  return result;
end;
$$;
revoke all on function public.create_checkout_session_with_promotion(text, jsonb, text, text, jsonb, text, text, text, text, text, text, text) from public, authenticated;
grant execute on function public.create_checkout_session_with_promotion(text, jsonb, text, text, jsonb, text, text, text, text, text, text, text) to anon, authenticated;

create or replace function public.get_checkout_session(p_public_token text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare cs public.checkout_sessions%rowtype; store_row public.stores%rowtype; order_row public.orders%rowtype; redemption public.promotion_redemptions%rowtype;
begin
  if char_length(coalesce(p_public_token, '')) <> 64 or p_public_token !~ '^[0-9a-f]+$' then return null; end if;
  select * into cs from public.checkout_sessions where public_token_hash = public.commerce_token_hash(p_public_token);
  if not found then return null; end if;
  select * into store_row from public.stores where id = cs.store_id;
  select * into order_row from public.orders where id = cs.order_id;
  select * into redemption from public.promotion_redemptions where order_id = order_row.id;
  return jsonb_build_object(
    'store_name', store_row.name, 'store_slug', store_row.slug, 'order_number', order_row.order_number,
    'subtotal_minor', order_row.subtotal_minor, 'tax_minor', order_row.tax_minor, 'shipping_minor', order_row.shipping_minor,
    'discount_minor', order_row.discount_minor, 'total_minor', cs.total_minor, 'currency', cs.currency,
    'status', cs.status, 'payment_status', order_row.payment_status, 'provider_code', cs.provider_code,
    'wallet_code', cs.wallet_code, 'flow_type', cs.flow_type, 'connection_id', cs.connection_id,
    'customer_country', cs.customer_country, 'promotion_code', redemption.promotion_id,
    'expires_at', cs.expires_at, 'is_expired', cs.expires_at <= now(), 'created_at', cs.created_at
  );
end;
$$;
revoke all on function public.get_checkout_session(text) from public, anon, authenticated;
grant execute on function public.get_checkout_session(text) to anon, authenticated;

create table public.marketing_campaigns (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  store_id uuid not null,
  name text not null check (char_length(trim(name)) between 1 and 120),
  channel text not null check (channel in ('email', 'social', 'on_site', 'partner', 'other')),
  status text not null default 'draft' check (status in ('draft', 'scheduled', 'active', 'paused', 'completed')),
  starts_at timestamptz not null default now(), ends_at timestamptz not null,
  audience jsonb not null default '{}'::jsonb check (jsonb_typeof(audience) = 'object'),
  promotion_id uuid,
  notes text not null default '' check (char_length(notes) <= 1000),
  created_by uuid references auth.users(id) on delete set null, updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (id, organization_id),
  check (ends_at > starts_at),
  foreign key (store_id, organization_id) references public.stores(id, organization_id) on delete cascade,
  foreign key (promotion_id, organization_id) references public.promotions(id, organization_id) on delete set null
);
create index marketing_campaigns_org_idx on public.marketing_campaigns(organization_id, starts_at desc);
alter table public.marketing_campaigns enable row level security;
create policy "organization members read campaigns" on public.marketing_campaigns for select to authenticated
  using (public.commerce_is_org_member(organization_id));
revoke all on public.marketing_campaigns from public, anon, authenticated;
grant select on public.marketing_campaigns to authenticated;

create function public.save_marketing_campaign(
  p_campaign_id uuid, p_organization_id uuid, p_store_id uuid, p_name text, p_channel text, p_status text,
  p_starts_at timestamptz, p_ends_at timestamptz, p_audience jsonb, p_promotion_id uuid, p_notes text
) returns uuid language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid(); saved_id uuid;
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if char_length(trim(coalesce(p_name, ''))) not between 1 and 120 or p_channel not in ('email', 'social', 'on_site', 'partner', 'other')
    or p_status not in ('draft', 'scheduled', 'active', 'paused', 'completed') or p_starts_at is null or p_ends_at is null
    or p_ends_at <= p_starts_at or p_audience is null or jsonb_typeof(p_audience) <> 'object'
    or char_length(coalesce(p_notes, '')) > 1000 then raise exception 'Invalid campaign configuration'; end if;
  if not exists (select 1 from public.stores s where s.id = p_store_id and s.organization_id = p_organization_id) then raise exception 'Store not found'; end if;
  if p_promotion_id is not null and not exists (select 1 from public.promotions p where p.id = p_promotion_id and p.organization_id = p_organization_id and p.store_id = p_store_id) then
    raise exception 'Promotion must belong to the campaign store';
  end if;
  if p_status = 'active' and (p_starts_at > now() or p_ends_at <= now()) then raise exception 'Active campaigns must be within their schedule'; end if;
  if p_campaign_id is null then
    insert into public.marketing_campaigns (organization_id, store_id, name, channel, status, starts_at, ends_at, audience, promotion_id, notes, created_by, updated_by)
    values (p_organization_id, p_store_id, trim(p_name), p_channel, p_status, p_starts_at, p_ends_at, p_audience, p_promotion_id, coalesce(p_notes, ''), caller, caller)
    returning id into saved_id;
  else
    update public.marketing_campaigns set store_id = p_store_id, name = trim(p_name), channel = p_channel, status = p_status,
      starts_at = p_starts_at, ends_at = p_ends_at, audience = p_audience, promotion_id = p_promotion_id, notes = coalesce(p_notes, ''),
      updated_by = caller, updated_at = now() where id = p_campaign_id and organization_id = p_organization_id returning id into saved_id;
    if saved_id is null then raise exception 'Campaign not found'; end if;
  end if;
  return saved_id;
end;
$$;
revoke all on function public.save_marketing_campaign(uuid, uuid, uuid, text, text, text, timestamptz, timestamptz, jsonb, uuid, text) from public, anon;
grant execute on function public.save_marketing_campaign(uuid, uuid, uuid, text, text, text, timestamptz, timestamptz, jsonb, uuid, text) to authenticated;

create function public.set_marketing_campaign_status(p_campaign_id uuid, p_organization_id uuid, p_status text) returns void
language plpgsql security definer set search_path = '' as $$
declare c public.marketing_campaigns%rowtype;
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if p_status not in ('draft', 'scheduled', 'active', 'paused', 'completed') then raise exception 'Invalid campaign status'; end if;
  select * into c from public.marketing_campaigns where id = p_campaign_id and organization_id = p_organization_id for update;
  if not found then raise exception 'Campaign not found'; end if;
  if p_status = 'active' and (c.starts_at > now() or c.ends_at <= now()) then raise exception 'Campaign is outside its active schedule'; end if;
  update public.marketing_campaigns set status = p_status, updated_by = auth.uid(), updated_at = now() where id = c.id;
end;
$$;
revoke all on function public.set_marketing_campaign_status(uuid, uuid, text) from public, anon;
grant execute on function public.set_marketing_campaign_status(uuid, uuid, text) to authenticated;

create function public.delete_marketing_campaign(p_campaign_id uuid, p_organization_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  delete from public.marketing_campaigns where id = p_campaign_id and organization_id = p_organization_id;
  if not found then raise exception 'Campaign not found'; end if;
end;
$$;
revoke all on function public.delete_marketing_campaign(uuid, uuid) from public, anon;
grant execute on function public.delete_marketing_campaign(uuid, uuid) to authenticated;

-- Analytics events contain no email, name, address or raw session identifier.
create table public.store_analytics_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  store_id uuid not null,
  event_type text not null check (event_type in ('page_view', 'product_view', 'checkout_started', 'order_completed')),
  session_hash text not null check (session_hash ~ '^[0-9a-f]{64}$'),
  product_slug text,
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  occurred_at timestamptz not null default now(),
  foreign key (store_id, organization_id) references public.stores(id, organization_id) on delete cascade
);
create index store_analytics_events_org_idx on public.store_analytics_events(organization_id, occurred_at desc);
create index store_analytics_events_store_idx on public.store_analytics_events(store_id, event_type, occurred_at);
alter table public.store_analytics_events enable row level security;
revoke all on public.store_analytics_events from public, anon, authenticated;

create function public.record_store_analytics_event(
  p_store_slug text, p_event_type text, p_session_id text, p_product_slug text default null
) returns boolean language plpgsql security definer set search_path = '' as $$
declare s public.stores%rowtype; recent_count integer; clean_product text := nullif(trim(coalesce(p_product_slug, '')), '');
begin
  -- Checkout and paid-order events are server-only, derived from real database
  -- transitions. Browsers may record only observable catalog navigation.
  if p_event_type not in ('page_view', 'product_view') then raise exception 'This analytics event requires a verified server workflow'; end if;
  if char_length(coalesce(p_session_id, '')) not between 8 and 128 or p_session_id ~ '[^a-zA-Z0-9_-]' then raise exception 'Invalid analytics session'; end if;
  select * into s from public.stores where slug = p_store_slug and status = 'published'
    and not exists (select 1 from public.organization_controls c where c.organization_id = s.organization_id and c.status = 'suspended');
  if not found then return false; end if;
  if clean_product is not null then
    if clean_product !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' or not exists (select 1 from public.merchant_products p
      where p.store_id = s.id and p.organization_id = s.organization_id and p.slug = clean_product and p.status = 'published') then
      clean_product := null;
    end if;
  end if;
  -- A small per-session/event guard prevents a browser from flooding the ledger.
  select count(*) into recent_count from public.store_analytics_events e
  where e.store_id = s.id and e.event_type = p_event_type
    and e.session_hash = public.commerce_token_hash(s.slug || ':' || p_session_id) and e.occurred_at > now() - interval '5 minutes';
  if recent_count >= 20 then return false; end if;
  insert into public.store_analytics_events (organization_id, store_id, event_type, session_hash, product_slug, metadata)
  values (s.organization_id, s.id, p_event_type, public.commerce_token_hash(s.slug || ':' || p_session_id), clean_product,
    case when clean_product is null then '{}'::jsonb else jsonb_build_object('product_slug', clean_product) end);
  return true;
end;
$$;
revoke all on function public.record_store_analytics_event(text, text, text, text) from public, anon, authenticated;
grant execute on function public.record_store_analytics_event(text, text, text, text) to anon, authenticated;

create function public.merchant_list_analytics_events(p_organization_id uuid, p_from timestamptz, p_to timestamptz) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.commerce_assert_org_member(p_organization_id);
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id', e.id, 'store_id', e.store_id, 'event_type', e.event_type,
    'product_slug', e.product_slug, 'occurred_at', e.occurred_at
  ) order by e.occurred_at desc) from public.store_analytics_events e
    where e.organization_id = p_organization_id and e.occurred_at >= p_from and e.occurred_at <= p_to), '[]'::jsonb);
end;
$$;
revoke all on function public.merchant_list_analytics_events(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.merchant_list_analytics_events(uuid, timestamptz, timestamptz) to authenticated;
