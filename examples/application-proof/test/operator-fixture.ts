import { randomUUID } from 'node:crypto';
import {
  createLocalDescriptionSlot,
  type ApplicationPlan,
} from '@victframework/application';
import {
  commitDraftEdit,
  createDraftAuthoring,
  type DraftAuthoringJournal,
  type DraftEditReceipt,
  type DraftOperation,
} from '@victframework/control/draft-authoring';
import { defineApplication } from '@victframework/sdk';
import type { ApplicationDefinition } from '@victframework/sdk';
import type { ServerActorContext } from '@victframework/server';
import { compileProofPlan, proofApplication } from '$lib/application/definition';
import { createProofServer } from '$lib/application/server';

const appId = proofApplication.id;
const screenId = 's.home';
const surfaceId = 'sa.summarize';
const regionId = 'main';
const graphId = 'g.proof.summarize';
// Exact known fixture registration; all authority still comes from installed evidence.
export const summarizeKey = JSON.stringify([appId, 'node', screenId, surfaceId]);
const regionKey = JSON.stringify([appId, 'node', screenId, 'region:' + regionId]);

type FailureCode =
  | 'VICT_DRAFT_DENIED'
  | 'VICT_DRAFT_INVALID'
  | 'VICT_DRAFT_STALE'
  | 'VICT_DRAFT_UNAVAILABLE'
  | 'VICT_DRAFT_NOT_FOUND'
  | 'VICT_DRAFT_CANCELLED';
const failure = (code: FailureCode) => ({ ok: false as const, code });
const success = <T>(data: T) => ({ ok: true as const, data });

function region(definition: ApplicationDefinition) {
  const screens = definition.screens.filter((entry) => entry.id === screenId);
  if (screens.length !== 1) return undefined;
  const regions = screens[0]?.layout?.filter(({ name }) => name === regionId);
  return regions?.length === 1 ? regions[0] : undefined;
}

function move(definition: ApplicationDefinition, toIndex: number) {
  const original = region(definition);
  const surfaces = [...(original?.surfaces ?? [])];
  const indices = surfaces.flatMap(({ id }, i) => (id === surfaceId ? [i] : []));
  const fromIndex = indices[0];
  if (
    indices.length !== 1 ||
    fromIndex === undefined ||
    !Number.isSafeInteger(toIndex) ||
    toIndex < 0 ||
    toIndex >= surfaces.length ||
    toIndex === fromIndex
  ) return undefined;
  const surface = surfaces[fromIndex]!;
  surfaces.splice(fromIndex, 1);
  surfaces.splice(toIndex, 0, surface);
  const next = defineApplication({
    ...definition,
    screens: definition.screens.map((screen) =>
      screen.id !== screenId ? screen : {
        ...screen,
        layout: screen.layout?.map((item) =>
          item.name === regionId ? { ...item, surfaces } : item
        ),
      },
    ),
  });
  return { fromIndex, toIndex, definition: next, plan: compileProofPlan(next) };
}

type Move = NonNullable<ReturnType<typeof move>>;
type Selection = Readonly<{
  generation: string;
  deploymentRef: string;
  releaseVersion: string;
  selectionRevision: number;
  definition: ApplicationDefinition;
}>;
type Proposal = Readonly<{
  move: Move;
  selection: Selection;
  actorId: string;
  turnId: string;
  operationId: string;
  draftId: string;
  occurrenceId: string;
  revision: number;
  edit: string;
}>;
type Draft = Readonly<{
  id: string;
  occurrence: string;
  revision: number;
  definition: ApplicationDefinition;
  receipts: ReadonlyMap<string, DraftEditReceipt>;
}>;

const operationKey = (operation: DraftOperation) =>
  JSON.stringify([operation.actorId, operation.turnId, operation.operationId]);

/**
 * This fixture only registers one draft occurrence. Its private installer and
 * journal are test authorities; nothing is exposed on the normal proof app.
 * The in-memory journal serializes the declaration and receipt in one section.
 * It does not claim durable draft restart support or editing of arbitrary apps.
 */
export function createProofDraftOperator(options: {
  authorize: (actorId: string) => boolean;
  beforeCommit?: () => Promise<void>;
}) {
  const slot = createLocalDescriptionSlot<ApplicationPlan>({
    appId, alias: 'cf02-operator-fixture', graphIds: [graphId],
  });
  let selection: Selection | undefined;
  let draft: Draft | undefined;
  const proposals = new Map<string, Proposal>();
  const checked = new WeakSet<Proposal>();

  /** Test installer. O3 may call this only for the actual control selection. */
  function install(
    mounted: Awaited<ReturnType<ReturnType<typeof createProofServer>['prepareMount']>>,
    definition: ApplicationDefinition,
    selectionRevision: number,
  ) {
    if (
      !Number.isSafeInteger(selectionRevision) || selectionRevision < 1 ||
      selectionRevision <= (selection?.selectionRevision ?? 0) ||
      mounted.plan.applicationVersion !== compileProofPlan(definition).applicationVersion
    ) throw Error('INVALID_FIXTURE_INSTALLATION');
    const receipt = slot.publish(mounted, selection?.generation ?? null);
    selection = Object.freeze({ ...receipt, deploymentRef: mounted.deploymentRef, selectionRevision, definition });
    draft ??= {
      id: randomUUID(), occurrence: randomUUID(), revision: 1, definition, receipts: new Map(),
    };
    return selection;
  }

  const find = (actor: ServerActorContext, handle: string) => {
    const p = proposals.get(handle);
    return p?.actorId === actor.actorId && options.authorize(actor.actorId) ? p : undefined;
  };

  const currentTarget = (p: Proposal) =>
    selection === p.selection && draft?.id === p.draftId && draft.occurrence === p.occurrenceId
      ? draft
      : undefined;

  const preview = (p: Proposal, proposalHandle: string) => ({
    proposalHandle, draftRevision: p.revision, fromIndex: p.move.fromIndex, toIndex: p.move.toIndex,
    candidateApplicationVersion: p.move.plan.applicationVersion,
  });

  const port = {
    async propose(actor: ServerActorContext, request: { structuralKey: string; position: number }) {
      if (!options.authorize(actor.actorId)) return failure('VICT_DRAFT_DENIED');
      const base = selection;
      const start = draft;
      if (!base || !start) return failure('VICT_DRAFT_UNAVAILABLE');
      const actual = await slot.inspect();
      if (selection !== base || draft !== start) return failure('VICT_DRAFT_STALE');
      if (!actual.ok || actual.artifact.snapshot.freshness !== 'current' ||
          actual.artifact.snapshot.deploymentRef !== base.deploymentRef ||
          actual.artifact.snapshot.releaseVersion !== base.releaseVersion) {
        return failure('VICT_DRAFT_UNAVAILABLE');
      }
      if (!options.authorize(actor.actorId)) return failure('VICT_DRAFT_DENIED');
      if (request.structuralKey !== summarizeKey) return failure('VICT_DRAFT_NOT_FOUND');

      const entities = actual.artifact.entities.filter(({ key }) => key === summarizeKey);
      const parents = actual.artifact.relations.filter(({ kind, to }) => kind === 'contains' && to === summarizeKey);
      const installedGroup = region(base.definition);
      if (
        entities.length !== 1 || parents.length !== 1 || parents[0]?.from !== regionKey ||
        parents[0].order !== installedGroup?.surfaces.findIndex(({ id }) => id === surfaceId) ||
        !start || compileProofPlan(start.definition).applicationVersion !== slot.currentHost()?.applicationVersion
      ) return failure('VICT_DRAFT_INVALID');

      const candidate = move(start.definition, request.position);
      if (!candidate) return failure('VICT_DRAFT_INVALID');
      const handle = randomUUID();
      const turnId = randomUUID();
      const operationId = randomUUID();
      const edit = JSON.stringify([
        'proof-surface-reorder-v1', appId, summarizeKey, base.releaseVersion, base.selectionRevision,
        base.generation, start.id, start.occurrence, start.revision, candidate.fromIndex, candidate.toIndex,
        candidate.plan.applicationVersion,
      ]);
      proposals.set(handle, Object.freeze({
        move: candidate, selection: base, actorId: actor.actorId, turnId, operationId,
        draftId: start.id, occurrenceId: start.occurrence, revision: start.revision, edit,
      }));
      return success(preview(proposals.get(handle)!, handle));
    },
    async check(actor: ServerActorContext, handle: string) {
      const p = find(actor, handle);
      if (!p) return failure('VICT_DRAFT_NOT_FOUND');
      if (currentTarget(p)?.revision !== p.revision) return failure('VICT_DRAFT_STALE');
      // Repeat the declaration's actual compiler against the pinned target.
      const candidate = move(draft!.definition, p.move.toIndex);
      if (!candidate || candidate.plan.applicationVersion !== p.move.plan.applicationVersion) {
        return failure('VICT_DRAFT_INVALID');
      }
      checked.add(p);
      return success(preview(p, handle));
    },
    async apply(actor: ServerActorContext, handle: string, signal: AbortSignal) {
      const p = find(actor, handle);
      if (!p) return failure('VICT_DRAFT_NOT_FOUND');
      if (!checked.has(p)) return failure('VICT_DRAFT_INVALID');
      const resolveDraft: DraftAuthoringJournal['resolveDraft'] = ({ actorId, turnId }) => {
        const d = currentTarget(p);
        return d && actorId === p.actorId && turnId === p.turnId && options.authorize(actorId)
          ? { draftId: d.id, occurrenceId: d.occurrence, revision: d.revision }
          : undefined;
      };
      const readReceipt: DraftAuthoringJournal['readReceipt'] = (key) =>
        draft?.receipts.get(operationKey(key));
      if (!readReceipt(p) && currentTarget(p)?.revision !== p.revision) return failure('VICT_DRAFT_STALE');

      const authoring = createDraftAuthoring({
        resolveDraft,
        readReceipt,
        async commit(proposal, fence) {
          await options.beforeCommit?.();
          // No await between resolve, checked apply and commit of the receipt.
          const start = draft;
          if (!start) return;
          let next = start;
          const journal: DraftAuthoringJournal = {
            resolveDraft, readReceipt,
            apply(edit) {
              if (edit.edit !== p.edit || edit.operationId !== p.operationId) return { status: 'invalid' };
              next = { ...start, definition: p.move.definition, revision: start.revision + 1 };
              return { status: 'applied', revision: next.revision };
            },
            recordReceipt(receipt) {
              const receipts = new Map(start.receipts);
              receipts.set(operationKey(receipt), receipt);
              next = { ...next, receipts };
            },
          };
          commitDraftEdit(proposal, fence, journal);
          draft = next;
        },
      });
      const result = await authoring.apply({ ...p, signal }, {
        draftId: p.draftId, occurrenceId: p.occurrenceId, expectedRevision: p.revision, edit: p.edit,
      });
      if (result.status !== 'confirmed') return failure(
        result.status === 'denied' ? 'VICT_DRAFT_DENIED' : 'VICT_DRAFT_UNAVAILABLE'
      );
      const receipt = result.receipt;
      if (receipt.status === 'stale') return failure('VICT_DRAFT_STALE');
      if (receipt.status === 'denied') return failure('VICT_DRAFT_DENIED');
      if (receipt.status === 'cancelled') return failure('VICT_DRAFT_CANCELLED');
      if (receipt.status !== 'applied' || typeof receipt.revision !== 'number') return failure('VICT_DRAFT_INVALID');
      return success({ status: 'applied' as const, draftRevision: receipt.revision, editDigest: receipt.editDigest });
    },
  };

  /** Exact checked draft candidate for the separate governed release proof. */
  function readAppliedDraft(handle: string) {
    const p = proposals.get(handle);
    if (!p || !draft || currentTarget(p) !== draft) return undefined;
    const receipt = draft.receipts.get(operationKey(p));
    return receipt?.status === 'applied' && receipt.revision === draft.revision
      ? { base: p.selection, candidate: p.move, receipt }
      : undefined;
  }
  /** Only test authority: model a manual revision or a new draft occurrence. */
  function supersede(mode: 'revision' | 'occurrence') {
    if (!draft) throw Error('DRAFT_NOT_OPEN');
    draft = mode === 'revision'
      ? { ...draft, revision: draft.revision + 1 }
      : { ...draft, occurrence: randomUUID(), revision: draft.revision + 1 };
  }
  return { port, install, inspect: slot.inspect, serve: slot.currentHost, readAppliedDraft, supersede };
}
