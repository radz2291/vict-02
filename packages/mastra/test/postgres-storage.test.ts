import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { AgentProfileRegistry } from '@victframework/runtime';
import { createPostgresStores } from '@victframework/store-postgres';
import {
  createPostgresMastraStore,
  createDeterministicOfflineModel,
  createGovernedMemoryDeletionPort,
  MastraConversationExportPort,
  MastraProductAgent,
  MastraThreadCoordinator,
  MastraSanitizedLogger,
  MASTRA_POSTGRES_ADAPTER_COMPATIBILITY,
  MASTRA_ADAPTER_COMPATIBILITY,
  verifyMastraPostgresCompatibility,
  executeMemoryPrune,
  type MastraSafeLogRecord,
  type DedicatedPostgresMastraStore,
} from '../src/index.js';

const connectionString = process.env['VICT_TEST_DATABASE_URL'];
const tls = process.env.VICT_TEST_CA_FILE
  ? { ca: readFileSync(process.env.VICT_TEST_CA_FILE, 'utf8') }
  : 'disable-loopback-only';
const schemas: string[] = [];
const stores: Awaited<ReturnType<typeof createPostgresStores>>[] = [];
const compositions: DedicatedPostgresMastraStore[] = [];

export function hostedOfflineActivation() {
  const registry = new AgentProfileRegistry({ resolveCapabilityRevision: () => true });
  registry.installArtifacts([
    {
      kind: 'instructions',
      id: 'instructions.example',
      revision: '1',
      text: 'Give the deterministic response.',
    },
    {
      kind: 'memory-policy',
      id: 'memory.example',
      revision: '1',
      config: { lastMessages: 10, workingMemory: { enabled: false }, semanticRecall: false },
    },
  ]);
  registry.registerProfile({
    schema: 'vict.agent-profile@1',
    id: 'agent.example',
    revision: '1',
    instructions: { id: 'instructions.example', revision: '1' },
    modelProfile: {
      id: 'model.offline',
      revision: '1',
      routerModel: 'offline-fixture/deterministic-1',
      provider: 'offline-fixture',
    },
    generation: { temperature: 0, maxOutputTokens: 128 },
    turnPolicy: { maxSteps: 2, maxToolCalls: 2, onLimit: 'fail-closed' },
    memoryPolicy: { id: 'memory.example', revision: '1' },
    adapter: MASTRA_POSTGRES_ADAPTER_COMPATIBILITY,
  });
  return registry.activateAgentProfile({ id: 'agent.example', revision: '1' });
}

async function compose(leaseMs = 30_000) {
  const namespace = `mastra-test-${randomUUID()}`;
  const schemaName = `mastra_test_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
  const operationalSchema = `mastra_ops_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
  schemas.push(schemaName, operationalSchema);
  const operational = await createPostgresStores({
    connectionString: connectionString!,
    namespace,
    schema: operationalSchema,
    tls,
    migrate: true,
    maxConnections: 3,
  });
  stores.push(operational);
  const logs: MastraSafeLogRecord[] = [];
  const hosted = await createPostgresMastraStore({
    coordination: operational.coordination,
    schemaName,
    migration: 'apply',
    leaseMs,
    logger: new MastraSanitizedLogger((record) => logs.push(record)),
  });
  compositions.push(hosted);
  return { operational, hosted, logs, schemaName, namespace };
}

afterAll(async () => {
  for (const composition of compositions) await composition.close().catch(() => undefined);
  const pool = stores[0]?.coordination.pool;
  if (pool) for (const schema of schemas) await pool.query(`DROP SCHEMA "${schema}" CASCADE`);
  for (const store of stores) await store.dispose();
});

describe('PostgreSQL profile configuration and identity', () => {
  it('keeps the supported local identity separate from hosted execution', () => {
    expect(MASTRA_ADAPTER_COMPATIBILITY.revision).toBe('6');
    expect(MASTRA_POSTGRES_ADAPTER_COMPATIBILITY.revision).toBe('7-postgres');
    expect(MASTRA_POSTGRES_ADAPTER_COMPATIBILITY.runtimePackages['@mastra/pg']).toBe('1.22.3');
  });
  it('qualifies the exact installed dependency combination', async () => {
    expect((await verifyMastraPostgresCompatibility()).ok).toBe(true);
  });
  it('rejects unsafe schema configuration before opening or changing a database', async () => {
    await expect(
      createPostgresMastraStore({
        schemaName: 'public',
        migration: 'apply',
        coordination: undefined!,
      }),
    ).rejects.toMatchObject({ code: 'VICT_MASTRA_POSTGRES_CONFIG_INVALID' });
  });
});

describe.skipIf(!connectionString)('real PostgreSQL Mastra fenced persistence', () => {
  it.each([
    ['turn', 'actor'],
    ['deletion', 'actor'],
    ['turn', 'claim'],
    ['deletion', 'claim'],
  ] as const)(
    'close drains a pending %s %s lookup and refuses post-close admission',
    async (kind, phase) => {
      const { operational, hosted, schemaName, namespace } = await compose();
      const operationalSchema = operational.coordination.schemaName;
      const blocker = await operational.coordination.pool.connect();
      let callbackRan = false,
        closed = false;
      let racedHandle: { release(): void | Promise<void> } | undefined;
      let pending: Promise<{ accepted: boolean; error?: unknown }> | undefined;
      let closing: Promise<void> | undefined;
      try {
        await blocker.query('BEGIN');
        const blockedSchema = phase === 'actor' ? schemaName : operationalSchema;
        const blockedTable = phase === 'actor' ? 'mastra_threads' : 'coordination';
        await blocker.query(
          `LOCK TABLE "${blockedSchema}"."${blockedTable}" IN ACCESS EXCLUSIVE MODE`,
        );
        const acquisition =
          kind === 'turn'
            ? hosted.coordinator
                .beginTurn('vict-conv-admission', 'vict-actor-alice')
                .then((handle) => {
                  racedHandle = handle;
                })
            : hosted.coordinator.withDeletion(
                'vict-conv-admission',
                'vict-actor-alice',
                async () => {
                  callbackRan = true;
                },
              );
        pending = acquisition.then(
          () => ({ accepted: true }),
          (error: unknown) => ({ accepted: false, error }),
        );
        let blocked = false;
        const deadline = performance.now() + 5_000;
        while (performance.now() < deadline) {
          const waiting = await operational.coordination.pool.query(
            "SELECT 1 FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND wait_event_type='Lock' AND query LIKE $1",
            [`%${blockedSchema}%`],
          );
          if (waiting.rowCount) {
            blocked = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(blocked).toBe(true);
        closing = hosted.close();
        void closing.then(
          () => {
            closed = true;
          },
          () => {
            closed = true;
          },
        );
        await new Promise((resolve) => setImmediate(resolve));
        expect(closed).toBe(false);
        await blocker.query('ROLLBACK');
        const result = await pending;
        await closing;
        expect(result.accepted).toBe(false);
        expect(result.error).toMatchObject({ code: 'VICT_MASTRA_POSTGRES_CLOSED' });
        expect(callbackRan).toBe(false);
        const remaining = await operational.coordination.pool.query(
          `SELECT owner_id, deleted FROM "${operationalSchema}".coordination WHERE namespace=$1`,
          [namespace],
        );
        expect(remaining.rows.every((row) => row.owner_id === null)).toBe(true);
        if (phase === 'actor') expect(remaining.rowCount).toBe(0);
        else {
          expect(remaining.rowCount).toBe(1);
          expect(remaining.rows[0].deleted).toBe(kind === 'deletion');
        }
      } finally {
        await blocker.query('ROLLBACK').catch(() => undefined);
        blocker.release();
        await Promise.allSettled([pending, closing]);
        await racedHandle?.release();
      }
    },
    20_000,
  );

  it('concurrent close callers await the same stalled-SQL drain', async () => {
    const { operational, hosted, schemaName } = await compose();
    const memory = (await hosted.store.getStore('memory'))!;
    const handle = await hosted.coordinator.beginTurn('vict-conv-drain', 'vict-actor-alice');
    const blocker = await operational.coordination.pool.connect();
    let work: Promise<unknown> = Promise.resolve();
    let firstClose: Promise<void> | undefined;
    let secondClose: Promise<void> | undefined;
    try {
      await blocker.query('BEGIN');
      await blocker.query(`LOCK TABLE "${schemaName}".mastra_threads IN ACCESS EXCLUSIVE MODE`);
      work = handle
        .run(() =>
          memory.saveThread({
            thread: {
              id: 'vict-conv-drain',
              resourceId: 'vict-actor-alice',
              title: 'Drain probe',
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          }),
        )
        .catch(() => undefined);
      let blocked = false;
      const deadline = performance.now() + 5_000;
      while (performance.now() < deadline) {
        const waiting = await operational.coordination.pool.query(
          "SELECT 1 FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND wait_event_type='Lock' AND query LIKE $1",
          [`%${schemaName}%`],
        );
        if (waiting.rowCount) {
          blocked = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(blocked).toBe(true);
      firstClose = hosted.close();
      secondClose = hosted.close();
      let firstDone = false,
        secondDone = false;
      void firstClose.then(
        () => {
          firstDone = true;
        },
        () => {
          firstDone = true;
        },
      );
      void secondClose.then(
        () => {
          secondDone = true;
        },
        () => {
          secondDone = true;
        },
      );
      await new Promise((resolve) => setImmediate(resolve));
      expect(firstClose).toBe(secondClose);
      expect(firstDone).toBe(false);
      expect(secondDone).toBe(false);
    } finally {
      await blocker.query('ROLLBACK').catch(() => undefined);
      blocker.release();
      await Promise.allSettled([work, firstClose, secondClose]);
      await handle.release();
    }
  }, 20_000);

  it('runs an offline conversation, exports by actor, reopens and deletes without resurrection', async () => {
    const { operational, hosted, logs, schemaName } = await compose();
    const activation = hostedOfflineActivation();
    const agent = MastraProductAgent.create(activation, {
      store: hosted.store,
      threadCoordinator: hosted.coordinator,
      modelFactory: () =>
        createDeterministicOfflineModel({
          script: { hello: { kind: 'text', text: 'offline answer' } },
        }),
      tracing: { sampling: { type: 'never' } },
    });
    const outcome = await agent.runTurn(
      { turnId: 'one', actorId: 'alice', threadId: 'vict-conv-notes', input: 'hello' },
      { activation },
    );
    expect(outcome.status).toBe('completed');
    expect(outcome.text).toBe('offline answer');
    await agent.flush();
    const reopened = await createPostgresMastraStore({
      coordination: operational.coordination,
      schemaName,
      migration: 'verify',
      logger: new MastraSanitizedLogger((record) => logs.push(record)),
    });
    compositions.push(reopened);
    const exported = await new MastraConversationExportPort({
      store: reopened.store,
      actorId: 'alice',
      threadCoordinator: reopened.coordinator,
    }).exportConversationThread('notes');
    expect(exported?.messages.some((message) => message.text === 'offline answer')).toBe(true);
    await expect(
      new MastraConversationExportPort({
        store: reopened.store,
        actorId: 'bob',
        threadCoordinator: reopened.coordinator,
      }).exportConversationThread('notes'),
    ).rejects.toMatchObject({ code: 'VICT_AGENT_THREAD_ACTOR_MISMATCH' });
    const deletion = createGovernedMemoryDeletionPort({ store: reopened.store, actorId: 'alice' });
    expect((await deletion.deletionPort.deleteConversationThread('notes')).deleted).toBe(true);
    await expect(
      hosted.coordinator.beginTurn('vict-conv-notes', 'vict-actor-alice'),
    ).rejects.toMatchObject({ code: 'VICT_AGENT_THREAD_FENCED' });
    const remaining = await operational.coordination.pool.query(
      `SELECT count(*)::int AS count FROM "${schemaName}".mastra_messages`,
    );
    expect(remaining.rows[0].count).toBe(0);
    expect(JSON.stringify(logs)).not.toContain('offline answer');
  }, 30_000);

  it('rejects an unfenced hosted/local coordinator combination before invoking a model', async () => {
    const { hosted } = await compose();
    let invoked = false;
    expect(() =>
      MastraProductAgent.create(hostedOfflineActivation(), {
        store: hosted.store,
        threadCoordinator: new MastraThreadCoordinator(),
        modelFactory: () => {
          invoked = true;
          return undefined;
        },
      }),
    ).toThrow();
    expect(invoked).toBe(false);
  });

  it('prevents delayed SQL after takeover/deletion and refuses cross-thread mutation', async () => {
    const { hosted } = await compose();
    const domain = (await hosted.store.getStore('memory'))!;
    const handle = await hosted.coordinator.beginTurn('vict-conv-a', 'vict-actor-alice');
    await handle.run(() =>
      domain.saveThread({
        thread: {
          id: 'vict-conv-a',
          resourceId: 'vict-actor-alice',
          title: 'a',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      }),
    );
    await expect(
      handle.run(() =>
        domain.saveThread({
          thread: {
            id: 'vict-conv-b',
            resourceId: 'vict-actor-alice',
            title: 'b',
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        }),
      ),
    ).rejects.toThrow();
    let continueLate!: () => void;
    const barrier = new Promise<void>((resolve) => {
      continueLate = resolve;
    });
    const late = handle.run(async () => {
      await barrier;
      return domain.updateThread({ id: 'vict-conv-a', title: 'STALE_CANARY', metadata: {} });
    });
    const observedLate = late.catch((error: unknown) => error);
    const deletion = createGovernedMemoryDeletionPort({ store: hosted.store, actorId: 'alice' });
    await deletion.deletionPort.deleteConversationThread('a');
    continueLate();
    expect(await observedLate).toBeInstanceOf(Error);
    await handle.release();
    await expect(
      domain.saveThread({
        thread: {
          id: 'vict-conv-a',
          resourceId: 'vict-actor-alice',
          title: 'unscoped',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      }),
    ).rejects.toThrow();
  });

  it('prunes only the explicit actor and leaves a durable tombstone for expired threads', async () => {
    const { hosted, operational, schemaName } = await compose();
    const domain = (await hosted.store.getStore('memory'))!;
    for (const actor of ['alice', 'bob']) {
      const handle = await hosted.coordinator.beginTurn(
        `vict-conv-${actor}`,
        `vict-actor-${actor}`,
      );
      try {
        await handle.run(() =>
          domain.saveThread({
            thread: {
              id: `vict-conv-${actor}`,
              resourceId: `vict-actor-${actor}`,
              title: actor,
              createdAt: new Date(0),
              updatedAt: new Date(0),
            },
          }),
        );
      } finally {
        await handle.release();
      }
    }
    const pruned = await executeMemoryPrune({
      store: hosted.store,
      actorId: 'alice',
      retention: { threadsMaxAgeMs: 1_000 },
    });
    expect(pruned.tables.find((table) => table.table === 'threads')?.deleted).toBe(1);
    const rows = await operational.coordination.pool.query(
      `SELECT id FROM "${schemaName}".mastra_threads`,
    );
    expect(rows.rows.map((row) => row.id)).toEqual(['vict-conv-bob']);
  });
});
