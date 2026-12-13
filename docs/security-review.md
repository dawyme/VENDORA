

## Platform identity, domain requests and feature flags

The repository source for the platform-admin migration is reconciled to the exact version recorded on the connected development project; read-only inspection confirmed the designated verified account is already active `SUPER_ADMIN`, with `business_id IS NULL` and no organization membership. No role or membership was written. The following domain/feature extension is a new review-only migration, not deployed.

The extension reserves `SUPER_ADMIN` for the designated verified email, protects the active owner row from role removal/demotion, and limits console grants to `PLATFORM_ADMIN`. The domain table has no client grants; tenant RPCs bind operations to the authenticated owner's organization, while admin listing and blocking require platform roles. A requested domain remains `pending_verification`; its DNS TXT challenge is public ownership guidance, not proof. No DNS provider, verification worker, registrar, TLS or routing integration exists, and a block only affects the request registry. Feature flag tables are private; admin changes require an audit reason, tenant overrides are organization-scoped, and global-off dominates tenant overrides. A scoped boolean RPC is available, but merchant routes do not yet consume it.

Production project identity and migration state are unknown. These local/isolated migration tests do not authorize a hosted deployment. Verify the actual production project and migration ledger through an approved read-only review before planning any rollout.
