# Tori alpha source profile (explicit opt-in)

The root is the unchanged stable dependency lane. Ordinary `npm ci --ignore-scripts` and Foundry/Hosted/CLI checks use all 38 stable workspaces. Nothing under this directory changes the default lock, exposes an alpha runtime to Studio/Hosted, creates a release, or enables a deployment.

## Reproduce the exact source

Use Git and Node 24.22.3 with npm 11.19.1. Starting from a checked-out, reviewed commit which registers this profile, create a separate fresh clone at the **same exact commit** (not a moving branch, not nested in either checkout). Run this from the registering checkout, setting the three variables to absolute checkout paths and the full reviewed registering commit:

```sh
node "$STABLE/profiles/tori-alpha/replay-source-profile.mjs" \
  "$STABLE" "$REPLAY" "$REGISTERING_COMMIT" \
  profiles/tori-alpha/source-receipt.json
```

This stages only the reviewed package deltas in the throwaway replay clone, checks exact preimage and postimage trees, and produces a deterministic **seed commit object**. The seed's only parent is the reviewed stable base; profile registration, future proof receipts and dependency lock are not in its commit tree. Do not publish the seed as the default branch. To prepare two clean working copies, import the seed object into two separate disposable clones (a private local ref in the replay clone is sufficient) and check out the reported full seed SHA detached in both. Do not reuse the staged replay checkout for the build.

## Inputs and release boundary

A bare public VICT clone reproduces the source seed, **not** a full runnable alpha install by itself. The isolated projection needs four exact archive files placed in `.r0-inputs/` in the **second** disposable clone. Verified path, version, SHA-256 and npm SHA-512/SRI are pinned in `artifacts.json`:

- Official `@mastra/schema-compat` 1.4.3-alpha.0, directly from npm or exact matching reviewed bytes.
- The reviewed locally produced `@mastra/memory` 1.43.0-alpha.7.r0.4, `@mastra/libsql` 1.34.0-alpha.5.r0.2 and `runed` 0.37.1-r0.1 artifact bytes.

Those three modified artifacts are **not** unqualified nominal registry substitutes. If a separately verified Tori source release is available, specify its immutable commit externally, take the exact corresponding files from its `vendor/r0/` manifest, and verify both digests against this profile before use. This repository does not pin a future Tori commit, avoiding circular Git provenance. Do not use branch HEAD or stale bundles to hydrate these inputs. The notice companion here is not an artifact or a publication grant.

`@mastra/core` 1.88.0-alpha.10 is a normal official registry package, pinned by URL, SHA-256 and npm SRI. There is no Core archive in `.r0-inputs/` or in this profile. Do not copy, regenerate or redistribute the earlier custom Core or any EE members.

## Project, check and pack

Locally ignore only the explicitly provided `/.r0-inputs/` in the disposable install clone via its Git `info/exclude` (do not edit tracked ignore rules). Then use this profile's tools, not scripts borrowed from another checkout:

```sh
node "$STABLE/profiles/tori-alpha/tools/project-alpha.mjs" \
  "$CLEAN_SEED" "$INSTALL_CLONE" "$SEED_SHA" "$RELEASE_VERSION" \
  "$STABLE/profiles/tori-alpha/artifacts.json" "$SEED_SHA"
```

`RELEASE_VERSION` is `0.4.0-r0.alpha.` plus the reviewed seed's exact eight-character prefix. The tool emits 15 selected build workspaces (one is an unpacked build peer). An alpha lock belongs **only** in that clone, never in the stable root. Use the independently qualified frozen alpha lock or resolve a new candidate with the exact npm version and compare it to the reviewed graph before accepting it. A seeded lock is not proof of installability. Require a genuine clean `npm ci --ignore-scripts`, validate real runtime identity/peer placement and tool boundaries, and pack the 14 selected archives using the reviewed alpha pack configuration and receipt. A package set cannot be claimed from source replay alone. The emitted package archives are local verification artifacts, not npm publications. Do not pass private credentials or production configuration to this workflow.

### Frozen qualified projection

After creating the two clean checkouts and hydrating the four archive inputs as above, prepare the exact alpha projection with:

```sh
bash "$STABLE/profiles/tori-alpha/prepare-frozen-alpha.sh" "$CLEAN_SEED" "$INSTALL_CLONE"
```

This verifies the inputs and copies the tracked **lock bytes** without running npm install or resolving new versions. Lock SHA-256: `a75955e40c7590cf5e48e137cce422b0ea6722bb381318a23a817582bc85fa3c`. It recreates the exact projected commit/tree in `qualified-projection.json` with a clean detached checkout. Run `npm ci --ignore-scripts` there with isolated npm configuration (not at the stable root), then run this profile's `tools/pack.mjs` with `pack-config.json`, the exact npm CLI path, and a fresh output location outside both checkout roots. The recorded qualification was a clean Linux install and a 14-package build. The receipt hash identifies that evidence and is not a dependency.
