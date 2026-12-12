# Phase 1 security review

Status: **not passed for merge or production**. Local review and checks do not establish security of the configured Supabase project or deployed application.

## Findings and fixes

- **Critical: excess table privileges.** Supabase default privileges may grant `TRUNCATE`, which bypasses RLS. Revoking only INSERT/UPDATE/DELETE was insufficient. Both the foundation and a corrective migration now revoke all privileges from PUBLIC, anon and authenticated before granting only authenticated SELECT. Apply the corrective migration even where the original was previously run. Inspect inherited and effective privileges on the actual project.
- **Redirect trust boundary.** Callback redirects previously used the request URL host. Both callback and email links now use a configured canonical origin with HTTPS required outside development localhost, and callback destinations are limited to two internal paths. Callback redirects and session-refresh responses are private/no-store.
- **Session cookie errors.** The server client previously suppressed all cookie write errors, including in actions and callbacks. Only read-only server components now skip writes; actions and callbacks propagate failures. Proxy performs refresh, and protected pages and mutations independently call `getUser()` rather than trusting unverified session claims. Logout now reports a provider error instead of claiming success.
- **Clarity and tests.** The organization RLS correlation is explicitly qualified. PGlite tests emulate client roles/default grants, prove cross-tenant SELECT isolation, deny anonymous access and direct mutations including TRUNCATE, check function ACL and fixed search path, and force an onboarding failure to confirm rollback. They also check verified-user and duplicate onboarding restrictions. They are not a replacement for real Supabase testing.

## Boundaries and remaining verification

The final onboarding RPC uses a security-definer function with an empty search path, explicit schema qualification, verified caller check and one atomic transaction. A unique user-keyed onboarding marker—not the advisory lock—enforces one initial onboarding while allowing multiple memberships. Local PostgreSQL 17 tests use independent concurrent sessions under READ COMMITTED and REPEATABLE READ; hosted Supabase concurrency and PostgREST retries remain unverified. Existing membership data blocks the third migration pending explicit reconciliation. Future role-sensitive writes, invitations and multiple stores require their own authorization and RLS design.

No service-role credential is needed. `NEXT_PUBLIC_*` is public by definition; deployment operators must use only the publishable/anon key and never a service-role or secret key, and must inspect deployment settings and logs. No live credentials were provided, so actual Auth configuration, email confirmation and recovery, SSR cookie refresh, session revocation, PostgREST role claims, hosted database ACLs and RLS, SMTP, CDN caching, rate limiting and deployment behavior are **unverified**. Secure password change/reauthentication settings require review for the deployment threat model; an authenticated session can currently access the password-update form without proving a recovery link. The project does not yet provide app-level rate limiting, comprehensive audit logging, security monitoring or recovery operations.

See development.md for the required live gate. Tests and audit results are recorded in the PR, not asserted here as a substitute for running them in the target environment.
