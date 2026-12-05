# CF02 Stage 3 — one declaration-owned action

- Authority: technical specification, revision 13 and founder overview.
- Starting point: the verified Stage 2 commit `16bc86ba8b113d45de4ff3018b1c756b8e0d3b5d`.
- Scope: the existing `examples/application-proof` Summarize journey, using the existing application compiler, runtime, renderer, installer, and ChangeSets. No new engine, public demo endpoint, new declaration syntax, live deployment, or Quellight change.

## What the declaration owns

The one changed field is `actions[id=act.summarize].capabilityRevision`, from `1` to `2`. The two specialist implementations are fixed in the same server source and share the input/output contracts and pure effect. The selected revision goes through the existing compiler and is pinned to the executable installed in that release. A request cannot nominate a different mount. The existing Summarize surface sends the normal form input and displays the result of the normal action. No special Stage 3 button, second runner or response formatter chooses the result.

## Gate S3

| Case | Expected observation |
| --- | --- |
| Original, ordinary browser | Fill the same note ID and title `hello`, click the existing Summarize button, observe `hello (5 chars)`. |
| Candidate, not yet selected | The isolated candidate executes the same route and returns `HELLO`. The active URL still returns `hello (5 chars)`, including after approval and before selection. |
| Missing or invalid target | Missing revision rejects before publish; executable contract mismatch fails binding; an unpublished release fails the validation gate. Working selection stays unchanged. |
| Governed selection | Validation and simulation must attach to the exact candidate. A separate approver is required. After commit, the active URL's same button returns `HELLO` and the selected occurrence increments once. |
| Already admitted request | Hold one normal POST after admission against A, select B, see B on a fresh browser request, and finish the held request against A. This demonstrates an in-process HTTP request boundary, not durable restart or background workers. |

The browser test fills and clicks via native browser input, checks the actual POST and rendered result, and records response identities. Its temporary test harness listens on the loopback interface only. The old sample heading “Stage 04 Proof” is the pre-existing application example name, not CF02 Stage 4.

Run from `examples/application-proof` with matching workspace dependencies installed and compiled `packages/*/dist` from the verified base. Use Node 22. Set `CF02_BROWSER_EXECUTABLE` to a locally available Chromium test binary (required for the browser case) and optionally point `CF02_STAGE3_EVIDENCE` to an existing private directory.

```powershell
$env:NODE_OPTIONS='--experimental-vm-modules'
node ../../node_modules/vitest/vitest.mjs run --config vitest.cf02-verified.config.mts
```

Stage 4 separately covers an unlike app, background work and compatibility. The sample does not establish the full declaration language, a production adoption path, persistence across restart, or a general migration rule.
