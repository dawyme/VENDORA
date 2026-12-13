# Platform administrator identity and bootstrap status

The designated platform administrator is **Christopher Alexis** (`vendora890@gmail.com`). This is a platform role, not a merchant role: `business_id` must remain `NULL`, and no organization membership is required or to be created.

## Current verified development state

Read-only inspection of the connected `VENDORA-DEV's Project` confirmed that this verified account already has an active `SUPER_ADMIN` row with `business_id IS NULL` and has no organization membership. No database write, role grant, membership change, or Auth configuration change was made during that inspection. Do not create another `SUPER_ADMIN` or modify this account's memberships.

The migration source `supabase/migrations/20261213024501_platform_admin_console.sql` matches the SQL recorded in the development migration ledger (same MD5 and byte length) and is already recorded there as `platform_admin_console`. The filename was aligned to that existing version so future migration tooling will not try to replay it on development.

## If an authorized operator needs to bootstrap another isolated environment

Use the exact designated email above, and only in an explicitly authorized isolated environment. First verify that the Supabase Auth row has a confirmed email. Then, in database-owner context, inspect whether a role already exists. If it does, stop and reconcile rather than inserting another row. Do not select by a mutable profile/display name, create a tenant, or add an organization membership.

```sql
select id, email, email_confirmed_at
from auth.users
where lower(email) = lower('vendora890@gmail.com');

-- Only when the verified account exists and no platform_admins row exists:
insert into public.platform_admins (user_id, platform_role, business_id, active)
select id, 'SUPER_ADMIN', null, true
from auth.users
where lower(email) = lower('vendora890@gmail.com')
  and email_confirmed_at is not null
  and not exists (select 1 from public.platform_admins where platform_role = 'SUPER_ADMIN');
```

This runbook is not authorization to use the production project. The connected project list did not identify a production project, so production migration or role state remains unverified. No migration was deployed by this work.
