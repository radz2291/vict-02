# CF02 Stage 2: Agent instruments

Status: design review candidate. Founder authorized Stage 2 on 2026-12-05.
Baseline: `0147669e316de3c78549ed05bcfa5e119f61ec3b`. Stage 1 passed for the disclosed isolated Quellight candidate. Prefer the existing local checkout and one branch; do not duplicate dependencies.
Authority: CF02 founder direction, Stage 0 instrument inventory and Stage 2 proof, Stage 1 proof. The prior VICT toolbox is historical evidence, not a request to port it unchanged.

## Intended result

An agent should orient, find why an app element exists, propose a change against it, test it safely and return useful evidence without starting by reading source or constructing raw HTTP calls. The same read-only description should support the owner and the agent. Agent arguments cannot create permission. Stage 2 does not turn the description into the authoring format, grant new execution rights, or qualify production.

| Gate | Instrument and intended implementation seam |
|---|---|
| S2A | **Briefing and trace.** Extend existing application description readers and expose through the existing CLI. Read a supplied artifact or an already-authorized local provider; describe exact origin, version, coverage and unknowns. Traverse typed upstream/downstream dependencies by existing structural keys with explicit limits and deterministic order. Stop visibly at opaque or unresolved frontiers. Never turn an edge into a claimed execution. Run evidence, if available through existing authority, stays separate. Detached evidence cannot become current. |
| S2B | **Operator.** Reuse the CLI typed client and control plane ChangeSets, validation, checks, receipt-gated approvals and exact revisions. Resolve an editable structural key through the actual authoritative draft mapping; return unsupported for opaque or unmapped elements. Check expected installation/revision before accepting a draft intent. A proposal is not an application; denied or stale approvals must never apply. Use disposable fixtures and a bounded existing typed test path. No new route that bypasses authorization and no automatic approval. |
| S2C | **Scaffold and playbooks.** Reuse `@victframework/scaffolder` conflict-safe deterministic writer, explicit release pins and builder catalog discovery. Test a small versioned, parameterized declaration pattern on at least two materially different app shapes. A playbook generates declaration data and validates it with the existing compiler; avoid executable inputs, renderer lock-in, arbitrary layout defaults and generated overwrite. Prove both outputs run via supported entry points. |
| S2D | **Healer and end-to-end proof.** Link a synthetic observed failure to trace evidence, distinguish direct observations from proposed explanations, and suggest the smallest governed change. Use the same S2B test path to prove a fail-before/pass-after result, with an unapproved and stale case refusing mutation. No autonomous production repair. A fresh agent uses the description and typed commands only to orient, trace, propose, test and report one complete case; a hand-written demo alone does not qualify. |

## Verification and evidence

Start with independent design challenge. For S2A, require byte-stable output, bounded cyclic traversal, opaque-edge handling, missing reference rejection, stable IDs and explicit source classification. Reject invented facts, static-as-runtime inference, unapproved mutations, hidden unknowns and private labels or configuration in artifact/tool outputs. For S2B, retain original release before approval, rejected missing/stale/wrong-target approvals, and verification receipt for an approved disposable change. For S2C, retain actual generated declarations, validation and run results, pin versions and show conflict refusal. For S2D, retain the fresh agent's command transcript, evidence and limits. Preserve Stage 1 invariants and scoped regressions. Mark partial evidence partial; complete each gate only through its own exact candidate and independent review.

## Scope protection

Local work only. No deployment, publication, push, main merge, live Quellight, private-data inspection, autonomous exploitation, or Stage 3 work. Do not wrap six duplicated implementations around existing VICT tools. Tests can use isolated Quellight structural evidence and disposable app fixtures, not owner records. Preserve original projects and prior evidence; remove finished temporary workspaces only when their backups are verified and they are no longer required.

## Independent design review disposition

Review turn 01a245ed-23f5-700a-847f-5c613ba7042c permits S2A only. The first slice consumes detached Stage 1 files through existing readers and the CLI; it does not acquire app or runtime access. Depth, nodes, edges and output limits are explicit; truncated frontiers are distinct from coverage stops. Observed edge order is preserved, not interpreted as execution order.

Before S2B bind authoritative occurrence, target and revision through mutation-time checks, not only proposal time. Before S2C separate host-neutral pattern expansion from explicit supported host generation; refuse unsupported renderers; prove scaffold and playbook outputs run separately. Before S2D retain the engineering specification's exact eight-step synthetic "stopped learning" exercise including the intentionally disabled case. The full path is blocked until declared/installed evidence crosses the currently opaque host boundary; no source reconstruction may fill it. Complete governed operator proof before any repair workflow depends on it.
