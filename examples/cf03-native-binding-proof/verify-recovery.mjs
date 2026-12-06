import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const configFile = fileURLToPath(new URL('./vite.config.ts', import.meta.url));
const dir = await mkdtemp(join(tmpdir(), 'cf03-relay-lost-ack-'));
const server = await createServer({ configFile, server: { middlewareMode: true } });
let opened;
try {
  const { createVictRenderer } = await server.ssrLoadModule('@victframework/ui-svelte');
  const { startRelayHost } = await server.ssrLoadModule('/host.ts');
  const renderer = createVictRenderer();
  let now = Date.UTC(2026, 11, 6, 12);
  let afterCommit = 0;
  const first = await startRelayHost(dir, renderer, {
    now: () => now,
    afterCommit() {
      afterCommit++;
      throw Error('SYNTHETIC_LOST_ACK_AFTER_DURABLE_CREATE');
    },
  });
  opened = first;
  const selected = first.host.current();
  assert.ok(selected);
  const pending = await first.host.dispatch(
    {
      generation: selected.generation,
      actionId: 'relay.send',
      input: { text: 'Dispatch handover', author: 'You', participant: 'user' },
    },
    'editor',
  );
  assert.equal(pending.ok, false);
  assert.equal(pending.code, 'NATIVE_EFFECT_UNCERTAIN');
  assert.equal(pending.receipt.effect, 'uncertain');
  assert.equal(pending.receipt.runStatus, 'not-completed');
  assert.equal(afterCommit, 1);
  const runId = pending.receipt.runId;
  assert.ok(runId);
  assert.equal((await first.receipt('viewer', runId)).denied, true);
  assert.equal((await first.receipt('editor', runId)).status, 'running');
  const rowsBefore = (await first.proof.view()).messages;
  assert.equal(rowsBefore.length, 1);
  assert.equal(rowsBefore[0].text, 'Dispatch handover');
  const identity = selected.releaseVersion;
  const generation = selected.generation;
  await first.proof.close();
  opened = undefined;

  now += 1_001;
  const reopened = await startRelayHost(dir, renderer, { now: () => now });
  opened = reopened;
  assert.equal(reopened.host.current().releaseVersion, identity);
  assert.notEqual(reopened.host.current().generation, generation);
  assert.equal(reopened.proof.activationVersion, pending.receipt.activationVersion);
  const recovery = await reopened.proof.recover(runId);
  assert.deepEqual(recovery, { runId, status: 'completed', timersFired: 1 });
  assert.deepEqual(await reopened.proof.recover(runId), {
    runId,
    status: 'completed',
    timersFired: 0,
  });
  const receipt = await reopened.receipt('editor', runId);
  assert.equal(receipt.status, 'completed');
  assert.equal(receipt.activationVersion, pending.receipt.activationVersion);
  assert.deepEqual((await reopened.proof.view()).messages, rowsBefore);
  console.log(
    JSON.stringify({
      result: 'PASS',
      initialReceipt: pending.receipt,
      recoveredReceipt: receipt,
      afterCommit,
      durableRows: rowsBefore.length,
      retriedNativeRun: runId,
      timersFired: recovery.timersFired,
    }),
  );
} finally {
  try {
    await opened?.proof.close();
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
}
