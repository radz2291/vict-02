# Recoverable native memory and source authority

Candidate 11 supersedes the unadopted Candidate 10 schema and adds an explicit new-schema profile: `native-thread-recoverable` (`vict.mastra-postgres-native-memory@4`). The chat marker is `MASTRA_RECOVERABLE_MEMORY_ADAPTER_COMPATIBILITY`, revision `11-recoverable-native-memory`, with or without the genuine governed `recall` capability. Existing history, native maintenance and managed-context profiles keep their contracts. There is no implicit migration and no retroactive claim that old outcome-unknown operations are safely retryable.

## Public composition

```ts
const hosted = await createPostgresMastraStore({
  coordination: operationalStores.coordination,
  schemaName: 'library_native_memory',
  migration: 'verify', // apply only through the explicit schema operator
  memoryProfile: 'native-thread-recoverable',
});
const memory = new MastraMemoryService({
  store: hosted.store,
  actorId: authenticatedReaderId,
  config: libraryMemoryConfiguration,
  modelFactory,
  governedWrite,
});
const authority = await memory.authority(conversationId); // initial revision '0'
const result = await memory.observe({
  conversationId, operationId: durableJobId,
  authorityRevision: authority.revision,
});
```

The existing managed-context policy binds `memory.configurationRevision`; its ordinary history/Working Memory injection remains disabled. Native retrieval instructions still require the genuine source capability. The source access callback supplies the app's room/project/library subset. The recoverable configuration identity includes native adapter revision 4. Per-thread observation history and shared resource Working Memory survive normal configuration changes; new operations pin the new configuration. Reconciliation requires the original exact configuration. A prepared job whose input/shared WM has since changed is superseded, not applied over newer memory. A never-started old-policy job must be invalidated by the host if its product settings policy demands that.

The governed write request kinds are `observe`, `reflect`, `reconcile`, `revise-authority`, and `purge-invalidated`. Every one requires an actual declared VICT write operation and receipt. A later recovery attempt uses a new VICT turn/invocation occurrence while retaining the native operation ID; a killed original invocation does not become a fabricated completed receipt. The service's native journal and VICT invocation receipt answer different questions.

## Staging and atomic publication

The service captures the authorized original message IDs/content, existing native OM generations, shared WM, configuration hash and authority revision under the resource/thread fence. Native Observer and Reflector execute in disposable native `MemoryLibSQL`/`Memory` storage. A small private implementation of Mastra's exported `SqliteClient` contract uses one Node `DatabaseSync(':memory:')` connection for correct native transaction semantics and deterministic close. It is internal scratch storage, not a replacement public persistence profile. No file, credential or separate service is created. The package requires Node `^22.16.0 || >=23.11.0` because [StatementSync.columns()](https://nodejs.org/api/sqlite.html#statementcolumns) was introduced in those release lines. Node 22.23.5 is source-qualified; hosted Node 22.x must be qualified separately, including `StatementSync.columns()` support.

The initial pinned libsql `:memory:` experiment lost its schema after the native reflection driver switched connections. A file experiment retained detached transaction handles on Windows. Neither implementation is shipped. The final single-connection scratch path passed actual native observation and reflection and closes on model failure/success. Process loss discards its in-memory state. PostgreSQL is always the durable authority.

A completed native result is saved as a protected `prepared` checkpoint containing OM records and WM. One short PostgreSQL transaction then verifies the same authority/source and lease generations, replaces the thread's derived OM, updates resource WM, records the current derived revisions and marks the native operation completed. There is no provider call or wait inside this publication transaction. A failure after OM insertion but before WM update rolls back both; the prepared checkpoint remains available.

```ts
const recovery = await memory.reconcile({
  conversationId, operationId: durableJobId, authorityRevision: pinnedAuthority,
});
```

| State or outcome | Worker behavior |
| --- | --- |
| `completed` | Return saved result; no repeated model call or publication |
| `prepared` journal | Reconcile publishes saved result without another model call |
| Abandoned `running` | Reconcile first obtains the durable work fence, then marks `retryable`; shared native state was never changed |
| `retryable` disposition / `VICT_MEMORY_RETRYABLE` | A fresh governed attempt may retry the same native ID and exact config/source |
| `superseded` disposition / `VICT_MEMORY_SUPERSEDED` | Queue fresh work only if current product policy still wants it |
| `VICT_MEMORY_AUTHORITY_CHANGED` | Old correction/forget authority cannot execute; fetch current authority and reconsider the job |
| `VICT_MEMORY_SOURCE_CHANGED` | Original source/shared WM changed; reconsider a fresh job, never force old publication |
| `VICT_MEMORY_OPERATION_CONFLICT` | Identity/configuration reuse conflict; do not retry as if transient |
| `VICT_MEMORY_OUTCOME_UNKNOWN` | Inspect/reconcile the native record; do not blindly rerun an old write |
| `VICT_AGENT_THREAD_BUSY` | Another durable owner is active; host schedules a later attempt |

The normal native observation strategy already checks reflection thresholds and the result reports whether reflection actually happened. Manual `reflect()` invokes Reflector whenever active observations exist; it is not a cheap below-threshold polling operation. Hosts should not enqueue manual reflection after every observation.

A killed attempt before a checkpoint can repeat inference after reconciliation, but it cannot have partly published OM without WM. The framework does not claim exactly-once provider billing. A lost commit acknowledgment is resolved from the durable journal, not inferred from HTTP success or native `settled()` alone. Worker deadlines, schedules, dispatch transport and product after-response triggers belong to the host; this extension adds no inference duration, turn or output-token cap.

## Correction, forgetting and retained originals

```ts
await memory.reviseAuthority({
  conversationId, operationId: correctionCommandId,
  expectedRevision: currentAuthority.revision,
  revision: newUniqueAuthorityRevision,
  excludedMessageIds: suppressedOriginalMessageIds,
  correctedWorkingMemory: correctedProfileText, // null releases the override
});
await memory.purgeInvalidated({
  conversationId, operationId: cleanupJobId,
  authorityRevision: newUniqueAuthorityRevision,
});
```

Revision labels cannot be reused. Revision advancement takes a distinct brief authority fence, so it can invalidate a native job while that job's model is still running. Every old actor-derived OM/WM becomes invisible immediately; old selected-context/result reads are invalidated, and old jobs fail at checkpoint/publication. The host supplies a complete explicit list of excluded original message IDs. The framework does not infer semantic deletion or decide which other messages express the same fact.

A non-null `correctedWorkingMemory` is a protected owner override. It remains effective across rebuild and retry; Observer Working Memory mutation is disabled while it is active, while thread OM can continue learning. `authority()` exposes the override as `correctedWorkingMemory`; `inspect()` exposes `workingMemoryOverride` and the authority revision. A later governed authority revision with null explicitly releases that protection. Apps should explain that corrected personal text is owner-managed while protected.

Every generated assistant/tool message is stamped with the authority selected for its chat, atomically with original message persistence. The per-turn scope carries that revision through deferred saves. Authority advancement conservatively quarantines **all** prior generated outputs from future memory sources, including a response that finishes after the correction. Stable message upserts retain their original provenance. The original transcript and actual chat completion receipt remain truthful; quarantining does not invent cancellation or erase the conversation. User inputs are not generated outputs and remain eligible unless explicitly excluded.

`authority()` and `inspect()` expose `quarantinedMessageIds` separately from the host's `excludedMessageIds`. Native context, recall and stage capture filter both lists; publication remains source-fenced. Message/thread deletion also removes the matching provenance. Imports without selected chat context stamp the current authority on first insertion: the host must assert imported source eligibility, preserve original IDs and never re-import revoked derived text under new IDs as a repair. There is no implicit migration from the frozen Candidate 10 schema.

Native context, original-source recall and processing exclude the supplied source IDs. Recovery-profile source browsing uses stable thread IDs rather than potentially derived titles/metadata, preventing those fields from reintroducing a suppressed fact. Original message and part identities remain available for authorized nonexcluded sources. Private reasoning and provider metadata are not copied into model context or public snapshots.

Invalidation is immediate; physical cleanup may be pending while an active work lease drains. `purgeInvalidated` atomically removes invalidated native observations, clears stale checkpoint/result content, replaces old selected contexts with an invalidation marker, clears obsolete owner-override audit content and clears/resets stale shared WM. It preserves current-revision derived memory and original transcripts. The product should distinguish authority-applied from cleanup-completed using actual receipts, then schedule rebuilding from eligible sources. No success is invented while cleanup is busy.

Legacy import uses the existing public coordinator: `beginTurn(mastraThreadIdForConversation(id), mastraResourceIdForActor(actor))`, then `handle.run` and public memory-domain `saveThread`/`saveMessages`. Import stable original IDs/timestamps and user/final-assistant text under the declared import capability. No key or model is needed. Preserve the old schema; do not mutate its profile marker.

## Qualification status

Builder source tests cover native observe/reflect, shared WM, prepared publication rollback/reconcile without repeat inference, authority advance during model execution, protected correction, physical invalidated cleanup, safe retry and scratch close. The existing legacy profiles and both context profiles are regression-tested. Installed process-kill and live Vercel GLM evidence remain separate mandatory adoption checks; source green alone is not hosted acceptance.
