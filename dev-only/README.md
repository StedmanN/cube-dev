# Dev-only authentication

This folder contains development login code. Do not copy it to the production app.
Private account configuration lives separately in `.dev-auth/`, which is ignored
by Git and must also be excluded from production transfers and deployment bundles.

## Files

- `auth/users.mjs`: verifies passwords against `.dev-auth/users.json`.
- `auth/session.ts`: creates and verifies signed login cookies and revokes sessions on logout.
- `auth/session-store.ts`: keeps active session markers in `.dev-auth/sessions/` and removes them at logout or after absolute expiry.
- `auth/audit.ts`: writes Dev sign-in outcomes, observed idle timeouts, and manual logouts to `p72-CUBE-AUDIT`.
- `auth/actions.ts`: login/logout Server Actions and sign-in attempt limits.
- `scripts/hash-password.mjs`: interactive password hash generator.

From the app root, generate a password hash with:

```sh
node dev-only/scripts/hash-password.mjs
```

Private files remain in their original locations:

```text
.dev-auth/users.json
.dev-auth/session-secret
```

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
nonprivileged idle timeout, and absolute session limit.


## Production boundary

The folder name does not automatically exclude code from a build or deployment.
Exclude both `dev-only/` and `.dev-auth/` when transferring files to production.
Any future imports in shared files such as `app/page.tsx` or `lib/app-session.ts`
must also be omitted or replaced with production authentication during promotion.
Keep production CAC/Cognito authentication and production database configuration.
A development-specific commit or branch can provide an additional boundary when
this checkout is placed under Git version control.
