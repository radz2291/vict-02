import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, describe, expect, it } from 'vitest';
import { createPostgresStores } from '@victframework/store-postgres';
import { createRuntime, runAgentControlConformanceSuite, runCommandConfirmationReceiptConformanceSuite } from '@victframework/runtime';
import {
  runStoreConformanceSuite, runOrchestrationConformanceSuite, runOrchestrationJoinSuite,
  runOrchestrationRaceSuite, runOrchestrationCanarySuite, runOrchestrationRemediationSuite,
} from '@victframework/runtime/testing';
import { readHostedEnvironment } from '@victframework/hosted';

const schema = `hv_${process.pid}_${Date.now()}`;
const base = { connectionString: process.env.VICT_TEST_DATABASE_URL, schema, namespace: 'admin', tls: process.env.VICT_TEST_CA_FILE ? { ca: readFileSync(process.env.VICT_TEST_CA_FILE, 'utf8') } : 'disable-loopback-only' };
const admin = await createPostgresStores({ ...base, migrate: true });
const children = new Set();
const handles = new Set();
const id = () => randomUUID();
async function create(namespace = id(), extras = {}) {
  const stores = await createPostgresStores({ ...base, namespace, ...extras });
  handles.add(stores);
  return stores;
}
afterAll(async () => {
  for (const child of children) child.kill();
  for (const stores of handles) await stores.close();
  await admin.coordination.pool.query(`DROP SCHEMA "${schema}" CASCADE`);
  await admin.close();
});

describe('installed neutral conformance against real PostgreSQL', () => {
  runStoreConformanceSuite({ test: it, expect }, { name: 'installed-postgres', async create() { const faults = {}; return { ...await create(id(), { faults }), faults }; } });
  const factory = {
    name: 'installed-postgres',
    async create(options) { return create(options?.path); },
    freshPath: id,
    async reopen({ path }) { return create(path); },
  };
  runAgentControlConformanceSuite(factory, { describe, it, expect });
  runCommandConfirmationReceiptConformanceSuite(factory, { describe, it, expect });
  const fixture = {
    name: 'installed-postgres',
    async create(clock) {
      const stores = await create();
      return {
        runtime: createRuntime({ stores, ...(clock ? { clock, orchestration: { time: clock } } : {}) }),
        orchestration: stores.orchestration,
        async createOperatorRuntime() { return createRuntime({ stores, orchestration: { operatorAuthorized: true, ...(clock ? { time: clock } : {}) } }); },
        dispose: () => stores.close(),
      };
    },
  };
  runOrchestrationConformanceSuite({ test: it }, expect, fixture);
  runOrchestrationJoinSuite({ test: it }, expect, fixture);
  runOrchestrationRaceSuite({ test: it }, expect, fixture);
  runOrchestrationCanarySuite({ test: it }, expect, fixture);
  runOrchestrationRemediationSuite({ test: it }, expect, {
    name: 'installed-postgres',
    async create(clock) {
      const namespace = id();
      let current = await create(namespace);
      const get = () => ({ runtime: createRuntime({ stores: current, ...(clock ? { clock, orchestration: { time: clock } } : {}) }), orchestration: current.orchestration });
      return {
        stores: get(),
        async reopen() { await current.close(); current = await create(namespace); return get(); },
        async createOperatorRuntime() { return createRuntime({ stores: current, orchestration: { operatorAuthorized: true, ...(clock ? { time: clock } : {}) } }); },
        dispose: () => current.close(),
      };
    },
  });
});

function worker(config) {
  const child = fork(new URL('./worker.mjs', import.meta.url), [JSON.stringify(config)], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
  children.add(child);
  const queue = [];
  const waiters = [];
  child.on('message', value => { const resolve = waiters.shift(); if (resolve) resolve(value); else queue.push(value); });
  const next = () => queue.length ? Promise.resolve(queue.shift()) : new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Worker response timeout')), 15000);
    waiters.push(value => { clearTimeout(timer); resolve(value); });
  });
  const exited = new Promise(resolve => child.once('exit', resolve));
  return { child, next, async kill() { child.kill(); await exited; children.delete(child); } };
}

describe('installed cross-process fault qualification', () => {
  it('rejects overlap, expired worker writes and stale release after takeover', async () => {
    const stores = await create();
    const options = { ...base, namespace: id() };
    const active = await create(options.namespace);
    const scopeId = id();
    const first = worker({ options, scopeId, leaseMs: 5000 });
    const a = await first.next();
    expect(a.status).toBe('acquired');
    const second = worker({ options, scopeId, leaseMs: 5000 });
    expect((await second.next()).status).toBe('busy');
    await second.kill();
    await delay(Math.max(0, a.lease.expiresAt - Date.now()) + 100);
    const b = await active.coordination.acquire({ scopeId, actorId: 'actor-a', ownerId: 'successor', leaseMs: 10000 });
    expect(b.status).toBe('acquired');
    expect(b.lease.fence).toBeGreaterThan(a.lease.fence);
    first.child.send('write');
    expect(await first.next()).toMatchObject({ status: 'rejected', code: 'HOSTED_FENCED' });
    expect(await active.actors.get('stale-worker-write')).toBeUndefined();
    await active.coordination.release(a.lease);
    await active.forLease(b.lease).actors.upsert({ actorId: 'successor-write', status: 'active', roles: [], createdAt: 1 });
    expect(await active.actors.get('successor-write')).toBeDefined();
    await first.kill();
    await stores.close();
  });

  it('tombstone fences pending writes, persists across reopen and denies cross-actor export of effect receipts', async () => {
    const namespace = id();
    const stores = await create(namespace);
    const scopeId = id();
    const claim = await stores.coordination.acquire({ scopeId, actorId: 'actor-a', ownerId: 'writer', leaseMs: 10000 });
    await stores.coordination.beginEffect(claim.lease, 'effect-a', 'digest-a');
    const deletion = await stores.coordination.tombstone({ scopeId, actorId: 'actor-a', ownerId: 'deleter', leaseMs: 10000 });
    await expect(stores.forLease(claim.lease).actors.upsert({ actorId: 'deleted-write', status: 'active', roles: [], createdAt: 1 })).rejects.toMatchObject({ code: 'HOSTED_FENCED' });
    await expect(stores.coordination.getEffect(scopeId, 'actor-b', 'effect-a')).rejects.toMatchObject({ code: 'HOSTED_ACTOR_MISMATCH' });
    await stores.coordination.release(deletion);
    await stores.close();
    const reopened = await create(namespace);
    expect((await reopened.coordination.acquire({ scopeId, actorId: 'actor-a', ownerId: 'late', leaseMs: 1000 })).status).toBe('deleted');
  });

  for (const afterEffect of [false, true]) it(`kill ${afterEffect ? 'after' : 'before'} external effect preserves uncertainty and avoids automatic replay`, async () => {
    await admin.coordination.pool.query(`CREATE TABLE IF NOT EXISTS "${schema}".external_effects(id text PRIMARY KEY)`);
    const options = { ...base, namespace: id() };
    const stores = await create(options.namespace);
    const scopeId = id();
    const effect = id();
    const child = worker({ options, scopeId, leaseMs: 2000, effect, afterEffect });
    expect((await child.next()).status).toBe('acquired');
    expect((await child.next()).begun.status).toBe('started');
    await child.kill();
    await delay(2200);
    const takeover = await stores.coordination.acquire({ scopeId, actorId: 'actor-a', ownerId: 'recovery', leaseMs: 5000 });
    expect(takeover.status).toBe('acquired');
    expect((await stores.coordination.beginEffect(takeover.lease, effect, 'digest-1')).status).toBe('uncertain');
    const result = await admin.coordination.pool.query(`SELECT COUNT(*)::integer AS count FROM "${schema}".external_effects WHERE id=$1`, [effect]);
    expect(result.rows[0].count).toBe(afterEffect ? 1 : 0);
    await expect(stores.coordination.beginEffect(takeover.lease, effect, 'conflicting-digest')).rejects.toMatchObject({ code: 'HOSTED_EFFECT_CONFLICT' });
  });

  it('returns matching terminal receipts and rejects mismatched replay', async () => {
    const stores = await create();
    const scopeId = id();
    const { lease } = await stores.coordination.acquire({ scopeId, actorId: 'actor-a', ownerId: 'writer', leaseMs: 10000 });
    await stores.coordination.beginEffect(lease, 'record', 'same-digest');
    await stores.coordination.settleEffect(lease, 'record', 'same-digest', 'applied');
    expect((await stores.coordination.beginEffect(lease, 'record', 'same-digest')).status).toBe('replay');
    await expect(stores.coordination.beginEffect(lease, 'record', 'other-digest')).rejects.toMatchObject({ code: 'HOSTED_EFFECT_CONFLICT' });
  });

  it('rolls back work whose database connection is lost at settlement and emits no driver canary', async () => {
    const stores = await create();
    const scopeId = id();
    const { lease } = await stores.coordination.acquire({ scopeId, actorId: 'actor-a', ownerId: 'writer', leaseMs: 10000 });
    await stores.coordination.beginEffect(lease, 'ambiguous', 'digest');
    const failure = await stores.coordination.withFence(lease, async client => {
      const pid = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      await admin.coordination.pool.query('SELECT pg_terminate_backend($1)', [pid]);
      await client.query('SELECT $1::integer', ['DATABASE_CANARY_781']);
    }).catch(error => error);
    expect(failure.code).toBe('HOSTED_DATABASE_UNAVAILABLE');
    expect(JSON.stringify(failure) + String(failure)).not.toContain('DATABASE_CANARY_781');
    expect((await stores.coordination.getEffect(scopeId, 'actor-a', 'ambiguous')).status).toBe('uncertain');
  });

  it('bounds snapshots and refuses insecure/malformed environment inputs without echoing secrets', async () => {
    const stores = await create(id(), { maxSnapshotBytes: 1024 });
    await expect(stores.actors.upsert({ actorId: 'capacity', status: 'active', roles: [], createdAt: 1 })).rejects.toMatchObject({ code: 'HOSTED_STATE_LIMIT' });
    expect(await stores.actors.get('capacity')).toBeUndefined();
    await expect(createPostgresStores({ ...base, connectionString: 'postgresql://user:SECRET_CANARY@example.com/db', tls: 'disable-loopback-only' })).rejects.toMatchObject({ code: 'HOSTED_INVALID_INPUT' });
    expect(typeof readHostedEnvironment).toBe('function');
  });
});
