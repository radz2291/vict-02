# Managed native memory context

This is a generic server composition for an assistant such as a library adviser. It introduces no product rooms, provider credentials, schedule or UI. The installed API is in `@victframework/mastra` and the activation declaration is in `@victframework/runtime`.

## Exact profile

Create a new schema with `memoryProfile: 'native-thread-context'`. Its marker is `vict.mastra-postgres-native-memory@2`; it does not silently migrate a history or initial native maintenance schema. Bind the chat profile to `MASTRA_MANAGED_MEMORY_ADAPTER_COMPATIBILITY` (revision `8-managed-memory`). Pin both the new runtime archive and Mastra archive.

Construct `MastraMemoryService` with the authenticated actor, the same store, an immutable memory configuration, one model factory and a trusted `governedWrite` executor. The executor must invoke an actual declared VICT capability and persist its receipt; a callback that merely runs an effect is insufficient. The initial maintenance contract and installed qualification describe this boundary.

Declare the activation's memory policy:

```ts
const memoryPolicy = {
  kind: 'memory-policy', id: 'library.memory', revision: '1',
  config: {
    lastMessages: false,
    workingMemory: { enabled: false },
    semanticRecall: false,
    managedContext: {
      id: memoryConfiguration.id,
      revision: memoryService.configurationRevision,
    },
  },
};
```

The `managedContext.revision` is the service's content hash, not the caller-authored configuration revision label. It includes the native adapter revision, pinned upstream versions and captured configuration. The neutral registry rejects a policy that also enables its ordinary history or Working Memory injection. Adapter construction rejects a mismatched store/configuration/compatibility marker before invoking the chat model factory.

After installing this policy and activating the ordinary governed agent profile:

```ts
const assistant = MastraProductAgent.create(activation, {
  store: hosted.store,
  threadCoordinator: hosted.coordinator,
  managedMemory: memoryService,
  modelFactory,
  capabilityTools, // only tools from this activation's governed capability bridge
  tracing: { sampling: { type: 'never' } },
});
```

Use the normal VICT turn runner and its captured execution context. Before its provider call, the adapter verifies the actor, holds the existing durable thread fence, selects native observation context, native read-only resource Working Memory, recent unobserved messages and the native continuation reminder. Optional `lastMessages` on the native configuration controls upstream fallback history when no OM record exists; omission preserves the upstream default. If a no-op observation has already created an empty OM record, native `getContext()` instead returns messages after that record's boundary (all thread messages for a null boundary), even before active observations exist. This is context selection, not a provider output or turn limit.

Native `manageWorkingMemory` defaults to state-signal injection. This standalone selection path explicitly sets `useStateSignals: false` to use native read-only Working Memory instructions in `Memory.getContext()`. Native prompt text remains unchanged. The selection is passed through public Mastra `context`/`system` options, while the ordinary memory object saves only the new user/assistant messages. It never appends the selected history to the transcript and never combines it with another full history window.

## Quiet authorized inspection

`memoryService.selectedContext(conversationId, turnId)` returns an actor/thread-scoped record or null. Its `payload` has schema `vict.mastra-selected-context@1` and scope `memory-additions`, configuration hash, source-message IDs, observation ID/generation, system text and selected messages. Immutable activation/profile versions and instruction/memory-policy id/revision references link the selection to the governed turn. This is not a complete historical model-input transcript: base activation instructions, current input, tool definitions and later tool steps are outside this snapshot and explicitly listed among its omissions. It deliberately omits reasoning parts and provider metadata, with `omittedFields` recording this policy. Treat this as protected user content, never application logging. The explicit stage is `selected-before-call`: failed or aborted calls may still have selection records. This evidence records selected public memory context supplied to the chat adapter; it does not claim private model reasoning, a successful response, or observation execution. The actual turn outcome and native operation receipt remain separate.

Selection writes share the existing turn transaction fence. Reusing a turn ID with different selected context fails closed. Thread deletion removes its selection records together with original messages, observations and operation journal; it preserves shared resource Working Memory. Unauthorized actors are rejected before thread creation/model execution.

## Current boundaries

This slice composes managed context; it does not yet dispatch an observation job after chat completion. The host must enqueue a durable declared maintenance operation through a scheduler integration. Do not call an ungoverned native agent or make an ad hoc background promise from UI code.

When no qualified source-recall tool is installed, this slice selects native context with `retrieval: false`, suppressing native recall-tool instructions through the upstream configuration without editing prompt text. The separate read-only context Memory instance reads the same OM/WM and neither writes nor calls a model. `retrievalTools: 'disabled'` records this limitation in the selection. Candidate 9 adds [the genuine governed native source-recall capability](SOURCE-RECALL.md), its exact adapter marker and access-policy provenance. Known-thread `recall()`/owner `listThreads()` server reads alone do not enable native instructions.

Crash reconciliation, derived-memory correction/forgetting and full retention remain staged. Initial maintenance GLM evidence does not qualify this new chat-context profile. Source tests and installed/live evidence must remain separately attributed to their exact archive set.
