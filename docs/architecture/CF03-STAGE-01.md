# CF03 Stage 01 — Application semantics

**Status:** [independently verified and closed](CF03-STAGE-01-CLOSURE.md) for compile and inspection. [Stage 00 closure](CF03-STAGE-00-CLOSURE.md) and the [Stage 01 handoff](../handoff/CF03-STAGE-01-HANDOFF.md) govern the scope.

## Before and after

On the Stage 00 product baseline, the standard compiler accepts two referenced revisions of a UI document containing a same-ID control. The composite source index reports only the last node location, the wire command can choose the first revision in a module, and the structure projector rejects the result with `SOURCE_CONFLICT`. These are authoring and description bugs, not runtime claims.

The fixture mounts `chat.shared@1` in Inbox and `chat.shared@2` in Outbox. Both have the same local `send` ID. The fixture uses the stock VICT Button descriptor, not a custom replacement. Inbox's Button points across modules to the declared `chat.send` capability action; Outbox's Button points to the distinct local review action. The projection preserves both compiled document occurrences and their separate edges. No provider, workflow activation or runtime dispatch is performed. Legacy single-revision @1 output keeps its existing identity and wire shape.

## Try the proof

From the VICT repository root with the handoff's built dependencies:

```sh
fixture=packages/scaffolder/test/fixtures/cf03-stage-01
node packages/scaffolder/dist/cli.js composite check "$fixture" "$fixture/adapter.mjs"
node packages/scaffolder/dist/cli.js composite check "$fixture" "$fixture/adapter.mjs" --source-evidence
```

Record file/revision and source positions from the opt-in evidence. The module-level `purposes` map names the exact object it describes. Its value is authored text, not an effect claim. Local source evidence binds the plan's application version to the source file digests and portable locations; it is not added to the strict installed-description @1 schema. An editorial move changes file evidence but not executable identity. The fixture compares equivalent typed TS and YAML authoring and changes a real compiled Button label as a semantic negative control.

For the fixture's direct node (not a reused component-definition internal), the compiled graph identifies the exact document entity and revision by the `screen → document → node` relationship. Validate that document's native render-plan source map contains one direct occurrence of that node ID, then match the versioned sidecar key. This uses no labels and does not join ambiguous or reused internals. No installed-source read API or App Map viewer integration is claimed in Stage 01.

A legacy wire request still works when its document ID is unique in the chosen module. When multiple revisions share that ID, the caller must supply `documentRevision`. Refusal precedes writes. See the [Foundry composite guide](../../.agents/skills/vict-app-foundry/references/composite-yaml.md).

## Compatibility challenge and correction

The first independent audit held the candidate because the baseline accepted dot-prefixed module paths and the first draft rejected them. The corrected implementation normalizes safe relative spellings (including Windows-style separators) for evidence and tool lookup without rewriting manifest spelling. It preserves a single legacy alias to an in-project source, rejects duplicate or escaped targets, and keeps the existing no-link restrictions on the manifest and declarations directory for module creation. Windows-style strings are tested on Linux; native Windows qualification is not claimed.
