-- Personal account profiles. Separate from merchant_profiles.
create table public.user_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint user_profiles_display_name_length
    check (display_name is null or char_length(trim(display_name)) between 1 and 100),
  constraint user_profiles_avatar_url_length
    check (avatar_url is null or char_length(avatar_url) <= 2048)
);

alter table public.user_profiles enable row level security;

create policy "users read their own profile"
  on public.user_profiles
  for select
  to authenticated
  using (id = (select auth.uid()));

create policy "users update their own profile"
  on public.user_profiles
  for update
  to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- Remove all inherited/default client privileges before granting narrowly.
revoke all on public.user_profiles from public, anon, authenticated;
grant select on public.user_profiles to authenticated;
grant update (display_name, avatar_url) on public.user_profiles to authenticated;

-- Keep updated_at under database control.
create function public.set_user_profile_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function public.set_user_profile_updated_at() from public, anon, authenticated;

create trigger user_profiles_set_updated_at
before update on public.user_profiles
for each row
execute function public.set_user_profile_updated_at();

-- Create a private profile for each newly registered Auth user.
-- Metadata is used only for an optional display name, never for permissions.
create function public.handle_new_user_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  candidate_name text;
begin
  candidate_name := nullif(
    left(trim(coalesce(new.raw_user_meta_data ->> 'display_name', '')), 100),
    ''
  );

  insert into public.user_profiles (id, display_name)
  values (new.id, candidate_name);

  return new;
end;
$$;

revoke all on function public.handle_new_user_profile() from public, anon, authenticated;

-- Backfill profiles for Auth users who already existed before this migration.
insert into public.user_profiles (id, display_name)
select
  id,
  nullif(left(trim(coalesce(raw_user_meta_data ->> 'display_name', '')), 100), '')
from auth.users
on conflict (id) do nothing;


create trigger on_auth_user_created_profile
after insert on auth.users
for each row
execute function public.handle_new_user_profile();
