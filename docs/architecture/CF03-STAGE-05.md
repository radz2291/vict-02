# CF03 Stage 05 — Instruments and repo-owned Foundry

**Scope:** qualify the supported tool path, not a particular demonstration app. Applications still own their design and domain logic. The skill tells a new agent what the framework can do, how to use its tools, and how to prove its actual result without relying on an operator's private history.

| Instrument | Selected surface | Exact bounded proof |
| --- | --- | --- |
| Briefing and Trace | Detached `vict briefing` / `vict trace` for strict descriptions; authorized `readAppInspectorBriefing` / `readAppInspectorTrace` for the bound app and assembly | [Inspection](../../examples/cf03-instruments/inspection.md): source-backed purpose, selected version, an interactive action and scheduled activation, upstream/downstream bounds and denied/stale/opaque stops |
| Operator | Public authenticated draft and ChangeSet commands, and exact release read-back | [Operator](../../examples/cf03-instruments/operator.md): isolated simulation, separate approval, real native install and refusal with preserved records |
| Scaffold and Playbooks | Native composite authoring; versioned playbook and selected SvelteKit/SQLite host | [Scaffold and Playbooks](../../examples/cf03-instruments/authoring/README.md): CLI writes the real modular YAML and the hosted plan reads it. The [standalone Calibration Bench](../../examples/cf03-instruments/authoring/CALIBRATION.md) starts in its own generated directory with its exact pinned framework packages and its own declared bindings; it does not need a separate demo app. Qualify only what the selected host and registrations support; a read-only playbook grants no authority. |
| Healer | Native diagnostics, controlled candidate simulation and separately authorized ChangeSet recovery | [Healer](../../examples/cf03-instruments/healer.md): unresolved binding and failed registered dependency have different boundaries, both independently verified with retained serving state on failed change |

## Foundry maintenance

The framework repository and package set own the version of Foundry. Readable modular YAML is the approved default for qualified new applications. Existing TypeScript declarations remain supported; a qualified format is not an instruction to migrate an existing app. A gap in the selected host means the agent either chooses a proven alternate lane and explains the gap, or stops at the last supported boundary. Catalog discovery is machine-owned, while the skill teaches workflows and design choices.

The read-only CI job uses the exact workspace lockfile and built command binaries. `scripts/check-foundry-contract.mjs` runs real scaffold catalog/discovery/check and CLI briefing/trace calls, verifies exports, compares current generated facts and demonstrates that a stale catalog and a removed flag fail. `--write` regenerates the reviewed, bundled tool contract; ordinary validation does not change it. This job does not activate an app, publish a package or modify the frozen public release set.

## Qualification boundary

Behavioral exercises and a fresh build are evaluated independently of the automated documentation check. The latter can find stale published facts, not validate an app’s visual usefulness or governance. See the stage closure for exact reviewed outputs; do not count an artifact as installed or a run as completed merely because a compiler returned a plan.
