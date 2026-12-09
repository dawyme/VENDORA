# Development and release notes

See the README for setup. The application uses server actions for authentication and onboarding; `proxy.ts` refreshes Supabase cookies, while pages and actions independently verify the user with `getUser()`. Auth callback destinations are allowlisted in code. Email and callback redirects use a configured canonical HTTPS origin instead of an untrusted request host (HTTP localhost is permitted only in development). Each preview deployment needs an explicitly configured canonical origin and matching Supabase allowlist. Auth responses are marked private and no-store. No service-role key is required.

## Verification before deployment

The automated suite includes PostgreSQL-compatible PGlite tests of RLS, effective table privileges, anonymous access, function permissions and rollback, plus static checks. It models selected Supabase roles and default grants, not actual Supabase Auth, PostgREST or deployment settings; it does not replace live integration tests. With an isolated Supabase project and configured SMTP, verify: registration and email confirmation, recovery, expired links, logout, protected-route access, validation, two-user isolation through both app and direct API, unauthorized writes, repeated/concurrent onboarding, and RLS behavior. Check the Auth redirect allowlist, confirmation requirements, rate limits, email templates and production domains. Configure backups, monitoring, security headers, abuse protection and incident response before production. The PKCE email flow needs the link opened in the browser that initiated it; cross-device recovery needs a separately designed and tested flow.

Known limitations: no team invitations, business profile editing, multiple organizations/stores, rate limiting beyond Supabase configuration, automated database integration tests, or production operations setup. Password reset currently requires an authenticated recovery session; Supabase controls recovery token validity. Supabase email verification must remain enabled. Do not treat this foundation as production-ready.

Apply new schema changes with versioned migrations, review RLS and grants for every table, and test against a disposable database. Never apply unreviewed migrations to production. Validate feature work in development and preview before a reviewed PR to main.

## Security review gate

Do not merge or deploy as production-ready until a reviewer validates both migrations and their effective privileges in an isolated real Supabase project. Exercise direct PostgREST requests for multiple users and roles, default/inherited grants, forged/expired sessions and cross-tenant identifiers. Test simultaneous onboarding in separate database sessions, failed transactions, email confirmation, recovery, session refresh and logout using real Supabase Auth and SMTP. Check redirect allowlists and canonical origins, secret injection, edge/CDN caching, rate limits, audit/monitoring, backup and recovery. Validate secure password change and session revocation settings against the deployment threat model. These checks cannot be inferred from a successful build or local PGlite test.

For the VENDORA-DEV-only CLI setup and read-only pre-migration gate, see [the preflight runbook](vendora-dev-preflight.md). No migration has been authorized by that runbook.
