-- One SELECT statement only: submit as a single --read-only CLI request.
-- Output contains metadata; review it privately and never publish credentials.
select jsonb_build_object(
  'database', current_database(),
  'inspecting_role', current_user,
  'transaction_read_only', current_setting('transaction_read_only'),
  'public_relations', coalesce((
    select jsonb_agg(to_jsonb(x) order by x.relname) from (
      select c.relname, c.relkind, c.relrowsecurity, c.relforcerowsecurity,
        pg_catalog.pg_get_userbyid(c.relowner) as owner, c.relacl
      from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where n.nspname='public' and c.relkind in ('r','p','v','m','S','f')
    ) x
  ), '[]'::jsonb),
  'public_policies', coalesce((
    select jsonb_agg(to_jsonb(x) order by x.tablename, x.policyname) from (
      select schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
      from pg_catalog.pg_policies where schemaname='public'
    ) x
  ), '[]'::jsonb),
  'effective_table_privileges', coalesce((
    select jsonb_agg(to_jsonb(x) order by x.relname, x.rolname) from (
      select c.relname, r.rolname,
        has_table_privilege(r.oid,c.oid,'SELECT') as can_select,
        has_table_privilege(r.oid,c.oid,'INSERT') as can_insert,
        has_table_privilege(r.oid,c.oid,'UPDATE') as can_update,
        has_table_privilege(r.oid,c.oid,'DELETE') as can_delete,
        has_table_privilege(r.oid,c.oid,'TRUNCATE') as can_truncate,
        has_table_privilege(r.oid,c.oid,'REFERENCES') as can_reference,
        has_table_privilege(r.oid,c.oid,'TRIGGER') as can_trigger
      from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      cross join pg_catalog.pg_roles r
      where n.nspname='public' and c.relkind in ('r','p','v','m','f')
        and r.rolname in ('anon','authenticated','service_role')
    ) x
  ), '[]'::jsonb),
  'public_functions', coalesce((
    select jsonb_agg(to_jsonb(x) order by x.proname, x.arguments) from (
      select p.proname, pg_catalog.pg_get_function_identity_arguments(p.oid) as arguments,
        pg_catalog.pg_get_userbyid(p.proowner) as owner, p.prosecdef, p.proconfig, p.proacl
      from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public'
    ) x
  ), '[]'::jsonb),
  'event_triggers', coalesce((
    select jsonb_agg(to_jsonb(x) order by x.evtname) from (
      select e.evtname, e.evtevent, e.evtenabled, e.evttags, e.evtfoid::regprocedure::text as handler
      from pg_catalog.pg_event_trigger e
    ) x
  ), '[]'::jsonb),
  'default_privileges', coalesce((
    select jsonb_agg(to_jsonb(x) order by x.creator, x.nspname, x.defaclobjtype) from (
      select pg_catalog.pg_get_userbyid(d.defaclrole) as creator, n.nspname, d.defaclobjtype, d.defaclacl
      from pg_catalog.pg_default_acl d left join pg_catalog.pg_namespace n on n.oid=d.defaclnamespace
    ) x
  ), '[]'::jsonb),
  'role_memberships', coalesce((
    select jsonb_agg(to_jsonb(x) order by x.member, x.inherited_role) from (
      select member.rolname as member, parent.rolname as inherited_role, a.admin_option
      from pg_catalog.pg_auth_members a join pg_catalog.pg_roles member on member.oid=a.member
      join pg_catalog.pg_roles parent on parent.oid=a.roleid
      where member.rolname in ('anon','authenticated','service_role')
    ) x
  ), '[]'::jsonb),
  'public_schema_privileges', coalesce((
    select jsonb_agg(to_jsonb(x) order by x.rolname) from (
      select r.rolname, has_schema_privilege(r.oid,n.oid,'USAGE') as can_use,
        has_schema_privilege(r.oid,n.oid,'CREATE') as can_create
      from pg_catalog.pg_namespace n cross join pg_catalog.pg_roles r
      where n.nspname='public' and r.rolname in ('anon','authenticated','service_role')
    ) x
  ), '[]'::jsonb),
  'auth_user_count', (select count(*) from auth.users)
) as preflight;
