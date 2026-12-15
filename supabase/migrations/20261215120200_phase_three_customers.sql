-- Phase 3 (3/4): Minimal organization-scoped customer records.
-- Strict database/RPC PII boundary: ONLY owner/admin may read, create, edit, or archive customers.
-- Staff roles have zero access to customer email, phone, shipping addresses, or private notes.

create function public.commerce_valid_shipping_address(p_address jsonb)
returns boolean
language plpgsql immutable set search_path = '' as $$
declare
  k text;
  v jsonb;
begin
  if p_address is null or jsonb_typeof(p_address) <> 'object' then
    return false;
  end if;
  for k, v in select key, value from jsonb_each(p_address) loop
    if k not in ('line1', 'line2', 'city', 'region', 'postal_code', 'country') then
      return false;
    end if;
    if jsonb_typeof(v) <> 'string' or char_length(v #>> '{}') > 160 then
      return false;
    end if;
  end loop;
  return true;
end;
$$;
revoke all on function public.commerce_valid_shipping_address(jsonb) from public, anon, authenticated;

create table public.customers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  full_name text not null check (char_length(trim(full_name)) between 1 and 120),
  email text check (
    email is null
    or (
      email = lower(trim(email))
      and char_length(email) between 3 and 254
      and email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
    )
  ),
  phone text check (
    phone is null
    or (
      char_length(trim(phone)) between 5 and 32
      and phone ~ '^[+0-9() ./-]+$'
    )
  ),
  shipping_address jsonb not null default '{}'::jsonb check (public.commerce_valid_shipping_address(shipping_address)),
  notes text not null default '' check (char_length(notes) <= 1000),
  status text not null default 'active' check (status in ('active', 'archived')),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id)
);
create unique index customers_org_email_uidx on public.customers(organization_id, lower(email)) where email is not null;
create index customers_org_status_created_idx on public.customers(organization_id, status, created_at desc);
create index customers_org_name_idx on public.customers(organization_id, lower(full_name));

alter table public.customers enable row level security;
-- Strict manager-only policy: staff accounts cannot read any customer row or PII.
create policy "organization managers read customers" on public.customers
  for select to authenticated using (public.commerce_is_org_manager(organization_id));
revoke all on public.customers from public, anon, authenticated;
grant select on public.customers to authenticated;

create function public.save_customer(
  p_customer_id uuid,
  p_organization_id uuid,
  p_full_name text,
  p_email text,
  p_phone text,
  p_shipping_address jsonb,
  p_notes text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  clean_name text := trim(coalesce(p_full_name, ''));
  clean_email text := nullif(lower(trim(coalesce(p_email, ''))), '');
  clean_phone text := nullif(trim(coalesce(p_phone, '')), '');
  clean_address jsonb := coalesce(p_shipping_address, '{}'::jsonb);
  clean_notes text := trim(coalesce(p_notes, ''));
  saved_id uuid;
begin
  perform public.commerce_assert_org_manager(p_organization_id);

  if char_length(clean_name) not between 1 and 120 then
    raise exception 'Customer name must be between 1 and 120 characters';
  end if;
  if clean_email is not null and (char_length(clean_email) not between 3 and 254 or clean_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$') then
    raise exception 'Enter a valid email address';
  end if;
  if clean_phone is not null and (char_length(clean_phone) not between 5 and 32 or clean_phone !~ '^[+0-9() ./-]+$') then
    raise exception 'Enter a valid phone number';
  end if;
  if not public.commerce_valid_shipping_address(clean_address) then
    raise exception 'Shipping address contains unsupported fields or values';
  end if;
  if char_length(clean_notes) > 1000 then
    raise exception 'Notes must be 1,000 characters or fewer';
  end if;

  if p_customer_id is null then
    insert into public.customers (
      organization_id, full_name, email, phone, shipping_address, notes, status, created_by, updated_by
    ) values (
      p_organization_id, clean_name, clean_email, clean_phone, clean_address, clean_notes, 'active', caller, caller
    )
    returning id into saved_id;

    insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (
      p_organization_id, caller, 'customer.created', 'customer', saved_id,
      jsonb_build_object(
        'has_email', clean_email is not null,
        'has_phone', clean_phone is not null,
        'has_address', clean_address <> '{}'::jsonb
      )
    );
  else
    update public.customers
    set full_name = clean_name,
        email = clean_email,
        phone = clean_phone,
        shipping_address = clean_address,
        notes = clean_notes,
        updated_by = caller,
        updated_at = now()
    where id = p_customer_id and organization_id = p_organization_id
    returning id into saved_id;

    if saved_id is null then
      raise exception 'Customer not found';
    end if;

    insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (
      p_organization_id, caller, 'customer.updated', 'customer', saved_id,
      jsonb_build_object(
        'has_email', clean_email is not null,
        'has_phone', clean_phone is not null,
        'has_address', clean_address <> '{}'::jsonb
      )
    );
  end if;

  return saved_id;
end;
$$;
revoke all on function public.save_customer(uuid, uuid, text, text, text, jsonb, text) from public, anon;
grant execute on function public.save_customer(uuid, uuid, text, text, text, jsonb, text) to authenticated;

create function public.set_customer_status(
  p_customer_id uuid,
  p_organization_id uuid,
  p_status text
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  old_status text;
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if p_status is null or p_status not in ('active', 'archived') then
    raise exception 'Invalid customer status';
  end if;

  select status into old_status
  from public.customers
  where id = p_customer_id and organization_id = p_organization_id
  for update;

  if not found then
    raise exception 'Customer not found';
  end if;
  if old_status = p_status then
    return;
  end if;

  update public.customers
  set status = p_status, updated_by = caller, updated_at = now()
  where id = p_customer_id and organization_id = p_organization_id;

  insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (
    p_organization_id, caller, 'customer.status_changed', 'customer', p_customer_id,
    jsonb_build_object('from', old_status, 'to', p_status)
  );
end;
$$;
revoke all on function public.set_customer_status(uuid, uuid, text) from public, anon;
grant execute on function public.set_customer_status(uuid, uuid, text) to authenticated;
