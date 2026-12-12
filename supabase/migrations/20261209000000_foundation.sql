-- Phase 1: private merchant tenancy. No public marketplace access is granted.
create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 2 and 100),
  created_at timestamptz not null default now()
);
create table public.organization_members (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('owner', 'admin', 'staff')),
  created_at timestamptz not null default now(),
  primary key (organization_id, user_id)
);
create index organization_members_user_id_idx on public.organization_members(user_id);
create table public.merchant_profiles (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.organizations enable row level security;
alter table public.organization_members enable row level security;
alter table public.merchant_profiles enable row level security;
-- The membership policy is deliberately non-recursive. No direct client writes are allowed.
create policy "members see their own memberships" on public.organization_members for select to authenticated using (user_id = (select auth.uid()));
create policy "members see their organizations" on public.organizations for select to authenticated using (exists (select 1 from public.organization_members m where m.organization_id = organizations.id and m.user_id = (select auth.uid())));
create policy "members see their merchant profile" on public.merchant_profiles for select to authenticated using (exists (select 1 from public.organization_members m where m.organization_id = merchant_profiles.organization_id and m.user_id = (select auth.uid())));
-- Supabase default privileges can grant TRUNCATE, REFERENCES and TRIGGER as well as
-- DML. RLS does not protect TRUNCATE, so revoke ALL before granting only SELECT.
revoke all on public.organizations, public.organization_members, public.merchant_profiles from public, anon, authenticated;
grant select on public.organizations, public.organization_members, public.merchant_profiles to authenticated;

-- Atomic owner onboarding; the lock prevents concurrent duplicate submissions for one user.
create function public.create_merchant_organization(business_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare new_id uuid; caller uuid := auth.uid();
begin
  if caller is null or not exists (select 1 from auth.users where id = caller and email_confirmed_at is not null) then
    raise exception 'A verified account is required';
  end if;
  if business_name is null or char_length(trim(business_name)) not between 2 and 100 then
    raise exception 'Invalid business name';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(caller::text, 0));
  if exists (select 1 from public.organization_members where user_id = caller) then
    raise exception 'An organization already exists';
  end if;
  insert into public.organizations(name) values (trim(business_name)) returning id into new_id;
  insert into public.organization_members(organization_id, user_id, role) values (new_id, caller, 'owner');
  insert into public.merchant_profiles(organization_id) values (new_id);
  return new_id;
end;
$$;
revoke all on function public.create_merchant_organization(text) from public, anon;
grant execute on function public.create_merchant_organization(text) to authenticated;
