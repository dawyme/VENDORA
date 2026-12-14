-- Fail closed for direct save_store RPC calls when plan entitlement enforcement
-- is missing. This does not delete or restrict existing stores and intentionally
-- skips the entitlement check for updates. The organization lock and usage check
-- protect this RPC even without migration 600; its trigger remains defense-in-depth
-- for other privileged insert paths when installed.
create or replace function public.save_store(
  p_store_id uuid,
  p_organization_id uuid,
  p_name text,
  p_slug text,
  p_description text,
  p_logo_url text,
  p_primary_color text,
  p_accent_color text,
  p_theme_key text,
  p_homepage_sections jsonb,
  p_seo_title text,
  p_seo_description text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  saved_id uuid;
  plan_summary jsonb;
  store_limit integer;
  store_usage bigint;
begin
  if caller is null or not public.platform_user_is_active()
    or not public.platform_organization_is_active(p_organization_id)
    or not exists (
      select 1 from public.organization_members m
      where m.organization_id = p_organization_id and m.user_id = caller and m.role in ('owner', 'admin')
    ) then raise exception 'Store management permission required'; end if;

  -- Do not gate edits: merchants must retain access to their existing records.
  -- Dynamic SQL lets this guard be installed on legacy Production schemas where
  -- migration 600 (and merchant_plan_summary) is intentionally absent.
  if p_store_id is null then
    -- Serialize all insert attempts for this tenant even if migration 600's
    -- trigger is absent; the same lock is also used by that trigger.
    perform 1 from public.organizations o where o.id = p_organization_id for update;
    if not found then raise exception 'Organization not found'; end if;
    begin
      execute 'select public.merchant_plan_summary()' into plan_summary;
    exception when undefined_function then
      raise exception using errcode = 'P0001', message = 'Plan entitlement enforcement unavailable';
    end;
    if plan_summary is null
      or plan_summary->>'organization_id' is distinct from p_organization_id::text
      or coalesce(jsonb_typeof(plan_summary->'plan'), 'null') <> 'object'
      or nullif(plan_summary #>> '{plan,id}', '') is null
      or nullif(plan_summary #>> '{plan,code}', '') is null
      or coalesce(jsonb_typeof(plan_summary->'limits'), 'null') <> 'object'
      or coalesce(jsonb_typeof(plan_summary #> '{limits,stores}'), 'null') <> 'number' then
      raise exception using errcode = 'P0001', message = 'Plan entitlement enforcement unavailable';
    end if;
    store_limit := nullif(plan_summary #>> '{limits,stores}', '')::integer;
    if store_limit is null or store_limit < 1 then
      raise exception using errcode = 'P0001', message = 'Plan store limit is not configured';
    end if;
    select count(*) into store_usage from public.stores s where s.organization_id = p_organization_id;
    if store_usage >= store_limit then
      raise exception using errcode = 'P0001', message = 'Plan store limit reached';
    end if;
  end if;

  if p_name is null or char_length(trim(p_name)) not between 2 and 100
    or p_slug is null or p_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' or char_length(p_slug) not between 3 and 48
    or coalesce(char_length(p_description), 0) > 1000
    or (p_logo_url is not null and (char_length(p_logo_url) > 2048 or p_logo_url !~ '^https://'))
    or p_primary_color !~ '^#[0-9A-Fa-f]{6}$' or p_accent_color !~ '^#[0-9A-Fa-f]{6}$'
    or p_theme_key not in ('botanical', 'atelier', 'horizon')
    or coalesce(char_length(p_seo_title), 0) > 70 or coalesce(char_length(p_seo_description), 0) > 200
  then raise exception 'Invalid store configuration'; end if;
  if p_homepage_sections is null or jsonb_typeof(p_homepage_sections) <> 'array' then
    raise exception 'Invalid homepage section configuration';
  end if;
  if jsonb_array_length(p_homepage_sections) not between 1 and 8 or exists (
    select 1 from jsonb_array_elements(p_homepage_sections) as section
    where jsonb_typeof(section) <> 'object' or coalesce(section ->> 'type', '') not in ('hero', 'featured-products', 'story', 'newsletter')
  ) then raise exception 'Invalid homepage section configuration'; end if;

  if p_store_id is null then
    insert into public.stores (organization_id, name, slug, description, logo_url, primary_color, accent_color, theme_key, homepage_sections, seo_title, seo_description, created_by)
    values (p_organization_id, trim(p_name), p_slug, coalesce(p_description, ''), p_logo_url, p_primary_color, p_accent_color, p_theme_key, p_homepage_sections, coalesce(p_seo_title, ''), coalesce(p_seo_description, ''), caller)
    returning id into saved_id;
  else
    update public.stores set name = trim(p_name), slug = p_slug, description = coalesce(p_description, ''), logo_url = p_logo_url,
      primary_color = p_primary_color, accent_color = p_accent_color, theme_key = p_theme_key,
      homepage_sections = p_homepage_sections, seo_title = coalesce(p_seo_title, ''), seo_description = coalesce(p_seo_description, ''), updated_at = now()
    where id = p_store_id and organization_id = p_organization_id returning id into saved_id;
    if saved_id is null then raise exception 'Store not found'; end if;
  end if;
  return saved_id;
end;
$$;
revoke all on function public.save_store(uuid, uuid, text, text, text, text, text, text, text, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.save_store(uuid, uuid, text, text, text, text, text, text, text, jsonb, text, text) to authenticated;
