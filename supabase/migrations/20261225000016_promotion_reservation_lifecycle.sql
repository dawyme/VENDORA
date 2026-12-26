-- Promotion reservation lifecycle: reject late success webhooks for checkouts
-- that have expired or been cancelled. This replaces the final multi-provider
-- RPC without rewriting an already-applied migration. Verified payments on
-- active checkouts retain the existing ledger and idempotency behavior.

create or replace function public.process_payment_webhook(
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
  v_connection_id uuid := public.commerce_safe_uuid(obj -> 'metadata' ->> 'connection_id');
  v_wallet_code text := nullif(obj -> 'metadata' ->> 'wallet_code', '');
  v_flow_type text := nullif(obj -> 'metadata' ->> 'flow_type', '');
  v_provider_mode text := nullif(obj -> 'metadata' ->> 'provider_mode', '');
  v_settlement_reference text := nullif(obj -> 'metadata' ->> 'settlement_reference', '');
  ps public.payment_sessions%rowtype;
  checkout_row public.checkout_sessions%rowtype;
  order_row public.orders%rowtype;
  refund_row public.refunds%rowtype;
  tx_id uuid;
  paid_amount bigint;
  refunded_amount bigint;
begin
  if not exists (
    select 1 from public.payment_provider_catalog d
    where d.code = p_provider_code and d.webhook_profile <> 'none'
      and d.integration_status <> 'unavailable_or_discontinued'
  ) then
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
    provider_code, provider_event_id, event_type, processing_status, payload_hash, connection_id
  ) values (
    p_provider_code, trim(p_provider_event_id), trim(p_event_type), 'processed', p_payload_hash,
    coalesce(v_connection_id, (select session_row.connection_id from public.payment_sessions session_row where session_row.id = public.commerce_safe_uuid(metadata_ps)))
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
  if p_event_type in (
    'checkout.session.completed', 'payment_intent.succeeded', 'sandbox.payment.succeeded',
    'payment.succeeded', 'payment.captured', 'wallet.payment.succeeded',
    'qr.payment.succeeded', 'bank.payment.succeeded'
  ) then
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

    -- A released checkout must not be resurrected by a late success webhook.
    -- Ignore the event without writing a paid ledger row or changing the order.
    select * into checkout_row from public.checkout_sessions
    where id = ps.checkout_session_id;
    if checkout_row.id is null
      or checkout_row.status in ('expired', 'cancelled')
      or checkout_row.expires_at <= now()
      or exists (select 1 from public.orders o where o.id = ps.order_id and o.status = 'cancelled') then
      update public.payment_webhook_events
      set processing_status = 'ignored', error_code = 'checkout_not_active', processed_at = now(),
          organization_id = ps.organization_id, payment_session_id = ps.id, order_id = ps.order_id
      where id = event_row_id;
      insert into public.payment_webhook_deliveries (
        provider_code, webhook_event_id, provider_event_id, outcome, reason, payload_hash
      ) values (
        p_provider_code, event_row_id, trim(p_provider_event_id), 'ignored',
        'Checkout expired or cancelled', p_payload_hash
      );
      return jsonb_build_object('processed', false, 'ignored', true, 'reason', 'checkout_not_active');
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
      amount_minor, currency, provider_code, provider_reference, idempotency_key, metadata, actor_user_id,
      wallet_code, flow_type, provider_mode, settlement_reference, connection_id
    ) values (
      ps.organization_id, ps.order_id, ps.id, 'payment', 'succeeded', 'debit',
      ps.amount_minor, ps.currency, p_provider_code,
      coalesce(payment_intent, session_ref, trim(p_provider_event_id)),
      'payment:' || ps.id::text,
      jsonb_build_object('event_id', trim(p_provider_event_id), 'event_type', trim(p_event_type)), null,
      coalesce(v_wallet_code, ps.wallet_code), coalesce(v_flow_type, ps.flow_type),
      coalesce(v_provider_mode, ps.provider_mode), v_settlement_reference,
      coalesce(v_connection_id, ps.connection_id)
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
  if p_event_type in (
    'payment_intent.payment_failed', 'checkout.session.expired', 'sandbox.payment.failed',
    'payment.failed', 'payment.expired', 'payment.cancelled', 'wallet.payment.failed',
    'qr.payment.failed', 'bank.payment.failed'
  ) then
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
      set status = case when p_event_type in ('checkout.session.expired','payment.expired','payment.cancelled') then 'expired' else 'failed' end,
          failure_code = left(p_event_type, 80),
          failure_message = 'Provider reported an unsuccessful payment', updated_at = now()
      where id = ps.id;
      insert into public.payment_transactions (
        organization_id, order_id, payment_session_id, transaction_type, status, direction,
        amount_minor, currency, provider_code, provider_reference, idempotency_key, metadata,
        wallet_code, flow_type, provider_mode, connection_id
      ) values (
        ps.organization_id, ps.order_id, ps.id, 'payment_failed', 'failed', 'debit',
        ps.amount_minor, ps.currency, p_provider_code, trim(p_provider_event_id),
        'failure:' || event_row_id::text,
        jsonb_build_object('event_id', trim(p_provider_event_id), 'event_type', trim(p_event_type)),
        coalesce(v_wallet_code, ps.wallet_code), coalesce(v_flow_type, ps.flow_type),
        coalesce(v_provider_mode, ps.provider_mode), coalesce(v_connection_id, ps.connection_id)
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
  if p_event_type in (
    'charge.refunded', 'refund.updated', 'sandbox.refund.succeeded',
    'refund.succeeded', 'wallet.refund.succeeded', 'payment.refund.succeeded'
  ) then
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
        amount_minor, currency, provider_code, provider_reference, idempotency_key, metadata,
        wallet_code, connection_id
      ) values (
        refund_row.organization_id, refund_row.order_id, refund_row.id, 'refund', 'succeeded', 'credit',
        refund_row.amount_minor, refund_row.currency, p_provider_code, coalesce(refund_ref, trim(p_provider_event_id)),
        'refund:' || refund_row.id::text,
        jsonb_build_object('event_id', trim(p_provider_event_id), 'event_type', trim(p_event_type)),
        refund_row.wallet_code, refund_row.connection_id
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
