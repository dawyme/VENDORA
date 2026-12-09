# Development and release notes

See the README for setup. The application uses server actions for authentication and onboarding; `proxy.ts` refreshes Supabase cookies, while pages and actions independently verify the user with `getUser()`. Auth callback destinations are allowlisted in code. Email redirects use a configured canonical origin instead of an untrusted request host. No service-role key is required.

## Verification before deployment

The automated tests in this repository are smoke/static checks and do not replace integration tests. With an isolated Supabase project and configured SMTP, verify: registration and email confirmation, recovery, expired links, logout, protected-route access, validation, two-user isolation through both app and direct API, unauthorized writes, repeated/concurrent onboarding, and RLS behavior. Check the Auth redirect allowlist, confirmation requirements, rate limits, email templates and production domains. Configure backups, monitoring, security headers, abuse protection and incident response before production. The PKCE email flow needs the link opened in the browser that initiated it; cross-device recovery needs a separately designed and tested flow.

Known limitations: no team invitations, business profile editing, multiple organizations/stores, rate limiting beyond Supabase configuration, automated database integration tests, or production operations setup. Password reset currently requires an authenticated recovery session; Supabase controls recovery token validity. Supabase email verification must remain enabled. Do not treat this foundation as production-ready.

Apply new schema changes with versioned migrations, review RLS and grants for every table, and test against a disposable database. Never apply unreviewed migrations to production. Validate feature work in development and preview before a reviewed PR to main.
