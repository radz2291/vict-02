import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Socket } from 'node:net';
import { isAbsolute, join, relative, sep } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const modelId = 'gpt-6.2-sol';
const toolName = 'fictional_practice';
const endpoint = 'https://api.openai.com/v1/responses';
const syntheticToken = 'fixture-only-consent';
const summaryText = 'Fictional provider-approved summary.';
const opaqueReasoning = 'fictional-encrypted-continuation';
const replyText = 'Fictional practice proposal ready.';
const failure = { message: 'VICT_MASTRA_CHATGPT_PLAN_REPLY_FAILED' };
const callId = 'call_fictional_practice';
const itemId = 'fc_fictional_practice';
const reasoningId = 'rs_fictional_practice';
const input = '{"topic":"Fictional framing exercise"}';
const output = 'Fictional candidate prepared.';
const instructions = 'Use only the admitted tool for this fictional fixture.';

const initialPrompt = [
  { role: 'system', content: instructions },
  { role: 'user', content: [{ type: 'text', text: 'Prepare the fictional framing exercise.' }] },
];
const tool = {
  type: 'function',
  name: toolName,
  description: 'Prepare a fictional practice entry.',
  inputSchema: {
    type: 'object',
    properties: { topic: { type: 'string' } },
    required: ['topic'],
    additionalProperties: false,
  },
};
const initialCall = { prompt: initialPrompt, tools: [tool], toolChoice: { type: 'auto' } };

function frame(type, fields) {
  return { type, ...fields };
}

function responseFrames(items, responseModel = modelId) {
  const response = { id: 'resp_fictional', created_at: 1, model: responseModel };
  return [
    frame('response.created', { response }),
    ...items,
    frame('response.completed', { response: { ...response, status: 'completed' } }),
  ];
}

function providerToolCall({
  completedNamespace = 'vict',
  openingNamespace = 'vict',
  responseModel = modelId,
  reasoning = true,
  argumentsText = input,
  returnedName = toolName,
} = {}) {
  const reasoningItem = { type: 'reasoning', id: reasoningId };
  const reasoningPart = { type: 'summary_text', text: summaryText };
  const partLocation = { item_id: reasoningId, output_index: 0, summary_index: 0 };
  const functionItem = { type: 'function_call', id: itemId, name: returnedName, call_id: callId };
  const toolIndex = reasoning ? 1 : 0;

  return responseFrames([
    ...(reasoning ? [
      frame('response.output_item.added', { output_index: 0, item: { ...reasoningItem, summary: [] } }),
      frame('response.reasoning_summary_part.added', { ...partLocation, part: { ...reasoningPart, text: '' } }),
      frame('response.reasoning_summary_text.delta', { ...partLocation, delta: summaryText }),
      frame('response.reasoning_summary_part.done', { ...partLocation, part: reasoningPart }),
      frame('response.output_item.done', {
        output_index: 0,
        item: { ...reasoningItem, encrypted_content: opaqueReasoning, summary: [reasoningPart] },
      }),
    ] : []),
    frame('response.output_item.added', {
      output_index: toolIndex,
      item: { ...functionItem, namespace: openingNamespace, arguments: '', status: 'in_progress' },
    }),
    frame('response.function_call_arguments.delta', {
      output_index: toolIndex, item_id: itemId, delta: argumentsText,
    }),
    frame('response.output_item.done', {
      output_index: toolIndex,
      item: { ...functionItem, namespace: completedNamespace, arguments: argumentsText, status: 'completed' },
    }),
  ], responseModel);
}

function providerReply() {
  const message = { type: 'message', role: 'assistant', id: 'msg_fictional' };
  return responseFrames([
    frame('response.output_item.added', { output_index: 0, item: { ...message, content: [] } }),
    frame('response.output_text.delta', { output_index: 0, item_id: message.id, delta: replyText }),
    frame('response.output_item.done', {
      output_index: 0,
      item: {
        ...message,
        status: 'completed',
        content: [{ type: 'output_text', text: replyText, annotations: [] }],
      },
    }),
  ]);
}

function installIntercept(t, ...responses) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (target, options) => {
    const request = new Request(target, options);
    assert.equal(request.url, endpoint);
    assert.equal(request.method, 'POST');
    assert.equal(request.headers.get('authorization'), 'Bearer ' + syntheticToken);
    const body = await request.json();
    requests.push(body);
    const events = responses.shift();
    assert.ok(events, 'Unexpected fixture request.');
    const chunks = events.map((event, sequence_number) =>
      'data: ' + JSON.stringify({ ...event, sequence_number }) + '\n\n');
    return new Response(chunks.join('') + 'data: [DONE]\n\n', {
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  return requests;
}

function continuation(resultId = callId) {
  return {
    ...initialCall,
    prompt: [
      ...initialPrompt,
      { role: 'assistant', content: [{ type: 'tool-call', toolName, toolCallId: callId, input: JSON.parse(input) }] },
      { role: 'tool', content: [{ type: 'tool-result', toolName, toolCallId: resultId, output: { type: 'text', value: output } }] },
    ],
  };
}

async function read(model, request, parts = []) {
  const result = await model.doStream(request);
  for await (const part of result.stream) parts.push(part);
  return parts;
}

async function refuses(model, request) {
  const parts = [];
  await assert.rejects(read(model, request, parts), failure);
  assert.ok(parts.every(part => !part.type.startsWith('tool-')));
}

function assertStateless(body) {
  assert.equal(body.model, modelId);
  assert.equal(body.stream, true);
  assert.equal(body.store, false);
  assert.equal(body.previous_response_id, undefined);
  assert.ok(body.input.every(item => item.role !== 'system'));
  assert.ok(body.instructions === instructions || body.input.some(item =>
    item.role === 'developer' && JSON.stringify(item.content).includes(instructions)));
}

const [consumerRoot] = process.argv.slice(2);
assert.ok(consumerRoot && isAbsolute(consumerRoot), 'Pass the absolute installed Tori checkout path.');

test('installed SIWC Responses adapter', { timeout: 30_000 }, async t => {
  // Fail closed before module import. Every allowed fetch is an in-memory SSE fixture.
  t.mock.method(Socket.prototype, 'connect', () => { throw new Error('Fixture network is disabled.'); });
  t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected fixture fetch.'); });
  delete process.env.OPENAI_BASE_URL;
  const resolveInstalled = createRequire(join(consumerRoot, 'package.json')).resolve;
  const entry = resolveInstalled('@victframework/mastra');
  const packagePath = relative(join(consumerRoot, 'node_modules', '@victframework', 'mastra'), entry);
  assert.ok(!isAbsolute(packagePath) && !packagePath.startsWith('..' + sep));
  const { createMastraChatGPTPlanModelAdapter } = await import(pathToFileURL(entry).href);
  const createModel = options => {
    const summary = options?.summarySource ? { modelId, source: options.summarySource } : undefined;
    const adapter = createMastraChatGPTPlanModelAdapter({ allowNamespacedTools: true, summary });
    assert.equal(adapter.describeModel(modelId).nativeTools, 'supported');
    assert.equal(adapter.describeModel(modelId).thinkingSource, summary?.source);
    assert.deepEqual(adapter.describeModel('gpt-6.1-sol'), { nativeTools: 'unsupported', thinking: 'unsupported' });
    return adapter.prepare({ modelId, resolveAccessToken: async () => syntheticToken });
  };

  await t.test('matches the final namespaced call and keeps reasoning inside its continuation', async t => {
    const requests = installIntercept(t, providerToolCall(), providerReply());
    const summaries = [];
    const model = createModel({ summarySource: { forCurrentTurn: () => part => summaries.push(part) } });
    const first = await read(model, initialCall);
    assert.deepEqual(first.filter(part => part.type.startsWith('tool-')), [
      { type: 'tool-call', toolName, toolCallId: callId, input },
    ]);
    assert.equal(first.at(-1).finishReason.unified, 'tool-calls');
    assert.deepEqual(summaries, [
      { phase: 'start', nativeId: reasoningId + ':0' },
      { phase: 'delta', nativeId: reasoningId + ':0', text: summaryText },
      { phase: 'end', nativeId: reasoningId + ':0' },
    ]);
    assert.ok(first.every(part => !['raw', 'reasoning-start', 'reasoning-delta', 'reasoning-end'].includes(part.type)));
    assert.ok(!JSON.stringify(first).includes(opaqueReasoning));
    assert.ok(!JSON.stringify(first).includes(summaryText));
    const declaration = requests[0].tools;
    assert.equal(declaration.length, 1);
    assert.equal(declaration[0].type, 'namespace');
    assert.equal(declaration[0].name, 'vict');
    assert.deepEqual(declaration[0].tools.map(({ type, name }) => ({ type, name })), [
      { type: 'function', name: toolName },
    ]);
    assert.equal(requests[0].reasoning.summary, 'auto');

    await refuses(model, continuation('call_wrong_newer_result'));
    await refuses(createModel(), continuation());
    assert.equal(requests.length, 1);

    const second = await read(model, continuation());
    assert.equal(second.filter(part => part.type === 'text-delta').map(part => part.delta).join(''), replyText);
    assert.equal(second.at(-1).finishReason.unified, 'stop');
    assert.equal(requests.length, 2);
    requests.forEach(assertStateless);
    const replay = requests[1].input.filter(item => !item.role);
    assert.deepEqual(replay.map(item => item.type), ['reasoning', 'function_call', 'function_call_output']);
    assert.equal(replay[0].id, reasoningId);
    assert.equal(replay[0].encrypted_content, opaqueReasoning);
    assert.deepEqual(replay[0].summary, []);
    assert.equal(replay[1].name, toolName);
    assert.equal(replay[1].namespace, 'vict');
    assert.equal(replay[1].call_id, callId);
    assert.deepEqual(JSON.parse(replay[1].arguments), JSON.parse(input));
    assert.equal(replay[2].call_id, callId);
    assert.equal(replay[2].output, output);
    assert.ok(!JSON.stringify(requests[1]).includes(summaryText));
    assert.ok(!JSON.stringify(second).includes(opaqueReasoning));
    await refuses(model, continuation());
    assert.equal(requests.length, 2);
  });

  await t.test('decodes only Mastra-marked optional keys and replays the original wire arguments', async t => {
    const schema = {
      type: 'object', additionalProperties: false, required: ['fields'],
      properties: { fields: { type: 'array', items: {
        type: 'object', additionalProperties: false, required: ['name', 'required', 'role', 'explicitNullable'],
        'x-optional': ['role'],
        properties: {
          name: { type: 'string' },
          required: { type: 'boolean' },
          role: { anyOf: [{ enum: ['group-date', 'next-step'] }, { type: 'null' }] },
          explicitNullable: { anyOf: [{ type: 'string' }, { type: 'null' }] },
        },
      } } },
    };
    const raw = { fields: [
      { name: 'practice', required: true, role: null, explicitNullable: null },
      { name: 'date', required: null, role: 'unregistered-role', explicitNullable: null, extra: null },
      { name: 'next', required: true, role: 'next-step', explicitNullable: null },
    ] };
    const decoded = { fields: [
      { name: 'practice', required: true, explicitNullable: null },
      raw.fields[1],
      raw.fields[2],
    ] };
    const intercepted = installIntercept(t, providerToolCall({ argumentsText: JSON.stringify(raw), reasoning: false }), providerReply());
    const prepared = createModel();
    const call = { ...initialCall, tools: [{ ...tool, inputSchema: schema }] };
    const parts = await read(prepared, call);
    assert.deepEqual(JSON.parse(parts.find(part => part.type === 'tool-call').input), decoded);
    assert.deepEqual(intercepted[0].tools[0].tools[0].parameters, schema);
    const next = continuation();
    next.prompt[1].content[0].input = decoded;
    await read(prepared, { ...next, tools: call.tools });
    assert.deepEqual(JSON.parse(intercepted[1].input.find(item => item.type === 'function_call').arguments), raw);
  });

  await t.test('refuses an unregistered action despite the expected namespace', async t => {
    const intercepted = installIntercept(t, providerToolCall({ returnedName: 'unregistered_fixture_action', reasoning: false }));
    await refuses(createModel(), initialCall);
    assert.equal(intercepted.length, 1);
  });

  await t.test('default adapter refuses SDK tools before credentials or fetch and can still reply', async t => {
    const requests = installIntercept(t, providerReply());
    let tokenReads = 0;
    const adapter = createMastraChatGPTPlanModelAdapter();
    assert.deepEqual(adapter.describeModel(modelId), { nativeTools: 'unsupported', thinking: 'unsupported' });
    const model = adapter.prepare({
      modelId,
      resolveAccessToken: async () => {
        tokenReads++;
        return syntheticToken;
      },
    });
    await refuses(model, initialCall);
    assert.equal(tokenReads, 0);
    assert.equal(requests.length, 0);
    const parts = await read(model, { prompt: initialPrompt });
    assert.ok(parts.some(part => part.type === 'text-delta' && part.delta === replyText));
    assert.equal(tokenReads, 1);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].tools, undefined);
    assertStateless(requests[0]);
  });

  await t.test('a mismatched final namespace or response model exposes no tool', async t => {
    const requests = installIntercept(t,
      providerToolCall({ completedNamespace: 'different_namespace', reasoning: false }),
      providerToolCall({ completedNamespace: null, reasoning: false }),
      providerToolCall({ responseModel: 'gpt-fictional-mismatch', reasoning: false }),
    );
    for (let i = 0; i < 3; i++) await refuses(createModel(), initialCall);
    assert.equal(requests.length, 3);
    requests.forEach(assertStateless);
  });

  await t.test('an incomplete stream cannot expose an otherwise valid completed call', async t => {
    const requests = installIntercept(t, providerToolCall({ reasoning: false }).slice(0, -1));
    await refuses(createModel(), initialCall);
    assert.equal(requests.length, 1);
  });
});
