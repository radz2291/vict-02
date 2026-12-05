import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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
  sanitizeToolName,
} from '@victframework/mastra';

const connectionString = process.env.VICT_TEST_DATABASE_URL;
const tls = process.env.VICT_TEST_CA_FILE
  ? { ca: readFileSync(process.env.VICT_TEST_CA_FILE, 'utf8') }
  : 'disable-loopback-only';
assert.ok(
  connectionString,
  'VICT_TEST_DATABASE_URL is required: this is a real PostgreSQL proof, not a skipped suite',
);

test('concurrent hosted close calls share the same pending SQL drain', async (t) => {
  const c = await composition(t);
  const memory = await c.hosted.store.getStore('memory');
  const handle = await c.hosted.coordinator.beginTurn('vict-conv-drain', 'vict-actor-alice');
  const blocker = await c.operational.coordination.pool.connect();
  let work = Promise.resolve();
  let firstClose, secondClose;
  try {
    await blocker.query('BEGIN');
    await blocker.query(`LOCK TABLE "${c.schemaName}".mastra_threads IN ACCESS EXCLUSIVE MODE`);
    work = handle
      .run(() => memory.saveThread({ thread: thread('vict-conv-drain', 'alice') }))
      .catch(() => undefined);
    let blocked = false;
    const deadline = performance.now() + 5_000;
    while (performance.now() < deadline) {
      const waiting = await c.operational.coordination.pool.query(
        "SELECT 1 FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND wait_event_type='Lock' AND query LIKE $1",
        [`%${c.schemaName}%`],
      );
      if (waiting.rowCount) {
        blocked = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(blocked, true);
    firstClose = c.hosted.close();
    secondClose = c.hosted.close();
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
    assert.equal(firstClose, secondClose);
    assert.equal(firstDone, false);
    assert.equal(secondDone, false);
  } finally {
    await blocker.query('ROLLBACK').catch(() => undefined);
    blocker.release();
    await Promise.allSettled([work, firstClose, secondClose]);
    await handle.release();
  }
});

function activation(helper) {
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
    ...(helper
      ? [{ kind: 'helper-tool', id: helper.id, revision: helper.revision, definition: helper }]
      : []),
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
    ...(helper ? { helperTools: [{ id: helper.id, revision: helper.revision }] } : {}),
    adapter: MASTRA_POSTGRES_ADAPTER_COMPATIBILITY,
  });
  return registry.activateAgentProfile({ id: 'agent.example', revision: '1' });
}

async function composition(t, options = {}) {
  const schemaName = `mastra_pack_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
  const schema = `oper_pack_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
  const namespace = 'installed-consumer';
  const operational = await createPostgresStores({
    connectionString,
    namespace,
    schema,
    tls,
    migrate: true,
    maxConnections: 3,
  });
  const records = [];
  const logger = new MastraSanitizedLogger((record) => records.push(record));
  const hosted = await createPostgresMastraStore({
    coordination: operational.coordination,
    schemaName,
    migration: 'apply',
    leaseMs: options.leaseMs ?? 30_000,
    logger,
  });
  const additional = [];
  t.after(async () => {
    for (const store of additional) await store.close?.();
    await hosted.close();
    await operational.coordination.pool.query(`DROP SCHEMA "${schemaName}" CASCADE`);
    await operational.coordination.pool.query(`DROP SCHEMA "${schema}" CASCADE`);
    await operational.dispose();
  });
  return { operational, hosted, records, logger, schemaName, schema, namespace, additional };
}

async function withThread(hosted, threadId, actor, operation) {
  const handle = await hosted.coordinator.beginTurn(threadId, `vict-actor-${actor}`);
  try {
    return await handle.run(operation);
  } finally {
    await handle.release();
  }
}

function thread(id, actor, createdAt = new Date()) {
  return {
    id,
    resourceId: `vict-actor-${actor}`,
    title: 'Example conversation',
    createdAt,
    updatedAt: createdAt,
  };
}

test('packed Mastra profile pins compatible dependencies and preserves local identity', async () => {
  assert.equal((await verifyMastraPostgresCompatibility()).ok, true);
  assert.equal(MASTRA_ADAPTER_COMPATIBILITY.revision, '6');
  assert.equal(MASTRA_POSTGRES_ADAPTER_COMPATIBILITY.runtimePackages['@mastra/pg'], '1.22.3');
});

test('packed offline conversation persists through reopen and actor-scoped export/deletion', async (t) => {
  const c = await composition(t);
  const pinned = activation();
  const agent = MastraProductAgent.create(pinned, {
    store: c.hosted.store,
    threadCoordinator: c.hosted.coordinator,
    modelFactory: () =>
      createDeterministicOfflineModel({
        script: { hello: { kind: 'text', text: 'Generic offline response' } },
      }),
    tracing: { sampling: { type: 'never' } },
  });
  const outcome = await agent.runTurn(
    { actorId: 'alice', threadId: 'vict-conv-alpha', turnId: 'turn-one', input: 'hello' },
    { activation: pinned },
  );
  assert.equal(outcome.status, 'completed');
  assert.equal(outcome.text, 'Generic offline response');
  assert.equal(outcome.events.at(-1).kind, 'response.completed');
  assert.deepEqual(
    outcome.events.map((event) => event.seq),
    outcome.events.map((_, i) => i + 1),
  );
  await agent.flush();
  const reopened = await createPostgresMastraStore({
    coordination: c.operational.coordination,
    schemaName: c.schemaName,
    migration: 'verify',
    logger: c.logger,
  });
  c.additional.push(reopened);
  const exported = await new MastraConversationExportPort({
    store: reopened.store,
    threadCoordinator: reopened.coordinator,
    actorId: 'alice',
  }).exportConversationThread('alpha');
  assert.ok(exported.messages.some((message) => message.text === 'Generic offline response'));
  await assert.rejects(
    new MastraConversationExportPort({
      store: reopened.store,
      threadCoordinator: reopened.coordinator,
      actorId: 'bob',
    }).exportConversationThread('alpha'),
    { code: 'VICT_AGENT_THREAD_ACTOR_MISMATCH' },
  );
  const deletion = createGovernedMemoryDeletionPort({ store: reopened.store, actorId: 'alice' });
  assert.equal((await deletion.deletionPort.deleteConversationThread('alpha')).deleted, true);
  await assert.rejects(c.hosted.coordinator.beginTurn('vict-conv-alpha', 'vict-actor-alice'), {
    code: 'VICT_AGENT_THREAD_FENCED',
  });
  assert.equal(
    (
      await c.operational.coordination.pool.query(
        `SELECT count(*)::int AS count FROM "${c.schemaName}".mastra_messages`,
      )
    ).rows[0].count,
    0,
  );
  assert.ok(!JSON.stringify(c.records).includes('Generic offline response'));
});

test('packed factory rejects unsafe composition and namespace reuse before model execution', async (t) => {
  const c = await composition(t);
  let invoked = false;
  assert.throws(() =>
    MastraProductAgent.create(activation(), {
      store: c.hosted.store,
      threadCoordinator: new MastraThreadCoordinator(),
      modelFactory: () => {
        invoked = true;
      },
    }),
  );
  assert.equal(invoked, false);
  await assert.rejects(
    createPostgresMastraStore({
      coordination: c.operational.coordination,
      schemaName: c.schema,
      migration: 'apply',
    }),
    { code: 'VICT_MASTRA_POSTGRES_CONFIG_INVALID' },
  );
  const other = await createPostgresStores({
    connectionString,
    namespace: 'other-owner',
    schema: c.schema,
    tls,
    migrate: true,
  });
  try {
    await assert.rejects(
      createPostgresMastraStore({
        coordination: other.coordination,
        schemaName: c.schemaName,
        migration: 'verify',
        logger: c.logger,
      }),
      { code: 'VICT_MASTRA_POSTGRES_SCHEMA_MISMATCH' },
    );
  } finally {
    await other.dispose();
  }
});

test('packed mutation guard rejects cross-thread writes and delayed persistence after tombstone', async (t) => {
  const c = await composition(t);
  const memory = await c.hosted.store.getStore('memory');
  const handle = await c.hosted.coordinator.beginTurn('vict-conv-owned', 'vict-actor-alice');
  await handle.run(() => memory.saveThread({ thread: thread('vict-conv-owned', 'alice') }));
  await assert.rejects(
    handle.run(() => memory.saveThread({ thread: thread('vict-conv-foreign', 'alice') })),
  );
  let resume;
  const barrier = new Promise((resolve) => {
    resume = resolve;
  });
  const pending = handle
    .run(async () => {
      await barrier;
      await memory.updateThread({ id: 'vict-conv-owned', title: 'STALE_CANARY', metadata: {} });
    })
    .then(
      () => 'unexpected-success',
      () => 'fenced',
    );
  const deletion = createGovernedMemoryDeletionPort({ store: c.hosted.store, actorId: 'alice' });
  await deletion.deletionPort.deleteConversationThread('owned');
  resume();
  assert.equal(await pending, 'fenced');
  await handle.release();
  await assert.rejects(memory.saveThread({ thread: thread('vict-conv-owned', 'alice') }));
  assert.ok(!JSON.stringify(c.records).includes('STALE_CANARY'));
});

test('packed export includes messages past upstream default pagination', async (t) => {
  const c = await composition(t);
  const memory = await c.hosted.store.getStore('memory');
  await withThread(c.hosted, 'vict-conv-many', 'alice', async () => {
    await memory.saveThread({ thread: thread('vict-conv-many', 'alice') });
    await memory.saveMessages({
      messages: Array.from({ length: 63 }, (_, index) => ({
        id: `message-${index}`,
        threadId: 'vict-conv-many',
        resourceId: 'vict-actor-alice',
        role: index % 2 ? 'assistant' : 'user',
        content: { format: 2, parts: [{ type: 'text', text: `message ${index}` }] },
        createdAt: new Date(1_000 + index),
      })),
    });
  });
  const exported = await new MastraConversationExportPort({
    store: c.hosted.store,
    threadCoordinator: c.hosted.coordinator,
    actorId: 'alice',
  }).exportConversationThread('many');
  assert.equal(exported.messages.length, 63);
  assert.equal(exported.messages.at(-1).text, 'message 62');
});

test('packed actor retention expires only the selected actor and leaves a persistent fence', async (t) => {
  const c = await composition(t);
  const memory = await c.hosted.store.getStore('memory');
  for (const actor of ['alice', 'bob'])
    await withThread(c.hosted, `vict-conv-${actor}`, actor, () =>
      memory.saveThread({ thread: thread(`vict-conv-${actor}`, actor, new Date(0)) }),
    );
  const pruned = await executeMemoryPrune({
    store: c.hosted.store,
    actorId: 'alice',
    retention: { threadsMaxAgeMs: 1_000 },
  });
  assert.equal(pruned.tables.find((entry) => entry.table === 'threads').deleted, 1);
  const remaining = await c.operational.coordination.pool.query(
    `SELECT id FROM "${c.schemaName}".mastra_threads`,
  );
  assert.deepEqual(
    remaining.rows.map((row) => row.id),
    ['vict-conv-bob'],
  );
  await assert.rejects(c.hosted.coordinator.beginTurn('vict-conv-alice', 'vict-actor-alice'), {
    code: 'VICT_AGENT_THREAD_FENCED',
  });
});

test('packed logger records actual provider, malformed-argument and database failures without canaries', async (t) => {
  const c = await composition(t);
  const consoleRecords = [];
  for (const name of ['error', 'warn', 'info', 'debug']) {
    const original = console[name].bind(console);
    t.mock.method(console, name, (...args) => {
      consoleRecords.push(args);
      original(...args);
    });
  }
  let helperCalls = 0;
  const io = {
    id: 'io.echo',
    revision: '1',
    jsonSchema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
      additionalProperties: false,
    },
    parse(value) {
      return typeof value?.text === 'string'
        ? { ok: true, value }
        : {
            ok: false,
            issues: [{ path: 'MALFORMED_PATH_CANARY', message: 'MALFORMED_ISSUE_CANARY' }],
          };
    },
  };
  const helper = {
    id: 'helper.echo',
    revision: '1',
    effect: 'pure',
    description: 'Echo a text value.',
    input: io,
    output: io,
    execute(value) {
      helperCalls += 1;
      return value;
    },
  };
  const pinned = activation(helper);
  const agent = MastraProductAgent.create(pinned, {
    store: c.hosted.store,
    threadCoordinator: c.hosted.coordinator,
    modelFactory: () =>
      createDeterministicOfflineModel({
        script: {
          fail: { kind: 'throw', message: 'PROVIDER_SECRET_CANARY' },
          malformed: {
            kind: 'tool-call',
            toolName: sanitizeToolName(helper.id),
            args: { text: 42, credential: 'ARGUMENT_SECRET_CANARY' },
            thenText: 'Malformed input was rejected',
          },
        },
      }),
    tracing: { sampling: { type: 'never' } },
  });
  const outcome = await agent.runTurn(
    { actorId: 'alice', threadId: 'vict-conv-fail', turnId: 'failure', input: 'fail' },
    { activation: pinned },
  );
  assert.equal(outcome.status, 'failed');
  assert.ok(c.records.some((record) => record.code === 'VICT_MASTRA_FAILURE'));
  const malformed = await agent.runTurn(
    { actorId: 'alice', threadId: 'vict-conv-malformed', turnId: 'malformed', input: 'malformed' },
    { activation: pinned },
  );
  assert.equal(helperCalls, 0);
  assert.ok(malformed.events.some((event) => event.kind === 'tool.failed'));
  const beforeDatabaseFailure = c.records.length;
  await c.operational.coordination.pool.query(
    `CREATE FUNCTION "${c.schemaName}".vict_test_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'DATABASE_SECRET_CANARY'; END $$`,
  );
  await c.operational.coordination.pool.query(
    `CREATE TRIGGER zz_vict_test_failure BEFORE UPDATE ON "${c.schemaName}".mastra_threads FOR EACH ROW EXECUTE FUNCTION "${c.schemaName}".vict_test_failure()`,
  );
  const memory = await c.hosted.store.getStore('memory');
  await assert.rejects(
    withThread(c.hosted, 'vict-conv-malformed', 'alice', () =>
      memory.updateThread({ id: 'vict-conv-malformed', title: 'unchanged', metadata: {} }),
    ),
  );
  assert.ok(
    c.records.slice(beforeDatabaseFailure).some((record) => record.code === 'VICT_MASTRA_FAILURE'),
  );
  assert.ok(
    !JSON.stringify({ outcome, malformed, logs: c.records, consoleRecords }).includes(
      'SECRET_CANARY',
    ),
  );
  assert.ok(!JSON.stringify(c.records).includes('CANARY'));
  await agent.flush();
});
