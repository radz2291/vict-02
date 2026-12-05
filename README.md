# Vict

An agent-native application operating layer. Important application behaviour is
represented as an explicit, inspectable graph that can eventually be versioned
and safely changed by humans and agents together.

**Starting a project with CF02?** See the [development guide](docs/CF02-DEVELOPMENT.md) for an exact, local install and the Review Desk example.

This repository is the greenfield kernel with durable identity, stores, and
(Stage 03) durable orchestration:

- `packages/contracts` — executable input/output promises
- `packages/kernel` — pure graph compilation and execution semantics
- `packages/runtime` — capabilities, policy, semantic store ports, durable
  run lifecycle, in-memory store, capability-pack installation
- `packages/store-sqlite` — SQLite adapter for the store ports (built-in
  `node:sqlite` driver, forward migrations)
- `packages/application` — framework-neutral Application Definition
  compiler, canonical identity, release manifests, renderer and
  application-data contracts with shared conformance fixtures
- `packages/sdk` — the stable authoring ABI (contracts, capabilities,
  graphs, packs, applications, resources, releases; no runtime dependency)
- `packs/notes-pack`, `packs/ledger-pack` — offline capability packs
  passing the shared pack-conformance suite
- `examples/ara-proof` — deterministic, offline ARA conversation proof
- `examples/orchestration-proof` — deterministic, offline Stage 03
  orchestration proof (decision route, fork/join, durable signal wait,
  keyed-write retry/reconciliation across a restart boundary)
- `examples/application-proof` — Stage 04 SvelteKit vertical proof:
  one neutral Application Definition rendered by a generic catch-all host
  with a typed view, contract-validated form, local action, real VICT
  capability action, and a custom component resolved by id/revision
- `packages/renderer-svelte` — Stage 05 canonical SvelteKit renderer:
  generic application host (`VitApp`), built-in role components (tables,
  charts, forms, tabs, dialogs/drawers, status, conversation, …),
  responsive navigation, semantic theme tokens, accessible defaults
- `packages/appdata-sqlite` — Stage 05 production SQLite
  application-domain data adapter with a separate versioned
  application-domain migration API (built-in `node:sqlite`)
- `packages/scaffolder` — Stage 05 one-time SvelteKit application-host
  scaffolder (deterministic, non-destructive, path-safe, idempotent)
- `packages/mastra` — Stage 06A optional Mastra adapter over the neutral
  ProductAgent boundary (pinned Mastra versions, governed tool bridge,
  durable approvals, cancellation/reconciliation, offline model fixture)
- `packages/control` — Stage 06B control plane: actors/roles/scopes,
  ChangeSets with immutable content identity, approvals, activation and
  Application Release governance, agent-turn governance, audit events
- `packages/server` — Stage 06B VICT-owned server boundary: versioned
  HTTP commands, resumable SSE for `vict.agent-stream@1`, authenticated
  actor composition, remote Application data adapter
- `packages/cli` — Stage 06B typed operator/developer commands over the
  shared versioned command surface (no direct store access)
- `examples/reference-app` — Stage 05 complete reference application:
  one neutral `vict.application@2` definition plus explicit
  renderer/component-registry/SQLite-data/runtime bindings producing the
  full working application (dashboard with chart, conversation with a
  durable VICT processing action, searchable/sortable/paginated records
  table, validated create/edit forms, tabs, dialog/drawer, status,
  custom component island, theme-token customization, and the complete
  safe-state vocabulary)

Stages 1–4 are independently verified (Stage 4 disposition:
VERIFIED WITH NON-BLOCKING ISSUES — STAGE 05 PERMITTED). Stage 5 — the
application delivery layer — is independently verified and formally
closed (2026-09-04, VERIFIED WITH NON-BLOCKING ISSUES): the canonical
SvelteKit renderer, the one-time host scaffolder, the extended
`vict.application@2` surface vocabulary, the SQLite application-domain
adapter with separate migrations (OPEN-014), and the complete §17.10
reference proof. Renderer and application builds are warning-free;
accessibility and real-browser (desktop + mobile) scenarios are
automated. See
`docs/architecture/STAGE-05-APPLICATION-DELIVERY.md` and
`docs/report/VICT-STAGE-05-REPORT.md`.

Stage 6 — control plane, API, and product-agent integration — is one
formal stage with two increments. **Stage 06A (product-agent foundation)
is independently verified and formally closed** (2026-09-06, disposition
VERIFIED WITH NON-BLOCKING ISSUES — STAGE 06A CLOSED — STAGE 06B
PERMITTED): the neutral versioned product-agent boundary, the pinned
Mastra adapter (`@victframework/mastra`: `@mastra/core` 1.64.0, memory 1.28.2,
libsql 1.22.3, observability 1.17.5) with the deterministic offline model
fixture, governed deletion fencing with receipt-backed reconciliation,
dedicated Mastra storage with retention/pruning, and POSIX containment.
**Stage 06B (control plane and governed remote execution) is implemented
and awaiting fresh independent audit**: actors/roles/scopes with
default-deny, ChangeSets with immutable content identity and
content-hash-bound approvals, activation and Application Release
publish/select/rollback governance (`@victframework/control`), the final
`vict.agent-stream@1` field-level schema (OPEN-015 decided), versioned
HTTP commands and resumable SSE (`@victframework/server`), the governed capability
tool bridge with durable approvals, cancellation and restart
reconciliation (`@victframework/mastra`), remote Application data bindings, and
the typed operator CLI (`@victframework/cli`) — proven by real child-process
SIGKILL fixtures and an adversarial canary leakage matrix, gated by
`verify:stage6b`. Stage 06 remains In Progress and is not yet Verified;
Stage 07 remains blocked. See
`docs/architecture/STAGE-06B-CONTROL-AND-GOVERNED-EXECUTION.md` and
`docs/report/VICT-STAGE-06B-REPORT.md`.

Stage 4 details — the capability and application authoring foundation: the SDK is now a lightweight authoring ABI below the kernel and
runtime (`@victframework/contracts → @victframework/sdk → @victframework/kernel → @victframework/runtime`),
capability packs install explicitly with least-authority permissions,
configuration and secret resolution, and a framework-neutral
Application Definition compiles into an immutable plan with canonical
`applicationVersion` and Application Release manifests. A minimal
SvelteKit vertical proof renders one neutral definition through a generic
catch-all host. See
`docs/architecture/STAGE-04-CAPABILITY-APPLICATION-AUTHORING.md` and
`docs/report/VICT-STAGE-04-REPORT.md`.

## Quick start

```bash
npm install
npm test             # deterministic, offline tests (unit + integration)
npm run example      # run the ARA proof
npm run bench        # in-memory and SQLite-backed benchmarks
npm run verify:stage2  # Stage 02 aggregate verification
npm run verify:stage3  # Stage 03 aggregate verification (conformance,
                       # crash/restart fixtures, offline proof, packed
                       # orchestration consumer)
npm run verify:stage4  # Stage 04 aggregate verification (authoring ABI,
                       # packs, application model, isolated packed
                       # consumers, SvelteKit proof)
npm run verify:stage5  # Stage 05 aggregate verification (renderer + SQLite
                       # application-data conformance, migration/restart
                       # fixtures, warning-free SvelteKit builds, complete
                       # reference application proof incl. real-process
                       # HTTP and real-browser scenarios, packed
                       # scaffolder consumer)
npm run verify:stage6a  # Stage 06A aggregate verification (product-agent
                        # foundation: adapter, deletion fencing, storage,
                        # containment, packed adapter consumer)
npm run verify:stage6b  # Stage 06B aggregate verification (control plane,
                        # actor boundary, HTTP/SSE, CLI, SIGKILL fixtures,
                        # canary matrix, conformance parity)
npm run example:application  # build + DOM-level tests for the Stage 04
                             # SvelteKit application proof
```

## Durable local store quick start

```ts
import { createRuntime, defineCapability, defineGraph } from '@victframework/sdk';
import { createSqliteStores } from '@victframework/store-sqlite';

const stores = createSqliteStores({ path: 'vict.db' }); // or ':memory:'
const runtime = createRuntime({ stores });

runtime.registerCapability({
  id: 'app.echo',
  revision: '1',
  effect: 'pure',
  invoke: (input: { text: string }) => input,
});

const activation = await runtime.activate(
  defineGraph({
    id: 'app-graph',
    entry: 'only',
    nodes: [{ id: 'only', capability: 'app.echo' }],
    edges: [],
  }),
);
if (!activation.ok) {
  throw new Error(`activation failed: ${JSON.stringify(activation.issues)}`);
}

const result = await runtime.run({ text: 'hello' }); // run + events are durable
const record = await runtime.getRun(result.runId);

await stores.dispose();
```

After a process restart, in a fresh process:

```ts
const restored = await runtime.restoreActivation(graphDefinition);
// exact match required: current code must reproduce the stored activation
// exactly, or restoration fails without executing anything

await runtime.recoverInterruptedRuns();
// runs left nonterminal by a previous process become 'blocked';
// nothing is replayed; recovery is idempotent
```

Notes:

- Payload retention defaults to `'summary'`. The complete output is stored
  only under explicit `'full'` retention — which makes the caller/operator
  responsible for the sensitivity, access control, minimization, and
  lifecycle of the persisted content.
- Inputs are never stored, including under `'full'` retention.
- One local runtime owner per database file. To discard a disposable local
  development database, delete its file (`vict.db`, plus `-wal`/`-shm`
  sidecars when present); Vict never deletes databases automatically.
- Requires Node `>=22.13.0` (built-in `node:sqlite`).

## Durable orchestration (Stage 03)

Graphs can branch, wait, retry, and survive process loss:

```ts
const activation = await runtime.activate(
  defineGraph({
    id: 'pipeline',
    entry: 'decide',
    nodes: [
      { id: 'decide', kind: 'decision', capability: 'app.route' },
      { id: 'f', kind: 'fork', join: 'j' },
      { id: 'a', capability: 'app.prepare' },
      { id: 'b', capability: 'app.prepare' },
      { id: 'j', kind: 'join', fork: 'f' },
      { id: 'gate', kind: 'wait', wait: { kind: 'signal', name: 'approve' } },
      {
        id: 'apply',
        capability: 'app.apply',              // effect: 'write', idempotency: 'keyed'
        retry: { maxAttempts: 3, retryOn: ['timeout'], backoff: { kind: 'fixed', delayMs: 100 } },
      },
    ],
    edges: [
      { from: 'decide', to: 'f', kind: 'route', key: 'go' },
      { from: 'f', to: 'a', kind: 'branch', key: 'a' },
      { from: 'f', to: 'b', kind: 'branch', key: 'b' },
      { from: 'a', to: 'j' },
      { from: 'b', to: 'j' },
      { from: 'j', to: 'gate' },
      { from: 'gate', to: 'apply' },
    ],
  }),
);

const parked = await runtime.run('request');   // parks at the durable wait
await runtime.signal({
  runId: parked.runId,
  waitId: parked.waits![0].waitId,             // exact wait addressing
  signalId: 'approval-1',                      // caller idempotency key
  signalName: 'approve',
  payload: 'approved',
});
const final = await runtime.resumeRun(parked.runId); // drive to terminal/quiescent
```

- `resumeRun` resolves the run's EXACT pinned activation (revision-pinned);
  activation selection changes never affect suspended runs; missing
  artifacts block instead of substituting.
- Retries are bounded, classified by safe stable codes, and durable
  (survive restart via the due-timer pump: `runtime.processDueTimers`).
- Ambiguous unsafe effects (non-keyed writes, irreversible operations) block
  for operator resolution (`runtime.resolveBlocked`, denied by default).
- Cancellation is a durable, cooperative, idempotent request:
  `runtime.cancel({ runId, requestId, reasonCode })`.

See `docs/architecture/STAGE-03-DURABLE-ORCHESTRATION.md` for the full
model, state diagrams, effect/ambiguity rules, and operational limits.

## Documentation

- `docs/architecture/NIGHT-01-FOUNDATION.md` — the kernel and why it exists
- `docs/architecture/STAGE-02-STORES.md` — store ports, SQLite adapter,
  migrations, restart/interruption semantics
- `docs/VICT-SYSTEM-REFERENCE.md` — authoritative system reference
- `docs/architecture/STAGE-03-DURABLE-ORCHESTRATION.md` — durable
  orchestration: tokens/attempts/waits, retries, cancellation, blocked
  resolution, exact-activation resume, checkpoint boundary
- `docs/report/VICT-STAGE-03-INDEPENDENT-RE-AUDIT.md` — authoritative Stage
  03 disposition: verified with non-blocking issues; Stage 04 permitted
- `docs/handoff/VICT-STAGE-02-HANDOFF.md` — Stage 02 scope
- `docs/handoff/VICT-STAGE-03-HANDOFF.md` — Stage 03 scope
- [Accepted Studio Designer on main](docs/studio/DESIGNER-MAIN-INTEGRATION-2026-10-22.md) — integration checks, retained limits and launch
- `docs/ui-foundation/STATE.md` — UI foundation workstream entry point
  (reusable UI/authoring contracts; see that directory's README-level docs)

## Package namespace and licensing (Stage 07A, 2026-09-09)

The canonical public npm namespace for VICT packages is
**`@victframework/*`**, published by npm user `rz1` through the
`victframework` organization. The former development-only `@vict/*`
names are superseded and never published; historical reports and
handoffs that use `@vict/*` refer to the same packages under their
former development names.

The public release set (13 packages), its exact versions, the immutable
compatible release-set identity, supported runtimes, and the
install/rollback procedure are recorded in
[`docs/RELEASE-COMPATIBILITY.md`](docs/RELEASE-COMPATIBILITY.md).

VICT is licensed under **Apache-2.0** (see [`LICENSE`](LICENSE)).
