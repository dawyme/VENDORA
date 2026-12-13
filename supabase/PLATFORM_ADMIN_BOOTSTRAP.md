# Platform administrator bootstrap (manual and review-only)

The platform migration intentionally does **not** grant a role by a name, email guess, profile field, or Auth metadata. The repository does not contain Christopher Alexis's verified Supabase Auth email or immutable user UUID, and profile/display-name values are user-editable. Do not run this procedure using a name match alone.

After the additive migration has been separately reviewed and approved for deployment:

1. A trusted database operator verifies Christopher Alexis's account ownership out-of-band, then finds the corresponding row in `auth.users` using the verified account email. Confirm `email_confirmed_at` is non-null and the row is the intended account.
2. In the Supabase SQL editor (database owner context), replace the commented selector below with that verified UUID and execute the transaction. Do not use the VENDORA browser, a service-role key, or a client RPC for bootstrap.
3. Confirm exactly one row exists with `platform_role = 'SUPER_ADMIN'`, `business_id IS NULL`, and `active = true`. The owner does not need and must not receive an organization membership.
4. The owner can then sign in and is routed to `/admin`. Use the console's audited access workflow for later administrator grants. The database rejects assigning a non-null business to `SUPER_ADMIN`, and the last active super-admin cannot be removed or demoted through the console.

```sql
begin;

-- Replace only after out-of-band identity verification. Never select by display name.
-- select id, email, email_confirmed_at from auth.users where id = '<verified-user-uuid>';

-- Insert the single verified owner UUID here; if a row already exists, stop and review it.
insert into public.platform_admins (user_id, platform_role, business_id, active)
values ('<verified-user-uuid>'::uuid, 'SUPER_ADMIN', null, true);

commit;
```

This is operational guidance only. No production migration, account lookup, role grant, or database change was performed as part of this PR.
