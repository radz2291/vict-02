import { createInMemoryStores, createRuntime, type VictStores } from '@victframework/runtime';
import { defineCapability, defineContract, defineGraph } from '@victframework/sdk';
import type {
  ReviewApprovalInput,
  ReviewApprovalOutcome,
  ReviewApprovalResult,
  ReviewApprovalState,
  ReviewCutStatus,
  ReviewDeskStore,
} from './storage.js';

export const DESK_APPROVAL_GRAPH_ID = 'g.review-desk.approval';
export const DESK_APPROVAL_ENTRY_CAPABILITY = 'review-desk.approval.read';
export const DESK_APPROVAL_ENTRY_REVISION = '1';
export type DeskApprovalRevision = 'A' | 'B';
export interface DeskApprovalReceipt extends ReviewApprovalResult {
  readonly message: string;
}
export interface DeskApprovalDispatchResult extends DeskApprovalReceipt {
  readonly runId: string;
  readonly activationVersion: string;
}

interface Observation {
  readonly input: ReviewApprovalInput;
  readonly state: ReviewApprovalState;
}
type Refusal = {
  readonly outcome: Exclude<ReviewApprovalOutcome, 'approved'>;
  readonly cutId: string;
};
type Decision =
  | { readonly route: 'commit'; readonly value: ReviewApprovalInput }
  | { readonly route: 'refuse'; readonly value: Refusal };

const invalid = {
  ok: false as const,
  issues: [{ code: 'invalid_type', path: '(root)', message: 'Invalid review approval payload.' }],
};
const valid = <T>(value: T) => ({ ok: true as const, value });
const record = (input: unknown): Record<string, unknown> | undefined =>
  typeof input === 'object' && input !== null && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : undefined;
const token = (input: unknown): input is string =>
  typeof input === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(input);
const revisionNumber = (input: unknown): input is number =>
  typeof input === 'number' && Number.isSafeInteger(input) && input > 0;
const status = (input: unknown): input is ReviewCutStatus | null =>
  input === null ||
  input === 'draft' ||
  input === 'in_review' ||
  input === 'approved' ||
  input === 'superseded';

export const DESK_APPROVAL_INPUT_CONTRACT = defineContract<ReviewApprovalInput>({
  id: 'review-desk.approval.input',
  revision: '1',
  expected: '{ actorId: string, cutId: string, expectedRevision: positive safe integer }',
  parse(input) {
    const candidate = record(input);
    if (!candidate) return invalid;
    const { actorId, cutId, expectedRevision } = candidate;
    return token(actorId) && token(cutId) && revisionNumber(expectedRevision)
      ? valid({ actorId, cutId, expectedRevision })
      : invalid;
  },
});

/** The trusted host supplies actor identity. Neither admission nor graph input uses a body actor. */
export function parseDeskApprovalInput(trustedActorId: string, body: unknown) {
  try {
    const candidate = record(body);
    if (
      !candidate ||
      !Object.hasOwn(candidate, 'cutId') ||
      !Object.hasOwn(candidate, 'expectedRevision') ||
      Object.hasOwn(candidate, 'actorId')
    )
      return invalid;
    const { cutId, expectedRevision } = candidate;
    const normalized =
      typeof expectedRevision === 'string' && /^[1-9][0-9]{0,15}$/.test(expectedRevision)
        ? Number(expectedRevision)
        : expectedRevision;
    return DESK_APPROVAL_INPUT_CONTRACT.parse({
      actorId: trustedActorId,
      cutId,
      expectedRevision: normalized,
    });
  } catch {
    return invalid;
  }
}

const observationContract = defineContract<Observation>({
  id: 'review-desk.approval.observation',
  revision: '1',
  expected: '{ input: approval input, state: { owner, current, revision, status } }',
  parse(value) {
    const candidate = record(value);
    const input = DESK_APPROVAL_INPUT_CONTRACT.parse(candidate?.input);
    const state = record(candidate?.state);
    if (!input.ok || !state) return invalid;
    const { owner, current, revision, status: currentStatus } = state;
    return typeof owner === 'boolean' &&
      typeof current === 'boolean' &&
      (revision === null || revisionNumber(revision)) &&
      status(currentStatus)
      ? valid({ input: input.value, state: { owner, current, revision, status: currentStatus } })
      : invalid;
  },
});

const refusalContract = defineContract<Refusal>({
  id: 'review-desk.approval.refusal',
  revision: '1',
  expected: '{ outcome: denied|stale|not_in_review, cutId: string }',
  parse(value) {
    const candidate = record(value);
    if (!candidate) return invalid;
    const { outcome, cutId } = candidate;
    return (outcome === 'denied' || outcome === 'stale' || outcome === 'not_in_review') &&
      token(cutId)
      ? valid({ outcome, cutId })
      : invalid;
  },
});

const decisionContract = defineContract<Decision>({
  id: 'review-desk.approval.decision',
  revision: '1',
  expected: '{ route: commit|refuse, value: approval input or refusal }',
  parse(value) {
    const candidate = record(value);
    if (candidate?.route === 'commit') {
      const parsed = DESK_APPROVAL_INPUT_CONTRACT.parse(candidate.value);
      return parsed.ok ? valid({ route: 'commit', value: parsed.value }) : invalid;
    }
    if (candidate?.route === 'refuse') {
      const parsed = refusalContract.parse(candidate.value);
      return parsed.ok ? valid({ route: 'refuse', value: parsed.value }) : invalid;
    }
    return invalid;
  },
});

const resultContract = defineContract<ReviewApprovalResult>({
  id: 'review-desk.approval.result',
  revision: '1',
  expected: '{ outcome: approved|denied|stale|not_in_review, cutId: string }',
  parse(value) {
    const candidate = record(value);
    if (candidate?.outcome === 'approved' && token(candidate.cutId)) {
      return valid({ outcome: 'approved', cutId: candidate.cutId });
    }
    return refusalContract.parse(value);
  },
});

export const DESK_APPROVAL_OUTPUT_CONTRACT = defineContract<DeskApprovalReceipt>({
  id: 'review-desk.approval.receipt',
  revision: '1',
  expected: '{ outcome: approval result, cutId: string, message: string }',
  parse(value) {
    const parsed = resultContract.parse(value);
    const message = record(value)?.message;
    return parsed.ok && typeof message === 'string' && message.length > 0 && message.length <= 200
      ? valid({ ...parsed.value, message })
      : invalid;
  },
});

const decide = defineCapability<Observation, Decision>({
  id: 'review-desk.approval.decide',
  revision: '1',
  effect: 'pure',
  input: observationContract,
  output: decisionContract,
  invoke({ input, state }) {
    if (!state.owner) return { route: 'refuse', value: { outcome: 'denied', cutId: input.cutId } };
    if (!state.current || state.revision !== input.expectedRevision) {
      return { route: 'refuse', value: { outcome: 'stale', cutId: input.cutId } };
    }
    if (state.status !== 'in_review') {
      return { route: 'refuse', value: { outcome: 'not_in_review', cutId: input.cutId } };
    }
    return { route: 'commit', value: input };
  },
});

const refuse = defineCapability<Refusal, ReviewApprovalResult>({
  id: 'review-desk.approval.refuse',
  revision: '1',
  effect: 'pure',
  input: refusalContract,
  output: resultContract,
  invoke(input) {
    return input;
  },
});

const receiptMessages: Readonly<Record<Exclude<ReviewApprovalOutcome, 'approved'>, string>> =
  Object.freeze({
    denied: 'Only the project owner can approve this cut.',
    stale: 'The cut has changed. Refresh the review board before approving.',
    not_in_review: 'This cut is not in review.',
  });

function receipt(id: string, successMessage: string) {
  return defineCapability<ReviewApprovalResult, DeskApprovalReceipt>({
    id,
    revision: '1',
    effect: 'pure',
    input: resultContract,
    output: DESK_APPROVAL_OUTPUT_CONTRACT,
    invoke(result) {
      return {
        ...result,
        message: result.outcome === 'approved' ? successMessage : receiptMessages[result.outcome],
      };
    },
  });
}

const receiptA = receipt('review-desk.approval.receipt.v1', 'Cut approved.');
const receiptB = receipt(
  'review-desk.approval.receipt.v2',
  'Cut approved and recorded in the review log.',
);
const commitCapability = 'review-desk.approval.commit';
const commitPermission = 'review-desk.approval.write';

/** A/B differ only in the terminal capability binding; both implementations are always registered. */
export function defineDeskApprovalGraph(revision: DeskApprovalRevision) {
  if (revision !== 'A' && revision !== 'B') throw new Error('DESK_APPROVAL_REVISION_INVALID');
  return defineGraph({
    id: DESK_APPROVAL_GRAPH_ID,
    entry: 'read',
    nodes: [
      { id: 'read', capability: DESK_APPROVAL_ENTRY_CAPABILITY },
      { id: 'decide', kind: 'decision', capability: decide.id },
      { id: 'commit', capability: commitCapability },
      { id: 'refuse', capability: refuse.id },
      { id: 'receipt', capability: revision === 'A' ? receiptA.id : receiptB.id },
    ],
    edges: [
      { from: 'read', to: 'decide' },
      { from: 'decide', to: 'commit', kind: 'route', key: 'commit' },
      { from: 'decide', to: 'refuse', kind: 'route', key: 'refuse' },
      { from: 'commit', to: 'receipt' },
      { from: 'refuse', to: 'receipt' },
    ],
  });
}

export async function openDeskApproval(options: {
  readonly storage: Pick<ReviewDeskStore, 'readApproval' | 'commitApproval'>;
  readonly revision: DeskApprovalRevision;
  readonly stores?: VictStores;
}) {
  const { storage, revision } = options;
  const stores = options.stores ?? createInMemoryStores();
  const runtime = createRuntime({ stores, authority: { grants: [commitPermission] } });
  const read = defineCapability<ReviewApprovalInput, Observation>({
    id: DESK_APPROVAL_ENTRY_CAPABILITY,
    revision: DESK_APPROVAL_ENTRY_REVISION,
    effect: 'read',
    input: DESK_APPROVAL_INPUT_CONTRACT,
    output: observationContract,
    invoke(input) {
      return { input, state: storage.readApproval(input) };
    },
  });
  const commit = defineCapability<ReviewApprovalInput, ReviewApprovalResult>({
    id: commitCapability,
    revision: '1',
    effect: 'write',
    permissions: [commitPermission],
    input: DESK_APPROVAL_INPUT_CONTRACT,
    output: resultContract,
    // The SQLite adapter rechecks membership, current cut, revision, and review status
    // while holding one transaction, and writes both the cut and its audit row.
    invoke(input) {
      return storage.commitApproval(input);
    },
  });
  runtime
    .registerCapability(read)
    .registerCapability(decide)
    .registerCapability(commit)
    .registerCapability(refuse)
    .registerCapability(receiptA)
    .registerCapability(receiptB);
  const graph = defineDeskApprovalGraph(revision);
  const activation = await runtime.activate(graph);
  if (!activation.ok) {
    throw new Error(
      `DESK_APPROVAL_ACTIVATION_INVALID: ${activation.issues.map((issue) => issue.code).join(', ')}`,
    );
  }

  const activationVersion = activation.activationVersion;

  async function dispatchInput(input: ReviewApprovalInput): Promise<DeskApprovalDispatchResult> {
    const parsed = DESK_APPROVAL_INPUT_CONTRACT.parse(input);
    if (!parsed.ok) throw new Error('DESK_APPROVAL_INPUT_INVALID');
    const selected = await stores.catalog.getSelected(graph.id);
    if (
      selected?.activationVersion !== activationVersion ||
      runtime.activeGraph()?.activationVersion !== activationVersion
    ) {
      throw new Error('DESK_APPROVAL_ACTIVATION_MISMATCH');
    }
    const run = await runtime.run(parsed.value, { mode: 'normal' });
    if (run.activationVersion !== activationVersion || run.status !== 'completed') {
      throw new Error('DESK_APPROVAL_RUN_FAILED');
    }
    const receipt = DESK_APPROVAL_OUTPUT_CONTRACT.parse(run.output);
    if (!receipt.ok) throw new Error('DESK_APPROVAL_OUTPUT_INVALID');
    return Object.freeze({
      ...receipt.value,
      runId: run.runId,
      activationVersion: run.activationVersion,
    });
  }

  return Object.freeze({
    graph,
    graphId: graph.id,
    activation,
    activationVersion,
    catalog: stores.catalog,
    stores,
    dispatchInput,
  });
}
