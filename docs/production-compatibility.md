# Production compatibility for Free Starter (migration 600)

VENDORA can run the merchant workspace against a database that predates `20261213060000_free_starter_plan.sql` without making plan claims or breaking ordinary merchant login/dashboard navigation.

## Before migration 600 is provisioned

- `merchant_plan_summary` and `platform_public_plans` are checked by their exact RPC names. A missing function is treated as an unavailable capability; unrelated database errors are not classified as a missing migration.
- `/dashboard` continues to render store, catalog and synchronization summaries. Its plan tile says unavailable, and links new-store attempts to plan status rather than showing an invented tier or limit.
- `/dashboard/plan` displays an honest unavailable state. Existing store listing, view, edit and publish routes remain available.
- A new store cannot be created through the server action unless the account has a valid plan summary with a positive integer store limit. The `save_store` database function is also hardened by migration `20261213070000_fail_closed_store_creation.sql`: inserts fail closed if the plan-summary RPC is absent, malformed, for a different organization, or over the configured usage limit; edits skip the entitlement check so existing records remain manageable.
- The authenticated `stores` table grant is read-only; the verified app store-write paths are the `save_store` RPC for creation/editing and `set_store_publication` for status changes. No other application RPC or table-write path inserts stores.
- Signup may create an account but does not advertise Free Starter. Onboarding checks the public, active plan catalog and will not create an organization or membership until Starter is verified.
- Admin Plans logs sanitized operation, PostgREST/PostgreSQL error code and message. It tolerates only the exact missing `platform_list_plan_assignments` RPC; all unrelated plan, subscription and audit errors remain errors.

## After migration 600

`platform_public_plans` confirms the actual active zero-priced Starter plan before it is advertised. `merchant_plan_summary` supplies the merchant-facing plan and usage state. The `stores_enforce_plan_limit` trigger remains the authoritative concurrent-safe limit enforcement for inserts and permits edits to existing stores. Migration 700 does not replace or weaken that trigger.

## Database change and rollout boundary

Migration 700 changes only the existing `save_store` function body and its authenticated execute grant; it does not modify rows, roles, memberships, RLS policies, suppliers or billing. Once applied, it retains the migration-200 active-user/active-organization and owner/admin checks, serializes inserts on the organization row, verifies the summary belongs to that organization, contains a plan ID/code and numeric store limit, and checks actual store usage before insert. The organization-row lock serializes concurrent RPC inserts even when migration 600's trigger is absent. It leaves updates to existing stores outside the entitlement gate. Migration 600's insert trigger remains an additional database guard when installed. **No migration was applied to Supabase during this work.** Until migration 700 is applied to a pre-600 database, the application server action blocks creation, but a client calling the legacy authenticated `save_store` RPC directly can still bypass that application-layer guard. Do not claim database-level pre-600 enforcement until the migration has been applied and verified in the intended environment. Production has earlier migrations missing, so a normal `supabase db push` may attempt those pending migrations before 700; do not use it to target only migration 700 without a separate reviewed deployment plan.

## Regression coverage

`tests/plan-compatibility.test.mjs` applies migrations through 500 to an isolated PGlite database, verifies the 600 RPCs are absent, and confirms the fail-closed save-store guard blocks inserts while preserving updates. `tests/platform-admin.test.mjs` applies migration 600 and the 700 guard, exercises plan/assignment/RLS controls, rejects over-limit store inserts, and confirms existing stores remain editable. These are local isolated database tests; they do not establish hosted Preview or Production migration state.
