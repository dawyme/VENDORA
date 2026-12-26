-- Payment review and expired-checkout replay safeguards.
-- Migrations 10–16 are already applied to VENDORA-DEV and are intentionally
-- unchanged. This additive migration replaces only the final runtime behavior.

create table public.payment_review_flags (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete restrict,
  order_id uuid references public.orders(id) on delete restrict,
  payment_session_id uuid references public.payment_sessions(id) on delete restrict,
  payment_transaction_id uuid references public.payment_transactions(id) on delete restrict,
  webhook_event_id uuid not null unique references public.payment_webhook_events(id) on delete restrict,
  provider_code text not null check (provider_code ~ '^[a-z][a-z0-9_.-]{1,59}$'),
  provider_event_id text not null check (char_length(provider_event_id) between 1 and 255),
  reason text not null check (char_length(reason) between 1 and 120),
  status text not null default 'pending' check (status in ('pending', 'reviewed', 'refund_requested', 'resolved')),
  amount_minor bigint check (amount_minor is null or amount_minor > 0),
  currency text check (currency is null or currency ~ '^[A-Z]{3}$'),
  details jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'),
  resolution_note text,
  resolved_at timestamptz,
  resolved_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index payment_review_flags_org_status_idx on public.payment_review_flags(organization_id, status, created_at desc);
create index payment_review_flags_order_idx on public.payment_review_flags(order_id, created_at desc);
alter table public.payment_review_flags enable row level security;
create policy "organization members read payment review flags" on public.payment_review_flags
  for select to authenticated using (
    organization_id is not null and public.commerce_is_org_member(organization_id)
  );
create policy "platform administrators read unassigned payment review flags" on public.payment_review_flags
  for select to authenticated using (
    organization_id is null and public.platform_my_role() in ('SUPER_ADMIN', 'PLATFORM_ADMIN')
  );
revoke all on public.payment_review_flags from public, anon, authenticated;
grant select on public.payment_review_flags to authenticated;

-- The webhook processor is the only writer. Keeping flag creation in one
-- helper makes duplicate deliveries idempotent without exposing write access.
create function public.record_payment_review_flag(
  p_webhook_event_id uuid,
  p_organization_id uuid,
  p_order_id uuid,
  p_payment_session_id uuid,
  p_payment_transaction_id uuid,
  p_provider_code text,
  p_provider_event_id text,
  p_reason text,
  p_amount_minor bigint,
  p_currency text,
  p_details jsonb
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare flag_id uuid;
begin
  insert into public.payment_review_flags (
    webhook_event_id, organization_id, order_id, payment_session_id,
    payment_transaction_id, provider_code, provider_event_id, reason,
    amount_minor, currency, details
  ) values (
    p_webhook_event_id, p_organization_id, p_order_id, p_payment_session_id,
    p_payment_transaction_id, p_provider_code, p_provider_event_id, p_reason,
    p_amount_minor, p_currency, coalesce(p_details, '{}'::jsonb)
  ) on conflict (webhook_event_id) do update set
    organization_id = coalesce(payment_review_flags.organization_id, excluded.organization_id),
    order_id = coalesce(payment_review_flags.order_id, excluded.order_id),
    payment_session_id = coalesce(payment_review_flags.payment_session_id, excluded.payment_session_id),
    payment_transaction_id = coalesce(excluded.payment_transaction_id, payment_review_flags.payment_transaction_id),
    amount_minor = coalesce(excluded.amount_minor, payment_review_flags.amount_minor),
    currency = coalesce(excluded.currency, payment_review_flags.currency),
    details = payment_review_flags.details || excluded.details
  returning id into flag_id;
  return flag_id;
end;
$$;
revoke all on function public.record_payment_review_flag(uuid, uuid, uuid, uuid, uuid, text, text, text, bigint, text, jsonb) from public, anon, authenticated;
grant execute on function public.record_payment_review_flag(uuid, uuid, uuid, uuid, uuid, text, text, text, bigint, text, jsonb) to service_role;

-- Record a verified success that cannot follow the normal active-checkout
-- path. A valid late payment is captured into the immutable ledger and the
-- order is deliberately left pending review, never confirmed automatically.
-- Mismatches and unmatched sessions are flagged without fabricating a ledger
-- amount; a later valid event can still be processed normally.
create function public.record_payment_review(
  p_webhook_event_id uuid,
  p_payment_session_id uuid,
  p_provider_code text,
  p_provider_event_id text,
  p_event_type text,
  p_payload_hash text,
  p_provider_session_ref text,
  p_provider_payment_intent text,
  p_payload_object jsonb,
  p_amount bigint,
  p_currency text,
  p_reason text,
  p_capture_success boolean
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  ps public.payment_sessions%rowtype;
  checkout_row public.checkout_sessions%rowtype;
  order_row public.orders%rowtype;
  tx_id uuid;
  review_flag_id uuid;
  valid_payment boolean;
  review_amount bigint;
  review_currency text;
  v_connection_id uuid := public.commerce_safe_uuid(p_payload_object -> 'metadata' ->> 'connection_id');
  v_wallet_code text := nullif(p_payload_object -> 'metadata' ->> 'wallet_code', '');
  v_flow_type text := nullif(p_payload_object -> 'metadata' ->> 'flow_type', '');
  v_provider_mode text := nullif(p_payload_object -> 'metadata' ->> 'provider_mode', '');
  v_settlement_reference text := nullif(p_payload_object -> 'metadata' ->> 'settlement_reference', '');
begin
  select * into ps from public.payment_sessions where id = p_payment_session_id for update;
  if not found then raise exception 'Payment session not found for review'; end if;
  select * into checkout_row from public.checkout_sessions where id = ps.checkout_session_id;
  select * into order_row from public.orders where id = ps.order_id;

  review_amount := case when p_amount is not null and p_amount > 0 then p_amount else null end;
  review_currency := case when p_currency ~ '^[A-Z]{3}$' then p_currency else null end;
  valid_payment := coalesce(p_capture_success, false)
    and review_amount is not null and review_currency is not null;

  if valid_payment then
    update public.payment_sessions
    set status = 'succeeded',
        provider_session_id = coalesce(provider_session_id, p_provider_session_ref),
        provider_payment_intent_id = coalesce(provider_payment_intent_id, p_provider_payment_intent),
        failure_code = null, failure_message = null, updated_at = now()
    where id = ps.id;

    insert into public.payment_transactions (
      organization_id, order_id, payment_session_id, transaction_type, status, direction,
      amount_minor, currency, provider_code, provider_reference, idempotency_key, metadata, actor_user_id,
      wallet_code, flow_type, provider_mode, settlement_reference, connection_id
    ) values (
      ps.organization_id, ps.order_id, ps.id, 'payment', 'succeeded', 'debit',
      review_amount, review_currency, p_provider_code,
      coalesce(p_provider_payment_intent, p_provider_session_ref, trim(p_provider_event_id)),
      'payment:' || ps.id::text,
      jsonb_build_object(
        'event_id', trim(p_provider_event_id), 'event_type', trim(p_event_type),
        'review_required', true, 'reason', p_reason
      ), null,
      coalesce(v_wallet_code, ps.wallet_code), coalesce(v_flow_type, ps.flow_type),
      coalesce(v_provider_mode, ps.provider_mode), v_settlement_reference,
      coalesce(v_connection_id, ps.connection_id)
    ) on conflict (organization_id, idempotency_key) do nothing
    returning id into tx_id;
    if tx_id is null then
      select id into tx_id from public.payment_transactions
      where organization_id = ps.organization_id and idempotency_key = 'payment:' || ps.id::text;
    end if;

    -- A captured late payment is real money, but it must not confirm an
    -- expired/cancelled checkout or make the order eligible for fulfilment.
    update public.orders
    set payment_status = 'pending_verification', payment_provider = p_provider_code, updated_at = now()
    where id = ps.order_id
      and payment_status not in ('paid', 'partially_refunded', 'refunded');
    if order_row.id is not null then
      insert into public.order_status_history (organization_id, order_id, from_status, to_status, note, actor_user_id)
      values (ps.organization_id, ps.order_id, order_row.status, order_row.status,
        'Verified payment recorded for merchant review; order not confirmed', null);
    end if;
  end if;

  review_flag_id := public.record_payment_review_flag(
    p_webhook_event_id, ps.organization_id, ps.order_id, ps.id, tx_id,
    p_provider_code, trim(p_provider_event_id), p_reason, review_amount, review_currency,
    jsonb_build_object(
      'event_type', trim(p_event_type),
      'provider_session_id', p_provider_session_ref,
      'provider_payment_intent_id', p_provider_payment_intent,
      'expected_amount_minor', ps.amount_minor,
      'expected_currency', ps.currency,
      'provider_amount_minor', p_amount,
      'provider_currency', p_currency,
      'checkout_status', checkout_row.status,
      'checkout_expires_at', checkout_row.expires_at,
      'order_status', order_row.status,
      'payload_hash', p_payload_hash
    )
  );

  update public.payment_webhook_events
  set processing_status = case when valid_payment then 'processed' else 'failed' end,
      error_code = 'payment_review_required', processed_at = now(),
      organization_id = ps.organization_id, payment_session_id = ps.id, order_id = ps.order_id
  where id = p_webhook_event_id;
  insert into public.payment_webhook_deliveries (
    provider_code, webhook_event_id, provider_event_id, outcome, reason, payload_hash
  ) values (
    p_provider_code, p_webhook_event_id, trim(p_provider_event_id),
    case when valid_payment then 'processed' else 'failed' end,
    case when valid_payment then 'Verified payment recorded; merchant review required'
      else 'Verified payment requires merchant review' end,
    p_payload_hash
  );
  insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (ps.organization_id, null, 'payment.review_required', 'payment', ps.order_id,
    jsonb_build_object(
      'event_id', trim(p_provider_event_id), 'review_flag_id', review_flag_id,
      'reason', p_reason, 'amount_minor', review_amount, 'currency', review_currency
    ));

  return jsonb_build_object(
    'processed', valid_payment,
    'failed', not valid_payment,
    'review_required', true,
    'reason', p_reason,
    'payment_status', (select o.payment_status from public.orders o where o.id = ps.order_id),
    'payment_transaction_id', tx_id,
    'review_flag_id', review_flag_id,
    'amount_minor', review_amount,
    'currency', review_currency
  );
end;
$$;
revoke all on function public.record_payment_review(uuid, uuid, text, text, text, text, text, text, jsonb, bigint, text, text, boolean) from public, anon, authenticated;
grant execute on function public.record_payment_review(uuid, uuid, text, text, text, text, text, text, jsonb, bigint, text, text, boolean) to service_role;

-- Idempotent checkout retries may rotate tokens only while the checkout is
-- active. An expired checkout is never resurrected without a new checkout.
create function public.checkout_expired_replay_guard()
returns trigger
language plpgsql set search_path = '' as $$
begin
  if (old.status = 'expired' or old.expires_at <= now())
    and (
      new.public_token_hash is distinct from old.public_token_hash
      or new.expires_at > old.expires_at
      or (old.status = 'expired' and new.status in ('created', 'payment_pending'))
    ) then
    raise exception 'Expired checkout cannot be replayed; start a new checkout';
  end if;
  return new;
end;
$$;
revoke all on function public.checkout_expired_replay_guard() from public, anon, authenticated;
drop trigger if exists checkout_expired_replay_guard on public.checkout_sessions;
create trigger checkout_expired_replay_guard
before update of public_token_hash, expires_at, status on public.checkout_sessions
for each row execute function public.checkout_expired_replay_guard();

-- Preserve visibility into successful events ignored by migrations 10–16.
-- Their original payload is not stored, so backfill a review flag without
-- inventing a ledger amount; retrying the same event can reprocess it safely.
insert into public.payment_review_flags (
  webhook_event_id, organization_id, order_id, payment_session_id,
  payment_transaction_id, provider_code, provider_event_id, reason,
  amount_minor, currency, details
)
select
  e.id, e.organization_id, e.order_id, e.payment_session_id,
  (select t.id from public.payment_transactions t
    where t.payment_session_id = e.payment_session_id
      and t.transaction_type = 'payment' and t.status = 'succeeded'
    order by t.created_at limit 1),
  e.provider_code, e.provider_event_id,
  case when e.error_code = 'checkout_not_active' then 'checkout_not_active' else 'payment_session_not_found' end,
  null, null,
  jsonb_build_object(
    'backfilled', true, 'event_type', e.event_type, 'payload_hash', e.payload_hash,
    'previous_error_code', e.error_code,
    'expected_amount_minor', ps.amount_minor, 'expected_currency', ps.currency
  )
from public.payment_webhook_events e
left join public.payment_sessions ps on ps.id = e.payment_session_id
where e.processing_status = 'ignored'
  and e.error_code in ('checkout_not_active', 'session_not_found')
  and e.event_type in (
    'checkout.session.completed', 'payment_intent.succeeded', 'sandbox.payment.succeeded',
    'payment.succeeded', 'payment.captured', 'wallet.payment.succeeded',
    'qr.payment.succeeded', 'bank.payment.succeeded'
  )
on conflict (webhook_event_id) do nothing;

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
  existing_event_id uuid;
  existing_error_code text;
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
  review_flag_id uuid;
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
    select e.id, e.error_code into existing_event_id, existing_error_code
    from public.payment_webhook_events e
    where e.provider_code = p_provider_code and e.provider_event_id = trim(p_provider_event_id);
    -- Events ignored by the previous late-checkout guard can be retried after
    -- this migration. Other duplicates retain the normal idempotent response.
    if existing_event_id is not null
      and existing_error_code in ('checkout_not_active', 'session_not_found')
      and p_event_type in (
        'checkout.session.completed', 'payment_intent.succeeded', 'sandbox.payment.succeeded',
        'payment.succeeded', 'payment.captured', 'wallet.payment.succeeded',
        'qr.payment.succeeded', 'bank.payment.succeeded'
      ) then
      event_row_id := existing_event_id;
    else
      insert into public.payment_webhook_deliveries (
        provider_code, webhook_event_id, provider_event_id, outcome, reason, payload_hash
      )
      select p_provider_code, e.id, trim(p_provider_event_id), 'duplicate', 'Duplicate provider event', p_payload_hash
      from public.payment_webhook_events e
      where e.provider_code = p_provider_code and e.provider_event_id = trim(p_provider_event_id);
      return jsonb_build_object('processed', false, 'duplicate', true);
    end if;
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
      -- There is no tenant or ledger row to update safely. Preserve the
      -- verified event and flag it for platform review rather than dropping it.
      review_flag_id := public.record_payment_review_flag(
        event_row_id, null, null, null, null, p_provider_code, trim(p_provider_event_id),
        'payment_session_not_found',
        case when amount is not null and amount > 0 then amount else null end,
        case when event_currency ~ '^[A-Z]{3}$' then event_currency else null end,
        jsonb_build_object(
          'provider_session_id', session_ref,
          'provider_payment_intent_id', payment_intent,
          'provider_amount_minor', amount,
          'provider_currency', event_currency,
          'payload_hash', p_payload_hash
        )
      );
      update public.payment_webhook_events
      set processing_status = 'failed', error_code = 'payment_review_required', processed_at = now()
      where id = event_row_id;
      insert into public.payment_webhook_deliveries (
        provider_code, webhook_event_id, provider_event_id, outcome, reason, payload_hash
      ) values (
        p_provider_code, event_row_id, trim(p_provider_event_id), 'failed',
        'Verified payment requires platform review', p_payload_hash
      );
      return jsonb_build_object(
        'processed', false, 'failed', true, 'review_required', true,
        'reason', 'payment_session_not_found', 'review_flag_id', review_flag_id
      );
    end if;

    -- Never resurrect an inactive checkout. Capture a valid late payment into
    -- the ledger, but leave the order pending merchant review and refund.
    select * into checkout_row from public.checkout_sessions
    where id = ps.checkout_session_id;
    if checkout_row.id is null
      or checkout_row.status in ('expired', 'cancelled')
      or checkout_row.expires_at <= now()
      or exists (select 1 from public.orders o where o.id = ps.order_id and o.status = 'cancelled') then
      return public.record_payment_review(
        event_row_id, ps.id, p_provider_code, trim(p_provider_event_id), trim(p_event_type),
        p_payload_hash, session_ref, payment_intent, obj, amount, event_currency,
        'checkout_not_active',
        coalesce(amount = ps.amount_minor and event_currency = ps.currency, false)
      );
    end if;

    if amount is null or amount <> ps.amount_minor or event_currency <> ps.currency then
      -- Flag the verified mismatch without changing the pending session. A
      -- subsequent valid event can still complete the active checkout.
      return public.record_payment_review(
        event_row_id, ps.id, p_provider_code, trim(p_provider_event_id), trim(p_event_type),
        p_payload_hash, session_ref, payment_intent, obj, amount, event_currency,
        'amount_or_currency_mismatch', false
      );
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
    if found and ps.status = 'succeeded' then
      -- A late failure notification must not erase a verified successful
      -- payment or its merchant-review state.
      update public.payment_webhook_events
      set processing_status = 'ignored', error_code = 'duplicate_payment_session', processed_at = now(),
          organization_id = ps.organization_id, payment_session_id = ps.id, order_id = ps.order_id
      where id = event_row_id;
      insert into public.payment_webhook_deliveries (
        provider_code, webhook_event_id, provider_event_id, outcome, reason, payload_hash
      ) values (
        p_provider_code, event_row_id, trim(p_provider_event_id), 'duplicate',
        'Payment session already succeeded', p_payload_hash
      );
      return jsonb_build_object('processed', false, 'duplicate', true);
    end if;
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
