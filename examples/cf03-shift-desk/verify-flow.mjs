import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dataDir = await mkdtemp(join(tmpdir(), 'cf03-shift-proof-'));
const port = process.env.CF03_VERIFY_PORT ?? '5274';
const base = 'http://127.0.0.1:' + port;
const fixtureKey = randomBytes(32).toString('hex');
const sleeps = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let server;
let diagnostics = '';
const mayLog = (bytes) => {
  diagnostics = (diagnostics + String(bytes)).slice(-16000);
};
async function start() {
  diagnostics = '';
  const p = spawn(
    process.execPath,
    [
      'node_modules/vite/bin/vite.js',
      '--config',
      'examples/cf03-shift-desk/vite.config.ts',
      '--port',
      port,
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        CF03_SHIFT_DATA_DIR: dataDir,
        CF03_SHIFT_FIXTURE_KEY: fixtureKey,
        CF03_SHIFT_AUTOTICK: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  server = p;
  p.stdout.on('data', mayLog);
  p.stderr.on('data', mayLog);
  for (let i = 0; i < 160; i++) {
    if (p.exitCode !== null || p.signalCode !== null)
      throw Error('Shift Desk stopped: ' + diagnostics);
    try {
      const response = await fetch(base + '/api/desk', { signal: AbortSignal.timeout(3500) });
      if (response.ok) return;
      if (response.status === 500) throw Error('Shift Desk mount refused: ' + diagnostics);
    } catch (error) {
      if (String(error).includes('mount refused')) throw error;
    }
    await sleeps(150);
  }
  throw Error('Shift Desk did not start: ' + diagnostics);
}
async function stop() {
  if (!server) return;
  const p = server;
  server = undefined;
  if (p.exitCode !== null || p.signalCode !== null) return;
  if (!p.kill('SIGTERM')) return;
  await new Promise((resolve) => {
    const timeout = setTimeout(() => p.kill('SIGKILL'), 2500);
    p.once('exit', () => {
      clearTimeout(timeout);
      resolve();
    });
  });
}

async function call(path, opts = {}) {
  const response = await fetch(base + path, {
    method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
    headers: {
      ...(opts.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(opts.cookie ? { Cookie: opts.cookie } : {}),
      ...(opts.trusted ? { Authorization: 'Bearer ' + fixtureKey } : {}),
    },
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
    signal: AbortSignal.timeout(20000),
  });
  return {
    http: response.status,
    data: await response.json(),
    cookie: response.headers.get('set-cookie')?.split(';')[0],
  };
}
const snapshot = async () => {
  const r = await call('/api/desk');
  assert.equal(r.http, 200);
  return r.data;
};
const ctrl = (body) => call('/api/internal/proof', { body, trusted: true });
const ticker = (snapshot, time, trusted = true, cookie) => {
  const schedule = snapshot.assembly.schedules[0];
  return call('/api/internal/tick', {
    trusted,
    cookie,
    body: {
      generation: snapshot.generation,
      scheduleId: schedule.id,
      scheduleRevision: schedule.revision,
      scheduledAt: time,
    },
  });
};
const clock = async (now) => {
  const r = await ctrl({ kind: 'clock', now });
  assert.equal(r.http, 200);
};
const select = (source) => ctrl({ kind: 'select', source });
const due = '2026-12-06T13:00:00.000Z';
const next = '2026-12-06T13:01:00.000Z';
const outside = '2026-12-06T13:02:00.000Z';
const status = 'Preparing outbound handover';

try {
  await start();
  const original = await snapshot();
  assert.equal(original.plan.applicationId, 'app.cf03-shift-desk');
  assert.equal(original.assembly.schedules[0].intervalSeconds, 3600);
  assert.equal(original.assembly.agentProfiles[0].id, 'shift.agent');
  assert.equal(original.reminders.length, 0);
  const mux = Object.fromEntries(
    original.plan.routes.map(({ route, screen }) => [route.id, screen.title]),
  );
  assert.match(mux['shift.desk'], /Shift workspace/);
  assert.match(mux['shift.reminders'], /Scheduled follow-ups/);

  const editor = (await call('/api/fixture/session?role=editor', { method: 'POST' })).cookie;
  const viewer = (await call('/api/fixture/session?role=viewer', { method: 'POST' })).cookie;
  const edit = {
    generation: original.generation,
    actionId: 'shift.edit-desk',
    recordId: 'current',
    input: { status },
  };
  const deniedEdit = await call('/api/actions', { cookie: viewer, body: edit });
  assert.equal(deniedEdit.http, 403);
  const malformed = await call('/api/actions', {
    cookie: editor,
    body: { ...edit, input: { status: 63 } },
  });
  assert.equal(malformed.data.code, 'NATIVE_CONTRACT_REJECTED');
  const edited = await call('/api/actions', { cookie: editor, body: edit });
  assert.equal(edited.http, 200);
  assert.equal(edited.data.receipt.effect, 'acknowledged');
  assert.equal(edited.data.receipt.generation, original.generation);
  assert.equal(edited.data.receipt.releaseVersion, original.releaseVersion);
  assert.equal((await snapshot()).desk.status, status);

  await clock(due);
  const deniedTick = await ticker(original, due, false, editor);
  assert.equal(deniedTick.http, 403);
  const deniedDirect = await call('/api/actions', {
    cookie: editor,
    body: {
      generation: original.generation,
      actionId: 'shift.run-follow-up',
      input: {
        occurrenceKey: 'domain',
        scheduledAt: due,
        scheduleId: 'shift.follow-up-timer',
        scheduleRevision: '1',
      },
    },
  });
  assert.equal(deniedDirect.http, 403);
  assert.equal((await snapshot()).reminders.length, 0);
  const allowed = await ticker(original, due);
  assert.equal(allowed.http, 200, JSON.stringify(allowed.data));
  assert.equal(allowed.data.result.receipt.releaseVersion, original.releaseVersion);
  assert.equal(allowed.data.result.receipt.generation, original.generation);
  assert.equal(
    allowed.data.result.receipt.activationVersion,
    original.assembly.activation.activationVersion,
  );
  assert.equal(allowed.data.result.receipt.runStatus, 'completed');
  assert.equal(allowed.data.result.receipt.effect, 'uncertain');
  assert.equal(allowed.data.selection.assemblyVersion, original.assembly.assemblyVersion);
  const { receipt } = (
    await ctrl({ kind: 'agent-receipt', occurrenceKey: allowed.data.occurrenceKey })
  ).data;
  assert.equal(receipt.profileVersion, original.assembly.agentProfiles[0].profileVersion);
  assert.equal(original.assembly.workflowAgent.id, 'shift.agent');
  assert.equal(original.assembly.workflowAgent.revision, '1');
  assert.equal(original.assembly.workflowAgent.profileVersion, receipt.profileVersion);
  assert.match(original.assembly.workflowAgent.activationVersion, /^v1_/);
  assert.equal(receipt.toolInvocations.length, 1);
  assert.equal(receipt.toolInvocations[0].capabilityId, 'shift.read-desk');
  assert.equal(receipt.toolInvocations[0].status, 'completed');
  assert.equal(receipt.readCount, 1);
  assert.equal((await ticker(original, due)).data.code, 'NATIVE_SCHEDULE_REPLAY');
  const [firstReminder] = (await snapshot()).reminders;
  assert.equal((await snapshot()).reminders.length, 1);
  assert.equal(firstReminder.status, status);
  assert.equal(firstReminder.scheduledAt, due);
  const structure = await call('/api/structure');
  assert.equal(structure.http, 200);
  const graph = structure.data.artifact;
  assert.equal(graph.snapshot.origin, 'installed');
  assert.equal(graph.snapshot.releaseVersion, original.releaseVersion);
  assert.equal(graph.snapshot.freshness, 'current');

  await clock(next);
  assert.equal((await ticker(original, next)).data.code, 'NATIVE_SCHEDULE_WINDOW');
  const rejected = await select('invalid');
  assert.equal(rejected.http, 409);
  assert.equal((await snapshot()).generation, original.generation);
  const missing = await select('missing-provider');
  assert.equal(missing.http, 409);
  assert.equal((await snapshot()).generation, original.generation);
  assert.equal((await select('changed')).http, 200);
  const changed = await snapshot();
  assert.equal(changed.plan.applicationVersion, original.plan.applicationVersion);
  assert.notEqual(changed.assembly.assemblyVersion, original.assembly.assemblyVersion);
  assert.notEqual(changed.generation, original.generation);
  assert.equal(changed.assembly.schedules[0].intervalSeconds, 60);
  assert.equal((await ticker(original, next)).data.code, 'NATIVE_SCHEDULE_STALE');
  assert.equal((await ticker(changed, next)).http, 200);
  assert.equal((await snapshot()).reminders.length, 2);
  assert.equal((await select('original')).http, 200);
  const restored = await snapshot();
  assert.equal(restored.assembly.assemblyVersion, original.assembly.assemblyVersion);
  assert.notEqual(restored.generation, original.generation);
  assert.notEqual(restored.generation, changed.generation);
  assert.equal(restored.desk.status, status);
  assert.deepEqual(
    restored.reminders.map((row) => row.scheduledAt),
    [due, next],
  );
  await clock(outside);
  assert.equal((await ticker(changed, outside)).data.code, 'NATIVE_SCHEDULE_STALE');
  assert.equal((await ticker(restored, outside)).data.code, 'NATIVE_SCHEDULE_WINDOW');

  await stop();
  await start();
  const reopened = await snapshot();
  assert.notEqual(reopened.generation, restored.generation);
  assert.equal(reopened.assembly.assemblyVersion, restored.assembly.assemblyVersion);
  assert.equal(reopened.desk.status, status);
  assert.deepEqual(reopened.reminders, restored.reminders);
  await clock(due);
  assert.equal((await ticker(reopened, due)).data.code, 'NATIVE_SCHEDULE_REPLAY');
  assert.equal((await snapshot()).reminders.length, 2);
  console.log(
    JSON.stringify(
      {
        result: 'PASS',
        normalNavigation: Object.keys(mux),
        direct: edited.data.receipt,
        workflow: allowed.data.result.receipt,
        occurrence: allowed.data.occurrenceKey,
        agent: {
          turnId: receipt.turnId,
          profileVersion: receipt.profileVersion,
          activationVersion: original.assembly.workflowAgent.activationVersion,
          tool: receipt.toolInvocations[0],
        },
        assemblyIds: {
          original: original.assembly.assemblyVersion,
          changed: changed.assembly.assemblyVersion,
          restored: restored.assembly.assemblyVersion,
        },
        denial: {
          viewer: deniedEdit.http,
          browserClock: deniedTick.http,
          invalid: rejected.http,
          missingProvider: missing.http,
        },
        processRestart: {
          newGeneration: true,
          durableRows: reopened.reminders.length,
          replayRefused: true,
        },
      },
      null,
      2,
    ),
  );
} catch (error) {
  console.error(diagnostics);
  throw error;
} finally {
  await stop();
  if (dataDir.startsWith(join(tmpdir(), 'cf03-shift-proof-')))
    await rm(dataDir, { recursive: true, force: true });
}
