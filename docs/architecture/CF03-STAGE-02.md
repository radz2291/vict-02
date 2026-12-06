# CF03 Stage 02 — Native application binding

**Status:** [independently verified and closed](CF03-STAGE-02-CLOSURE.md) for the local native-binding scope. The [handoff](../handoff/CF03-STAGE-02-HANDOFF.md) defines scope and stop criteria.

## One binding, two ordinary paths

The local native host selects one frozen, compiler-issued plan and mount through the existing generation-CAS slot. Preparation resolves actual renderer, component registry, adapter, contracts, workflow capability, catalog and exact activation. A copied plan or missing provider cannot replace the current selection. The browser's generation is a precondition only; authorization comes from server-resolved context. Dispatch rechecks selection and authority after asynchronous reads before invoking the target. A direct mutation goes to the actual application data adapter; a workflow uses the native runtime's pinned activation with a corresponding declared capability. No workflow DSL, custom action map, or parallel runtime was introduced.

The read-only installed description emits a workflow or resource edge from the same trusted binding, does not read domain records, and fails closed if selection changes during capture. Existing legacy and measured-host behavior is retained. The resource edge identifies the mounted adapter's dispatch boundary; it does not assert a physical table or write. A completed workflow run still does not by itself confirm its domain effect. A separately authorized receipt reads the real run status; a direct mutation can acknowledge the actual adapter result. Neither surface exposes application prompts, private argument payloads, database paths, or permission grants.

## Qualification surface

[Relay Desk](../../examples/cf03-native-binding-proof/README.md) is a local-only synthetic fixture, not a deployment template or real account system. It exercises the stock VICT browser controls for workflow Send and direct form Save, observes matching release/generation, reloads from real SQLite, and proves refusal for a viewer. Native recovery retains exactly one message after a deliberate post-commit acknowledgement loss, closes/reopens both SQLite stores and resumes the same native run. That is an actual store reopen and run recovery, not a hard-process crash or a direct UPDATE idempotency claim.

The fixture commands include repeatable browser, HTTP and durable-recovery checks. No package publication, production deployment or existing product migration is in scope.
