# Repository structure and ownership

The same questions should lead to the same parts of every VICT app. Make responsibilities predictable without forcing all apps into an identical tree. The readable VICT declaration remains the source for what the installed lane supports. The repository guide explains where to make changes; it is not a second declaration or a manually maintained App Map.

## Start with this pattern

For a new app, keep the README, AGENTS.md, package and launch configuration at the root. Put application code under src/ and checks under tests/. Use the native scaffold's real entry point and package boundaries where it already supplies them. Use these names as the default in a greenfield app; only create directories that have something to own.

| Default location | Owns | Does not own |
| --- | --- | --- |
| src/declaration/ | Discoverable entry point for the app; routes, screen documents, action bindings and other supported declarations. Compose feature declarations here when they grow. | A second runtime, direct writes, or a parallel description. |
| src/ui/ | VICT renderer setup, stock compositions, theme and registered UI leaves. Leaves emit interaction facts; the declaration binds them to behavior. | Permissions, durable writes or app-level dispatch decisions. |
| src/workflows/ | VICT graph, capability and contract declarations for named operations. Reuse the sanctioned host and runtime. | A parallel executor, raw database operations or infrastructure bootstrap. |
| src/domain/ | Product rules and use cases invoked by declared capabilities. | Browser rendering, HTTP routing or assumptions about a particular host. |
| src/adapters/ | App persistence, migrations, providers and other I/O behind explicit contracts. | Deciding app permissions or calling the UI. |
| src/host/ | App startup, transport, trusted identity and grants, installed VICT runtime wiring and supported trigger adapters. | Product rules or a duplicate VICT action table. |
| tests/ and evidence/ | Repeatable behavior checks; source-stamped review and release evidence when useful. | A second implementation or live/private runtime state. |

A one-journey spike may stay flat if the README names the same boundaries and points to the exact files. Do not promote the spike layout into the default for a continuously developed product. If using an existing app or a native scaffold with different paths, preserve its working shape and state where each responsibility lives. Document meaningful exceptions, not every filename.

## Grow by feature without growing a second app

- When several journeys make a folder hard to navigate, group related files around a named feature such as approvals or rehearsals. Keep the same responsibility names inside larger features where they help. Keep the app declaration entry and host wiring easy to locate. Promote genuinely reused code only after more than one caller needs the same contract.
- A change should have one primary home. For example, a new approval rule goes in domain; its allowed input and permission go through VICT; storage changes belong in the adapter; the screen just declares or renders the interaction. Modules should use explicit imports and contracts rather than reach into another feature's private store.
- Separate file moves from behavior changes when practical. Keep stable app, screen, action, capability and contract identities unless the behavior or compatibility actually changes. When an interface changes, version it and verify its callers. For persistent changes, record the migration and recovery plan, and rehearse them when warranted.
- Before changing an existing app, identify the actual running version and trace the affected journey from the installed description. After the change, verify the same journey and any affected permissions, persistence or approval boundary. Compare the source-backed App Map when structure changes, and disclose any host-owned or unobserved links. Do not infer ownership or execution from folder names.

## README handoff: Where do I change X?

Keep a short table that points to real files for: screen and wording, action and workflow, permissions, product rules, stored data, and tests or inspection. Add one real example from a visible control through the declared action to the result, plus how to run the check. This is a human navigation aid; the App Map still comes from the actual installed VICT description. If the paths move, update the guide in the same change.

For qualification, a fresh agent should be able to locate the declaration and the owning code for one real change, explain what can stay untouched, and name the check that would prove the result. A tidy tree by itself is not a pass.
