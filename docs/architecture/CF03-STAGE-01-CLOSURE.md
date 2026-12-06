# CF03 Stage 01 — Closure record

**Verdict: PASS WITH KNOWN ISSUES.** Stage 01 is independently verified at its compile/inspection scope. Stage 02 may start from the commit recording this closure. No release or production authorization.

- Reviewed implementation: `1c428ccb70e8b0cbdf33eadf28cf5aa041ba2257`, tree `d0a952430dbdce83ccae5de106bb01c4918c17a0`.
- Earlier candidate `45f3525c581e93c399361e14e78fb8b34889af6a` held by independent review. Exact baseline accepted `./declarations/inbox.yaml`; first candidate rejected it. The first full type comparison also found one additional fixture TypeScript diagnostic. Corrected both, preserved exact-source identity for portable evidence, and independently re-verified the corrected commit.
- Independent evidence: 125 tests across 11 focused suites with VM modules, one worker and no cache. Rebuilt native CLI exercised legacy and opt-in evidence output, original dot-path case, backslash-relative spelling on Linux, canonical paths, exact byte digests, unchanged in-root link wiring, duplicate/traversal/escaped refusal and no new runtime/authority behavior.
- No App Map change, running installation, release package or production action. Compiled evidence is not a runtime receipt.

| Requirement | Evidence |
| --- | --- |
| 01-KEYS | Native two-module stock Button fixture goes from each screen to the exact document revision, node and distinct target. Scoped legacy alias is absent on ambiguity. Explicit revision required for ambiguous source writes; invalid requests preserve the files. |
| 01-PURPOSE | Source evidence joins authored purposes, strict same-module identity, relative file spans and original source bytes to the compiled application version. Text/comment edits preserve behavioral identity; changing a consumed Button label changes it. |
| 01-EVIDENCE | Compiled equivalent TypeScript/YAML meaning, unchanged strict @1 reader and legacy single-revision bytes, no opaque implementation claim, and private-comment or absolute path exclusion controls. |

## Manager's exact full comparison

Both pinned Linux checkouts used Node 24.22.3, npm 11.19.1 and the same lock, hosted-first completed builds, SvelteKit sync and VM modules. Corrected candidate build, Foundry, and 125-test focused ladder passed. In the full suite, the baseline passed 3,597 and the candidate passed 3,612. Both had the same six failing assertions, 39 skips and same failed file identities, including suite-load failures. No prior test was removed or changed outcome. Typecheck carried exactly the same 445 diagnostics after worktree path normalization. The frozen local release-set check failed identically. These remain known baseline issues carried for Stage 06 qualification, not approved skips or a claim of production readiness.

Next: [Stage 02 handoff](../handoff/CF03-STAGE-02-HANDOFF.md).
