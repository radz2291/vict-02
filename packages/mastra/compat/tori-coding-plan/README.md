# Z.AI Thinking alongside tools

The VICT application decides whether to bind a Thinking display source for
a turn. The presence of SDK tools does not block that source. This includes
eligible unused tools, native skill functions, and the continuation after a
tool executes. Support still comes from the installed adapter for the exact
provider, endpoint and model.

The owner approved display of normalized GLM Thinking with tools on
14 December 2026. The existing Z.AI Coding Plan `glm-5.3-flash` adapter now
supplies that display when an app opts in. It emits the normalized Thinking
events through the existing turn-scoped display source. Mastra receives the
original SDK stream for tool continuation, including the native IDs and
metadata it needs. Raw frames, metadata, and tool inputs/results are outside
the display projection. Each SDK stream has distinct display segment
identities so repeated native IDs across a tool continuation render in order.

When an app supplies no display binding, the tool stream is passed through
directly. The existing tool-free stream behavior is preserved. The separate
standard Z.AI Chat Completions route has no installed Thinking source in this
candidate. Other providers with their own display sources, including
ChatGPT's summary source, use the same independent capability contract.
Alternate routes and provider access remain subject to their own credentials
and transport support.

The previous source recovery and byte-for-byte checks remain available on
[VICT draft PR #8](https://github.com/radz2291/vict-02/pull/8).
The [Windows compatibility packer](../tori-chatgpt-plan/README.md#reproduce)
now compiles this source and the capability descriptor together against the
guarded archive, Mastra Core `1.88.0-alpha.10` and TypeScript `6.0.3`.
No additional consumer dependency or application-specific display path is
required.

## Offline verification

Build the compatibility archive with the packer. Extract it to an isolated
directory and copy `verify-boundary.mjs` alongside the compiled `dist` tree.
Pass the absolute installed consumer `node_modules` path. Use Windows Node
24.22.3 or the same pinned consumer Node on its supported platform.

```powershell
tar -xf $archive -C $scratch
Copy-Item packages/mastra/compat/tori-coding-plan/verify-boundary.mjs $scratch/package
& $node $scratch/package/verify-boundary.mjs $consumerModules
```

The fixture checks exact route matching, opt-out, tool-free display,
unused tools, SDK skills, and distinct ordered segments when consecutive
SDK streams reuse a native ID. A separate case runs the real installed
Mastra agent, one fictional tool call and its intercepted SSE continuation.
It verifies that the provider request carries the exact original Thinking
and tool call, while the display receives both sides of the tool call.
No paid or live requests occur.
