# Completion and cancellation policy

The additive `vict.agent-turn-policy@2` declaration is explicit canonical data:

```json
{"schema":"vict.agent-turn-policy@2","mode":"until-completion-or-cancel"}
```

It opts into the pinned Mastra loop's public `stopWhen` control without a VICT
step/tool count ceiling. The adapter supplies `stopWhen: () => false` and the
governed abort signal. Omitting `maxSteps` alone would restore Mastra's five-step
default, so omission alone is not this policy. No large-number or numeric
infinity stand-in is serialized. Normal model completion, actual provider
failures and owner cancellation still end execution. Tool contracts, actor and
effect authority, approvals, identity and durable settlement remain enforced.

The original finite policy retains its exact shape, bounds and canonical
manifest. Its `maxSteps`, `maxToolCalls` and `onLimit: fail-closed` still mean the
same thing; mixed or unknown policy shapes refuse. The enclosing profile schema
and identity algorithm remain unchanged. New policy bytes participate in the
profile identity. Older compilers reject the new nested policy rather than
silently reading it as an old finite policy.

Adapter revision 5 introduced this policy. Revision 6 adds cancellation-aware
awaited delivery and the companion passive-presentation admission amendment. A
profile bound to an earlier adapter revision must be explicitly rebound to
revision 6, producing a new profile version, before using this adapter; the exact compatibility gate
continues to reject mismatches. Provider packages and model configuration are
unchanged. Optional generation token settings remain available to authors; the
Studio consumer no longer supplies an invented token count. Provider-reported
length termination remains a truthful failure and never executes partial JSON.

Event sinks may return a promise. The adapter and stream hub await delivery;
Studio uses the standard Web Streams writer and the provider seam pulls one
part per downstream demand. There is no aggregate Studio stream quota or eager
detached queue of writes. Synchronous hub subscribers retain their existing
`false`/`pull()` behavior. Subscriber abort or unsubscribe wakes a blocked transport
sink without awaiting its handler. The hub still awaits durable append, and the
turn executor drains publication before settlement; a publication failure is
reported even when cancellation was requested. The native HTTP transform is
errored on run abort so an in-flight write also releases without reader closure. Callback return values never grant execution authority.

Studio selects the new policy and removes its duplicate source, prompt, history,
request and runtime duration quotas. Its source-cursor, draft, session/CSRF and
acknowledgement fences still apply. An acknowledgement waits for the actual
browser receipt or cancellation; an arbitrary elapsed time cannot manufacture a
commit or rejection. Explicit test-only deadline injection remains available to
test cancellation without waiting for production wall time. The adapter-node
launcher uses its documented `BODY_SIZE_LIMIT=Infinity` disabling configuration;
this is the upstream HTTP adapter's supported mode, not an agent count policy.

## Interrupted public text

An explicit provider output limit and a lost provider stream are failures, not
successful answers or user Stops. After a producer-side error or missing
terminal, VICT can recover already delivered public text from an output-only
turn. Recovery requires the original native user row in the same actor-scoped
thread and no native response rows for the current turn. The adapter writes one
deterministic assistant row to the existing Mastra memory store and verifies its
content and closed completion marker before emitting the failure receipt
`VICT_AGENT_PROVIDER_STREAM_DROPPED`. This does not retry the provider, create a
second transcript, expose provider errors, or persist reasoning.

A user Stop never creates this recovery row or its marker. Mastra's own native
Stop settlement and writes are unchanged. Mixed tool/response histories are
outside this recovery path: the adapter will not append, duplicate or merge tool
calls, tool results, or previously committed assistant parts. An interrupted
turn without a durable recovery witness retains its generic failure status.
