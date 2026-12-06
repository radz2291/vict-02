import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { AgentProfileRegistry } from '@victframework/runtime';
import { createPostgresStores } from '@victframework/store-postgres';
import {
  createPostgresMastraStore,
  MastraMemoryService,
  MastraProductAgent,
  createDeterministicOfflineModel,
  MASTRA_MANAGED_MEMORY_ADAPTER_COMPATIBILITY,
  MASTRA_RECOVERABLE_MEMORY_ADAPTER_COMPATIBILITY,
  MASTRA_POSTGRES_ADAPTER_COMPATIBILITY,
  createGovernedMemoryDeletionPort,
} from '../src/index.js';

function assertPrompt(prompt: string | undefined): asserts prompt is string {
  if (prompt === undefined) throw Error('Expected the executed model prompt to be captured');
}

const url = process.env.VICT_TEST_DATABASE_URL;
const modelProfile = {
  id: 'generic-offline',
  revision: '1',
  provider: 'offline-fixture',
  routerModel: 'offline-fixture/deterministic-1',
};
function activation(
  binding: { id: string; revision: string },
  marker = MASTRA_MANAGED_MEMORY_ADAPTER_COMPATIBILITY as any,
) {
  const registry = new AgentProfileRegistry();
  registry.installArtifacts([
    {
      kind: 'instructions',
      id: 'instructions.generic',
      revision: '1',
      text: 'You are a library assistant. Answer the reader.',
    },
    {
      kind: 'memory-policy',
      id: 'memory.generic',
      revision: '1',
      config: {
        lastMessages: false,
        workingMemory: { enabled: false },
        semanticRecall: false,
        managedContext: binding,
      },
    },
  ]);
  registry.registerProfile({
    schema: 'vict.agent-profile@1',
    id: 'agent.generic',
    revision: '1',
    instructions: { id: 'instructions.generic', revision: '1' },
    modelProfile,
    generation: {},
    turnPolicy: { schema: 'vict.agent-turn-policy@2', mode: 'until-completion-or-cancel' },
    memoryPolicy: { id: 'memory.generic', revision: '1' },
    adapter: marker,
  } as never);
  return registry.activateAgentProfile({ id: 'agent.generic', revision: '1' });
}

describe.skipIf(!url)('managed native context composition', () => {
  it.each(['native-thread-context', 'native-thread-recoverable'] as const)(
    'supplies selected native context once for %s',
    async (memoryProfile) => {
      const suffix = randomUUID().replaceAll('-', '');
      const schema = `ctx_${suffix}`,
        opsSchema = `ctx_ops_${suffix}`;
      const ops = await createPostgresStores({
        connectionString: url!,
        schema: opsSchema,
        namespace: 'generic-library',
        tls: process.env.VICT_TEST_CA_FILE
          ? { ca: readFileSync(process.env.VICT_TEST_CA_FILE, 'utf8') }
          : 'disable-loopback-only',
        migrate: true,
      });
      const hosted = await createPostgresMastraStore({
        coordination: ops.coordination,
        schemaName: schema,
        migration: 'apply',
        memoryProfile,
      });
      await expect(
        createPostgresMastraStore({
          coordination: ops.coordination,
          schemaName: schema,
          migration: 'verify',
          memoryProfile: 'native-thread',
        }),
      ).rejects.toThrow('VICT_MASTRA_POSTGRES_SCHEMA_MISMATCH');
      const functionPaths = await ops.coordination.pool.query(
        'SELECT p.proname,p.proconfig FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1 AND p.proname=ANY($2::text[])',
        [schema, ['vict_memory_scope_guard', 'trigger_set_timestamps']],
      );
      expect(functionPaths.rows).toHaveLength(2);
      expect(
        functionPaths.rows.every((row) => row.proconfig.includes('search_path=pg_catalog')),
      ).toBe(true);
      const actorId = 'reader',
        resourceId = 'vict-actor-reader',
        threadId = 'vict-conv-book';
      let agent: MastraProductAgent | undefined;
      const memoryCalls: string[] = [];
      const memoryModel = {
        specificationVersion: 'v2',
        provider: 'offline-fixture',
        modelId: 'deterministic-1',
        supportedUrls: {},
        doStream: async (options: any) => {
          memoryCalls.push(JSON.stringify(options.prompt));
          const user = options.prompt.filter((m: any) => m.role === 'user').at(-1);
          const input = user.content.find((p: any) => p.type === 'text').text;
          return createDeterministicOfflineModel({
            script: {
              [input]: {
                kind: 'text',
                text: '<observations>\nDate: 2026-11-17\n- \u{1f534} The reader prefers poems.\n</observations>\n<working-memory>\n# Preferences\n- Favourite genre: poetry\n</working-memory>',
              },
            },
          }).doStream(options);
        },
      };
      const service = new MastraMemoryService({
        store: hosted.store,
        actorId,
        config: {
          id: 'native.generic',
          revision: '1',
          modelProfile,
          lastMessages: 1000,
          generationPolicy: 'provider-defaults',
          observation: { messageTokens: 1 },
          workingMemory: { enabled: true, template: '# Preferences' },
          retrieval: { scope: 'thread' },
        },
        modelFactory: () => memoryModel,
        governedWrite: async (_r, effect) => effect(),
      });
      async function save(id: string, text: string, createdAt: Date) {
        const lease = await hosted.coordinator.beginTurn(threadId, resourceId);
        try {
          await lease.run(async () => {
            const domain = (await hosted.store.getStore('memory'))!;
            if (!(await domain.getThreadById({ threadId })))
              await domain.saveThread({
                thread: {
                  id: threadId,
                  resourceId,
                  title: 'Reader notes',
                  createdAt,
                  updatedAt: createdAt,
                },
              });
            await domain.saveMessages({
              messages: [
                {
                  id,
                  threadId,
                  resourceId,
                  role: 'user',
                  createdAt,
                  content: {
                    format: 2,
                    parts: [
                      { type: 'text', text },
                      { type: 'reasoning', reasoning: 'PRIVATE_REASONING_SENTINEL', details: [] },
                    ],
                  },
                },
              ],
            });
          });
        } finally {
          await lease.release();
        }
      }
      try {
        await save(
          'old-source',
          'ARCHIVED-RAW-SOURCE: I prefer poems.',
          new Date('2026-01-01T00:00:00Z'),
        );
        const observed = await service.observe({
          conversationId: 'book',
          operationId: 'observe',
          ...(memoryProfile === 'native-thread-recoverable' ? { authorityRevision: '0' } : {}),
        });
        expect(observed.observed).toBe(true);
        expect(observed.snapshot.workingMemory).toContain('poetry');
        expect((await service.context('book')).systemMessage).toContain('poetry');
        await save(
          'recent-source',
          'RECENT-SOURCE: Recommend something short.',
          new Date('2026-02-01T00:00:00Z'),
        );
        const binding = { id: 'native.generic', revision: service.configurationRevision };
        const active = activation(
          binding,
          memoryProfile === 'native-thread-recoverable'
            ? MASTRA_RECOVERABLE_MEMORY_ADAPTER_COMPATIBILITY
            : MASTRA_MANAGED_MEMORY_ADAPTER_COMPATIBILITY,
        );
        let factoryCalls = 0;
        expect(() =>
          MastraProductAgent.create(activation({ ...binding, revision: 'wrong' }), {
            store: hosted.store,
            threadCoordinator: hosted.coordinator,
            managedMemory: service,
            modelFactory: () => {
              factoryCalls++;
              return memoryModel;
            },
          }),
        ).toThrow();
        expect(() =>
          MastraProductAgent.create(activation(binding, MASTRA_POSTGRES_ADAPTER_COMPATIBILITY), {
            store: hosted.store,
            threadCoordinator: hosted.coordinator,
            managedMemory: service,
            modelFactory: () => {
              factoryCalls++;
              return memoryModel;
            },
          }),
        ).toThrow();
        expect(factoryCalls).toBe(0);
        const prompts: string[] = [];
        let modelGate: Promise<void> | undefined;
        let modelStarted: (() => void) | undefined;
        const fixture = createDeterministicOfflineModel({
          script: {
            'Current question': { kind: 'text', text: 'Try a short poem.' },
            'Second question': { kind: 'text', text: 'Try another poem.' },
            'Question during correction': { kind: 'text', text: 'STALE_GENERATED_CANARY' },
            'Question after correction': { kind: 'text', text: 'FRESH_GENERATED_CANARY' },
          },
        });
        agent = MastraProductAgent.create(active, {
          store: hosted.store,
          threadCoordinator: hosted.coordinator,
          managedMemory: service,
          tracing: { sampling: { type: 'never' } },
          modelFactory: () => ({
            ...fixture,
            doStream: async (options: any) => {
              prompts.push(JSON.stringify(options.prompt));
              modelStarted?.();
              await modelGate;
              return fixture.doStream(options);
            },
          }),
        });
        const first = await agent.runTurn(
          { actorId, threadId, turnId: 'turn-1', input: 'Current question' },
          { activation: active },
        );
        expect(first.status).toBe('completed');
        expect(prompts).toHaveLength(1);
        expect(prompts[0]).toContain('library assistant');
        expect(prompts[0]).toContain('prefers poems');
        expect(prompts[0]).toContain('Favourite genre: poetry');
        expect(prompts[0]).not.toContain('**recall** tool');
        expect(prompts[0]).not.toContain('## Recall');
        expect(prompts[0]).not.toContain('ARCHIVED-RAW-SOURCE');
        expect(prompts[0]).not.toContain('PRIVATE_REASONING_SENTINEL');
        const [firstPrompt] = prompts;
        assertPrompt(firstPrompt);
        expect(firstPrompt.match(/RECENT-SOURCE/g)).toHaveLength(1);
        expect(firstPrompt.match(/Current question/g)).toHaveLength(1);
        const selection = await service.selectedContext('book', 'turn-1');
        expect((selection?.payload as any).sourceMessageIds).toEqual(['recent-source']);
        expect((selection?.payload as any).scope).toBe('memory-additions');
        expect((selection?.payload as any).activationVersion).toBe(active.activationVersion);
        expect((selection?.payload as any).instructionsRef).toEqual({
          id: 'instructions.generic',
          revision: '1',
        });
        expect((selection?.payload as any).omittedFields).toContain('currentInput');
        expect((selection?.payload as any).configurationRevision).toBe(
          service.configurationRevision,
        );
        expect(JSON.stringify(selection?.payload)).toContain('RECENT-SOURCE');
        expect(JSON.stringify(selection?.payload)).not.toContain('PRIVATE_REASONING_SENTINEL');
        expect(JSON.stringify((selection?.payload as any).context)).not.toContain(
          'providerOptions',
        );
        expect(memoryCalls).toHaveLength(1);
        const history = await service.recall({ conversationId: 'book' });
        expect(history.messages).toHaveLength(4);
        expect(
          history.messages.some((m) => JSON.stringify(m.content).includes('system-reminder')),
        ).toBe(false);
        const foreign = new MastraMemoryService({
          store: hosted.store,
          actorId: 'other',
          config: {
            id: 'native.generic',
            revision: '1',
            modelProfile,
            workingMemory: { enabled: false },
            retrieval: { scope: 'thread' },
          },
          modelFactory: () => memoryModel,
          governedWrite: async (_r, e) => e(),
        });
        await expect(foreign.selectedContext('book', 'turn-1')).rejects.toThrow();
        const other = await agent.runTurn(
          {
            actorId: 'other',
            threadId: 'vict-conv-new',
            turnId: 'foreign',
            input: 'Current question',
          },
          { activation: active },
        );
        expect(other.status).toBe('failed');
        expect(
          (
            await ops.coordination.pool.query(
              `SELECT count(*)::int n FROM "${schema}".mastra_threads WHERE id='vict-conv-new'`,
            )
          ).rows[0].n,
        ).toBe(0);
        expect(prompts).toHaveLength(1);
        const second = await agent.runTurn(
          { actorId, threadId, turnId: 'turn-2', input: 'Second question' },
          { activation: active },
        );
        expect(second.status).toBe('completed');
        expect(prompts).toHaveLength(2);
        const secondPrompt = prompts[1];
        assertPrompt(secondPrompt);
        expect(secondPrompt.match(/RECENT-SOURCE/g)).toHaveLength(1);
        expect(secondPrompt.match(/Current question/g)).toHaveLength(1);
        expect(secondPrompt.match(/Second question/g)).toHaveLength(1);
        expect((await service.recall({ conversationId: 'book' })).messages).toHaveLength(6);
        if (memoryProfile === 'native-thread-recoverable') {
          let release!: () => void;
          modelGate = new Promise<void>((resolve) => {
            release = resolve;
          });
          const started = new Promise<void>((resolve) => {
            modelStarted = resolve;
          });
          const pending = agent.runTurn(
            { actorId, threadId, turnId: 'turn-stale', input: 'Question during correction' },
            { activation: active },
          );
          await started;
          await service.reviseAuthority({
            conversationId: 'book',
            operationId: 'correction',
            expectedRevision: '0',
            revision: '1',
            excludedMessageIds: ['old-source', 'recent-source'],
            correctedWorkingMemory: null,
          });
          const raceDomain = (await hosted.store.getStore('memory'))!;
          const listBeforeRace = raceDomain.listMessages.bind(raceDomain);
          let interleave = true;
          raceDomain.listMessages = async (...args: Parameters<typeof raceDomain.listMessages>) => {
            if (interleave) {
              interleave = false;
              release();
              await pending;
              await agent!.flush();
            }
            return listBeforeRace(...args);
          };
          try {
            // The policy sees B before the late A response is inserted. The final
            // quarantine-set check must refuse this read even though B stays B.
            await expect(service.context('book')).rejects.toThrow('VICT_MEMORY_AUTHORITY_CHANGED');
          } finally {
            raceDomain.listMessages = listBeforeRace;
          }
          modelGate = undefined;
          modelStarted = undefined;
          expect((await pending).status).toBe('completed');
          await agent.flush();
          const raw = await hosted.store.readNativeMemory(
            threadId,
            resourceId,
            async () =>
              (
                await (await hosted.store.getStore('memory'))!.listMessages({
                  threadId,
                  perPage: false,
                })
              ).messages,
          );
          const stale = raw.find((message) =>
            JSON.stringify(message.content).includes('STALE_GENERATED_CANARY'),
          )!;
          expect(stale).toBeDefined();
          expect(
            raw.some((message) =>
              JSON.stringify(message.content).includes('Question during correction'),
            ),
          ).toBe(true);
          const authority = await service.authority('book');
          expect(authority.quarantinedMessageIds).toContain(stale.id);
          expect(authority.quarantinedMessageIds).toHaveLength(3);
          expect((await service.inspect('book')).quarantinedMessageIds).toContain(stale.id);
          expect(JSON.stringify(await service.recall({ conversationId: 'book' }))).not.toContain(
            'STALE_GENERATED_CANARY',
          );
          expect(JSON.stringify(await service.context('book'))).not.toContain(
            'STALE_GENERATED_CANARY',
          );
          await service.observe({
            conversationId: 'book',
            operationId: 'rebuild',
            authorityRevision: '1',
          });
          expect(memoryCalls.at(-1)).not.toContain('STALE_GENERATED_CANARY');
          const fresh = await agent.runTurn(
            { actorId, threadId, turnId: 'turn-fresh', input: 'Question after correction' },
            { activation: active },
          );
          expect(fresh.status).toBe('completed');
          expect(JSON.stringify(await service.recall({ conversationId: 'book' }))).toContain(
            'FRESH_GENERATED_CANARY',
          );
          expect(prompts.at(-1)).not.toContain('STALE_GENERATED_CANARY');
        }
        await agent.flush();
        const deletion = createGovernedMemoryDeletionPort({ store: hosted.store, actorId });
        await deletion.deletionPort.deleteConversationThread('book');
        expect(
          (
            await ops.coordination.pool.query(
              `SELECT count(*)::int n FROM "${schema}".vict_memory_contexts`,
            )
          ).rows[0].n,
        ).toBe(0);
        if (memoryProfile === 'native-thread-recoverable')
          expect(
            (
              await ops.coordination.pool.query(
                `SELECT count(*)::int n FROM "${schema}".vict_memory_message_provenance`,
              )
            ).rows[0].n,
          ).toBe(0);
      } finally {
        await agent?.flush();
        await hosted.close();
        await ops.coordination.pool.query(`DROP SCHEMA "${schema}" CASCADE`);
        await ops.coordination.pool.query(`DROP SCHEMA "${opsSchema}" CASCADE`);
        await ops.dispose();
      }
    },
  );
});
