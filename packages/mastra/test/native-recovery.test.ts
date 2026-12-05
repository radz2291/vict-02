import { NativeScratchSqlite } from '../src/native-scratch-sqlite.js';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPostgresStores } from '@victframework/store-postgres';
import {
  createPostgresMastraStore,
  createDeterministicOfflineModel,
  MastraMemoryService,
  mastraThreadIdForConversation,
  mastraResourceIdForActor,
} from '../src/index.js';

const url = process.env.VICT_TEST_DATABASE_URL,
  actor = 'research-reader',
  resourceId = mastraResourceIdForActor(actor);
let ops: Awaited<ReturnType<typeof createPostgresStores>>,
  hosted: Awaited<ReturnType<typeof createPostgresMastraStore>>;
let calls = 0;
let rejectModel = false;
let block: Promise<void> | undefined;
let announce: (() => void) | undefined;
const model = {
  specificationVersion: 'v2',
  provider: 'offline-fixture',
  modelId: 'deterministic-1',
  supportedUrls: {},
  async doStream(options: any) {
    calls++;
    if (rejectModel) throw new Error('PRIVATE_STAGE_MODEL_FAILURE');
    announce?.();
    await block;
    const user = options.prompt.filter((m: any) => m.role === 'user').at(-1);
    const input = user.content.find((p: any) => p.type === 'text').text;
    return createDeterministicOfflineModel({
      script: {
        [input]: {
          kind: 'text',
          text: '<observations>\nDate: 2026-11-17\n- 🔴 The reader likes tea.\n</observations>\n<working-memory>\n# Preferences\n- Tea\n</working-memory>',
        },
      },
    }).doStream(options);
  },
};
function memory() {
  return new MastraMemoryService({
    store: hosted.store,
    actorId: actor,
    config: {
      id: 'research-memory',
      revision: '1',
      modelProfile: {
        id: 'offline',
        revision: '1',
        provider: 'offline-fixture',
        routerModel: 'offline-fixture/deterministic-1',
      },
      generationPolicy: 'provider-defaults',
      observation: { messageTokens: 1 },
      workingMemory: { enabled: true, template: '# Preferences' },
      retrieval: { scope: 'resource' },
    },
    modelFactory: () => model,
    governedWrite: async (_request, effect) => effect(),
  });
}
async function seed(id: string, text = 'I like tea.') {
  const threadId = mastraThreadIdForConversation(id),
    handle = await hosted.coordinator.beginTurn(threadId, resourceId);
  try {
    await handle.run(async () => {
      const domain = (await hosted.store.getStore('memory'))!;
      await domain.saveThread({
        thread: {
          id: threadId,
          resourceId,
          title: 'Reading',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      await domain.saveMessages({
        messages: [
          {
            id: `${id}-source`,
            threadId,
            resourceId,
            role: 'user',
            createdAt: new Date(),
            content: { format: 2, parts: [{ type: 'text', text }] },
          },
        ],
      });
    });
  } finally {
    await handle.release();
  }
}
beforeAll(async () => {
  if (!url) return;
  const suffix = randomUUID().replaceAll('-', '');
  ops = await createPostgresStores({
    connectionString: url,
    schema: `recovery_ops_${suffix}`,
    namespace: `recovery-${suffix}`,
    migrate: true,
    tls: process.env.VICT_TEST_CA_FILE
      ? { ca: readFileSync(process.env.VICT_TEST_CA_FILE, 'utf8') }
      : 'disable-loopback-only',
  });
  hosted = await createPostgresMastraStore({
    coordination: ops.coordination,
    schemaName: `recovery_${suffix}`,
    migration: 'apply',
    memoryProfile: 'native-thread-recoverable',
    leaseMs: 3000,
  });
});
afterAll(async () => {
  await hosted?.store.close();
  await ops?.close();
});

describe.skipIf(!url)('recoverable native memory staging', () => {
  it('publishes native OM and WM together and preserves original transcript on authority reset', async () => {
    await seed('first');
    const service = memory();
    expect((await service.authority('first')).revision).toBe('0');
    const result = await service.observe({
      conversationId: 'first',
      operationId: 'first-observe',
      authorityRevision: '0',
    });
    expect(result.observed).toBe(true);
    expect(result.snapshot.current?.observations).toContain('tea');
    expect(result.snapshot.workingMemory).toContain('Tea');
    await seed('guard-thread');
    await expect(
      hosted.store.withNativeMemory(
        mastraThreadIdForConversation('guard-thread'),
        resourceId,
        async () =>
          (await hosted.store.getStore('memory'))!.clearObservationalMemory(
            mastraThreadIdForConversation('first'),
            resourceId,
          ),
      ),
    ).rejects.toThrow();
    expect((await service.inspect('first')).current).not.toBeNull();

    const before = calls;
    expect(
      await service.observe({
        conversationId: 'first',
        operationId: 'first-observe',
        authorityRevision: '0',
      }),
    ).toEqual(result);
    expect(calls).toBe(before);
    const reflected = await service.reflect({
      conversationId: 'first',
      operationId: 'first-reflect',
      authorityRevision: '0',
    });
    expect(reflected.reflected).toBe(true);
    expect(reflected.snapshot.current?.generation).toBeGreaterThan(0);
    await service.reviseAuthority({
      conversationId: 'first',
      operationId: 'forget-tea',
      expectedRevision: '0',
      revision: '1',
      excludedMessageIds: ['first-source'],
      correctedWorkingMemory: null,
    });
    expect((await service.inspect('first')).current).toBeNull();
    expect((await service.inspect('first')).workingMemory).toBeNull();
    expect((await service.context('first')).messages).toHaveLength(0);
    expect((await service.recall({ conversationId: 'first' })).messages).toHaveLength(0);
    expect((await service.operation('first', 'first-observe'))?.status).toBe('superseded');
    await expect(
      service.observe({ conversationId: 'first', operationId: 'stale', authorityRevision: '0' }),
    ).rejects.toThrow('VICT_MEMORY_AUTHORITY_CHANGED');
    const retained = await hosted.store.readNativeMemory(
      mastraThreadIdForConversation('first'),
      resourceId,
      async () =>
        (await hosted.store.getStore('memory'))!.listMessages({
          threadId: mastraThreadIdForConversation('first'),
          perPage: false,
        }),
    );
    expect(retained.messages).toHaveLength(1);
  });
  it('reconciles a durable prepared checkpoint without repeating inference after publication rollback', async () => {
    await seed('second');
    const service = memory();
    const domain = (await hosted.store.getStore('memory'))!;
    const original = domain.updateResource.bind(domain);
    let fail = true;
    domain.updateResource = async (args) => {
      if (fail) {
        fail = false;
        throw new Error('SYNTHETIC_PUBLICATION_FAULT');
      }
      return original(args);
    };
    try {
      await expect(
        service.observe({
          conversationId: 'second',
          operationId: 'prepared',
          authorityRevision: '1',
        }),
      ).rejects.toThrow('VICT_MEMORY_OUTCOME_UNKNOWN');
    } finally {
      domain.updateResource = original;
    }
    const operation = await service.operation('second', 'prepared');
    expect(operation?.status).toBe('prepared');
    expect((await service.inspect('second')).current).toBeNull();
    expect((await service.inspect('second')).workingMemory).toBeNull();
    const before = calls;
    const recovered = await service.reconcile({
      conversationId: 'second',
      operationId: 'prepared',
      authorityRevision: '1',
    });
    expect(recovered.disposition).toBe('completed');
    expect(recovered.result?.snapshot.workingMemory).toContain('Tea');
    expect(calls).toBe(before);
  });
  it('revises authority while an old model is running and blocks its checkpoint/publication', async () => {
    await seed('third');
    const service = memory();
    let release!: () => void;
    block = new Promise((resolve) => (release = resolve));
    let began!: () => void;
    const started = new Promise<void>((resolve) => (began = resolve));
    announce = began;
    const pending = service.observe({
      conversationId: 'third',
      operationId: 'old-job',
      authorityRevision: '1',
    });
    await started;
    await service.reviseAuthority({
      conversationId: 'third',
      operationId: 'correct',
      expectedRevision: '1',
      revision: '2',
      excludedMessageIds: ['first-source', 'second-source', 'third-source'],
      correctedWorkingMemory: '# Preferences\n- Coffee',
    });
    release();
    block = undefined;
    announce = undefined;
    await expect(pending).rejects.toThrow('VICT_MEMORY_AUTHORITY_CHANGED');
    expect((await service.inspect('third')).current).toBeNull();
    expect((await service.inspect('second')).current).toBeNull();
    expect((await service.inspect('second')).workingMemory).toContain('Coffee');
    expect(JSON.stringify(await service.context('third'))).not.toContain('I like tea');
    expect(
      (
        await service.reconcile({
          conversationId: 'third',
          operationId: 'old-job',
          authorityRevision: '1',
        })
      ).disposition,
    ).toBe('superseded');
  });
  it('protects an owner Working Memory override and purges only invalidated derived copies', async () => {
    const service = memory();
    await seed('fourth', 'I enjoy walking.');
    const result = await service.observe({
      conversationId: 'fourth',
      operationId: 'new-authority',
      authorityRevision: '2',
    });
    expect(result.snapshot.workingMemory).toContain('Coffee');
    expect(result.snapshot.workingMemoryOverride).toContain('Coffee');
    const purged = (await service.purgeInvalidated({
      conversationId: 'fourth',
      operationId: 'purge-old',
      authorityRevision: '2',
    })) as any;
    expect(purged.authorityRevision).toBe('2');
    expect(purged.observations).toBeGreaterThan(0);
    expect((await service.inspect('fourth')).current).not.toBeNull();
    const underlying = await hosted.store.readNativeMemory(
      mastraThreadIdForConversation('first'),
      resourceId,
      async () => {
        const domain = (await hosted.store.getStore('memory'))!;
        return {
          om: await domain.getObservationalMemory(
            mastraThreadIdForConversation('first'),
            resourceId,
          ),
          messages: await domain.listMessages({
            threadId: mastraThreadIdForConversation('first'),
            perPage: false,
          }),
        };
      },
    );
    expect(underlying.om).toBeNull();
    expect(underlying.messages.messages).toHaveLength(1);
    await expect(
      service.reviseAuthority({
        conversationId: 'fourth',
        operationId: 'reused-revision',
        expectedRevision: '2',
        revision: '1',
        excludedMessageIds: [],
        correctedWorkingMemory: null,
      }),
    ).rejects.toThrow();
    expect((await service.authority('fourth')).revision).toBe('2');
  });

  it('closes scratch on failure, records a safe retry and preserves the protected override on retry', async () => {
    await seed('fifth');
    const service = memory();
    const closed: NativeScratchSqlite[] = [];
    const original = NativeScratchSqlite.prototype.close;
    const spy = vi.spyOn(NativeScratchSqlite.prototype, 'close').mockImplementation(function (
      this: NativeScratchSqlite,
    ) {
      original.call(this);
      closed.push(this);
    });
    rejectModel = true;
    try {
      await expect(
        service.observe({
          conversationId: 'fifth',
          operationId: 'retry-safe',
          authorityRevision: '2',
        }),
      ).rejects.toThrow('VICT_MEMORY_RETRYABLE');
    } finally {
      rejectModel = false;
      spy.mockRestore();
    }
    expect(closed.length).toBeGreaterThan(0);
    expect(closed.every((client) => client.closed)).toBe(true);
    await expect(closed[0]!.execute('SELECT 1')).rejects.toThrow('VICT_MEMORY_STAGE_CLOSED');
    expect((await service.operation('fifth', 'retry-safe'))?.status).toBe('retryable');
    const retried = await service.observe({
      conversationId: 'fifth',
      operationId: 'retry-safe',
      authorityRevision: '2',
    });
    expect(retried.observed).toBe(true);
    expect(retried.snapshot.workingMemory).toContain('Coffee');
  });
  it('preserves committed completion when the publication acknowledgment is lost', async () => {
    await seed('sixth');
    const service = memory();
    const original = hosted.store.nativeAtomic.bind(hosted.store);
    let publication = 0;
    hosted.store.nativeAtomic = async (authority, work) => {
      const result = await original(authority, work);
      if (++publication === 2) throw new Error('SYNTHETIC_LOST_COMMIT_ACK');
      return result;
    };
    try {
      const result = await service.observe({
        conversationId: 'sixth',
        operationId: 'lost-ack',
        authorityRevision: '2',
      });
      expect(result.observed).toBe(true);
      expect((await service.operation('sixth', 'lost-ack'))?.status).toBe('completed');
    } finally {
      hosted.store.nativeAtomic = original;
    }
    const before = calls;
    expect(
      (
        await service.reconcile({
          conversationId: 'sixth',
          operationId: 'lost-ack',
          authorityRevision: '2',
        })
      ).disposition,
    ).toBe('completed');
    expect(calls).toBe(before);
  });
});
