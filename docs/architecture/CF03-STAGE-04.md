# CF03 Stage 04 — App Map

**Scope:** Read-only owner inspection. The map shows how VICT understands an app without replacing its declaration or executing its actions. Shift Desk is the reference app; the UI-only fixture tests the honest boundary when only the declared design is known.

## Three facts that must never be conflated

| Fact | Source | What the owner can inspect |
| --- | --- | --- |
| Authored structure and purpose | A source occurrence matched to the selected compiled identity and verified source digest | A plain-language purpose and exact portable source location, with an explicit missing or mismatched state |
| Current installed structure | Native selected-host description plus a trusted observation of the selected generation | Routes, actions, schedules, workflows, agents, data, authority and declared links; draft, saved and compiled identities are shown separately |
| Execution of one attempt | Separate authorized receipt lookup scoped to the selected app and revision | Actual recorded outcome, or an explicit absence, refusal or uncertainty; not a general promise that all declared actions ran |

## Owner walkthrough

1. Start in the local App Map described in [the runnable example](../../examples/cf03-app-map/README.md). Select **Edit Desk** to follow the action from the route through authority and declared data effects. Select the follow-up schedule to see its stated target and native workflow links.
2. Select the same item from the outline and graph. The outline brings its card to a readable position; **Fit all** restores the overview. The card, connectors, edge paths, icons, layout, focus and keyboard behavior come from the shared Designer implementation, not a redrawn app diagram.
3. Choose **Open source location** for the exact available source location instead of reading a nearby file that might belong to a different revision. The demo shows a bounded, verified part of the matching declaration, not the whole file. Use **Compare revisions** to compare the saved hourly baseline with the checked one-minute draft and see which exact generation is selected. If host selection changes, the retained projection is stale. Returning to an older release under a new generation does not make its old capture current.
4. Inspect an attempt only with the separate receipt authority. An absent or uncertain receipt is not a confirmed result. A viewer with structural access cannot grant itself receipt access or run the action.
5. Open the UI-only fixture and compare it with Designer on the same compiled graph. Its structure is valid without implied installation, handlers, workflows or run history.

## Implementation and verification boundaries

The inspector projection is owned by `@victframework/application`; the strict installed-description @1 format is unchanged. The read-only graph lane lives beside Designer's Structure Explorer in `@victframework/ui-structure-svelte`, and uses the existing rendering and navigation primitives. Missing evidence is marked, not inferred. The proof listener, actual release selection and attempt capture are separate from the viewer. Test content is synthetic and local. This stage adds no production deployment, app mutations or package publication.

Tests and acceptance are recorded for the exact candidate in the separate closure. Follow the [stage handoff](../handoff/CF03-STAGE-04-HANDOFF.md) for the independent checks.
