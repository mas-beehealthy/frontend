# BeeHealthy frontend

Expo SDK 58 / React Native application backed by the BeeHealthy API.

## Configuration

Set `EXPO_PUBLIC_API_ORIGIN` to the backend **origin only** (scheme, host,
optional port):

```bash
EXPO_PUBLIC_API_ORIGIN=https://api.example.test npm start
```

The client derives `/api` for application endpoints and `/api/auth` for Better
Auth. Missing configuration is an error, not a switch to mock data. Paths,
credentials, queries, and fragments are rejected. Use HTTPS outside localhost
development. **Current limitation:** the protocol check is commented out, so
this is deployment policy rather than an enforced validation guarantee; see
`../docs/development.md`. A physical device's localhost is not your computer,
and `backend`'s watch command is not an HTTP server.

Never put database credentials, AWS credentials, USDA keys, or auth secrets in
`EXPO_PUBLIC_*` variables.

## Backend-connected behavior

- Sign up/sign in before accessing account data. Native requests use the current
  Better Auth session cookie from SecureStore; web uses browser-managed cookies.
- Scan a receipt with the native in-app camera or photo library (web offers
  library import), upload its bytes to the backend-provided storage URL, and
  request backend parsing. Review and edit extracted fields and food matches
  before confirming.
- Search catalog/OpenNutrition food options in review; selecting an unpromoted
  reference result resolves it into the catalog before linking.
- Confirmed receipts enqueue background swap generation. While focused and
  empty, Swaps can show generation progress and re-check every 30 seconds for at
  most 10 minutes; suggestions may legitimately remain empty.
- Confirmation is successful only after the API returns a confirmed receipt.
  Backend failures remain visible and do not become local success.
- An interrupted manual confirmation retains its exact request and idempotency
  key across restarts so it can be retried without inventing local success. If
  recovery metadata cannot be read, the recovery controls direct you to history
  before explicitly clearing the pending retry; clearing it does not undo
  backend changes.
- Receipt history and detail load persisted server records and allow returning
  to unfinished receipt processing/review. Unsaved field edits and an unuploaded
  selected photo are transient UI state, not a durable offline queue.
- Home, the Pantry tab, profile preferences, food matching, saved/dismissed
  swaps, and recommendations use backend data. Mutations invalidate affected views; refresh
  reloads server state. There is no mock fallback when requests fail.
- Basket counts represent currently available pantry items, not food eaten or
  cumulative purchase quantities. Catalog-dependent results may legitimately be
  empty.
- Profile provides sign-out and a server-backed free/paid development toggle.
  The toggle does not integrate billing or enforce feature access.

Signed storage requests do not carry application cookies or idempotency headers.
Confirmation and upload allocation use stable idempotency keys; retrying a
confirmation with an unknown outcome must retain its original payload/key rather
than create a second receipt. Pantry consumption is not idempotent and must be
reconciled by refetching after an ambiguous failure.

## Development

```bash
npm ci
npm start
npm run lint
npm run typecheck
npm test
```

Use `npx expo install <package>` for SDK-compatible dependency changes. Routes
live in `app/`. Use `npm run ios` or `npm run android` to compile a local native
build, and `npx expo export --platform web` for the standalone web export.

Two known `npm test` failures in `test/config.test.ts` reflect the disabled
protocol guard described above; see [development checks](../docs/development.md#tests-and-validation-boundaries).

Playwright and Maestro exercise the app against a local synthetic fixture,
not the deployed API. See [Local UI testing](../docs/ui-testing.md) for
`npm run test:ui:web`, native builds and the release gate. See
[Web PWA](../docs/web-pwa.md) for manifest, Vercel and home-screen checks.

## Live environment requirements

Offline tests validate contracts and recovery behavior; they do **not** prove a
deployed database, auth, S3 upload, or Textract integration is healthy. No
deployment, migration, catalog import, or cloud write is performed by the test
suite.

The backend must be deployed with migrations applied and runtime secrets
available. Browser origins need credentialed API CORS and Better Auth trusted
origins; native auth needs the `beehealthy://` scheme. S3 must permit the signed
upload's required headers for browser clients. Cross-site browser cookie
restrictions may require same-site domain configuration. The food picker
searches promoted catalog foods and the loaded OpenNutrition index. Automated
matching and swap generation can use the server-side USDA fallback while that
index is empty; the read-only picker never invokes that fallback. OpenNutrition
attribution is not yet displayed in the UI and is required wherever its data
appears before public release.

See `../docs/README.md` for the cross-repository code map, API contracts,
receipt recovery, and live validation boundaries. Account deletion, recipes,
meal logging, and persistent offline drafts are not implemented capabilities.
See `../frontend-integration-plan.md` for contract details and the live acceptance checklist. Account deletion, meal logging, and persistent offline drafts are not implemented backend capabilities. Recipe suggestions are limited to users with an active subscription.
