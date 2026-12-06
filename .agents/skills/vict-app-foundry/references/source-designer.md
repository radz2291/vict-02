# Source-connected Designer (native declared views)

Use this when the product is a read-only or design-time app, or when an installed renderer cannot export its running description. The installed-map bridge is different; use it for CF02 installed snapshots. Do not feed the native connector a made-up plan reconstructed from HTML.

1. Use the app's actual compile/export function from a definition-only module and the exact installed catalog descriptors. For a canonical document with Svelte catalog modules, use a private Vite SSR loader and bundle its installed catalog dependencies if bare Node cannot import .svelte. One known working Vite choice for this local proof is ssr.noExternal: true; qualify it in the actual isolated app and close the loader. No effect client, db customer record or service startup belongs in this connector.
2. Export a local JSON file, such as .vict/app-map.input.json. Key shape:
   - schema: vict.app-map-input@1
   - plan: actual compile result plan.toJSON() (or `application` plus its actual resources/contracts/canonical uiDocuments and catalog inputs; direct compile-checked plan is preferred)
   - sources: actual definition path, with exact per-document source when known
   - coverage: any undeclared/unknown runtime links or incomplete controls
   - provenance and verified: exact app/dependency facts and bounded evidence, not production claims
   - previewUrl: optional app loopback route; no tokens
3. If a compatible source-map connector is installed, use its documented launcher with explicit app root and input paths. The repo skill does not require the older Codex skill. When no compatible connector is available, retain the compile-derived source export, report the viewer gap and do not invent a browser proof.
   Use an unused loopback port. Optional dynamic path: pass --connector .vict/app-map.mjs with a read-only snapshot function instead of --input. Rerun the exporter when source changes or wire it to the actual app build. Canonical document invalidation must not be ignored or labelled current.
4. Open the localhost panel, select the actual control, trace event/binding/conditional UI or resource, and compare it to the running browser journey. A successful Designer page load is not a click test, and a source-only Designer map cannot establish a particular installed release, runtime receipt, or persistence.
5. If exported UI roles/shape are unsupported, keep the safe underlying plan and explicit limitation. The connector is optional and is not authoritative product-building guidance.
