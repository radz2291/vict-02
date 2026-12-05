import { randomUUID } from 'node:crypto';
import {
  compileApplicationRelease,
  type CaptureDescriptionResult,
  type LocalMountedApplication,
} from '@victframework/application';
import {
  commitDraftEdit,
  createDraftAuthoring,
  type DraftAuthoringJournal,
  type DraftEditReceipt,
  type DraftTurn,
} from '@victframework/control/draft-authoring';
import type {
  DraftOperatorApplied,
  DraftOperatorBindingPreview,
  DraftOperatorOutcome,
  ServerActorContext,
} from '@victframework/server';
import {
  HEALER_GRAPH_ID,
  HEALER_OBSERVE_CAPABILITY,
  isScopedHealerRepair,
  type HealerMountedHost,
} from './cf02-healer-runtime.ts';

const FROM = '1-unavailable';
const TO = '1-offline-fixture';

type Mount<I, O> = LocalMountedApplication<HealerMountedHost<I, O>>;

interface Installation<I, O> {
  readonly generation: string;
  readonly releaseVersion: string;
  readonly selectionRevision: number;
  readonly host: HealerMountedHost<I, O>;
}

type Verb = 'bind' | 'check' | 'apply' | 'read-candidate';

interface Proposal<I, O> {
  readonly actorId: string;
  readonly handle: string;
  readonly turnId: string;
  readonly operationId: string;
  readonly revision: number;
  readonly base: Installation<I, O>;
  readonly candidate: Mount<I, O>;
  readonly edit: string;
}

export type HealerJournaledCandidate<I, O> = Readonly<{
  candidate: Mount<I, O>;
  base: Installation<I, O>;
  editDigest: string;
  draftRevision: number;
}>;

const denied = { ok: false, code: 'VICT_DRAFT_DENIED' } as const;
const invalid = { ok: false, code: 'VICT_DRAFT_INVALID' } as const;
const stale = { ok: false, code: 'VICT_DRAFT_STALE' } as const;
const notFound = { ok: false, code: 'VICT_DRAFT_NOT_FOUND' } as const;
const unavailable = { ok: false, code: 'VICT_DRAFT_UNAVAILABLE' } as const;
const cancelled = { ok: false, code: 'VICT_DRAFT_CANCELLED' } as const;

/**
 * Disposable, process-local journal for exactly one observer-binding transition.
 * The active slot and release occurrence are trusted inputs from the loopback
 * owner. This fixture never selects a release and never calls the worker.
 */
export function createHealerBindingOperator<I, O>(options: {
  appId: string;
  currentInstallation(): Installation<I, O> | undefined;
  inspect(): Promise<CaptureDescriptionResult>;
  prepareCandidate(binding: 'offline-fixture'): Promise<Mount<I, O>>;
  authorize(actor: ServerActorContext, verb: Verb): boolean;
}) {
  const key = JSON.stringify([
    options.appId,
    'capability',
    'graph:' + HEALER_GRAPH_ID,
    HEALER_OBSERVE_CAPABILITY,
  ]);
  const graphKey = JSON.stringify([options.appId, 'workflow', 'app', HEALER_GRAPH_ID]);
  const draftId = randomUUID();
  const occurrenceId = randomUUID();
  const proposals = new Map<string, Proposal<I, O>>();
  // A successful check attests this exact immutable proposal, not merely a
  // target, actor or handle with a replaceable payload.
  const checked = new WeakSet<Proposal<I, O>>();
  const receipts = new Map<string, DraftEditReceipt>();
  let revision = 0;
  let journaled: { proposal: Proposal<I, O>; result: HealerJournaledCandidate<I, O> } | undefined;

  function current(): Installation<I, O> | undefined {
    const observed = options.currentInstallation();
    return observed &&
      observed.host.plan.applicationId === options.appId &&
      observed.host.release.releaseVersion === observed.releaseVersion &&
      typeof observed.generation === 'string' &&
      observed.generation.length > 0 &&
      Number.isSafeInteger(observed.selectionRevision) &&
      observed.selectionRevision > 0
      ? observed
      : undefined;
  }

  function sameBase(base: Installation<I, O>) {
    const latest = current();
    return (
      latest !== undefined &&
      latest.host === base.host &&
      latest.releaseVersion === base.releaseVersion &&
      latest.generation === base.generation &&
      latest.selectionRevision === base.selectionRevision
    );
  }

  function authorized(actor: ServerActorContext, verb: Verb) {
    const scope =
      verb === 'apply' || verb === 'read-candidate' ? 'changeset.revise' : 'changeset.propose';
    return actor.scopes.includes(scope) && options.authorize(actor, verb);
  }

  function preview(p: Proposal<I, O>): DraftOperatorOutcome<DraftOperatorBindingPreview> {
    return {
      ok: true,
      data: {
        kind: 'binding',
        proposalHandle: p.handle,
        draftRevision: p.revision,
        fromBindingRevision: FROM,
        toBindingRevision: TO,
        candidateApplicationVersion: p.candidate.host.plan.applicationVersion,
        candidateReleaseVersion: p.candidate.host.release.releaseVersion,
      },
    };
  }

  async function bind(
    actor: ServerActorContext,
    request: { readonly structuralKey: string; readonly bindingRevision: string },
  ): Promise<DraftOperatorOutcome<DraftOperatorBindingPreview>> {
    if (!authorized(actor, 'bind')) return denied;
    if (request.structuralKey !== key || request.bindingRevision !== TO) return invalid;
    if (journaled !== undefined) return stale;
    // Bound prepared mount retention. No eviction of still-live proposal handles.
    if (proposals.size >= 8) return unavailable;
    const observed = current();
    if (!observed) return unavailable;
    const base = Object.freeze({ ...observed });
    const expectedRevision = revision;

    const inspection = await options.inspect();
    if (!inspection.ok) return unavailable;
    const artifact = inspection.artifact;
    const target = artifact.entities.filter((entity) => entity.key === key);
    const selections = artifact.snapshot.selections.filter(
      (selection) => selection.graphKey === graphKey,
    );
    if (
      artifact.appId !== options.appId ||
      artifact.snapshot.origin !== 'installed' ||
      artifact.snapshot.freshness !== 'current' ||
      artifact.snapshot.releaseVersion !== base.releaseVersion ||
      artifact.snapshot.appVersion !== base.host.plan.applicationVersion ||
      selections.length !== 1 ||
      selections[0]?.state !== 'selected' ||
      selections[0].activationVersion !== base.host.activationVersion ||
      target.length !== 1 ||
      target[0]?.kind !== 'capability' ||
      target[0].localId !== HEALER_OBSERVE_CAPABILITY ||
      target[0].revision !== FROM
    )
      return stale;

    const candidate = await options.prepareCandidate('offline-fixture');
    if (!authorized(actor, 'bind')) return denied;
    if (!sameBase(base) || expectedRevision !== revision || journaled !== undefined) return stale;
    if (proposals.size >= 8) return unavailable;
    if (
      !isScopedHealerRepair(base.host, candidate) ||
      candidate.plan !== candidate.host.plan ||
      candidate.plan.applicationId !== options.appId ||
      candidate.plan.applicationVersion !== base.host.plan.applicationVersion ||
      candidate.host.activationVersion === base.host.activationVersion ||
      candidate.host.release.releaseVersion === base.releaseVersion
    )
      return invalid;
    const compiled = compileApplicationRelease(
      candidate.releaseManifest,
      candidate.plan,
      candidate.bindings,
    );
    if (
      !compiled.ok ||
      compiled.release.releaseVersion !== candidate.host.release.releaseVersion ||
      candidate.releaseManifest.activation.kind !== 'reference' ||
      candidate.releaseManifest.activation.activationVersion !== candidate.host.activationVersion
    )
      return invalid;
    const signal = new AbortController().signal;
    const selected = await candidate.runtime.readSelection(
      HEALER_GRAPH_ID,
      'cf02-healer-private',
      signal,
    );
    const activation = await candidate.runtime.readActivationIdentity(
      candidate.host.activationVersion,
      'cf02-healer-private',
      signal,
    );
    if (!authorized(actor, 'bind')) return denied;
    if (!sameBase(base) || expectedRevision !== revision || journaled !== undefined) return stale;
    if (proposals.size >= 8) return unavailable;
    if (
      selected.state !== 'selected' ||
      selected.activationVersion !== candidate.host.activationVersion ||
      activation?.graphId !== HEALER_GRAPH_ID ||
      activation.activationVersion !== candidate.host.activationVersion ||
      activation.structure?.bindings.filter((binding) => binding.id === HEALER_OBSERVE_CAPABILITY)
        .length !== 1 ||
      !activation.structure.bindings.some(
        (binding) => binding.id === HEALER_OBSERVE_CAPABILITY && binding.revision === TO,
      )
    ) {
      return invalid;
    }
    const p: Proposal<I, O> = Object.freeze({
      actorId: actor.actorId,
      handle: randomUUID(),
      turnId: randomUUID(),
      operationId: randomUUID(),
      revision: expectedRevision,
      base,
      candidate,
      edit: JSON.stringify({
        schema: 'vict.cf02-fixture.binding-edit@1',
        appId: options.appId,
        key,
        generation: base.generation,
        releaseVersion: base.releaseVersion,
        selectionRevision: base.selectionRevision,
        draftId,
        occurrenceId,
        revision: expectedRevision,
        from: FROM,
        to: TO,
        candidateActivationVersion: candidate.host.activationVersion,
        candidateReleaseVersion: candidate.host.release.releaseVersion,
      }),
    });
    proposals.set(p.handle, p);
    return preview(p);
  }

  async function check(
    actor: ServerActorContext,
    handle: string,
  ): Promise<DraftOperatorOutcome<DraftOperatorBindingPreview>> {
    if (!authorized(actor, 'check')) return denied;
    const p = proposals.get(handle);
    if (!p || p.actorId !== actor.actorId) return notFound;
    if (!sameBase(p.base) || p.revision !== revision) return stale;
    checked.add(p);
    return preview(p);
  }

  async function apply(
    actor: ServerActorContext,
    handle: string,
    signal: AbortSignal,
  ): Promise<DraftOperatorOutcome<DraftOperatorApplied>> {
    if (!authorized(actor, 'apply')) return denied;
    const p = proposals.get(handle);
    if (!p || p.actorId !== actor.actorId) return notFound;
    const prior = receipts.get(p.operationId);
    if (!prior && (!sameBase(p.base) || p.revision !== revision)) return stale;
    if (!checked.has(p)) return invalid;

    function resolveDraft(turn: DraftTurn) {
      return turn.actorId === p!.actorId &&
        turn.turnId === p!.turnId &&
        authorized(actor, 'apply') &&
        checked.has(p!) &&
        sameBase(p!.base)
        ? { draftId, occurrenceId, revision }
        : undefined;
    }
    const readReceipt = (operation: { actorId: string; turnId: string; operationId: string }) =>
      operation.actorId === p.actorId &&
      operation.turnId === p.turnId &&
      operation.operationId === p.operationId
        ? receipts.get(p.operationId)
        : undefined;

    // No await in the journal. Publication/release selection is not part of this
    // effect; the revision, occurrence checks and retained receipt are atomic.
    const journal: DraftAuthoringJournal = {
      resolveDraft,
      readReceipt,
      apply(edit) {
        if (
          !checked.has(p) ||
          edit.edit !== p.edit ||
          edit.operationId !== p.operationId ||
          revision !== p.revision ||
          journaled !== undefined
        )
          return { status: 'invalid' };
        return { status: 'applied', revision: revision + 1 };
      },
      recordReceipt(receipt) {
        if (receipt.status === 'applied') {
          const result = Object.freeze({
            base: p.base,
            candidate: p.candidate,
            editDigest: receipt.editDigest,
            draftRevision: revision + 1,
          });
          receipts.set(receipt.operationId, receipt);
          journaled = { proposal: p, result };
          revision = result.draftRevision;
        } else {
          receipts.set(receipt.operationId, receipt);
        }
      },
    };
    const authoring = createDraftAuthoring({
      resolveDraft,
      readReceipt,
      commit(edit, stopped) {
        commitDraftEdit(edit, stopped, journal);
      },
    });
    const applied = await authoring.apply(
      {
        actorId: p.actorId,
        turnId: p.turnId,
        operationId: p.operationId,
        signal,
      },
      { draftId, occurrenceId, expectedRevision: p.revision, edit: p.edit },
    );
    if (applied.status !== 'confirmed') {
      if (!sameBase(p.base) || revision !== p.revision) return stale;
      return applied.status === 'denied' ? denied : unavailable;
    }
    const { receipt } = applied;
    if (receipt.status === 'applied' && typeof receipt.revision === 'number') {
      return {
        ok: true,
        data: {
          status: 'applied',
          draftRevision: receipt.revision,
          editDigest: receipt.editDigest,
        },
      };
    }
    if (receipt.status === 'cancelled') return cancelled;
    if (receipt.status === 'denied') return !sameBase(p.base) ? stale : denied;
    return receipt.status === 'stale' ? stale : invalid;
  }

  function readAppliedCandidate(
    actor: ServerActorContext,
    editDigest: string,
  ): HealerJournaledCandidate<I, O> | undefined {
    return authorized(actor, 'read-candidate') &&
      journaled?.proposal.actorId === actor.actorId &&
      journaled.result.editDigest === editDigest &&
      sameBase(journaled.proposal.base)
      ? journaled.result
      : undefined;
  }

  return Object.freeze({ bind, check, apply, readAppliedCandidate });
}
