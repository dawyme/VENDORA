-- One publish flow: private store-detail drafts, published together with the theme draft.
create table public.store_change_drafts (
  store_id uuid primary key,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null, slug text not null, description text not null default '', logo_url text,
  seo_title text not null default '', seo_description text not null default '',
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  foreign key (store_id, organization_id) references public.stores(id, organization_id) on delete cascade
);
alter table public.store_change_drafts enable row level security;
revoke all on public.store_change_drafts from public, anon, authenticated;
grant select on public.store_change_drafts to authenticated;
create policy "organization members read their store drafts" on public.store_change_drafts for select to authenticated using (
  public.platform_user_is_active() and public.platform_organization_is_active(organization_id)
  and exists (select 1 from public.organization_members m where m.organization_id = store_change_drafts.organization_id and m.user_id = (select auth.uid()))
);

create function public.save_store_draft(p_store_id uuid, p_name text, p_slug text, p_description text, p_logo_url text, p_seo_title text, p_seo_description text) returns void
language plpgsql security definer set search_path = '' as $$
declare organization uuid := public.theme_require_manager(p_store_id);
begin
  if p_name is null or char_length(trim(p_name)) not between 2 and 100
    or p_slug is null or p_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' or char_length(p_slug) not between 3 and 48
    or coalesce(char_length(p_description), 0) > 1000
    or (p_logo_url is not null and (char_length(p_logo_url) > 2048 or p_logo_url !~ '^https://'))
    or coalesce(char_length(p_seo_title), 0) > 70 or coalesce(char_length(p_seo_description), 0) > 200
  then raise exception 'Invalid store configuration'; end if;
  if exists (select 1 from public.stores s where s.slug = p_slug and s.id <> p_store_id) then raise exception 'Store URL is not available'; end if;
  insert into public.store_change_drafts (store_id, organization_id, name, slug, description, logo_url, seo_title, seo_description, updated_by)
  values (p_store_id, organization, trim(p_name), p_slug, coalesce(p_description, ''), p_logo_url, coalesce(p_seo_title, ''), coalesce(p_seo_description, ''), auth.uid())
  on conflict (store_id) do update set name = excluded.name, slug = excluded.slug, description = excluded.description, logo_url = excluded.logo_url,
    seo_title = excluded.seo_title, seo_description = excluded.seo_description, updated_by = excluded.updated_by, updated_at = now();
end;
$$;

create function public.publish_store_changes(p_store_id uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare organization uuid := public.theme_require_manager(p_store_id); changed boolean := false;
begin
  update public.stores s set name = d.name, slug = d.slug, description = d.description, logo_url = d.logo_url,
    seo_title = d.seo_title, seo_description = d.seo_description, updated_at = now()
  from public.store_change_drafts d
  where d.store_id = p_store_id and d.organization_id = organization and s.id = d.store_id;
  if found then
    changed := true;
    delete from public.store_change_drafts where store_id = p_store_id;
  end if;
  if exists (select 1 from public.merchant_theme_drafts t where t.store_id = p_store_id and t.organization_id = organization and t.status = 'draft') then
    perform public.merchant_publish_theme(p_store_id);
    changed := true;
  end if;
  return changed;
end;
$$;

revoke all on function public.save_store_draft(uuid, text, text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.publish_store_changes(uuid) from public, anon, authenticated;
grant execute on function public.save_store_draft(uuid, text, text, text, text, text, text) to authenticated;
grant execute on function public.publish_store_changes(uuid) to authenticated;
