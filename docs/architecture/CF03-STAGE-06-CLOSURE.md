# CF03 Stage 06 — Framework qualification record

**CF03 framework delivery verified and closed within the approved scope.** Quellight adoption was explicitly deferred by the owner and remains unqualified. This is a source handoff, not a main merge, public release, or production rollout.

## Exact candidate

[Main Stage 06 qualification candidate](https://github.com/radz2291/vict-02/commit/141a5b2ea14f68b5e7dd5a5bad3bca8927cd018b) · source tree `31c70440274cece33623850f53795fcdd3daa092` · identical local tested candidate `0e51960871d03237e119629cc71b72c155b1d198`. The delivered [qualified YAML-default follow-up](https://github.com/radz2291/vict-02/commit/d9645095b7c96c80fede2bedab397e436dfb4b7b) is tree `09e5bdfadad6a0cb430344503a5720c1bc603a3b` (local `89ded17fff7a20ce304b8614bf9fe0998dfdd355`). It changes only the qualified scaffold format choice, its tests, and agent guidance; existing app behavior and package membership are unchanged.

Node 24.22.3, npm 11.19.1, clean locked dependency install, developer build, strict monorepo typecheck, and Foundry tool/catalog verification. The C2 broad suite ran 3,815 assertions: 3,774 passed and 39 were skipped by existing environment gates. Its two publication-authority assertions failed on shallow Git history; both passed on exact C2 after original public ancestry was restored, with no change to either check or owner record. The delivery follow-up separately passed the affected scaffold/compiler tests, default-YAML browser, generated Foundry contract, strict public pack install and strict TypeScript. These are scoped development gates; inherited changed-file lint diagnostics are unchanged and full publication readiness was not asserted. C1 eliminated the inherited TypeScript/ordinary-browser failures and narrowed remaining test failures to three accidentally publishable nonmember manifests. C2 classifies Hosted, UI AI and UI Media as private to enforce the existing 14-name policy. It changes no package version or public inventory; local packing remains supported. A separate review reproduced the release-set, Foundry, transaction-lease and stream behavior checks. Existing hosted tests requiring an isolated PostgreSQL service were not converted to mock passes.

## Verified evidence

| Gate | Evidence and scope |
| --- | --- |
| Frozen 14 public package members | The unchanged release-set gate passed. Public Mastra emits a structural coordination interface without requiring the private PostgreSQL package as a consumer dependency. The concrete implementation still satisfies the port. Independent tests checked commit with an intact fence, rollback with a stale one and unchanged runtime stream behavior. |
| Clean 14-tarball consumer | All 14 exact local archives installed outside the repository, with SHA-512 integrity records, no workspace links, strict public TypeScript, real SQLite runtime and exact rehydration after close/reopen, and the actual direct packed renderer. The checked-in offline transport used exact third-party archive bodies and executed the stock probes unchanged. A separate standard fresh install with normal dependency resolution and trusted CA settings exercised the local framework archives; neither path installed or asserted equivalence to published VICT registry bytes. The product lock's inherited optional Runed/Zod peer notice is not exercised by the checked paths. |
| Calibration Bench | Seven packed VICT packages; 509 archived files checked byte-for-byte. An installed stock form reached the exact declared direct action, rejected the unauthorized and malformed requests, browsed a separate route and preserved the record across process restart. Browser log SHA-256 `3a4e8c3129d0207209ea2cb187a1b49a58f8dc43f38a4002a8b64a5bdd41c0af`. |
| Shift Desk | Twelve packed VICT packages; 766 archived files checked byte-for-byte. The browser showed a real scheduled follow-up from the authenticated clock through the selected workflow and the governed agent’s permitted tool. Invalid/stale input and out-of-envelope tool attempts did not create effects; full restart kept two records and refused replay. Browser/flow log SHA-256 `a70c2f9475260a2557fd62e726286ef499dd193604d1c53175f42af9da303bf1`. The shared product pack ledger SHA-256 is `c3e40474136ca24a83bc1dac35dd559ff19b755023b9b143e6b41a94ecd97785`. |
| Standalone App Map | The exact Node 24 Linux x64 local archive passed both offline npm install and independent clean extraction, with no linked workspace or separately installed VICT packages. The actual Designer graph, keyboard, matched revision/source, and authorized/denied receipt cases all passed. Bundled private Designer transitives are not public release members. Archive SHA-256 `3890f24ba6d56ee1098f1875e72eb34727f1e23986e46868544fcb488a779bc5`. |
| Hosting boundary | Hosted workspace builds and local qualification archive packing passed. The installed hosted database qualification refused to begin without an explicitly provided disposable PostgreSQL endpoint; no live hosting configuration or credentials were read. The local clock workflow has a known possible missed occurrence if interrupted between admission and dispatch. |

## Protected Quellight adoption: deferred by owner

The exact recorded Quellight source `7f099818773aa07b2ba96e04954b5c497fab92cf` and its pinned framework artifacts were checked without contacting production. The isolated official preview navigated to the normal composer, streamed the synthetic response, rejected foreign-origin writes, and correlated same-process retry. Its memory is deliberately process-local; after restart, the old turn is absent. Its detached app description shows real declared relationships but stops at the opaque installed host boundary. **That is compatibility evidence, not protected persistent adoption.** An additional sandbox used all 14 exact C1 local artifacts matching the Quellight consumer’s own package inventory (including private local packs). An installation-byte check verified 1,046 files; declaration tests, nine sample HTTP/SSR checks, and the synthetic Chromium Send passed. The baseline and overlay produced the same source structure and Send edges. C2 then tightened unrelated private-package publication metadata. No persistent Quellight host was asserted in either run.

The prior synthetic staged bundle was not found. A protected test needs a matching synthetic input and a disposable, preseeded PostgreSQL/owner-test recipe for the real native host; a fake database or the preview's canned response is not an acceptance substitute. No private identity, account data or deployment was accessed. The owner chose to proceed with framework delivery and handle Quellight separately. That decision does not waive the protected future test or authorize a data move.

## Delivery state

Stages 00–06 are closed for framework development and local qualification; source is on the [CF03 review branch](https://github.com/radz2291/vict-02/tree/codex/cf03-stage-06). For a new or empty directory using the proven routed-workspace playbook and a compatible pinned SvelteKit/SQLite tool set that includes the scaffolder, the CLI now chooses modular YAML by default. `--declaration ts` still chooses TypeScript; existing applications remain in their original format. Package publication would require new coordinated version bytes and separate authorization; the existing published `0.4.0-rc.1` remains untouched. Main and production are unchanged.

## Developer handoff

Use the review branch above as the source checkout. With Node 24 and npm 11.19.1, install the lockfile and build the local framework:

```sh
npm ci --ignore-scripts
npm run build:hosted
npm run build
node scripts/check-foundry-contract.mjs --prove-stale
```

For an agent building an app, start with [the maintained Foundry skill](../../.agents/skills/vict-app-foundry/SKILL.md). For running the developer checks independently, see the [Stage 06 verification lanes](CF03-STAGE-06.md). A fresh qualified app starts in YAML; use the existing app's source and dependencies when continuing older work.
