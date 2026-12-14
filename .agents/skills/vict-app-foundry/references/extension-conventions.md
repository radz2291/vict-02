# Extension conventions

A project-owned implementation behind a public VICT contract is native extension, not a bypass. Use the selected release's public catalog, scaffolder, runtime and operator entry points first. Record a concrete missing composition before adding custom UI. Match the installed release and its registration examples; do not fork the renderer, invent a dispatcher or change framework semantics. The file names below are illustrative, not a new framework grammar.

Sources: [VICT System Reference, §17.7](https://github.com/radz2291/vict-02/blob/main/docs/VICT-SYSTEM-REFERENCE.md#177-hybrid-delivery-and-customization), [§18](https://github.com/radz2291/vict-02/blob/main/docs/VICT-SYSTEM-REFERENCE.md#18-capability-ecosystem-packs-and-playbooks). Use the exact installed exports as the API authority.

## UI: register a leaf, bind its event in the declaration

For composite apps, [discover across VICT packages](composite-yaml.md#discover-beyond-the-app-before-choosing-controls) and probe the likely stock control in the exact app before approving an extension. The already registered list alone cannot establish a framework gap.

**Justify each custom UI component separately.** In the handoff, name the stock VICT component or composition checked and the exact required behavior it cannot deliver. The reason for one extension does not cover nearby controls or read-only panels. Use stock VICT if it meets the need; if the gap is unproven, do not count that custom component as a qualification pass.

Example: a review range selector accepts duration and the current range as props, then emits a proposed range. Keep pointer/keyboard geometry, focus and graphics inside that leaf. Keep screen composition, data binding and the event-to-action decision in the VICT document.
1. Name and version a descriptor with props, outputs and the renderer implementation identity. Register the matching implementation through the public interface. Supply descriptors to the compiler and the same identities/implementations to the renderer. Do not replace the whole screen with a single leaf.
2. In the pinned DocumentHost lane the component receives {props, io}. It calls io.emit('commit', value). The document binds its commit output to invokeAction and supplies the value from $output; use the actual supported payload type rather than assuming object or array support. The local leaf must not import a domain write adapter or use fetch to dispatch its own action. See native-host-proof.md for the exact lane and an actual rendered-binding check.
3. Show control → event → declared action in the installed description/trace where projected. Report internal geometry or absent edges accurately; do not draw them into the live map.

## Backend: implement the domain capability, not another runner
Example: saveRange checks bounds and updates a revisioned review record. Use public SDK defineContract, defineCapability and, where needed, defineGraph; give each a stable identity/revision in the form supported by that release. Keep effect and permission explicit, mount via the selected native runtime and bind the declared action to the installed capability and its exact contracts. The host supplies the actor and grant; the runtime runs and receipts the effect. Only the trusted domain adapter does the atomic write and replay guard. Reuse the supported host transport and approval route for the requested lane rather than adding an alternate write endpoint.
Prove browser execution and matching native receipts; reject invalid input, stale version and missing grant before any write. Reopen persisted state after actual process restart. A direct domain test alone cannot prove the VICT path.

For the opt-in governed skill candidate, keep runtime guidance separate from this repository's authoring skill. The adapter consumes a host-admitted scope and exact installed skill revisions, then uses Mastra's native in-memory discovery and loading. Skill reads do not add capabilities. Verify that a turn without a load receives no body, stale guidance disappears from the next model step, and the chat history and explicit effect decisions survive. The source review is recorded in `docs/architecture/GOVERNED-AGENT-SKILLS.md`.

For the opt-in provider-capability candidate, declare the capabilities a tool or
skill needs and let the trusted host resolve them for the exact connection,
route and model. Use the same result for Settings and admission. Keep chat,
native tools and display-approved Thinking independent.
The application chooses whether to bind an installed display source per turn.
Tool availability alone does not disable that source. Unknown support stays
unverified. Connection state, agent assignments and effect approval still
require their existing authorities. See `packages/mastra/compat/tori-chatgpt-plan/README.md`
for the current Windows review candidate.

## Background: separate the trigger from the action
Example: mark a temporary hold expired. First prove the exact installed lane has the native timing primitive that fits: a durable workflow wait/timer on an already-admitted run is not automatically a recurring scheduler or an app-start trigger. Read that lane's public runtime/operator contract and test admission, resume and exact activation. If another clock/worker is required and in scope, it may supply the trigger and invoke the same declared, permission-checked VICT workflow; no direct background writes. Label trigger ownership as host-owned, and never present a local polling fixture as VICT's default scheduler or draw an unobserved link. If a native trigger is mandatory and unavailable, hold that part rather than faking it.
Prove applicable downtime/restart, duplicate or conflicting delivery, and a no-grant case using the actual installed path. Test cancellation or stale work if the product promises it.

## Handoff and promotion
For each extension state: what stock path you checked, stable IDs/revisions, where it is registered, which accepted input/result and permission govern it, what is VICT-owned versus app-owned, browser/receipt/restart evidence, and what the App Map actually exposes. A local mount is not proof of the complete approval-to-release ceremony. Keep single-app code local. Extract a reusable pack only once the boundary is proven and useful elsewhere; carry explicit compatibility, contracts, effects, permissions, tests and simulation. Generalize UI through the framework component contract. Propose a built-in only through a separate framework decision and verification, never by moving an app's domain logic into core.

For deciding what belongs in core, use [VICT Appendix C](https://github.com/radz2291/vict-02/blob/0883b6b3a1434af5d1820071b31efddad77162ee/docs/VICT-SYSTEM-REFERENCE.md#L5362-L5372): core needs stable shared meaning, a protected framework boundary, common semantics across interfaces, or proof from a real reference app. Cross-app reuse is useful evidence, not a rule that exactly two apps are required. [Quellight precedent](https://github.com/radz2291/vict-02/blob/0883b6b3a1434af5d1820071b31efddad77162ee/docs/VICT-SYSTEM-REFERENCE.md#L863-L887): fix the generic typed-write boundary in VICT, keep the Shared World rules in the app.

Write one action-provenance row per key path: Trigger | Declared action or admission | Validated input and permission | Capability | Effect | Receipt | App Map coverage. Explicitly mark projected, app-owned or unobserved links. Use the native installed output, not a reconstructed graph.
\r\n
## Qualification gate: inspect the whole user journey
- Compare the running page with the installed VICT document and its live map. Check read-only panels, status, receipts and history as well as buttons. A user-facing panel mounted beside DocumentHost is not a declared surface. Prefer a stock composition; if genuinely missing, register a bounded read-only extension with declared inputs. If an out-of-document surface is intentionally retained, list it as host-owned and outside map coverage. Do not count it as a whole-app qualification pass.
- When the brief asks for distinct roles, bind them to a server-established session. A query parameter can select a demo view, but it must not mint or reveal a privileged credential. For a synthetic test use separately seeded sessions, then demonstrate that an operator request cannot change roles and that denied actions leave state unchanged. Describe this as local fixture proof, not production authentication.
- Confirm the actual browser path and open the source-backed App Map during the test; a successful build, startup or raw description response is not a handoff pass. Check the browser before investing in the build. If proof is blocked, leave the exact remaining check, a runnable startup command and the native description endpoint; retain the partial result without awarding a pass.\r\n
