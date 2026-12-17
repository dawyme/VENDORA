# VENDORA platform subscriptions

This feature bills VENDORA merchants for platform plans. It is separate from checkout for purchases made in merchant storefronts. The database plan catalog and current subscription row determine entitlements; clients cannot submit a price, payment status or entitlement. Only cryptographically verified PayPal events can create a successful subscription transaction. Raw card data is never handled.

## Canonical plan catalog

| Plan | Monthly | Annual | Notes |
|---|---:|---:|---|
| Starter | Free | Free | Permanently free, not a trial |
| Business | USD $19 | USD $190 | Annual is ten monthly payments |
| Professional | USD $49 | USD $490 | Annual is ten monthly payments |
| Enterprise | From USD $149 | From USD $1,490 | Quote-only, configurable limits and negotiated terms |

The migration preserves plan rows and subscription history, changes only recognized placeholders, and stops for operator review if it finds a conflicting custom canonical catalog. It does not delete over-limit data or overwrite existing merchant subscriptions. Do not rename the legacy Growth plan row when historical subscriptions reference it.

## Provider and runtime boundary

- PayPal Subscriptions uses a dedicated sandbox application and sandbox Plans, never store-purchase credentials.
- The server adapter calls only `https://api-m.sandbox.paypal.com`; it refuses to run in Production. There is no live subscription API path in this release.
- The registered webhook must be created in that same sandbox business account. PayPal signature verification is server-to-server and bound to `PAYPAL_SUBSCRIPTION_WEBHOOK_ID`.
- Before use, verify each external Plan ID has the exact USD amount and MONTH/YEAR frequency in PayPal. Checkout re-fetches the PayPal plan and verifies those fields; database mappings alone are not proof.
- `sandbox_tested` is an audited platform-admin readiness assertion, not an automatic provider verification. Only set it after completing the sandbox test plan below. Never change readiness to live.
- A plan revision requires subscriber consent; PayPal applies the changed plan on the next billing cycle and does not automatically prorate. VENDORA keeps the prior entitlement until it verifies the expected next-cycle payment.
- A cancellation suspends PayPal renewal while access is preserved until the already-paid period ends. Reactivation calls PayPal's activate endpoint.
- Regional provider statuses and evidence are tracked in [the provider assessment](subscription-provider-matrix.md). Ordinary wallet/one-time capability is not considered recurring support. Stripe is not available for a Trinidad and Tobago platform merchant-of-record.

### Environment variables

Set only in an authorized **Development or Preview** environment, server-side, using environment-variable storage (not source control or browser-exposed `NEXT_PUBLIC_*`):

- `PAYPAL_SUBSCRIPTION_CLIENT_ID`
- `PAYPAL_SUBSCRIPTION_CLIENT_SECRET`
- `PAYPAL_SUBSCRIPTION_WEBHOOK_ID`
- `SUPABASE_SERVICE_ROLE_KEY` for the narrow service-only RPCs
- `NEXT_PUBLIC_SITE_URL` set to that specific Preview origin for PayPal return URLs

Do not copy or modify Production values. Do not put sandbox secrets in shared/team-wide variables that target Production. Never log credentials or retrieve them for routine checks. The current repository has no authorized sandbox credentials configured in this environment.

## Migration safety / Preview gate

`supabase/migrations/20261215140000_paid_plans_subscription_billing.sql` is additive and remains unapplied. Apply it only to a confirmed isolated VENDORA Development database or a dedicated disposable Preview branch. Check the exact project name/ref and database-branch identity with an authorized human before any apply. The connected Supabase account presently exposes VENDORA Production and an unrelated personal project, not a confirmed isolated VENDORA development project; neither is a safe target for this migration. Therefore, no remote migration should be run until an isolated target is explicitly provisioned and identified.

Do not run `supabase db push`, connector `create_migration`, or any migration tool against `VENDORA-PROD`. No Production settings, billing rows or credentials are in scope. Vercel Preview currently does not prove a corresponding isolated Supabase database; successful web build or Preview deployment is not database verification.

## Local validation

```sh
npm ci --no-audit --no-fund
npm run typecheck
npm run lint
npm test
npm run build
```

The migration test suite uses PGlite for schema, RLS/grant, plan, lifecycle, webhook, staff/quota and receipt checks. PostgreSQL concurrency tests run against a local disposable database only. These tests do not call PayPal or charge any account.

## Authorized PayPal sandbox test plan

After a sandbox business/personal account, webhook ID, exact plan mappings, and isolated Preview database have been authorized and provisioned:

1. In the sandbox business account, confirm a product and four fixed-price plans (Business/Professional × monthly/yearly). Check USD, one-month or one-year regular cycle, no unapproved trial/setup fee, and exact amounts ($19, $190, $49, $490). Store only those Plan IDs in the restricted admin mapping UI.
2. Register `/api/billing/webhook/paypal` in the sandbox. Subscribe to subscription activated/updated/cancelled/suspended/expired and sale completed/denied/payment-failed events required by the current adapter. Configure the webhook ID as a Preview-only secret.
3. Run a Sandbox buyer checkout for all four monthly/yearly paths. Confirm VENDORA stays on the previous plan before verified success; confirm after signed `PAYMENT.SALE.COMPLETED`, with exact amount and USD. Confirm matching duplicate delivery is idempotent.
4. Send a sandbox event with an invalid signature, mismatched price/currency, unknown subscription, replayed event, and duplicate provider transaction. Confirm none creates an additional successful receipt or grants a plan.
5. Exercise cancellation/suspension and reactivation. Confirm access remains only through the paid-through timestamp and that PayPal status is reconciled.
6. Exercise a plan change with explicit sandbox buyer consent; verify no proration, unchanged entitlement before the next cycle, and activation of new entitlement only after the matching next-cycle payment. Test failed consent, payment failure, grace expiry, and retry.
7. Confirm receipt tenant isolation, append-only billing records, admin audit history, feature and quota enforcement, and that existing over-limit records remain readable/editable/archivable.
8. Record build/deployment, migration version, masked sandbox event IDs, test outcomes, provider account country limitations and reviewer approval. Do not record secrets or real customer data.

Until the above is completed, keep subscription provider status at `awaiting_credentials`, do not activate external plan mappings for merchant checkout, and do not advertise the recurring path as verified. Never test real payments or use Production.
