import { createHash, randomUUID } from 'node:crypto';
import {
  createHostedRequestHandler,
  HostedRequestRefusal,
  readHostedJson,
  type HostedActor,
  type HostedObservation,
  type HostedWorkContext,
} from '@victframework/hosted';
import { VERCEL_HOBBY_NODE_PROFILE, validateVercelNodeBudget } from '@victframework/hosted/vercel';
import { createPostgresStores, type PostgresStoresOptions } from '@victframework/store-postgres';
import { createRuntime, HostedCoordinationError } from '@victframework/runtime';
import { neutralJsonContract, type ApplicationGraphDefinition } from '@victframework/sdk';

export interface RecordWorkflowInput {
  readonly requestId: string;
  readonly count: number;
  readonly action: 'start' | 'continue';
  readonly continuation?: {
    readonly runId: string;
    readonly activationVersion: string;
    readonly recordRevision: number;
  };
}

const digest = (text: string): string => createHash('sha256').update(text).digest('hex');
// This workflow has exactly two durable commands. Every request inspects the
// entire run's command set, not just the command named by the incoming request.
const commandIds = ['start-command', 'continue-command'] as const;

const graph: ApplicationGraphDefinition = {
  id: 'hosted-record-workflow',
  entry: 'normalize',
  nodes: [
    { id: 'normalize', capability: 'example.records.normalize' },
    { id: 'await-continue', kind: 'wait', wait: { kind: 'signal', name: 'continue-record' } },
    { id: 'count', capability: 'example.records.count' },
  ],
  edges: [
    { from: 'normalize', to: 'await-continue' },
    { from: 'await-continue', to: 'count' },
  ],
};

function countOf(value: unknown): number {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('count' in value) ||
    typeof value.count !== 'number' ||
    !Number.isSafeInteger(value.count) ||
    value.count < 0 ||
    value.count > 100_000
  ) {
    throw new Error('EXAMPLE_RECORD_INVALID');
  }
  return value.count;
}

async function parse(
  request: Request,
  _actor: HostedActor,
  signal: AbortSignal,
): Promise<RecordWorkflowInput> {
  const value = await readHostedJson(request, 4096, signal);
  const count = countOf(value);
  if (
    typeof value !== 'object' ||
    value === null ||
    !('requestId' in value) ||
    typeof value.requestId !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,80}$/.test(value.requestId) ||
    !('action' in value) ||
    !['start', 'continue'].includes(String(value.action)) ||
    Object.keys(value).some(
      (key) => !['requestId', 'count', 'action', 'continuation'].includes(key),
    )
  ) {
    throw new Error('EXAMPLE_REQUEST_INVALID');
  }
  if (value.action === 'start') {
    if ('continuation' in value) throw new Error('EXAMPLE_REQUEST_INVALID');
    return { requestId: value.requestId, count, action: 'start' };
  }
  const c = 'continuation' in value ? value.continuation : undefined;
  if (
    typeof c !== 'object' ||
    c === null ||
    !('runId' in c) ||
    typeof c.runId !== 'string' ||
    !('activationVersion' in c) ||
    typeof c.activationVersion !== 'string' ||
    !('recordRevision' in c) ||
    typeof c.recordRevision !== 'number' ||
    !Number.isSafeInteger(c.recordRevision) ||
    c.recordRevision < 1
  ) {
    throw new Error('EXAMPLE_CONTINUATION_INVALID');
  }
  return {
    requestId: value.requestId,
    count,
    action: 'continue',
    continuation: {
      runId: c.runId,
      activationVersion: c.activationVersion,
      recordRevision: c.recordRevision,
    },
  };
}

/**
 * Non-chat public-consumer example. The application supplies real authentication;
 * there is no built-in owner, default secret, deployment, or automatic migration.
 * This fixture retains only synthetic numeric outputs under explicit full retention.
 */
export function createRecordWorkflowHandler(options: {
  readonly database: Omit<PostgresStoresOptions, 'migrate'>;
  readonly authenticate: (request: Request, signal: AbortSignal) => Promise<HostedActor | null>;
  readonly workMs?: number;
  readonly settlementMs?: number;
}): (request: Request) => Promise<Response> {
  const workMs = options.workMs ?? VERCEL_HOBBY_NODE_PROFILE.workMs;
  const settlementMs = options.settlementMs ?? VERCEL_HOBBY_NODE_PROFILE.settlementMs;
  validateVercelNodeBudget({ workMs, settlementMs });
  return createHostedRequestHandler<RecordWorkflowInput>({
    workMs,
    settlementMs,
    authenticate: options.authenticate,
    parse,
    open: async (input, actor, signal) => {
      const stores = await createPostgresStores({ ...options.database, migrate: false });
      let acquired: Awaited<ReturnType<typeof stores.coordination.acquire>> | undefined;
      try {
        if (signal.aborted) throw new Error('EXAMPLE_OPEN_ABORTED');
        const scopeId = `record:${digest(JSON.stringify([actor.actorId, input.requestId]))}`;
        const runId = `run:${digest(scopeId)}`;
        acquired = await stores.coordination.acquire({
          scopeId,
          actorId: actor.actorId,
          ownerId: randomUUID(),
          leaseMs: workMs + settlementMs + 5000,
        });
        if (acquired.status !== 'acquired')
          throw new HostedRequestRefusal('HOSTED_SCOPE_UNAVAILABLE');
        const lease = acquired.lease;
        const fenced = stores.forLease(lease);
        const runtime = createRuntime({
          stores: fenced,
          payloadRetention: 'full',
          ids: { runId: () => runId },
        });
        runtime
          .registerCapability({
            id: 'example.records.normalize',
            revision: '1',
            effect: 'pure',
            input: neutralJsonContract,
            output: neutralJsonContract,
            invoke: (value: unknown) => ({ count: countOf(value) }),
          })
          .registerCapability({
            id: 'example.records.count',
            revision: '1',
            effect: 'pure',
            input: neutralJsonContract,
            output: neutralJsonContract,
            invoke: (value: unknown) => ({ total: countOf(value) }),
          });
        const existing = await fenced.orchestration.getOrchestrationRun(runId);
        const activation = existing
          ? await runtime.restoreActivation(graph, {
              activationVersion: existing.activationVersion,
            })
          : await runtime.activate(graph);
        if (!activation.ok) throw new HostedRequestRefusal('HOSTED_ACTIVATION_MISMATCH');
        const activationVersion = activation.activationVersion;
        const commandId = input.action === 'start' ? 'start-command' : 'continue-command';
        const argumentDigest = digest(
          JSON.stringify({ count: input.count, continuation: input.continuation ?? null }),
        );
        const readCommandReceipts = () =>
          Promise.all(
            commandIds.map((id) => stores.coordination.getEffect(scopeId, actor.actorId, id)),
          );
        return {
          binding: { runId, activationVersion },
          lease,
          coordination: stores.coordination,
          execute: async (context: HostedWorkContext) => {
            context.requireTime(100);
            const receipts = await readCommandReceipts();
            const prior = receipts.find((receipt) => receipt?.effectId === commandId);
            if (prior && prior.argumentDigest !== argumentDigest)
              throw new HostedRequestRefusal('HOSTED_IDEMPOTENCY_CONFLICT');
            // An unresolved earlier command cannot be bypassed by choosing the
            // other action. Do not create a new receipt, signal or runtime attempt
            // until the existing uncertainty has been explicitly reconciled.
            if (receipts.some((receipt) => receipt?.status === 'uncertain')) return;
            if (prior) return;
            // Reject stale continuation input BEFORE reserving its durable command
            // receipt, so a malformed request cannot poison a valid next request.
            if (input.action === 'continue') {
              const c = input.continuation;
              const current = await fenced.orchestration.getOrchestrationRun(runId);
              if (
                !current ||
                !c ||
                c.runId !== runId ||
                c.activationVersion !== current.activationVersion ||
                c.recordRevision !== current.recordRevision ||
                current.status !== 'waiting'
              ) {
                throw new HostedRequestRefusal('HOSTED_STALE_CONTINUATION');
              }
            }
            const begun = await stores.coordination
              .beginEffect(lease, commandId, argumentDigest)
              .catch((error: unknown) => {
                if (
                  error instanceof HostedCoordinationError &&
                  error.code === 'HOSTED_EFFECT_CONFLICT'
                ) {
                  throw new HostedRequestRefusal('HOSTED_IDEMPOTENCY_CONFLICT');
                }
                throw error;
              });
            // A persisted intent with no confirmed settlement is NOT permission
            // to retry. Observation tells the caller what is durably known.
            if (begun.status !== 'started') return;
            if (input.action === 'start') {
              if (!existing) await runtime.run({ count: input.count });
            } else {
              const continuation = input.continuation;
              const current = await fenced.orchestration.getOrchestrationRun(runId);
              if (
                !current ||
                !continuation ||
                continuation.runId !== runId ||
                continuation.activationVersion !== current.activationVersion ||
                continuation.recordRevision !== current.recordRevision ||
                current.status !== 'waiting'
              ) {
                throw new HostedRequestRefusal('HOSTED_STALE_CONTINUATION');
              }
              const waits = await fenced.orchestration.listWaits(runId);
              const wait = waits.find((item) => item.status === 'open');
              if (!wait) throw new Error('EXAMPLE_WAIT_UNAVAILABLE');
              context.requireTime(100);
              const signalled = await runtime.signal({
                runId,
                waitId: wait.waitId,
                signalId: `${runId}:continue`,
                signalName: 'continue-record',
                payload: { count: input.count },
                expectedWaitRevision: wait.revision,
              });
              if (!signalled.ok) throw new Error('EXAMPLE_SIGNAL_REJECTED');
              await runtime.resumeRun(runId);
            }
            await stores.coordination.settleEffect(lease, commandId, argumentDigest, 'applied');
          },
          observe: async (): Promise<HostedObservation | undefined> => {
            // Scope/run identity is derived from the authenticated actor. The
            // base port is read only here because release already fenced writes.
            const current = await stores.orchestration.getOrchestrationRun(runId);
            const receipts = await readCommandReceipts();
            return current
              ? {
                  actorId: actor.actorId,
                  runId: current.runId,
                  activationVersion: current.activationVersion,
                  recordRevision: current.recordRevision,
                  status: current.status,
                  effects: receipts.some((receipt) => receipt?.status === 'uncertain')
                    ? 'uncertain'
                    : 'settled',
                  ...(current.output !== undefined ? { result: current.output } : {}),
                }
              : undefined;
          },
          dispose: async () => {
            await stores.close();
          },
        };
      } catch (error) {
        if (acquired?.status === 'acquired')
          await stores.coordination.release(acquired.lease).catch(() => undefined);
        await stores.close();
        throw error;
      }
    },
  });
}

/** Operator-only preparation; deliberately separate from request serving. */
export async function migrateRecordWorkflow(
  database: Omit<PostgresStoresOptions, 'migrate'>,
): Promise<void> {
  const stores = await createPostgresStores({ ...database, migrate: true });
  await stores.close();
}
