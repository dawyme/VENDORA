# Database architecture

## Phase 1 implemented

`auth.users` (managed by Supabase) owns identities. `organizations` contains a business name. `organization_members` maps an auth user to an organization and role (`owner`, `admin`, `staff`); the composite key prevents duplicate memberships and the user index supports membership lookups. `merchant_profiles` is a one-to-one extension of an organization. Foreign keys cascade on deletion. These tables contain no public marketplace data.

RLS grants an authenticated user read access only to their own membership rows and the associated organization and merchant profile. Anonymous users have no policies. All client table privileges are revoked before granting authenticated SELECT only (including revoking TRUNCATE, which RLS cannot restrict); a `SECURITY DEFINER` function with an empty search path validates the verified caller and name, serializes concurrent calls per user, then atomically creates organization, owner membership and profile. Function execution is restricted to authenticated users. The initial onboarding deliberately limits each user to one organization. No client may assign roles or invite users yet. Service role bypasses RLS and must remain server-only and tightly controlled.

This is a foundation, not a complete authorization model. Future actions must check tenant membership and appropriate role on the server **and** in database policies. Before release, test isolation with multiple real users and all roles, including direct REST calls, concurrent onboarding and anonymous requests. Never use service role to bypass tenant authorization.

## Future design (not migrated)

Stores belong to organizations; domains and themes belong to stores. Products, variants, categories, collections and inventory belong to stores, with composite constraints preventing cross-tenant references. Customers, addresses, carts, orders, order items, payments, refunds, transactions and shipments need explicit ownership, immutable monetary snapshots, status constraints and provider idempotency keys. Supplier connections, supplier products and sync records need unique external identifiers and encrypted server-side credentials. Reviews, discounts, subscriptions and configurable plans, commissions, settlements, notifications, support tickets, audit logs and platform settings require purpose-specific authorization. Public marketplace listings should be exposed through intentionally curated, published projections rather than unrestricted private tables. Payment and webhook records require verified signatures, idempotency and auditability. Index foreign keys and access paths; paginate and minimize selected fields.

These are design directions, not an implemented schema. Model and threat-review each phase before migration; do not expose private merchant data through public views or broad policies.

## Migration compatibility

Apply both migrations in order. The second migration repeats the privilege lockdown for environments that already applied the earlier version of the foundation migration. Verify effective grants including inherited roles and Supabase default privileges on the target project. Local PGlite tests model selected roles and defaults, not the entire Supabase deployment.
