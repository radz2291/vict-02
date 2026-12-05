import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { createPostgresStores } from '@victframework/store-postgres';
import { createPostgresMastraStore, createGovernedMemoryDeletionPort } from '@victframework/mastra';

async function setup(t) {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 16);
  const database = { connectionString: process.env.VICT_TEST_DATABASE_URL, namespace: 'process-proof', schema: `process_ops_${suffix}`, tls: process.env.VICT_TEST_CA_FILE ? { ca: readFileSync(process.env.VICT_TEST_CA_FILE, 'utf8') } : 'disable-loopback-only' };
  const schemaName = `process_mem_${suffix}`;
  const ops = await createPostgresStores({ ...database, migrate: true });
  const hosted = await createPostgresMastraStore({ coordination: ops.coordination, schemaName, migration: 'apply' });
  const children = [];
  t.after(async () => {
    for (const worker of children) await worker.kill();
    await hosted.close();
    await ops.coordination.pool.query(`DROP SCHEMA "${schemaName}" CASCADE`);
    await ops.coordination.pool.query(`DROP SCHEMA "${database.schema}" CASCADE`);
    await ops.close();
  });
  function spawn(action, leaseMs = 10000) {
    const child = fork(new URL('./memory-worker.mjs', import.meta.url), [JSON.stringify({ database, schemaName, action, leaseMs })], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
    let stopped = false;
    const queue = [], waits = [];
    const exited = new Promise(resolve => child.once('exit', () => { stopped = true; resolve(); }));
    child.on('message', value => { const next = waits.shift(); if (next) next(value); else queue.push(value); });
    const worker = { child, next() { return queue.length ? Promise.resolve(queue.shift()) : new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('Worker timed out')), 15000); waits.push(value => { clearTimeout(timer); resolve(value); }); }); }, async kill() { if (!stopped) child.kill(); await exited; } };
    children.push(worker);
    return worker;
  }
  return { ops, hosted, schemaName, spawn };
}

test('a separate Mastra worker cannot persist memory after parent deletion; durable stream survives its kill', { timeout: 30000 }, async t => {
  const c = await setup(t);
  const worker = c.spawn('writer');
  assert.equal((await worker.next()).phase, 'ready');
  await assert.rejects(c.hosted.coordinator.beginTurn('vict-conv-process', 'vict-actor-worker-actor'), { code: 'VICT_AGENT_THREAD_BUSY' });
  await createGovernedMemoryDeletionPort({ store: c.hosted.store, actorId: 'worker-actor' }).deletionPort.deleteConversationThread('process');
  worker.child.send('write');
  assert.equal((await worker.next()).status, 'fenced');
  await worker.kill();
  assert.equal(await c.ops.streamLedger.latestSeq('worker-stream'), 3);
  assert.deepEqual((await c.ops.streamLedger.listEventsFrom('worker-stream', 0)).map(row => row.seq), [1, 3]);
  assert.equal((await c.ops.coordination.pool.query(`SELECT count(*)::int AS n FROM "${c.schemaName}".mastra_threads`)).rows[0].n, 0);
});

test('kill after durable deletion fence leaves data inaccessible until an expired deletion lease resumes', { timeout: 30000 }, async t => {
  const c = await setup(t);
  const memory = await c.hosted.store.getStore('memory');
  const handle = await c.hosted.coordinator.beginTurn('vict-conv-process', 'vict-actor-worker-actor');
  await handle.run(() => memory.saveThread({ thread: { id: 'vict-conv-process', resourceId: 'vict-actor-worker-actor', title: 'Pending deletion', createdAt: new Date(), updatedAt: new Date() } }));
  await handle.release();
  const deleter = c.spawn('deletion', 1000);
  assert.equal((await deleter.next()).phase, 'deletion-fenced');
  await deleter.kill();
  await assert.rejects(c.hosted.coordinator.beginTurn('vict-conv-process', 'vict-actor-worker-actor'), { code: 'VICT_AGENT_THREAD_FENCED' });
  assert.equal((await c.ops.coordination.pool.query(`SELECT count(*)::int AS n FROM "${c.schemaName}".mastra_threads`)).rows[0].n, 1);
  await delay(1200);
  await createGovernedMemoryDeletionPort({ store: c.hosted.store, actorId: 'worker-actor' }).deletionPort.deleteConversationThread('process');
  assert.equal((await c.ops.coordination.pool.query(`SELECT count(*)::int AS n FROM "${c.schemaName}".mastra_threads`)).rows[0].n, 0);
  await assert.rejects(c.hosted.coordinator.beginTurn('vict-conv-process', 'vict-actor-worker-actor'), { code: 'VICT_AGENT_THREAD_FENCED' });
});
