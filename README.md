# CUBE TEST copy (local-only)

This checkout uses DynamoDB Local on this computer or, in development, on Zeus.

## What is wired up

| Concern | How it works |
| --- | --- |
| Authentication | Forced local session; Cognito values are ignored and replaced with loopback-only placeholders |
| Styling | Tailwind v4 with shadcn/ui in `components/ui` |
| Data | DynamoDB Local on an allowlisted endpoint with dummy credentials |
| Models | No Bedrock client or model call exists in this copy |
| Credentials | Hard-coded dummy DynamoDB credentials; shell AWS credentials and profiles are ignored |

## Running it

Start DynamoDB Local on port 8000. Development defaults to
`http://127.0.0.1:8000`. To use Zeus, set this value in `.env.local`:

```dotenv
DYNAMODB_ENDPOINT=http://192.168.1.250:8000
```

The local database maintenance scripts use the same setting. Restart the
development server after changing the endpoint.

```bash
npm install
npm run dev
```

The app is served at `http://127.0.0.1:3001`. No table creation or data import is
performed by these steps.

`scripts/load-env.sh` is intentionally disabled because it previously contacted
AWS Secrets Manager. If DynamoDB Local is stopped or unreachable, data operations
fail with a local-unavailable error; there is no AWS endpoint fallback.

Optimized builds always use DynamoDB Local on this computer:

```bash
npm run build
npm start
```

## Isolation controls

- `lib/dynamodb-local.mjs` validates the two supported URLs, supplies fixed
  dummy credentials, and checks the selected destination before each request.
  The client makes one attempt per request.
- `lib/auth-mode.ts` always selects local auth, including optimized builds.
- `lib/auth.ts` ignores Cognito environment variables and has no reachable AWS URL.
- `scripts/load-env.sh` exits without invoking the AWS CLI.
- The standalone RCBL integration script is also fixed to DynamoDB Local.

Run the offline isolation checks with:

```bash
npm run verify:isolation
```

## Table naming

Existing table names and the `p72_*` prefix are preserved for application
compatibility, but they are resolved only inside DynamoDB Local. This configuration
does not create tables or import data.
