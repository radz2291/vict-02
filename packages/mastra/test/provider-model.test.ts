import { Agent } from '@mastra/core/agent';
import { AgentTurnService } from '@victframework/control';
import { authenticatedActorContext, createInMemoryAgentControlStores, type AgentTurnAdmissionBinding } from '@victframework/runtime';
import { afterEach, expect, it, vi } from 'vitest';
import { checkMastraRouterModel, listMastraRouterProviders, MastraRouterBindingError, prepareMastraRouterModelFactory } from '../src/provider-model.js';

const pairs = [
  {
    providerId: 'ollama-cloud',
    modelId: 'gemma4:31b',
    route: 'https://ollama.com/v1/chat/completions',
    credentialReference: 'FIXTURE_A',
  },
  {
    providerId: 'zai',
    modelId: 'glm-4.7-flash',
    route: 'https://api.z.ai/api/paas/v4/chat/completions',
    credentialReference: 'FIXTURE_B',
  },
] as const;

function selection(pair: (typeof pairs)[number]) {
  return {
    pin: {
      id: pair.providerId,
      revision: '1',
      routerModel: `${pair.providerId}/${pair.modelId}`,
      provider: pair.providerId,
      providerCredentialVar: pair.credentialReference,
    },
    connection: {
      providerId: pair.providerId,
      allowedModels: [pair.modelId],
      credentialReference: pair.credentialReference,
      enabled: true,
    },
  };
}

function fixtureResponse(providerId: string, modelId: string): Response {
  const events = [
    { choices: [{ index: 0, delta: { role: 'assistant', content: modelId } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 4, completion_tokens: 5, total_tokens: 9 } },
  ];
  const sse =
    events
      .map(
        (event) =>
          'data: ' +
          JSON.stringify({
            id: providerId,
            model: modelId,
            created: 1,
            ...event,
          }),
      )
      .join('\n\n') + '\n\ndata: [DONE]\n\n';
  return new Response(sse, { headers: { 'content-type': 'text/event-stream' } });
}

afterEach(() => vi.unstubAllGlobals());

it('reuses the native router for two exact fixture routes with isolated credentials and dispatches', async () => {
  const reads = vi.fn(async (name: string) => 'offline-key-' + name);
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (url: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(url, init);
    const chosen = pairs.find((pair) => pair.route === request.url);
    if (!chosen) throw new Error('Unexpected destination for fixture request.');
    const body = (await request.json()) as { model: string };
    expect(body.model).toBe(chosen.modelId);
    expect(request.headers.get('authorization')).toBe(
      'Bearer offline-key-' + chosen.credentialReference,
    );
    calls.push(chosen.providerId);
    return fixtureResponse(chosen.providerId, chosen.modelId);
  });
  const results = await Promise.all(
    pairs.map(async (pair) => {
      const { pin, connection } = selection(pair);
      const factory = await prepareMastraRouterModelFactory({
        pin,
        connection,
        credentials: { get: reads },
      });
      const model = factory(pin) as import('@mastra/core/llm').ModelRouterLanguageModel;
      expect(model.serializeForSpan()).not.toHaveProperty('apiKey');
      expect(() => factory({ ...pin, revision: 'changed' })).toThrow('VICT_MASTRA_ROUTE_DENIED');
      const agent = new Agent({
        id: pin.id,
        name: pin.id,
        instructions: 'Return the fixture response.',
        model,
      });
      const stream = await agent.stream('Use the fixture.', {
        maxSteps: 1,
        modelSettings: { maxRetries: 0 },
      });
      return await stream.text;
    }),
  );
  expect(results).toEqual(pairs.map((pair) => pair.modelId));
  expect(calls.sort()).toEqual(pairs.map((pair) => pair.providerId).sort());
  expect(reads.mock.calls.flat().sort()).toEqual(
    pairs.map((pair) => pair.credentialReference).sort(),
  );
});

it('fails closed before reading a disabled, mismatched, or unapproved connection', async () => {
  const get = vi.fn(async () => 'offline-key');
  const { pin, connection } = selection(pairs[0]);
  for (const candidate of [
    { ...connection, enabled: false },
    { ...connection, credentialReference: 'FIXTURE_B' },
    { ...connection, allowedModels: [] },
    { ...connection, providerId: 'zai' },
  ]) {
    await expect(
      prepareMastraRouterModelFactory({ pin, connection: candidate, credentials: { get } }),
    ).rejects.toMatchObject({ code: 'VICT_MASTRA_ROUTE_DENIED' });
  }
  expect(get).not.toHaveBeenCalled();
});

it('does not cache a revoked or rotated secret and does not echo upstream credential errors', async () => {
  const { pin, connection } = selection(pairs[0]);
  const get = vi.fn(async (_name: string): Promise<string | undefined> => 'rotated-key');
  get.mockResolvedValueOnce('old-key');
  get.mockRejectedValueOnce(new Error('upstream-private-canary'));
  const options = { pin, connection, credentials: { get } };
  const first = await prepareMastraRouterModelFactory(options);
  await expect(prepareMastraRouterModelFactory(options)).rejects.toThrow(
    /^VICT_MASTRA_ROUTE_CREDENTIAL_UNAVAILABLE$/,
  );
  const next = await prepareMastraRouterModelFactory(options);
  expect(first(pin)).not.toBe(next(pin));
  expect(get).toHaveBeenCalledTimes(3);
  const headers: string[] = [];
  vi.stubGlobal('fetch', async (url: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(url, init);
    expect(request.url).toBe(pairs[0].route);
    headers.push(request.headers.get('authorization') ?? '');
    return fixtureResponse(pairs[0].providerId, pairs[0].modelId);
  });
  for (const [i, factory] of [first, next, first].entries()) {
    const model = factory(pin) as import('@mastra/core/llm').ModelRouterLanguageModel;
    const agent = new Agent({
      id: 'rotation-' + i,
      name: 'Rotation fixture',
      instructions: 'Return the fixture response.',
      model,
    });
    expect(await (await agent.stream('Use the fixture.', { maxSteps: 1 })).text).toBe(
      pairs[0].modelId,
    );
  }
  expect(headers).toEqual(['Bearer old-key', 'Bearer rotated-key', 'Bearer old-key']);
});

it('lists the installed Mastra providers without leaking configuration or routing credentials', async () => {
  const { getProviderConfig } = await import('@mastra/core/llm');
  const catalog = listMastraRouterProviders();
  for (const pair of pairs) {
    const entry = catalog.find((item) => item.providerId === pair.providerId);
    expect(entry).toBeDefined();
    expect(Object.keys(entry!).sort()).toEqual(['label', 'modelIds', 'providerId']);
    expect(entry!.modelIds).toContain(pair.modelId);
    expect(entry!.modelIds).toEqual([...new Set(getProviderConfig(pair.providerId)!.models)].sort());
    expect(Object.isFrozen(entry!.modelIds)).toBe(true);
  }
  expect(catalog.some((item) => item.providerId === 'openai')).toBe(true);
  expect(Object.isFrozen(catalog)).toBe(true);
});

it('checks selected named routes with the native agent and no tool or conversation payload', async () => {
  let calls = 0;
  vi.stubGlobal('fetch', async (url: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(url, init);
    const pair = pairs.find((entry) => entry.route === request.url);
    if (!pair) throw new Error('Unexpected fixture destination.');
    const body = (await request.json()) as { model: string; tools?: unknown[] };
    expect(body.model).toBe(pair.modelId);
    expect(body.tools ?? []).toEqual([]);
    expect(request.headers.get('authorization')).toBe('Bearer offline-key-' + pair.credentialReference);
    calls++;
    return Response.json({
      id: 'fixture-check', object: 'chat.completion', created: 1, model: pair.modelId,
      choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 },
    });
  });
  for (const pair of pairs) {
    const config = { ...selection(pair), credentials: { async get(name: string) { return 'offline-key-' + name; } } };
    expect(await checkMastraRouterModel(config)).toBe('passed');
    expect(await checkMastraRouterModel({ ...config, pin: { ...config.pin, routerModel: pair.providerId + '/unknown' } })).toBe('unsupported');
  }
  expect(calls).toBe(pairs.length);
});

it('keeps an exact registry tilde model from durable admission to intercepted transport, without aliases or fallback', async () => {
  const provider = 'openrouter';
  const modelId = '~anthropic/claude-sonnet-latest';
  const credentialReference = 'FIXTURE_TILDE_ACCOUNT';
  const exactConnection = { providerId: provider, credentialReference, allowedModels: [modelId], enabled: true };
  const exactPin = { id: 'tilde-fixture', revision: '1', provider, providerCredentialVar: credentialReference,
    routerModel: provider + '/' + modelId };
  expect(listMastraRouterProviders().find((entry) => entry.providerId === provider)?.modelIds).toContain(modelId);
  const owner = authenticatedActorContext(
    { actorId: 'fixture-owner', status: 'active', roles: ['administrator'], createdAt: 0 }, 'fixture-owner',
  );
  const stores = createInMemoryAgentControlStores();
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    expect(request.url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(request.headers.get('authorization')).toBe('Bearer offline-tilde-fixture');
    const body = await request.json() as { model: string };
    expect(body.model).toBe(modelId);
    calls.push(body.model);
    return Response.json({ id: 'fictional-response', model: modelId,
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'OK' } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
  });
  let desiredModel = modelId;
  let connection = exactConnection;
  let secret: string | undefined = 'offline-tilde-fixture';
  const readCredential = vi.fn(async (ref: string) => ref === credentialReference ? secret : undefined);
  let idCounter = 0;
  const id = () => 'fixture-' + String(++idCounter);
  const turns = new AgentTurnService({ stores, ids: {
    turnId: id, streamId: id, cancelId: id, invocationId: id, approvalId: id, idempotencyKey: id,
  }, async resolveAdmission({ actor }) {
    if (actor.actorId !== owner.actorId) return;
    const pin = { ...exactPin, routerModel: provider + '/' + desiredModel };
    const binding: AgentTurnAdmissionBinding = {
      schema: 'vict.agent-turn-admission@1', applicationId: 'fixture.agent', applicationReleaseVersion: 'release-1',
      releaseSelectionRevision: 1, selectionId: 'owner-selection', settingsRevision: '1', policyRevision: '1',
      agentProfileVersion: 'profile-1', activationVersion: 'activation-1', providerConnectionId: 'chosen-account',
      providerId: provider, modelId: desiredModel, behaviorMode: 'chat-only', allowedTools: [],
    };
    let factory: Awaited<ReturnType<typeof prepareMastraRouterModelFactory>>;
    try {
      factory = await prepareMastraRouterModelFactory({ pin, connection, credentials: { get: readCredential } });
    } catch (error) {
      if (!(error instanceof MastraRouterBindingError)) throw error;
      return;
    }
    expect(() => factory({ ...pin, routerModel: provider + '/' + modelId.slice(1) })).toThrow('VICT_MASTRA_ROUTE_DENIED');
    return { binding, executor: { agentProfileVersion: binding.agentProfileVersion, activationVersion: binding.activationVersion,
      async executeTurn(command) {
        expect((await stores.turns.getTurn(command.turnId))?.admission).toEqual(command.admission);
        expect(command.admission?.modelId).toBe(exactPin.routerModel.slice(provider.length + 1));
        const response = await new Agent({ id: pin.id, name: pin.id, instructions: 'Return OK.', model: factory(pin) as import('@mastra/core/llm').ModelRouterLanguageModel }).generate('Return OK.', {
          maxSteps: 1, modelSettings: { maxRetries: 0 },
        });
        expect(response.text).toBe('OK');
        return { status: 'completed' };
      } } };
  } });
  const send = (idempotencyKey: string) => turns.startTurn(owner, { threadId: 'fixture-thread', input: 'Return OK.', idempotencyKey });
  const admitted = await send('exact');
  expect((await admitted.outcomePromise).status).toBe('completed');
  expect(calls).toEqual([modelId]);

  desiredModel = modelId.slice(1);
  await expect(send('stripped')).rejects.toMatchObject({ code: 'VICT_TURN_ADMISSION_DENIED' });
  desiredModel = modelId;
  connection = { ...exactConnection, credentialReference: 'SAME_PROVIDER_WRONG_ACCOUNT' };
  await expect(send('wrong-account')).rejects.toMatchObject({ code: 'VICT_TURN_ADMISSION_DENIED' });
  connection = { ...exactConnection, enabled: false };
  await expect(send('disabled')).rejects.toMatchObject({ code: 'VICT_TURN_ADMISSION_DENIED' });
  expect(readCredential.mock.calls).toEqual([[credentialReference]]);
  connection = exactConnection;
  secret = undefined;
  await expect(send('revoked')).rejects.toMatchObject({ code: 'VICT_TURN_ADMISSION_DENIED' });
  expect(readCredential.mock.calls).toEqual([[credentialReference], [credentialReference]]);
  expect(calls).toEqual([modelId]);
  expect(await stores.turns.listTurns()).toHaveLength(1);
});
