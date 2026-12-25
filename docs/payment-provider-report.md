# Phase 4 multi-provider implementation and dependency report

Date: 2026-12-15 UTC. Branch: `arena/254c792a-vendora`. PR #11: `https://github.com/dawyme/VENDORA/pull/11` (draft, not merged).

This report distinguishes **implemented and locally tested architecture** from **provider approval / partnership / credential dependencies**. It does not claim live payment connectivity, Production deployment, or regulatory approval.

## 1. Executive outcome

Implemented a genuinely multi-provider architecture with:

- a canonical 64-provider / 27-wallet catalog generated from one source;
- seven exact Admin Provider Directory statuses and an audited Admin UI;
- additive SQL relaxing the original Stripe/sandbox provider-code constraints without rewriting financial history;
- merchant-scoped AES-256-GCM encrypted credentials, connection status, sandbox test results and settlement metadata;
- merchant payment preferences, provider activation, external-wallet activation, currency/country/flow eligibility, transaction history and settlement/discrepancy reporting;
- checkout UI supporting provider + external wallet + flow + customer country;
- request-scoped adapters with official signature profiles and fail-closed behaviour;
- Admin Provider Directory at `/admin/providers`;
- automated security/integration tests in `tests/phase-four-multi-provider.test.mjs` covering generated artifacts, URL safety, minor units, AES-GCM, signature profiles, all 23 migrations in PGlite, encrypted connections, cross-tenant isolation, service-role credential projection, wallet eligibility, `session_profile` gates, success/failure/refund webhooks, amount/currency mismatch, duplicate/rejected events, Admin Directory gates, settlement reconciliation and immutable financial history;
- updated technical docs, capability matrix and architecture guide.

**No provider is live.** No external payment-provider credential or account authorization was supplied. Automated tests do not call external provider APIs: the PayPal OAuth / verify-webhook-signature and WiPay hosted-sandbox network paths are implemented but were not mock-tested or exercised. The only end-to-end non-live path remains the clearly labelled sandbox simulator. WiPay's public sandbox hosted-page API can be used for a connection test once configured, but its official docs provide no server-verifiable webhook, so it cannot mark an order paid.

## 2. Completed integrations vs dependencies

| Area | Completed | Remaining dependency |
| --- | --- | --- |
| Universal provider architecture | Catalog-driven codes, RPCs, adapter registry, capability matrix, encrypted connection schema, directory statuses, tenant isolation | Hosted DEV/Preview migration/RLS/PostgREST verification; isolated DEV/Preview ref with access |
| Stripe | Existing real Checkout/refund adapter retained; env or encrypted merchant credentials; HMAC webhook | Authorized Stripe account, test/live keys, webhook setup; TT is not a Stripe account country on Stripe's global list |
| VENDORA sandbox | Signed non-live simulator, end-to-end local tests, production-disabled | Non-production env flag + webhook secret; never a live payment |
| PayPal / PayPal Wallet | Orders v2 session, OAuth, verify-webhook-signature API, capture refund, and a non-payment OAuth connectivity-test path implemented; shared crypto/SQL pipeline tested | Merchant REST client ID/secret, webhook ID, sandbox credentials, webhook subscription; provider network API not exercised by automated tests |
| WiPay | Official hosted Payments API adapter, public sandbox connection-test path, MD5 redirect-hash verification helper; no automated network call | Merchant WAPI/status API or server-verifiable webhook; verified WiPay Business account; approval for live |
| Checkout.com / dLocal / Airwallex / Adyen / Nuvei / Rapyd / Authorize.Net / Fygaro / Worldpay / Paysafe / Cash App Pay / Powertranz-FAC | Documented HMAC webhook verification profiles implemented generically where an official signature contract exists; signature helpers unit-tested; fail-closed when secret/header absent | Merchant account, webhook secret, provider-specific session/refund API authorization, sandbox event samples |
| Revolut Pay / Maya / M-Pesa / Antom-Alipay+ / Fiserv / 2Checkout-Verifone | Catalog assessment, eligibility and dependency status; no false webhook profile | Official sandbox signature contract, partnership/approval, credentials |
| T&T PSP/EMI coverage | CBTT-register-based catalog for WiPay, PayWise, PESH, TSTT PAYPR, WAM, WIDiT, Convenience Pay, Bill Express, VIA/Brightstar, Republic Endcash/EPay, First Citizens, Powertranz/FAC, SurePay, MyCash, Infolink/LINX and additional market entries | Commercial API/sandbox access; CBTT registration is not a checkout API |
| International wallets | 27 wallet entries with merchant/customer countries, currencies, flows, refund support, processor dependencies | Apple/Google/Samsung PSP support and production approval; US-only Venmo/Cash App; Amazon Pay establishment; per-wallet partnership |
| Settlement/reconciliation | Append-only settlement records, merchant discrepancy view, privileged reconciliation finding | Provider settlement reports/API credentials to populate records |
| Production | **Unchanged** | No Production migration, schema, data, role or privilege change performed or authorized |

## 3. Trinidad & Tobago and Caribbean assessment

The [Central Bank of Trinidad and Tobago payment-services register](https://www.central-bank.org.tt/fintech-and-payments/payment-services/) (as at 2026-12-03) was used as the authoritative regulatory source. It lists registered PSPs and e-money issuers including PayWise, PESH, TSTT PAYPR, WIDiT, WAM, Convenience Pay (full EMI 2026-12-03), Republic Bank Endcash, Bill Express (full PSP 2026-08-01), VIA/Brightstar, WiPay and Infolink/LINX/ACH as interbank operator. SurePay ceased TT operations on 2025-03-15 and is retained in the directory only as `Unavailable or discontinued` to prevent accidental activation. MyCash T&T's provisional EMI registration was surrendered/revoked in 2024 and is likewise historical only.

Critical distinction: **CBTT registration is not evidence of a public e-commerce checkout API or sandbox**. Most local EMIs require a commercial agreement, bank merchant account or partner integration. Powertranz/FAC developer documentation and sandbox are available only after qualified merchant/software-provider contact. WiPay is the only local provider with a public hosted Payments API and shared sandbox account; its redirect hash is not sufficient to mark paid.

Stripe's [global availability](https://stripe.com/global) does not include Trinidad & Tobago as a Stripe account country, although TT appears as a Global Payouts recipient country. PayPal's TT merchant pages confirm local business availability; merchant-specific REST credentials and webhook ID are still required. Amazon Pay's official establishment-country list excludes TT.

## 4. International wallet assessment

All user-named wallets were recorded: PayPal, Apple Pay, Google Pay, Amazon Pay, Skrill, Neteller, Wise, Revolut Pay, Alipay, WeChat Pay, Cash App Pay, Venmo, Samsung Wallet, GrabPay, Touch ’n Go, GCash, Maya, LINE Pay, Kakao Pay, Mercado Pago, PayPay, PIX, M-Pesa, plus Alipay+/Antom, Paysafe and internal-wallet sentinel.

Key eligibility outcomes:

- Apple Pay, Google Pay and Samsung Wallet produce tokens that require a participating PSP, merchant IDs/certificates/domain verification and production approval. They are not standalone merchant acquirers.
- Venmo and Cash App Pay are US-only under official eligibility rules; Cash App Pay also uses signed webhooks/event-id idempotency.
- Amazon Pay is unavailable to TT-established merchants under its official country list.
- PIX is a Brazilian QR/instant-payment system; M-Pesa is mobile money with asynchronous Daraja callbacks and no generic raw-HMAC webhook contract.
- Wise Platform and Payoneer are payout/financial-infrastructure APIs, not generic VENDORA checkout wallets; Wise is deliberately not presented as an e-wallet button.
- LINE Pay, Kakao Pay, PayPay, Maya, GCash, GrabPay, Touch ’n Go and Mercado Pago require regional merchant entities, partnerships and per-method enablement. Maya's sandbox tests only Maya wallet; GCash/QRPh require production testing.

VENDORA does not create stored value, hold customer funds, issue e-money or operate an internal wallet. The directory sentinel makes that distinction explicit.

## 5. International gateways / processors assessed

All named gateways were recorded: Stripe, Adyen, Checkout.com, Braintree, Worldpay, 2Checkout/Verifone, Airwallex, Nuvei, Rapyd, dLocal, Fiserv, Authorize.Net, Fygaro and Payoneer. Additional legitimate regional/international providers in the catalog include EBANX, PayU, Antom/Alipay+, Paysafe, Square/Cash App Pay, Scotiabank eCom+, YOOZ and PayWiser.

Official webhook-security sources used for implemented profiles include:

- Checkout.com `Cko-Signature` hex HMAC-SHA256 over raw body: [Receive webhooks](https://www.checkout.com/docs/developer-resources/event-notifications/receive-webhooks)
- Adyen ordered-field HMAC with hex key: [Verify HMAC signatures](https://docs.adyen.com/development-resources/webhooks/secure-webhooks/verify-hmac-signatures)
- Rapyd path+salt+timestamp+access key+secret key+body HMAC: [Webhook authentication](https://docs.rapyd.net/en/webhook-authentication.html)
- Nuvei SHA256(body)+timestamp HMAC digest: [REST 2.0 webhooks](https://docs.nuvei.com/documentation/additional-links/rest-2.0/integration/webhooks/)
- Authorize.Net `X-ANET-Signature` HMAC-SHA512: [Webhooks](https://developer.authorize.net/api/reference/features/webhooks.html)
- Fygaro `Fygaro-Signature t=...,v1=...` with ±300s replay window: [Fygaro Hook](https://help.fygaro.com/en-us/article/payment-button-hook-1wkui1k/)
- dLocal sandbox payment/wallet docs, Airwallex sandbox, Braintree sandbox, Revolut KYM, Stripe webhooks and PayPal Orders v2/webhook verification API.

Where a provider's public documentation did not define a reproducible raw-signature contract, the catalog uses `webhook_profile='none'` and a dependency-honest status rather than pretending verification exists. Providers with `session_profile='none'` are webhook-only or wallet-method rows: they cannot be used as checkout provider codes or marked `Live and verified`.

## 6. Security and test summary

Local validation performed after the final changes:

- `node scripts/build-provider-catalog.mjs --check` — generated JSON, SQL seed and capability matrix are current.
- All 23 migrations apply in PGlite through the test suites and a separate local harness.
- `npm run lint` — clean.
- `npm run typecheck` — clean.
- `npm test` — 33/33 tests pass. New `tests/phase-four-multi-provider.test.mjs` covers catalog artifact integrity/URL safety, zero-decimal minor units, AES-256-GCM round-trip/tamper rejection, Adyen/Rapyd/Nuvei/Authorize.Net/Checkout.com/Fygaro/WiPay signature helpers, PGlite application of all migrations, encrypted-envelope SQL constraints, service-role-only credential projection, cross-tenant connection and test isolation, wallet-method and `session_profile` gates, success/failure/refund webhook paths, invalid signature, duplicate webhook, amount/currency mismatch, Admin Directory live-status gates, append-only settlement/reconciliation and immutable financial history. Preserved `tests/phase-four.test.mjs` and concurrency/Phase 3 suites also pass.
- `npm run build` — green with dummy env values only.

Security hardening in this refresh:

- `mark_merchant_provider_connection_tested` now verifies the actor is an owner/admin of the connection's organization; the merchant connection-test server action also verifies connection ownership before loading encrypted credentials.
- Webhook query metadata is sanitized (UUID `connection_id`, known wallet code, supported flow, `test|live` mode). Signature-verified payload metadata is preserved during post-verification enrichment.
- PayPal `cert_url` is restricted to an HTTPS `paypal.com` host and `transmission_time` must be parseable before the verify-webhook-signature API is called.
- `Live and verified` requires an adapter profile, verified webhook profile **and** checkout-session profile, enforced by both a catalog check and the audited status-change RPC.
- Fixed the failure-event ledger insert (column/value mismatch), added the `provider_settlement_mismatch` reconciliation finding type, and centralized zero-decimal currency conversion in `lib/payments/money.mjs`.

No live provider call, live transaction, Production migration, Production data change, SUPER_ADMIN privilege change, supplier integration, payout, commission, marketplace balance or production-readiness claim occurred.

## 7. Preview / Production status

- PR #11 remains a draft. Earlier hosted checks: `Validate application` pass, `Vercel` pass, `Vercel Preview Comments` pass, `Supabase Preview` skipping and linked to `VENDORA-PROD` integration settings.
- Supabase connector was rechecked read-only: credentials are valid; `list_projects` shows only the unrelated `lvpwepnckbmnumsljjea` and `VENDORA-PROD` `jysnbjspxsjherpnqsoz`. No `VENDORA-DEV` project is visible. `list_branches` on `VENDORA-PROD` shows its default `main` branch with `MIGRATIONS_FAILED` and a healthy preview project; this state was not modified. A previously observed DEV ref `iuqucirynsvrbhnxzhyi` is not visible and previously returned 403 access denied. No project, branch, secret, role, privilege or migration was changed.
- Hosted migration, RLS, PostgREST and manual Preview workflow verification therefore remain pending. **Do not merge PR #11** until required checks and Preview verification pass.
- Vercel connector was rechecked read-only: credentials are valid; the existing branch Preview deployment `dpl_9FjJZe4KCuCJgwpGkQqDVozXvAeW` is `READY` for commit `b77cb6e` at `https://dawyme-vendora-git-arena-254c792a-vendora-christgeorge06-6746.vercel.app`. A refreshed deployment for the new commit will be produced after push; its CI/Preview checks must be reviewed before merge. No env var or secret was changed.
- Production schema, data, migrations, roles and privileges remain unchanged.

## 8. Manual Preview checklist

1. Apply all additive migrations in filename order to an isolated DEV/Preview Supabase project only.
2. Set server-only `PAYMENT_CREDENTIALS_ENCRYPTION_KEY` (32 base64-decoded bytes), `PAYMENT_CREDENTIALS_KEY_VERSION`, `SUPABASE_SERVICE_ROLE_KEY`, and non-production `VENDORA_PAYMENTS_SANDBOX=true` / `VENDORA_SANDBOX_WEBHOOK_SECRET`. Do not set live provider keys. Only one active credential-encryption key is supported; rotation requires re-encrypting existing envelopes.
3. As PLATFORM_ADMIN, open `/admin/providers` and confirm the seven exact statuses, capability matrix, health and docs links. Confirm `Live and verified` is blocked for a provider with `webhook_profile='none'` or `session_profile='none'`.
4. As merchant owner/admin, open `/dashboard/payments`; save preferences; save a sandbox provider activation; save an encrypted dummy connection; run a sandbox connection test; confirm only masked hints and the connection-specific webhook URL are displayed. Confirm another workspace cannot test or read the connection.
5. As an anonymous buyer, complete sandbox checkout with and without an external wallet method; confirm country/currency/flow validation, that a wallet catalog row with `session_profile='none'` cannot be submitted as the provider code, and that the return page never marks paid by itself.
6. Send invalid-signature, duplicate, wrong-amount, wrong-currency, failure, refund and replayed webhook events; confirm rejection/duplicate health records, correct ledger context and no extra paid rows.
7. Confirm cross-merchant isolation: merchant A cannot read merchant B's connection ciphertext, settlement records or wallet activation.
8. Review `/admin/finance/audit` and reconciliation findings; confirm append-only history.
9. Confirm CI lint/typecheck/test/build and the refreshed Vercel Preview are green before considering PR #11 for review.
