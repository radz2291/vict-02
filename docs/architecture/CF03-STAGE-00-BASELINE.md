# CF03 Stage 00 — Baseline ledger

**Source checked:** `55d64f119dfd694bbd4c5031fc4a97862c7e5c8b` (GitHub `main` at capture), tree `37d308d2bbd58832d669130edf165998b2b9b934`.

**Environment:** Fresh shallow Linux x86_64 Debian 13 checkout, Node 24.22.3, npm 11.19.1. Repository lockfile used unchanged. Test and build commands ran against baseline product source.

**Scope:** Source and local offline product checks. No browser proof or performance benchmark is claimed by this documentation stage.

## Baseline commands

| Command and order | Exit | Observed result |
| --- | --- | --- |
| `npm ci --ignore-scripts --fetch-retries=1` | 0 | 744 packages installed. |
| `npm run build` on the fresh checkout | 2 | Mastra's PostgreSQL storage code could not resolve emitted `@victframework/store-postgres` types (TS2307 and two consequent TS7006 diagnostics). The root build does not build that dependency first. |
| `npm run build:hosted` | 0 | Builds PostgreSQL before Mastra. |
| `npm run build` after the hosted build | 0 | Root build completed with Svelte warnings. |
| `npm run typecheck` after both builds | 2 | 445 TypeScript diagnostic lines. |
| `npm test` after both builds | 1 | 3,579 passed, 6 failed, 39 skipped. 15 suites failed to load, 271 files passed and 5 were skipped. |
| `npm run verify:release-set` | 1 | Frozen `0.4.0-rc.1` has 14 members. Mastra references `@victframework/store-postgres` outside the set. The declared and recorded release identities themselves agreed. |
| `node scripts/check-foundry-skill.mjs` | 0 | 16 bundled links, metadata, portable paths and JavaScript syntax validated. This is a static check. |

The [PR #5 merge record](https://github.com/radz2291/vict-02/pull/5) separately reports its clean baseline comparison and the same build-order constraint, type diagnostic count and release-set mismatch. Its candidate was tested at `8f4b3aabd1d6c5396beb92af3b86c30c80a3d9a9`. Treat its test counts as prior evidence and retain this run's own counts if they vary.

## Description and measured-host checks

Four description-related suites initially failed to load because `application-proof` lacked its generated SvelteKit config. Regenerate it and rerun the same scope.

```sh
npm exec -w application-proof -- svelte-kit sync
NODE_OPTIONS=--experimental-vm-modules npm test -- --project unit \
  packages/application/test/description.test.ts \
  packages/application/test/measured-host-description.test.ts \
  packages/application/test/description-instruments.test.ts \
  packages/cli/test/description.test.ts
```

Both commands exited 0. All 18 targeted tests passed across four files. The rerun before enabling VM modules passed 16 and skipped the two measured-host tests. These are targeted checks of the existing producer, capture, measured host and CLI, not a new CF03 app proof.

The full run's other suite-load failures included release inventory errors and Svelte inputs assigned to the unit project. Its six failing assertions covered two frozen-inventory checks, two date-range keyboard probes using an unreachable fixture date, one graph authoring contract check and one SVG media check in an environment without `DOMParser`. The full run was captured before SvelteKit sync. PR #5 reported seven failing assertions under its own setup. No equivalence between those two runs is assumed.

The release inventory suites additionally detect that publishable workspace metadata includes hosted, UI AI and UI media beyond the frozen list. The standalone release-set command reads the frozen set and directly exposes the missing PostgreSQL dependency. Both views need a single compatible disposition.

## Debt and disposition in the candidate plan

| Baseline debt | Near-term treatment | Gate for resolution |
| --- | --- | --- |
| Build order | Use the proven hosted-first sequence when a clean checkout needs the complete local build. Root build ordering is a distinct repair with a fresh-checkout reproduction. | A supported clean command must work without undocumented prerequisites before qualifying native binding consumers. |
| 445 TypeScript diagnostics | Compare file, diagnostic code and source location on the pinned baseline to the candidate. Determine ownership before repair. Keep the full command red until the diagnostics are resolved or an explicit supported scope and limitation is accepted. | Stage 01 closes failures affecting the new compiler/contract scope. Stage 06 requires an independently reproducible typecheck of the supported surface and a disposition for any wider repository debt. |
| Full Vitest baseline | Preserve failing assertion and suite identities and distinguish environment setup from product defects. Keep target tests necessary to each stage visible and passing before accepting it. | Independent Stage 00 challenge spot-checks material failures. Stage 06 reconciles the supported verification ladder. |
| Frozen release set | Treat the source checkout and the publishable package set as different evidence. Propose a compatible released dependency set, or return Mastra to a closed dependency set, through the existing release governance. | Stage 06 verifies package closure and separately approved publication authority. A Stage 00 or 01 source acceptance does not authorize registry changes. |
| Foundry evidence | Update affected repository references with framework changes and rerun the static check. | Stage 05 requires a clean fresh-agent product build plus real user journey and authoritative structure proof. |

This is the builder's baseline record. [CF03 Stage 00](CF03-STAGE-00.md) contains scope, acceptance, independent challenge and the stop point.

## Corrected full rerun

A new Linux checkout used exact product SHA `55d64f1`, tree `37d308d`, Node 24.22.3, npm 11.19.1 and the unchanged lock. The npm bin installer changed one tracked file's executable bit locally, not its bytes; no source change was committed. The run ordered clean-build reproduction before the hosted prerequisite, then applied the known SvelteKit and VM-module setup **before** the full suite. This is a separate run from the pre-sync ledger and PR #5.

| Command and order | Exit | Observed result |
| --- | --- | --- |
| `npm ci --ignore-scripts --no-audit --no-fund --fetch-retries=1` | 0 | 744 packages installed. |
| `npm run build` on fresh tree | 2 | Same unresolved PostgreSQL package/types in Mastra; dependent TS7006 diagnostics. |
| `npm run build:hosted`; then `npm run build` | 0, 0 | Complete build with the documented prerequisite. |
| `npm exec -w application-proof -- svelte-kit sync` | 0 | Generated config before tests. |
| `node scripts/check-foundry-skill.mjs` | 0 | 16 bundled links and other static checks. |
| `npm run verify:release-set` | 1 | Same Mastra → PostgreSQL frozen-set mismatch. Release identity agrees; this does not waive inventory. |
| §Description targeted command with `--maxWorkers=2` | 0 | Four files, 18 passed. |
| `NODE_OPTIONS=--experimental-vm-modules npm test -- --maxWorkers=2 --reporter=default --reporter=json --outputFile.json=<evidence>/full.json` | 1 | 3,597 passed, 6 failed, 39 skipped; 275 passed files, 15 failed files, 5 skipped files. |
| `NODE_OPTIONS=--max-old-space-size=3584 npm run typecheck` | 2 | 445 diagnostic lines. |

The earlier full pass count of 3,579 increases by the 18 tests in four restored inspection files; failed assertion count stays six. Fresh failure identities:

- Renderer date range keyboard probes: first selection emits one `startChange`; end-only selection is ordered and matches displayed state.
- Trusted publishing inventory: exact 14-member repository set and frozen topological order.
- UI Flow authoring: exact registered grammar identity with omitted-revision compatibility.
- UI Media SVG assets: import the supplied subset and reject script/DTD/event-bearing source.

Failed-to-load files: `scripts/test/{bootstrap-artifact,release-authority}.test.mjs`; `packages/ui-media-svelte/test/{consumer,embed,library}.svelte.test.ts`; `packages/ui-patterns-svelte/test/{drawer-isolation,drawer-portal,focus,owned-dialog-independent,owned-dialog,patterns}.test.ts`.

Independent spot-check on the prepared exact baseline: four inspection suites rerun with VM modules, `--maxWorkers=1 --no-cache`, 18/18 passed; Foundry passed; local release-set refusal reproduced. The verifier reviewed, but did not independently rerun, the clean-build failure. The gating scope here is architectural consolidation, not a green release. Keep the existing dispositions in the table above. No release or deployment operation ran.
