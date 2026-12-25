# VENDORA product expansion plan

This plan is based on the checked-out PR #4 branch, its migrations/tests, and read-only inspection of connected Supabase projects on 2026-12-13. It is an implementation sequence, not a claim that roadmap modules are already operational.

## Inspected baseline

### Working in the repository
- Supabase email/password Auth, verified-email onboarding, private profiles, organization memberships, tenant RLS, cookie-based server sessions, constrained callback redirects.
- Merchant overview with organization-scoped store/catalog/supplier summaries and honest empty sales/order states.
- Store drafts, three themes, brand/SEO fields, selected homepage sections, preview/publish and curated public storefront projection.
- Provider-neutral supplier types/registry/capability checks, normalization, credential-envelope helper and paid-order guard. No live provider or worker is connected.
- Separate Platform Admin routes for real overview/adoption metrics, tenant/user lookups and controls, plan definitions, stored subscription records, integration/sync observations, audit and database-only health. Most billing, jobs, webhook and provider status is explicitly unavailable.
- Platform identity is independent of merchant membership. Read-only development inspection confirmed the named, verified administrator already has `SUPER_ADMIN`, `business_id IS NULL`, and no organization membership. No role or membership was changed.
- PR #4 adds a permanent $0 Starter plan with first-organization assignment, one-store server enforcement, merchant plan/usage view, public plan roadmap and SUPER_ADMIN plan assignment/promotion controls. Product/inventory CRUD, orders, customers, checkout, analytics, staff invitations and storage metering remain unavailable; those limits are configurable metadata but are not represented as live capabilities.

### Not implemented / not represented as live
- Merchant product persistence exists (`merchant_products`) and tenant SELECT is RLS-scoped, but merchant product CRUD/publishing remain unimplemented. The PR adds a read-only platform directory behind an additive RLS policy, confirmed applied in VENDORA-DEV; the Production policy/readiness RPC are absent.
- Orders, carts/checkout, customers/CRM, payment/transaction ledger, refunds, fulfillment and shipping.
- Multi-vendor marketplace, moderation, commissions, balances and payouts.
- Domain verification/provider, DNS editing, registrar/SSL automation, custom-domain routing.
- Marketing sends, discounts, gift cards, consent/automation, B2B, localized markets and POS.
- AI assistant, customer data analysis, action approvals and AI audit workflow.
- App marketplace, public API, webhooks, job scheduler, operational alerting, security monitoring.
- Merchant-facing product entitlements enforcement; current admin plan JSON is descriptive only.

### Database status observed (read-only)
- Connected project `VENDORA-DEV's Project`: the platform-admin base migration is recorded at `20261213024501`. The three later migrations are now reflected under connector-generated ledger versions `20261213162432`, `20261213162433` and `20261213164836`, with names matching migrations 300/400 and the RPC-fix migration. These versions differ from repository filename prefixes and require reconciliation before future CLI use. The stored platform-admin migration SQL was previously checked against the source. A current read-only probe found exactly one active designated SUPER_ADMIN, the protection index/trigger, RLS enabled on affected tables and the read-only platform product policy.
- Connected project `VENDORA-RECOVERY`: no migration records. Its name does not establish that it is production.
- VENDORA-PROD (`jysnbjspxsjherpnqsoz`) was inspected read-only on 2026-12-13. Its migration ledger ends at `20261212220000_platform_admin_console` (connector version `20261213031740`); migrations 300/400/500 are absent. Production state is therefore known for the inspected objects, not inferred from DEV. No Production project data or schema was changed.
- The repository migration filename was aligned to the already-applied development version to avoid replaying that migration. Do not run a production migration based on these observations.

## Delivery sequence

### Track 1 — secure commerce data foundation
1. Preserve identity, RLS and role boundaries; reconcile migration source/version history and add regression tests before adding tables.
2. Build merchant-owned products/variants/inventory with schema constraints, explicit owner/admin mutation APIs, activity history and real catalog metrics.
3. Add customer/order data and an append-only, idempotent financial ledger before checkout or any money movement.
4. Implement checkout/payment provider contracts only after region/provider support, webhook verification, refunds and reconciliation are tested.
5. Add fulfillment, shipping, returns and supplier order operations only after server-side verified payment eligibility and idempotency are backed by the ledger.

### Track 2 — storefront and domains
1. Keep the existing store editor honest; evolve editable sections, content/page models, navigation and versioned previews.
2. Add domain requests and verification state without configuring DNS/registrars. Add provider-backed ownership checks and routing only after a supported provider and secrets lifecycle are explicitly selected.
3. Add checkout, product discovery, cart and customer-facing features only as their data/consent/payment contracts become operational.

### Track 3 — marketplace and finance
1. Design marketplace parent orders and vendor suborders, consistent inventory reservation, idempotency and allocation transactions.
2. Build ledger-backed commissions, refunds, vendor balances and payout eligibility with reconciliation tests.
3. Add seller/product review and disputes with auditable moderation; payouts remain disabled until a verified provider integration exists.

### Track 4 — platform operations
1. Complete platform role/feature-flag/domain administration while keeping features labeled unenforced until merchant routes consume the flags.
2. Add platform analytics from ledger/order sources, then implemented job/webhook health only after those services exist.
3. Add support/dispute/marketplace/payment administration as those underlying records and workflows are built.

### Track 5 — growth, B2B, international and extensibility
1. Add consent-aware campaigns, discounts, segmentation and attribution after customer/order events exist.
2. Add B2B company/buyer roles, price lists, quote/draft/purchase orders and invoice/terms records.
3. Add currencies, locales, taxes, shipping and market-specific catalog behavior through verified regional integrations, prioritizing TTD/Caribbean formats.
4. Add POS and public app/API/webhook platform with scoped auth, versioning, audit, delivery retries and operator health.

### Track 6 — AI after trustworthy source data
1. Start with read-only summaries strictly scoped to the authenticated merchant organization and backed by actual source queries.
2. Add generated content separately from business metrics; clearly identify generated text.
3. Add proposed actions as drafts with explicit human approval and audit before any execution.
4. Do not expose refund, pricing, publish, campaign, supplier or payout tools until the related secure workflows exist.

## Phase 3 Merchant Commerce update (2026-12-15)

Phase 3 implements the core merchant commerce foundation additively on `main` (`7a62c34`):
- **Completed in this branch (local tests only; hosted DEV/Preview gate pending)**: Products & Variants CRUD/publish/archive, private `product-images` Storage pipeline (JPEG/PNG/WebP, 5 MB, no SVG, magic-byte validation), atomic Inventory ledger with row-level locks, owner/admin-only Customers (staff denied PII at DB RLS level), unpaid Orders with immutable snapshots/idempotency/status history, curated published-only storefront catalog & product detail pages, and transactional Starter plan enforcement (`50` non-archived products, `100` UTC monthly orders, `512 MB` storage, `1` store).
- **Updated Production ledger note (2026-12-15 read-only check)**: `VENDORA-PROD` (`jysnbjspxsjherpnqsoz`) now records all 13 pre-Phase-3 migrations (superseding the 2026-12-13 note below). Phase 3 migrations are **not** applied to Production.
- **Still excluded / future phases**: Live checkout & payment capture, refunds/payouts, supplier order submission, automatic supplier sync, live shipping integrations, marketplace vendor commissions, team invitations, and DNS/SSL domain verification.

## Current tranche delivered in PR #4

The current additive tranche reconciles the platform migration filename to the exact SQL/version already recorded in VENDORA-DEV; protects the designated `SUPER_ADMIN` against role changes and blocks additional super-admin grants through the console; adds audited domain request/block states and public TXT challenges without DNS/provider side effects; and adds platform feature definitions, tenant overrides and a tenant-scoped evaluation RPC. Product routes clearly state that feature-gate enforcement is not yet wired. The follow-up command-centre patch adds graceful authorization/overview failure states, navigation for supported and explicitly unavailable platform areas, and a read-only, RLS-gated merchant product directory with search/filter/pagination/details. DEV has the domain, product-read and RPC-fix migrations. Production has none of these later migrations, zero platform-admin rows, and one membership for the designated account. Keep Production administrator bootstrap separate from these migrations; the two-RPC-only Production candidate is not approved or applied. No Production migration, integration activation, payment action or user-membership change was made.

## Phase 4 scope confirmation and implementation update (2026-12-15)

The README seven-phase roadmap remains the source of truth: Phase 4 is **Payments, universal multi-provider/external-wallet support, fulfilment workflows and reconciliation**; Phase 5 is the central multi-vendor marketplace; Phase 6 is supplier integrations, marketing and business automation; Phase 7 is global commerce, AI and production-readiness work. This branch implements Phase 4 only and does not invent a replacement roadmap.

### Delivered in Phase 4

- Customer checkout from a published storefront using curated public projections, server-authoritative prices, shipping rates and currencies, immutable customer/address snapshots and hashed one-time checkout tokens.
- A provider-neutral payment architecture with a real Stripe Checkout adapter and an explicitly non-live sandbox simulator. Both use raw-body HMAC verification, replay windows, duplicate-event protection, amount/currency checks and service-role-only database processing. Stripe account authorization and server-only API/webhook secrets remain required for a real live payment.
- Payment session creation/confirmation, failure handling, separate payment/order/shipment states, verified-only paid transitions, webhook health records, and no trust in browser redirects or client-side requests.
- An append-only, currency-aware transaction ledger with references, types, statuses, pending/succeeded refunds, failed payments, merchant financial summaries and platform-wide read-only oversight. No FX conversion or mixed-currency authoritative total is performed.
- Full/partial refunds, duplicate prevention, pending balance reservation, refund authorization/audit history, cancellation rules and safe inventory restoration after a full refund of an unshipped order.
- Shipping configuration, address snapshots, flat-rate methods, fulfilment records, partial shipments, tracking, independent shipment status transitions and append-only fulfilment history.
- Merchant Dashboard integration for orders/details, payments, refunds, fulfilment, shipping configuration and financial summaries; Platform Admin integration for platform-wide read-only order/transaction/refund/provider/webhook oversight and SUPER_ADMIN-only, reason-required, audited reconciliation findings. Platform administrators do not gain tenant mutation or PII bypass through these features.

### Dashboard audit findings preserved for their assigned later phases

The following remain documented as outstanding roadmap items; Phase 4 must not be represented as completing them:

- **Merchant**: collections; full storefront page/navigation management; marketing/promotions; analytics/reports and exportable sales reporting; team invitations/staff management; universal supplier integrations (explicitly Phase 6); automated custom-domain verification/routing.
- **Platform Admin**: marketplace/seller moderation (Phase 5 work); marketplace vendor commissions, vendor balances and payouts; subscription billing; support/disputes; supplier administration; general background-job/webhook monitoring and alerting; expanded operational security monitoring; analytics/report exports; DNS/registrar/SSL operations.
- **Overlap boundaries**: Phase 4 now provides platform-wide read-only order, transaction, refund and payment-webhook health oversight plus audited financial consistency reconciliation. It does **not** provide marketplace parent/vendor order allocation, commission ledgers, payout eligibility, general job monitoring, report export or an admin mutation console. Phase 4 webhook health is provider-payment-specific.
- **Supplier truth**: no live supplier adapter is registered, connected, verified or activated. Supplier types, registry, security helpers and sync tables are foundations, not integrations. Phase 4 `fulfilments.fulfilment_source` / `supplier_connection_id` intentionally allow Phase 6 supplier fulfilment without a fundamental redesign, but no real supplier order can be submitted and no integration is marked complete.

### Deployment status and gates

The four Phase 4 migrations are local additive files (`20261215130000`–`20261215130300`). No Production migration, platform administrator account/privilege change, unrelated-project change or live payment was performed while implementing this branch. A read-only connector audit reported `VENDORA-PROD` (`jysnbjspxsjherpnqsoz`) with 17 recorded migrations through Phase 3; no `VENDORA-DEV` project was connected in that audit. Before merging, apply the Phase 4 migrations to an isolated DEV/Preview Supabase project, configure server-only Preview secrets, deploy a Vercel Preview, and complete the [manual sandbox workflow](phase-four.md#manual-preview-testing-sandbox-simulator). Do not claim a live Stripe payment until the user authorizes a provider account and supplies/deploys the required secrets.
