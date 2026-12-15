import { AgentTurnService } from '@victframework/control';
import { createRuntime, gateCapabilityInvoke } from '@victframework/runtime';
import { randomUUID } from 'node:crypto';
import { ModelRouterLanguageModel } from '@mastra/core/llm';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPostgresStores } from '@victframework/store-postgres';
import {
  createPostgresMastraStore,
  bridgeCapabilityToolToMastra,
  runWithBridgeTurnScope,
  createDeterministicOfflineModel,
  createGovernedMemoryDeletionPort,
  MastraMemoryService,
  mastraResourceIdForActor,
  mastraThreadIdForConversation,
} from '../src/index.js';

const url = process.env.VICT_TEST_DATABASE_URL;
const suffix = randomUUID().replaceAll('-', '');
const schema = `native_test_${suffix}`;
const opsSchema = `native_ops_${suffix}`;
let ops: Awaited<ReturnType<typeof createPostgresStores>>;
let hosted: Awaited<ReturnType<typeof createPostgresMastraStore>>;
const actor = 'library-patron';
const resource = mastraResourceIdForActor(actor);
const config = {
  id: 'library-memory',
  revision: '1',
  generationPolicy: 'provider-defaults' as const,
  modelProfile: {
    id: 'fixture',
    revision: '1',
    provider: 'offline-fixture',
    routerModel: 'offline-fixture/deterministic-1',
  },
  workingMemory: { enabled: true, template: '# Reader preferences' },
  retrieval: { scope: 'resource' as const },
};
function service(overrides: Record<string, unknown> = {}) {
  return new MastraMemoryService({
    store: hosted.store,
    actorId: actor,
    config,
    modelFactory: () => createDeterministicOfflineModel(),
    governedWrite: async () => {
      throw new Error('DENIED');
    },
    ...overrides,
  });
}
async function seed(conversationId: string) {
  const threadId = mastraThreadIdForConversation(conversationId);
  const lease = await hosted.coordinator.beginTurn(threadId, resource);
  try {
    await lease.run(async () => {
      await (await hosted.store.getStore('memory'))!.saveThread({
        thread: {
          id: threadId,
          resourceId: resource,
          title: 'Reading notes',
          createdAt: new Date(),
          updatedAt: new Date(),
          metadata: {},
        },
      });
    });
  } finally {
    await lease.release();
  }
}
beforeAll(async () => {
  if (!url) return;
  ops = await createPostgresStores({
    connectionString: url,
    namespace: `native-${suffix}`,
    schema: opsSchema,
    migrate: true,
    tls: process.env.VICT_TEST_CA_FILE
      ? { ca: readFileSync(process.env.VICT_TEST_CA_FILE, 'utf8') }
      : 'disable-loopback-only',
  });
  hosted = await createPostgresMastraStore({
    coordination: ops.coordination,
    schemaName: schema,
    migration: 'apply',
    memoryProfile: 'native-thread',
    leaseMs: 3000,
  });
  await seed('one');
  await seed('two');
  await seed('delete');
});
afterAll(async () => {
  await hosted?.close();
  if (ops) {
    await ops.coordination.pool.query(`DROP SCHEMA "${schema}" CASCADE`);
    await ops.coordination.pool.query(`DROP SCHEMA "${opsSchema}" CASCADE`);
    await ops.dispose();
  }
});

describe.skipIf(!url)('generic native memory authority and storage', () => {
  it('rejects injected model selection and extra actor/action fields before effects', async () => {
    expect(() =>
      service({ config: { ...config, observation: { model: 'different-provider/model' } } }),
    ).toThrow('VICT_MEMORY_CONFIG_INVALID');
    expect(() =>
      service({ config: { ...config, reflection: { model: 'different-provider/model' } } }),
    ).toThrow('VICT_MEMORY_CONFIG_INVALID');
    expect(() =>
      service({
        config: {
          ...config,
          observation: Object.create({
            toJSON() {
              return { messageTokens: 1, model: 'other/provider' };
            },
          }),
        },
      }),
    ).toThrow('VICT_MEMORY_CONFIG_INVALID');
    let getterCalled = false;
    expect(() =>
      service({
        config: {
          ...config,
          observation: {
            get messageTokens() {
              getterCalled = true;
              return 1;
            },
          },
        },
      }),
    ).toThrow('VICT_MEMORY_CONFIG_INVALID');
    expect(getterCalled).toBe(false);
    await expect(
      service().observe({ conversationId: 'one', operationId: 'extra', actorId: 'other' } as never),
    ).rejects.toThrow('VICT_MEMORY_CONFIG_INVALID');
    await expect(
      service().observe({ conversationId: 'one', operationId: 'extra', kind: 'reflect' } as never),
    ).rejects.toThrow('VICT_MEMORY_CONFIG_INVALID');
  });
  it('runs native roles with frozen models and the public router class without generation overrides', async () => {
    for (const shape of ['frozen', 'router']) {
      const conversationId = `positive-${shape}`;
      await seed(conversationId);
      const threadId = mastraThreadIdForConversation(conversationId);
      const lease = await hosted.coordinator.beginTurn(threadId, resource);
      try {
        await lease.run(async () => {
          await (await hosted.store.getStore('memory'))!.saveMessages({
            messages: [
              {
                id: `${shape}-source`,
                threadId,
                resourceId: resource,
                role: 'user',
                createdAt: new Date(),
                content: {
                  format: 2,
                  parts: [{ type: 'text', text: 'My preferred library genre is poetry.' }],
                },
              },
            ],
          });
        });
      } finally {
        await lease.release();
      }
      const calls: string[] = [];
      const modelFor = (options: any) => {
        expect(options.temperature).toBeUndefined();
        expect(options.maxOutputTokens).toBeUndefined();
        const last = options.prompt.filter((m: any) => m.role === 'user').at(-1);
        const input =
          typeof last.content === 'string'
            ? last.content
            : last.content.find((p: any) => p.type === 'text').text;
        calls.push(JSON.stringify(options.prompt));
        const fixture = createDeterministicOfflineModel({
          script: {
            [input]: {
              kind: 'text',
              text: '<observations>\nDate: 2026-11-17\n- \u{1f534} Prefers poetry.\n</observations>\n<working-memory>\n# Reader preferences\n- Genre: poetry\n</working-memory>'.replaceAll(
                '\n',
                '\n',
              ),
            },
          },
        });
        return fixture;
      };
      type Generation = Awaited<ReturnType<ReturnType<typeof modelFor>['doGenerate']>>;
      const routerUsage = (usage: Generation['usage']) => ({
        inputTokens: usage.inputTokens.total,
        outputTokens: usage.outputTokens.total,
        totalTokens: usage.inputTokens.total + usage.outputTokens.total,
        reasoningTokens: usage.outputTokens.reasoning,
        cachedInputTokens: usage.inputTokens.cacheRead,
      });
      type FixtureStream = Awaited<ReturnType<ReturnType<typeof modelFor>['doStream']>>['stream'];
      type RouterStream = Awaited<ReturnType<ModelRouterLanguageModel['doStream']>>['stream'];
      type PartOf<Stream> = Stream extends ReadableStream<infer Part> ? Part : never;
      const fixture = Object.freeze({
        specificationVersion: 'v2' as const,
        provider: 'offline-fixture',
        modelId: 'memory-native-test',
        supportedUrls: {},
        async doGenerate(options: any) {
          const result = await modelFor(options).doGenerate(options);
          return {
            ...result,
            content: [...result.content],
            warnings: [...result.warnings],
            usage: routerUsage(result.usage),
          };
        },
        async doStream(options: any) {
          const { stream } = await modelFor(options).doStream(options);
          return {
            stream: stream.pipeThrough(
              new TransformStream<PartOf<FixtureStream>, PartOf<RouterStream>>({
                transform(part, controller) {
                  if (part.type === 'stream-start') controller.enqueue({ ...part, warnings: [] });
                  else if (part.type === 'finish')
                    controller.enqueue({ ...part, usage: routerUsage(part.usage) });
                  else controller.enqueue(part);
                },
              }),
            ),
          };
        },
      });
      const model =
        shape === 'frozen'
          ? fixture
          : new ModelRouterLanguageModel(
              'native-test/offline-fixture/memory-native-test' as never,
              [
                {
                  id: 'native-test',
                  name: 'Native test',
                  fetchProviders: async () => ({}),
                  buildUrl: () => undefined,
                  getApiKey: async () => 'synthetic',
                  resolveLanguageModel: () => fixture,
                },
              ],
            );
      const memory = service({
        config: { ...config, observation: { messageTokens: 1 } },
        modelFactory: () => model,
        governedWrite: async (_request: unknown, effect: () => Promise<unknown>) => effect(),
      });
      const observed = await memory.observe({ conversationId, operationId: `${shape}-observe` });
      expect(observed.observed).toBe(true);
      expect(observed.snapshot.current?.observations).toContain('poetry');
      expect(observed.snapshot.workingMemory).toContain('poetry');
      const reflected = await memory.reflect({ conversationId, operationId: `${shape}-reflect` });
      expect(reflected.reflected).toBe(true);
      expect(calls.length).toBeGreaterThanOrEqual(2);
    }
  });
  it('sanitizes rejected calls and stream failures before native inner-agent logging', async () => {
    const sentinel = 'PRIVATE_PROVIDER_ERROR_SENTINEL';
    const logs: unknown[] = [];
    let metadataReads = 0;
    const spy = vi.spyOn(console, 'error').mockImplementation((...args) => {
      logs.push(args);
    });
    try {
      for (const failure of ['reject', 'error-chunk', 'stream-error']) {
        const conversationId = `failure-${failure}`;
        await seed(conversationId);
        const threadId = mastraThreadIdForConversation(conversationId);
        const lease = await hosted.coordinator.beginTurn(threadId, resource);
        try {
          await lease.run(async () => {
            await (await hosted.store.getStore('memory'))!.saveMessages({
              messages: [
                {
                  id: conversationId,
                  threadId,
                  resourceId: resource,
                  role: 'user',
                  createdAt: new Date(),
                  content: {
                    format: 2,
                    parts: [{ type: 'text', text: 'Remember a private preference.' }],
                  },
                },
              ],
            });
          });
        } finally {
          await lease.release();
        }
        const model = {
          specificationVersion: 'v2',
          provider: 'offline-fixture',
          modelId: 'error-test',
          supportedUrls: {},
          doStream: async () => {
            if (failure === 'reject') {
              const error = new Error(sentinel);
              Object.defineProperty(error, 'status', {
                get() {
                  return ++metadataReads < 3 ? 429 : sentinel;
                },
              });
              throw error;
            }
            return {
              stream: new ReadableStream({
                start(controller) {
                  if (failure === 'stream-error') controller.error(new Error(sentinel));
                  else {
                    controller.enqueue({ type: 'error', error: new Error(sentinel) });
                    controller.close();
                  }
                },
              }),
            };
          },
        };
        const memory = service({
          config: {
            ...config,
            generationPolicy: failure === 'reject' ? 'native-defaults' : 'provider-defaults',
            observation: { messageTokens: 1 },
          },
          modelFactory: () => model,
          governedWrite: async (_r: unknown, e: () => Promise<unknown>) => e(),
        });
        await expect(
          memory.observe({ conversationId, operationId: `failure-${failure}` }),
        ).rejects.toThrow('VICT_MEMORY_OPERATION_FAILED');
        expect(
          JSON.stringify(await memory.operation(conversationId, `failure-${failure}`)),
        ).not.toContain(sentinel);
      }
      const captured = logs
        .map((args) =>
          (args as unknown[])
            .map((value) =>
              value instanceof Error
                ? value.stack
                : JSON.stringify(value, (_key, item) =>
                    item instanceof Error ? { message: item.message, stack: item.stack } : item,
                  ),
            )
            .join(' '),
        )
        .join('\n');
      expect(captured).not.toContain(sentinel);
      expect(metadataReads).toBe(0);
      expect(captured).toContain('VICT_MEMORY_MODEL_FAILED');
    } finally {
      spy.mockRestore();
    }
  });
  it('governs native source recall, filters authorized conversations and strips private reasoning', async () => {
    for (const conversationId of ['one', 'two']) {
      const threadId = mastraThreadIdForConversation(conversationId);
      const handle = await hosted.coordinator.beginTurn(threadId, resource);
      try {
        await handle.run(async () => {
          await (await hosted.store.getStore('memory'))!.saveMessages({
            messages: [
              {
                id: `${conversationId}-recall-source`,
                threadId,
                resourceId: resource,
                role: 'user',
                createdAt: new Date(),
                content: {
                  format: 2,
                  parts: [
                    { type: 'text', text: `Original library fact in ${conversationId}.` },
                    { type: 'reasoning', reasoning: 'PRIVATE_CHAIN_CANARY', details: [] },
                  ],
                },
              },
            ],
          });
        });
      } finally {
        await handle.release();
      }
    }
    const memory = service();
    const capability = memory.createSourceRecallCapability({
      revision: '1',
      permissions: ['library.sources.read'],
      access: {
        id: 'library.collection',
        revision: '1',
        allows: ({ targetConversationId }) =>
          targetConversationId === 'one' ? true : ('false' as never),
      },
    });
    expect(() => createRuntime().registerCapability(capability)).not.toThrow();
    await expect(capability.invoke({}, {} as never)).rejects.toThrow(
      'VICT_MEMORY_SOURCE_UNAVAILABLE',
    );
    const turnId = 'source-recall-turn',
      streamId = 'source-recall-stream',
      agentProfileVersion = 'native-source-profile';
    await ops.actors.upsert({
      actorId: actor,
      status: 'active',
      roles: ['developer'],
      createdAt: Date.now(),
    });
    await ops.turns.createTurnIntent({
      turnId,
      streamId,
      threadId: mastraThreadIdForConversation('one'),
      actorId: actor,
      agentProfileVersion,
      activationVersion: 'source-activation',
      applicationReleaseVersion: undefined,
      inputSummary: 'source-read',
      status: 'intent',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      terminalAt: undefined,
      errorCode: undefined,
      traceId: undefined,
      victRunId: undefined,
      mastraRunId: undefined,
    });
    await ops.turns.startTurn(turnId, Date.now());
    const turns = new AgentTurnService({
      stores: ops,
      clock: Date.now,
      ids: {
        turnId: randomUUID,
        streamId: randomUUID,
        invocationId: randomUUID,
        approvalId: randomUUID,
        idempotencyKey: randomUUID,
        cancelId: randomUUID,
      },
    });
    const invoke = gateCapabilityInvoke(capability, { grants: ['library.sources.read'] });
    const tool = bridgeCapabilityToolToMastra(
      {
        activationVersion: 'source-activation',
        agentProfileVersion,
        capabilities: [{ id: 'recall', revision: '1' }],
      } as never,
      { ...capability, invoke } as never,
      {
        resolveCapability: () => capability as never,
        invoke: async (_definition, input, context) =>
          invoke(input, {
            runId: turnId,
            graphId: 'source-recall-fixture',
            graphVersion: '1',
            capabilitySetVersion: agentProfileVersion,
            activationVersion: 'source-activation',
            nodeId: 'source-recall',
            capabilityId: capability.id,
            mode: 'normal',
            step: 1,
            invokedVia: 'real',
            ...context,
          }),
        recordInvocationIntent: (input) => turns.recordToolInvocationIntent(input),
        claimInvocationRun: (command) => ops.invocations.claimInvocationRun(command),
        settleInvocationRun: (command) => ops.invocations.settleInvocationRun(command),
        settleInvocationPending: (command) => ops.invocations.settleInvocationPending(command),
        reconcileAbandonedRun: (command) => ops.invocations.reconcileAbandonedRun(command),
        requestApproval: (input) => turns.requestApproval(input),
        consumeApproval: (binding) => turns.consumeApproval(binding),
        updateInvocationStatus: (command) => ops.invocations.updateInvocationStatus(command),
        clock: Date.now,
      },
    );
    let call = 0;
    const read = (input: unknown, actorId = actor) =>
      runWithBridgeTurnScope(
        {
          turnId,
          streamId,
          actorId,
          threadId: mastraThreadIdForConversation('one'),
          agentProfileVersion,
        },
        () => (tool as any).execute(input, { toolCallId: `source-${++call}` }),
      );
    const original = await read({
      mode: 'messages',
      cursor: 'one-recall-source',
      partIndex: 0,
      detail: 'high',
    });
    expect(JSON.stringify(original)).toContain('Original library fact in one.');
    expect(JSON.stringify(original)).not.toContain('PRIVATE_CHAIN_CANARY');
    const redacted = await read({
      mode: 'messages',
      cursor: 'one-recall-source',
      partIndex: 1,
      detail: 'high',
    });
    expect(JSON.stringify(redacted)).not.toContain('PRIVATE_CHAIN_CANARY');
    const threads = await read({ mode: 'threads' });
    expect((threads as any).count).toBe(1);
    expect(JSON.stringify(threads)).not.toContain('vict-conv-two');
    const forbidden = await read({ mode: 'messages', threadId: 'vict-conv-two' });
    expect(JSON.stringify(forbidden)).not.toContain('Original library fact in two.');
    expect(JSON.stringify(forbidden)).toContain('victCapabilityFailure');
    const foreign = await read({ mode: 'messages' }, 'different-actor');
    expect(JSON.stringify(foreign)).not.toContain('Original library fact');
    const receipts = await ops.invocations.listInvocationsForTurn(turnId);
    expect(
      receipts.some((receipt) => receipt.effect === 'read' && receipt.status === 'completed'),
    ).toBe(true);
  });
  it('requires native write authority for OM and resource mutation', async () => {
    const threadId = mastraThreadIdForConversation('one');
    const lease = await hosted.coordinator.beginTurn(threadId, resource);
    try {
      await lease.run(async () => {
        const domain = (await hosted.store.getStore('memory'))!;
        await expect(
          domain.initializeObservationalMemory({
            threadId,
            resourceId: resource,
            scope: 'thread',
            config: {},
          }),
        ).rejects.toThrow();
        await expect(
          domain.saveResource({
            resource: {
              id: resource,
              workingMemory: 'unapproved',
              metadata: {},
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          }),
        ).rejects.toThrow();
      });
    } finally {
      await lease.release();
    }
  });
  it('allows inspection during active native work and serializes shared resources', async () => {
    await hosted.store.withNativeMemory(
      mastraThreadIdForConversation('one'),
      resource,
      async () => {
        expect((await service().inspect('one')).current).toBeNull();
        await expect(
          hosted.store.withNativeMemory(
            mastraThreadIdForConversation('two'),
            resource,
            async () => undefined,
          ),
        ).rejects.toThrow('VICT_AGENT_THREAD_BUSY');
      },
    );
    await expect(service({ actorId: 'another-patron' }).inspect('one')).rejects.toThrow(
      'VICT_AGENT_THREAD_ACTOR_MISMATCH',
    );
  });
  it('denied declared operation creates no memory journal or observations', async () => {
    await expect(
      service().observe({ conversationId: 'one', operationId: 'denied' }),
    ).rejects.toThrow('DENIED');
    expect(await service().operation('one', 'denied')).toBeNull();
    expect((await service().inspect('one')).current).toBeNull();
  });
  it('deletes thread OM and journal under the same durable tombstone', async () => {
    const threadId = mastraThreadIdForConversation('delete');
    await hosted.store.withNativeMemory(threadId, resource, async () => {
      await (await hosted.store.getStore('memory'))!.initializeObservationalMemory({
        threadId,
        resourceId: resource,
        scope: 'thread',
        config: {},
      });
      await hosted.store.nativeMemoryJournal({
        operation: 'claim',
        operationId: 'test-delete',
        requestDigest: 'fixture',
        sourceDigest: 'fixture',
      });
    });
    const deletion = createGovernedMemoryDeletionPort({ store: hosted.store, actorId: actor });
    expect((await deletion.deletionPort.deleteConversationThread('delete')).deleted).toBe(true);
    expect(
      (
        await ops.coordination.pool.query(
          `SELECT count(*)::int n FROM "${schema}".mastra_observational_memory WHERE "threadId"=$1`,
          [threadId],
        )
      ).rows[0].n,
    ).toBe(0);
    expect(
      (
        await ops.coordination.pool.query(
          `SELECT count(*)::int n FROM "${schema}".vict_memory_operations WHERE thread_id=$1`,
          [threadId],
        )
      ).rows[0].n,
    ).toBe(0);
    await expect(hosted.coordinator.beginTurn(threadId, resource)).rejects.toThrow(
      'VICT_AGENT_THREAD_FENCED',
    );
  });
});
