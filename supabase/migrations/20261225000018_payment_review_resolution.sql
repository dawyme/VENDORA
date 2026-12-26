-- Owner/admin payment-review resolution and platform unmatched-payment oversight.
-- Migrations through 17 are already applied to VENDORA-DEV and are not changed.

-- A manual acceptance is allowed only inside the flag-bound RPC below. The
-- webhook path remains valid, and no browser-supplied paid state is accepted.
create or replace function public.orders_phase4_payment_guard()
returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.payment_provider = 'not_configured' then new.payment_provider := 'none'; end if;
    if new.payment_status <> 'unpaid' or new.payment_verified_at is not null then
      raise exception using errcode = '42501',
        message = 'New orders must start unpaid; only verified provider confirmation can mark an order paid';
    end if;
    return new;
  end if;

  if new.payment_status = 'paid' and old.payment_status <> 'paid' then
    if not (
      (
        coalesce(current_setting('vendora.payment_webhook_verified', true), '') = 'on'
        and coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role'
        and new.payment_verified_at is not null
        and new.payment_provider not in ('none', 'not_configured')
      )
      or
      (
        coalesce(current_setting('vendora.payment_review_acceptance', true), '') ~
          '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and auth.uid() is not null
        and public.commerce_is_org_manager(new.organization_id)
        and new.payment_verified_at is not null
        and new.payment_provider not in ('none', 'not_configured')
        and exists (
          select 1 from public.payment_review_flags f
          where f.id::text = current_setting('vendora.payment_review_acceptance', true)
            and f.order_id = new.id
            and f.organization_id = new.organization_id
            and f.payment_transaction_id is not null
            and f.status = 'pending'
            and exists (
              select 1 from public.payment_transactions t
              where t.id = f.payment_transaction_id
                and t.organization_id = f.organization_id
                and t.order_id = f.order_id
                and t.transaction_type = 'payment'
                and t.status = 'succeeded'
            )
        )
      )
    ) then
      raise exception using errcode = '42501',
        message = 'A verified payment-provider webhook or an authorized payment review acceptance is required to mark an order paid';
    end if;
  end if;

  if new.status = 'cancelled' and old.status <> 'cancelled' then
    if exists (
      select 1 from public.fulfilments f
      where f.order_id = new.id and f.status in ('shipped', 'in_transit', 'delivered')
    ) then
      raise exception 'Shipped orders cannot be cancelled; resolve the shipment first';
    end if;
    if old.payment_status in ('paid', 'partially_refunded')
      and not public.commerce_order_refund_covers_payment(new.id) then
      raise exception 'Refund the captured payment before cancelling this order';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.orders_phase4_payment_guard() from public, anon, authenticated;

-- Accept a captured late payment only after verifying or creating the stock
-- reservation for every tracked order line. The flag row lock makes retries and
-- concurrent accept requests safe; insufficient stock rolls back everything.
create function public.accept_payment_review_flag(
  p_review_flag_id uuid,
  p_note text default ''
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  flag_row public.payment_review_flags%rowtype;
  order_row public.orders%rowtype;
  transaction_row public.payment_transactions%rowtype;
  item_row record;
  variant_stock integer;
  reserved_quantity integer;
  captured_amount bigint;
  tracked_any boolean := false;
  clean_note text := trim(coalesce(p_note, ''));
  review_resolution_note text;
begin
  if char_length(clean_note) > 300 then
    raise exception 'Resolution note must be 300 characters or fewer';
  end if;

  select * into flag_row from public.payment_review_flags
  where id = p_review_flag_id for update;
  if not found then raise exception 'Payment review flag not found'; end if;
  if flag_row.organization_id is null then
    raise exception 'Unmatched payments require platform review';
  end if;
  perform public.commerce_assert_org_manager(flag_row.organization_id);

  if flag_row.status = 'resolved' and flag_row.details->>'resolution_action' = 'accept' then
    return jsonb_build_object(
      'review_flag_id', flag_row.id, 'order_id', flag_row.order_id,
      'status', 'resolved', 'payment_status', (
        select o.payment_status from public.orders o where o.id = flag_row.order_id
      ), 'replayed', true
    );
  end if;
  if flag_row.status <> 'pending' then
    raise exception 'Payment review flag is not pending';
  end if;
  if flag_row.order_id is null or flag_row.payment_session_id is null
    or flag_row.payment_transaction_id is null then
    raise exception 'This review has no captured payment linked; provider review is required';
  end if;

  select * into transaction_row from public.payment_transactions
  where id = flag_row.payment_transaction_id
    and organization_id = flag_row.organization_id
    and order_id = flag_row.order_id
    and payment_session_id = flag_row.payment_session_id;
  if not found or transaction_row.transaction_type <> 'payment'
    or transaction_row.status <> 'succeeded' then
    raise exception 'A succeeded payment ledger row is required for acceptance';
  end if;

  select * into order_row from public.orders
  where id = flag_row.order_id and organization_id = flag_row.organization_id
  for update;
  if not found then raise exception 'Order not found in this organization'; end if;
  if order_row.status in ('cancelled', 'fulfilled') then
    raise exception 'Cancelled or fulfilled orders cannot be accepted from payment review';
  end if;
  if order_row.payment_status in ('paid', 'partially_refunded', 'refunded') then
    raise exception 'Order payment has already been resolved';
  end if;
  if transaction_row.currency <> order_row.currency then
    raise exception 'The flagged payment currency does not match the order';
  end if;
  if flag_row.amount_minor is not null and flag_row.amount_minor <> transaction_row.amount_minor then
    raise exception 'The review amount does not match the captured payment';
  end if;
  select coalesce(sum(t.amount_minor), 0) into captured_amount
  from public.payment_transactions t
  where t.order_id = order_row.id
    and t.organization_id = order_row.organization_id
    and t.transaction_type = 'payment'
    and t.status = 'succeeded'
    and t.currency = order_row.currency;
  if captured_amount < order_row.total_minor then
    raise exception 'Captured payments do not cover the order total';
  end if;
  if exists (
    select 1 from public.fulfilments f
    where f.order_id = order_row.id and f.status <> 'cancelled'
  ) then
    raise exception 'An order with a shipment cannot be accepted from payment review';
  end if;

  -- Lock variants in deterministic order and aggregate duplicate lines. An
  -- existing order reservation is reused; otherwise stock is reserved now.
  for item_row in
    select oi.variant_id, sum(oi.quantity)::integer as quantity,
      bool_or(coalesce(p.track_inventory, true)) as track_inventory
    from public.order_items oi
    left join public.merchant_products p
      on p.id = oi.product_id and p.organization_id = oi.organization_id
    where oi.order_id = order_row.id and oi.organization_id = order_row.organization_id
      and oi.variant_id is not null
    group by oi.variant_id
    order by oi.variant_id
  loop
    if not item_row.track_inventory then continue; end if;
    tracked_any := true;

    select v.stock_quantity into variant_stock from public.product_variants v
    where v.id = item_row.variant_id and v.organization_id = order_row.organization_id
    for update;
    if not found then
      raise exception 'Order item variant is unavailable in this organization';
    end if;

    select coalesce(sum(-mv.delta), 0)::integer into reserved_quantity
    from public.inventory_movements mv
    where mv.organization_id = order_row.organization_id
      and mv.variant_id = item_row.variant_id
      and mv.reason = 'order_reserved'
      and mv.reference_type = 'order'
      and mv.reference_id = order_row.id;

    if reserved_quantity <> 0 then
      if reserved_quantity <> item_row.quantity then
        raise exception 'Inventory reservation does not match the order quantity for variant %', item_row.variant_id;
      end if;
    else
      if variant_stock < item_row.quantity then
        raise exception 'Insufficient stock for order %: variant % requires % units',
          order_row.order_number, item_row.variant_id, item_row.quantity;
      end if;
      perform public.commerce_apply_inventory_delta(
        order_row.organization_id, item_row.variant_id, -item_row.quantity,
        'order_reserved', 'order', order_row.id,
        order_row.id::text || ':reserve:' || item_row.variant_id::text,
        'Reserved when accepting payment review ' || order_row.order_number,
        caller
      );
    end if;
  end loop;

  review_resolution_note := case when clean_note = '' then
    'Payment review accepted; stock verified' else clean_note end;

  -- The guard requires this exact pending flag and order, not a generic
  -- service-role or webhook assertion.
  perform set_config('vendora.payment_review_acceptance', flag_row.id::text, true);
  update public.orders
  set status = 'confirmed',
      payment_status = 'paid',
      payment_provider = transaction_row.provider_code,
      payment_verified_at = coalesce(order_row.payment_verified_at, now()),
      confirmed_at = coalesce(order_row.confirmed_at, now()),
      inventory_reserved = case when tracked_any then true else order_row.inventory_reserved end,
      updated_at = now()
  where id = order_row.id and organization_id = order_row.organization_id;
  perform set_config('vendora.payment_review_acceptance', '', true);

  insert into public.order_status_history (
    organization_id, order_id, from_status, to_status, note, actor_user_id
  ) values (
    order_row.organization_id, order_row.id, order_row.status, 'confirmed',
    review_resolution_note, caller
  );
  insert into public.commerce_audit_logs (
    organization_id, actor_user_id, action, entity_type, entity_id, metadata
  ) values (
    order_row.organization_id, caller, 'payment.review_accepted', 'payment', order_row.id,
    jsonb_build_object(
      'review_flag_id', flag_row.id, 'payment_transaction_id', transaction_row.id,
      'stock_checked', true,
      'inventory_reserved', case when tracked_any then true else order_row.inventory_reserved end
    )
  );
  update public.payment_review_flags
  set status = 'resolved', resolution_note = review_resolution_note,
      resolved_at = now(), resolved_by = caller,
      details = (details - 'refund_id' - 'refund_idempotency_key' - 'refund_result'
        - 'refund_reason' - 'refund_confirmed' - 'refund_transaction_id' - 'refund_reopened')
        || jsonb_build_object(
          'resolution_action', 'accept', 'stock_checked', true,
          'inventory_reserved', case when tracked_any then true else order_row.inventory_reserved end
        )
  where id = flag_row.id;

  return jsonb_build_object(
    'review_flag_id', flag_row.id, 'order_id', order_row.id,
    'status', 'resolved', 'order_status', 'confirmed', 'payment_status', 'paid',
    'inventory_reserved', case when tracked_any then true else order_row.inventory_reserved end,
    'replayed', false
  );
end;
$$;
revoke all on function public.accept_payment_review_flag(uuid, text) from public, anon;
grant execute on function public.accept_payment_review_flag(uuid, text) to authenticated;

-- Start a refund for the captured payment linked to a review flag. The existing
-- create_refund RPC remains the authority for balances and provider context.
-- A pending refund keeps the review open; a signed provider webhook resolves it.
create function public.refund_payment_review_flag(
  p_review_flag_id uuid,
  p_amount_minor bigint default null,
  p_reason text default '',
  p_idempotency_key text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  flag_row public.payment_review_flags%rowtype;
  transaction_row public.payment_transactions%rowtype;
  session_row public.payment_sessions%rowtype;
  order_row public.orders%rowtype;
  refund_row public.refunds%rowtype;
  previous_refund public.refunds%rowtype;
  clean_reason text := trim(coalesce(p_reason, ''));
  clean_key text;
  previous_key text;
  refund_amount bigint;
  refund_result jsonb;
begin
  if char_length(clean_reason) > 500 then
    raise exception 'Refund reason must be 500 characters or fewer';
  end if;

  select * into flag_row from public.payment_review_flags
  where id = p_review_flag_id for update;
  if not found then raise exception 'Payment review flag not found'; end if;
  if flag_row.organization_id is null then
    raise exception 'Unmatched payments require platform review';
  end if;
  perform public.commerce_assert_org_manager(flag_row.organization_id);

  previous_key := flag_row.details->>'refund_idempotency_key';
  clean_key := coalesce(
    nullif(trim(p_idempotency_key), ''),
    'review-refund-' || replace(gen_random_uuid()::text, '-', '')
  );
  if char_length(clean_key) not between 8 and 160 then
    raise exception 'A refund idempotency key between 8 and 160 characters is required';
  end if;

  -- A repeated request returns the original refund result. It never creates a
  -- second pending refund or resubmits money movement. A new attempt after a
  -- failure or partial refund needs a fresh idempotency key.
  if previous_key is not null and p_idempotency_key is not null
    and clean_key = previous_key
    and flag_row.details->>'resolution_action' = 'refund' then
    select * into previous_refund from public.refunds
    where id = public.commerce_safe_uuid(flag_row.details->>'refund_id')
      and organization_id = flag_row.organization_id
      and order_id = flag_row.order_id;
    if not found then raise exception 'The refund linked to this review could not be found'; end if;
    if p_amount_minor is not null and p_amount_minor <> previous_refund.amount_minor then
      raise exception 'The refund amount does not match the original request';
    end if;
    if clean_reason <> '' and clean_reason <> previous_refund.reason then
      raise exception 'The refund reason does not match the original request';
    end if;
    return coalesce(flag_row.details->'refund_result', '{}'::jsonb) || jsonb_build_object(
      'refund_id', previous_refund.id, 'status', previous_refund.status,
      'amount_minor', previous_refund.amount_minor, 'currency', previous_refund.currency,
      'provider_code', previous_refund.provider_code,
      'review_flag_id', flag_row.id, 'review_status', flag_row.status, 'replayed', true
    );
  end if;

  if flag_row.status = 'resolved' and flag_row.details->>'resolution_action' = 'refund' then
    raise exception 'A different refund idempotency key was already used for this resolved review';
  end if;
  if flag_row.status = 'refund_requested' then
    if flag_row.details->>'resolution_action' <> 'refund' then
      raise exception 'An active refund already exists for this review';
    end if;
    raise exception 'A refund is already pending for this review';
  end if;
  if flag_row.status not in ('pending', 'reviewed') then
    raise exception 'Payment review flag is not open for refund';
  end if;
  if flag_row.order_id is null or flag_row.payment_session_id is null
    or flag_row.payment_transaction_id is null then
    raise exception 'This review has no captured payment linked; provider review is required';
  end if;

  select * into transaction_row from public.payment_transactions
  where id = flag_row.payment_transaction_id
    and organization_id = flag_row.organization_id
    and order_id = flag_row.order_id
    and payment_session_id = flag_row.payment_session_id;
  if not found or transaction_row.transaction_type <> 'payment'
    or transaction_row.status <> 'succeeded' then
    raise exception 'A succeeded payment ledger row is required for refund';
  end if;
  select * into session_row from public.payment_sessions
  where id = flag_row.payment_session_id
    and organization_id = flag_row.organization_id
    and order_id = flag_row.order_id
    and status = 'succeeded';
  if not found then raise exception 'The flagged payment session is not verified'; end if;
  select * into order_row from public.orders
  where id = flag_row.order_id and organization_id = flag_row.organization_id
  for update;
  if not found then raise exception 'Order not found in this organization'; end if;
  if order_row.status = 'cancelled' then
    raise exception 'Cancelled orders cannot be refunded from payment review';
  end if;
  if transaction_row.currency <> order_row.currency
    or (flag_row.amount_minor is not null and flag_row.amount_minor <> transaction_row.amount_minor) then
    raise exception 'The review payment does not match the order currency or amount';
  end if;

  refund_amount := coalesce(p_amount_minor, transaction_row.amount_minor);
  if refund_amount <= 0 or refund_amount > transaction_row.amount_minor then
    raise exception 'Refund amount must be positive and no greater than the flagged payment';
  end if;
  if clean_reason = '' then clean_reason := 'Payment review refund'; end if;

  refund_result := public.create_refund(
    flag_row.organization_id, flag_row.order_id, refund_amount, clean_reason, clean_key
  );
  select * into refund_row from public.refunds
  where id = public.commerce_safe_uuid(refund_result->>'refund_id')
    and organization_id = flag_row.organization_id
    and order_id = flag_row.order_id;
  if not found then raise exception 'Refund could not be loaded after creation'; end if;
  if refund_row.amount_minor <> refund_amount or refund_row.status not in ('pending', 'succeeded') then
    raise exception 'The idempotency key belongs to a different or already finished refund';
  end if;
  refund_result := refund_result || jsonb_build_object(
    'provider_code', coalesce(refund_result->>'provider_code', refund_row.provider_code),
    'provider_payment_intent_id', coalesce(
      refund_result->>'provider_payment_intent_id', session_row.provider_payment_intent_id
    ),
    'connection_id', refund_row.connection_id,
    'wallet_code', refund_row.wallet_code,
    'review_flag_id', flag_row.id
  );
  -- create_refund chooses the latest successful session for an order. Refuse a
  -- mismatch rather than refunding a different provider payment session.
  if refund_result->>'provider_code' is distinct from session_row.provider_code
    or (session_row.provider_payment_intent_id is not null
      and refund_result->>'provider_payment_intent_id' is distinct from session_row.provider_payment_intent_id) then
    raise exception 'The flagged payment session is not the refundable provider session';
  end if;
  if refund_row.status = 'succeeded' then
    -- Normally the ledger trigger has already reconciled this state. Return a
    -- safe replay rather than creating another refund if a retry arrives first.
    return refund_result || jsonb_build_object(
      'review_status', flag_row.status,
      'replayed', coalesce((refund_result->>'replayed')::boolean, false)
    );
  end if;

  update public.payment_review_flags
  set status = 'refund_requested', resolution_note = clean_reason,
      resolved_at = null, resolved_by = null,
      details = (details - 'refund_confirmed' - 'refund_transaction_id' - 'refund_reopened') || jsonb_build_object(
        'resolution_action', 'refund', 'refund_id', refund_row.id,
        'refund_idempotency_key', clean_key, 'refund_reason', clean_reason,
        'refund_result', refund_result
      )
  where id = flag_row.id;

  return refund_result || jsonb_build_object(
    'review_status', 'refund_requested',
    'replayed', coalesce((refund_result->>'replayed')::boolean, false)
  );
end;
$$;
revoke all on function public.refund_payment_review_flag(uuid, bigint, text, text) from public, anon;
grant execute on function public.refund_payment_review_flag(uuid, bigint, text, text) to authenticated;

-- A succeeded refund can resolve a late-payment review. The ledger row is the
-- source of truth for coverage; refunds alone never prove provider success.
create function public.payment_review_refund_succeeded()
returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  paid_amount bigint;
  refunded_amount bigint;
  refund_row public.refunds%rowtype;
begin
  if new.transaction_type <> 'refund' or new.status <> 'succeeded' then
    return new;
  end if;
  if new.refund_id is null then return new; end if;
  select * into refund_row from public.refunds where id = new.refund_id;
  if not found or refund_row.status <> 'succeeded' then return new; end if;

  select coalesce(sum(amount_minor), 0) into paid_amount
  from public.payment_transactions
  where order_id = new.order_id and transaction_type = 'payment' and status = 'succeeded';
  select coalesce(sum(amount_minor), 0) into refunded_amount
  from public.payment_transactions
  where order_id = new.order_id and transaction_type = 'refund' and status = 'succeeded';

  if paid_amount > 0 and refunded_amount > 0 then
    update public.orders
    set payment_status = case when refunded_amount >= paid_amount then 'refunded' else 'partially_refunded' end,
        payment_verified_at = coalesce(payment_verified_at, now()),
        updated_at = now()
    where id = new.order_id
      and payment_status in ('pending_verification', 'paid', 'partially_refunded');
  end if;

  if paid_amount > 0 and refunded_amount >= paid_amount then
    -- This is idempotent with the provider webhook's existing restoration call.
    perform public.commerce_restore_reserved_inventory(new.order_id, new.refund_id);
    update public.payment_review_flags f
    set status = 'resolved',
        resolution_note = coalesce(nullif(f.resolution_note, ''), 'Refund confirmed; payment review resolved'),
        resolved_at = now(), resolved_by = coalesce(f.resolved_by, new.actor_user_id),
        details = f.details || jsonb_build_object(
          'refund_confirmed', true, 'refund_transaction_id', new.id
        )
    where f.order_id = new.order_id
      and f.status in ('pending', 'reviewed', 'refund_requested')
      and (f.status in ('reviewed', 'refund_requested') or f.payment_transaction_id is not null);
  elsif exists (
    select 1 from public.payment_review_flags f
    where f.order_id = new.order_id and f.status = 'refund_requested'
      and f.details->>'refund_id' = new.refund_id::text
  ) then
    -- A partial refund is real, but the payment review remains open for the
    -- owner/admin to request the remaining refund or review the order again.
    update public.payment_review_flags
    set status = 'reviewed',
        resolution_note = 'Partial refund confirmed; payment review remains open',
        resolved_at = null, resolved_by = null,
        details = details || jsonb_build_object(
          'refund_confirmed', true, 'refund_transaction_id', new.id
        )
    where order_id = new.order_id and status = 'refund_requested'
      and details->>'refund_id' = new.refund_id::text;
  end if;
  return new;
end;
$$;
revoke all on function public.payment_review_refund_succeeded() from public, anon, authenticated;
grant execute on function public.payment_review_refund_succeeded() to service_role;
drop trigger if exists payment_review_refund_succeeded_trigger on public.payment_transactions;
create trigger payment_review_refund_succeeded_trigger
after insert on public.payment_transactions
for each row execute function public.payment_review_refund_succeeded();

-- If a provider refund fails or is cancelled, reopen only the flag belonging to
-- that refund so the owner/admin can retry without duplicating money movement.
create function public.payment_review_refund_reopened()
returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.status = 'pending' and new.status in ('failed', 'cancelled') then
    update public.payment_review_flags
    set status = 'pending', resolved_at = null, resolved_by = null,
        resolution_note = 'Refund ' || new.status || '; payment review reopened',
        details = (details - 'refund_confirmed' - 'refund_transaction_id')
          || jsonb_build_object('refund_reopened', true)
    where order_id = new.order_id
      and status = 'refund_requested'
      and details->>'refund_id' = new.id::text;
  end if;
  return new;
end;
$$;
revoke all on function public.payment_review_refund_reopened() from public, anon, authenticated;
grant execute on function public.payment_review_refund_reopened() to service_role;
drop trigger if exists payment_review_refund_reopened_trigger on public.refunds;
create trigger payment_review_refund_reopened_trigger
after update of status on public.refunds
for each row execute function public.payment_review_refund_reopened();

-- Platform-only, non-PII operational view for verified successes that could not
-- be matched to a tenant payment session.
create index payment_review_flags_unmatched_idx
  on public.payment_review_flags(created_at desc) where organization_id is null;
create function public.platform_list_unmatched_payments(p_limit integer default 50)
returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  max_rows integer := least(greatest(coalesce(p_limit, 50), 1), 200);
begin
  perform public.platform_require_admin();
  return query
  select jsonb_build_object(
    'review_flag_id', f.id,
    'webhook_event_id', f.webhook_event_id,
    'provider_code', f.provider_code,
    'provider_event_id', f.provider_event_id,
    'reason', f.reason,
    'status', f.status,
    'amount_minor', f.amount_minor,
    'currency', f.currency,
    'provider_session_id', f.details->>'provider_session_id',
    'provider_payment_intent_id', f.details->>'provider_payment_intent_id',
    'event_type', coalesce(f.details->>'event_type', e.event_type),
    'processing_status', e.processing_status,
    'error_code', e.error_code,
    'payload_hash', coalesce(f.details->>'payload_hash', e.payload_hash),
    'created_at', f.created_at,
    'resolved_at', f.resolved_at
  )
  from public.payment_review_flags f
  join public.payment_webhook_events e on e.id = f.webhook_event_id
  where f.organization_id is null
  order by f.created_at desc
  limit max_rows;
end;
$$;
revoke all on function public.platform_list_unmatched_payments(integer) from public, anon;
grant execute on function public.platform_list_unmatched_payments(integer) to authenticated;
