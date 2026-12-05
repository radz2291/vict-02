import { createPostgresStores } from '@victframework/store-postgres';
import { createPostgresMastraStore } from '@victframework/mastra';
const config = JSON.parse(process.argv[2]);
const ops = await createPostgresStores(config.database);
const hosted = await createPostgresMastraStore({ coordination: ops.coordination, schemaName: config.schemaName, migration: 'verify', leaseMs: config.leaseMs });
const threadId = 'vict-conv-process';
const resourceId = 'vict-actor-worker-actor';
const memory = await hosted.store.getStore('memory');
if (config.action === 'deletion') {
  await hosted.coordinator.withDeletion(threadId, resourceId, async () => {
    process.send({ phase: 'deletion-fenced' });
    await new Promise(() => {});
  });
} else {
  const handle = await hosted.coordinator.beginTurn(threadId, resourceId);
  await handle.run(async () => {
    await memory.saveThread({ thread: { id: threadId, resourceId, title: 'Process fixture', createdAt: new Date(), updatedAt: new Date() } });
    await ops.streamLedger.appendEvent({ streamId: 'worker-stream', kind: 'response.started', payload: '{"actorId":"worker-actor","agentProfileVersion":"p","kind":"response.started","threadId":"vict-conv-process","turnId":"turn-process"}', at: 1 });
    await ops.streamLedger.appendEvent({ streamId: 'worker-stream', kind: 'text.delta', payload: '{"actorId":"worker-actor","agentProfileVersion":"p","delta":"transient","kind":"text.delta","threadId":"vict-conv-process","turnId":"turn-process"}', at: 2 });
    await ops.streamLedger.appendEvent({ streamId: 'worker-stream', kind: 'content.completed', payload: '{"actorId":"worker-actor","agentProfileVersion":"p","contentRef":"conversation:vict-actor-worker-actor/vict-conv-process/turn-process","kind":"content.completed","threadId":"vict-conv-process","turnId":"turn-process"}', at: 3 });
  });
  process.send({ phase: 'ready' });
  process.on('message', async message => {
    if (message !== 'write') return;
    try {
      await handle.run(() => memory.updateThread({ id: threadId, title: 'late write', metadata: {} }));
      process.send({ phase: 'write', status: 'unexpected-success' });
    } catch (error) { process.send({ phase: 'write', status: 'fenced', code: error.code }); }
  });
}
