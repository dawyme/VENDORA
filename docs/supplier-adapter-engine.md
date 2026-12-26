# Universal Supplier Adapter Engine

VENDORA’s supplier layer is a provider-neutral adapter engine. It keeps merchant product identity, storefront content and tenant data independent from supplier systems, while making every provider capability explicit and every credential server-only.

This document is the implementation and operations guide for the supplier engine: architecture, provider capability matrix, security model, migration, automated tests, and Preview testing evidence.

## Scope delivered

- Universal supplier adapter architecture with a registry, capability contract and provider-independent types.
- Provider-specific authentication and API connections for Printful, Printify, CJdropshipping, AliExpress, Alibaba.com, a Trinidad & Tobago regional supplier adapter, and a configurable custom JSON REST adapter.
- Product importing and mapping with normalized products/variants, price rules and merchant-product drafts.
- Inventory and price synchronization with bounded, idempotent sync runs.
- Supplier order submission guarded by the verified paid-order ledger state.
- Fulfilment and tracking synchronization, including cancellation where the provider supports it.
- Webhook ingress with provider signature verification and durable event dedupe.
- Scheduled synchronization behind an explicit per-connection opt-in and a server-only cron secret.
- Dedicated merchant Supplier Marketplace at `/dashboard/suppliers/marketplace`.
- Connection management, operation logs, retries and safe error handling.
- Secure credential storage (AES-256-GCM) and tenant isolation through RLS plus SECURITY DEFINER RPCs that re-validate organization membership and owner/admin role.

## Architecture

```
app/dashboard/suppliers/page.tsx                 Supplier network (connections, catalog, sync, logs)
app/dashboard/suppliers/marketplace/page.tsx     Supplier Marketplace
app/dashboard/suppliers/[connectionId]/page.tsx Connection detail and operations
app/dashboard/supplier-actions.ts               Server actions (owner/admin only)
app/api/suppliers/webhook/[connectionId]/route.ts   Signed provider webhook ingress
app/api/suppliers/sync/route.ts                  Cron-driven scheduled sync
lib/suppliers/
  types.ts          Provider-independent contract
  registry.ts       Adapter registry and capability validation
  catalog.ts        Honest provider catalog and status labels
  errors.ts         SupplierError taxonomy with safe tenant-visible messages
  http.ts           Shared HTTPS runtime: timeouts, retries, redaction
  security.ts       AES-256-GCM envelopes, HMAC verification, paid-order guard
  mapping.ts        Price rules, product drafts, mapping validation
  normalization.ts  Boundary validation for provider payloads
  data.ts           Tenant-scoped RPC access (no plaintext credential reads)
  engine.ts         Connection tests, imports, inventory sync, order submission,
                    tracking sync, webhook processing, scheduled sync
  providers/        printful, printify, cjdropshipping, aliexpress, alibaba,
                    tt-regional, custom-api
supabase/migrations/20261226082151_supplier_adapter_engine.sql
supabase/migrations/20261226120000_supplier_actor_and_paid_order_guards.sql
```

### Adapter contract

Every adapter implements `SupplierAdapter`:

| Method | Purpose |
| --- | --- |
| `connect` / `disconnect` | Establish and clear an in-memory credential session |
| `testConnection` | Provider-approved connectivity check |
| `importCatalog` / `syncProducts` / `getProduct` | Catalog import and product synchronization |
| `syncInventory` / `getInventory` | Stock and availability synchronization |
| `createOrder` / `getOrder` | Supplier order submission and status reads |
| `cancelOrder` | Optional cancellation where the provider supports it |
| `getShippingInformation` | Tracking and shipment data |
| `handleWebhook` | Signed webhook verification and event extraction |

Capabilities are declared per provider and validated by the registry. A provider cannot advertise an operation it does not implement.

### Provider capability matrix

| Provider | Type | Catalog import | Product sync | Inventory sync | Order submission | Tracking | Cancellation | Webhooks | Status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `printful` | print_on_demand | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | Adapter implemented — awaiting live verification |
| `printify` | print_on_demand | ✓ | ✓ | — | ✓ | ✓ | ✓ | ✓ | Adapter implemented — awaiting live verification |
| `cjdropshipping` | dropshipping | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | Adapter implemented — awaiting live verification |
| `aliexpress` | dropshipping | ✓ | ✓ | ✓ | ✓ | ✓ | — | — | Foundation — approved app required |
| `alibaba` | wholesale | ✓ | ✓ | — | — | — | — | — | Partnership required |
| `tt_regional` | regional | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | Adapter implemented — TT REST supplier required |
| `custom_api` | custom | configurable | configurable | configurable | configurable | configurable | configurable | ✓ | Adapter implemented — endpoints you configure |

Notes:

- **Printify** does not publish a public variant stock endpoint, so `inventorySync` is honestly disabled rather than simulated.
- **AliExpress** order submission and tracking use the official TOP signature and dropshipping method names. The adapter is a foundation only: no approved AliExpress Dropshipping developer app exists in this environment, so it is not marked live.
- **Alibaba.com** exposes product reads and a documented extension point. Order submission, inventory and tracking remain unsupported without an approved partnership account.
- **Trinidad & Tobago** support targets suppliers that expose a compatible JSON REST API. Endpoint paths, authentication style and base URL are configurable per connection. Vendora does not manufacture or guarantee a supplier endpoint.
- **Custom API** derives capabilities from the endpoints a merchant configures. Unconfigured operations stay disabled and fail capability checks.

### Integration states

`live_and_verified` is never inferred from the presence of an adapter. It requires a verified live credential and a real successful provider call. `adapter_implemented` means the adapter follows the provider’s official API but no live credential has been verified in this environment. `sandbox_tested` requires an actual sandbox run. `foundation` and `partnership_required` are explicit non-live states.

## Security model

### Credential storage

- Credentials are encrypted with AES-256-GCM before they touch the database (`lib/suppliers/security.ts`).
- The key comes from the server-only `SUPPLIER_CREDENTIALS_ENCRYPTION_KEY` (64 hex characters or 32 base64-decoded bytes). It is never `NEXT_PUBLIC_*`, never stored in the database and never imported by client code.
- Only a masked hint (`••••1234`) is returned to the browser. Plaintext is read exclusively through the service-role-only RPC `get_supplier_connection_credentials`.
- `SUPPLIER_CREDENTIALS_KEY_VERSION` binds the envelope version; ciphertext from another version is rejected.
- The custom API and regional adapters accept an optional webhook shared secret, stored in the same envelope format.

### Tenant isolation

- Every supplier table has RLS enabled and direct writes revoked from `public`, `anon` and `authenticated`.
- Reads are limited to organization members through RLS policies.
- All mutations go through SECURITY DEFINER RPCs that re-validate `auth.uid()` membership and the `owner`/`admin` role. The database never trusts the caller’s tenant id.
- Signed-in RPC callers are identified by `auth.uid()` only. A supplied actor user ID that differs from `auth.uid()` is rejected, so one tenant user cannot impersonate another by passing their ID. Only the service role may pass an explicit actor (validated against membership) or omit one for system records such as webhook events and operation logs.
- Credential and scheduled-sync RPCs are granted to `service_role` only.
- Supplier webhook events are recorded per connection and deduplicated on `(connection_id, event_id)`.

### Safe errors and retries

- `SupplierError.safeMessage` is the only text persisted in tenant-visible logs. Raw provider URLs, response bodies and credential values are never copied into it.
- `lib/suppliers/http.ts` enforces HTTPS base URLs, bounded timeouts, `redirect: 'error'`, and retries only idempotent calls (GET/HEAD or calls carrying an `Idempotency-Key`). Non-idempotent order creation defaults to a single attempt.
- Outbound supplier URLs are validated before any request (`validatePublicSupplierUrl` plus a DNS check in `requestSupplierApi`): HTTPS only, no embedded credentials, and the host must be — and must currently resolve to — a public address. Loopback, RFC1918/CGNAT private, link-local (including the `169.254.169.254` cloud-metadata address), multicast/reserved ranges, IPv4-mapped/unique-local IPv6, obfuscated IP encodings (decimal/octal/hex IPv4, which the URL parser normalizes), `localhost`/single-label/`.local`-style internal hostnames are all rejected before `fetch` is called. This applies to the fully-built URL, so a configured endpoint path cannot steer a request to another host, and redirects are refused (`redirect: 'error'`).
- Supplier order submission uses `vendora-order:<order>:<connection>` as its idempotency key, so retries never duplicate a fulfilment.
- Scheduled sync is off unless a connection is enabled, tested and explicitly opted in with an interval of 60–10080 minutes.

### Paid-order guard

Supplier order submission loads the order server-side and applies `assertFulfillablePaidOrder`: the order must be `paid`, have a verified payment timestamp, no succeeded refund covering the payment, and not be cancelled. The check is independent of any browser input.

The database enforces the same rule independently of the engine: `record_supplier_order` rejects orders that are not `paid` with a verification timestamp, are cancelled, or whose succeeded refunds cover all succeeded payments.

## Migration

`supabase/migrations/20261226082151_supplier_adapter_engine.sql` is additive:

- Adds `credentials_encrypted`, `credential_hint`, `webhook_secret_encrypted`, `webhook_secret_hint`, `api_mode`, `integration_status`, `region`, `provider_account_id`, `last_connection_test_*`, `webhook_path` and `sync_cursor` to `supplier_connections`.
- Adds `price_rule`, `auto_sync_inventory`, `auto_submit_orders` and `updated_at` to `supplier_product_mappings`.
- Adds `attempts` and `next_retry_at` to `supplier_sync_runs`, and widens its operation check.
- Creates `supplier_operation_logs`, `supplier_orders` and `supplier_webhook_events` with RLS and tenant-scoped grants.
- Adds the tenant-scoped RPCs listed in `tests/supplier-adapter-engine.test.mjs`.

No existing table is dropped or renamed. No Production data is modified by the migration itself.

`supabase/migrations/20261226120000_supplier_actor_and_paid_order_guards.sql` is a security follow-up (the earlier migration, already applied in Preview, is not edited). It drops and recreates the fifteen supplier RPCs that accepted a caller-supplied `p_actor_user_id`, resolving the actor server-side via `supplier_effective_actor`: signed-in callers are identified only by `auth.uid()` and a mismatched supplied ID is rejected; only the `service_role` may pass an actor ID (validated against membership), and only the service role may omit one — and then only for system records (webhook events, operation logs). It also adds the paid-order guard to `record_supplier_order` in the database (see below).

## Configuration

Add to `.env.local` / Preview environment:

```bash
# Server-only AES-256-GCM key for supplier credentials (64 hex chars or 32 base64 bytes).
SUPPLIER_CREDENTIALS_ENCRYPTION_KEY=
SUPPLIER_CREDENTIALS_KEY_VERSION=v1

# Explicit authorization for live supplier mode. Test/sandbox mode is the default.
VENDORA_ALLOW_LIVE_SUPPLIERS=false

# Non-production supplier simulator switch.
VENDORA_SUPPLIER_SANDBOX=false

# Bearer secret required by POST /api/suppliers/sync.
VENDORA_SUPPLIER_CRON_SECRET=
```

Scheduled sync endpoint:

```
POST /api/suppliers/sync
Authorization: Bearer <VENDORA_SUPPLIER_CRON_SECRET>
```

Provider webhook endpoint:

```
POST /api/suppliers/webhook/<connection-id>
```

The provider must sign the raw body. Printful uses `x-pf-webhook-signature`; Printify accepts `x-printify-signature` or a bearer shared secret; CJdropshipping, the TT regional adapter and the custom adapter accept `x-*-signature` or a bearer shared secret. Signatures are compared in constant time and accept hex, base64 or base64url HMAC encodings.

## Automated tests

`npm test` runs the full suite. Supplier-specific coverage lives in:

- `tests/suppliers.test.mjs` — registry identity/capability validation, normalization, credential envelopes, paid-order guard.
- `tests/supplier-adapter-engine.test.mjs` — catalog honesty, adapter installation, custom-adapter capability derivation, HTTP redaction and HTTPS enforcement, error taxonomy, credential object envelopes, webhook HMAC verification, price rules, product drafts, and migration RLS/grant/RPC assertions.
- `tests/supplier-adapter-engine-db.test.mjs` — disposable-PostgreSQL coverage that signed-in supplier RPC callers are identified by `auth.uid()` (impersonation via a supplied actor ID fails for staff, cross-tenant owners and mismatched owners; only `service_role` may pass or — for system records — omit an actor) and that supplier orders are recorded only for verified paid orders.
- The SSRF cases in `tests/supplier-adapter-engine.test.mjs` assert that private/loopback/link-local/obfuscated supplier URLs are rejected before any network call.

The PGlite database suites apply every migration in filename order, including the supplier engine migration.

## Local verification results

Commands run on this branch:

```text
npm run lint       # 0 errors (2 pre-existing warnings in unrelated files)
npm run typecheck  # clean
npm test           # full suite passes (see test files above)
npm run build      # production build succeeds
```

Migration additionally applied in order to a pristine disposable PostgreSQL 17 cluster (`embedded-postgres`): all nine `supplier_%` tables exist with RLS enabled, and all 19 supplier RPCs are present.

## Preview testing

Preview status and evidence are recorded here as testing completes. The supplier engine requires a non-Production Supabase project with the migration applied and a server-only credential-vault key before any connection can be exercised. No Production database change is made by this branch.

### How to test in Preview

1. Apply `supabase/migrations/20261226082151_supplier_adapter_engine.sql` and `supabase/migrations/20261226120000_supplier_actor_and_paid_order_guards.sql` to the isolated Preview Supabase project.
2. Set `SUPPLIER_CREDENTIALS_ENCRYPTION_KEY`, `SUPPLIER_CREDENTIALS_KEY_VERSION`, `VENDORA_ALLOW_LIVE_SUPPLIERS=false`, `VENDORA_SUPPLIER_SANDBOX=false` and `VENDORA_SUPPLIER_CRON_SECRET` in the Preview environment.
3. Open `/dashboard/suppliers/marketplace`, connect a provider with test credentials, then run **Test connection**.
4. Run **Import catalog**, then **Sync inventory** for a mapped variant.
5. Map a merchant product variant on the product page and submit a verified paid order from its order page.
6. Exercise the webhook endpoint with a signed payload and confirm the event appears in the connection’s logs.
7. Confirm scheduled sync stays dormant until a connection is enabled and opted in.

## Known limitations

- No live Printful, Printify, CJdropshipping, AliExpress or Alibaba credential is present or verified. Those adapters are implementation paths, not confirmed live integrations.
- No real supplier order has been submitted. Order submission is implemented and guarded, but untested against a live provider account.
- Provider catalog pagination and field mapping follow each provider’s documented API; providers change APIs, so adapters must be re-verified when a provider updates its contract.
- Marketplace commissions, supplier payouts, carrier label APIs and tax engines are out of scope.
- The custom API adapter is a framework, not a supplier. It cannot invent endpoints or bypass a supplier’s authentication.
