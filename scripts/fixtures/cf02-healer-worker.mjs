import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { closeSync, openSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SOURCE_SHA = 'a785811f75539041e2c3c21ed217386a25ca41a6149567d045d7724d0585caa6';
const MASTRA_PACK = 'packs/mastra-0.4.0-rc.1-vhost028-90b2de7c6515.tgz';
const MASTRA_KEY = 'node_modules/@victframework/mastra';
const PRODUCT = 'quellight_product_v1';
const input = 'Synthetic note for the CF02 fixture.';
const observation = '<observations>\nDate: 2026-12-05\n- 🔴 A synthetic user keeps a stable fixture note.\n</observations>';

/** Closed fixture bindings. The caller owns selection and any release approval. */
export const observerBindings = Object.freeze({
  unavailable: 'quellight.observer.fixture-unavailable@1',
  offline: 'quellight.observer.fixture-offline@1',
});

function reply(mastra, options, text) {
  const message = options.prompt.findLast(({ role }) => role === 'user');
  const key = typeof message?.content === 'string'
    ? message.content : message?.content?.find(({ type }) => type === 'text')?.text;
  assert.equal(typeof key, 'string');
  return mastra.createDeterministicOfflineModel({ script: { [key]: { kind: 'text', text } } });
}

export async function createFixtureObserver({ modules, mastra, binding }) {
  assert(Object.values(observerBindings).includes(binding), 'UNSUPPORTED_FIXTURE_OBSERVER');
  const { createMemoryJobProcessor } = await modules.ssrLoadModule('/src/lib/server/memory/worker.ts');
  let modelInvocations = 0;
  const invoke = async (method, options) => {
    modelInvocations++;
    return reply(mastra, options, observation)[method](options);
  };
  const process = createMemoryJobProcessor({
    modelFactory: async () => binding === observerBindings.unavailable ? undefined : () => ({
      specificationVersion: 'v2', provider: 'synthetic', modelId: 'cf02-observer', supportedUrls: {},
      doGenerate: options => invoke('doGenerate', options),
      doStream: options => invoke('doStream', options),
    }),
  });
  return Object.freeze({ binding, process, invocationCount: () => modelInvocations });
}

async function run(command, args, cwd, { log, step = 'COMMAND_FAILED' } = {}) {
  // pg_ctl's detached Windows postmaster must never inherit a piped stdio
  // handle: spawnSync would wait for that pipe to close after pg_ctl exits.
  const fd = log ? openSync(log, 'w') : undefined;
  let result;
  try {
    result = spawnSync(command, args, { cwd, windowsHide: true, timeout: 60_000,
      stdio: ['ignore', fd ?? 'ignore', fd ?? 'ignore'] });
  } finally { if (fd !== undefined) closeSync(fd); }
  assert.equal(result.status, 0, step + (result.error?.code ? ':' + result.error.code : ''));
}

async function linkDependencies(app, installed) {
  const lock = JSON.parse(await readFile(join(app, 'package-lock.json'), 'utf8')).packages;
  const baseline = JSON.parse(await readFile(join(installed, 'package-lock.json'), 'utf8')).packages;
  const installedLock = JSON.parse(await readFile(join(installed, 'node_modules', '.package-lock.json'), 'utf8')).packages;
  for (const [key, entry] of Object.entries(lock)) {
    if (!key || key === MASTRA_KEY) continue;
    assert.deepEqual(baseline[key], entry, 'LOCK_MISMATCH:' + key);
    // Optional packages absent from the OS-specific install are allowed only
    // when npm's lock explicitly marks them optional.
    if (!installedLock[key]) assert.equal(entry.optional, true, 'MISSING_DEPENDENCY:' + key);
    else {
      assert.equal(installedLock[key].version, entry.version, 'INSTALLED_VERSION_MISMATCH:' + key);
      assert.equal(installedLock[key].integrity, entry.integrity, 'INSTALLED_INTEGRITY_MISMATCH:' + key);
    }
  }

  const target = join(app, 'node_modules');
  const original = join(installed, 'node_modules');
  await mkdir(target);
  for (const entry of await readdir(original, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === '@victframework') continue;
    await symlink(join(original, entry.name), join(target, entry.name), 'junction');
  }
  const scope = join(target, '@victframework');
  await mkdir(scope);
  for (const entry of await readdir(join(original, '@victframework'))) {
    if (entry !== 'mastra') await symlink(join(original, '@victframework', entry), join(scope, entry), 'junction');
  }
  const packed = await readFile(join(app, MASTRA_PACK));
  const integrity = 'sha512-' + createHash('sha512').update(packed).digest('base64');
  assert.equal(integrity, lock[MASTRA_KEY].integrity, 'MASTRA_PACK_INTEGRITY_MISMATCH');
  const module = join(scope, 'mastra');
  await mkdir(module);
  await run('tar.exe', ['-xf', join(app, MASTRA_PACK), '-C', module, '--strip-components=1'], app,
    { step: 'MASTRA_UNPACK_FAILED' });
}

async function freePort() {
  const server = createServer();
  await new Promise((yes, no) => { server.once('error', no); server.listen(0, '127.0.0.1', yes); });
  const port = server.address().port;
  await new Promise((yes, no) => server.close(error => error ? no(error) : yes()));
  return port;
}

/** A hash-pinned exact-source local fixture; the runner passes no live credentials. */
export async function withFixtureDatabase({ sourceArchive, dependencyHost, pgBin, scratchParent }, work) {
  assert.equal(process.platform, 'win32');
  const source = await readFile(sourceArchive);
  assert.equal(createHash('sha256').update(source).digest('hex'), SOURCE_SHA, 'FIXTURE_SOURCE_MISMATCH');
  const scratch = await mkdtemp(join(scratchParent, 'CF02-Healer-'));
  const app = join(scratch, 'app');
  const pgData = join(scratch, 'db');
  await mkdir(app);
  await writeFile(join(scratch, 'cf02-healer-owned'), 'cf02-healer-worker@1\n', { flag: 'wx' });
  // Only the hash-pinned, known git archive is allowed into this owned scratch directory.
  await run('tar.exe', ['-xf', sourceArchive, '-C', app], app, { step: 'SOURCE_UNPACK_FAILED' });
  await linkDependencies(app, dependencyHost);
  await run(process.execPath, [join(app, 'node_modules/@sveltejs/kit/svelte-kit.js'), 'sync'], app,
    { log: join(scratch, 'svelte-sync.log'), step: 'SCRATCH_SVELTE_SYNC_FAILED' });

  const external = specifier => import(pathToFileURL(join(app, 'node_modules', specifier)).href);
  const { createServer: createViteServer } = await external('vite/dist/node/index.js');
  const postgresEntry = JSON.parse(await readFile(join(app, 'node_modules/@victframework/store-postgres/package.json'), 'utf8')).main;
  const mastraEntry = JSON.parse(await readFile(join(app, 'node_modules/@victframework/mastra/package.json'), 'utf8')).main;
  const { createIndexedPostgresStores } = await external('@victframework/store-postgres/' + postgresEntry);
  const { indexedSchemaStatements } = await external('@victframework/store-postgres/dist/operator.mjs');
  const { Client } = await external('pg/esm/index.mjs');
  const mastra = await external('@victframework/mastra/' + mastraEntry);

  let started = false, modules, stores, admin;
  try {
    modules = await createViteServer({
      root: app, cacheDir: join(scratch, 'vite-cache'), configFile: false, logLevel: 'error',
      server: { host: '127.0.0.1', middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', optimizeDeps: { noDiscovery: true },
    });
    const port = await freePort();
    await run(join(pgBin, 'initdb.exe'), ['-D', pgData, '-U', 'vict', '-A', 'trust', '--encoding=UTF8', '--locale=C', '--no-sync'], app,
      { log: join(scratch, 'init.log'), step: 'POSTGRES_INIT_FAILED' });
    await run(join(pgBin, 'pg_ctl.exe'), ['-D', pgData, '-l', join(scratch, 'pg.log'), '-o',
      '-h 127.0.0.1 -p ' + port + ' -c ssl=off', '-w', 'start'], app, { step: 'POSTGRES_START_FAILED' });
    started = true;
    const database = {
      connectionString: 'postgresql://vict@127.0.0.1:' + port + '/postgres',
      schema: 'quellight_ops_v1', namespace: 'quellight-v1', writerEpoch: 1,
      tls: 'disable-loopback-only', maxConnections: 3,
    };
    admin = new Client({ connectionString: database.connectionString });
    await admin.connect();
    await admin.query(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE ql_app_runtime;
      CREATE SCHEMA auth; CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid,not_after timestamptz)`);
    for (const sql of await indexedSchemaStatements(database.schema)) await admin.query(sql);
    await admin.query("INSERT INTO quellight_ops_v1.namespaces VALUES ('quellight-v1',1); INSERT INTO quellight_ops_v1.callback_admission VALUES ('quellight-v1')");
    const migrations = (await readdir(join(app, 'migrations'))).sort();
    for (const path of migrations.filter(path => path.endsWith('.sql') && !path.includes('wakeup'))) {
      await admin.query(await readFile(join(app, 'migrations', path), 'utf8'));
    }
    const openDatabase = () => createIndexedPostgresStores(database);
    stores = await openDatabase();
    for (const [schemaName, memoryProfile] of [
      ['quellight_memory_v1', undefined], ['quellight_memory_v2', 'native-thread-recoverable'],
    ]) {
      const memory = await mastra.createPostgresMastraStore({
        coordination: stores.coordination, schemaName, migration: 'apply', ...(memoryProfile ? { memoryProfile } : {}),
      });
      await memory.close();
    }
    return await work({ app, stores, modules, mastra, openDatabase });
  } finally {
    try { await modules?.close(); }
    finally {
      try { await Promise.all([stores?.close(), admin?.end()]); }
      finally {
        if (started) {
          await run(join(pgBin, 'pg_ctl.exe'), ['-D', pgData, '-m', 'fast', '-w', 'stop'], app, { step: 'POSTGRES_STOP_FAILED' });
        }
      }
    }
  }
}

export async function runWorkerBaseline({ evidence, ...fixture }) {
  const report = await withFixtureDatabase(fixture, exercise);
  const stamped = { ...report, sourceSha256: SOURCE_SHA };
  await writeFile(evidence, JSON.stringify(stamped, null, 2) + '\n', { flag: 'wx' });
  return stamped;
}

async function createHarness({ stores, modules, mastra, openDatabase }) {
  const { createConversationService } = await modules.ssrLoadModule('/src/lib/server/conversation/service.ts');
  const { createMemoryDispatcher } = await modules.ssrLoadModule('/src/lib/server/memory/dispatcher.ts');
  const { openQuellightMemory } = await modules.ssrLoadModule('/src/lib/server/memory/native.ts');
  const { readMemorySettings, loadEffectiveMemorySettings, saveMemorySettings } =
    await modules.ssrLoadModule('/src/lib/server/memory/settings.ts');
  const pool = stores.coordination.pool;
  const actor = () => { const id = randomUUID(); return { id, actorId: id, email: 'cf02@example.invalid' }; };
  const owner = actor(), outsider = actor();
  for (const identity of [owner, outsider]) await stores.actors.upsert({
    actorId: identity.id, status: 'active', roles: [],
    scopes: ['app.data.read', 'agent.turn.start', 'agent.turn.cancel', 'agent.stream.read', 'run.read', 'conversation.read'],
    createdAt: 0,
  });

  async function withFence(work) {
    const claim = await stores.coordination.acquire({
      scopeId: 'cf02-healer-test:' + randomUUID(), actorId: owner.id, ownerId: randomUUID(), leaseMs: 60_000,
    });
    assert.equal(claim.status, 'acquired');
    try { return await stores.coordination.withFence(claim.lease, work); }
    finally { await stores.coordination.release(claim.lease); }
  }
  async function seed(automaticLearning) {
    const roomId = randomUUID(), id = randomUUID();
    await pool.query(`INSERT INTO ${PRODUCT}.rooms(id,actor_id,name,purpose) VALUES($1,$2,$3,$4)`,
      [roomId, owner.id, 'Synthetic room', 'A synthetic CF02 observation test.']);
    await pool.query(`INSERT INTO ${PRODUCT}.conversations(id,actor_id,room_id,thread_id,title) VALUES($1,$2,$3,$4,$5)`,
      [id, owner.id, roomId, 'vict-conv-' + id, 'Synthetic conversation']);
    const target = { kind: 'room', roomId };
    const policy = await readMemorySettings(pool, owner.id, target);
    await withFence(client => saveMemorySettings(client, owner.id, target, {
      expectedRevision: policy.revision,
      content: { ...policy.content, configuration: { ...policy.content.configuration, overrides: {
        ...policy.content.configuration.overrides,
        automaticLearning: { mode: 'override', value: automaticLearning },
        personalPreferences: { mode: 'override', value: false },
        recallScope: { mode: 'override', value: 'current-room' },
      } } },
    }));
    return { id, roomId };
  }
  const chat = mastra.createDeterministicOfflineModel({ script: { [input]: { kind: 'text', text: 'A saved synthetic reply.' } } });
  const service = createConversationService({
    openDatabase, readCredential: async () => 'unused-offline-fixture', modelFactory: () => chat,
  });
  async function turn(room, request = { input, idempotencyKey: randomUUID() }) {
    const accepted = await service.start(owner, room.id, request);
    await accepted.completion;
    const event = await service.events(owner, accepted.turnId, 0);
    assert.equal(event.turn.status, 'completed');
    assert.equal(event.turn.projectionSettled, true);
    return { turnId: accepted.turnId, request };
  }
  async function jobs(room) {
    return (await pool.query(`SELECT * FROM ${PRODUCT}.memory_jobs WHERE actor_id=$1 AND conversation_id=$2 ORDER BY created_at,id`,
      [owner.id, room.id])).rows;
  }
  async function events(job) {
    return (await pool.query(`SELECT state,code FROM ${PRODUCT}.memory_job_events WHERE job_id=$1 ORDER BY id`, [job.id])).rows;
  }
  async function native(room, job, work) {
    const memory = await openQuellightMemory({
      stores, ownerActorId: owner.id, conversationId: room.id, effective: job.configuration,
    });
    try { return await work(memory.service, 'memory-job:' + job.id); }
    finally { await memory.hosted.close(); }
  }
  const nativeReceipt = (room, job) => native(room, job, (memory, operationId) => memory.operation(room.id, operationId));
  const nativeObservation = (room, job) => native(room, job, async memory => {
    const { current, history } = await memory.inspect(room.id);
    const records = [...(current ? [current] : []), ...history];
    const count = new Set(records.map(record => record.id)).size;
    // Keep comparison internal. Only a cardinality is returned by the public fixture port.
    return { count, digest: createHash('sha256').update(JSON.stringify({ current, history })).digest('hex') };
  });
  async function disabledSnapshot(room) {
    const settings = await loadEffectiveMemorySettings(pool, owner.id, room.roomId);
    assert.equal(settings.configuration.values.automaticLearning, false);
    assert.equal(settings.configuration.sources.automaticLearning, 'room');
    assert.deepEqual(await jobs(room), []);
    return { reason: 'automaticLearning=false', source: 'room', revision: settings.revision, queuedJobs: 0 };
  }

  const failedObserver = await createFixtureObserver({ modules, mastra, binding: observerBindings.unavailable });
  const fixedObserver = await createFixtureObserver({ modules, mastra, binding: observerBindings.offline });
  const delivery = process => createMemoryDispatcher({ actorId: owner.id, openDatabase, process });
  return {
    seed, turn, jobs, events, nativeReceipt, nativeObservation, disabledSnapshot, delivery, withFence, chat, service, owner, outsider,
    failedObserver, fixedObserver, pool,
    settings: room => loadEffectiveMemorySettings(pool, owner.id, room.roomId),
  };
}

/**
 * Private in-process fixture port for the VICT execution proof. Only the
 * synthetic aliases exist here; no database/network/actor input is accepted.
 */
export async function createHealerWorkerPort(environment) {
  const harness = await createHarness(environment);
  const aliases = new Map([
    ['failing', await harness.seed(true)],
    ['repaired', await harness.seed(true)],
    // Only the private, pre-approval simulator may exercise this room.
    ['candidate-check', await harness.seed(true)],
    ['disabled', await harness.seed(false)],
    ['unrelated', await harness.seed(true)],
  ]);
  const requests = new Map();
  const active = new Set();
  const checkKey = ({ room, requestKey }) => {
    assert(aliases.has(room), 'CF02_FIXTURE_UNKNOWN_ROOM');
    assert(typeof requestKey === 'string' && /^[A-Za-z0-9_.:-]{1,96}$/u.test(requestKey), 'CF02_FIXTURE_INVALID_REQUEST_KEY');
    return JSON.stringify([room, requestKey]);
  };
  const existing = input => {
    const entry = requests.get(checkKey(input));
    assert(entry, 'CF02_FIXTURE_TURN_NOT_SETTLED');
    return entry;
  };
  return Object.freeze({
    async turn(inputValue) {
      const key = checkKey(inputValue);
      const room = aliases.get(inputValue.room);
      assert(!active.has(room), 'CF02_FIXTURE_ROOM_BUSY');
      active.add(room);
      try {
        const prior = requests.get(key);
        const before = prior?.before ?? new Set((await harness.jobs(room)).map(job => job.id));
        const result = await harness.turn(room, prior?.result.request);
        if (prior) assert.equal(result.turnId, prior.result.turnId);
        else requests.set(key, { room, result, before });
        return { turn: 'settled' };
      } finally { active.delete(room); }
    },
    async capture(inputValue) {
      const entry = existing(inputValue);
      const policy = await harness.settings(entry.room);
      const learning = policy.configuration.values.automaticLearning;
      const added = (await harness.jobs(entry.room)).filter(job => !entry.before.has(job.id));
      if (!learning) {
        assert.equal(added.length, 0);
        assert.equal(policy.configuration.sources.automaticLearning, 'room');
        return { learning: 'disabled', policyRevision: policy.revision, capture: 'intentionally-disabled' };
      }
      assert.equal(added.length, 1);
      assert.equal(added[0].kind, 'observe');
      assert.equal(added[0].configuration_revision, policy.revision);
      if (entry.job) assert.equal(entry.job.id, added[0].id);
      entry.job = added[0];
      return { learning: 'enabled', policyRevision: policy.revision, capture: 'queued' };
    },
    async observe(inputValue) {
      const entry = existing(inputValue);
      assert(entry.job, 'CF02_OBSERVE_NOT_QUEUED');
      assert(['unavailable', 'offline-fixture'].includes(inputValue.binding), 'UNSUPPORTED_FIXTURE_OBSERVER');
      const observer = inputValue.binding === 'unavailable' ? harness.failedObserver : harness.fixedObserver;
      // The real actor-scoped dispatcher can see more than one room. Fail
      // closed before dispatch unless the fixture has exactly this due job.
      const pending = (await harness.pool.query(`SELECT id FROM ${PRODUCT}.memory_jobs
        WHERE actor_id=$1 AND state IN ('queued','running','retryable')`, [harness.owner.id])).rows;
      if (pending.length) {
        assert.deepEqual(pending, [{ id: entry.job.id }], 'CF02_UNEXPECTED_FIXTURE_QUEUE');
        const dispatch = harness.delivery((job, db, deadline) => {
          assert.equal(job.id, entry.job.id, 'CF02_WRONG_FIXTURE_JOB');
          return observer.process(job, db, deadline);
        });
        assert.deepEqual(await dispatch(), { handled: 1, busy: false });
      }
      const actual = (await harness.jobs(entry.room)).find(job => job.id === entry.job.id);
      assert(actual, 'CF02_FIXTURE_JOB_MISSING');
      if (actual.state === 'blocked') {
        assert.equal(actual.failure_code, 'MEMORY_MODEL_CONFIGURATION_INVALID');
        return { observation: 'blocked', code: 'MEMORY_MODEL_CONFIGURATION_INVALID' };
      }
      assert.equal(actual.state, 'completed');
      return { observation: 'settled', code: 'NONE' };
    },
    async publication(inputValue) {
      const entry = existing(inputValue);
      const receipt = entry.job && await harness.nativeReceipt(entry.room, entry.job);
      const native = entry.job && await harness.nativeObservation(entry.room, entry.job);
      return { publications: receipt?.status === 'completed' && native ? native.count : 0 };
    },
  });
}

async function exercise(environment) {
  const {
    seed, turn, jobs, events, nativeReceipt, nativeObservation, disabledSnapshot, delivery, withFence, chat, service, owner, outsider,
    failedObserver, fixedObserver,
  } = await createHarness(environment);
  const normalFixedDelivery = delivery(fixedObserver.process);
  const sibling = await seed(true);
  await turn(sibling);
  assert.deepEqual(await normalFixedDelivery(), { handled: 1, busy: false });
  const [siblingJob] = await jobs(sibling);
  assert.equal(siblingJob.state, 'completed');
  const siblingReceipt = await nativeReceipt(sibling, siblingJob);
  assert.equal(siblingReceipt?.status, 'completed');
  const unrelatedObservation = await nativeObservation(sibling, siblingJob);
  assert.equal(unrelatedObservation.count, 1);

  const disabled = await seed(false);
  await turn(disabled);
  const disabledBefore = await disabledSnapshot(disabled);
  assert.deepEqual(await delivery(failedObserver.process)(), { handled: 0, busy: false });
  const failed = await seed(true);
  const failedTurn = await turn(failed);
  assert.deepEqual(await delivery(failedObserver.process)(), { handled: 1, busy: false });
  const failedJobs = await jobs(failed);
  assert.equal(failedJobs.length, 1);
  const [blocked] = failedJobs;
  assert.equal(blocked.kind, 'observe');
  assert.equal(blocked.state, 'blocked');
  assert.equal(blocked.failure_code, 'MEMORY_MODEL_CONFIGURATION_INVALID');
  assert.equal(failedObserver.invocationCount(), 0);
  assert.equal(await nativeReceipt(failed, blocked) == null, true);
  assert.equal((await nativeObservation(failed, blocked)).count, 0);
  await assert.rejects(service.events(outsider, failedTurn.turnId, 0), { code: 'TURN_NOT_FOUND' });

  // The real blocked state is terminal. Use the same input with a fresh
  // equivalent room and verify its effective policy matches the failed case.
  const repaired = await seed(true);
  const repairedTurn = await turn(repaired);
  const invocationBaseline = fixedObserver.invocationCount();
  let executed;
  const lostAckDelivery = delivery(async (job, db, deadline) => {
    assert.equal(job.conversation_id, repaired.id);
    executed = job;
    assert.deepEqual(await fixedObserver.process(job, db, deadline), { state: 'completed' });
    throw Error('SYNTHETIC_LOST_ACK_AFTER_NATIVE_PUBLISH');
  });
  assert.deepEqual(await lostAckDelivery(), { handled: 1, busy: false });
  const [unconfirmed] = await jobs(repaired);
  assert.equal(unconfirmed.id, executed.id);
  assert.equal(unconfirmed.attempts, 1);
  assert.equal(unconfirmed.state, 'retryable');
  assert.equal(unconfirmed.failure_code, 'MEMORY_WORK_UNCONFIRMED');
  assert.equal(unconfirmed.configuration_revision, blocked.configuration_revision);
  const publication = await nativeReceipt(repaired, unconfirmed);
  assert.equal(publication?.status, 'completed');
  const observed = await nativeObservation(repaired, unconfirmed);
  assert.equal(observed.count, 1);
  assert.equal(fixedObserver.invocationCount(), invocationBaseline + 1);
  // Speed up only the already-eligible fixture retry clock. The actual
  // dispatcher must claim, identify, reconcile and settle the same job.
  await withFence(client => client.query(`UPDATE ${PRODUCT}.memory_jobs SET wake_after=now()-interval '1 second'
    WHERE id=$1 AND actor_id=$2 AND state='retryable'`, [unconfirmed.id, owner.id]));
  assert.deepEqual(await normalFixedDelivery(), { handled: 1, busy: false });
  const repairedJobs = await jobs(repaired);
  assert.equal(repairedJobs.length, 1);
  const [completed] = repairedJobs;
  assert.equal(completed.id, unconfirmed.id);
  assert.equal(completed.state, 'completed');
  assert.equal(completed.attempts, 2);
  assert.deepEqual(await nativeReceipt(repaired, completed), publication);
  assert.deepEqual(await nativeObservation(repaired, completed), observed);
  assert.equal(fixedObserver.invocationCount(), invocationBaseline + 1);
  assert.deepEqual(await events(completed), [
    { state: 'queued', code: null }, { state: 'running', code: null },
    { state: 'retryable', code: 'MEMORY_WORK_UNCONFIRMED' },
    { state: 'running', code: null }, { state: 'completed', code: null },
  ]);
  const chatCalls = chat.invocationCount();
  const replay = await turn(repaired, repairedTurn.request);
  assert.equal(replay.turnId, repairedTurn.turnId);
  assert.equal(chat.invocationCount(), chatCalls);
  assert.deepEqual(await normalFixedDelivery(), { handled: 0, busy: false });
  assert.deepEqual(await disabledSnapshot(disabled), disabledBefore);
  assert.deepEqual(await nativeReceipt(sibling, siblingJob), siblingReceipt);
  assert.deepEqual(await nativeObservation(sibling, siblingJob), unrelatedObservation);
  assert.deepEqual(await jobs(sibling), [siblingJob]);
  assert.deepEqual(await jobs(failed), [blocked]);
  return {
    schema: 'vict.cf02.healer-worker-fixture@1',
    scope: 'synthetic local actual worker baseline only; not an installed release or governed repair',
    cloud: false,
    failed: { binding: failedObserver.binding, turn: 'settled', queue: 'blocked', code: blocked.failure_code, nativePublished: false },
    comparison: { binding: fixedObserver.binding, turn: 'settled', queue: 'completed', nativePublished: true,
      sameEffectivePolicy: true, queueAttempts: 2, modelInvocations: 1, publicationCount: 1,
      durableReceiptUnchanged: true, sameTurnReplay: true },
    disabled: disabledBefore,
    isolation: { unrelatedPublicationUnchanged: true, unrelatedQueueUnchanged: true, foreignActorDenied: true },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [sourceArchive, dependencyHost, pgBin, scratchParent, evidence] = process.argv.slice(2);
  if (!sourceArchive || !dependencyHost || !pgBin || !scratchParent || !evidence) {
    throw Error('USAGE: cf02-healer-worker.mjs <exact tar> <dependency host> <pg bin> <scratch parent> <evidence JSON>');
  }
  const report = await runWorkerBaseline({ sourceArchive, dependencyHost, pgBin, scratchParent, evidence });
  console.log(JSON.stringify(report));
}
