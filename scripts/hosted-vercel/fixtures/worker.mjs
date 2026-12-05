import { createPostgresStores } from '@victframework/store-postgres';
const config = JSON.parse(process.argv[2]);
const stores = await createPostgresStores(config.options);
const claim = await stores.coordination.acquire({ scopeId: config.scopeId, actorId: 'actor-a', ownerId: `worker-${process.pid}`, leaseMs: config.leaseMs ?? 1500 });
process.send({ phase: 'claim', ...claim });
if (claim.status !== 'acquired') { await stores.close(); process.exit(0); }
const lease = claim.lease;
if (config.effect) {
  const begun = await stores.coordination.beginEffect(lease, config.effect, 'digest-1');
  if (config.afterEffect) await stores.coordination.pool.query(`INSERT INTO "${config.options.schema}".external_effects(id) VALUES($1)`, [config.effect]);
  process.send({ phase: 'effect', begun, afterEffect: !!config.afterEffect });
}
process.on('message', async message => {
  if (message === 'write') {
    try {
      await stores.coordination.runWithLease(lease, () => stores.actors.upsert({ actorId: 'stale-worker-write', status: 'active', roles: [], createdAt: 1 }));
      process.send({ phase: 'write', status: 'written' });
    } catch (error) { process.send({ phase: 'write', status: 'rejected', code: error.code }); }
  }
  if (message === 'close') { await stores.close(); process.exit(0); }
});
