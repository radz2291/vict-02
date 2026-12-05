import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createPostgresStores } from '@victframework/store-postgres';
import { createRuntime } from '@victframework/runtime';
import { neutralJsonContract } from '@victframework/sdk';
import { createPostgresMastraStore, createGovernedMemoryDeletionPort, MastraConversationExportPort } from '@victframework/mastra';

test('quiescent pg_dump/pg_restore preserves both owned domains, exact activations, uncertainty and tombstones', { timeout: 60000 }, async () => {
  const url = new URL(process.env.VICT_TEST_DATABASE_URL);
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname), 'Qualification backup uses only the owned local PostgreSQL process.');
  assert.ok(process.env.VICT_TEST_PG_BIN, 'VICT_TEST_PG_BIN must point to real pg_dump/pg_restore tools.');
  const suffix = randomUUID().replaceAll('-', '').slice(0, 16);
  const schema = `backup_ops_${suffix}`;
  const schemaName = `backup_mem_${suffix}`;
  const options = { connectionString: url.toString(), namespace: 'backup-consumer', schema, tls: process.env.VICT_TEST_CA_FILE ? { ca: readFileSync(process.env.VICT_TEST_CA_FILE, 'utf8') } : 'disable-loopback-only' };
  let operational = await createPostgresStores({ ...options, migrate: true });
  let memory = await createPostgresMastraStore({ coordination: operational.coordination, schemaName, migration: 'apply' });
  const bindRuntime = stores => createRuntime({ stores }).registerCapability({ id: 'records.identity', revision: '1', effect: 'pure', input: neutralJsonContract, output: neutralJsonContract, invoke: value => value });
  const graph = { id: 'backup-records', entry: 'identity', nodes: [{ id: 'identity', capability: 'records.identity' }], edges: [] };
  const activated = await bindRuntime(operational).activate(graph);
  assert.equal(activated.ok, true);
  await operational.actors.upsert({ actorId: 'actor-a', status: 'active', roles: ['viewer'], createdAt: 1 });
  const effectLease = await operational.coordination.acquire({ scopeId: 'uncertain-effect', actorId: 'actor-a', ownerId: 'origin', leaseMs: 30000 });
  await operational.coordination.beginEffect(effectLease.lease, 'issued-effect', 'argument-digest');
  await operational.coordination.release(effectLease.lease);
  const domain = await memory.store.getStore('memory');
  for (const name of ['retained', 'deleted']) {
    const handle = await memory.coordinator.beginTurn(`vict-conv-${name}`, 'vict-actor-actor-a');
    try {
      await handle.run(async () => {
        await domain.saveThread({ thread: { id: `vict-conv-${name}`, resourceId: 'vict-actor-actor-a', title: 'Backup fixture', createdAt: new Date(), updatedAt: new Date() } });
        await domain.saveMessages({ messages: [{ id: `msg-${name}`, threadId: `vict-conv-${name}`, resourceId: 'vict-actor-actor-a', role: 'user', content: { format: 2, parts: [{ type: 'text', text: 'Owned test message' }] }, createdAt: new Date() }] });
      });
    } finally { await handle.release(); }
  }
  await createGovernedMemoryDeletionPort({ store: memory.store, actorId: 'actor-a' }).deletionPort.deleteConversationThread('deleted');
  // No writers remain; one PostgreSQL dump snapshot includes both owned domains.
  await memory.close();
  await operational.close();
  const dir = join(process.cwd(), 'backup-evidence');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${suffix}.dump`);
  const env = { ...process.env, PGHOST: url.hostname, PGPORT: url.port || '5432', PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password), PGDATABASE: decodeURIComponent(url.pathname.slice(1)), PGSSLMODE: process.env.VICT_TEST_CA_FILE ? 'verify-full' : 'disable', ...(process.env.VICT_TEST_CA_FILE ? { PGSSLROOTCERT: process.env.VICT_TEST_CA_FILE } : {}) };
  const binary = name => join(process.env.VICT_TEST_PG_BIN, name + (process.platform === 'win32' ? '.exe' : ''));
  const run = (name, args) => {
    const result = spawnSync(binary(name), args, { env, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    assert.equal(result.status, 0, `${name} failed (diagnostics intentionally omitted from public assertion).`);
  };
  run('pg_dump', ['--format=custom', '--no-owner', '--schema', schema, '--schema', schemaName, '--file', file]);
  assert.ok(readFileSync(file).length > 1000);
  operational = await createPostgresStores(options);
  await operational.coordination.pool.query(`DROP SCHEMA "${schemaName}" CASCADE`);
  await operational.coordination.pool.query(`DROP SCHEMA "${schema}" CASCADE`);
  await operational.close();
  run('pg_restore', ['--exit-on-error', '--no-owner', '--dbname', env.PGDATABASE, file]);
  operational = await createPostgresStores(options);
  memory = await createPostgresMastraStore({ coordination: operational.coordination, schemaName, migration: 'verify' });
  try {
    assert.equal((await operational.actors.get('actor-a')).status, 'active');
    assert.equal((await operational.coordination.getEffect('uncertain-effect', 'actor-a', 'issued-effect')).status, 'uncertain');
    const restored = await bindRuntime(operational).restoreActivation(graph, { activationVersion: activated.activationVersion });
    assert.equal(restored.ok, true);
    assert.equal(restored.activationVersion, activated.activationVersion);
    const exported = await new MastraConversationExportPort({ store: memory.store, threadCoordinator: memory.coordinator, actorId: 'actor-a' }).exportConversationThread('retained');
    assert.equal(exported.messages[0].text, 'Owned test message');
    await assert.rejects(memory.coordinator.beginTurn('vict-conv-deleted', 'vict-actor-actor-a'), { code: 'VICT_AGENT_THREAD_FENCED' });
    await assert.rejects(operational.forLease(effectLease.lease).actors.list(), { code: 'HOSTED_FENCED' });
  } finally {
    await memory.close();
    await operational.coordination.pool.query(`DROP SCHEMA "${schemaName}" CASCADE`);
    await operational.coordination.pool.query(`DROP SCHEMA "${schema}" CASCADE`);
    await operational.close();
  }
});
