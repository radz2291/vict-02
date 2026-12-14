import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const packages = pathToFileURL(join(process.argv[2], '..', 'package.json')).href;
const dist = new URL('./dist/', import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    const fromFixture = context.parentURL === import.meta.url || context.parentURL?.startsWith(dist);
    const isPackage = !specifier.startsWith('.') && !specifier.startsWith('/') &&
      !specifier.startsWith('#') && !specifier.includes(':');
    if (fromFixture && isPackage) {
      return nextResolve(specifier, { ...context, parentURL: packages });
    }
    return nextResolve(specifier, context);
  },
});

globalThis.fetch = () => assert.fail('These SDK stream fixtures must stay offline');
const { getMastraZaiCodingPlanReasoning, wrapMastraZaiCodingPlanReasoning } =
  await import('./dist/zai-coding-plan-reasoning.js');
const { openMastraProviderSummary } = await import('./dist/provider-summary.js');
const { describeMastraRouterModelCapabilities } = await import('./dist/router-capability-evidence.js');

const binding = getMastraZaiCodingPlanReasoning();
assert.ok(binding);
assert.equal(binding.route.configurationRevision, 'zai-coding-plan-glm53flash-native-v2@2');

const thought = { type: 'reasoning-delta', id: 'fixture-reasoning', delta: 'Fictional reasoning fixture.' };
const reply = { type: 'text-delta', id: 'fixture-reply', delta: 'Fictional result.' };
const frames = [
  { type: 'reasoning-start', id: thought.id },
  thought,
  { type: 'reasoning-end', id: thought.id },
  { type: 'raw', rawValue: { continuation: 'fixture-wire-only' } },
  { ...reply, providerMetadata: { fixture: { continuation: 'fixture-sdk-only' } } },
];
const call = { type: 'tool-call', toolCallId: 'fixture-call', toolName: 'fixture_count', input: '{}' };
const prompt = [{ role: 'user', content: [{ type: 'text', text: 'Count fictional frames.' }] }];

function fixture(parts, routeOverride = {}) {
  const seen = [];
  const result = {
    stream: new ReadableStream({
      start(controller) {
        parts.forEach(part => controller.enqueue(part));
        controller.close();
      },
    }),
    response: { headers: { 'content-type': 'text/event-stream' }, body: 'fixture-private-body' },
  };
  const model = {
    provider: binding.route.provider,
    modelId: binding.route.model,
    specificationVersion: 'v2',
    ...routeOverride,
    async doStream(options) {
      seen.push(options);
      return result;
    },
  };
  const nativeDoStream = model.doStream;
  return { model: wrapMastraZaiCodingPlanReasoning(model), seen, result, nativeDoStream };
}

function tool(name) {
  return { type: 'function', name, description: 'Fictional test declaration', inputSchema: { type: 'object' } };
}

function openDisplay() {
  const events = [];
  const opened = openMastraProviderSummary({
    binding: {
      ...binding,
      resolveWorkspaceId: () => 'fixture-workspace',
      hub: { register: () => ({ publish: event => events.push(event), finish() {} }) },
    },
    signal: new AbortController().signal,
    scope: { actorId: 'fixture-owner', streamId: 'fixture-stream', turnId: 'fixture-turn', threadId: 'fixture-thread' },
    providerId: binding.route.provider,
    modelId: binding.route.model,
    adapterRevision: binding.route.adapterRevision,
  });
  assert.ok(opened);
  return { opened, events };
}

async function collect(stream) {
  const parts = [];
  for await (const part of stream) parts.push(part);
  return parts;
}

for (const { name, tools, parts } of [
  { name: 'eligible effect tool unused', tools: [tool('fixture_count')], parts: frames },
  { name: 'effect tool called after reply text', tools: [tool('fixture_count')], parts: [...frames, call] },
  { name: 'SDK skills only', tools: [tool('search_skills'), tool('load_skill')], parts: frames },
]) {
  test(name + ' preserves default native SDK transport', async () => {
    const { model, seen, result } = fixture(parts);
    const options = { prompt, tools, includeRawChunks: true };
    const output = await model.doStream(options);
    assert.equal(seen.length, 1);
    assert.strictEqual(seen[0], options);
    assert.strictEqual(output, result);
    assert.deepEqual(await collect(output.stream), parts);
  });

  test(name + ' can display Thinking without changing native SDK transport', async () => {
    const { model, seen, result } = fixture(parts);
    const { opened, events } = openDisplay();
    const options = { prompt, tools, includeRawChunks: true };
    try {
      await opened.run(async () => {
        const output = await model.doStream(options);
        assert.deepEqual(await collect(output.stream), parts);
        assert.strictEqual(output.response, result.response);
      });
    } finally {
      opened.finish('completed');
    }
    assert.strictEqual(seen[0], options);
    assert.deepEqual(events.map(event => event.kind), ['reasoning.started', 'reasoning.delta', 'reasoning.ended']);
    assert.equal(events[1].delta, thought.delta);
    assert.doesNotMatch(JSON.stringify(events), /fixture-(wire-only|sdk-only|private-body)/);
  });
}

test('opted-in tool-free turn emits its normalized display events only to its sideband', async () => {
  const { model, seen } = fixture(frames);
  const { opened, events } = openDisplay();
  try {
    await opened.run(async () => {
      const output = await model.doStream({ prompt, includeRawChunks: true });
      assert.deepEqual(await collect(output.stream), [reply]);
      assert.deepEqual(output.response, { headers: { 'content-type': 'text/event-stream' } });
    });
  } finally {
    opened.finish('completed');
  }
  assert.deepEqual(seen, [{ prompt, includeRawChunks: false }]);
  assert.deepEqual(events.map(event => event.kind), ['reasoning.started', 'reasoning.delta', 'reasoning.ended']);
  assert.equal(events[1].delta, thought.delta);
});

test('a continuation may reuse the native SDK ID and still gets its own ordered display segment', async () => {
  const later = { ...thought, delta: 'Fictional continuation after the tool.' };
  const first = fixture([...frames, call]);
  const second = fixture(frames.map(part => part === thought ? later : part));
  const { opened, events } = openDisplay();
  const tools = [tool('fixture_count')];
  try {
    await opened.run(async () => {
      await collect((await first.model.doStream({ prompt, tools })).stream);
      await collect((await second.model.doStream({ prompt, tools })).stream);
    });
  } finally {
    opened.finish('completed');
  }
  const deltas = events.filter(event => event.kind === 'reasoning.delta');
  assert.deepEqual(deltas.map(event => event.delta), [thought.delta, later.delta]);
  assert.notEqual(deltas[0].segmentId, deltas[1].segmentId);
  assert.deepEqual(events.map(event => event.kind), [
    'reasoning.started', 'reasoning.delta', 'reasoning.ended',
    'reasoning.started', 'reasoning.delta', 'reasoning.ended',
  ]);
});

test('only the exact mounted source advertises GLM Thinking on all turns', () => {
  const capability = describeMastraRouterModelCapabilities(binding.route.provider, binding.route.model, binding);
  assert.deepEqual(capability, { nativeTools: 'supported',
    thinking: { format: 'reasoning', availability: 'all-turns' }, thinkingSource: binding.source });
  assert.deepEqual(describeMastraRouterModelCapabilities(binding.route.provider, binding.route.model),
    { nativeTools: 'supported', thinking: 'unsupported' });
  assert.deepEqual(describeMastraRouterModelCapabilities('zai', binding.route.model, binding),
    { nativeTools: 'supported', thinking: 'unsupported' });
  assert.equal(describeMastraRouterModelCapabilities(binding.route.provider, 'fixture-different-model', binding), undefined);
});

test('a different model gets no wrapper', () => {
  const { model, nativeDoStream } = fixture([], { modelId: 'fixture-different-model' });
  assert.strictEqual(model.doStream, nativeDoStream);
});

test('installed Mastra sends exact continuation and displays Thinking before and after a real tool call', async () => {
  const { Agent } = await import('@mastra/core/agent');
  const { Mastra } = await import('@mastra/core/mastra');
  const { createTool } = await import('@mastra/core/tools');
  const { z } = await import('zod');
  const { prepareMastraRouterModelFactory } = await import('./dist/index.js');
  const { provider, model: modelId, endpoint } = binding.route;
  const credentialName = 'VICT_THINKING_WIRE_FIXTURE';
  const secret = 'fictional-coding-plan-key';
  const before = ['First fictional premise. ', 'Second fictional premise.'];
  const after = ['Fictional follow-up after tool. ', 'Fictional conclusion.'];
  const replyText = 'The fictional result is four.';
  let steps = 0;
  let effects = 0;
  const refuseFetch = globalThis.fetch;
  const { opened, events } = openDisplay();
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    assert.equal(request.url, endpoint + '/chat/completions');
    assert.ok(request.headers.get('authorization') === 'Bearer ' + secret);
    const body = await request.json();
    assert.equal(body.model, modelId);
    assert.equal(body.stream, true);
    const step = ++steps;
    const chunk = (delta, finish_reason = null) => ({
      id: 'fictional-step-' + step, object: 'chat.completion.chunk', created: 1, model: modelId,
      choices: [{ index: 0, delta, finish_reason }],
    });
    let frames;
    if (step === 1) {
      const name = body.tools?.[0]?.function.name;
      assert.ok(name);
      assert.ok(!JSON.stringify(body.messages).includes(before[0]));
      frames = [
        chunk({ role: 'assistant', reasoning_content: before[0] }), chunk({ reasoning_content: before[1] }),
        chunk({ tool_calls: [{ index: 0, id: 'call_fictional', type: 'function', function: { name, arguments: '{}' } }] }),
        chunk({}, 'tool_calls'),
      ];
    } else {
      assert.equal(step, 2);
      const original = body.messages.findLast(message => message.role === 'assistant' && message.tool_calls?.length);
      assert.equal(original?.reasoning_content, before.join(''));
      assert.equal(original?.tool_calls[0].id, 'call_fictional');
      const result = body.messages.findLast(message => message.role === 'tool');
      assert.equal(result?.tool_call_id, 'call_fictional');
      assert.equal(effects, 1);
      frames = [
        chunk({ role: 'assistant', reasoning_content: after[0] }), chunk({ reasoning_content: after[1] }),
        chunk({ content: replyText }), chunk({}, 'stop'),
      ];
    }
    return new Response(frames.map(value => 'data: ' + JSON.stringify(value) + '\n\n').join('') + 'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } });
  };
  try {
    const pin = { id: 'thinking-wire', revision: '1', provider, routerModel: provider + '/' + modelId,
      providerCredentialVar: credentialName };
    const bind = await prepareMastraRouterModelFactory({ pin,
      connection: { providerId: provider, credentialReference: credentialName, enabled: true, allowedModels: [modelId] },
      credentials: { async get(name) { return name === credentialName ? secret : undefined; } },
    });
    const countTool = createTool({
      id: 'fixture_count', description: 'Return a fixed fictional count.',
      inputSchema: z.object({}), outputSchema: z.object({ count: z.number() }),
      async execute() { effects++; return { count: 4 }; },
    });
    const agent = new Agent({ id: 'thinking-wire', name: 'Fictional Thinking fixture',
      instructions: 'Use the fictional count tool.', model: await bind(pin), tools: { fixture_count: countTool } });
    void new Mastra({ agents: { fixture: agent }, logger: false });
    await opened.run(async () => {
      const output = await agent.stream('Return a fictional count.', {
        maxSteps: 2, modelSettings: { maxRetries: 0 }, abortSignal: AbortSignal.timeout(25000),
      });
      const parts = await collect(output.fullStream);
      assert.equal(await output.text, replyText);
      assert.equal(parts.filter(part => part.type === 'tool-result').length, 1);
    });
  } finally {
    opened.finish('completed');
    globalThis.fetch = refuseFetch;
  }
  assert.equal(steps, 2);
  assert.equal(effects, 1);
  const deltas = events.filter(event => event.kind === 'reasoning.delta');
  assert.deepEqual(deltas.map(event => event.delta), [...before, ...after]);
  assert.notEqual(deltas[0].segmentId, deltas.at(-1).segmentId);
});
