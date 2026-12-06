# CF03 Stage 00 — Native Application Architecture

**Status:** Design candidate for independent challenge and owner ratification.

**Source baseline:** `vict-02/main@55d64f119dfd694bbd4c5031fc4a97862c7e5c8b`, tree `37d308d2bbd58832d669130edf165998b2b9b934`.

**Scope:** Architectural consolidation and baseline verification. Stage 01 has its entry brief below.

**Authority:** [VICT System Reference v0.4.33](../VICT-SYSTEM-REFERENCE.md), especially GOV-001–007, APP-001–020, TEST-001–007, and §§22, 27.

> The readable declaration is the application.

An owner should be able to open one readable entry file, follow the purpose of a screen to the action it calls, see where that action's behavior and authority live, and check whether the version they are reading is the one the app is serving. The framework must use the same definitions and bindings the owner can inspect. Code implements registered specialist behavior such as SQL transactions, provider calls and custom controls. Each such boundary identifies what code owns and what the framework can prove about it.

## Walk through a real change

In a chat app, the owner opens the Chat feature and follows the composer to **Send**. Send declares what it accepts, the workflow it starts and which permission the trusted execution path must check. The workflow declares a save step implemented by a registered capability. A domain adapter implements the atomic append and retry protection. The owner can follow those links without reading the adapter. Separately, an authorized run receipt can show which activation processed one Send.

An agent changes Send feedback in the same feature module. VICT compiles a candidate, shows exactly what changed, and runs the relevant checks with test data. The newer draft can be read immediately. The installed app continues to identify the earlier release until a governed selection succeeds. A rejected selection leaves the earlier release serving.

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

**Proposed default for new native apps.** Use the merged opt-in `app.yaml` front door as the starting point for a versioned readable format, with feature modules by product area. Keep one semantic model and one set of validators. Both readable source and supported TypeScript definitions lower to it. A compiled artifact is derived and reproducible. Stage 03 should grow the grammar where the compiler and real runtime can support the same behavior. The Stage 00 candidate does not freeze a new file extension, require a conversion, or establish a second compiler.

**Proposed APP-002 amendment for ratification.** The Application Definition and compiler remain UI-framework-neutral. Supported authoring forms lower to one canonical semantic model. A versioned readable declaration is the primary authoring form for qualified new declaration-native apps. Continue to support the existing TypeScript authoring and extension APIs. The present system reference explicitly names TypeScript as primary, so accepting CF03 requires an explicit amendment there. Preserve APP-003's deterministic semantic identity, APP-010–012's trusted authority, APP-014's registered extension path and APP-020's single runtime.

**Compile and identify.** The same loader normalizes input, rejects unresolved or ambiguous references and produces an immutable plan. Preserve version-scoped source locations from modules through compilation. A comment, whitespace or purely explanatory edit updates source provenance as appropriate without silently changing executable semantics. Treat an owner-visible label or UI text as semantic when the renderer consumes it. Stage 01 must make identity rules testable before extending the wire contracts. Existing hashes and formats retain their current rules.

**Bind and serve.** Build on the existing local active slot and measured-host slot. The measured-host path can attest the mounted artifact closure while leaving opaque app-owned execution explicit. The native binder adds typed per-action admission facts. It resolves the exact app version, release, action identity, contract/effect requirements, implementation revision and selected activation against mounted objects. For a non-graph action, use the exact registered capability or resource operation as appropriate. Capture renderer, registry, data-adapter and applicable authority references. Freeze the binding and select it atomically with a non-reused generation. Use the same instance for normal admission and read-only structural observation. The hosting integration supplies trusted actor and request context. Authorization and the effect guard execute in the trusted path. An actor or binding assertion supplied by a client confers no authority. Candidate data that fails compatibility or binding verification cannot become active.

**Observe and operate.** Keep existing application, release, deployment generation, activation, request and run identities distinct. Pin a request once admitted according to runtime policy. Recheck selection around inspection so an A → B → A transition cannot pass on equal version strings alone. If a binding cannot be attested, keep the corresponding link opaque. Attach scheduled/event selections only to the authority that actually chooses them. Begin with the single-process local proof and keep hosted alias authority a separate qualification.

| Boundary | Framework responsibility | App or operator responsibility |
| --- | --- | --- |
| Source and composition | Validate, compile and preserve relationships and source locations. | Write product intent, conditions, modules and extension references. |
| Admission and execution | Resolve a trusted binding and enforce the referenced contracts, authority, effect and run rules. | Supply registered domain code and approved context via the host. |
| Storage and outside systems | Describe logical resources and safe adapter identity. Carry native operational evidence. | Implement domain transactions, migrations and idempotency. Supply genuine evidence of effects where supported. |
| Draft, candidate and live | Compile a distinct candidate. Observe live selection through the authoritative publisher. | Approve and select through existing governed controls. Verify compatibility and data protections before reuse. |
| Structural and run access | Provide read-only structural interfaces and separately authorize run reads. | Decide who can inspect each surface. Configure retention and authorized detail. |

## 3. Description, App Map and agent instruments

Evolve the viewer-neutral `vict.application-description@1` contract. Add information compatibly when strict readers can accept it. Introduce a versioned successor with an explicit compatibility reader if the vocabulary, coverage or identity rules change incompatibly. Reuse existing comparison, briefing, bounded trace, active selection and runtime receipt interfaces. Preserve existing consumers during the transition.

- Expose allowlisted source facts, scoped references, revision or digest, safe display names and approved authored purpose. Show an exact clickable source location only when it is permission-checked and tied to the viewed revision. A scoped evidence key stays labelled as a key.
- Describe safe contract shapes and policy/effect references when registered. Treat arbitrary parser logic, provider internals and hidden code as bounded. Do not ship secrets, prompts, payloads, private records, absolute machine paths or implementation text through structural export. Reading structure calls no handlers and grants no operation, selection or record access.
- Keep operational receipts separate from structure. Authorized drill-down may establish admitted, denied, completed, effect confirmed or effect uncertain for one request. No exact correlation can be inferred from timing, matching labels or a retention summary.
- App Map starts from the actual app structure. An outline and a focused graph keep a shared selection. The graph uses VICT UI Designer's Structure experience for the same card layout, icon language, named ports, wire alignment and routing, tracing, grouping, pan/zoom/fit, navigation and keyboard behavior. Reuse the Designer graph pieces where they fit, while sourcing all whole-app facts from the description. Arrange cards locally without changing the app. Verify interaction parity in running views in Stage 04.
- Keep the [repository-owned Foundry skill](../../.agents/skills/vict-app-foundry/SKILL.md) aligned with every change to authoring, inspection, tooling or release boundaries, using the same change set. It discovers the real UI catalog and verified package path, scaffolds checked definitions, briefs and traces installed facts, and uses the governed operator for draft and selection. The Healer may propose and verify within its assigned authority. None of these instruments acquires permission to make an effect or active change by describing it. Qualify with an uncoached fresh agent and a real end-user journey as well as a source-native check.

## 4. Baseline and evidence boundaries

| Item | What the exact source or earlier proof establishes | CF03 gap |
| --- | --- | --- |
| VICT core and CF02 | Typed application and graph compilers, effects, durable runtime, control, data contracts and read-only description producer exist. CF02's packed local-consumer proof and the Summarize and Review Desk examples establish bounded native journeys on their verified revisions. | A framework-owned, shared admission binding for the full target, whole-app coverage and supported release qualification remain work. |
| Composite YAML and Foundry | PR #5 merged an opt-in CLI and source-owned skill. Composite modules own supported route, screen, document, action and view-field declarations. A trusted adapter supplies separate compiler inputs. | Product shell, opaque host logic and specialist behavior can remain outside YAML. A successful compile does not establish execution coverage. |
| Window Chat | The two 6 December reports record UI-to-Send evidence and separate native runs through the app host. The installed map could not directly attest the host-to-workflow join. | Treat as comparison evidence. Use an isolated fixture for acceptance. |
| Node Graph demo | The reports describe compiled source and the user-facing graph canvas. | A graph drawn on screen warrants no workflow, persistence or execution claim by itself. Keep as a negative control. |
| Review Desk | Documented guarded approval, transactional recovery in a local scheduler, and an independently selected reminder. | Schedule-to-workflow is unavailable in the current portable description. This is an intended trigger proof for CF03. |
| Quellight | CF02's work is a read-only inspection bridge and local development evidence. | Production qualification and adoption are separate decisions. |

See the [baseline ledger](CF03-STAGE-00-BASELINE.md) for observed commands, previous merge evidence and where each outstanding debt belongs. Keep baseline repairs in reviewable changes with the exact failure reproduced first. A historical known failure is still a failure. A red check needs an explicit disposition before the relevant gate.

## 5. Delivery sequence and acceptance

| Stage | Build scope | Acceptance evidence |
| --- | --- | --- |
| 00 Architectural consolidation | Reconcile owner intent, two reports, canonical architecture and the pinned source/test baseline. | Independent challenger traces the model through both examples and a negative control, reproduces material baseline checks or explains variance, and challenges authority and compatibility decisions. Record disposition and ratify the reference amendment before implementation starts. |
| 01 Application semantics | Add scoped identity, typed object and relation rules, purpose/source semantics and explicit coverage to the canonical model where needed. Preserve existing authoring and reader contracts. | Compile two feature modules with same-named local entities and one exact cross-module Send path. Resolve the intended occurrence, reject unresolved/ambiguous joins with a precise source span, and compare existing TS versus equivalent readable source where supported. Test semantic and editorial edits separately. |
| 02 Native application binding | Bind normal admission and structural inspection to one trusted local installation; verify selected activations and logical registrations. | A browser Send through normal admission yields the expected native run and one durable write. Structural inspection attests the same binding. Missing grant, spoofed context, stale selection and mismatched binding cause zero effects. A legacy host exposes its measured origin within evidence limits. Race a capture across A → B → A. |
| 03 Declaration-native applications | Make the readable front door drive the native app end to end in a bounded multi-module journey; grow only the grammar needed. Add a declaration-backed schedule/event path. | A declarative feature or presentation change compiles and runs on synthetic data through the ordinary app entry point. Separate schedule selection, restart/replay, safe rollback and bounded extension are demonstrated. No parallel app definition. |
| 04 Application inspection | Broaden source, binding and policy coverage; implement Designer graph parity on the read-only inspector. | Compare the same UI object in running Designer and App Map, including icon/card and wire placement plus tracing, selection and keyboard controls. Follow Send through exact evidenced relations. Confirm graph-only, stale, unavailable and private-data controls. |
| 05 Agent development instruments | Integrate Foundry, briefing, scaffold, trace, operator and Healer proposal flow with accepted interfaces. | A fresh agent using the repo instructions and a brief builds or evolves a real app from a clean install. Compare source edits, product UX, governed change and exact read-back. Rejected drafts or requests leave live state and records consistent. |
| 06 Framework qualification | Qualify exact package sets, data/adoption boundaries and materially different products. | Independently reproduce the installed package closure and browser journeys for a multi-module interactive app and an app with guarded background work. Run build, type, test and release-set gates. Document offline and hosting envelopes with measured evidence and separate approval for live adoption or publication. |

## Stage 01 entry brief

After Stage 00 acceptance, begin with the [SDK description types](../../packages/sdk/src/description.ts), the existing [application model](../../packages/sdk/src/application.ts), [application projection](../../packages/application/src/description.ts), and [composite compiler adapter](../../packages/scaffolder/src/composite.ts). Locate where scoped references and source occurrences are already available. Reuse them before changing a public contract. Build one repository-owned synthetic two-module fixture. It needs a stock composer or button, a named action, a contract, a workflow/capability reference and a deliberately duplicated local ID under another scope. The Stage 01 proof can stop at compile and structure. Real runtime admission and a durable effect are Stage 02.

Return the exact commit, normal entry point, expected approved declarations, canonical form and source spans, diagnostics for invalid inputs, identity tests, compatibility checks for existing TS and YAML, and the disposition of affected baseline failures. Use focused SDK, compiler, description and composite tests, followed by the shared ladder with documented outputs. If the existing public schema cannot carry the required fields compatibly, produce a migration and reader proposal before changing it. Keep source provenance tied to the revision consumed. Opaque host execution stays opaque during this stage.

## Independent challenge checklist

1. Take one change to Send from editable source through compiled plan and installed selection. At each step, identify which source can make each claim and which actor can change it.
2. Use a graph canvas drawn by the app with no backend workflow. Confirm that the proposed model yields a valid application structure with no invented runtime edge or run.
3. Challenge duplicated IDs, unresolved cross-module references, stale and ABA selections, absent providers, denied requests, committed-but-unacknowledged writes and missing receipts. Find the stage and acceptance check for each.
4. Review the APP-002 amendment, purpose versus semantic identity, older reader compatibility, register-versus-authorize separation, trigger selection and operation/data privacy. Report any incompatibility or ambiguity that would change implementation.
5. Record the review commit and disposition and apply §27 of the System Reference before making Stage 01 executable. Keep the accepted architecture in the reference or an accepted decision referenced by it.

## Source record

- [CF02 development and installed proof boundaries](../CF02-DEVELOPMENT.md), [CF02 Stage 1](CF02-STAGE-01.md), [host binding proposal](CF02-STAGE-01-HOST-BINDING-PROPOSAL.md), [measured-host slot source](../../packages/application/src/measured-host-slot.ts) and [Review Desk](CF02-STAGE-04.md).
- [CF02 source integration](https://github.com/radz2291/vict-02/pull/4) and [composite YAML / Foundry source integration](https://github.com/radz2291/vict-02/pull/5).
- The founder's CF01 direction and the 6 December 2026 **Capabilities and App Map** and **App Map Thinking Model** reports inform the owner experience and distinction between authored source, installation and run evidence.
- [ARA v6's authored purpose precedent](https://github.com/radz2291/ara-v6/blob/8ddcde1ba4bda26de930cc96a066c0e6f72ced51/blueprint.yaml#L8-L59) and [earlier VICT's declaration/handler separation](https://github.com/radz2291/vict-by-pi/blob/c703a07a0f5ca77bb58a7c569dd5e3a82b3303c8/README.md#the-three-layers) supply historical examples.
