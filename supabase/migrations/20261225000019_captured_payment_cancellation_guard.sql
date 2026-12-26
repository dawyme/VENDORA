-- Migration 19: captured-money cancellation and legacy cancelled-order refunds.
-- Migration 18 is already applied to VENDORA-DEV and is intentionally unchanged.
-- Cancellation is based on the immutable payment/refund ledger, so a captured
-- payment awaiting merchant verification cannot be cancelled as though unpaid.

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
    -- The ledger, not the display/payment-status label, is authoritative.
    -- This includes captured payments still awaiting merchant verification.
    if not public.commerce_order_refund_covers_payment(new.id) then
      raise exception 'Refund the captured payment before cancelling this order';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.orders_phase4_payment_guard() from public, anon, authenticated;

create or replace function public.create_refund(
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
  refund_connection_id uuid;
  refund_wallet_code text;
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
  -- Legacy cancelled orders may still have captured money awaiting refund.
  -- Only refuse a cancelled order when no captured balance remains.
  if o.status = 'cancelled'
    and public.commerce_order_refund_covers_payment(p_order_id) then
    raise exception 'Cancelled orders cannot be refunded again';
  end if;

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

  select ps.provider_code, ps.provider_payment_intent_id, ps.connection_id, ps.wallet_code
    into provider_code, payment_intent, refund_connection_id, refund_wallet_code
  from public.payment_sessions ps
  where ps.order_id = p_order_id and ps.status = 'succeeded'
  order by ps.created_at desc limit 1;
  if provider_code is null then raise exception 'No verified payment session exists for this order'; end if;

  insert into public.refunds (
    organization_id, order_id, amount_minor, currency, reason, status,
    provider_code, idempotency_key, created_by, connection_id, wallet_code
  ) values (
    p_organization_id, p_order_id, p_amount_minor, o.currency, clean_reason, 'pending',
    provider_code, clean_key, caller, refund_connection_id, refund_wallet_code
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

create or replace function public.refund_payment_review_flag(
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
  -- A cancelled order with an unrefunded captured payment remains refundable.
  if order_row.status = 'cancelled'
    and public.commerce_order_refund_covers_payment(flag_row.order_id) then
    raise exception 'Cancelled orders cannot be refunded again from payment review';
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
