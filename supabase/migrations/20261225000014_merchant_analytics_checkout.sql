-- Checkout promotion projection and privacy-safe order-completion analytics.
-- This migration is additive to the merchant dashboard schema; it does not alter
-- provider credentials, payment ledger rows, or existing order/payment behavior.

create or replace function public.get_checkout_session(p_public_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  cs public.checkout_sessions%rowtype;
  store_row public.stores%rowtype;
  order_row public.orders%rowtype;
  promotion_code text;
  promotion_name text;
begin
  if char_length(coalesce(p_public_token, '')) <> 64 or p_public_token !~ '^[0-9a-f]+$' then return null; end if;
  select * into cs from public.checkout_sessions where public_token_hash = public.commerce_token_hash(p_public_token);
  if not found then return null; end if;
  select * into store_row from public.stores where id = cs.store_id and organization_id = cs.organization_id;
  select * into order_row from public.orders where id = cs.order_id and organization_id = cs.organization_id;
  if not found then return null; end if;
  select p.code, p.name into promotion_code, promotion_name
    from public.promotion_redemptions r join public.promotions p
      on p.id = r.promotion_id and p.organization_id = r.organization_id
    where r.order_id = order_row.id and r.organization_id = order_row.organization_id;
  return jsonb_build_object(
    'store_name', store_row.name, 'store_slug', store_row.slug,
    'order_number', order_row.order_number, 'total_minor', order_row.total_minor,
    'subtotal_minor', order_row.subtotal_minor, 'tax_minor', order_row.tax_minor,
    'shipping_minor', order_row.shipping_minor, 'discount_minor', order_row.discount_minor,
    'currency', order_row.currency, 'status', cs.status, 'payment_status', order_row.payment_status,
    'provider_code', cs.provider_code, 'wallet_code', cs.wallet_code, 'flow_type', cs.flow_type,
    'connection_id', cs.connection_id, 'customer_country', cs.customer_country,
    'promotion_code', promotion_code, 'promotion_name', promotion_name,
    'expires_at', cs.expires_at, 'is_expired', cs.expires_at <= now(), 'created_at', cs.created_at
  );
end;
$$;
revoke all on function public.get_checkout_session(text) from public, anon, authenticated;
grant execute on function public.get_checkout_session(text) to anon, authenticated;

-- Record checkout starts only when a real checkout session is inserted. The
-- deterministic hash contains no raw checkout token or customer identifier.
create function public.record_checkout_started_analytics() returns trigger
language plpgsql security definer set search_path = '' as $$
declare store_slug text; event_hash text;
begin
  select s.slug into store_slug from public.stores s
  where s.id = new.store_id and s.organization_id = new.organization_id
    and s.status = 'published'
    and not exists (select 1 from public.organization_controls c where c.organization_id = s.organization_id and c.status = 'suspended');
  if store_slug is null then return new; end if;
  event_hash := public.commerce_token_hash('checkout:' || new.id::text);
  if not exists (select 1 from public.store_analytics_events e
    where e.organization_id = new.organization_id and e.store_id = new.store_id
      and e.event_type = 'checkout_started' and e.session_hash = event_hash) then
    insert into public.store_analytics_events (organization_id, store_id, event_type, session_hash, metadata)
    values (new.organization_id, new.store_id, 'checkout_started', event_hash, '{}'::jsonb);
  end if;
  return new;
end;
$$;
revoke all on function public.record_checkout_started_analytics() from public, anon, authenticated;
create trigger checkout_sessions_analytics_started_insert after insert on public.checkout_sessions
  for each row execute function public.record_checkout_started_analytics();

-- Record a completion only when a real order becomes paid. The deterministic
-- session hash prevents duplicate events if a provider retries a notification.
create function public.record_order_completed_analytics() returns trigger
language plpgsql security definer set search_path = '' as $$
declare store_slug text; event_hash text; completed boolean := false;
begin
  if tg_op = 'INSERT' then
    completed := new.payment_status = 'paid';
  else
    completed := new.payment_status = 'paid' and old.payment_status is distinct from new.payment_status;
  end if;
  if not completed then return new; end if;
  select slug into store_slug from public.stores where id = new.store_id and organization_id = new.organization_id;
  if store_slug is null then return new; end if;
  event_hash := public.commerce_token_hash('order:' || new.id::text);
  if not exists (select 1 from public.store_analytics_events e
    where e.organization_id = new.organization_id and e.store_id = new.store_id
      and e.event_type = 'order_completed' and e.session_hash = event_hash) then
    insert into public.store_analytics_events (organization_id, store_id, event_type, session_hash, metadata)
    values (new.organization_id, new.store_id, 'order_completed', event_hash,
      jsonb_build_object('order_id', new.id));
  end if;
  return new;
end;
$$;
revoke all on function public.record_order_completed_analytics() from public, anon, authenticated;
create trigger orders_analytics_completed_insert after insert on public.orders
  for each row execute function public.record_order_completed_analytics();
create trigger orders_analytics_completed_update after update of payment_status on public.orders
  for each row execute function public.record_order_completed_analytics();

-- Curated collection products reuse the public catalog projection. Product UUIDs
-- remain private; only the same slug/name/price/image/variant shape is returned.
create function public.get_published_collection_products(p_store_slug text, p_collection_slug text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare ids jsonb; slugs jsonb;
begin
  ids := public.get_published_collection_product_ids(p_store_slug, p_collection_slug);
  select coalesce(jsonb_agg(p.slug order by array_position(array(select jsonb_array_elements_text(ids)), p.id::text)), '[]'::jsonb) into slugs
    from public.merchant_products p join public.stores s on s.id = p.store_id and s.organization_id = p.organization_id
    where s.slug = p_store_slug and s.status = 'published' and p.status = 'published'
      and p.id::text = any(array(select jsonb_array_elements_text(ids)));
  return coalesce((select jsonb_agg(catalog.value order by array_position(array(select jsonb_array_elements_text(slugs)), catalog.value ->> 'slug'))
    from jsonb_array_elements(public.get_published_store_products(p_store_slug)) as catalog(value)
    where catalog.value ->> 'slug' = any(array(select jsonb_array_elements_text(slugs)))), '[]'::jsonb);
end;
$$;
revoke all on function public.get_published_collection_products(text, text) from public, anon, authenticated;
grant execute on function public.get_published_collection_products(text, text) to anon, authenticated;
