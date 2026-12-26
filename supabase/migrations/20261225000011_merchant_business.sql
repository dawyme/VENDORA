-- Merchant business controls: organization settings, team access, integrations,
-- and merchant-recorded expenses. Secrets are never returned to client roles.

create table public.organization_settings (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  legal_name text not null default '' check (char_length(legal_name) <= 160),
  support_email text check (support_email is null or (support_email = lower(trim(support_email)) and support_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')),
  support_phone text check (support_phone is null or char_length(trim(support_phone)) between 5 and 32),
  address jsonb not null default '{}'::jsonb check (public.commerce_valid_shipping_address(address)),
  country_code text not null default 'TT' check (country_code ~ '^[A-Z]{2}$'),
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  timezone text not null default 'UTC' check (char_length(timezone) between 1 and 80),
  tax_registration_number text not null default '' check (char_length(tax_registration_number) <= 100),
  default_tax_rate_bps integer not null default 0 check (default_tax_rate_bps between 0 and 10000),
  guest_checkout boolean not null default true,
  order_notes_enabled boolean not null default true,
  require_phone boolean not null default false,
  terms_url text check (terms_url is null or (char_length(terms_url) <= 2048 and terms_url ~ '^https://')),
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.organization_settings enable row level security;
create policy "organization members read organization settings" on public.organization_settings for select to authenticated
  using (public.commerce_is_org_member(organization_id));
revoke all on public.organization_settings from public, anon, authenticated;
grant select on public.organization_settings to authenticated;

create function public.save_organization_settings(
  p_organization_id uuid, p_name text, p_legal_name text, p_support_email text, p_support_phone text,
  p_address jsonb, p_country_code text, p_currency text, p_timezone text, p_tax_registration_number text,
  p_default_tax_rate_bps integer, p_guest_checkout boolean, p_order_notes_enabled boolean,
  p_require_phone boolean, p_terms_url text
) returns void language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid(); clean_email text := lower(trim(coalesce(p_support_email, '')));
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if char_length(trim(coalesce(p_name, ''))) not between 2 and 100
    or char_length(coalesce(p_legal_name, '')) > 160
    or (clean_email <> '' and (char_length(clean_email) > 254 or clean_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'))
    or (nullif(trim(coalesce(p_support_phone, '')), '') is not null and char_length(trim(p_support_phone)) not between 5 and 32)
    or not public.commerce_valid_shipping_address(coalesce(p_address, '{}'::jsonb))
    or upper(trim(coalesce(p_country_code, ''))) !~ '^[A-Z]{2}$'
    or upper(trim(coalesce(p_currency, ''))) !~ '^[A-Z]{3}$'
    or char_length(trim(coalesce(p_timezone, ''))) not between 1 and 80
    or char_length(coalesce(p_tax_registration_number, '')) > 100
    or coalesce(p_default_tax_rate_bps, 0) not between 0 and 10000
    or (nullif(trim(coalesce(p_terms_url, '')), '') is not null and (char_length(p_terms_url) > 2048 or p_terms_url !~ '^https://')) then
    raise exception 'Invalid organization settings';
  end if;
  update public.organizations set name = trim(p_name) where id = p_organization_id;
  insert into public.organization_settings (
    organization_id, legal_name, support_email, support_phone, address, country_code, currency, timezone,
    tax_registration_number, default_tax_rate_bps, guest_checkout, order_notes_enabled, require_phone, terms_url, updated_by
  ) values (
    p_organization_id, trim(coalesce(p_legal_name, '')), nullif(clean_email, ''), nullif(trim(coalesce(p_support_phone, '')), ''),
    coalesce(p_address, '{}'::jsonb), upper(trim(p_country_code)), upper(trim(p_currency)), trim(p_timezone),
    trim(coalesce(p_tax_registration_number, '')), coalesce(p_default_tax_rate_bps, 0), coalesce(p_guest_checkout, true),
    coalesce(p_order_notes_enabled, true), coalesce(p_require_phone, false), nullif(trim(coalesce(p_terms_url, '')), ''), caller
  ) on conflict (organization_id) do update set
    legal_name = excluded.legal_name, support_email = excluded.support_email, support_phone = excluded.support_phone,
    address = excluded.address, country_code = excluded.country_code, currency = excluded.currency, timezone = excluded.timezone,
    tax_registration_number = excluded.tax_registration_number, default_tax_rate_bps = excluded.default_tax_rate_bps,
    guest_checkout = excluded.guest_checkout, order_notes_enabled = excluded.order_notes_enabled,
    require_phone = excluded.require_phone, terms_url = excluded.terms_url, updated_by = excluded.updated_by, updated_at = now();
  -- Keep the existing payment eligibility preferences aligned with business settings.
  insert into public.merchant_payment_preferences (organization_id, merchant_country, default_currency, updated_by)
  values (p_organization_id, upper(trim(p_country_code)), upper(trim(p_currency)), caller)
  on conflict (organization_id) do update set merchant_country = excluded.merchant_country,
    default_currency = excluded.default_currency, updated_by = excluded.updated_by, updated_at = now();
end;
$$;
revoke all on function public.save_organization_settings(uuid, text, text, text, text, jsonb, text, text, text, text, integer, boolean, boolean, boolean, text) from public, anon;
grant execute on function public.save_organization_settings(uuid, text, text, text, text, jsonb, text, text, text, text, integer, boolean, boolean, boolean, text) to authenticated;

-- Invitations store only a SHA-256 token digest. The raw token is returned once
-- to the inviting manager so it can be shared through the merchant's email flow.
create table public.organization_invitations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  email text not null check (email = lower(trim(email)) and char_length(email) between 3 and 254),
  role text not null check (role in ('admin', 'staff')),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'revoked', 'expired')),
  invited_by uuid references auth.users(id) on delete set null,
  accepted_by uuid references auth.users(id) on delete set null,
  expires_at timestamptz not null,
  accepted_at timestamptz,
  created_at timestamptz not null default now()
);
create index organization_invitations_org_idx on public.organization_invitations(organization_id, created_at desc);
alter table public.organization_invitations enable row level security;
-- No direct client SELECT: the manager-only RPC returns a curated view.
revoke all on public.organization_invitations from public, anon, authenticated;

create function public.merchant_list_team(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare caller uuid := auth.uid();
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  return jsonb_build_object(
    'members', coalesce((select jsonb_agg(jsonb_build_object(
      'user_id', u.id, 'email', u.email, 'display_name', coalesce(nullif(up.display_name, ''), u.email),
      'role', m.role, 'created_at', m.created_at, 'is_caller', u.id = caller
    ) order by m.created_at) from public.organization_members m
      join auth.users u on u.id = m.user_id
      left join public.user_profiles up on up.id = u.id
      where m.organization_id = p_organization_id), '[]'::jsonb),
    'invitations', coalesce((select jsonb_agg(jsonb_build_object(
      'id', i.id, 'email', i.email, 'role', i.role, 'status', i.status,
      'expires_at', i.expires_at, 'created_at', i.created_at
    ) order by i.created_at desc) from public.organization_invitations i
      where i.organization_id = p_organization_id), '[]'::jsonb)
  );
end;
$$;
revoke all on function public.merchant_list_team(uuid) from public, anon;
grant execute on function public.merchant_list_team(uuid) to authenticated;

create function public.create_team_invitation(
  p_organization_id uuid, p_email text, p_role text, p_expires_at timestamptz default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid(); clean_email text := lower(trim(coalesce(p_email, '')));
  raw_token text; invitation_id uuid; expires timestamptz := coalesce(p_expires_at, now() + interval '7 days');
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if clean_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' or char_length(clean_email) > 254
    or p_role not in ('admin', 'staff') or expires <= now() or expires > now() + interval '30 days' then
    raise exception 'Invalid team invitation';
  end if;
  if exists (select 1 from public.organization_members m join auth.users u on u.id = m.user_id
    where m.organization_id = p_organization_id and lower(u.email) = clean_email) then
    raise exception 'This person is already a workspace member';
  end if;
  raw_token := encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text || clock_timestamp()::text || random()::text, 'UTF8')), 'hex');
  update public.organization_invitations set status = 'revoked'
  where organization_id = p_organization_id and email = clean_email and status = 'pending';
  insert into public.organization_invitations (organization_id, email, role, token_hash, invited_by, expires_at)
  values (p_organization_id, clean_email, p_role, public.commerce_token_hash(raw_token), caller, expires)
  returning id into invitation_id;
  return jsonb_build_object('invitation_id', invitation_id, 'token', raw_token, 'expires_at', expires);
end;
$$;
revoke all on function public.create_team_invitation(uuid, text, text, timestamptz) from public, anon;
grant execute on function public.create_team_invitation(uuid, text, text, timestamptz) to authenticated;

create function public.accept_team_invitation(p_token text) returns uuid language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid(); invite public.organization_invitations%rowtype; caller_email text; org_name text;
begin
  if caller is null or not exists (select 1 from auth.users u where u.id = caller and u.email_confirmed_at is not null) then
    raise exception 'A verified account is required';
  end if;
  if char_length(coalesce(p_token, '')) <> 64 or p_token !~ '^[0-9a-f]+$' then raise exception 'Invalid invitation token'; end if;
  select * into invite from public.organization_invitations
  where token_hash = public.commerce_token_hash(p_token) for update;
  if not found or invite.status <> 'pending' or invite.expires_at <= now() then raise exception 'Invitation is invalid or expired'; end if;
  select lower(email) into caller_email from auth.users where id = caller;
  if caller_email is distinct from invite.email then raise exception 'This invitation belongs to a different email address'; end if;
  if not exists (select 1 from public.organization_members m where m.organization_id = invite.organization_id and m.user_id = caller) then
    insert into public.organization_members (organization_id, user_id, role) values (invite.organization_id, caller, invite.role);
  end if;
  update public.organization_invitations set status = 'accepted', accepted_by = caller, accepted_at = now() where id = invite.id;
  if not exists (select 1 from public.initial_merchant_onboardings o where o.user_id = caller) then
    select name into org_name from public.organizations where id = invite.organization_id;
    insert into public.initial_merchant_onboardings (user_id, organization_id, initial_business_name) values (caller, invite.organization_id, org_name);
  end if;
  return invite.organization_id;
end;
$$;
revoke all on function public.accept_team_invitation(text) from public, anon;
grant execute on function public.accept_team_invitation(text) to authenticated;

create function public.revoke_team_invitation(p_invitation_id uuid, p_organization_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  update public.organization_invitations set status = 'revoked' where id = p_invitation_id and organization_id = p_organization_id and status = 'pending';
  if not found then raise exception 'Pending invitation not found'; end if;
end;
$$;
revoke all on function public.revoke_team_invitation(uuid, uuid) from public, anon;
grant execute on function public.revoke_team_invitation(uuid, uuid) to authenticated;

create function public.update_team_member_role(p_organization_id uuid, p_user_id uuid, p_role text) returns void
language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid(); caller_role text; target_role text; owner_count integer;
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if p_role not in ('owner', 'admin', 'staff') then raise exception 'Invalid workspace role'; end if;
  select role into caller_role from public.organization_members where organization_id = p_organization_id and user_id = caller;
  select role into target_role from public.organization_members where organization_id = p_organization_id and user_id = p_user_id for update;
  if target_role is null then raise exception 'Workspace member not found'; end if;
  if (target_role = 'owner' or p_role = 'owner') and caller_role <> 'owner' then
    raise exception 'Only the workspace owner can manage owner access';
  end if;
  if target_role = 'owner' and p_role <> 'owner' then
    select count(*) into owner_count from public.organization_members where organization_id = p_organization_id and role = 'owner';
    if owner_count <= 1 then raise exception 'The last workspace owner cannot be demoted'; end if;
  end if;
  update public.organization_members set role = p_role where organization_id = p_organization_id and user_id = p_user_id;
end;
$$;
revoke all on function public.update_team_member_role(uuid, uuid, text) from public, anon;
grant execute on function public.update_team_member_role(uuid, uuid, text) to authenticated;

create function public.revoke_team_member(p_organization_id uuid, p_user_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid(); caller_role text; target_role text; owner_count integer;
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if p_user_id = caller then raise exception 'You cannot revoke your own access; ask another owner or admin'; end if;
  select role into caller_role from public.organization_members where organization_id = p_organization_id and user_id = caller;
  select role into target_role from public.organization_members where organization_id = p_organization_id and user_id = p_user_id for update;
  if target_role is null then raise exception 'Workspace member not found'; end if;
  if target_role = 'owner' and caller_role <> 'owner' then raise exception 'Only the workspace owner can revoke owner access'; end if;
  if target_role = 'owner' then
    select count(*) into owner_count from public.organization_members where organization_id = p_organization_id and role = 'owner';
    if owner_count <= 1 then raise exception 'The last workspace owner cannot be revoked'; end if;
  end if;
  delete from public.organization_members where organization_id = p_organization_id and user_id = p_user_id;
end;
$$;
revoke all on function public.revoke_team_member(uuid, uuid) from public, anon;
grant execute on function public.revoke_team_member(uuid, uuid) to authenticated;

-- Generic, merchant-owned outbound integrations. Only curated metadata is
-- readable by members; encrypted secrets and event details are service-role only.
create table public.merchant_integrations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  provider_key text not null check (provider_key in ('custom_webhook', 'analytics_webhook', 'shipping_webhook')),
  display_name text not null check (char_length(trim(display_name)) between 2 and 100),
  category text not null check (category in ('webhook', 'analytics', 'shipping')),
  endpoint_url text not null check (char_length(endpoint_url) between 8 and 2048 and endpoint_url ~ '^https://'),
  configuration jsonb not null default '{}'::jsonb check (jsonb_typeof(configuration) = 'object'),
  credentials_encrypted jsonb not null default '{}'::jsonb check (jsonb_typeof(credentials_encrypted) = 'object'),
  credential_hint text not null default '',
  status text not null default 'disconnected' check (status in ('disconnected', 'pending', 'connected', 'error')),
  enabled boolean not null default false,
  last_test_at timestamptz,
  last_test_result text,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, provider_key),
  unique (id, organization_id),
  check (not enabled or credentials_encrypted <> '{}'::jsonb),
  check (status <> 'connected' or last_test_at is not null)
);
create index merchant_integrations_org_idx on public.merchant_integrations(organization_id, created_at desc);
alter table public.merchant_integrations enable row level security;
revoke all on public.merchant_integrations from public, anon, authenticated;

create table public.merchant_integration_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  integration_id uuid not null,
  event_type text not null,
  status text not null check (status in ('succeeded', 'failed')),
  response_code integer,
  message text not null default '' check (char_length(message) <= 500),
  created_at timestamptz not null default now(),
  foreign key (integration_id, organization_id) references public.merchant_integrations(id, organization_id) on delete cascade
);
create index merchant_integration_events_org_idx on public.merchant_integration_events(organization_id, created_at desc);
alter table public.merchant_integration_events enable row level security;
revoke all on public.merchant_integration_events from public, anon, authenticated;

create function public.merchant_list_integrations(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.commerce_assert_org_member(p_organization_id);
  return jsonb_build_object(
    'integrations', coalesce((select jsonb_agg(jsonb_build_object(
      'id', i.id, 'provider_key', i.provider_key, 'display_name', i.display_name, 'category', i.category,
      'endpoint_url', i.endpoint_url, 'configuration', i.configuration, 'status', i.status, 'enabled', i.enabled,
      'credential_hint', i.credential_hint, 'last_test_at', i.last_test_at, 'last_test_result', i.last_test_result,
      'updated_at', i.updated_at
    ) order by i.created_at) from public.merchant_integrations i where i.organization_id = p_organization_id), '[]'::jsonb),
    'events', coalesce((select jsonb_agg(jsonb_build_object(
      'id', e.id, 'integration_id', e.integration_id, 'event_type', e.event_type, 'status', e.status,
      'response_code', e.response_code, 'message', e.message, 'created_at', e.created_at
    ) order by e.created_at desc) from public.merchant_integration_events e
      join public.merchant_integrations i on i.id = e.integration_id and i.organization_id = e.organization_id
      where e.organization_id = p_organization_id limit 50), '[]'::jsonb)
  );
end;
$$;
revoke all on function public.merchant_list_integrations(uuid) from public, anon;
grant execute on function public.merchant_list_integrations(uuid) to authenticated;

create function public.save_merchant_integration(
  p_organization_id uuid, p_integration_id uuid, p_provider_key text, p_display_name text, p_category text,
  p_endpoint_url text, p_configuration jsonb, p_enabled boolean, p_credentials_encrypted jsonb,
  p_credential_hint text, p_actor_user_id uuid
) returns uuid language plpgsql security definer set search_path = '' as $$
declare saved_id uuid; existing public.merchant_integrations%rowtype;
begin
  if p_actor_user_id is null or not exists (select 1 from public.organization_members m
    where m.organization_id = p_organization_id and m.user_id = p_actor_user_id and m.role in ('owner', 'admin')) then
    raise exception 'Only an owner/admin can manage integrations';
  end if;
  if p_provider_key not in ('custom_webhook', 'analytics_webhook', 'shipping_webhook')
    or p_category not in ('webhook', 'analytics', 'shipping')
    or char_length(trim(coalesce(p_display_name, ''))) not between 2 and 100
    or char_length(coalesce(p_endpoint_url, '')) not between 8 and 2048 or p_endpoint_url !~ '^https://'
    or p_configuration is null or jsonb_typeof(p_configuration) <> 'object'
    or p_credentials_encrypted is null or jsonb_typeof(p_credentials_encrypted) <> 'object' then
    raise exception 'Invalid integration configuration';
  end if;
  if p_integration_id is not null then
    select * into existing from public.merchant_integrations where id = p_integration_id and organization_id = p_organization_id for update;
    if not found then raise exception 'Integration not found'; end if;
    if existing.provider_key <> p_provider_key then raise exception 'Integration provider cannot be changed'; end if;
  end if;
  insert into public.merchant_integrations (
    organization_id, provider_key, display_name, category, endpoint_url, configuration, enabled,
    credentials_encrypted, credential_hint, status, created_by, updated_by
  ) values (
    p_organization_id, p_provider_key, trim(p_display_name), p_category, p_endpoint_url,
    p_configuration, coalesce(p_enabled, false), p_credentials_encrypted, left(coalesce(p_credential_hint, ''), 80),
    case when coalesce(p_enabled, false) then 'pending' else 'disconnected' end, p_actor_user_id, p_actor_user_id
  ) on conflict (organization_id, provider_key) do update set
    display_name = excluded.display_name, category = excluded.category, endpoint_url = excluded.endpoint_url,
    configuration = excluded.configuration, enabled = excluded.enabled, credentials_encrypted = excluded.credentials_encrypted,
    credential_hint = excluded.credential_hint, status = case when excluded.enabled then 'pending' else 'disconnected' end,
    updated_by = excluded.updated_by, updated_at = now()
  returning id into saved_id;
  return saved_id;
end;
$$;
revoke all on function public.save_merchant_integration(uuid, uuid, text, text, text, text, jsonb, boolean, jsonb, text, uuid) from public, anon, authenticated;
grant execute on function public.save_merchant_integration(uuid, uuid, text, text, text, text, jsonb, boolean, jsonb, text, uuid) to service_role;

create function public.get_merchant_integration_credentials(p_integration_id uuid, p_actor_user_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare i public.merchant_integrations%rowtype;
begin
  if p_actor_user_id is null or not exists (select 1 from public.organization_members m
    where m.organization_id = (select organization_id from public.merchant_integrations where id = p_integration_id)
      and m.user_id = p_actor_user_id and m.role in ('owner', 'admin')) then
    raise exception 'Integration access denied';
  end if;
  select * into i from public.merchant_integrations where id = p_integration_id;
  if not found then raise exception 'Integration not found'; end if;
  return jsonb_build_object('organization_id', i.organization_id, 'provider_key', i.provider_key,
    'endpoint_url', i.endpoint_url, 'credentials_encrypted', i.credentials_encrypted, 'enabled', i.enabled);
end;
$$;
revoke all on function public.get_merchant_integration_credentials(uuid, uuid) from public, anon, authenticated;
grant execute on function public.get_merchant_integration_credentials(uuid, uuid) to service_role;

create function public.record_merchant_integration_test(
  p_integration_id uuid, p_actor_user_id uuid, p_ok boolean, p_response_code integer, p_message text
) returns void language plpgsql security definer set search_path = '' as $$
declare i public.merchant_integrations%rowtype;
begin
  select * into i from public.merchant_integrations where id = p_integration_id for update;
  if not found then raise exception 'Integration not found'; end if;
  if p_actor_user_id is null or not exists (select 1 from public.organization_members m
    where m.organization_id = i.organization_id and m.user_id = p_actor_user_id and m.role in ('owner', 'admin')) then
    raise exception 'Integration access denied';
  end if;
  update public.merchant_integrations set status = case when coalesce(p_ok, false) and i.enabled then 'connected' else 'error' end,
    last_test_at = now(), last_test_result = left(coalesce(p_message, ''), 500), updated_by = p_actor_user_id, updated_at = now()
  where id = i.id;
  insert into public.merchant_integration_events (organization_id, integration_id, event_type, status, response_code, message)
  values (i.organization_id, i.id, 'connection_test', case when coalesce(p_ok, false) then 'succeeded' else 'failed' end,
    p_response_code, left(coalesce(p_message, ''), 500));
end;
$$;
revoke all on function public.record_merchant_integration_test(uuid, uuid, boolean, integer, text) from public, anon, authenticated;
grant execute on function public.record_merchant_integration_test(uuid, uuid, boolean, integer, text) to service_role;

create function public.delete_merchant_integration(p_integration_id uuid, p_actor_user_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare org_id uuid;
begin
  select organization_id into org_id from public.merchant_integrations where id = p_integration_id;
  if org_id is null then raise exception 'Integration not found'; end if;
  if p_actor_user_id is null or not exists (select 1 from public.organization_members m
    where m.organization_id = org_id and m.user_id = p_actor_user_id and m.role in ('owner', 'admin')) then
    raise exception 'Integration access denied';
  end if;
  delete from public.merchant_integrations where id = p_integration_id;
end;
$$;
revoke all on function public.delete_merchant_integration(uuid, uuid) from public, anon, authenticated;
grant execute on function public.delete_merchant_integration(uuid, uuid) to service_role;

-- Expenses are merchant-entered accounting records, never represented as provider payouts.
create table public.merchant_expenses (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  category text not null check (category in ('software', 'shipping', 'marketing', 'contractor', 'inventory', 'other')),
  description text not null check (char_length(trim(description)) between 1 and 200),
  amount_minor bigint not null check (amount_minor > 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  expense_date date not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  receipt_url text check (receipt_url is null or (char_length(receipt_url) <= 2048 and receipt_url ~ '^https://')),
  notes text not null default '' check (char_length(notes) <= 1000),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id)
);
create index merchant_expenses_org_date_idx on public.merchant_expenses(organization_id, expense_date desc);
alter table public.merchant_expenses enable row level security;
create policy "organization managers read expenses" on public.merchant_expenses for select to authenticated
  using (public.commerce_is_org_manager(organization_id));
revoke all on public.merchant_expenses from public, anon, authenticated;
grant select on public.merchant_expenses to authenticated;

create function public.save_merchant_expense(
  p_expense_id uuid, p_organization_id uuid, p_category text, p_description text, p_amount_minor bigint,
  p_currency text, p_expense_date date, p_receipt_url text, p_notes text
) returns uuid language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid(); saved_id uuid;
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if p_category not in ('software', 'shipping', 'marketing', 'contractor', 'inventory', 'other')
    or char_length(trim(coalesce(p_description, ''))) not between 1 and 200 or coalesce(p_amount_minor, 0) <= 0
    or upper(trim(coalesce(p_currency, ''))) !~ '^[A-Z]{3}$' or p_expense_date is null
    or char_length(coalesce(p_notes, '')) > 1000
    or (nullif(trim(coalesce(p_receipt_url, '')), '') is not null and (char_length(p_receipt_url) > 2048 or p_receipt_url !~ '^https://')) then
    raise exception 'Invalid expense record';
  end if;
  if p_expense_id is null then
    insert into public.merchant_expenses (organization_id, category, description, amount_minor, currency, expense_date, receipt_url, notes, created_by, updated_by)
    values (p_organization_id, p_category, trim(p_description), p_amount_minor, upper(trim(p_currency)), p_expense_date,
      nullif(trim(coalesce(p_receipt_url, '')), ''), coalesce(p_notes, ''), caller, caller) returning id into saved_id;
  else
    update public.merchant_expenses set category = p_category, description = trim(p_description), amount_minor = p_amount_minor,
      currency = upper(trim(p_currency)), expense_date = p_expense_date, receipt_url = nullif(trim(coalesce(p_receipt_url, '')), ''),
      notes = coalesce(p_notes, ''), updated_by = caller, updated_at = now()
    where id = p_expense_id and organization_id = p_organization_id and status = 'pending' returning id into saved_id;
    if saved_id is null then raise exception 'Pending expense not found'; end if;
  end if;
  return saved_id;
end;
$$;
revoke all on function public.save_merchant_expense(uuid, uuid, text, text, bigint, text, date, text, text) from public, anon;
grant execute on function public.save_merchant_expense(uuid, uuid, text, text, bigint, text, date, text, text) to authenticated;

create function public.set_merchant_expense_status(p_expense_id uuid, p_organization_id uuid, p_status text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if p_status not in ('pending', 'approved', 'rejected') then raise exception 'Invalid expense status'; end if;
  update public.merchant_expenses set status = p_status, updated_by = auth.uid(), updated_at = now()
  where id = p_expense_id and organization_id = p_organization_id;
  if not found then raise exception 'Expense not found'; end if;
end;
$$;
revoke all on function public.set_merchant_expense_status(uuid, uuid, text) from public, anon;
grant execute on function public.set_merchant_expense_status(uuid, uuid, text) to authenticated;

create function public.delete_merchant_expense(p_expense_id uuid, p_organization_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  delete from public.merchant_expenses where id = p_expense_id and organization_id = p_organization_id and status = 'pending';
  if not found then raise exception 'Pending expense not found'; end if;
end;
$$;
revoke all on function public.delete_merchant_expense(uuid, uuid) from public, anon;
grant execute on function public.delete_merchant_expense(uuid, uuid) to authenticated;
