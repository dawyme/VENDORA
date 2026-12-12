-- Do not guess which existing organization represents a user's initial business.
-- An existing installation with memberships requires a separately reviewed reconciliation.
do $$
begin
  -- Hold writers until the migration transaction completes; also quiesce writes
  -- operationally before running the migration.
  lock table public.organization_members in share row exclusive mode;
  if exists (select 1 from public.organization_members) then
    raise exception 'Existing memberships require reviewed onboarding reconciliation before migration';
  end if;
end;
$$;

create table public.initial_merchant_onboardings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  organization_id uuid not null unique references public.organizations(id) on delete restrict,
  initial_business_name text not null check (char_length(trim(initial_business_name)) between 2 and 100),
  created_at timestamptz not null default now()
);
alter table public.initial_merchant_onboardings enable row level security;
create policy "users see their authorized onboarding" on public.initial_merchant_onboardings
  for select to authenticated using (
    user_id = (select auth.uid()) and exists (
      select 1 from public.organization_members m
      where m.user_id = (select auth.uid()) and m.organization_id = initial_merchant_onboardings.organization_id
    )
  );
revoke all on public.initial_merchant_onboardings from public, anon, authenticated;
grant select on public.initial_merchant_onboardings to authenticated;

-- No membership-wide uniqueness: invitations and future organizations remain possible.
-- A conflict on the onboarding PK is retried by the client in a NEW transaction.
create or replace function public.create_merchant_organization(business_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  normalized_name text := trim(business_name);
  existing public.initial_merchant_onboardings%rowtype;
  new_id uuid;
  violated_constraint text;
begin
  if caller is null or not exists (select 1 from auth.users where id = caller and email_confirmed_at is not null) then
    raise exception 'A verified account is required';
  end if;
  if normalized_name is null or char_length(normalized_name) not between 2 and 100 then
    raise exception 'Invalid business name';
  end if;

  select * into existing from public.initial_merchant_onboardings where user_id = caller;
  if found then
    if not exists (select 1 from public.organization_members where organization_id = existing.organization_id and user_id = caller) then
      raise exception using errcode = 'P1003', message = 'Initial business is no longer accessible';
    end if;
    if existing.initial_business_name <> normalized_name then
      raise exception using errcode = 'P1002', message = 'Initial onboarding already completed with different business details';
    end if;
    return existing.organization_id;
  end if;

  insert into public.organizations(name) values (normalized_name) returning id into new_id;
  insert into public.organization_members(organization_id, user_id, role) values (new_id, caller, 'owner');
  insert into public.merchant_profiles(organization_id) values (new_id);
  begin
    insert into public.initial_merchant_onboardings(user_id, organization_id, initial_business_name)
      values (caller, new_id, normalized_name);
  exception when unique_violation then
    get stacked diagnostics violated_constraint = constraint_name;
    if violated_constraint = 'initial_merchant_onboardings_pkey' then
      raise exception using errcode = 'P1001', message = 'Concurrent onboarding: retry in a new transaction';
    end if;
    raise;
  end;
  return new_id;
end;
$$;
revoke all on function public.create_merchant_organization(text) from public, anon, authenticated;
grant execute on function public.create_merchant_organization(text) to authenticated;
