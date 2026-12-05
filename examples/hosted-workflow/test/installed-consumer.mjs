import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createRecordWorkflowHandler, migrateRecordWorkflow } from '../dist/index.js';

const connectionString = process.env.VICT_TEST_POSTGRES_URL;
if (!connectionString) throw new Error('VICT_TEST_POSTGRES_URL_REQUIRED');
let url;
try {
  url = new URL(connectionString);
} catch {
  throw new Error('LOOPBACK_DATABASE_REQUIRED');
}
if (
  !['postgres:', 'postgresql:'].includes(url.protocol) ||
  !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
) {
  throw new Error('LOOPBACK_DATABASE_REQUIRED');
}

const ownSchema =
  process.env.VICT_RECORD_PROOF_SCHEMA ?? `record_proof_${process.pid}_${Date.now().toString(16)}`;
if (!/^record_proof_[0-9]+_[a-f0-9]+$/.test(ownSchema)) throw new Error('OWNED_SCHEMA_REQUIRED');
const database = {
  connectionString,
  schema: ownSchema,
  namespace: 'synthetic_record_proof',
  tls: 'disable-loopback-only',
  maxConnections: 2,
  statementTimeoutMs: 5000,
  lockTimeoutMs: 1000,
  connectionTimeoutMs: 2000,
};

async function invoke(action) {
  const handler = createRecordWorkflowHandler({
    database,
    workMs: 15_000,
    settlementMs: 5000,
    authenticate: async (request) =>
      request.headers.get('authorization') === 'Bearer offline-fixture-only'
        ? { actorId: request.headers.get('x-fixture-actor') ?? 'fixture-a' }
        : null,
  });
  const input = {
    requestId: 'record-1',
    action: action.startsWith('continue') ? 'continue' : 'start',
    count: action === 'conflict' ? 8 : 7,
  };
  if (input.action === 'continue') {
    input.continuation = JSON.parse(process.env.VICT_RECORD_PROOF_CONTINUATION ?? '{}');
    if (action === 'continue-stale') input.continuation.recordRevision -= 1;
  }
  const actor = action === 'other-actor' ? 'fixture-b' : 'fixture-a';
  const result = await handler(
    new Request('https://offline.test/api/records', {
      method: 'POST',
      headers: {
        authorization: action === 'unauthorized' ? 'Bearer invalid' : 'Bearer offline-fixture-only',
        'x-fixture-actor': actor,
      },
      body: JSON.stringify(input),
    }),
  );
  return { httpStatus: result.status, body: await result.json(), pid: process.pid };
}

if (process.argv[2] === 'child') {
  const result = await invoke(process.argv[3]);
  process.stdout.write(JSON.stringify(result));
} else {
  // Resolve the adapter's actual pg dependency, not a separately installed driver
  // version. This driver is used only for cleanup of this exact owned test schema.
  const require = createRequire(import.meta.url);
  const adapterRequire = createRequire(require.resolve('@victframework/store-postgres'));
  const { Pool } = adapterRequire('pg');
  const admin = new Pool({ connectionString, ssl: false, max: 1, connectionTimeoutMillis: 2000 });
  const results = [];
  let continuation;
  const run = (action) => {
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'child', action], {
      env: {
        ...process.env,
        VICT_RECORD_PROOF_SCHEMA: ownSchema,
        ...(continuation ? { VICT_RECORD_PROOF_CONTINUATION: JSON.stringify(continuation) } : {}),
      },
      encoding: 'utf8',
      timeout: 25_000,
      windowsHide: true,
    });
    assert.equal(child.status, 0, `Child ${action} must exit cleanly`);
    const result = JSON.parse(child.stdout);
    results.push({ action, ...result });
    return result;
  };
  let created = false;
  try {
    await migrateRecordWorkflow(database);
    created = true;
    const first = run('start');
    assert.equal(first.httpStatus, 202, 'Start parks at durable wait');
    assert.equal(first.body.status, 'waiting');
    continuation = first.body.continuation;
    assert.equal(continuation.runId, first.body.runId);
    const repeated = run('start');
    assert.equal(repeated.httpStatus, 202);
    assert.deepEqual(
      repeated.body.continuation,
      continuation,
      'Matching start replay must not repeat work',
    );
    assert.notEqual(repeated.pid, first.pid, 'Restart proof must use independent processes');
    const conflict = run('conflict');
    assert.equal(conflict.httpStatus, 409);
    assert.equal(conflict.body.code, 'HOSTED_IDEMPOTENCY_CONFLICT');
    const stale = run('continue-stale');
    assert.equal(stale.httpStatus, 409);
    assert.equal(stale.body.code, 'HOSTED_STALE_CONTINUATION');
    const finished = run('continue');
    assert.equal(finished.httpStatus, 200);
    assert.equal(finished.body.status, 'completed');
    assert.equal(
      finished.body.activationVersion,
      first.body.activationVersion,
      'Continuation restores exact activation',
    );
    assert.deepEqual(finished.body.result, { total: 7 });
    const repeatFinish = run('continue');
    assert.equal(repeatFinish.httpStatus, 200);
    assert.deepEqual(
      repeatFinish.body,
      finished.body,
      'Matching continuation replays the exact durable result',
    );
    const other = run('other-actor');
    assert.equal(other.httpStatus, 202);
    assert.notEqual(
      other.body.runId,
      first.body.runId,
      'Another actor cannot read or resume the first actor run',
    );
    const unauthorized = run('unauthorized');
    assert.equal(unauthorized.httpStatus, 401);
    process.stdout.write(
      JSON.stringify(
        {
          status: 'passed',
          database: 'local-postgresql',
          scenarioCount: results.length,
          independentProcesses: new Set(results.map((row) => row.pid)).size,
          finalActivationVersion: finished.body.activationVersion,
          guarantees: [
            'durable-wait',
            'process-restart',
            'exact-activation',
            'matching-replay',
            'conflicting-replay',
            'stale-continuation-refusal',
            'actor-isolation',
            'authentication-before-storage',
          ],
          results,
        },
        null,
        2,
      ),
    );
  } finally {
    if (created) await admin.query(`DROP SCHEMA "${ownSchema}" CASCADE`);
    await admin.end();
  }
}
