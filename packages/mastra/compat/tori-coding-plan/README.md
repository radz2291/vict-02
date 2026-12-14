# Recovered Z.AI Coding Plan wrapper

This directory versions the exact wrapper source used by Tori's locked compatibility
package. The draft is based on VICT `810b647b90fcc47b5077184b1d1b88a90964e4a5`.
That tree's normal Mastra build uses Core `1.64.0` and lacks the compatibility
package's native reasoning projection and provider summary modules. The recovered
wrapper is built here with the archived declarations and Core
`1.88.0-alpha.10`. The review keeps the ordinary VICT build, dependency pins,
overlay packer, and runtime exports unchanged.

## Source and package receipt

- `src/zai-coding-plan-reasoning.ts` is the 3,126-byte recovery from the
  [Tori Stage 1 owner-review package](https://github.com/radz2291/VICT-TORI-Agent/blob/9d45598ae1e7cf054ca4f4057315fd646373fbcc/docs/evidence/01/owner-review-thinking.md).
  Its SHA-256 is `bdea303098c03ae8e17059497fc331caa2f9f0f379c623a622e5046169024251`.
  The Stage 1 artifact `victframework-mastra-0.4.0-rc.1-zai-thinking-review.tgz`
  had SHA-256 `54fdba10d454123fd7f54b132534f9103863ddda09e21de58a3baa58ecba3cfe`.
- The same three compiled members are in Tori's
  [locked Stage 4 overlay](https://github.com/radz2291/VICT-TORI-Agent/blob/9d45598ae1e7cf054ca4f4057315fd646373fbcc/vendor/stage04/windows-guarded-store-receipt.json).
  Its Mastra archive SHA-256 is
  `f2a380dde4c6f08431804fa230126dfbdf22f70f1be496a33a644b11386e5dd5`.
  The following member receipts match both artifacts.

| Member under `package/dist/` | SHA-256 |
| --- | --- |
| `zai-coding-plan-reasoning.js` | `e66a62dea303c4618d9f86b2619b0b1ba2bf13aa772ae47032f19aa76135fbf9` |
| `zai-coding-plan-reasoning.js.map` | `6b2c60ee7a147923a688c5b615bd5bcc2f13635084a3dadf22c7cb2136d744cb` |
| `zai-coding-plan-reasoning.d.ts` | `adb3ff19d8bb67628f53cae15ee580d63eef1009fb0ac19e207d954ab745c79e` |

Use Python 3.12 and Node 24.22.3. Prepare a disposable Tori checkout at
[`9d45598`](https://github.com/radz2291/VICT-TORI-Agent/commit/9d45598ae1e7cf054ca4f4057315fd646373fbcc)
with `npm ci`. The serving code at
[`f693390`](https://github.com/radz2291/VICT-TORI-Agent/commit/f69339077cd4fdbff1ff04dae4ffcbc8f3ec61c8)
has the same relevant lock and packages. From the VICT worktree, with the TypeScript
archive and that consumer path in `$toriCheckout`, run:

```powershell
npm pack typescript@6.0.3 --pack-destination $env:TEMP
python packages/mastra/compat/tori-coding-plan/verify.py $toriCheckout (Join-Path $env:TEMP "typescript-6.0.3.tgz")
```

The verifier checks archive integrity, reads the three supporting declarations from
the Stage 4 archive, rebuilds the tracked wrapper with strict TypeScript settings,
and compares the emitted JS, source map, and declaration byte for byte. It then
runs offline stream fixtures through the rebuilt wrapper and the archived public
projection using the pinned Mastra catalog. Package writes are confined to a
temporary directory. An explicit executable path can be passed with `--node`.

The fixtures cover eligible-but-unused effect tools, a tool call after visible
text, SDK skill tools without effect tools, the rejection of a public display
producer before SDK invocation in those three cases, the tool-free display
control, and an out-of-scope model. Separately, the installed Tori
[intercepted wire proof](https://github.com/radz2291/VICT-TORI-Agent/blob/9d45598ae1e7cf054ca4f4057315fd646373fbcc/test/host/coding-plan-thinking-wire.proof.mjs)
passed with Node 24.22.3 and the same lock. The real Mastra tool loop sent the
same-turn reasoning with the tool result and the separate tool-free case emitted
two display deltas. These checks use fictional inputs and zero live requests.

## Tool-enabled display qualification

The exact [Flash model guide](https://docs.z.ai/guides/vlm/glm-5.3-flash#how-to-use)
recommends `stream: true` and `tool_stream: true` and links directly to
[Tool Streaming Output](https://docs.z.ai/guides/capabilities/stream-tool). That
guide describes real-time user feedback and its standard Z.AI SDK example prints
`reasoning_content` during a tool call with GLM-5.4. The example uses the
standard API and a different model. Z.AI's [Thinking Mode](https://docs.z.ai/guides/capabilities/thinking-mode#interleaved-thinking)
documents `reasoning_content` as continuity data to return with tool results.
The [official SDK](https://pypi.org/project/zai-sdk/0.2.3/) types that field
alongside reply content and tool calls without a separate display summary.

Z.AI's [OpenClaw setup](https://docs.z.ai/devpack/tool/openclaw#step-1-installing-and-configuring-openclaw)
lists Flash on Coding Plan Global. The client's
[provider guide](https://docs.openclaw.ai/providers/zai#endpoints) places
that choice on the exact Chat Completions endpoint and enables tool streaming by
default. Its [opt-in reasoning visibility](https://docs.openclaw.ai/tools/thinking#reasoning-visibility-reasoning)
shows a client-side display policy with its own treatment of internal context.
That establishes a supported-client precedent. The public documents reviewed
provide no provider-defined display-safe field or approved subset of the native
continuation for this exact model and route. Z.AI's [Codex guide](https://docs.z.ai/devpack/tool/codex#1-create-the-model-catalog-file)
documents a reasoning-summary capability for GLM-5.4 on the separate Responses
endpoint.

Keep the installed `zai-coding-plan-glm53flash-native-v2-chat-only@1` boundary
until both of these conditions are met:

1. Obtain an authoritative provider contract identifying a user-display-safe
   event or subset for `glm-5.3-flash` on the global Coding Plan OpenAI Chat
   Completions route `https://api.z.ai/api/coding/paas/v4/chat/completions`
   with tool definitions present, including before and after a tool result.
   The contract must distinguish the display data from private continuation and
   raw provider metadata. Pin the model, route, protocol, adapter and contract
   revision.
2. Qualify that contract end to end on an eligible development route. Use a
   turn-scoped opt-in and compare tool-free, unused advertised effect tools,
   skills-only SDK definitions and an actual tool call. Verify the exact
   display source, unchanged native tool requests and same-turn continuation,
   denied effects and approvals, cancellation and failure, and isolation of
   diagnostics from later prompts, ordinary conversation storage and traces.

The default native SDK path with tools still passes through unchanged. The
public display producer still fails closed whenever SDK tools are present.
Consequently this source review requires no change to Foundry's authoring
instructions.
