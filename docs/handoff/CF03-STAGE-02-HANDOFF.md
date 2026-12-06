# CF03 Stage 02 — Native application binding handoff

**Authority:** bounded continuation under [System Reference v1.0.0](../VICT-SYSTEM-REFERENCE.md), [Stage 00](../architecture/CF03-STAGE-00.md), and the [accepted Stage 01 closure](../architecture/CF03-STAGE-01-CLOSURE.md). Verify the closure's exact product tree, a clean worktree and unchanged remote/branch lineage before implementing. The architecturally accepted source baseline is not a published package version.

## Scope and stop point

Exercise matrix 02-REUSE, 02-REFUSAL and 02-REPLAY and APP-001/004/008–010/012/014–016/020 plus TEST-002/004–007. Deliver one supported local serving/inspection binding in the application package, a real two-path reference app, and exact adversarial evidence. No general workflow authoring grammar, existing product migration, deploy, publish, managed hosting authority, broad SDK redesign or App Map UI. Stop at independent Stage 02 verification before Stage 03.

## Design constraints

Reuse the existing local description slot and its single generation-CAS serving pointer. Validate an immutable prepared native binding from actual renderer, registry, contract, runtime, and mounted resource adapter objects. Registered capability actions may target one exact declared graph/activation via a typed registration; reject mismatched capabilities/contracts and preserve the previous serving selection if preparation fails. Keep legacy measured-only host proof distinct. A caller's generation is a precondition, not authority. Server-resolved actor context and permissions govern both normal dispatch paths. Read-only projection exposes only what the actual mounted binding attests and does not claim a run. Keep application-description readers and legacy behavior compatible.

## Reference tests

Use synthetic fixtures and actual stock VICT UI through the standard serving entry. Show both a genuine browser Send through the pinned workflow and a different direct governed record update on the same reusable host. Inspect independent durable storage before/after, and correlate the installed relationship to the actual request and native run where applicable. Confirm missing provider, wrong contracts, stale/mismatched binding, spoofed/denied actor, and A→B→A capture all fail closed. Demonstrate committed-but-unacknowledged durable CREATE remains uncertain until confirmed by allowed evidence; retry same trusted intent and verify exactly one domain effect. Reusing the same run ID is only claimed if shown by native recovery. Existing SQLite UPDATE rejects idempotency keys; it serves the distinct direct path, not the artificial recovery proof.

## Commands and exit evidence

Use clean locked Node 24 checkout; run `npm ci --ignore-scripts`, `npm run build:hosted`, `npm run build`, `npm exec -w application-proof -- svelte-kit sync`, and `node scripts/check-foundry-skill.mjs`. Register a repo-owned `packages/application/test/cf03-native-binding.test.ts` test entry plus a launcher/fixture for both browser behaviors. Run:

```sh
NODE_OPTIONS=--experimental-vm-modules npm test -- --project unit --maxWorkers=2 \
  packages/application/test/cf03-native-binding.test.ts \
  packages/application/test/description.test.ts \
  packages/application/test/measured-host-description.test.ts \
  packages/application/test/cf03-description-revisions.test.ts \
  packages/application/test/release-binding-context.test.ts \
  packages/scaffolder/test/cf03-stage-01.test.ts
NODE_OPTIONS=--experimental-vm-modules npm test -- --maxWorkers=2
npm run typecheck
npm run verify:release-set
```

Add exact browser launch and data-check commands to the builder report. The verifier uses the regular UI and re-tests the negative cases and durable effect on an isolated candidate. Tie each claim to candidate SHA, normal entry point, action/target identity, selected generation and separately authorized receipt. Preserve unrelated known baseline failures explicitly; no new scope regression passes.
