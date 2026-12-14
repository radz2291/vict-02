import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const packages = pathToFileURL(join(process.argv[2], '..', 'package.json')).href;
const dist = new URL('./dist/', import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(dist) &&
        (specifier === '@mastra/core/llm' || specifier === '@victframework/contracts')) {
      return nextResolve(specifier, { ...context, parentURL: packages });
    }
    return nextResolve(specifier, context);
  },
});

globalThis.fetch = () => assert.fail('These SDK stream fixtures must stay offline');
const { getMastraZaiCodingPlanReasoning, wrapMastraZaiCodingPlanReasoning } =
  await import('./dist/zai-coding-plan-reasoning.js');
const { openMastraProviderSummary } = await import('./dist/provider-summary.js');

const binding = getMastraZaiCodingPlanReasoning();
assert.ok(binding);
assert.equal(binding.route.configurationRevision, 'zai-coding-plan-glm53flash-native-v2-chat-only@1');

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

  test(name + ' cannot receive a public sideband', async () => {
    const { model, seen } = fixture(parts);
    const { opened, events } = openDisplay();
    try {
      await assert.rejects(opened.run(() => model.doStream({ prompt, tools })),
        { message: 'VICT_MASTRA_NATIVE_REASONING_REQUIRES_CHAT_ONLY' });
    } finally {
      opened.finish('failed');
    }
    assert.deepEqual(seen, []);
    assert.deepEqual(events, []);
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

test('a different model gets no wrapper', () => {
  const { model, nativeDoStream } = fixture([], { modelId: 'fixture-different-model' });
  assert.strictEqual(model.doStream, nativeDoStream);
});
