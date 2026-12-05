# CF02 Stage 1: host-owned binding contract proposal

Status: concrete proposal for independent design review; not an implementation or rollout approval. Existing ApplicationRelease and computeReleaseVersion remain unchanged. Host-owned attestations say which measured host was mounted, not what its hidden code does.

## Boundary

The loader/launcher, application compiler, renderer/registry binder, active-slot publisher, and activation catalogue each attest their own facts. The same active pointer is used to serve normal requests and for structural inspection. A trusted local loader mounts the executable bytes from an isolated install closure whose contents it measured. The install root is immutable to the mounted runtime, including its assets and pinned implementation dependencies. A digest supplied by app code, a build commit, a path string, a status endpoint, or a prior release note is not authority. If a loader cannot guarantee the mount and measurement refer to the same immutable artifact closure, the result is unavailable rather than current. This is a local single-process active slot; cloud aliases and distributed deployments need their own authoritative generation source.

The loader returns an opaque, unforgeable handle scoped to its own authority. Internal identity resolution maps the exact mounted host object (not a value-equal clone) to the verified implementation and asset digests. The resolver is read-only. Only the publisher has the mutation handle; the inspector has no loader, factory, mount, handler, install, publication or data-read capability. Dynamic turn selections are not a release default.

## Internal facts and canonical identity

1. Canonical-release branch: the existing validated ApplicationRelease, actual mounted binding, and existing releaseVersion calculation. No fallback into host-owned when canonical verification fails.
2. Host-owned branch: explicit opt-in at bootstrap. Require the compiled plan and structural digest; an actual renderer identity and registry identity obtained from the mounted objects; loader-resolved implementation digest and asset-closure digest for that same handle. The host-owned operation/data boundary is opaque. Never reinterpret it as a conforming VICT data adapter.
3. Host-owned receipt uses schema vict.host-binding-receipt@1. Hash a closed, ordered encoding of app ID, app version, compiler structural digest, exact renderer and registry identities, and the two loader-issued digests. Prefix the derived release reference with hb1_ to separate it from v1_ canonical releases. It cannot be cast to ApplicationRelease or accepted by its validator.
4. The active slot publishes atomically only after binder verification; it owns deploymentRef, alias and non-reused generation using the existing single-process namespace plus monotone counter. The observation references the derived binding identity and structural digest; A→B→A still changes generation. Relative asset names, native file paths, prompts, configuration, private IDs and application records are excluded from the exported receipt.

## Existing description wire mapping

For verified host-owned installations use snapshot.releaseVersion=hb1_… and add one sourceKind=host fragment carrying the same binding reference and its evidence digest. Existing readers compare binding provenance separately from observed structural differences. Mark host-owned operations, data execution and per-turn continuations opaque unless individually backed by existing structural declarations. This is installation evidence only, not observed execution. Use the same producer and both readers for canonical and host-owned branches.

## Minimal isolated proof

- Demonstrate a real serving request taking its host from the publisher pointer and reaching the mounted host entry. No parallel inspection-only host. Keep compile declarations reusable, and use no Quellight-specific graph converter.
- An A receipt cannot certify B even when app ID, stable structural keys and UI are equal. A new implementation or assets changes host provenance without inventing changed covered facts. A missing or changed asset, registry mismatch, untrusted loader handle, expired alias or A→B→A makes inspection fail closed.
- Show zero handler, loader, store-record or publisher calls during inspection. Baseline serving probes are separate from inspection probes. Repeat with a protected isolated Quellight installation, two trusted observations and both readers. There is no live rollout in Stage 1.
