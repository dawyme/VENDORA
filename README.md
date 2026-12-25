# VENDORA

**Your Business. Your Store. Your World.**

Vendora is an early-stage commerce platform for independent storefronts, a future multi-vendor marketplace, and a provider-neutral supplier ecosystem. Phase 3 adds merchant products, variants, inventory, customers and unpaid order records. Phase 4 adds customer checkout, a universal multi-provider/external-wallet framework with encrypted merchant credentials and an Admin Provider Directory, verified webhooks, an append-only transaction ledger, full/partial refunds, shipping configuration, fulfilment and audited platform financial oversight. A real live payment still requires user-authorized provider credentials; payouts, live supplier integrations, marketplace commissions and a full visual editor remain incomplete.

## What's implemented

- Supabase Auth registration, email confirmation, sign-in, sign-out and password recovery.
- Verified-merchant onboarding, private user profiles, organization membership and PostgreSQL RLS.
- Responsive merchant overview with organization-scoped store, active/draft product (with archived counted separately), and order counts. Financial summaries are computed only from provider-verified ledger rows; they remain blank where no verified payment exists.
- Store drafts with unique slugs, brand colors, theme presets, selected homepage sections, basic SEO fields, secure logo URLs, private previews and owner/admin publication controls.
- Public published storefront route at `/s/[slug]` and product detail route at `/s/[slug]/products/[productSlug]` using curated database projections that expose **only** published products in published stores of active organizations. Draft/archived products and their images are never exposed publicly.
- **Phase 3 Merchant Commerce**:
  - **Products & Variants** (`/dashboard/products`): create, edit, publish, move to draft, archive/restore; options (up to 3) & multiple variants with variant-specific SKU, price, and stock thresholds; search, filtering, sorting, and pagination.
  - **Private Product Images** (`/api/commerce/product-images`, `/api/commerce/images/[imageId]`, `/api/storefront/images/[imageId]`): private `product-images` Supabase Storage bucket only (no external URL fallback); JPEG, PNG, WebP only; max 5 MB; SVG rejected; MIME **and** magic-byte validation; zero service-role key.
  - **Inventory** (`/dashboard/inventory`): variant stock counts, atomic row-locked adjustments preventing negative stock and concurrent overselling, append-only `inventory_movements` history, low-stock and out-of-stock indicators, and organization-scoped summaries.
  - **Customers** (`/dashboard/customers`): minimal organization-scoped contact records with owner/admin-only RLS (staff accounts cannot read customer email, phone, shipping addresses, or private notes) and order history relationships.
  - **Orders** (`/dashboard/orders`): unique organization-scoped order numbers (`VND-000001`), immutable product/variant/customer snapshots, status history, idempotency protection, atomic inventory reservation/release, and separate order/payment/shipment states.
- **Phase 4 Payments & Fulfilment**:
  - **Customer checkout** (`/s/[slug]/checkout`, `/checkout/[token]`): curated published-product projection, server-authoritative prices/currency/shipping rates, immutable address snapshots, hashed one-time checkout tokens, payment sessions and an honest provider return page. Browser redirects never mark an order paid.
  - **Verified payments** (`/api/payments/webhook/[provider]`): catalog-driven Stripe, sandbox, PayPal, WiPay and generic HMAC adapters use raw-body/provider-API signature verification, replay protection where supported, duplicate-event prevention, amount/currency checks and a `service_role`-only processing RPC. Real provider credentials/account authorization are required and are not present in the database; only the sandbox simulator is exercised end to end locally.
  - **Financial ledger & refunds**: append-only `payment_transactions`, payment/refund statuses, provider references, idempotent creation, full/partial refunds, duplicate protection, cancellation rules and safe inventory restoration. See `/dashboard/payments`, `/dashboard/refunds`, `/dashboard/finance`.
  - **Shipping & fulfilment**: origin/handling configuration, flat-rate methods, PII-restricted address snapshots, partial shipments, tracking, independent shipment states and append-only history. See `/dashboard/shipping`, `/dashboard/fulfilment` and order details.
  - **Platform oversight** (`/admin/finance`, `/admin/finance/audit`): read-only platform-wide orders, ledger, refunds, provider readiness, webhook health and reconciliation findings. SUPER_ADMIN-only reconciliation is reason-required, non-mutating for tenant records and written to the platform audit log.
- **Phase 5 Premium Store Themes**: 72 distinct declarative themes across 20 categories, a searchable/filterable Theme Store at `/themes`, responsive sample previews, merchant draft/customization/publish/rollback workflows, and Platform Admin lifecycle/version/compatibility controls. See [the complete theme catalogue and operating guide](docs/themes.md). Built-in themes have no purchase price or merchant charge; arbitrary executable theme code is not supported.
- Provider-independent supplier adapter types, a registry/factory, capability checks, normalized product/inventory validators, credential-envelope encryption helpers, and paid-order fulfilment guards.
- A separate protected Platform Admin Console for tenant/user administration, plan/subscription configuration, organization assignments, plan usage, promotion/trial audits, real adoption summaries and honest integration/health states.
- Permanent Free Starter plan ($0, no payment method) assigned during first-organization onboarding; PostgreSQL transactional enforcement for `1` store, `50` non-archived products, `100` new orders per UTC calendar month, and `512 MB` private product-image storage. Archived products are displayed separately. Existing records remain editable and archivable if limits are lowered.
- An auditable feature-flag registry with tenant overrides, and a merchant/platform domain request registry that issues TXT challenges without changing DNS or claiming verification.
- Additive Phase 2 store/supplier, platform-control, domain/feature-flag, Free Starter, Phase 3 merchant commerce, and six Phase 4 payments/fulfilment/multi-provider migrations. See [Phase 4 implementation notes](docs/phase-four.md), [provider architecture](docs/payment-provider-architecture.md), [capability matrix](docs/payment-provider-matrix.md) and [dependency report](docs/payment-provider-report.md).

## Honest product boundaries

No supplier adapters are registered; no supplier is connected, verified, or activated. Printify, Printful and other providers remain future integration targets. Supplier credential encryption is a server-side building block; there is not yet a durable credential vault or connection workflow. Sync tables and normalized schemas are foundations, not an active scheduler or supplier API integration. Automatic sync defaults off. No real supplier orders can be submitted.

The multi-provider payment framework, checkout, external-wallet layer, encrypted merchant settings, Admin Provider Directory, refunds, transaction ledger, reconciliation checks, shipping configuration and fulfilment are implemented, but no live provider payment has been performed: authorized provider accounts and server-only credentials/webhook setup are still required. Stripe is not the default or exclusive provider; no catalog entry is live merely because it appears in a dropdown. The sandbox simulator is explicitly non-live and disabled in production. Payouts, vendor balances, marketplace commissions, subscription billing, disputes, carrier/label APIs, tax engines, general background jobs and report exports are not implemented. Merchant collections, full storefront page/navigation management, marketing/promotions, sales analytics/reporting and team invitations remain later-phase work. Universal supplier integrations remain Phase 6: no supplier adapter is registered, connected, verified or activated, and no real supplier order can be submitted. Phase 4 fulfilment records reserve a supplier source without claiming an integration. The Phase 5 theme catalog contains 72 built-in declarative designs, not arbitrary merchant-supplied executable code or a theme-purchase billing marketplace. Domain requests and ownership tokens are stored, but DNS verification, registrar connections, DNS editing, SSL/TLS and custom-host routing are unavailable. Feature definitions and tenant overrides are audited, but merchant feature gates are not yet wired to those records. Do not interpret placeholders or blank metrics as live business data.

## Architecture and technology

Next.js App Router, React, TypeScript and Tailwind CSS serve the interface and server actions. Supabase supplies PostgreSQL and Auth; `@supabase/ssr` handles cookie-based sessions. RLS scopes tenant records to organization membership. Public storefront reads use a security-definer function returning only explicitly curated public fields; private store, organization and account identifiers are never part of that projection. See [database architecture](docs/database.md), [security review](docs/security-review.md), [development](docs/development.md) and the evidence-based [product expansion plan](docs/product-expansion-plan.md).

## Getting started

Requires Node.js 20.9+ (Node 22 recommended), npm, and an isolated Supabase project. Use separate Supabase projects for development, preview and production.

1. `npm ci`
2. Copy `.env.example` to `.env.local` and fill in the Supabase project URL, publishable/anon key and canonical site origin. Never commit real environment files or secrets. Never put a service-role key in the public key field.
3. Review migrations in `supabase/migrations/` in filename order and reconcile them with the target project's migration history first. A read-only connector audit on 2026-12-15 reports `VENDORA-PROD` (`jysnbjspxsjherpnqsoz`) with 17 recorded migrations through all four Phase 3 files. A later read-only recheck found the Supabase connector healthy but still no isolated `VENDORA-DEV`/Preview project visible; only the unrelated `lvpwepnckbmnumsljjea` and `VENDORA-PROD` projects were listed. The six Phase 4 migrations (`20261215130000`–`20261215130500`) are local-only in this branch and have **not** been applied to Production. Apply and verify all Phase 4 migrations and the payment workflow in an isolated DEV/Preview project before merging; never use the Production project for this verification.
4. In isolated Supabase Auth, enable email/password and **Confirm email**. Set the Site URL and add the exact local callback URLs used by the application to the redirect allowlist. Configure and validate email delivery.
5. `npm run dev`, then open http://localhost:3000. Register, confirm the email in the same browser, sign in and complete onboarding.

`NEXT_PUBLIC_SITE_URL` must be the trusted canonical HTTPS origin for each environment (HTTP localhost is accepted only in development mode); it is used for authentication emails and payment redirects. Configure preview origins explicitly and use a distinct preview Supabase project. The Supabase public key is safe to expose only with correct RLS. Phase 4 requires a server-only `SUPABASE_SERVICE_ROLE_KEY` for narrow verified-webhook/provider-attachment RPCs; it is never exposed as `NEXT_PUBLIC_*`, never stored in the database and never imported by client code. Real Stripe payments additionally require user-authorized `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`; merchant-scoped provider credentials require `PAYMENT_CREDENTIALS_ENCRYPTION_KEY`. See `.env.example` and [Phase 4 implementation notes](docs/phase-four.md).

## Checks

Run `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build`. The current local suite passes 43/43 tests and includes Phase 1 protections, Phase 2 store-publication and tenant-isolation checks, supplier contract/normalization/credential/fulfilment guard checks, PGlite application of all migrations, a disposable local PostgreSQL concurrency test, Phase 4 webhook-signature/secure-commerce workflow tests, and Phase 5 engine/database/render checks. Phase 5 rendering checks cover all 72 themes on desktop, tablet and mobile. These are not live provider, live Supabase or production-verification tests. Multi-provider tests cover AES-256-GCM credential envelopes, catalog-driven provider gates, HMAC profiles, success/failure/refund webhook paths and cross-tenant isolation. See [development](docs/development.md), [the theme guide](docs/themes.md) and [Phase 4 manual Preview testing](docs/phase-four.md#manual-preview-testing-sandbox-simulator).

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
