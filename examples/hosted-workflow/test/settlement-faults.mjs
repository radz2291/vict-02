import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { createPostgresStores } from '@victframework/store-postgres';
import { createRecordWorkflowHandler } from '../dist/index.js';

// Settlement-fault qualification: DDL is confined to freshly generated schemas on
// an explicitly supplied loopback database. No application/cloud data is used.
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
const ca = process.env.VICT_TEST_POSTGRES_CA_FILE
  ? readFileSync(process.env.VICT_TEST_POSTGRES_CA_FILE, 'utf8')
  : undefined;
const require = createRequire(import.meta.url);
const adapterRequire = createRequire(require.resolve('@victframework/store-postgres'));
const { Pool } = adapterRequire('pg');
const sql = new Pool({
  connectionString,
  ssl: ca ? { rejectUnauthorized: true, ca } : false,
  max: 1,
  connectionTimeoutMillis: 2000,
});
const results = [];
const actorId = 'receipt-proof-actor';
const hash = (text) => createHash('sha256').update(text).digest('hex');

function assertUncertain(result) {
  assert.equal(result.httpStatus, 503);
  assert.equal(result.body.status, 'uncertain');
  assert.equal(result.body.reason, 'effect_outcome_unconfirmed');
  assert.equal(
    result.body.continuation,
    undefined,
    'Unresolved receipts must not offer continuation',
  );
  assert.equal(
    result.body.result,
    undefined,
    'Unresolved receipts must not expose a completed result as settled',
  );
}

async function scenario(failingCommand) {
  const schema = `record_receipt_${randomUUID().replaceAll('-', '').slice(0, 20)}`;
  const namespace = 'receipt_uncertainty';
  const requestId = `fault-${failingCommand}`;
  const database = {
    connectionString,
    schema,
    namespace,
    maxConnections: 2,
    tls: ca ? { ca } : 'disable-loopback-only',
    connectionTimeoutMs: 2000,
    statementTimeoutMs: 5000,
    lockTimeoutMs: 1000,
  };
  const stores = await createPostgresStores({ ...database, migrate: true });
  const handler = createRecordWorkflowHandler({
    database,
    workMs: 15_000,
    settlementMs: 5000,
    authenticate: async () => ({ actorId }),
  });
  const invoke = async (body) => {
    const response = await handler(
      new Request('https://offline.test/records', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    );
    return { httpStatus: response.status, body: await response.json() };
  };
  const inject = async () => {
    // failingCommand is selected only from the two fixed calls below.
    assert.ok(['start-command', 'continue-command'].includes(failingCommand));
    await sql.query(
      `CREATE FUNCTION "${schema}".reject_settlement() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.effect_id='${failingCommand}' AND NEW.status='applied' THEN RAISE EXCEPTION 'receipt proof settlement loss'; END IF; RETURN NEW; END $$`,
    );
    await sql.query(
      `CREATE TRIGGER reject_settlement BEFORE UPDATE ON "${schema}".effects FOR EACH ROW EXECUTE FUNCTION "${schema}".reject_settlement()`,
    );
  };
  const receipts = async () =>
    (
      await sql.query(
        `SELECT effect_id,status FROM "${schema}".effects WHERE namespace=$1 ORDER BY effect_id`,
        [namespace],
      )
    ).rows;
  const startInput = { action: 'start', requestId, count: 7 };
  try {
    if (failingCommand === 'start-command') await inject();
    const start = await invoke(startInput);
    const [parked] = await stores.orchestration.listOrchestrationRuns();
    assert.ok(parked);
    assert.equal(parked.status, 'waiting');
    const continuation = {
      runId: parked.runId,
      activationVersion: parked.activationVersion,
      recordRevision: parked.recordRevision,
    };
    const continueInput = { action: 'continue', requestId, count: 7, continuation };

    if (failingCommand === 'continue-command') {
      assert.equal(start.httpStatus, 202);
      await inject();
      const failedContinue = await invoke(continueInput);
      assertUncertain(failedContinue);
      const completed = await stores.orchestration.getOrchestrationRun(parked.runId);
      assert.equal(completed.status, 'completed', 'Fault happens after runtime completion');
      assert.deepEqual(await receipts(), [
        { effect_id: 'continue-command', status: 'uncertain' },
        { effect_id: 'start-command', status: 'applied' },
      ]);
      const startReplay = await invoke(startInput);
      const continueReplay = await invoke(continueInput);
      assertUncertain(startReplay);
      assertUncertain(continueReplay);
      results.push({
        scenario: 'completed-run-with-unresolved-continue-receipt',
        initialContinueStatus: failedContinue.httpStatus,
        startReplayStatus: startReplay.httpStatus,
        continueReplayStatus: continueReplay.httpStatus,
        durableRunStatus: completed.status,
        receiptStates: await receipts(),
      });
    } else {
      assertUncertain(start);
      const bypass = await invoke(continueInput);
      assertUncertain(bypass);
      const unchanged = await stores.orchestration.getOrchestrationRun(parked.runId);
      assert.equal(unchanged.status, 'waiting');
      assert.equal(
        unchanged.recordRevision,
        parked.recordRevision,
        'Unresolved start must block further runtime work',
      );
      assert.deepEqual(
        await receipts(),
        [{ effect_id: 'start-command', status: 'uncertain' }],
        'Blocked continuation must not create its own command receipt',
      );
      assertUncertain(await invoke(startInput));

      // A trusted operator can reconcile the confirmed pure start command. The
      // request path never performs this settlement on its own.
      await sql.query(`DROP TRIGGER reject_settlement ON "${schema}".effects`);
      const scopeId = `record:${hash(JSON.stringify([actorId, requestId]))}`;
      const prior = await stores.coordination.getEffect(scopeId, actorId, 'start-command');
      const claim = await stores.coordination.acquire({
        scopeId,
        actorId,
        ownerId: 'proof-operator',
        leaseMs: 10_000,
      });
      assert.equal(claim.status, 'acquired');
      await stores.coordination.settleEffect(
        claim.lease,
        'start-command',
        prior.argumentDigest,
        'applied',
      );
      await stores.coordination.release(claim.lease);
      const resumed = await invoke(continueInput);
      assert.equal(resumed.httpStatus, 200);
      assert.equal(resumed.body.status, 'completed');
      assert.deepEqual(resumed.body.result, { total: 7 });
      results.push({
        scenario: 'unresolved-start-blocks-continuation',
        initialStartStatus: start.httpStatus,
        bypassStatus: bypass.httpStatus,
        blockedRunStatus: unchanged.status,
        blockedRevision: unchanged.recordRevision,
        afterExplicitReconciliation: resumed.httpStatus,
      });
    }
  } finally {
    await stores.close();
    await sql.query(`DROP SCHEMA "${schema}" CASCADE`);
  }
}

try {
  await scenario('continue-command');
  await scenario('start-command');
  process.stdout.write(
    JSON.stringify(
      {
        status: 'passed',
        database: 'local-postgresql',
        tls: ca ? 'verified' : 'explicit-loopback-test',
        scenarioCount: results.length,
        results,
      },
      null,
      2,
    ),
  );
} finally {
  await sql.end();
}
