# Governed native source recall

The generic source capability uses the pinned native Mastra `recall` protocol. It browses authorized original messages and threads; it does not promise semantic search or automatic discovery without a model choosing the tool.

```ts
const recall = memoryService.createSourceRecallCapability({
  revision: 'library-recall-1',
  permissions: ['library.sources.read'],
  access: {
    id: 'library.collection-access', revision: 'catalog-policy-7',
    allows: async ({ actorId, sourceConversationId, targetConversationId }) =>
      libraryPolicy.canReadSources(actorId, sourceConversationId, targetConversationId),
  },
});
```

Register that definition in the real VICT capability registry and include its exact id/revision in the activated agent profile. Use the normal governed bridge/turn runner. `capabilityTools.recall` must be the genuinely bridged definition belonging to the same `MastraMemoryService`; raw native tools and a same-named custom tool do not enable native retrieval instructions. Select `MASTRA_SOURCE_RECALL_ADAPTER_COMPATIBILITY` (revision `9-managed-native-recall`) for this composition. A marked tool from another service is rejected before the chat model factory runs. Without genuine recall the `8-managed-memory` path continues to suppress native retrieval instructions.

The host policy is trusted server composition, not model input. Its id/revision is recorded in selected memory context, alongside `retrievalTools: 'governed-native'`. It must return literal `true`; truthy malformed values are denied. The resource/thread owner check remains mandatory even if host policy allows. Thread-scoped retrieval cannot access another thread. Resource-scoped retrieval can browse only threads allowed by that policy. No product project, room or shelf rules live in the framework.

Native input examples (thread IDs use the exported VICT identity helper):

```ts
{ mode: 'threads', page: 0, limit: 20 }
{ mode: 'messages', threadId: mastraThreadIdForConversation('reading-notes'), detail: 'low' }
{ mode: 'messages', cursor: 'original-message-id', partIndex: 0, detail: 'high' }
```

Native cursor, page, date and part-detail semantics are retained. Native pagination bounds are source browsing controls, not model inference limits. Vector search remains disabled. The read facade filters thread counts and message cursors before native formatting. Original message IDs are retained. Private reasoning parts are replaced with an omission marker to keep original part indices stable; provider metadata is stripped. Native optional undefined output fields are omitted in its JSON delivery projection. This output passes VICT's actual output contract and durable read receipt, and denied reads never return a normal result. The per-call read wrapper uses the sanitized logger.

`service.recall()` and `service.context()` remain trusted-server raw native inspection methods; their returned SDK objects are not safe presentation objects and can contain stored reasoning/provider fields. Apps must not render or log them directly. Model-facing recall uses the protected projection above; selected-context snapshots separately omit private reasoning and provider metadata.

## Unrelated application composition

A library adviser can choose its own actor mapping and stable conversation IDs, a model profile named `library-model`, an immutable resource Working Memory template such as `# Reading preferences`, and appended observation/reflection instructions. A research assistant can instead set `workingMemory.enabled: false` while retaining thread OM and history. Model provider, credentials, prompt additions, access policy and maintenance scheduling are all supplied by the host; neither example imports a consuming product or inherits a product's defaults. See [managed context](MANAGED-CONTEXT.md) for activation binding and the service configuration in [state](STATE.md).

| Capability | Current contract |
| --- | --- |
| Native Observer, Reflector, resource Working Memory | Governed maintenance, explicit model/configuration, durable receipts and lifecycle journal |
| Managed chat context | OM + native WM + recent messages once; selected memory provenance |
| Original-source recall | Actual governed native read protocol with host authorization and safe projection |
| Semantic/vector search | Disabled; not qualified |
| Automatic dispatch and recoverable staged processing | Next separate candidate; current partial operations remain outcome-unknown |
| Correction/forget and source suppression | Next separate candidate; no blanket derived-memory deletion claim |

Builder source, exact installed consumer, independent review and live provider evidence are separate. C9 is the source-recall candidate, not a claim that all memory lifecycle work is complete.
