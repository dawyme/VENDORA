# VENDORA

**Your Business. Your Store. Your World.**

Vendora is an early-stage commerce platform intended to bring independent stores, a multi-vendor marketplace, and business management together. This repository currently contains the Phase 1 foundation, not a production-ready commerce platform.

## What's here

- Responsive landing page and original wordmark.
- Supabase Auth registration, email confirmation, sign-in, sign-out and password recovery.
- Verified-merchant onboarding and a protected, database-backed merchant home.
- Initial organization tenancy and PostgreSQL RLS migration.

Store building, products, orders, payments, marketplace, staff invitations, analytics, and all later-phase functionality are **not implemented**. Each account may create one initial business; membership in other organizations remains possible. Creating additional businesses and managing organizations are future work.

## Architecture and technology

Next.js App Router, React, TypeScript and Tailwind CSS serve the interface and server actions. Supabase supplies PostgreSQL and Auth; `@supabase/ssr` handles cookie-based sessions. RLS protects merchant data even if the public API is called directly. The intended deployment target is Vercel. See [database architecture](docs/database.md) and [development](docs/development.md).

## Getting started

Requires Node.js 20.9+ (Node 22 recommended), npm, and a Supabase project. Use separate Supabase projects for development, preview and production.

1. `npm ci`
2. Copy `.env.example` to `.env.local` and fill in the Supabase project URL, publishable/anon key and canonical site origin. Never commit real environment files or secrets. Never put a service-role key in the public key field.
3. Do not apply hosted migrations without the approvals in the [VENDORA-DEV preflight](docs/vendora-dev-preflight.md). The three files in `supabase/migrations/` must be applied in filename order using the Supabase CLI. Before any migration inspect existing memberships; the third migration deliberately aborts if any exist, requiring separate reviewed reconciliation. Quiesce merchant writes before migration.
4. In Supabase Auth, enable email/password and **Confirm email**. Set the Site URL and add `http://localhost:3000/auth/callback` and `http://localhost:3000/auth/callback?next=reset-password` to the redirect allowlist (or appropriate exact URLs for your deployment). Configure an email provider and templates suitable for your environment. The confirmation and recovery templates must use the `ConfirmationURL` flow so the SSR PKCE code can be exchanged. Validate delivery and redirects in the real environment.
5. `npm run dev`, then open http://localhost:3000. Register, confirm the email in the same browser, sign in and complete onboarding.

`NEXT_PUBLIC_SITE_URL` must be the trusted canonical HTTPS origin for each environment (HTTP localhost is accepted only in development mode); it is used for authentication emails. Configure preview origins explicitly and use a distinct preview Supabase project. The Supabase public key is safe to expose only with correct RLS. Do not use the service-role key in this app.

## Checks

Run `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build`. The test suite includes PGlite checks and a disposable local PostgreSQL 17 two-session concurrency test. These are not live Supabase tests; the PostgreSQL test requires a supported platform and a non-root user. See [development](docs/development.md) for integration testing and known limitations.

## Roadmap

1. Foundation: authentication, tenancy and onboarding (current).
2. Store creation and customization.
3. Products, inventory, customers and orders.
4. Payments and reconciliation.
5. Central marketplace.
6. Subscriptions and administration.
7. Suppliers, AI and marketing.
8. Production readiness, security and performance validation.

Later phases require review and approval before implementation. Planned functionality is not a promise that integrations or compliance requirements have been completed.

## Contributing

Use the assigned feature branch, make focused changes, run the checks and submit a pull request to `main`. Include migration, security and test notes. Do not commit credentials, real customer data or `.env` files. Schema changes require versioned migrations and RLS tests. See [development](docs/development.md).

Licensed under the [MIT License](LICENSE).
