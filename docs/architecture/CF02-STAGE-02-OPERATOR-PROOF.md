# CF02 Stage 2B: disposable operator proof

This proof runs on the existing SvelteKit `application-proof` app, not on Quellight production.

## What was connected

- The opt-in authenticated VICT server exposes typed `vict draft propose`, `check`, and `apply` commands. The structural key is an exact lookup hint, not authority. The trusted fixture resolves one declared surface and its actual installed parent and order. Clients do not supply actor, turn, draft, path, or operation identity. A separately opt-in `draft bind` path carries only an allowlisted binding revision for the healer fixture; servers without it do not expose it.
- The fixture pins its draft revision, exact occurrence, and local installation generation and control selection revision. The authoring journal commits the checked order and receipt together. Neither draft apply nor publishing an immutable candidate selects it. This fixture journal is in-memory and is not a production draft service.
- The same compiler constructs an immutable candidate from the journaled declaration. The real SvelteKit SSR path reads a privately selected plan in the local proof. Its HTML contains the changed button order. Preview runs on a separate ephemeral loopback server; the active response stays unchanged.
- The normal VICT ChangeSet and approval commands require both validation and simulated preview evidence for this exercised risk class. The fixture installer checks the committed operation receipt against the latest selected occurrence before adopting the candidate. Read-back checks the same release/version via installed briefing and actual rendered order via HTTP. Replay does not add another selection.

## Independent refusal cases

Uninstalled description, a different app, unmapped or opaque targets, unchecked apply, foreign handle, replaced draft revision/occurrence, revoked access at commit, cancelled delivery, repeated installed release, denied approval, invalid evidence reference, wrong release and A→B→A are covered. No denial serves the proposed draft. Synthetic installer bootstrap/restore are explicit and not capabilities granted by reading a description key.

## Run

Build local workspace application/runtime/control/server/CLI packages first. From the proof app directory run the existing `vitest.cf02-verified.config.mts` against `test/operator.test.ts` and `test/operator-serving.test.ts`; the config and `tsconfig.cf02-verified.json` deliberately use the verified workspace packages instead of the historical example dependency pins. Server and CLI own their separate transport regressions. The release-selection adapter proof scope is in-memory and SQLite only. This gate does not qualify production writes or close Stage 2D.
