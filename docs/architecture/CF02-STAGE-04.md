# CF02 Stage 4 — Review Desk portability

Authority: CF02 rev 13 and the founder's Review Desk example. Verified base: `1defeab48d0d835e729b4db7e5aa0887073a1253`.

The allowed implementation surface is the local Review Desk reference example and its proof. Reuse the public VICT application compiler, graph runtime, exact release binder and read-only description. Do not use a per-app inspection translator, widen the Stage 1 inspection contract, author a second workflow engine, or touch production.

| Gate | Expected observation |
| --- | --- |
| S4A unlike app approval | Normal Review Board button follows the declared flow. A project owner approves the exact current review revision and an audit row is written atomically. A reviewer, stale revision, and replaced cut cannot mutate the app or audit. |
| S4B durable reminder | Nominal 09:00 in the project time zone, catch-up bounded by 24 hours, transactional per-cut/day idempotency, and a fresh process after a committed inbox write but before its acknowledgement. No external deliveries. |
| S4C compatibility and evidence | Exact release and installed description read-back from active mount; compatible declaration-only change preserves working state and prior activation identities, invalid binding/compatibility prevents selection. Explicitly report runtime boundaries the current portable description cannot traverse. |

This is an engineering proof with synthetic data and a constrained local host, not general production certification or live Quellight adoption. The canonical release pins the approval activation. The reminder is independently selected and witnessed by its own authority, not hashed into the primary release identity. The portable report keeps the schedule-to-workflow trigger coverage unavailable. It exposes installed graph structure, not private actor data or a synthesized trigger trace. The local scheduler uses the one fixed project time zone, bounded due cuts, and an internal inbox. The actor boundary is a trusted local fixture, not a production identity provider.

Run the review-desk integration tests from the repository root on Node 22 with the verified workspace dependencies. Set `CF02_BROWSER_EXECUTABLE` to an installed Chromium test binary to include the real browser; optionally set `CF02_STAGE4_EVIDENCE` to a private evidence directory. Test-driver reuse adds native navigation and click helpers only; rerun the unchanged Stage 3 acceptance scenario for compatibility.
