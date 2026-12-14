---
name: vict-app-foundry
description: Build, extend, inspect, and safely release an actual VICT application. Use for VICT-native UI and workflows, troubleshooting from installed structure, app baseline selection, or a declaration-driven change. Not for unrelated apps or altering the framework itself.
---

# VICT App Foundry

Use the readable declaration as the application's source wherever the selected public VICT path can express it. A hand-written renderer, dispatch path or drawing does not become native simply because VICT is installed. Specialist domain logic, SQL and provider adapters may remain code behind declared contracts. Report opaque or unsupported boundaries.

## Start here
0. **User-facing work: read [Product experience](references/product-experience.md) first.** Define the user journey and reference-led desktop/phone experience before selecting VICT controls. A Foundry starter is technical proof, never the default look of a product.
1. Identify intended app root, instructions, data and working version. New: isolated folder, short product brief and first useful user journey in AGENTS.md. Existing: preserve checkout and data; do not re-scaffold it. Use the [repository structure and ownership guide](references/repo-structure.md) to make new and existing apps predictable to navigate and maintain.
2. Read [Verified tools](references/tooling.md) and [App paths and ownership](references/architecture.md). Choose the proven path by required capabilities. Use a verified checkout or package set for the selected VICT revision. Verify the actual installed artifacts and required exports before dependent code. The headless kit alone is never proof of native UI.
3. Existing app: begin with safe installed description, briefing/trace and selected-release read. New app: discover native scaffold hosts and playbooks; compile the actual declaration and relevant UI catalog together. Examples teach mechanics, not product design or deployment.
   **For a qualified new app, prefer modular YAML by default**, using [Composite YAML authoring](references/composite-yaml.md). A path qualifies only when its selected host demonstrably supports the app’s required behavior. The shared command must author the declaration and bindings, not just check an app that was already written. Existing TypeScript declarations remain supported; do not migrate one without a separate decision.
4. Before building a write-heavy slice, read [Native host proof](references/native-host-proof.md). Trace one journey: screen/control → event → action → capability or graph → store or result. Build and verify that slice before scaling. A mock or a custom screen registered as one VICT component is not a VICT-native pass.

5. **When a project needs a custom UI control, capability or background trigger, read [Extension conventions](references/extension-conventions.md).** Use the registered public VICT boundary, not an app-specific execution path. Verify the extension and report its ownership at handoff.

## Make ownership explicit
- **Declarations:** routes, layout, controls, data bindings and triggers the path supports. Use actual VICT controls for covered interactions. An explicitly qualified extension is different from a substitute; record its boundary and coverage.
- **Runtime and data:** VICT graphs and capabilities govern behavior and effects; the runtime owns receipts. Domain adapters own records, atomic writes and replay guards. Authorization happens at the trusted effect boundary, not in a hidden button.
- **Release and inspection:** keep drafts, saved revisions and running releases distinct. Use native operator tools; a draft write is not approval or activation. Keep the map read-only and evidence-derived. [Inspection and owner handoff](references/inspection.md).
- **Maintainability:** one app with clear boundaries first. Add infrastructure for an observed need, not a guess. [Verification and growth](references/verification.md).

## Done means proved
Deliver an exact candidate with an actual review/run route and bounded evidence. Product experience and VICT authority must pass independently. Product failure blocks delivery regardless of compile, runtime or App Map results. Do not expose receipts or App Map on the everyday product screen; hand them off separately. Exercise the user action in a real browser (including narrow width when material), see its result, and trace its source. Match risk with refusal/replay/restart or migration/restore tests. Confirm selection before and after any governed activation. A fresh agent should reproduce the chosen route using only this skill, the app brief, and project references. If something is unavailable, preserve the safe portions and report the precise gap instead of declaring success.
