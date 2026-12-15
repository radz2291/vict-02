import assert from 'node:assert/strict';
import { test } from 'vitest';
import { AgentReasoningLiveHub } from '@victframework/runtime';
import {
  createMastraProviderSummarySource,
  openMastraProviderSummary,
  type MastraProviderSummaryPart,
} from '../src/provider-summary.js';

const route = {
  provider: 'fixture', model: 'fixture/model', endpoint: 'fixture-endpoint',
  adapterRevision: 'fixture-adapter', configurationRevision: 'summary-opt-in-test',
};
const setup = () => {
  const hub = new AgentReasoningLiveHub<string>({
    authorize: (actor, scope) => actor === scope.actorId,
  });
  const source = createMastraProviderSummarySource({
    route, displayEvidenceId: 'synthetic-evidence-only',
    decode(raw): MastraProviderSummaryPart | undefined {
      const event = raw as { type?: string; id: string; text: string };
      if (event.type === 'provider.approved-summary.started') return { phase: 'start', nativeId: event.id };
      if (event.type === 'provider.approved-summary.delta') return { phase: 'delta', nativeId: event.id, text: event.text };
      if (event.type === 'provider.approved-summary.ended') return { phase: 'end', nativeId: event.id };
    },
  });
  return { hub, source };
};
const args = (a: ReturnType<typeof setup>, actor: string, abort: AbortController) => ({
  providerId: route.provider, modelId: route.model, adapterRevision: route.adapterRevision,
  binding: { ...a, route, resolveWorkspaceId: () => 'test-workspace' },
  scope: { actorId: actor, turnId: 'turn-' + actor, threadId: 'thread-' + actor, streamId: 'stream-' + actor },
  signal: abort.signal,
});

test('unmatched route, unavailable scope and wrong adapter/source stay private', async () => {
  const a = setup();
  assert.equal(a.source.forCurrentTurn(), undefined);
  const input = args(a, 'first', new AbortController());
  for (const key of ['provider', 'model', 'endpoint', 'adapterRevision', 'configurationRevision'] as const) {
    assert.equal(openMastraProviderSummary({
      ...input, binding: { ...input.binding, route: { ...route, [key]: 'different' } },
    }), undefined);
  }
  assert.equal(openMastraProviderSummary({ ...input, modelId: 'not-admitted' }), undefined);
  assert.equal(openMastraProviderSummary({
    ...input, binding: { ...input.binding, source: { forCurrentTurn: () => undefined } },
  }), undefined);
  assert.equal(openMastraProviderSummary({
    ...input, binding: { ...input.binding, resolveWorkspaceId: () => undefined },
  }), undefined);
  assert.equal(await a.hub.subscribe('first', 'stream-first'), undefined);
});

test('two overlapping admitted summaries isolate exact scopes and fence Stop', async () => {
  const a = setup();
  const otherSource = setup().source;
  const stop = new AbortController();
  const first = openMastraProviderSummary(args(a, 'first', stop))!;
  const second = openMastraProviderSummary(args(a, 'second', new AbortController()))!;
  assert.ok(first && second);
  assert.equal(await a.hub.subscribe('second', 'stream-first'), undefined);
  const one = (await a.hub.subscribe('first', 'stream-first'))!;
  const two = (await a.hub.subscribe('second', 'stream-second'))!;
  const event = (phase: string, text?: string) => ({ type: 'provider.approved-summary.' + phase, id: 'same-native-id', text });
  const gate = Promise.withResolvers<void>();
  const captured = Promise.withResolvers<(nativeEvent: unknown) => void>();
  const firstTask = first.run(async () => {
    assert.equal(otherSource.forCurrentTurn(), undefined);
    const publish = a.source.forCurrentTurn()!;
    assert.ok(publish);
    captured.resolve(publish);
    publish(event('started'));
    publish({ type: 'provider.private-thought', id: 'same-native-id', text: 'PRIVATE-CANARY' });
    publish(event('delta', 'first'));
    await gate.promise;
    assert.equal(a.source.forCurrentTurn(), undefined);
    publish(event('delta', 'LATE-CANARY'));
  });
  await second.run(async () => {
    await captured.promise;
    const publish = a.source.forCurrentTurn()!;
    publish(event('started'));
    publish(event('delta', 'second-1'));
    publish(event('delta', 'second-2'));
    publish(event('ended'));
    second.finish('completed');
  });
  const firstStart = (await one.events.next()).value;
  assert.equal(firstStart.kind, 'reasoning.started');
  assert.equal(firstStart.displayKind, 'summary');
  const stale = (await one.events.next()).value;
  assert.equal(stale.delta, 'first');
  const reconnect = (await a.hub.subscribe('first', 'stream-first'))!;
  assert.equal(reconnect.continuity, 'transient-not-replayed');
  reconnect.close();
  stop.abort();
  first.finish('completed'); // Must not replace the cancellation.
  gate.resolve();
  await firstTask;
  assert.equal(one.mayWrite(stale), false);
  const cancelled = (await one.events.next()).value;
  assert.equal(cancelled.kind, 'reasoning.ended');
  assert.equal(cancelled.outcome, 'cancelled');
  assert.equal((await one.events.next()).done, true);
  const observed = [];
  for await (const value of two.events) observed.push(value);
  assert.deepEqual(observed.map(e => e.kind), ['reasoning.started','reasoning.delta','reasoning.delta','reasoning.ended']);
  assert.ok(observed.every(e => e.actorId === 'second' && e.streamId === 'stream-second'));
  assert.deepEqual(observed.flatMap(e => e.kind === 'reasoning.delta' ? [e.delta] : []), ['second-1','second-2']);
  assert.doesNotMatch(JSON.stringify(observed), /CANARY/);
});

test('native admitted executor surfaces a synthetic provider summary without putting it in durable events', async () => {
  const { mkdtempSync } = await import('node:fs');
  const { randomUUID } = await import('node:crypto');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { AgentTurnService } = await import('@victframework/control');
  const {
    AgentProfileRegistry, AgentStreamHub, authenticatedActorContext, createInMemoryAgentControlStores,
  } = await import('@victframework/runtime');
  const {
    createDedicatedMastraStore, createDeterministicOfflineModel, createGovernedMemoryDeletionPort,
    MASTRA_ADAPTER_COMPATIBILITY, MASTRA_ADAPTER_REVISION, MastraSanitizedLogger, OFFLINE_MODEL_ID, OFFLINE_MODEL_PROVIDER,
  } = await import('@victframework/mastra');
  const { prepareMastraTurnExecutor } = await import('../src/turn-executor.js');
  const profileId = 'tori.provider.summary.fixture';
  const actorId = 'fixture.owner';
  const cfg = { ...route, provider: OFFLINE_MODEL_PROVIDER, model: OFFLINE_MODEL_ID, adapterRevision: MASTRA_ADAPTER_REVISION };
  const summaryHub = new AgentReasoningLiveHub<string>({ authorize: (actor, scope) => actor === scope.actorId });
  const source = createMastraProviderSummarySource({
    route: cfg, displayEvidenceId: 'synthetic-native-provenance',
    decode(event) {
      switch (event) {
        case 1: return { phase: 'start', nativeId: 'summary' };
        case 2: return { phase: 'delta', nativeId: 'summary', text: 'TRANSIENT-CANARY-1' };
        case 3: return { phase: 'delta', nativeId: 'summary', text: 'TRANSIENT-CANARY-2' };
        case 4: return { phase: 'end', nativeId: 'summary' };
      }
    },
  });
  const modelEntered = Promise.withResolvers<void>();
  const allowProvider = Promise.withResolvers<void>();
  const base = createDeterministicOfflineModel();
  const model = {
    ...base,
    async doStream(...params: Parameters<typeof base.doStream>) {
      const offer = source.forCurrentTurn();
      assert.ok(offer, 'native model dispatch inherits the exact VICT summary source');
      modelEntered.resolve();
      await allowProvider.promise;
      for (const event of [1, 2, 'RAW-CANARY', 3, 4]) offer(event);
      return base.doStream(...params);
    },
  };
  const stores = createInMemoryAgentControlStores();
  await stores.actors.upsert({ actorId, roles: [], scopes: ['agent.turn.start', 'run.read'], status: 'active', createdAt: Date.now() });
  const actor = authenticatedActorContext(await stores.actors.get(actorId), actorId)!;
  const registry = new AgentProfileRegistry({ resolveCapabilityRevision: () => false });
  const instructions = { id: 'fixture.instructions', revision: '1' };
  const memoryPolicy = { id: 'fixture.memory', revision: '1' };
  registry.installArtifacts([
    { kind: 'instructions', ...instructions, text: 'Respond briefly.' },
    { kind: 'memory-policy', ...memoryPolicy, config: { lastMessages: 4, workingMemory: { enabled: false }, semanticRecall: false } },
  ]);
  registry.registerProfile({
    schema: 'vict.agent-profile@1', id: profileId, revision: '1', instructions, memoryPolicy,
    modelProfile: { id: 'fixture.summary.model', revision: '1', provider: OFFLINE_MODEL_PROVIDER, routerModel: OFFLINE_MODEL_PROVIDER + '/' + OFFLINE_MODEL_ID },
    generation: {}, turnPolicy: { maxSteps: 2, maxToolCalls: 1, onLimit: 'fail-closed' },
    adapter: MASTRA_ADAPTER_COMPATIBILITY, capabilities: [],
  });
  const activation = registry.activateAgentProfile({ id: profileId, revision: '1' });
  const day = 86_400_000;
  const dir = mkdtempSync(join(tmpdir(), 'vict-provider-summary-'));
  const memory = await createDedicatedMastraStore({ dataDir: dir, retention: { messagesMaxAgeMs: day, threadsMaxAgeMs: day, spansMaxAgeMs: day } });
  const { coordinator: threadCoordinator } = createGovernedMemoryDeletionPort({ store: memory.store, actorId });
  let service: InstanceType<typeof AgentTurnService>;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const hub = new AgentStreamHub({ ledger: stores.streamLedger });
  const logs: unknown[] = [];
  const prepared = prepareMastraTurnExecutor({
    stores, hub, activation, allowedTools: [],
    agentConfig: {
      store: memory.store, threadCoordinator, modelFactory: () => model,
      tracing: { sampling: { type: 'never' } },
      logger: new MastraSanitizedLogger(record => logs.push(record)),
    },
    providerSummary: {
      source, route: cfg, hub: summaryHub,
      resolveWorkspaceId: turn => turn.actorId === actorId && turn.threadId === 'fixture.summary.thread'
        ? 'fixture.workspace' : undefined,
    },
    capabilityBridge: {
      resolveCapability: () => undefined,
      invoke: async () => assert.fail('No tools'),
      recordInvocationIntent: args => service.recordToolInvocationIntent(args),
      claimInvocationRun: args => stores.invocations.claimInvocationRun(args),
      settleInvocationRun: args => stores.invocations.settleInvocationRun(args),
      settleInvocationPending: args => stores.invocations.settleInvocationPending(args),
      reconcileAbandonedRun: args => stores.invocations.reconcileAbandonedRun(args),
      requestApproval: args => service.requestApproval(args),
      consumeApproval: args => service.consumeApproval(args),
      updateInvocationStatus: args => stores.invocations.updateInvocationStatus(args),
    },
  });
  service = new AgentTurnService({
    stores, ids: { turnId: randomUUID, streamId: randomUUID, invocationId: randomUUID,
      approvalId: randomUUID, idempotencyKey: randomUUID, cancelId: randomUUID },
    resolveAdmission: () => ({
      executor: prepared.executor, binding: {
        schema: 'vict.agent-turn-admission@1', applicationId: 'fixture.summary', applicationReleaseVersion: 'fixture-release',
        releaseSelectionRevision: 1, selectionId: 'fixture-selection', settingsRevision: '1', policyRevision: '1',
        agentProfileVersion: activation.agentProfileVersion, activationVersion: activation.activationVersion,
        providerConnectionId: 'fixture.connection', providerId: OFFLINE_MODEL_PROVIDER, modelId: OFFLINE_MODEL_ID,
        behaviorMode: 'normal', allowedTools: [],
      },
    }),
  });
  let outcomePromise: Promise<unknown> | undefined;
  try {
    const started = await service.startTurn(actor, { threadId: 'fixture.summary.thread', input: 'Safe input', idempotencyKey: 'fixture-summary' });
    outcomePromise = started.outcomePromise;
    await Promise.race([modelEntered.promise, new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error('Native provider did not get the exact summary binding')), 4000);
    })]);
    const sub = (await summaryHub.subscribe(actorId, started.turn.streamId))!;
    assert.ok(sub);
    allowProvider.resolve();
    const frames = [];
    for await (const e of sub.events) frames.push(e);
    const outcome = await started.outcomePromise;
    assert.equal(outcome.status, 'completed');
    assert.deepEqual(frames.flatMap(e => e.kind === 'reasoning.delta' ? [e.delta] : []), ['TRANSIENT-CANARY-1', 'TRANSIENT-CANARY-2']);
    const durable = await stores.streamLedger.listEventsFrom(started.turn.streamId, 0);
    const memoryDomain = await memory.store.getStore('memory');
    assert.ok(memoryDomain);
    const transcript = await memoryDomain.listMessages({ threadId: started.turn.threadId });
    assert.ok(transcript.messages.length > 0);
    assert.doesNotMatch(JSON.stringify({ durable, outcome, transcript, logs }), /CANARY|reasoning\.delta/);
    assert.equal(base.invocationCount(), 1);
  } finally {
    allowProvider.resolve();
    clearTimeout(timeout);
    await outcomePromise;
    await prepared.productAgent.flush();
    await memory.close();
  }
});
