# CF02 Stage 2D: real worker fixture

This is a synthetic, isolated comparison of the actual Quellight turn, queue,
worker and native Memory path. It is **not** proof of a governed repair, an
installed release switch, or Stage 2D closure. The unavailable provider is an
intentionally seeded fixture defect; it is not a finding about live Quellight.

## Run on MyTingkap

Use Node 22 and the project team's exact Stage 1 Quellight source archive. The
runner verifies its SHA-256 and checks the existing dependency tree against the
retained package lock. Only the changed pinned Mastra package is unpacked from
the exact retained tar. No package network install is needed. The temporary
PostgreSQL server binds only to IPv4 loopback and uses its own data directory.

```powershell
$archive = "$HOME\Desktop\RZ\VICT-CF02-Stage1-Evidence\quellight-proof-inputs\quellight-staged-app.tar"
$pg = "$HOME\Desktop\RZ\261116-VICT-Vercel\.hosted-local\tools\embedded-pg\package\native\bin"
$evidence = "$HOME\Desktop\RZ\VICT-CF02-Stage2-Evidence\s2d-worker-baseline.json"
& node scripts/fixtures/cf02-healer-worker.mjs $archive $qualifiedHostDirectory $pg "$env:LOCALAPPDATA\Temp" $evidence
```

The evidence path must not exist. The runner stops its own server before
returning. A marked `CF02-Healer-*` scratch contains only synthetic fixture
data, generated metadata and links into pre-existing dependencies. Only
remove your own stopped workspace; remove the junctions as links first and
do not recurse into the shared dependencies.

## Evidence

The fixture sends the same offline message into two equivalent room policies.
In the first, the real settled turn queues an observation. The real dispatcher
claims it, the real worker reports invariant `MEMORY_MODEL_CONFIGURATION_INVALID`,
and the native observation is not published. This blocked job stays blocked. In
the equivalent comparison, the constructor-selected offline model returns a
synthetic observation. The test drops the first post-publication acknowledgement,
then lets the actual dispatcher reconcile the same retryable job/native operation.
The same native observation and receipt remain, without additional inference.
The comparison replays the same Send request key without creating a turn or extra
worker job. An unrelated room's durable publication and queue are unchanged.
An intentionally disabled room still settles its turn; it queues no learning
and keeps the same rule revision. Foreign actor evidence is denied.

The composable `withFixtureDatabase` and `createHealerWorkerPort` exports give
the separate runtime proof only closed room aliases and sanitized statuses. The
private fixture maps those aliases onto its own PostgreSQL state. That port does
not select a release or grant authority; the governed composition must own
those decisions.
