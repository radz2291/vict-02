# Generic hosted record workflow

This private example uses the installed public exports of hosted, store-postgres,
runtime and SDK. It never imports Mastra and makes no model calls. It is not an
application-domain storage system: its numeric records are synthetic test inputs;
run history is stored in the VICT operational domain.

`src/index.ts` exports `createRecordWorkflowHandler({ database, authenticate })`.
The application supplies its trusted authentication callback. The handler derives
the scope/run ID from the authenticated actor plus request ID, claims a durable
lease, uses all operational writes through `forLease`, pins or restores the exact
activation and reads durable observations after release. Explicit full retention
is used only so the synthetic final numeric output can be checked; a real app
must select its own data lifecycle policy.

Send an authenticated POST containing:

```json
{ "requestId": "sample-1", "action": "start", "count": 7 }
```

The normalization capability runs and parks at a durable signal wait. The 202
response supplies `continuation` with run ID, activation version and record revision.
Create a new handler/process and POST:

```json
{ "requestId": "sample-1", "action": "continue", "count": 7,
  "continuation": { "runId": "from-response", "activationVersion": "from-response", "recordRevision": 4 } }
```

Use the actual revision from the first response. It resumes the exact activation,
signals the durable wait, and reports the persisted `{ "total": 7 }` result. Actor
identity is never accepted from the body. Matching command receipts replay the
observed result; mismatching argument digests are rejected. Unsettled intents are
uncertain and never silently rerun.

Each request reads both known command receipts for its run. An unresolved start
blocks continuation, and an unresolved continuation remains uncertain even when a
client replays the already-applied start command. Choosing another action cannot
bypass receipt uncertainty or expose a completed result as settled. Reconciliation
is an explicit trusted operation, outside the request handler.

Before serving, call `migrateRecordWorkflow(database)` in an explicit operator
command, then use runtime options without `migrate`. This only prepares the owned
namespace; it neither provisions a cloud database nor deploys anything. Awaited
close disposes each request's pool. The included `vercel.json` selects a 60 second
Node budget and enables no cron. It is a binding template, not a deployable route
until the application's actual authentication and environment composition exist.

The root qualification installs packed artifacts into an isolated consumer and
uses a local PostgreSQL instance for the two-request/restart proof. No live Vercel
deployment is claimed by the example.

`test/settlement-faults.mjs` injects PostgreSQL settlement failures after the runtime
parks or completes. Run it with `VICT_TEST_POSTGRES_URL` pointing to a local database;
set `VICT_TEST_POSTGRES_CA_FILE` to verify local TLS. It creates and removes only
unique proof schemas. The root packed qualification runs this same test through
installed public exports.

The current [Vercel Node runtime](https://vercel.com/docs/functions/runtimes/node-js)
accepts a Web Standard `fetch` export. After composing the application's trusted
`authenticate` callback and server-only `database` configuration, its `api/index.ts`
can export `{ fetch: createRecordWorkflowHandler({ database, authenticate }) }` as
the default export. That routes Vercel's `Request` into the same bounded handler
exercised by the local qualification. This documentation was checked on 16 November
2026; the repository does not supply an application identity policy or run a deployment.
