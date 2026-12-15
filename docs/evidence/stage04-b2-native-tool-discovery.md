# Stage 04 B2: native tool discovery adapter

This is a source qualification on the frozen Tori-alpha VICT base at 61697628. It is not yet an installed ordinary Tori integration or a live-provider qualification.

- The optional adapter exposes native Mastra ToolSearchProcessor only for a trusted turn-scoped policy with both distinctly authorized helpers. No injected catalog, implicit loading, disk-backed loaded state, or fallback to eager exposure when an opted-in lane loses permission. Only explicitly parked capabilities are removed from the eager map; existing non-opted-in callers are unchanged.
- A searchable candidate must already belong to the frozen VICT activation and match an existing VICT read tool's original id, revision and wrapper identity. For this slice only registered read tools are supported. The name seen by the model is the already-pinned transport alias, independent from the neutral capability id and revision. VICT's original bridge is the executor and sees the supplied arguments before any new normalization.
- Search returns scoped descriptions, no echoed arbitrary query. Explicit load only accepts names discovered in the current turn. Search, load, active availability, invocation and returned content each recheck the live host grant. Native loaded state is turn-local and cleared on close. App hosts still have to supply exact policy/slot grants and keep normal capability effect checks.
- Offline installed-fixture test passes through the actual Mastra Agent and existing VICT execution bridge. The model sees search/load initially, discovers and loads the read tool, and executes through the original bridge. One missing helper yields neither helper nor parked read. Revoking after load, at model dispatch, yields no effect from a cached call. The host integration and release gates are separate.

Commands: node_modules/.bin/tsc -p packages/mastra/tsconfig.json ; node_modules/.bin/vitest run packages/mastra/test/turn-executor.test.ts
