-- Phase 4 (1/4): Payments, immutable financial ledger, refunds, webhook delivery
-- tracking and reconciliation records.
--
-- Security model:
--   * Client roles never receive INSERT/UPDATE/DELETE on any financial table.
--   * Buyer-facing checkout uses a curated SECURITY DEFINER RPC restricted to
--     published stores/products, with server-authoritative pricing.
--   * Verified provider events are applied only by a service_role-only RPC;
--     browser redirects and client requests cannot reach it.
--   * orders.payment_status = 'paid' is protected by a BEFORE UPDATE trigger
--     that requires the verified-webhook transaction context.
--   * Financial rows are append-only (UPDATE/DELETE triggers).

-- Supabase always has service_role; local PGlite/PostgreSQL harnesses may not.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'create role service_role nologin';
  end if;
end
$$;

-- Phase 3 deliberately constrained orders to unpaid/pending_verification. Phase 4
-- widens the value domain additively; the paid transition is guarded below.
alter table public.orders
  drop constraint if exists orders_payment_status_check,
  drop constraint if exists orders_payment_provider_check,
  drop constraint if exists orders_payment_verified_at_check;
alter table public.orders
  add constraint orders_payment_status_check check (payment_status in (
    'unpaid', 'pending_verification', 'pending', 'failed', 'paid', 'partially_refunded', 'refunded'
  )),
  add constraint orders_payment_provider_check check (
    char_length(trim(payment_provider)) between 1 and 40
    and payment_provider ~ '^[a-z][a-z0-9_.-]*$'
  ),
  add constraint orders_payment_verified_at_check check (
    (payment_status in ('paid', 'partially_refunded', 'refunded') and payment_verified_at is not null)
    or (payment_status not in ('paid', 'partially_refunded', 'refunded') and payment_verified_at is null)
  );
-- 'not_configured' is no longer a valid provider label for new payment rows.
update public.orders set payment_provider = 'none' where payment_provider = 'not_configured';

alter table public.commerce_audit_logs
  drop constraint if exists commerce_audit_logs_entity_type_check;
alter table public.commerce_audit_logs
  add constraint commerce_audit_logs_entity_type_check check (entity_type in (
    'product', 'variant', 'product_option', 'product_image', 'inventory', 'customer', 'order',
    'payment', 'refund', 'shipping', 'fulfilment', 'checkout', 'reconciliation'
  ));

-- Only a verified provider webhook may create the paid state. This guard also
-- covers any future SECURITY DEFINER function that forgets to opt in.
create function public.orders_phase4_payment_guard()
returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    -- Phase 3's create_order RPC still writes the historical provider label.
    -- Canonicalize it without weakening the paid-state invariant.
    if new.payment_provider = 'not_configured' then new.payment_provider := 'none'; end if;
    if new.payment_status <> 'unpaid' or new.payment_verified_at is not null then
      raise exception using errcode = '42501',
        message = 'New orders must start unpaid; only verified provider confirmation can mark an order paid';
    end if;
    return new;
  end if;

  if new.payment_status = 'paid' and old.payment_status <> 'paid' then
    if coalesce(current_setting('vendora.payment_webhook_verified', true), '') <> 'on'
      or coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role'
      or new.payment_verified_at is null
      or new.payment_provider in ('none', 'not_configured') then
      raise exception using errcode = '42501',
        message = 'A verified payment-provider webhook is required to mark an order paid';
    end if;
  end if;

  -- Cancellation rules: paid orders require completed refund coverage and cannot
  -- be cancelled after a shipment has left the merchant.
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

-- The cancellation branch reads fulfilments (created in migration 2) and the
-- refund-coverage helper (created below, after the ledger table exists).

-- Merchant-level provider activation. No secrets are stored here; API keys and
-- webhook signing secrets live only in server-side environment configuration.
create table public.payment_provider_configs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  provider_code text not null check (provider_code in ('stripe', 'sandbox')),
  mode text not null default 'disabled' check (mode in ('disabled', 'test', 'live')),
  enabled boolean not null default false,
  display_name text not null default 'Online payment' check (char_length(trim(display_name)) between 2 and 80),
  supported_currencies text[] not null default array['USD']::text[],
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, provider_code),
  check (not enabled or mode in ('test', 'live')),
  check (array_length(supported_currencies, 1) between 1 and 20),
  check (not (provider_code = 'sandbox' and mode = 'live'))
);
create index payment_provider_configs_org_idx on public.payment_provider_configs(organization_id);
alter table public.payment_provider_configs enable row level security;
create policy "organization members read payment provider configs" on public.payment_provider_configs
  for select to authenticated using (public.commerce_is_org_member(organization_id));
revoke all on public.payment_provider_configs from public, anon, authenticated;
grant select on public.payment_provider_configs to authenticated;

-- Buyer checkout session. The raw token is shown only to the buyer; the DB stores
-- its SHA-256 digest. Customer PII is restricted to owner/admin RLS.
create table public.checkout_sessions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  store_id uuid not null,
  order_id uuid not null,
  public_token_hash text not null unique check (public_token_hash ~ '^[0-9a-f]{64}$'),
  buyer_email text not null check (char_length(buyer_email) between 3 and 254),
  buyer_name text not null check (char_length(trim(buyer_name)) between 1 and 120),
  shipping_address_snapshot jsonb not null check (public.commerce_valid_shipping_address(shipping_address_snapshot)),
  shipping_method_code text not null check (char_length(shipping_method_code) between 1 and 60),
  shipping_amount_minor bigint not null default 0 check (shipping_amount_minor >= 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  total_minor bigint not null check (total_minor > 0),
  status text not null default 'created' check (status in ('created', 'payment_pending', 'paid', 'failed', 'expired', 'cancelled')),
  provider_code text check (provider_code in ('stripe', 'sandbox')),
  idempotency_key text not null check (char_length(trim(idempotency_key)) between 8 and 160),
  request_fingerprint text not null check (char_length(request_fingerprint) = 64),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, idempotency_key),
  foreign key (store_id, organization_id) references public.stores(id, organization_id) on delete restrict,
  foreign key (order_id, organization_id) references public.orders(id, organization_id) on delete cascade
);
create index checkout_sessions_org_created_idx on public.checkout_sessions(organization_id, created_at desc);
create index checkout_sessions_order_idx on public.checkout_sessions(order_id);
alter table public.checkout_sessions enable row level security;
create policy "organization managers read checkout sessions" on public.checkout_sessions
  for select to authenticated using (public.commerce_is_org_manager(organization_id));
revoke all on public.checkout_sessions from public, anon, authenticated;
grant select on public.checkout_sessions to authenticated;

-- Provider payment session (one row per attempt; retries create new attempts).
create table public.payment_sessions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  checkout_session_id uuid not null references public.checkout_sessions(id) on delete cascade,
  order_id uuid not null,
  provider_code text not null check (provider_code in ('stripe', 'sandbox')),
  mode text not null check (mode in ('test', 'live')),
  status text not null default 'created' check (status in ('created', 'pending', 'succeeded', 'failed', 'expired')),
  attempt integer not null check (attempt between 1 and 100),
  amount_minor bigint not null check (amount_minor > 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  provider_session_id text check (provider_session_id is null or char_length(provider_session_id) between 1 and 255),
  provider_payment_intent_id text check (provider_payment_intent_id is null or char_length(provider_payment_intent_id) between 1 and 255),
  checkout_url text check (checkout_url is null or char_length(checkout_url) <= 2000),
  failure_code text check (failure_code is null or char_length(failure_code) <= 80),
  failure_message text check (failure_message is null or char_length(failure_message) <= 300),
  idempotency_key text not null check (char_length(trim(idempotency_key)) between 8 and 160),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, idempotency_key),
  unique (checkout_session_id, provider_code, attempt),
  foreign key (order_id, organization_id) references public.orders(id, organization_id) on delete cascade
);
create index payment_sessions_org_created_idx on public.payment_sessions(organization_id, created_at desc);
create index payment_sessions_order_idx on public.payment_sessions(order_id, created_at desc);
create index payment_sessions_provider_session_idx on public.payment_sessions(provider_code, provider_session_id);
alter table public.payment_sessions enable row level security;
create policy "organization members read payment sessions" on public.payment_sessions
  for select to authenticated using (public.commerce_is_org_member(organization_id));
revoke all on public.payment_sessions from public, anon, authenticated;
grant select on public.payment_sessions to authenticated;

-- Append-only immutable financial ledger. Status changes are represented by new
-- rows (for example a pending refund followed by a succeeded refund), never by
-- overwriting history.
create table public.payment_transactions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  order_id uuid not null,
  payment_session_id uuid references public.payment_sessions(id) on delete set null,
  refund_id uuid,
  transaction_type text not null check (transaction_type in (
    'payment', 'payment_failed', 'refund', 'refund_failed', 'adjustment', 'chargeback', 'reversal'
  )),
  status text not null check (status in ('pending', 'succeeded', 'failed', 'reversed')),
  direction text not null check (direction in ('debit', 'credit')),
  amount_minor bigint not null check (amount_minor > 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  provider_code text not null check (provider_code ~ '^[a-z][a-z0-9_.-]{1,39}$'),
  provider_reference text check (provider_reference is null or char_length(provider_reference) <= 255),
  idempotency_key text not null check (char_length(trim(idempotency_key)) between 8 and 200),
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  actor_user_id uuid references auth.users(id) on delete set null,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (organization_id, idempotency_key),
  foreign key (order_id, organization_id) references public.orders(id, organization_id) on delete cascade
);
create index payment_transactions_org_created_idx on public.payment_transactions(organization_id, created_at desc);
create index payment_transactions_order_idx on public.payment_transactions(order_id, created_at asc);
create index payment_transactions_provider_ref_idx on public.payment_transactions(provider_code, provider_reference, transaction_type);
alter table public.payment_transactions enable row level security;
create policy "organization members read payment transactions" on public.payment_transactions
  for select to authenticated using (public.commerce_is_org_member(organization_id));
revoke all on public.payment_transactions from public, anon, authenticated;
grant select on public.payment_transactions to authenticated;
create trigger payment_transactions_immutable_update
before update on public.payment_transactions
for each row execute function public.prevent_immutable_row_update();
create trigger payment_transactions_immutable_delete
before delete on public.payment_transactions
for each row execute function public.prevent_immutable_row_update();

-- Used by the order cancellation guard. A fully captured order can only be
-- cancelled after succeeded refunds cover all succeeded payments.
create function public.commerce_order_refund_covers_payment(p_order_id uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select sum(amount_minor) from public.payment_transactions t
    where t.order_id = p_order_id and t.transaction_type = 'refund' and t.status = 'succeeded'
  ), 0) >= coalesce((
    select sum(amount_minor) from public.payment_transactions t
    where t.order_id = p_order_id and t.transaction_type = 'payment' and t.status = 'succeeded'
  ), 0)
$$;
revoke all on function public.commerce_order_refund_covers_payment(uuid) from public, anon, authenticated;

create table public.refunds (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  order_id uuid not null,
  payment_transaction_id uuid references public.payment_transactions(id) on delete restrict,
  amount_minor bigint not null check (amount_minor > 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  reason text not null default '' check (char_length(reason) <= 500),
  status text not null default 'pending' check (status in ('pending', 'succeeded', 'failed', 'cancelled')),
  provider_code text check (provider_code in ('stripe', 'sandbox')),
  provider_refund_id text check (provider_refund_id is null or char_length(provider_refund_id) <= 255),
  idempotency_key text not null check (char_length(trim(idempotency_key)) between 8 and 160),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, idempotency_key),
  foreign key (order_id, organization_id) references public.orders(id, organization_id) on delete cascade
);
create index refunds_org_created_idx on public.refunds(organization_id, created_at desc);
create index refunds_order_idx on public.refunds(order_id, created_at asc);
alter table public.refunds enable row level security;
create policy "organization members read refunds" on public.refunds
  for select to authenticated using (public.commerce_is_org_member(organization_id));
revoke all on public.refunds from public, anon, authenticated;
grant select on public.refunds to authenticated;

create table public.refund_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  refund_id uuid not null references public.refunds(id) on delete cascade,
  from_status text check (from_status in ('pending', 'succeeded', 'failed', 'cancelled')),
  to_status text not null check (to_status in ('pending', 'succeeded', 'failed', 'cancelled')),
  note text not null default '' check (char_length(note) <= 300),
  actor_user_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index refund_events_refund_idx on public.refund_events(refund_id, created_at asc);
alter table public.refund_events enable row level security;
create policy "organization members read refund events" on public.refund_events
  for select to authenticated using (public.commerce_is_org_member(organization_id));
revoke all on public.refund_events from public, anon, authenticated;
grant select on public.refund_events to authenticated;
create trigger refund_events_immutable_update
before update on public.refund_events
for each row execute function public.prevent_immutable_row_update();

-- One row per canonical provider event (dedupe key) and one append-only row per
-- delivery attempt, including invalid signatures and duplicate deliveries.
create table public.payment_webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider_code text not null check (provider_code in ('stripe', 'sandbox')),
  provider_event_id text not null check (char_length(provider_event_id) between 1 and 255),
  event_type text not null check (char_length(event_type) between 1 and 120),
  organization_id uuid references public.organizations(id) on delete set null,
  payment_session_id uuid references public.payment_sessions(id) on delete set null,
  order_id uuid references public.orders(id) on delete set null,
  processing_status text not null check (processing_status in ('processed', 'ignored', 'failed')),
  payload_hash text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
  error_code text check (error_code is null or char_length(error_code) <= 80),
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  unique (provider_code, provider_event_id)
);
create index payment_webhook_events_received_idx on public.payment_webhook_events(received_at desc);
alter table public.payment_webhook_events enable row level security;
create policy "organization managers read payment webhook events" on public.payment_webhook_events
  for select to authenticated using (
    organization_id is not null and public.commerce_is_org_manager(organization_id)
  );
revoke all on public.payment_webhook_events from public, anon, authenticated;
grant select on public.payment_webhook_events to authenticated;
-- Operational event rows are mutable only from inside the verified webhook
-- transaction; the signed event id and payload hash remain immutable columns by
-- policy (no client role has UPDATE privileges).
create function public.payment_webhook_events_privileged_update()
returns trigger
language plpgsql set search_path = '' as $$
begin
  if coalesce(current_setting('vendora.payment_webhook_verified', true), '') <> 'on' then
    raise exception using errcode = '42501', message = 'Webhook events can only be updated during verified processing';
  end if;
  if new.provider_event_id <> old.provider_event_id or new.payload_hash <> old.payload_hash
    or new.provider_code <> old.provider_code or new.received_at <> old.received_at then
    raise exception using errcode = '42501', message = 'Signed webhook identity fields are immutable';
  end if;
  return new;
end;
$$;
revoke all on function public.payment_webhook_events_privileged_update() from public, anon, authenticated;
create trigger payment_webhook_events_privileged_update
before update on public.payment_webhook_events
for each row execute function public.payment_webhook_events_privileged_update();

create table public.payment_webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  provider_code text not null check (provider_code in ('stripe', 'sandbox')),
  webhook_event_id uuid references public.payment_webhook_events(id) on delete set null,
  provider_event_id text check (provider_event_id is null or char_length(provider_event_id) <= 255),
  outcome text not null check (outcome in ('processed', 'duplicate', 'ignored', 'failed', 'rejected')),
  reason text not null default '' check (char_length(reason) <= 200),
  payload_hash text check (payload_hash is null or payload_hash ~ '^[0-9a-f]{64}$'),
  received_at timestamptz not null default now()
);
create index payment_webhook_deliveries_received_idx on public.payment_webhook_deliveries(received_at desc);
alter table public.payment_webhook_deliveries enable row level security;
create policy "organization managers read payment webhook deliveries" on public.payment_webhook_deliveries
  for select to authenticated using (exists (
    select 1 from public.payment_webhook_events e
    where e.id = webhook_event_id and e.organization_id is not null
      and public.commerce_is_org_manager(e.organization_id)
  ));
revoke all on public.payment_webhook_deliveries from public, anon, authenticated;
grant select on public.payment_webhook_deliveries to authenticated;
create trigger payment_webhook_deliveries_immutable_update
before update on public.payment_webhook_deliveries
for each row execute function public.prevent_immutable_row_update();

-- Platform-only reconciliation audit records. No client role has direct access.
create table public.reconciliation_runs (
  id uuid primary key default gen_random_uuid(),
  actor_user_id uuid references auth.users(id) on delete set null,
  reason text not null check (char_length(trim(reason)) between 3 and 300),
  status text not null check (status in ('matched', 'findings', 'failed')),
  summary jsonb not null default '{}'::jsonb check (jsonb_typeof(summary) = 'object'),
  created_at timestamptz not null default now()
);
alter table public.reconciliation_runs enable row level security;
revoke all on public.reconciliation_runs from public, anon, authenticated;

create table public.reconciliation_findings (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.reconciliation_runs(id) on delete cascade,
  organization_id uuid references public.organizations(id) on delete set null,
  finding_type text not null check (finding_type in (
    'paid_order_without_transaction', 'transaction_without_processed_webhook',
    'amount_mismatch', 'duplicate_provider_reference', 'orphaned_payment_session'
  )),
  severity text not null check (severity in ('info', 'warning', 'critical')),
  entity_id uuid,
  detail jsonb not null default '{}'::jsonb check (jsonb_typeof(detail) = 'object'),
  created_at timestamptz not null default now()
);
create index reconciliation_findings_run_idx on public.reconciliation_findings(run_id);
alter table public.reconciliation_findings enable row level security;
revoke all on public.reconciliation_findings from public, anon, authenticated;

-- Guard is created after fulfilments exist in migration 2 (trigger is installed there).
