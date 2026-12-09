# VENDORA-DEV: CLI setup and pre-migration gate

**Documentation only: no hosted inspection, dry run, or live migration is authorized by this document. Each requires its own explicit approval.** This runbook is not evidence of a completed hosted test. Its only permitted hosted target is project ref `iuqucirynsvrbhnxzhyi` (VENDORA-DEV), URL `https://iuqucirynsvrbhnxzhyi.supabase.co`. Never link to or inspect N&D'S or Lender's Ledger. Do not change the existing `ensure_rls` event trigger or `public.rls_auto_enable()` function without a separate reviewed investigation and approval.

## Prerequisites

- A trusted terminal with Node.js 20.9+ and npm, network access to Supabase management API and database/pooler, and authorization for **only VENDORA-DEV**. An Arena connector session is not CLI authentication. This sandbox does not have direct Supabase network access.
- Supabase CLI 3.5.0 (commands below use the pinned npm executable). Inspect `npx --yes supabase@3.5.0 --version`. No Docker is needed to link or inspect the hosted database; local Supabase testing has separate Docker requirements.
- An interactive browser login with the authorized account. Do not paste tokens, passwords, connection strings, secret keys, or recovery credentials in chat, shell history, command arguments, logs, or repository files. If the CLI requests database authentication, use its interactive prompt or an approved local secret manager, never `--password` on a command line.
- In the repository's ignored `.env.local`, set `NEXT_PUBLIC_SUPABASE_URL` to `https://iuqucirynsvrbhnxzhyi.supabase.co`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` to the project's **publishable/anon** key, and `NEXT_PUBLIC_SITE_URL` to the development origin. The latter must match Supabase Auth redirects. A publishable key was supplied and placed in this session's ignored local environment; its project association and continued availability in another environment have not been verified. The public key is client-visible; never use a service-role or secret key. Each operator must configure their own environment securely without printing the key.
- Before any future migration, complete and obtain approval for the backup and recovery procedure below. A public-schema count is not a complete database backup.

## Target identity: mandatory stop checks

Before linking or accessing any remote database, the operator and reviewer must independently verify in the Supabase dashboard that the **project reference**, not just the display name, is exactly `iuqucirynsvrbhnxzhyi`; verify the account/organization and development designation. Verify the local `NEXT_PUBLIC_SUPABASE_URL` is exactly `https://iuqucirynsvrbhnxzhyi.supabase.co` without displaying keys. If any identity, environment, permission, or migration history is unexpected, **stop**; do not proceed by guessing or selecting another project. Never use a production project's credentials, URL, or linked state.

After linking, verify the CLI's ignored `supabase/.temp/project-ref` file exists and contains exactly `iuqucirynsvrbhnxzhyi`. If absent or different, stop and investigate; do not assume a linked target. Before **each** remote command, repeat both the dashboard identity check and local link check. Every remote command below explicitly includes the development ref, so it does not rely solely on linked state. Before use, independently review the CLI configuration and environment for `[remotes]` overrides, `SUPABASE_*`, PostgreSQL service/connection variables, proxy/DNS settings and cached pooler details; use an authorized isolated CLI profile and network policy limited to VENDORA-DEV. Stop on any unexpected override or target resolution. These checks reduce risk but are not an absolute technical guarantee against operator error, a compromised CLI, configuration, DNS or credentials.

## Stage 1 — read-only preflight inspection (separate approval required)

Obtain explicit approval for this stage before linking or executing any hosted read-only query. This approval does not authorize a dry run, a migration, or changes to hosted settings.

### Authenticate and link (local preparation)

From the repository root in the trusted terminal, after the identity checks:

```sh
npx --yes supabase@3.5.0 --version
npx --yes supabase@3.5.0 login
```

Only if **none** of `supabase/config.jsonc`, `supabase/config.json`, or `supabase/config.toml` exists, run the following separately. Otherwise skip it. `init` writes local configuration; inspect the result before committing and never use `--force`.

```sh
npx --yes supabase@3.5.0 init
```

After rechecking the project in the dashboard, link only VENDORA-DEV:

```sh
npx --yes supabase@3.5.0 link --project-ref iuqucirynsvrbhnxzhyi
```

Linking writes local CLI state and can require project/database permissions. It is not a migration. Local link/cache files under `supabase/.temp/` and `supabase/.branches/` are ignored. Run this local check; if it fails, stop and resolve the mismatch before any remote command:

```sh
verify_dev_link() {
  if [ -f supabase/.temp/project-ref ] && [ "$(tr -d '\r\n' < supabase/.temp/project-ref)" = 'iuqucirynsvrbhnxzhyi' ]; then
    echo 'Linked project reference matches VENDORA-DEV.'
  else
    echo 'STOP: missing or unexpected linked project reference.' >&2
    return 1
  fi
}
verify_dev_link
```

Keep the function in the same shell; the remote commands below fail closed if it is missing or reports a mismatch. Only after the mandatory checks, inspect the migration list:

```sh
verify_dev_link && npx --yes supabase@3.5.0 migration list --remote=iuqucirynsvrbhnxzhyi
```

CLI help indicates migration listing may require database access; do not broaden permissions without review. Review the output and stop if the project identity or migration history is unexpected. Authentication and linking do not by themselves verify the database is empty or safe.

### Read-only inspection before any DDL

After the mandatory checks, review `docs/sql/vendora-dev-preflight.sql` and execute from the trusted CLI environment:

```sh
verify_dev_link && npx --yes supabase@3.5.0 db query --remote=iuqucirynsvrbhnxzhyi --read-only --output json --file docs/sql/vendora-dev-preflight.sql
```

The script inventories public relations and RLS policies, effective table/schema privileges for Supabase roles, function ownership/security/ACLs, default ACLs, role memberships, event triggers and the Auth user **count**. It uses a read-only transaction; it does not verify every schema, integration, storage bucket, backup, or row of data. It is a single SELECT returning one JSON object, not several SQL statements in one API request. Check every named inventory section and require `transaction_read_only` to be `on`; stop on truncation, missing sections, insufficient privileges or errors. This exact single-file method passed against disposable local PostgreSQL through CLI 3.5.0; linked hosted API behavior is not yet verified. A read-only transaction alone does not guarantee that unexpected user-defined functions or external integrations have no side effects. Use the least privilege available, review database-specific policies/functions first and stop on unexpected behavior. Treat results and any definitions as sensitive. An authorized database administrator should separately review non-system application schemas, ownership, extension-managed objects, migration history, Auth/Storage configuration, and potential policy or event-trigger interactions, without exporting user data unnecessarily. Check default privileges and inherited role memberships for unintended writes; `TRUNCATE` bypasses RLS.

### Inspect the existing trigger without changing it

After the mandatory target checks, an authorized database reviewer can inspect the event trigger, handler owner, security configuration, and function definition with this read-only command. It returns metadata and source, which may be sensitive; review privately and do not paste results into public issues or logs. It does not enable, disable, replace or execute the trigger:

```sh
verify_dev_link && npx --yes supabase@3.5.0 db query --remote=iuqucirynsvrbhnxzhyi --read-only "select e.evtname, e.evtevent, e.evtenabled, e.evttags, n.nspname as handler_schema, p.proname, pg_catalog.pg_get_userbyid(p.proowner) as handler_owner, p.prosecdef, p.proconfig, pg_catalog.pg_get_functiondef(p.oid) as handler_definition from pg_catalog.pg_event_trigger e join pg_catalog.pg_proc p on p.oid = e.evtfoid join pg_catalog.pg_namespace n on n.oid = p.pronamespace where e.evtname = 'ensure_rls';"
```

Confirm exactly one row, the expected `public.rls_auto_enable()` handler, enabled state, event/tag scope, owner, search path and behavior. Compare the reviewed definition with the intended migration DDL, including how errors are handled. Absence, differences, insufficient permissions, or uncertainty are stop conditions. Keep the trigger and function intact; review or changes require separate approval.

### Inspect the PostgREST schema watcher without changing it

After the target and preflight-approval checks, inspect its complete definition, event owner, handler owner, enabled state, tags and security settings using one read-only statement:

```sh
verify_dev_link && npx --yes supabase@3.5.0 db query --remote=iuqucirynsvrbhnxzhyi --read-only "select e.evtname,e.evtevent,e.evtenabled,e.evttags,pg_catalog.pg_get_userbyid(e.evtowner) as event_owner,n.nspname as handler_schema,p.proname,pg_catalog.pg_get_userbyid(p.proowner) as function_owner,p.prosecdef,p.proconfig,p.proacl,pg_catalog.pg_get_functiondef(p.oid) as handler_definition from pg_catalog.pg_event_trigger e join pg_catalog.pg_proc p on p.oid=e.evtfoid join pg_catalog.pg_namespace n on n.oid=p.pronamespace where e.evtname='pgrst_ddl_watch';"
```

The prior read-only inspection found an enabled (`O`) `ddl_command_end` watcher, with no event tag filter, owned by `supabase_admin`; `extensions.pgrst_ddl_watch()` has the same owner, is invoker-security, and has an empty search path. For listed DDL tags outside its named excluded schemas it issues `NOTIFY pgrst, 'reload schema'`. Foundation and onboarding table/function DDL are expected to notify; the corrective GRANT/REVOKE statements are not in its notification list. The CLI may also create its migration-history schema/table and alter its columns, potentially causing notifications. PostgreSQL delivers notifications on commit and can coalesce identical notifications within a transaction. Listener status and hosted behavior have not been tested. Verify the current complete definition and scope privately; do not modify either watcher. Stop on any unexpected result.

A previous connector inspection reported zero public relations, zero Auth users, no recorded migrations, and one public `rls_auto_enable()` function attached to enabled `ensure_rls`. These are time-bound observations, not proof that the database is empty or safe to initialize. Repeat the inspection and resolve any unexpected objects before proceeding.

## Backup, recovery and failure response — plan and approval required

No backup or restore has been performed or verified by this runbook. Before requesting migration approval:

1. The project owner must designate a database recovery owner and independent reviewer, identify an approved isolated **development-only** restore destination, and record the exact VENDORA-DEV source ref and permitted restore target. Never use N&D'S, Lender's Ledger, or production as a restore target. No destination creation or restore is authorized by this document.
2. The recovery owner must verify the project's available Supabase backup/PITR capability and retention for its actual plan. If insufficient, agree on a supported backup method and scope before proceeding; do not assume backups are enabled. Document recovery point/time objectives and the expected data-loss window.
3. Capture an owner-approved, timestamped recovery point or backup covering the required database schemas, data, ownership, grants, policies, functions, triggers and migration history. Separately inventory Auth, Storage objects, and service configuration: database backups may not include object contents, secrets, or all platform settings. Protect artifacts with encryption and restricted access outside the repository; record provenance, time, scope, location and integrity verification without exposing credentials.
4. After separate owner approval, restore into the designated isolated development-only destination using the method supported by the actual plan. The recovery owner and reviewer must verify the restored target identity, migration history, expected object and user counts, RLS/policies, effective grants, trigger definition and representative Auth/Storage behavior without exposing user data. Document discrepancies and successful restoration. Do not restore over VENDORA-DEV or any other existing project as a test.
5. If a future operation fails or has an unexpected result, **stop immediately**. Do not retry, repair migration history, reset, change the trigger, or run manual corrective SQL. Notify the owner and recovery owner, preserve sanitized error output, operation time, target ref and migration state, and restrict further writes using an owner-approved process. Inspect state read-only and assess partial application and data impact.
6. The owner must approve a specific recovery decision, target, recovery point and write outage before any rollback, restore, or corrective migration. Use the verified recovery method under the recovery owner's supervision, then independently recheck identity, migration history, grants, RLS, trigger state and critical workflows. Report residual data loss and unresolved issues; do not resume writes until the owner signs off.

If a backup cannot be created, a restore cannot be tested, or required coverage cannot be established, the migration remains blocked; escalate to the owner. A new/empty-looking database is not itself a verified recovery plan.

## Stage 2 — hosted dry run (separate approval required)

A Stage 1 approval does not authorize this stage. Repeat the mandatory target checks and obtain explicit owner approval for the exact dry run and backup/restore plan. No hosted dry run has been authorized by this runbook.

The local migration order is `20261209000000_foundation.sql`, `20261209000001_restrict_client_privileges.sql` (corrective privileges), then `20261209000002_initial_onboarding.sql` (one-time onboarding marker). Confirm all three files and remote migration history before any future action. Before **any** migration, inspect whether `public.organization_members` exists and, if so, privately inspect all existing memberships and their owner/user relationships. Quiesce merchant writes and maintain that quiescence throughout migration; verify the CLI executes the third migration atomically so its table lock covers the precheck and replacement function. The third migration intentionally aborts on any existing membership: do not delete or silently select an organization to make it pass. Obtain a separately reviewed reconciliation plan for any existing data. **No hosted migration or dry run is authorized now.** After separate owner approval of the preflight, backup/restore plan, and a specific dry run, a non-applying preview may be reviewed:

```sh
verify_dev_link && npx --yes supabase@3.5.0 db push --remote=iuqucirynsvrbhnxzhyi --dry-run --skip-vault
```

Repeat the target checks immediately before that command and confirm its output lists only the expected migrations in order. Even a dry run is not a substitute for a backup or hosted security tests. No executable live migration command is included here. A live application requires a further, explicit approval of the exact action and scope, target re-verification, and a separately reviewed CLI procedure; the Supabase connector migration API must not be substituted. Do not use `--include-all`, seed, role, repair, or reset operations without separate review. Do not create test accounts, change hosted Auth settings, or alter the trigger without separate approval.

### Stage 3 — live development migration (separate approval required)

Neither Stage 1 nor Stage 2 approval authorizes live migration. The owner must separately approve the exact migration action, target, maintenance window, recovery plan and verification scope. No executable live command is provided here. Before any future application, drain in-flight old onboarding requests as well as quiescing new writes; a table lock alone does not drain transactions that have not yet reached the membership insert. Reconfirm target, history and trigger state immediately beforehand. Migration application must use the pinned CLI, not the connector migration API.

### What a third-migration failure leaves behind

A disposable local PostgreSQL test using the exact CLI 3.5.0 and the three unchanged migration files simulated a membership before the third migration. The CLI returned an error: migration history contained versions `20261209000000` and `20261209000001`; the foundation tables, earlier onboarding function and legacy membership remained; `initial_merchant_onboardings` and version `20261209000002` were absent. The CLI had created its migration-history schema/table before applying the files. This is evidence for that local scenario, **not a guarantee of hosted state or a global rollback**. Other failure points or connection loss can yield different outcomes. Schema notifications may already have been delivered for committed files.

Stop and preserve sanitized evidence; keep merchant writes quiesced and do not deploy code requiring the missing table. Reinspect VENDORA-DEV history, all relevant objects, memberships, grants and trigger state read-only. Do **not** manually edit or repair migration history, delete membership data, rerun migrations, or issue ad-hoc corrective SQL. With separate owner approval, choose either a verified backup restoration using the approved recovery plan, or a separately designed and reviewed forward reconciliation procedure that explicitly preserves data and migration history. If neither is approved or safe, leave the system quiesced and escalate. Verify the actual state and critical workflows before any owner-approved resumption.

Following an approved development migration, separately approved hosted tests must validate effective ACLs, RLS and two-merchant isolation, concurrent onboarding with separate sessions, rollback, and real Auth/email/session/cookie flows. PR #1 remains open and blocked on review and these tests; no Phase 2 work is authorized.

## Production is a separate gate

This development runbook does not authorize or provide instructions to migrate, deploy, link to, or restore production. A successful development check does not imply production readiness. Production requires a separately reviewed deployment and recovery plan, explicit owner approval, isolated production credentials/configuration, and its own security and operational validation. Do not deploy to production under this runbook.
