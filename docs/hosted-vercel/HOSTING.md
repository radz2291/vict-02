# Portable bounded host and Vercel binding

## Scope and canonical compatibility

This separately authorized extension retains canonical activation pinning, effect
policy and storage semantics from `docs/VICT-SYSTEM-REFERENCE.md` sections 9–14 and
19. Existing local profiles remain supported. A bounded HTTP function is a host for
the existing runtime, not a replacement execution authority. No UI/Studio stage is
resumed by this package.

The public split is `@victframework/hosted` for authentication/request lifecycle and
`@victframework/hosted/vercel` for the platform configuration. Neither public contract
requires a named application, database provider or model provider. The generic
record workflow imports hosted/runtime/sdk/store-postgres and never imports Mastra.

## Request and failure protocol

1. Authenticate with a trusted server callback before parsing or opening storage.
2. Validate a bounded body; resolve the actor-owned scope from trusted identity.
3. Open runtime storage without migrations, acquire a durable lease, and restore
   the exact activation. Never resume an old run on the currently selected revision.
4. Execute bounded units only through the adapter's lease-bound ports. Context
   abort/time checks help stop new work, but do not grant effects or guarantee that
   an issued effect can be interrupted.
5. At completion or work deadline, release that lease generation durably. Release
   is serialized with guarded writes; a stale release never revokes a successor.
6. Read fresh actor-authorized durable state. Return continuation only for a durable
   wait, with exact run/activation/revision. Reauthenticate and compare these fields
   on the next request. Running, missing or unreadable state is uncertain. A blocked
   effect requires inspection; the handler does not retry it.
7. Await request-owned cleanup before success. A bounded settlement timeout returns
   `cleanup: unconfirmed`; it is not represented as a successful close or cancellation.

The helper's deadline races the work promise and emits an abort signal. A late
callback may still compute, so every mutation must be transactionally fenced. The
handler cannot make unguarded callbacks safe. A deployment must configure provider,
HTTP and SQL deadlines so ordinary settlement fits its reserve. Durable effect
receipts, actor tombstones, lease expiry and exact recovery remain store/runtime
responsibilities. Host process termination does not prove whether an external effect
was applied. No always-on worker, `waitUntil`, or background promise is required for
correctness.

Authentication failures, malformed inputs, callback exceptions, release/observation
errors and cleanup failures produce fixed codes. The log sink receives an allowlisted
code object only: no throwable, raw request, identifiers, provider payload, SQL or
credentials. Authorized application response data is not treated as diagnostic data.

## Current Vercel free constraints

Official documentation was read on **16 November 2026**. The [Functions limits](https://vercel.com/docs/functions/limitations)
page lists a 300 second maximum and 2 GB memory for Hobby Fluid functions. Request
and non-streamed response bodies have a 4.5 MB platform limit. This binding chooses
60 seconds total, with 45 seconds of work, 10 seconds for settlement and 5 seconds
for the response. The helper's default body bound is a smaller 64 KiB. Node runtime
is required; Edge is outside this profile.

[Cron pricing and scheduling limits](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing)
list Hobby jobs no more frequently than daily, with up to 59 minutes of scheduling
imprecision and 100 configured jobs per project. Cron invokes normal functions and
consumes their usage allocation. No cron is enabled by default. `createVercelDailyCron`
can emit only a fixed daily schedule; a trusted host must authenticate the maintenance
route. Retention/catch-up uses durable due work and bounded batches on actual requests
or an explicitly enabled daily invocation. No continuous scheduling or punctual
deletion deadline is promised. An application needing tighter timing must select an
eligible zero-cost trigger separately; this extension does not create one.

The [Hobby plan](https://vercel.com/docs/plans/hobby) is free within its resource
allocations; usage exhaustion can pause a feature. Deployment eligibility and usage
must be checked for the actual application. This implementation does not upgrade a
plan, enter a trial, provision a service, charge a model, or deploy anything. Free
hosting does not establish free model inference.

## Migration ownership, backup and cleanup

An operator-owned migration command opens the separately owned namespace with
`migrate: true`, then awaits `close()`; every request uses `migrate: false`. Missing or
incompatible schema fails closed. Runtime requests never reset schema or shared
passwords. Use a dedicated least-privileged runtime role after migration. Connection
pool maximum and SQL/connection timeouts must fit the request budget. TLS certificate
verification remains on; custom trust roots are explicit server configuration.

Back up the owned operational and conversational domains consistently while writers
are quiescent; include exact package artifacts, activation manifests and implementation
revisions needed for restoration. Restore into an isolated namespace, confirm ownership
and activation identities, and exercise blocked/uncertain receipts before any activation.
Do not claim this runbook itself proves backup/restore; real PostgreSQL evidence belongs
to the qualification record maintained by the stage manager.

The extension has no model prompt, memory policy, room/Desk schema, branding, owner ID,
or blanket quiet-write approval default. Any quiet writes remain an opt-in server policy
of exact capability revisions enforced by the existing governed bridge.

## Source evidence and remaining qualification

`packages/hosted/test/hosted.test.ts` checks auth-before-open, body bounds, exact observed
identity, durable-wait-only continuation, running/blocked uncertainty, late-work fencing
composition, post-commit errors, database-release failure, deadline cleanup uncertainty,
late-open disposal and canary-free logging. These are host-boundary tests, not a real
database fencing proof. The root qualification records the packed installed consumer,
real PostgreSQL overlap/fault coverage and exact candidate identities. No hosted Vercel
execution or deployment is claimed by these source checks.

Builder checkpoint: the isolated host-boundary command
`node node_modules/vitest/vitest.mjs run --config packages/hosted/vitest.config.ts`
passed **22/22** on 16 November 2026. An earlier attempt through the root Vitest
config encountered a partially installed Svelte compiler; a declaration check before
the runtime was built could not resolve its public package. Those were incomplete
toolchain/dependency observations, not claimed passes. Final declarations and real
PostgreSQL results are reported with the integrated exact candidate by the stage manager.

`examples/hosted-workflow/test/installed-consumer.mjs` requires an explicit loopback
`VICT_TEST_POSTGRES_URL`. It initializes a unique owned schema, launches eight separate
Node processes for start/replay/conflict/stale continuation/completion/actor/auth cases,
then drops only that schema and awaits connection close. It uses the built example
and public installed package exports. Running it against source-workspace packages
alone does not establish packed-install qualification; the same script must run in
the isolated packed consumer.

The local real-PostgreSQL example passed on **16 November 2026** using Node
**22.23.5** and the root-owned PostgreSQL **18.6** process. The eight scenarios ran
in eight separate Node processes: start and matching start replay returned 202 at
revision 5; conflicting digest and stale continuation each returned 409; a valid
continuation completed with `{ "total": 7 }` at revision 10; matching completion
replay returned the same durable result; another actor obtained a different run;
unauthenticated access returned 401. Every valid continuation retained activation
`v2_44968b64caad4579ed2ce979c4454796f63e724be75b9a6275e53c8ac9a14fe8`.
The proof dropped only its generated `record_proof_*` schema and awaited pool close.
The exact output is retained in
`examples/hosted-workflow/evidence/local-postgres-result.json`. The example TypeScript
build and owned-file ESLint check passed. An earlier example build ran before the
PostgreSQL declarations existed and against stale hosted declarations; the successful
build followed the root's dependency builds. These facts are retained separately
from the packed installed-consumer and independent-review results.

## Independent F2 failure and bounded repair

The first independent challenge found a **P1 blocking failure** in the record
example: observation checked only the incoming command's receipt. A PostgreSQL
trigger rejected settlement of `continue-command` after the runtime completed.
The continuation correctly returned 503 uncertainty, but replaying the earlier
applied `start-command` incorrectly returned 200 completion. This failure is retained
unaltered in `examples/hosted-workflow/evidence/independent-f2-command-uncertainty-red.log`;
the original verifier source/log remain in `.hosted-local/review/`. Earlier normal-path
passes did not demonstrate this fault boundary.

The bounded repair aggregates the example's two known command receipts on every
observation and before issuing new work. Any unresolved receipt prevents a new
command, signal or runtime attempt; a matching replay of another command cannot
hide uncertainty. It adds no store port or automatic reconciliation policy.

The original independent reproduction now returns 503 for the start replay, with
the continuation receipt still uncertain and the durable run still completed.
Its builder rerun is retained in
`examples/hosted-workflow/evidence/independent-f2-repro-green.log`.
The permanent `examples/hosted-workflow/test/settlement-faults.mjs` adds both directions:
failed continuation settlement followed by either replay remains uncertain; failed
start settlement followed by continuation remains uncertain, creates no continuation
receipt and leaves the waiting run at revision 5. An explicit test-only operator
path then reconciles the confirmed start command and continuation succeeds.
Both scenarios passed against local PostgreSQL with certificate-verified TLS and
Node 22.23.5; generated schemas were removed and pools closed. Output is retained in
`examples/hosted-workflow/evidence/receipt-uncertainty-green.json`.
This is a builder repair/recheck; the independent verdict and exact packed candidate
re-verification remain the stage manager's delivery gate.
The example TypeScript build and changed-file ESLint check passed, and all eight
normal installed-consumer scenarios passed again in eight separate processes;
that output is `examples/hosted-workflow/evidence/local-postgres-after-f2.json`.
