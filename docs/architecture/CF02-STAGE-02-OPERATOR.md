# CF02 Stage 2B: governed operator design

S2A passed at 2fb1b963e5f49df400e5a0a0d4ec7fb58faae9e2. This is an S2B design candidate, not a claim that the operator is implemented.

## Two authority boundaries

An application-description key is a lookup hint. An installed or detached artifact does not authorize a change. The authoritative host must resolve the exact application, base release, draft and draft occurrence in the actor's already-authorized scope. A stale, wrong-app, ambiguous, opaque or unmapped element is refused with a fixed code. An hb1_ host binding does not become a canonical release or writable draft. No generic TypeScript editing or inferred key-to-path map.

The draft editor and release promotion are distinct. DraftAuthoring already requires actor, turn, operation identity, draft/occurrence and expected revision, and journals application at the mutation boundary. ControlPlaneService already governs ChangeSet creation, content-bound validation/simulation/evidence, approval, release selection, durable receipts and replay; the CLI already exposes those typed operations. Do not build a second state machine, a new direct-write endpoint or an automatic approver.

## Proposed thin slice

1. Have one explicit host registration resolve a structural key against a current, locally installed description and a pinned writable draft occurrence. Begin with one node in a disposable app, not a catch-all mapping or Quellight's opaque host continuation. Keep the resolver inside the trusted composition; the detached artifact, client input and generic agent cannot supply authority. Return only safe target identifiers or a fixed refusal.
2. Freeze a content-bound proposal for one supported declaration edit. Preserve app identity, exact active release/selection occurrence, draft ID, occurrence ID, revision, edit digest and operation identity. Re-read on check. Draft apply can happen only through the existing revision-checked atomic journal; approval to affect the release is separate. Do not get a fresh revision merely to make a stale proposal apply. Reuse one typed CLI flow; no raw HTTP recipes.
3. Route the resulting candidate through compiled declaration validation and the existing test/evidence path. Promotion must use normal ChangeSets, same actor scopes, exact version, evidence revision/content and durable receipts. Check current selection revision at mutation, not just release equality: an A to B to A move is still a new occurrence. If the existing ChangeSet seam cannot carry that guard for a structural proposal, stop and review the smallest compatible extension rather than narrowing the stale test.

## Proofs before claiming S2B

One real typed propose/test/read-back on a disposable installed fixture, with a change that can be explained and compared using S2A. Capture active/source addresses separately. Explicit negative cases: detached-only authority, unknown or wrong-app key, opaque target, ambiguous and moved occurrence, stale draft after proposal and after check, replaced selection including A/B/A, wrong-target and denied approval, changed content/evidence, and same-operation replay without a second effect. Record what applies only to drafts, what requires approval, and the exact mutation receipt. Do not treat source-only proof, a fake authority, or only earlier generic ChangeSet tests as end-to-end coverage. S2D still requires its eight-step stopped-learning proof.


## Exact integration contract for the first proof

Reviewed gap: application-proof already provides an actual SvelteKit serving entry, compiler, component registry, renderer, adapter and canonical release binder; it does not provide an authorized draft tied to description keys. Compose the real fixture, adding an explicit local-only registration for one declared ordered occurrence (sa.summarize if its parent declares the order); allow one closed reorder edit of that occurrence. The existing research-instructions draft fixture is only a journal pattern, not this app proof. If no document order can be changed and seen through the real renderer, choose another declared ordered child of this same fixture and record why.

### O1: versioned selection occurrence guard

Use an opt-in release base field expectedSelectionRevision (a nonnegative safe integer, or the existing absent-selection convention). Compile and validate it as closed plain data; require version and occurrence to agree. Historical ChangeSets lacking it retain byte-for-byte content identity and behavior. New proposals bind it through base, canonical content hash, authoritative check/evidence and approval, and the durable operation guard used on recovery. Do not substitute a selection read at commit. New guarded release operations fail closed when their control store does not support the occurrence guard. Never let an older adapter silently ignore a newly supplied guard.

Extend RuntimeControlStore.selectRelease and its optional applyReleaseOperation composition so version and revision are compared atomically with the selection mutation and receipt. Test adapting all supported stores for this proof, or explicitly scope support to implementations with atomic compare-and-set and conformance tests; do not claim production adapters. Ensure publish-and-select does not publish an orphan release on failed occurrence checks for this path; require transactional composition or pre-publish the immutable compiled candidate in the disposable system where release visibility and activation are separately tracked. Recheck old and new behavior across replay and restart; operation identity and journal guard always carry the same expected occurrence.

### O2: typed fixture draft composition

Register a bounded authenticated fixture command group at the existing server/CLI command seam. Authentication and command composition own actor, turn, operation and allowed command capability. Client arguments may only provide a structural key, proposed position and a previously returned opaque proposal handle when checking or applying a draft; never use caller-supplied actor, role, path, scope or target identity. The trusted host resolves from the current canonical description, app-scoped draft registry and exact rendered declaration; pin the selection occurrence and draft revision in the proposal. No ability to set a target different from that resolved key. Keep preview separate from apply. The journal rechecks authorization, cancellation, occurrence, revision and edit binding at commit. Only draft state changes here. Unsupported/ambiguous/opaque targets return fixed refusals. Fixture-only registration must not accidentally widen normal server capabilities.

### O3: candidate build, approval and serving read-back

The host compiles the exact journaled declaration and records its digest and canonical release/adapter identities; authoritative validation binds that exact candidate. Test under the same proof host path with denied writes and a read-back of the changed order. The existing ChangeSet propose, check, evidence, decide and commit commands govern promotion. The test must independently see which release the serving/capture slot adopted, not just a control-store row, and must demonstrate no install or render adoption on denial, wrong target or stale selection, plus replay with no second effect. Do not substitute an hb1_ receipt, a mock HTTPS contract, or a generic control simulation for the actual served candidate. The S2D Quellight memory proof remains separate.
