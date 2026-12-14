# ChatGPT plan compatibility overlay

The Stage 4 compatibility build uses the public Sign in with ChatGPT Responses
endpoint and the existing Mastra model gateway. The normal VICT source tree
exports the provider capability resolver from `packages/mastra/src`. The
compatibility recipe compiles that same source into Tori's existing guarded
Windows archive, alongside the narrowly scoped ChatGPT plan adapter change.

## Contract

The resolver reports chat, native tools and Thinking independently for an
exact installed route, provider and model. An unrecognized route, alternate
endpoint or missing qualification cannot inherit support. Connection state
stays explicit. Even a supported capability requires an enabled, properly
scoped connection, valid provider authorization, current agent assignment and
VICT effect approval. The host reads evidence from the installed adapter and
uses the resolver for both admission and presentation. The same immutable Plan
adapter options configure the model and describe its tool and summary support.
The host must bind the exact approved display source for an advertised Thinking
format. The router descriptor checks the pinned provider endpoint and model
against the installed Mastra registry. With its exact display source bound,
Coding Plan GLM Flash supports app-opted-in Thinking before and after tools.
See the [Coding Plan adapter and tests](../tori-coding-plan/README.md).

The open-source SIWC contract supports namespaced functions via public
Responses. The pinned Mastra Core `1.88.0-alpha.10` gateway already includes
OpenAI AI SDK `4.0.106`, which serializes function namespaces and stateless
function responses. The compatibility change reuses that gateway and the
existing summary projection. The opt-in accepts local function tools only
after the exact model admission. A caller allocates a new model instance per
admitted turn. The model validates provider identity and namespace before
emitting a completed call. Opaque encrypted reasoning stays inside the
instance and leaves only on a matching continuation to the same model.
[SIWC inference](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference) ·
[SIWC limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)

## Optional function inputs

The installed Mastra OpenAI compatibility pass can project originally optional
properties as required on the wire with a null branch and an `x-optional`
marker. The installed tool capture shows this projection even when the
Responses function itself has `strict: false`. The Plan adapter interprets
that exact marker and null branch before it delivers arguments to the scoped
tool. It preserves the original provider arguments for the same-turn
continuation. Required values, unknown fields and non-null values still
reach the unchanged contract validator. Unsupported schema shapes are outside
this decoding path. This affects transport compatibility and requires no
change to Foundry authoring or tool declarations.
[OpenAI function calling](https://developers.openai.com/api/docs/guides/function-calling#strict-mode)

## Reproduce

Use Node 24.22.3, Python 3.12, the pinned TypeScript 6.0.3 npm archive and a
clean installed Tori consumer of the guarded Windows archive at `9d45598`.
From VICT, run `node --disable-warning=ExperimentalWarning --test
packages/mastra/compat/tori-chatgpt-plan/capability.test.mts`. Then invoke
`pack.py` with the exact guarded Windows archive, the isolated consumer's
`node_modules`, the compiler archive and an output path. The receipt records
the exact source commit and archive integrity. The baseline source recovered
from local Foundation `17312d0384ee05de97fa618b1791915b62ca2a3c` reproduced
the original JS, map and declaration before the edit.

Use the matching Tori draft to exercise the compiled owner-mode app, native
governance, controlled provider stream, Preview and disposable save/reopen.
The provider capability tests make no network requests. The exact account
grant and live run remain separate from controlled evidence.
