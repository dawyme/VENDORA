-- Metadata only; no changes. Run with `supabase db query --remote=<ref> --read-only`.
-- Inspect the output privately: object definitions may contain sensitive information.
select current_database() as database_name, current_user as inspecting_role, current_setting('transaction_read_only') as read_only;

-- User-created relations in public and their RLS status; includes views and sequences.
select n.nspname as schema_name, c.relname, c.relkind, c.relrowsecurity, c.relforcerowsecurity,
       pg_catalog.pg_get_userbyid(c.relowner) as owner, c.relacl
from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind in ('r','p','v','m','S','f') order by c.relname;

select schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
from pg_catalog.pg_policies where schemaname = 'public' order by tablename, policyname;

-- Effective table privileges include inheritance and PUBLIC grants.
select c.relname, r.rolname,
       has_table_privilege(r.oid, c.oid, 'SELECT') as can_select,
       has_table_privilege(r.oid, c.oid, 'INSERT') as can_insert,
       has_table_privilege(r.oid, c.oid, 'UPDATE') as can_update,
       has_table_privilege(r.oid, c.oid, 'DELETE') as can_delete,
       has_table_privilege(r.oid, c.oid, 'TRUNCATE') as can_truncate,
       has_table_privilege(r.oid, c.oid, 'REFERENCES') as can_reference,
       has_table_privilege(r.oid, c.oid, 'TRIGGER') as can_trigger
from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
cross join pg_catalog.pg_roles r
where n.nspname = 'public' and c.relkind in ('r','p','v','m','f')
  and r.rolname in ('anon','authenticated','service_role') order by c.relname, r.rolname;

select p.proname, pg_catalog.pg_get_function_identity_arguments(p.oid) as arguments,
       pg_catalog.pg_get_userbyid(p.proowner) as owner, p.prosecdef, p.proconfig, p.proacl
from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' order by p.proname;

select e.evtname, e.evtevent, e.evtenabled, e.evtfoid::regprocedure as handler
from pg_catalog.pg_event_trigger e order by e.evtname;

-- Raw defaults and role memberships help identify inherited or future-object grants.
select pg_catalog.pg_get_userbyid(d.defaclrole) as creator, n.nspname, d.defaclobjtype, d.defaclacl
from pg_catalog.pg_default_acl d left join pg_catalog.pg_namespace n on n.oid = d.defaclnamespace
order by creator, n.nspname, d.defaclobjtype;
select member.rolname as member, parent.rolname as inherited_role, a.admin_option
from pg_catalog.pg_auth_members a join pg_catalog.pg_roles member on member.oid = a.member
join pg_catalog.pg_roles parent on parent.oid = a.roleid
where member.rolname in ('anon', 'authenticated', 'service_role') order by member.rolname, parent.rolname;
select n.nspname, r.rolname, has_schema_privilege(r.oid, n.oid, 'USAGE') as can_use,
       has_schema_privilege(r.oid, n.oid, 'CREATE') as can_create
from pg_catalog.pg_namespace n cross join pg_catalog.pg_roles r
where n.nspname = 'public' and r.rolname in ('anon','authenticated','service_role');

-- Counts, not account details. Existing users mean this is not an empty Auth system.
select count(*) as auth_user_count from auth.users;
