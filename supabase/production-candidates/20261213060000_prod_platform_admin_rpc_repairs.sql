-- Production-specific candidate for VENDORA-PROD, pending explicit approval.
-- Repairs only two already-present Platform Admin RPC definitions. This is
-- intentionally independent of DEV migrations 300/400/500: it does not create
-- the domain RPC/table, change product RLS, modify platform roles, or touch data.

create or replace function public.platform_search_users(p_query text default null,p_limit integer default 50)
returns table(user_id uuid,email text,display_name text,email_verified boolean,account_status text,created_at timestamptz,platform_role text,memberships jsonb)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.platform_require_admin();
  return query
    select u.id,u.email::text,p.display_name,(u.email_confirmed_at is not null),
      coalesce(c.status,'active'),u.created_at,a.platform_role,
      (select coalesce(jsonb_agg(jsonb_build_object('organization_id',o.id,'organization_name',o.name,'role',m.role) order by o.name),'[]'::jsonb)
       from public.organization_members m
       join public.organizations o on o.id=m.organization_id
       where m.user_id=u.id)
    from auth.users u
    left join public.user_profiles p on p.id=u.id
    left join public.platform_user_controls c on c.user_id=u.id
    left join public.platform_admins a on a.user_id=u.id and a.active
    where nullif(trim(p_query),'') is null
      or u.email ilike '%'||trim(p_query)||'%'
      or p.display_name ilike '%'||trim(p_query)||'%'
    order by u.created_at desc
    limit least(greatest(coalesce(p_limit,50),1),100);
end;
$$;
revoke all on function public.platform_search_users(text,integer) from public,anon;
grant execute on function public.platform_search_users(text,integer) to authenticated;

create or replace function public.platform_integrations_overview()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
  perform public.platform_require_admin();
  select jsonb_build_object(
    'connections',(select count(*) from public.supplier_connections),
    'verified_connections',(select count(*) from public.supplier_connections where status='connected' and verified_at is not null and enabled),
    'by_provider',(select coalesce(jsonb_agg(jsonb_build_object('provider_key',provider_key,'connections',connection_count,'connected',verified_count) order by provider_key),'[]'::jsonb)
      from (
        select provider_key,count(*) as connection_count,
          count(*) filter(where status='connected' and verified_at is not null and enabled) as verified_count
        from public.supplier_connections group by provider_key
      ) providers),
    'recent_syncs',(select coalesce(jsonb_agg(jsonb_build_object('id',sr.id,'provider_key',sc.provider_key,'operation',sr.operation,'status',sr.status,'safe_error',sr.safe_error,'started_at',sr.started_at) order by sr.started_at desc),'[]'::jsonb)
      from (select * from public.supplier_sync_runs order by started_at desc limit 25) sr
      join public.supplier_connections sc on sc.id=sr.connection_id),
    'webhook_processing','not_implemented',
    'automatic_sync','disabled_by_default'
  ) into result;
  return result;
end;
$$;
revoke all on function public.platform_integrations_overview() from public,anon;
grant execute on function public.platform_integrations_overview() to authenticated;
