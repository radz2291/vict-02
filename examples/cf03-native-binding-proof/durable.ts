import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { createSqliteApplicationData } from '@victframework/appdata-sqlite';
import {
  createRuntime,
  readDescriptionActivation,
  readDescriptionDefault,
} from '@victframework/runtime';
import { createSqliteStores } from '@victframework/store-sqlite';
import {
  capabilityId,
  contracts,
  graph,
  graphId,
  messageInput,
  recordId,
  resources,
  sendPermission,
  storedMessage,
} from './definition.js';

export async function openRelay(
  dir: string,
  options: { now?: () => number; afterCommit?: () => void } = {},
) {
  const dataAdapter = createSqliteApplicationData({
    path: join(dir, 'records.sqlite'),
    resources,
    contracts,
  });
  const stores = createSqliteStores({ path: join(dir, 'runs.sqlite') });
  const runtime = createRuntime({
    stores,
    clock: { now: options.now ?? Date.now },
    authority: { grants: [sendPermission] },
    orchestration: { concurrency: 1 },
  });
  const close = async () => {
    try {
      await stores.dispose();
    } finally {
      dataAdapter.close();
    }
  };
  try {
    const reader = { permissions: [], effect: 'read' } as const;
    const getDesk = async () =>
      dataAdapter.query({ resourceId: 'relay_desk', op: 'get', id: recordId }, reader);
    const desk = await getDesk();
    if (!desk.ok && desk.code !== 'DATA_UNKNOWN_IDENTITY') throw Error('RELAY_DESK_READ_FAILED');
    if (!desk.ok || !desk.row) {
      const result = await dataAdapter.mutate(
        {
          resourceId: 'relay_desk',
          op: 'create',
          input: { id: recordId, status: 'Awaiting update' },
        },
        { permissions: ['relay.seed'], effect: 'write' },
      );
      if (!result.ok) throw Error('RELAY_SEED_FAILED');
    }
    runtime.registerCapability({
      id: capabilityId,
      revision: '1',
      effect: 'write',
      idempotency: 'keyed',
      input: messageInput,
      output: storedMessage,
      permissions: [sendPermission],
      async invoke({ text }, context) {
        if (!context.idempotencyKey) throw Error('RELAY_MISSING_NATIVE_KEY');
        // Stable domain key from the real native retry context, not the HTTP request.
        const id = createHash('sha256').update(context.idempotencyKey).digest('hex');
        const result = await dataAdapter.mutate(
          {
            resourceId: 'relay_messages',
            op: 'create',
            idempotencyKey: id,
            input: { id, text, author: 'Dispatcher', participant: 'user' },
          },
          { permissions: [sendPermission], effect: 'write' },
        );
        if (!result.ok) throw Error('RELAY_MESSAGE_WRITE_FAILED');
        // Synthetic fault injection occurs AFTER SQLite commits. The runtime
        // sees a throw and records a retry rather than a completed effect.
        options.afterCommit?.();
        const row = storedMessage.parse(result.row);
        if (!row.ok) throw Error('RELAY_MESSAGE_RECEIPT_INVALID');
        return row.value;
      },
    });
    const selected = await stores.catalog.getSelection(graphId);
    const activation = selected
      ? await runtime.restoreActivation(graph)
      : await runtime.activate(graph);
    if (!activation.ok)
      throw Error('RELAY_ACTIVATION_REFUSED ' + JSON.stringify(activation.issues ?? []));
    const activationVersion = activation.activationVersion;
    if (selected && selected.activationVersion !== activationVersion)
      throw Error('RELAY_SELECTION_CHANGED');
    return {
      dataAdapter,
      stores,
      runtime,
      activationVersion,
      close,
      runtimeEvidence: {
        readSelection: (id: string) => readDescriptionDefault(stores.catalog, id),
        async readActivationIdentity(version: string) {
          const structure = await readDescriptionActivation(stores.catalog, version);
          return (
            structure && {
              graphId: structure.graphId,
              activationVersion: structure.activationVersion,
              structure,
            }
          );
        },
      },
      async view() {
        const [messages, desk] = await Promise.all([
          dataAdapter.query({ resourceId: 'relay_messages', op: 'list', limit: 30 }, reader),
          getDesk(),
        ]);
        if (!messages.ok || !desk.ok || !desk.row) throw Error('RELAY_RECORDS_UNAVAILABLE');
        return { messages: messages.rows ?? [], desk: desk.row };
      },
      async recover(runId: string) {
        const run = await stores.orchestration!.getOrchestrationRun(runId);
        if (!run || run.graphId !== graphId || run.activationVersion !== activationVersion) {
          throw Error('RELAY_RUN_UNAVAILABLE');
        }
        await runtime.recoverOrchestration({ concurrency: 1 });
        const timers = await runtime.processDueTimers({ runId });
        const after = await runtime.resumeRun(runId, { concurrency: 1 });
        return { runId: after.runId, status: after.status, timersFired: timers.fired };
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
