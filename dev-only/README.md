# Dev-only authentication

This folder contains development login code. Do not copy it to the production app.
Private signing and audit-retry files live separately in `.dev-auth/`, which is ignored
by Git and must also be excluded from production transfers and deployment bundles.

## Files

- `auth/users.mjs`: hashes and verifies Dev passwords.
- `auth/session.ts`: creates and verifies signed login cookies and revokes sessions on logout.
- `auth/session-store.ts`: keeps authentication state in the `DEV_AUTH` partition of the existing local RBAC table. Conditional writes enforce one active login per account, durable failed-login limits, inactivity, and the preceding successful sign-in. Old filesystem session markers are no longer accepted.
- `auth/audit.ts`: writes Dev sign-in outcomes, observed idle timeouts, and manual logouts to `p72-CUBE-AUDIT`.
- `auth/actions.ts`: login/logout Server Actions and sign-in attempt limits.
- `scripts/hash-password.mjs`: interactive password hash generator.

Local users and their password hashes live in the Dev RBAC table.
The session signing key stays in .dev-auth/session-secret.

With DynamoDB Local running, provision just the audit table from the app root:

```sh
node scripts/create-local-dynamodb-tables.mjs --audit-only --apply
```

If the table is unavailable, audit records are queued under `.dev-auth/audit-pending/`.
Subsequent audit events replay queued records when the table becomes reachable.
Idle timeouts are recorded when a request detects an expired idle window.

## Current integration status

The Dev login page and shared session entry point use the local password flow.
The notice dialog in components/notice-dialog.tsx uses the banner and version
from lib/notice-and-consent.ts. Its caller supplies the server actions that
enforce acknowledgment, so the CAC entry flow can use the same dialog with its
own actions. lib/session-policy.ts defines the current notice lifetime,
10-minute Administrator idle timeout, 15-minute nonprivileged idle timeout, eight-hour absolute session limit, and three-failure/15-minute lockout. One active Dev session is permitted per account; a new successful sign-in replaces the previous session. Existing sessions must sign in again after the session-store migration. Previous sign-in history is populated from new successful sign-ins; older audit rows are not backfilled.


## Production boundary

The folder name does not automatically exclude code from a build or deployment.
Exclude both `dev-only/` and `.dev-auth/` when transferring files to production.
Any future imports in shared files such as `app/page.tsx` or `lib/app-session.ts`
must also be omitted or replaced with production authentication during promotion.
Keep production CAC/Cognito authentication and production database configuration.
A development-specific commit or branch can provide an additional boundary when
this checkout is placed under Git version control.

## Dev Administration

DynamoDB Local is required for CUBE access checks. On a fresh local database,
create and initialize the RBAC table from the app directory with a new Dev username:

    node scripts/create-local-dynamodb-tables.mjs --rbac-only --apply --bootstrap-admin <username>

Bootstrap prompts for a password and succeeds once. Open Administration → Users & Access to add users by
email, set or reset Dev passwords, assign access, and disable or delete users.
For a Customer, select the billing accounts and permissions on the same form.
View Released Bills grants access to the latest released bill per selected account.
Prior periods, line details, and download/print are separate permissions.
Security Audit remains available to Administrators.

For a database that still uses the old Dev credential file, run
node scripts/migrate-local-dev-users.mjs to review the migration, then rerun it
with --apply. The migration imports existing credentials, skips deleted users,
and checks that an active Administrator remains. Archive the old users.json
under .dev-auth after verifying the migration. CUBE protects the last enabled
Administrator from disabling or deletion in the app.

To review a bill for release, open Billing, select a period, and choose View
Saved Bill. Release the reviewed version from that screen. A replacement stays
internal until released. No existing bill is released automatically.
