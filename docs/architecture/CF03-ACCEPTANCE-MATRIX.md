# CF03 requirements-to-proof matrix

## How to use this matrix

This is a plan, not evidence that a gate passed. After each stage, bind evidence to the exact candidate and verifier, command, exit code, fixture, and deployed or selected identity if relevant. Keep declined, failed and unobserved cases visible. The [System Reference](../VICT-SYSTEM-REFERENCE.md) supplies the inherited requirements; the named CF03 cases below make their application testable.

| Case | Stage | Requirements or governing section | Evidence required |
| --- | --- | --- | --- |
| 00-DECISION | 00 | GOV-001/002/004/005/007; APP-002; reference §27 | Owner decision and accepted reference wording; independent review of exact plan; dispositions for all findings; baseline command ledger and bounded handoff. |
| 01-KEYS | 01 | APP-002/003/007/011/020; TEST-001/002/004/005 | Two modules have distinct scoped same-name occurrences. One declared Send resolves to the exact object. Unresolved or ambiguous join is rejected with source span. Equivalent supported TS/YAML compile to the same meaning. |
| 01-PURPOSE | 01 | APP-003; Stage 00 §§1–3; TEST-002/004 | Authored purpose and safe source span are revision-bound. Editorial-only edits leave semantic identity unchanged; changing owner-facing consumed UI text or behavior changes semantic identity. |
| 01-EVIDENCE | 01 | APP-014/018; TEST-005/007; GOV-007 | Old readers remain valid or a governed versioned successor is approved; no secret, payload, absolute path or runtime claim leaks. Compiled is not installed, and an opaque host stays opaque. |
| 02-REUSE | 02 | APP-001/004/008–010/012/014–016/020; TEST-006/007 | Same reusable host handles real browser Send and a governed resource update at ordinary entry points. Correlate installed binding, target, authority and durable effect without inference. |
| 02-REFUSAL | 02 | APP-010/012/014/020; TEST-002/006/007 | Denied or spoofed context, stale/mismatched bindings and missing required providers fail closed; no denied effects, no bad active selection, and old release retained. A→B→A capture cannot assert unchanged identity. |
| 02-REPLAY | 02 | APP-012/020; TEST-002/006/007 | Commit an adapter write in a fixture while its acknowledgement is lost. Retry the same pinned request: one durable effect, not two; an uncertain or missing receipt cannot confirm the effect. |
| 03-DOMAINS | 03 | APP-001/002/014/015/020; Stage 00 §5.2 | All nine rows run through a fresh multimodule reference app on the shared host. Record declared vs specialist ownership, source, resolved target, authority and actual evidence. Only optional forms within a domain may be N/A. |
| 03-EVOLVE | 03 | Stage 00 §§2, 5.1–5.2; TEST-002/006/007 | Declaration-only change; separately selected scheduled work; persistence, restart/replay, safe rollback; registered specialist extension and no shadow host. |
| 04-OWNER | 04 | APP-018; Stage 00 §§3, 5.3 | Owner walkthrough for interactive and scheduled behavior; authored source, draft/saved/running comparison, and stale/unknown distinctions; running Designer parity for ports, traces, cards, wire styles and keyboard. |
| 04-BOUNDARY | 04 | Stage 00 §§3, 5.3; TEST-002/007 | Graph-only app has no invented effect; receipt path separately authorized, structural-only user denied, absent/uncertain receipt not shown as confirmed. |
| 05-TOOLS | 05 | ECO-004; Stage 00 §5.4 | Separate proof for Briefing, Trace, Operator, Scaffold, Playbooks and Healer, including two independent repair classes and governance refusals. Cite the exact supported command and package for each. |
| 05-FOUNDRY | 05 | GOV-007; Stage 00 §5.4; TEST-004/005 | CI detects a stale tool/catalog fact. Uncoached fresh agent builds and tests an end-user workflow from the repository skill and brief only. Independently verify the browser and installed evidence. |
| 06-QUALIFY | 06 | Reference §27; Stage 00 §5.1; frozen release governance | Exact, independently reproduced package closure and two materially different installed products. Measure supported build/type/test/release/hosting envelope, qualify protected Quellight adoption, and keep production & publication separate. |

A case passes only at its own evidence level. A passing test of a compiled definition cannot count as an actual installed run; publishing cannot be inferred from a local pack.
