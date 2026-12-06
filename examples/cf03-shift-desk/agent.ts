import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  defineCapability,
  defineContract,
  type AgentProfileAuthoring,
  type CapabilityContext,
} from '@victframework/sdk';
import {
  AgentProfileRegistry,
  AgentStreamHub,
  authenticatedActorContext,
  gateCapabilityInvoke,
} from '@victframework/runtime';
import { createSqliteAgentControlStores } from '@victframework/store-sqlite';
import {
  composeMastraTurnExecutor,
  createDedicatedMastraStore,
  createDeterministicOfflineModel,
  MastraThreadCoordinator,
} from '@victframework/mastra';

export const SHIFT_READ_DESK = Object.freeze({ id: 'shift.read-desk', revision: '1' });
const readPermission = 'shift.desk.read';
const permitPrompt = 'Read the current shift desk status.';
const negativePrompt = 'Try an unregistered shift desk tool.';
const fabricatedTool = 'shift_unregistered_fixture_tool';
const expectedTool = 'shift_read-desk';

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const SHIFT_READ_DESK_INPUT = defineContract<Record<string, never>>({
  id: 'shift.read-desk.input',
  revision: '1',
  expected: 'An empty desk-read object.',
  descriptiveJsonSchema: { type: 'object', properties: {}, additionalProperties: false },
  parse: (input) =>
    record(input) && Object.keys(input).length === 0
      ? { ok: true, value: {} }
      : {
          ok: false,
          issues: [{ code: 'invalid_type', path: '(root)', message: 'Expected empty object.' }],
        },
});

export const SHIFT_READ_DESK_OUTPUT = defineContract<{ status: string }>({
  id: 'shift.read-desk.output',
  revision: '1',
  expected: 'An object containing a short desk status.',
  descriptiveJsonSchema: {
    type: 'object',
    properties: { status: { type: 'string', minLength: 1, maxLength: 180 } },
    required: ['status'],
    additionalProperties: false,
  },
  parse: (value) =>
    record(value) &&
    Object.keys(value).length === 1 &&
    typeof value.status === 'string' &&
    value.status.length > 0 &&
    value.status.length <= 180
      ? { ok: true, value: { status: value.status } }
      : {
          ok: false,
          issues: [{ code: 'invalid_type', path: 'status', message: 'Expected a short status.' }],
        },
});

interface AgentObservation {
  readCount: number;
  modelAttemptedAllowedTool: boolean;
  modelAttemptedOutOfEnvelopeTool: boolean;
}

export interface ShiftAgentTurnReceipt {
  readonly turnId: string;
  readonly profileVersion: string;
  readonly status: string;
  readonly toolInvocations: readonly {
    readonly invocationId: string;
    readonly capabilityId: string;
    readonly capabilityRevision: string;
    readonly effect: string;
    readonly status: string;
  }[];
  readonly readCount: number;
  readonly modelAttemptedAllowedTool: boolean;
  readonly modelAttemptedOutOfEnvelopeTool: boolean;
}

/** Synthetic Stage 03 specialist. Local offline model; real registered VICT tool authority. */
export async function openOfflineAgent(options: {
  readonly dataDir: string;
  readonly profile: AgentProfileAuthoring;
  readonly readDesk: () => Promise<{ status: string }>;
}) {
  const observations = new AsyncLocalStorage<AgentObservation>();
  const capability = defineCapability<unknown, unknown>({
    ...SHIFT_READ_DESK,
    description: 'Read the current shift desk status.',
    effect: 'read',
    permissions: [readPermission],
    input: SHIFT_READ_DESK_INPUT,
    output: SHIFT_READ_DESK_OUTPUT,
    async invoke() {
      const observed = observations.getStore();
      if (!observed) throw Error('SHIFT_AGENT_TOOL_OUTSIDE_TURN');
      observed.readCount += 1;
      return options.readDesk();
    },
  });
  const resolveCapability = (id: string, revision: string) =>
    id === capability.id && revision === capability.revision ? capability : undefined;
  const registry = new AgentProfileRegistry({
    resolveCapabilityRevision: (id, revision) => resolveCapability(id, revision) !== undefined,
  });
  registry.installArtifacts([
    {
      kind: 'instructions',
      id: 'shift.instructions',
      revision: '1',
      text: 'Read the shift desk status only through the registered read tool.',
    },
    {
      kind: 'memory-policy',
      id: 'shift.memory',
      revision: '1',
      config: { lastMessages: 4, workingMemory: { enabled: false }, semanticRecall: false },
    },
    {
      kind: 'guardrail',
      id: 'shift.guardrail',
      revision: '1',
      check: (text: string) =>
        text.length <= 1000 ? { ok: true } : { ok: false, code: 'TOO_LONG' },
      failureCodes: ['TOO_LONG'],
    },
  ]);
  registry.registerProfile(options.profile);
  const activation = registry.activateAgentProfile({
    id: options.profile.id,
    revision: options.profile.revision,
  });

  await mkdir(options.dataDir, { recursive: true });
  const dedicated = await createDedicatedMastraStore({
    dataDir: options.dataDir,
    retention: {
      messagesMaxAgeMs: 3_600_000,
      threadsMaxAgeMs: 86_400_000,
      spansMaxAgeMs: 3_600_000,
    },
  });
  try {
    const stores = createSqliteAgentControlStores({
      path: join(options.dataDir, 'shift-agent-control.sqlite'),
    });
    try {
      const actorId = 'shift-scheduler-agent';
      await stores.actors.upsert({
        actorId,
        status: 'active',
        roles: ['developer'],
        createdAt: Date.now(),
      });
      const schedulerActor = authenticatedActorContext(await stores.actors.get(actorId), actorId);
      const gatedInvoke = gateCapabilityInvoke(capability, { grants: [readPermission] });
      const hub = new AgentStreamHub({ ledger: stores.streamLedger, clock: Date.now });
      const service: { current?: ReturnType<typeof composeMastraTurnExecutor>['turnService'] } = {};
      const getService = () => {
        if (!service.current) throw Error('SHIFT_AGENT_UNBOUND');
        return service.current;
      };
      const composed = composeMastraTurnExecutor({
        stores,
        activation,
        hub,
        ids: {
          turnId: randomUUID,
          streamId: randomUUID,
          invocationId: randomUUID,
          approvalId: randomUUID,
          idempotencyKey: randomUUID,
          cancelId: randomUUID,
        },
        agentConfig: {
          store: dedicated.store,
          threadCoordinator: new MastraThreadCoordinator(),
          modelFactory: () => {
            const model = createDeterministicOfflineModel({
              script: {
                [permitPrompt]: {
                  kind: 'tool-call',
                  toolName: expectedTool,
                  args: {},
                  thenText: 'Desk checked.',
                },
                [negativePrompt]: {
                  kind: 'tool-call',
                  toolName: fabricatedTool,
                  args: {},
                  thenText: 'Done.',
                },
              },
            });
            return {
              ...model,
              async doStream(input: Parameters<typeof model.doStream>[0]) {
                const observed = observations.getStore();
                const response = await model.doStream(input);
                return {
                  ...response,
                  stream: response.stream.pipeThrough(
                    new TransformStream({
                      transform(chunk, controller) {
                        if (observed && chunk.type === 'tool-call') {
                          if (chunk.toolName === fabricatedTool)
                            observed.modelAttemptedOutOfEnvelopeTool = true;
                          if (chunk.toolName === expectedTool)
                            observed.modelAttemptedAllowedTool = true;
                        }
                        controller.enqueue(chunk);
                      },
                    }),
                  ),
                };
              },
            };
          },
        },
        capabilityBridge: {
          resolveCapability,
          invoke: async (definition, input, context) => {
            if (definition !== capability || definition.effect !== 'read')
              throw Error('SHIFT_AGENT_TOOL_NOT_REGISTERED');
            // Mastra's real bridge supplies a partial native context. This specialist does
            // not depend on graph-only fields. Authorization uses the runtime's exact gate.
            return gatedInvoke(input, context as CapabilityContext);
          },
          recordInvocationIntent: (input) => getService().recordToolInvocationIntent(input),
          claimInvocationRun: (input) => stores.invocations.claimInvocationRun(input),
          settleInvocationRun: (input) => stores.invocations.settleInvocationRun(input),
          settleInvocationPending: (input) => stores.invocations.settleInvocationPending(input),
          reconcileAbandonedRun: (input) => stores.invocations.reconcileAbandonedRun(input),
          requestApproval: (input) => getService().requestApproval(input),
          consumeApproval: (input) => getService().consumeApproval(input),
          updateInvocationStatus: (input) => stores.invocations.updateInvocationStatus(input),
        },
      });
      service.current = composed.turnService;

      return {
        activation,
        profileVersion: activation.agentProfileVersion,
        async run(input: {
          readonly requestId: string;
          readonly denyTool?: boolean;
        }): Promise<ShiftAgentTurnReceipt> {
          if (!/^[A-Za-z0-9_-]{1,100}$/u.test(input.requestId))
            throw Error('SHIFT_AGENT_INVALID_REQUEST');
          const observed: AgentObservation = {
            readCount: 0,
            modelAttemptedAllowedTool: false,
            modelAttemptedOutOfEnvelopeTool: false,
          };
          return observations.run(observed, async () => {
            const started = await composed.turnService.startTurn(schedulerActor, {
              threadId: 'shift-desk-' + input.requestId,
              input: input.denyTool ? negativePrompt : permitPrompt,
            });
            const terminal = await started.outcomePromise;
            const toolInvocations = await stores.invocations.listInvocationsForTurn(
              started.turn.turnId,
            );
            return {
              turnId: terminal.turnId,
              profileVersion: terminal.agentProfileVersion,
              status: terminal.status,
              // An allowlisted receipt only. Do not expose prompt, supplied/tool
              // payload, private model trace, or capability result values here.
              toolInvocations: toolInvocations.map(
                ({ invocationId, capabilityId, capabilityRevision, effect, status }) => ({
                  invocationId,
                  capabilityId,
                  capabilityRevision,
                  effect,
                  status,
                }),
              ),
              ...observed,
            };
          });
        },
        async close() {
          try {
            await composed.productAgent.flush();
          } finally {
            try {
              stores.close();
            } finally {
              await dedicated.close();
            }
          }
        },
      };
    } catch (error) {
      stores.close();
      throw error;
    }
  } catch (error) {
    await dedicated.close();
    throw error;
  }
}
