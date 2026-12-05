# PostgreSQL Mastra profile

Implementation candidate, 16 November 2026. Qualification results are recorded in STATE and evidence; this design record is not an independent verdict.

The additive factory is `createPostgresMastraStore({ coordination, schemaName, migration, leaseMs, logger })`. `coordination` is the typed PostgreSQL coordination object returned by `createPostgresStores`, so verified TLS, trusted server credentials, connection limits and the physical database are shared by construction. The memory schema is separate from operational and application data. An explicit migration command uses `migration: 'apply'`; bounded requests use `'verify'`. Neither Vercel, a database hosting vendor, an AI provider nor a product schema is part of this contract.

`VictMastraStore` is a real union of the existing LibSQL store and the hosted composite subclass. The hosted composite contains the pinned `MemoryPG` and `ObservabilityPG` public domains. It is not represented as a LibSQL object, and it does not expose unrelated Mastra editor/workflow domains as supported storage. The local marker remains revision 6 with its existing exact packages. Hosted profiles explicitly select `MASTRA_POSTGRES_ADAPTER_COMPATIBILITY`, revision `7-postgres`, with `@mastra/pg` 1.22.3 and `pg` 8.22.0 added. Existing local activation identities are preserved; migrating an activation to hosted execution is explicit and creates a different exact identity.

The dependency was selected from registry metadata: `@mastra/pg` 1.22.3 declares `@mastra/core >=1.63.1-0 <2.0.0-0`, covering the retained 1.64.0. Later 1.26.0 requires core 1.68 and latest 1.36.0 requires core 1.83, so using latest would not preserve this baseline. See the [exact registry version](https://registry.npmjs.org/@mastra%2fpg/1.22.3) and [official PostgreSQL storage documentation](https://github.com/mastra-ai/mastra/blob/main/docs/src/content/en/integrations/databases/postgresql.mdx). Source inspection used the exact package archive, not current-main code, for DbClient, domain construction and transaction behavior.

## Persistence fence

The public package also pins `@types/json-schema@7.0.15` as a dependency because
the exact upstream core's public declaration imports `JSONSchema7` while declaring
that type package only as a development dependency. Independent containment review
caught the missing installed-consumer dependency (F4); a workspace typecheck alone
had hidden it. This addition changes packaging, not runtime implementation.

A hosted turn obtains a database-clock lease for its thread/resource identity. `handle.run` enters both the memory async scope and operational `coordination.runWithLease` scope. Every memory query and transaction executes on the client passed by `coordination.withFence`: the lease row is locked, validated before SQL and validated again before commit. Operational callbacks, including stream publication and capability receipt changes using that same operational store, inherit the lease and use their own atomically fenced transaction. Delayed async callbacks retain the captured old generation and fail after release, takeover, expiry or deletion.

PostgreSQL triggers cover INSERT, UPDATE and DELETE for messages, threads and resource memory. They verify the actual row belongs to the scoped thread/resource, including old row ownership on updates. Transaction-local `set_config(..., true)` supplies only that transaction's scope; it is cleared at commit/rollback. There are no named prepared statements, session advisory locks, LISTEN listeners or persistent session settings. A transaction pool may replace the backend on the next transaction without affecting correctness.

Deletion first creates a sticky durable tombstone, invalidating existing work generations. It then removes messages and the thread in one fenced transaction under a deletion lease. Killing a process between tombstone and deletion leaves a resumable deletion, never permission for a new turn. Current scope deliberately excludes observational memory and semantic-recall/vector storage: observational-memory writes are rejected by the trigger, and the existing agent profile does not configure those subsystems. The resource memory shared by an actor is not silently deleted when one conversation is deleted.

The governed export wrapper acquires the same actor-scoped thread lease and requests all messages explicitly. Cross-actor calls fail before claiming or reading the conversation. Conversation message/thread retention is an explicit actor-scoped batch (`pruneActor`, or `executeMemoryPrune` with actorId). Thread retention uses durable tombstones; message retention claims a current work generation and skips busy threads. `executeMemoryPrune` requires actorId for hosted message/thread policies only. Its `spansMaxAgeMs` policy is namespace-wide trusted infrastructure maintenance and remains global within the owned Mastra namespace even when actorId is supplied. Hosts must not expose span retention as actor self-service. Caller deployment determines schedule and catch-up. No always-on scheduler is supplied.

## Diagnostics and lifecycle

`MastraSanitizedLogger` is wired into the actual Agent, Memory, Mastra registration and storage domains. Each log call emits a bounded receipt with severity, fixed code, timestamp and opaque correlation ID. It never reads the upstream message, arguments, exception properties, SQL or payloads. Driver failures are converted to fixed errors before they reach upstream domain handlers. Logging failures are surfaced with a fixed sink-failure code. Error-level receipts remain visible; dropping all console output is not the redaction mechanism.

Observability is a separately retained operational domain. It may flush after a turn's memory lease is released, because its safe span records cannot recreate a conversation. Existing input/output hiding and error redaction remain enforced. Do not treat this as authority to persist raw provider telemetry or private reasoning.

The application awaits the turn and `agent.flush()`, then `hosted.close()`, then `operational.dispose()`. Hosted close invalidates its remaining leases and waits for in-flight SQL; it does not end the shared pool. Deferred writes after close fail. A provider task that ignores cancellation may still consume time until the host terminates it; the database fence prevents it from restoring deleted data. A failed release emits a failure receipt and leaves expiry to free the claim; already committed content remains committed.

## Minimal composition

```ts
const operational = await createPostgresStores({
  connectionString: trustedServerDatabaseUrl,
  namespace: 'example',
  maxConnections: 2,
  // Default verified TLS; optional trusted CA belongs to this composition.
});
const hosted = await createPostgresMastraStore({
  coordination: operational.coordination,
  schemaName: 'example_mastra',
  migration: 'verify',
  leaseMs: 60_000,
});
const agent = MastraProductAgent.create(exactHostedActivation, {
  store: hosted.store,
  threadCoordinator: hosted.coordinator,
  modelFactory: () => createDeterministicOfflineModel(),
});
// Authentication/authorization supplies actorId; never trust request-body identity.
const result = await agent.runTurn(request, { activation: exactHostedActivation });
await agent.flush();
await hosted.close();
await operational.dispose();
```

The deterministic fixture and full profile construction are in `packages/mastra/test/postgres-storage.test.ts`; installed-consumer evidence is owned by the integration manager. The real-database suite runs only when `VICT_TEST_DATABASE_URL` is supplied and must not be described as passing when skipped.

## Builder observations retained

- First real PostgreSQL run: 4 hosted composition tests failed. The pinned observability domain creates default indexes with `CREATE INDEX CONCURRENTLY`, which PostgreSQL refuses inside the explicit migration transaction. The candidate now disables upstream default indexes and creates its required owned indexes without CONCURRENTLY inside the migration. The failure was not relabeled as a database or host success.
- Repaired focused source run: 9/9 passed against real PostgreSQL 18.6. Full Mastra source regression: 349 passed, 3 skipped on Windows (POSIX permission cases), 29 files passed and 1 skipped. See `mastra-source-regression.log`.
- TypeScript package build and `tsc -p packages/mastra/tsconfig.json --noEmit` passed. Full source regression preceded the final hosted-only transaction-liveness/schema-binding hardening; affected hosted cases were then exercised in the emitted fixture.
- Emitted public-export conversation fixture: 7/7 passed over verified local TLS, including actual provider failure, malformed helper arguments with no handler invocation, PostgreSQL trigger error, forwarded console capture, cross-thread rejection, delayed post-deletion write, actor export, 63-message pagination, restart and retention. See `mastra-emitted-conversation.log`. This particular run resolved workspace emitted packages; it is explicitly not the isolated packed-consumer verdict.
- Emitted owned-domain backup fixture: 1/1 passed using real `pg_dump`/`pg_restore`, restoring exact activation identity, conversation content, uncertain effect and deleted-thread tombstone. See `mastra-backup-emitted.log`.

Remaining evidence belongs to integration: isolated packed consumers and exact artifact hashes, process-kill/database-loss challenges, transaction-pool deployment evidence, and independent review. No Vercel/Supabase cloud request or live paid model call was made by this lane.

The installed quiet-write fixture adapts the existing public bridge suite in `tool-bridge.quiet-write.test.ts`. Differences are limited to real PostgreSQL stores with a unique owned schema/namespace, verified TLS when the local CA is supplied, awaited schema/pool cleanup after each test, a larger approval-expiry test budget, and bounded polling of both the durable approval record and the turn's `awaiting-approval` state. Two wildcard policy negatives were added. It retains the permitted exact revision positive, default approval, wrong ID/revision, malformed/duplicate/unresolved/read/irreversible rejection, hostile self-exemption, and terminal replay checks. Its first emitted run passed 7/7; isolated installation remains the root qualification runner's responsibility.

Root review then found that concurrent hosted `close()` callers could return before the original close drained SQL. A real PostgreSQL relation lock reproduced the bug (`mastra-close-red.log`). Store, coordinator and database close now retain one promise, so every caller awaits the same completion or failure. The test observes an actual database lock wait before invoking concurrent close calls, proves neither completes while SQL is stalled, and checks promise identity. The affected source suites passed 10/10 after repair (`mastra-close-green.log`); the package rebuilt successfully. The same regression is included in the public conversation fixture.

Independent review of source `3d165072285b9a97fcd3cd146417aedf6f217d53` subsequently found an admission race: close could finish while a turn or deletion was still checking actor ownership, then the pending operation could obtain a lease or invoke its callback after close. The repair tracks pending lifecycle operations, checks closure after each awaited admission step, releases any lease acquired during the race, and waits for that cleanup before close resolves. A deletion claim already sent to PostgreSQL can retain its sticky tombstone, but its lease is released and its callback is not admitted after close.

Four real PostgreSQL relation-lock regressions cover turn/deletion admission blocked at actor lookup or lease claim. They observe the actual database lock wait, verify close remains pending, and then verify rejection, no callback and no live owner after unlocking. The affected source suites passed 14/14 and the package build passed (`mastra-close-admission-green.log`). The reviewer's unchanged reproduction also passed against the emitted workspace packages (`mastra-close-admission-review-repro.log`). These builder results await independent verification of the final packed artifact. The span-retention wording above clarifies the existing trust boundary; it changes no retention policy or scheduling guarantee.
