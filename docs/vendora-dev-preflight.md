# VENDORA-DEV: CLI setup and pre-migration gate

**Do not apply migrations yet.** This is a runbook, not evidence of a completed hosted test. Target only project ref `iuqucirynsvrbhnxzhyi` (VENDORA-DEV). Never link to or inspect N&D'S or Lender's Ledger. Do not change the existing `ensure_rls` event trigger or `public.rls_auto_enable()` function without a separate reviewed investigation and approval.

## Prerequisites

- A trusted terminal with Node.js 20.9+ and npm, network access to Supabase management API and database/pooler, and authorization for **only VENDORA-DEV**. An Arena connector session is not CLI authentication. This sandbox does not have direct Supabase network access.
- Supabase CLI 3.5.0 (commands below use the pinned npm executable). Inspect `npx --yes supabase@3.5.0 --version`. No Docker is needed to link or inspect the hosted database; local Supabase testing has separate Docker requirements.
- An interactive browser login with the authorized account. Do not paste tokens, passwords, connection strings, secret keys, or recovery credentials in chat, shell history, command arguments, logs, or repository files. If the CLI requests database authentication, use its interactive prompt or an approved local secret manager, never `--password` on a command line.
- In the repository's ignored `.env.local`, set `NEXT_PUBLIC_SUPABASE_URL` to `https://iuqucirynsvrbhnxzhyi.supabase.co`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` to the project's **publishable/anon** key, and `NEXT_PUBLIC_SITE_URL` to the development origin. The latter must match Supabase Auth redirects. The public key is client-visible; never use a service-role or secret key. The key must be supplied directly by the operator in their environment; it is not available to this session.
- Ensure a backup/restore strategy appropriate to the project, and confirm with the owner whether existing objects or data must be retained. Store backups privately outside the repository and verify restoration in a separate approved environment. A public-schema count is not a complete database backup.

## Authenticate and link (local state only)

From the repository root in the trusted terminal:

```sh
npx --yes supabase@3.5.0 --version
npx --yes supabase@3.5.0 login
# Only if the repository has no supabase/config.jsonc, config.json, or config.toml:
npx --yes supabase@3.5.0 init
npx --yes supabase@3.5.0 link --project-ref iuqucirynsvrbhnxzhyi
npx --yes supabase@3.5.0 migration list --remote=iuqucirynsvrbhnxzhyi
```

`init` writes local configuration; inspect it before committing, and do not use `--force`. Linking writes local CLI state and can require project/database permissions; it does not itself apply migrations. The explicit ref on remote commands protects against accidentally using a different linked project. Review the output and stop if the project identity or migration history is unexpected. CLI help indicates migration listing may require database access; do not broaden permissions without review. Local link/cache files under `supabase/.temp/` and `supabase/.branches/` are ignored.

## Read-only inspection before any DDL

Review the query in `docs/sql/vendora-dev-preflight.sql`, then execute from the trusted CLI environment:

```sh
npx --yes supabase@3.5.0 db query --remote=iuqucirynsvrbhnxzhyi --read-only --file docs/sql/vendora-dev-preflight.sql
```

The script inventories public relations and RLS policies, effective table/schema privileges for Supabase roles, function ownership/security/ACLs, default ACLs, role memberships, event triggers and the Auth user **count**. It uses a read-only transaction; it does not verify every schema, integration, storage bucket, backup, or row of data. Treat results and any definitions as sensitive. An authorized database administrator should separately review non-system application schemas, ownership, extension-managed objects, migration history, Auth/Storage configuration, and potential policy or event-trigger interactions, without exporting user data unnecessarily. Check that default privileges and inherited role memberships cannot grant unintended writes. In particular, `TRUNCATE` bypasses RLS. Review the existing trigger's owner, function definition, event scope and behavior before deciding its effect; keep it intact.

A previous connector inspection reported zero public relations, zero Auth users, no recorded migrations, and one public `rls_auto_enable()` function attached to enabled `ensure_rls`. These are time-bound observations, not proof that the database is empty or safe to initialize. Repeat the inspection and resolve any unexpected objects before proceeding.

## Approval gate — no migration now

The local migration order is `20261209000000_foundation.sql`, then `20261209000001_restrict_client_privileges.sql` (the corrective privilege migration). After the owner approves the preflight and backup/restore plan, a non-applying preview can be reviewed:

```sh
npx --yes supabase@3.5.0 db push --remote=iuqucirynsvrbhnxzhyi --dry-run --skip-vault
```

Do not run `db push` without `--dry-run`, repair migration history, reset the database, alter the trigger, create test accounts, or change hosted Auth settings until the owner separately approves the precise action and its scope. Migration application must use the Supabase CLI, not the connector migration API. Once explicitly approved, recheck project identity and migration list, then the corresponding application command is:

```sh
npx --yes supabase@3.5.0 db push --remote=iuqucirynsvrbhnxzhyi --skip-vault
```

Do not use `--include-all`, seed, role or reset options without separate review. Following approved migration, separately approved hosted tests must validate effective ACLs, RLS and two-merchant isolation, concurrent onboarding with separate sessions, rollback, and real Auth/email/session/cookie flows. PR #1 remains open and blocked on review and these tests; no Phase 2 work is authorized.
