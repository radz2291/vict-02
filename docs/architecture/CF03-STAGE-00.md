# CF03 Stage 00 — Native Application Architecture

**Status:** APP-002 authoring direction ratified by the owner. Architecture challenge of the prior draft completed; this corrective candidate and the baseline evidence still require independent closure review. Do not start Stage 01 until that gate is recorded.

**Source baseline:** `vict-02/main@55d64f119dfd694bbd4c5031fc4a97862c7e5c8b`, tree `37d308d2bbd58832d669130edf165998b2b9b934`.

**Scope:** Architectural consolidation and baseline verification. Stage 01 has its entry brief below.

**Authority:** [VICT System Reference v1.0.0 (document version)](../VICT-SYSTEM-REFERENCE.md), especially GOV-001–007, APP-001–020, TEST-001–007, and §§22, 27.

> The readable declaration is the application.

An owner should be able to open one readable entry file, follow the purpose of a screen to the action it calls, see where that action's behavior and authority live, and check whether the version they are reading is the one the app is serving. The framework must use the same definitions and bindings the owner can inspect. This applies across the whole app, including its records, permissions, agent tools, and background work. Registered code implements specialist behavior such as SQL transactions, provider calls and custom controls. For each extension the declaration identifies what calls it, what it owns and what the framework can verify.

## Walk through a real change

In a chat app, the owner opens the Chat feature and follows the composer to **Send**. Send declares what it accepts, the workflow it starts and which permission the trusted execution path must check. The workflow declares a save step implemented by a registered capability. A domain adapter implements the atomic append and retry protection. The owner can follow those links without reading the adapter. Separately, an authorized run receipt can show which activation processed one Send.

An agent changes how Send handles a failed save in the same feature declaration. VICT compiles the candidate, shows the change and runs it with test data through the normal app entry point. The owner can compare the draft with a saved revision and identify the release that is serving. After an authorized selection, the ordinary Send flow uses the new behavior and App Map identifies the new installed binding. A rejected selection leaves the earlier release serving.

If a legacy host exposes the declared Send and an installed workflow but supplies no trusted link between them, the inspector shows both and says **Host connection not exposed**. Even identical capability names give the viewer no basis to join the paths. For a product with a node-graph canvas, the user's graph remains application data unless a separately declared VICT workflow actually exists.

## 1. One application model

Identify every object by kind, scope and stable key. Give its revision or source digest separately when known. Use a distinct occurrence identity where two nodes reference the same definition. Renames with a preserved key preserve identity. A reused local ID in another module, document or graph denotes a distinct object. Use typed, directional relationships. A control *invokes* an action, a workflow *contains* a step, and the step *invokes* a capability. A permission is a requirement on a trusted effect boundary.

| Object | Meaning and owner |
| --- | --- |
| Application | Product identity and assembled app. The root declaration connects feature modules and named dependencies. |
| Route, screen and UI document | Navigation, layout, controls, view data and event bindings. The renderer displays the compiled document. Local interactions such as opening a menu can stay local. |
| Action | Named entry point with a caller input contract and an explicit target such as a capability, workflow or governed resource operation. |
| Resource and field | Logical records, relationships and access shapes. An adapter owns physical storage and migrations. Application data and runtime journals retain separate ownership. |
| Contract, permission and effect | Contract defines admissible data. Permission describes required authority. Effect describes the consequence the runtime or data boundary must govern. |
| Workflow and step | Executable plan, including outcomes and supported wait, retry or branching semantics. A particular activation pins the executable bindings. |
| Capability and implementation | A versioned operation declares input, output, authority and effect. Registered code provides the implementation. Component and provider extensions have similarly explicit boundaries. |
| Agent and trigger | Agent profiles and permitted operations. Trigger definitions identify schedules or events, authority and their action or activation target. A separately selected scheduler remains separately witnessed. |
| Host, installation and release | The host binds compiled intent to actual implementations. A release identifies an assembled app. The installation records which release and binding generation are serving in a particular environment. |
| Run and receipt | Records of a specific attempt and outcome. Operational and domain-effect evidence are correlated only when a trusted receipt supports the link. |

Every app-owned declaration can carry short, owner-readable **authored purpose**. Keep purpose, semantic fields and evidence separate. A purpose sentence about safe retries creates a testable expectation. Replay safety is established by the governing policy, adapter and tests. Generic descriptions remain labelled as framework text.

A relationship has a source and kind of evidence. The source can declare it, compilation can resolve it, the host can attest that it is installed, and a run can separately show it was exercised. Track coverage independently of freshness. **Not exposed**, **known absent**, **not applicable**, and **stale** carry different information. A direct declaration link is valid source evidence even when installation evidence is unavailable.

## 2. Ownership from source to running application

```mermaid
flowchart TD
    A["Readable app and feature modules"] --> B["Canonical plan"]
    B --> C["Trusted installed binding"]
    C --> D["Runtime and registered implementations"]
    B --> E["Read-only application description"]
    C --> E
    E --> F["App Map, briefing and trace"]
    D --> G["Authorized run receipts"]
```

**Ratified default for qualified new declaration-native apps.** Use the merged opt-in `app.yaml` front door as the starting point for a versioned readable format, with feature modules by product area. Keep one semantic model and one set of validators. Both readable source and supported TypeScript definitions lower to it. A compiled artifact is derived and reproducible. Stage 03 qualifies the readable form across the domains in §5.2. Extend the grammar where product composition belongs in the readable declaration and the compiler and runtime can support the same behavior. The format remains versioned, and existing definitions continue to use the same compiler.

**APP-002 amendment.** On 6 December 2026, the owner approved readable YAML as the tooling default for qualified new apps. Both supported authoring forms lower to one UI-framework-neutral canonical semantic model. TypeScript authoring and extension APIs remain supported; no existing app must migrate. YAML is neither mandatory for VICT conformance nor a new authority boundary (GOV-007). The current opt-in CLI does not become the tooling default until its qualification passes. Preserve APP-003's deterministic semantic identity, APP-010–012's trusted authority, APP-014's registered extension path and APP-020's single runtime.

**Compile and identify.** The same loader normalizes input, rejects unresolved or ambiguous references and produces an immutable plan. Preserve version-scoped source locations from modules through compilation. A comment, whitespace or purely explanatory edit updates source provenance as appropriate without silently changing executable semantics. Treat an owner-visible label or UI text as semantic when the renderer consumes it. Stage 01 must make identity rules testable before extending the wire contracts. Existing hashes and formats retain their current rules.

**Bind and serve.** Build on the existing local active slot and measured-host slot. The measured-host path can attest the mounted artifact closure while leaving opaque app-owned execution explicit. The native binder adds typed per-action admission facts. It resolves the exact app version, release, action identity, contract/effect requirements, implementation revision and selected activation against mounted objects. For a non-graph action, use the exact registered capability or resource operation as appropriate. Capture renderer, registry, data-adapter and applicable authority references. Freeze the binding and select it atomically with a non-reused generation. Use the same instance for normal admission and read-only structural observation. The hosting integration supplies trusted actor and request context. Authorization and the effect guard execute in the trusted path. An actor or binding assertion supplied by a client confers no authority. Candidate data that fails compatibility or binding verification cannot become active.

**Reusable host.** Deliver the reference host and binder as a supported VICT toolchain path. The host mounts the canonical plan and handles standard route rendering, action dispatch, contract validation, authority and effect checks, and structural inspection from the selected binding. Each app supplies product declarations, registered specialist code and deployment configuration. Trusted identity and request context enter through host integration. A scaffold may install a host entry point that delegates to the same VICT implementation. Qualify reuse by running both a workflow-backed action and a governed resource operation through that implementation in Stage 02, then starting a fresh app on it in Stage 03. This carries the runnable-app requirement in APP-001 and the scaffold-once delivery model in APP-015 through to native execution.

**Observe and operate.** Keep existing application, release, deployment generation, activation, request and run identities distinct. Pin a request once admitted according to runtime policy. Recheck selection around inspection so an A → B → A transition cannot pass on equal version strings alone. If a binding cannot be attested, keep the corresponding link opaque. Attach scheduled/event selections only to the authority that actually chooses them. Begin with the single-process local proof and keep hosted alias authority a separate qualification.

| Boundary | Framework responsibility | App or operator responsibility |
| --- | --- | --- |
| Source and composition | Validate, compile and preserve relationships and source locations. | Write product intent, conditions, modules and extension references. |
| Hosting and execution | Provide a reusable reference host and binder. Render and dispatch from the selected plan and enforce the referenced contracts, authority, effect and run rules. | Supply deployment configuration, registered domain code and trusted request context through supported integration. |
| Storage and outside systems | Describe logical resources and safe adapter identity. Carry native operational evidence. | Implement domain transactions, migrations and idempotency. Supply genuine evidence of effects where supported. |
| Draft, candidate and live | Compile a distinct candidate. Observe live selection through the authoritative publisher. | Approve and select through existing governed controls. Verify compatibility and data protections before reuse. |
| Structural and run access | Provide read-only structural interfaces and separately authorize run reads. | Decide who can inspect each surface. Configure retention and authorized detail. |

## 3. Description, App Map and agent instruments

Evolve the viewer-neutral `vict.application-description@1` contract. Add information compatibly when strict readers can accept it. Introduce a versioned successor with an explicit compatibility reader if the vocabulary, coverage or identity rules change incompatibly. Reuse existing comparison, briefing, bounded trace, active selection and runtime receipt interfaces. Preserve existing consumers during the transition.

- Expose allowlisted source facts, scoped references, revision or digest, safe display names and approved authored purpose. Show an exact clickable source location only when it is permission-checked and tied to the viewed revision. A scoped evidence key stays labelled as a key.
- Describe safe contract shapes and policy/effect references when registered. Treat arbitrary parser logic, provider internals and hidden code as bounded. Do not ship secrets, prompts, payloads, private records, absolute machine paths or implementation text through structural export. Reading structure calls no handlers and grants no operation, selection or record access.
- Keep operational receipts separate from structure. Authorized drill-down may establish admitted, denied, completed, effect confirmed or effect uncertain for one request. No exact correlation can be inferred from timing, matching labels or a retention summary.
- App Map starts from the actual app structure. An outline and a focused graph keep a shared selection. The graph uses VICT UI Designer's Structure experience for the same card layout, icon language, named ports, wire alignment and routing, tracing, grouping, pan/zoom/fit, navigation and keyboard behavior. Reuse the Designer graph pieces where they fit, while sourcing all whole-app facts from the description. Arrange cards locally without changing the app. Verify interaction parity in running views in Stage 04.
- Briefing, Trace, Operator, Scaffold, Playbooks and Healer are required framework instruments. Foundry teaches agents how to use them on the supported VICT package set. Each instrument has its own Stage 05 acceptance test in §5.4. Inspection authority and permission to change a draft or a running app remain distinct.

## 4. Baseline and evidence boundaries

| Item | What the exact source or earlier proof establishes | CF03 gap |
| --- | --- | --- |
| VICT core and CF02 | Typed application and graph compilers, effects, durable runtime, control, data contracts and read-only description producer exist. CF02's packed local-consumer proof and the Summarize and Review Desk examples establish bounded native journeys on their verified revisions. | A framework-owned, shared admission binding for the full target, whole-app coverage and supported release qualification remain work. |
| Composite YAML and Foundry | PR #5 merged an opt-in CLI and source-owned skill. Composite modules own supported route, screen, document, action and view-field declarations. A trusted adapter supplies separate compiler inputs. Foundry documents the existing catalog and scaffold paths, including the read-only routed workspace playbook. Its static checker covers metadata, bundled links, portable paths and script syntax. | Qualify whole-app declaration execution through the reusable host, a playbook drawn from repeated use, and automated compatibility and freshness checks against the actual tools and catalogs. |
| Window Chat | The two 6 December reports record UI-to-Send evidence and separate native runs through the app host. The installed map could not directly attest the host-to-workflow join. | Treat as comparison evidence. Use an isolated fixture for acceptance. |
| Node Graph demo | The reports describe compiled source and the user-facing graph canvas. | A graph drawn on screen warrants no workflow, persistence or execution claim by itself. Keep as a negative control. |
| Review Desk | Documented guarded approval, transactional recovery in a local scheduler, and an independently selected reminder. | Schedule-to-workflow is unavailable in the current portable description. This is an intended trigger proof for CF03. |
| Quellight | CF02's work is a read-only inspection bridge and local development evidence. | Production qualification and adoption are separate decisions. |

See the [baseline ledger](CF03-STAGE-00-BASELINE.md) for observed commands, previous merge evidence and where each outstanding debt belongs. Keep baseline repairs in reviewable changes with the exact failure reproduced first. A historical known failure is still a failure. A red check needs an explicit disposition before the relevant gate.

## 5. Delivery sequence and acceptance

### 5.1 Stage gates

| Stage | Build scope | Acceptance evidence |
| --- | --- | --- |
| 00 Architectural consolidation | Reconcile owner intent, the five owner review findings, the two reports, canonical architecture and the pinned source/test baseline. | Independently challenge this exact candidate and reproduce material baseline checks or explain variance. Record the disposition of each finding and ratify the reference amendment before implementation starts. |
| 01 Application semantics | Add scoped identity, typed object and relation rules, purpose/source semantics and explicit coverage to the canonical model where needed. Preserve existing authoring and reader contracts. | Compile two feature modules with same-named local entities and one exact cross-module Send path. Resolve the intended occurrence, reject unresolved/ambiguous joins with a precise source span, and compare existing TS versus equivalent readable source where supported. Test semantic and editorial edits separately. |
| 02 Native application binding | Deliver a reusable local VICT host and binder for normal admission and structural inspection against the same installed binding. | Exercise browser Send through a workflow and a separate governed record update through a direct resource operation. Both use the same host implementation and ordinary app entry points. Match installed structural evidence to the exact target and observed durable effect for each, including the native run for Send. Deny a missing grant on each path and prove zero effects for spoofed context, stale selection and mismatched binding. Refuse candidate selection if a required provider is absent and verify the previous release still serves. Simulate a committed adapter write whose acknowledgement is lost; replay the same pinned request and verify one durable effect and no unsupported effect-confirmed claim. Preserve legacy measured-origin reporting and test A → B → A selection during capture. |
| 03 Declaration-native applications | Qualify the readable declaration as the source of the whole app across §5.2. Add a declaration-backed trigger path. | Start a fresh multi-module app through the Stage 02 host from the readable declaration and named bindings. Use synthetic data through ordinary entry points. Demonstrate a declaration-only behavior change, separate schedule selection, restart/replay, safe rollback and a registered extension. Return the completed domain matrix, exact source and package revisions, and evidence that the fresh app delegates standard dispatch to VICT. |
| 04 Application inspection | Deliver a read-only App Map with Designer graph parity and the founder walkthrough in §5.3. | Compare the same object in running Designer and App Map, including card/icon and wire placement, tracing, selection and keyboard controls. A founder can explain an interactive action and a background trigger, check their source and installed revision, and interpret missing or stale evidence. Verify the separately authorized receipt path and the graph-only negative control. |
| 05 Agent development instruments | Qualify all six instruments and Foundry maintenance against §5.4. | Return separate pass evidence for each instrument and a passing Foundry compatibility check. In a clean install, an uncoached agent using the repo guidance and a brief builds a real end-user app, tests a governed change, and reads back the exact installed result. Verify the product journey in a browser and compare the actual source and selected binding. |
| 06 Framework qualification | Qualify exact package sets, data/adoption boundaries and materially different products. | Independently reproduce the installed package closure and browser journeys for a multi-module interactive app and an app with guarded background work. Reproduce their domain coverage using the same reusable host and exact packages. Run build, type, test and release-set gates. Qualify Quellight adoption in a protected instance with synthetic or explicitly authorized test data before any separately approved production migration; if protected qualification is unavailable, record the limitation and obtain an explicit owner disposition rather than claiming adoption. Document offline and hosting envelopes with measured evidence and separate approval for live adoption or publication. |

### 5.2 Stage 03 declaration coverage

Use this matrix for the runnable multi-module reference app. Exercise every domain through the reference app's ordinary entry points. For each applicable behavior, record its source location and revision, resolved runtime target, applicable authority and test or run evidence. Identify which part the declaration drives and which part a registered implementation owns. Record any missing source, binding or proof as an open gap. Record a genuinely unused optional path within a domain as **not applicable**, with the reason. This never waives a domain: all nine need at least one demonstrated path through an ordinary entry point, and every required app behavior needs observed evidence. An open gap in either category blocks qualification.

| Domain | Required qualification |
| --- | --- |
| UI and navigation | Declared routes, screen composition and controls drive the reference renderer. Open a route and navigate using the installed app. |
| Actions and bindings | Follow a control binding to its action, input contract and resolved target. Invoke it through the standard host and verify the selected target. |
| Resources, views and forms | Read logical records and fields, view bindings and form rules. Render a view and submit a validated update through a registered data boundary. |
| Contracts | Read the supported input and output shapes and locate the registered parser boundary. Show accepted and rejected inputs at the trusted entry point. |
| Workflows | Read step order, branching or outcomes and applicable retry rules. Follow a real activation through its declared steps, including a recovery case. |
| Capabilities | Read the versioned input, output, authority and effect metadata and implementation reference. Invoke a registered capability and verify the exact implementation binding. |
| Agents | Read agent composition, permitted tools and their bindings. Exercise a declared tool relationship with a controlled provider or test double through the real authority path. Prove a disallowed tool is denied. |
| Triggers | Read event or schedule semantics, authority and the target. Exercise the declared trigger and correlate the result to its actual selection. Record external selection ownership where applicable. |
| Authority | Read who can request the action or trigger and what permission the trusted execution boundary enforces. Exercise both an allowed and a denied effect. |

The declaration owns product composition and executable relationships. Specialist implementations can remain in code within their declared boundaries. If the app claims schedule and event triggers, exercise both. A schedule-backed reference proof qualifies the supported schedule path, with unsupported trigger kinds recorded explicitly.

### 5.3 Stage 04 founder walkthrough

Start in App Map with a draft change, a saved revision and a known running release. Without reading implementation code, the owner can:

1. Follow both an interactive control and a schedule to their targets, authority requirements and relevant registered extensions.
2. Read the authored purpose with its source and distinguish it from framework-generated text. Open the exact authorized source location for the viewed revision.
3. Compare two named revisions, identify what changed, and tell which revision is a draft, which is saved and which release is running in the selected environment. Confirm that the running identity updates after an authorized selection.
4. Interpret fresh and stale captures and the difference between absent, unavailable and inapplicable coverage. The graph-only fixture shows a canvas without inventing a workflow or run.
5. Open an authorized receipt for a specific attempt through a separate inspection path. Verify that a viewer with structure access only cannot open the receipt, and that a missing or uncertain receipt never appears as confirmed execution.

### 5.4 Stage 05 instruments and Foundry

| Instrument | Independent acceptance |
| --- | --- |
| Briefing | Given the exact installed description, explain the app's authored purpose and structure across screens, actions, resources, contracts, capabilities, workflows, agents, triggers and authority. Identify the serving revision and cite sources, with gaps and freshness visible. |
| Trace | Starting at a specific object, follow exact relationships across domains and traverse upstream to show which callers or features a change could affect. Exercise an interactive action and a background path. Respect access and traversal bounds and stop where evidence ends. |
| Operator | Compose or edit a structural draft through supported commands, validate it, run a behavior test and submit the exact candidate to the governed change flow. Verify selection and read-back after approval. Exercise stale and unauthorized requests and confirm the serving release and data are preserved. |
| Scaffold | From a short product brief and exact compatible package set, generate a complete runnable declaration-native app in a clean directory, including its feature modules, required bindings and starter configuration. Run the real user journey on the qualified host and trace the result back to installed declarations. |
| Playbooks | Extract a pattern from repeated proven use under ECO-004. Expand it with two valid parameter sets into compilable app or workflow declarations and exercise a real journey from each. Reject invalid parameters before writes and verify the pattern grants no permissions by itself. |
| Healer | Diagnose and recover from at least two materially different fault classes across CF03 app fixtures beyond Quellight, such as an unresolved binding and a failing registered dependency. Reproduce each fault, follow evidence to the boundary, use the authorized repair path and verify recovery against the original failed behavior. Demonstrate that an out-of-scope repair or a failed check leaves the running selection and records intact. |

Use the [repository-owned Foundry skill](../../.agents/skills/vict-app-foundry/SKILL.md) as the versioned guidance. Changes to authoring, inspection, tooling or release boundaries update affected guidance in the same change set. Use framework-generated catalogs and native discovery for machine-owned facts such as available hosts, UI controls, playbooks and supported tool paths. Keep the human guidance focused on selecting and using those interfaces.

Extend the existing `scripts/check-foundry-skill.mjs` check or add a companion check in CI. On changes to Foundry or the public surfaces it depends on, exercise documented entry points, flags and required package exports against the exact candidate package set. Regenerate referenced catalogs, fail on stale generated facts or unsupported references, and demonstrate the check catches an intentionally stale command or catalog reference. Use the fresh-agent exercise to verify the guidance leads to a usable end-user app beyond those automated checks.

## Stage 01 entry brief

Use the [bounded handoff](../handoff/CF03-STAGE-01-HANDOFF.md) and the [requirements-to-proof matrix](CF03-ACCEPTANCE-MATRIX.md).

After Stage 00 acceptance, begin with the [SDK description types](../../packages/sdk/src/description.ts), the existing [application model](../../packages/sdk/src/application.ts), [application projection](../../packages/application/src/description.ts), and [composite compiler adapter](../../packages/scaffolder/src/composite.ts). Locate where scoped references and source occurrences are already available. Reuse them before changing a public contract. Build one repository-owned synthetic two-module fixture. It needs a stock composer or button, a named action, a contract, a workflow/capability reference and a deliberately duplicated local ID under another scope. The Stage 01 proof can stop at compile and structure. Real runtime admission and durable effects for the two reference-host paths are Stage 02. Stage 01 establishes their shared identity and evidence vocabulary.

Return the exact commit, normal entry point, expected approved declarations, canonical form and source spans, diagnostics for invalid inputs, identity tests, compatibility checks for existing TS and YAML, and the disposition of affected baseline failures. Use focused SDK, compiler, description and composite tests, followed by the shared ladder with documented outputs. If the existing public schema cannot carry the required fields compatibly, produce a migration and reader proposal before changing it. Keep source provenance tied to the revision consumed. Opaque host execution stays opaque during this stage.

## Independent challenge checklist

1. Take one change to Send from editable source through compiled plan and installed selection. At each step, identify which source can make each claim and which actor can change it.
2. Use a graph canvas drawn by the app with no backend workflow. Confirm that the proposed model yields a valid application structure with no invented runtime edge or run.
3. Challenge duplicated IDs, unresolved cross-module references, stale and ABA selections, absent providers, denied requests, committed-but-unacknowledged writes and missing receipts. Find the stage and acceptance check for each.
4. Review the APP-002 amendment, purpose versus semantic identity, older reader compatibility, register-versus-authorize separation, trigger selection and operation/data privacy. Report any incompatibility or ambiguity that would change implementation.
5. Challenge whether the same host can admit both target kinds and start a fresh app. Walk every Stage 03 domain against a real entry point and verify required gaps block qualification.
6. Run through the founder acceptance scenario and the six instrument criteria. Challenge missing or stale evidence, unauthorized changes, out-of-scope repairs and Foundry guidance that references a removed command or stale catalog fact.
7. Record the exact review commit and the disposition of each of the five owner findings. Apply §27 of the System Reference, record the owner decision on the APP-002 amendment and keep the adopted architecture in the reference or in an accepted decision it cites. Stage 01 starts only after this gate passes.

## Source record

- [CF02 development and installed proof boundaries](../CF02-DEVELOPMENT.md), [CF02 Stage 1](CF02-STAGE-01.md), [host binding proposal](CF02-STAGE-01-HOST-BINDING-PROPOSAL.md), [measured-host slot source](../../packages/application/src/measured-host-slot.ts) and [Review Desk](CF02-STAGE-04.md).
- [CF02 source integration](https://github.com/radz2291/vict-02/pull/4) and [composite YAML / Foundry source integration](https://github.com/radz2291/vict-02/pull/5).
- The founder's CF01 direction and the 6 December 2026 **Capabilities and App Map** and **App Map Thinking Model** reports inform the owner experience and distinction between authored source, installation and run evidence.
- [ARA v6's authored purpose precedent](https://github.com/radz2291/ara-v6/blob/8ddcde1ba4bda26de930cc96a066c0e6f72ced51/blueprint.yaml#L8-L59) and [earlier VICT's declaration/handler separation](https://github.com/radz2291/vict-by-pi/blob/c703a07a0f5ca77bb58a7c569dd5e3a82b3303c8/README.md#the-three-layers) supply historical examples.
