# Phase 4 — Payments, Fulfilment and Reconciliation

This document describes the Phase 4 foundation and its expanded multi-provider implementation on the current branch. It is additive to Phase 3: merchant-created unpaid order records, products, variants, inventory, customers, private product images, published storefronts, and the Platform Admin Console remain available. See `docs/payment-provider-architecture.md`, `docs/payment-provider-matrix.md` and `docs/payment-provider-report.md` for the universal provider/wallet architecture, capability matrix and dependency report.

## Implemented in this branch

- **Customer checkout**: `/s/[slug]/checkout` uses a curated published-store projection, browser cart, server-authoritative prices, immutable address snapshots, shipping-method selection and a one-time SHA-256-hashed checkout token. The buyer never sends prices, totals, currencies or paid state.
- **Payment sessions**: `request_payment_session` creates a bounded, idempotent attempt. Provider details are attached only by a `service_role`-only, server-side RPC after the provider responds.
- **Universal provider adapters**: catalog-driven provider codes, request-scoped encrypted merchant credentials, a real Stripe Checkout path, PayPal Orders v2, WiPay public-sandbox hosted redirect, documented HMAC webhook profiles and a non-production sandbox simulator. Stripe is not the default. Stripe requires an authorized account and server-side `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET`; PayPal requires merchant REST credentials/webhook ID; WiPay cannot mark paid without a server-verifiable WAPI/status webhook. No live payment has been claimed or fabricated. The sandbox is disabled in production and always labelled simulated.
- **Verified webhooks**: `/api/payments/webhook/[provider]` reads the raw body, verifies provider-specific HMAC/verification-API signatures with replay windows where supported and constant-time comparison, then calls the `service_role`-only `process_payment_webhook` RPC. Invalid signatures are recorded as health events without exposing payloads. Duplicate provider event IDs and duplicate success events for the same session are ignored.
- **No client-side payment trust**: a database trigger permits `unpaid → paid` only inside a verified service-role webhook transaction with a provider and verified timestamp. Browser redirects and query parameters only display the current status.
- **Append-only financial ledger**: `payment_transactions` records payments, failed payments, pending refunds and succeeded refunds with amount, currency, provider reference, direction, status, idempotency key and metadata. UPDATE/DELETE are blocked by trigger. No currency conversion or cross-currency summation is performed.
- **Full and partial refunds**: owner/admin-only `create_refund` reserves the remaining balance using order locks and pending refund rows; duplicate idempotency keys are safe; over-refunds are rejected. Provider confirmation arrives through a signed webhook. Cancelled/failed refunds cannot be retroactively confirmed.
- **Cancellation and inventory**: a paid or partially refunded order cannot be cancelled until succeeded refunds cover captured payments. A fully refunded, unshipped order restores reserved inventory once. Shipped/in-transit/delivered shipments block cancellation.
- **Shipping and fulfilment**: origin/handling configuration, flat-rate methods, immutable per-order address snapshots, partial shipments, shipment statuses (`pending → packed → shipped → in_transit → delivered`, plus `cancelled`), tracking updates and append-only fulfilment event history. Payment, order and shipment state remain separate. `fulfilment_source` / `supplier_connection_id` reserve a Phase 6 supplier path without registering any live supplier adapter.
- **Merchant Dashboard**: Orders detail now shows payment sessions, ledger rows, refunds, shipping snapshot and shipments; new Payments, Refunds, Fulfilment, Shipping and Finance pages expose configuration, history and summaries. Staff keep read-only access to non-PII commerce data; customer/address PII remains owner/admin-only.
- **Platform Admin oversight**: `/admin/finance` provides platform-wide read-only orders, transactions, currency-aware captured totals, refunds, payment sessions, provider readiness, webhook health and reconciliation runs. `/admin/providers` is the Admin Provider Directory with the seven exact statuses, capability matrix, health, docs/regulatory links and audited status changes. `/admin/finance/audit` shows append-only findings. `platform_run_reconciliation` is SUPER_ADMIN-only, reason-required, does not mutate tenant records, and writes to the platform audit log. PLATFORM_ADMIN cannot run it and no admin has direct tenant-table write access through this feature.
- **Merchant payment settings**: encrypted merchant-owned connections, provider activation, supported currencies, connection status, sandbox connection tests, settlement/refund capabilities, payment preferences, external wallet activation and reconciliation discrepancies are available at `/dashboard/payments`. Credentials are AES-256-GCM encrypted server-side and never returned as plaintext.

## Migrations

All six are local additive SQL files; apply them in filename order to an isolated DEV/Preview Supabase project only.

1. `20261215130000_phase_four_payment_core.sql` — provider configs, checkout/payment sessions, transaction ledger, refunds/events, webhook events/deliveries, reconciliation tables, RLS/read grants, order constraint expansion, append-only triggers and payment guard helper.
2. `20261215130100_phase_four_shipping_fulfilment.sql` — shipping config/methods, immutable address snapshots, fulfilments/items/events, curated public checkout projections, composite FK uniqueness and guard-trigger installation.
3. `20261215130200_phase_four_checkout_webhook_rpcs.sql` — public checkout, payment-session creation, token-gated views, provider attachment, failure recording, verified webhook processing, refund confirmation and narrow sandbox context RPC.
4. `20261215130300_phase_four_operations_rpcs.sql` — provider/shipping configuration, refund and fulfilment operations, merchant finance summaries, platform oversight, and SUPER_ADMIN-only audited reconciliation.
5. `20261215130400_phase_four_multi_provider.sql` — provider/wallet catalog tables, encrypted merchant connections, preferences, wallet activation, append-only settlements/directory events, relaxed provider-code constraints, catalog-aware replacement RPCs, Admin Provider Directory and settlement reconciliation.
6. `20261215130500_phase_four_provider_catalog_seed.sql` — generated dependency-honest seed for 64 providers and 27 external wallet methods. Produced by `scripts/build-provider-catalog.mjs`; verify with `node scripts/build-provider-catalog.mjs --check`.

## Server-only environment

| Variable | Purpose |
| --- | --- |
| `SUPABASE_SERVICE_ROLE_KEY` | Required by the webhook route and narrow privileged RPCs. Never prefix with `NEXT_PUBLIC_`; never import `lib/payments/server-client.ts` from client code. |
| `STRIPE_SECRET_KEY` | Stripe API key for real Checkout sessions/refunds. Requires user-authorized Stripe account access. |
| `STRIPE_WEBHOOK_SECRET` | Signing secret for the `/api/payments/webhook/stripe` endpoint. |
| `VENDORA_PAYMENTS_SANDBOX` | `true` only in isolated non-production deployments. |
| `VENDORA_SANDBOX_WEBHOOK_SECRET` | Signing secret for the non-live simulator. |
| `NEXT_PUBLIC_SITE_URL` | Canonical HTTPS origin. On Vercel Preview, `VERCEL_URL` is preferred for provider redirects so Preview does not bounce to Production. |
| `PAYMENT_CREDENTIALS_ENCRYPTION_KEY` | Server-only base64 key that decodes to exactly 32 bytes for AES-256-GCM merchant credential envelopes. Generate with `openssl rand -base64 32`. |
| `PAYMENT_CREDENTIALS_KEY_VERSION` | Optional envelope key-version label used as AES-GCM additional authenticated data; defaults to `v1`. Only one active 32-byte key is supported, so rotation requires re-encrypting existing envelopes. |
| `VENDORA_ALLOW_LIVE_PROVIDERS` | Explicit server-side authorization for live provider mode. A provider must also be `Live and verified` in the Admin Directory with an adapter, verified webhook profile and checkout-session profile. |

No provider secret, API key or service-role key is stored in PostgreSQL plaintext or returned by an RPC/UI page. Merchant credentials are ciphertext only; only masked hints are displayed. No real secrets are committed to `.env.example`.

## Manual Preview testing (sandbox simulator)

1. Apply all six Phase 4 migrations to an isolated DEV/Preview Supabase project; do **not** apply them to Production.
2. Set the Preview environment: public Supabase URL/anon key, canonical site URL, `SUPABASE_SERVICE_ROLE_KEY`, `PAYMENT_CREDENTIALS_ENCRYPTION_KEY`, `VENDORA_PAYMENTS_SANDBOX=true`, and a strong `VENDORA_SANDBOX_WEBHOOK_SECRET`. Do not set Stripe/PayPal live credentials or `VENDORA_ALLOW_LIVE_PROVIDERS=true` in Preview.
3. Sign in as a merchant, publish a store and priced product, add stock, configure a shipping method, save payment preferences, enable the sandbox provider in test mode with the product currency, and publish the store. Confirm the Admin Provider Directory shows the exact seven statuses, that no provider is marked live, and that `Live and verified` is blocked for a provider with `webhook_profile='none'` or `session_profile='none'`.
4. As an anonymous buyer, open `/s/[slug]`, add an item, complete `/s/[slug]/checkout`, continue to `/checkout/[token]`, then use the simulated provider page. Confirm a verified payment via the signed sandbox webhook.
5. Confirm the merchant order changes from `unpaid` to `paid` only after webhook processing; review the ledger entry, provider reference, payment session and webhook health.
6. Request a partial refund and a full refund from `/dashboard/refunds`; confirm status changes, remaining-balance protection, immutable refund events and inventory restoration after a full refund.
7. Create one or more partial shipments from a paid order, move them through valid status transitions, update tracking, and confirm shipped orders cannot be cancelled.
8. As PLATFORM_ADMIN, review `/admin/finance`; confirm read-only oversight and that reconciliation is unavailable. As SUPER_ADMIN, run reconciliation with a reason and confirm `/admin/finance/audit` and `/admin/audit` record the operation.
9. Save an encrypted dummy merchant connection and run its sandbox connection test; confirm only masked hints appear. Confirm another merchant cannot read or test the connection, cannot read settlement records, and cannot submit a wallet catalog row with `session_profile='none'` as a provider code. Send invalid-signature, duplicate, wrong-amount, wrong-currency and replayed webhook events. Confirm rejection/duplicate health records and no extra ledger row. Confirm a browser return URL with `?paid=true` cannot change payment state.
10. Review lint, typecheck, unit/integration/security tests and production build results in CI. Do not merge until required checks and Preview workflow verification pass.

## Manual Stripe authorization checklist (not completed here)

A real payment requires the user to authorize/configure a Stripe account and supply credentials to the deployment environment:

- Stripe account with Checkout enabled, test-mode keys for Preview and separately approved live-mode keys only when Production is explicitly authorized.
- `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` set as server-only environment variables.
- Webhook endpoint `https://<deployment-origin>/api/payments/webhook/stripe` subscribed to `checkout.session.completed`, `checkout.session.expired`, `payment_intent.succeeded`, `payment_intent.payment_failed`, `charge.refunded` and `refund.updated`.
- Provider-supported currencies and settlement/bank/region requirements verified for the merchant's jurisdiction (for example TTD/Caribbean support).
- Real refund/dispute/chargeback reconciliation policy and finance/accounting sign-off.

Until those steps are complete, only the clearly labelled sandbox simulator can exercise the end-to-end workflow. PayPal, WiPay and HMAC-profile adapters are credential-gated; shared crypto, signature helpers, catalog gates and SQL state-machine paths are locally tested, but provider network APIs were not mock-tested or called. See `docs/payment-provider-report.md` for approval/partnership dependencies. No live payment is represented as successful by this implementation.

## Explicitly not implemented in Phase 4

Payouts, vendor balances, marketplace commissions, subscription billing, disputes/support cases, tax engines, multi-currency conversion, shipping-label purchase, carrier tracking APIs, automated returns, background job runners, general alerting, report exports, DNS/registrar/SSL automation, live supplier integrations, merchant collections, full storefront page/navigation management, marketing/promotions, sales analytics, team invitations and expanded operational security monitoring remain assigned to their later roadmap phases. Phase 4 platform-wide order/transaction/webhook monitoring is read-only; it is not a general admin mutation console. Universal supplier integrations remain Phase 6 and must not be confused with payment providers. No VENDORA internal stored-value wallet exists.
