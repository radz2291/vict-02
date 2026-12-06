# CF03 Stage 01 — Application semantics handoff

**Authority:** proposed execution brief under [VICT System Reference v1.0.0](../VICT-SYSTEM-REFERENCE.md), [Stage 00](../architecture/CF03-STAGE-00.md) and [proof matrix](../architecture/CF03-ACCEPTANCE-MATRIX.md). Do not execute until the Stage 00 closure records the accepted handoff commit and an independent verifier has accepted the gate.

**Product baseline:** `55d64f119dfd694bbd4c5031fc4a97862c7e5c8b`, tree `37d308d2bbd58832d669130edf165998b2b9b934`. The accepted Stage 00 docs commit will be the Stage 01 branch parent; its source tree may differ from this baseline only for accepted Stage 00 files. Reconcile moving refs and concurrent work before creating a clean isolated Stage 01 branch.

## Work boundary

Deliver 01-KEYS, 01-PURPOSE and 01-EVIDENCE in the proof matrix. Exercise GOV-001/002/004/005/007, APP-002/003/007/011/014/018/020, and TEST-001/002/004/005/007. Reuse the existing SDK, application compiler/description, scaffolder composite authoring, and their test surfaces. Use a directly runnable two-module authoring fixture with a stock control, an action, a contract and a named workflow or capability reference. Source claims must be revision-bound. No runtime, host admission, application migration, release policy, App Map, package publication or deployment changes. Escalate only if no compatible reader path or a material design fork exists.

## Baseline ladder and candidate commands

Use Node 24 and the locked versions; record versions and command outputs for both baseline and candidate. Baseline known failures stay visible.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build:hosted
npm run build
npm exec -w application-proof -- svelte-kit sync
node scripts/check-foundry-skill.mjs
NODE_OPTIONS=--experimental-vm-modules npm test -- --project unit --maxWorkers=2 \
  packages/sdk/test \
  packages/application/test/canonical-boundary.test.ts \
  packages/application/test/compile-identity.test.ts \
  packages/application/test/description.test.ts \
  packages/application/test/description-instruments.test.ts \
  packages/application/test/measured-host-description.test.ts \
  packages/cli/test/description.test.ts packages/scaffolder/test/composite.test.ts \
  packages/scaffolder/test/cf03-stage-01.test.ts
NODE_OPTIONS=--experimental-vm-modules npm test -- --maxWorkers=2
npm run typecheck
npm run verify:release-set
```

The named Stage 01 suite is new; omit it on the baseline only. At the built CLI, use `node packages/scaffolder/dist/cli.js composite check <fixture-root> <fixture-adapter.mjs>` on valid and invalid fixture inputs. Record exact fixture paths and arguments in the builder report. Show the composite CLI's JSON outcome, the compiled occurrence/source data and semantic identity diff, and a successful read by the existing inspection contract or a demonstrated compatible reader.

Negative controls: duplicate scoped IDs, unresolved and ambiguous targets, misleading display labels, absent/opaque host claims, invalid source binding and injected private or machine-local data. No product data or endpoints. Prove authoring inspection never dispatches or grants authority. Full failures require identity-level comparison and disposition; no added or unexplained failure in the touched scope passes. The verifier independently reproduces the focused suite and checks behavior from the actual CLI. Record the exact commit and stop at Stage 01 closure before authorizing Stage 02.
