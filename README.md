# VENDORA

**Your Business. Your Store. Your World.**

Vendora is an early-stage commerce platform for independent storefronts, a future multi-vendor marketplace, and a provider-neutral supplier ecosystem. Phase 3 adds the merchant commerce foundation: products, options, variants, private product images, atomic inventory tracking, owner/admin-scoped customers, and unpaid order records. Live checkout, payments, refunds, payouts, live supplier integrations and a full visual editor are not complete.

## What's implemented

- Supabase Auth registration, email confirmation, sign-in, sign-out and password recovery.
- Verified-merchant onboarding, private user profiles, organization membership and PostgreSQL RLS.
- Responsive merchant overview with organization-scoped store, active/draft product (with archived counted separately), and unpaid order counts. Sales revenue remains blank where no live payments exist.
- Store drafts with unique slugs, brand colors, theme presets, selected homepage sections, basic SEO fields, secure logo URLs, private previews and owner/admin publication controls.
- Public published storefront route at `/s/[slug]` and product detail route at `/s/[slug]/products/[productSlug]` using curated database projections that expose **only** published products in published stores of active organizations. Draft/archived products and their images are never exposed publicly.
- **Phase 3 Merchant Commerce**:
  - **Products & Variants** (`/dashboard/products`): create, edit, publish, move to draft, archive/restore; options (up to 3) & multiple variants with variant-specific SKU, price, and stock thresholds; search, filtering, sorting, and pagination.
  - **Private Product Images** (`/api/commerce/product-images`, `/api/commerce/images/[imageId]`, `/api/storefront/images/[imageId]`): private `product-images` Supabase Storage bucket only (no external URL fallback); JPEG, PNG, WebP only; max 5 MB; SVG rejected; MIME **and** magic-byte validation; zero service-role key.
  - **Inventory** (`/dashboard/inventory`): variant stock counts, atomic row-locked adjustments preventing negative stock and concurrent overselling, append-only `inventory_movements` history, low-stock and out-of-stock indicators, and organization-scoped summaries.
  - **Customers** (`/dashboard/customers`): minimal organization-scoped contact records with owner/admin-only RLS (staff accounts cannot read customer email, phone, shipping addresses, or private notes) and order history relationships.
  - **Orders** (`/dashboard/orders`): unique organization-scoped order numbers (`VND-000001`), immutable product/variant/customer snapshots, status history, idempotency protection, atomic inventory reservation/release, and strict `unpaid` payment status (no payment capture or fake completion).
- Provider-independent supplier adapter types, a registry/factory, capability checks, normalized product/inventory validators, credential-envelope encryption helpers, and paid-order fulfilment guards.
- A separate protected Platform Admin Console for tenant/user administration, plan/subscription configuration, organization assignments, plan usage, promotion/trial audits, real adoption summaries and honest integration/health states.
- Permanent Free Starter plan ($0, no payment method) assigned during first-organization onboarding; PostgreSQL transactional enforcement for `1` store, `50` non-archived products, `100` new orders per UTC calendar month, and `512 MB` private product-image storage. Archived products are displayed separately. Existing records remain editable and archivable if limits are lowered.
- An auditable feature-flag registry with tenant overrides, and a merchant/platform domain request registry that issues TXT challenges without changing DNS or claiming verification.
- Additive Phase 2 store/supplier, platform-control, domain/feature-flag, Free Starter, and Phase 3 merchant commerce migrations.

## Honest product boundaries

No supplier adapters are registered; no supplier is connected, verified, or activated. Printify, Printful and other providers remain future integration targets. Supplier credential encryption is a server-side building block; there is not yet a durable credential vault or connection workflow. Sync tables and normalized schemas are foundations, not an active scheduler or supplier API integration. Automatic sync defaults off. No real supplier orders can be submitted.

Collections, marketing, promotions, analytics, team invitations, live checkout, payment capture, refunds, payouts, shipping integrations, and marketplace vendor commissions are not implemented. Orders created in Phase 3 remain strictly `unpaid` and never falsely represent payments as completed. Store themes are fixed starting layouts—not a full theme marketplace. Domain requests and ownership tokens are stored, but DNS verification, registrar connections, DNS editing, SSL/TLS and custom-host routing are unavailable. Feature definitions and tenant overrides are audited, but merchant feature gates are not yet wired to those records. Do not interpret placeholders or blank metrics as live business data.

## Architecture and technology

Next.js App Router, React, TypeScript and Tailwind CSS serve the interface and server actions. Supabase supplies PostgreSQL and Auth; `@supabase/ssr` handles cookie-based sessions. RLS scopes tenant records to organization membership. Public storefront reads use a security-definer function returning only explicitly curated public fields; private store, organization and account identifiers are never part of that projection. See [database architecture](docs/database.md), [security review](docs/security-review.md), [development](docs/development.md) and the evidence-based [product expansion plan](docs/product-expansion-plan.md).

## Getting started

Requires Node.js 20.9+ (Node 22 recommended), npm, and an isolated Supabase project. Use separate Supabase projects for development, preview and production.

1. `npm ci`
2. Copy `.env.example` to `.env.local` and fill in the Supabase project URL, publishable/anon key and canonical site origin. Never commit real environment files or secrets. Never put a service-role key in the public key field.
3. Review migrations in `supabase/migrations/` in filename order and reconcile them with the target project's migration history first. `VENDORA-PROD` (`jysnbjspxsjherpnqsoz`) has all 13 pre-Phase-3 migrations recorded (read-only audit on 2026-12-15); the 4 Phase 3 migrations (`20261215120000`–`20261215120300`) are **not** applied to Production or any hosted project in this PR. `VENDORA-DEV` (`iuqucirynsvrbhnxzhyi`) is not connected in this session; apply and verify Phase 3 migrations and private Storage uploads in an isolated DEV/Preview project before merging.
4. In isolated Supabase Auth, enable email/password and **Confirm email**. Set the Site URL and add the exact local callback URLs used by the application to the redirect allowlist. Configure and validate email delivery.
5. `npm run dev`, then open http://localhost:3000. Register, confirm the email in the same browser, sign in and complete onboarding.

`NEXT_PUBLIC_SITE_URL` must be the trusted canonical HTTPS origin for each environment (HTTP localhost is accepted only in development mode); it is used for authentication emails. Configure preview origins explicitly and use a distinct preview Supabase project. The Supabase public key is safe to expose only with correct RLS. Do not use a service-role key in this app.

## Checks

Run `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build`. Tests include Phase 1 protections, Phase 2 store-publication and tenant-isolation checks, supplier contract/normalization/credential/fulfilment guard checks, PGlite, and a disposable local PostgreSQL concurrency test. They are not live Supabase or production-verification tests. See [development](docs/development.md).

## Roadmap

1. Foundation: authentication, tenancy and onboarding.
2. Independent store building and provider-neutral supplier foundation (current Phase 2 work).
3. Merchant-owned products, variants, inventory, customers and orders.
4. Payments, fulfilment workflows and reconciliation.
5. Central multi-vendor marketplace.
6. Supplier integrations, explicit sync controls, marketing and business automation.
7. Global commerce, AI capabilities and production-readiness work.

Planned functionality is not a promise that integrations, payments or compliance requirements have been completed.

## Contributing

Use the assigned feature branch, make focused changes, run the checks and submit a pull request to `main`. Include migration, security and test notes. Do not commit credentials, real customer data or `.env` files. Schema changes require versioned migrations and RLS tests. See [development](docs/development.md).

Licensed under the [MIT License](LICENSE).
