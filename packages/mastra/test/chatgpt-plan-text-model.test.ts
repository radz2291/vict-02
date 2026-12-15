import assert from 'node:assert/strict';
import { it } from 'vitest';
import { createMastraChatGPTPlanTextModel } from '../src/chatgpt-plan-text-model.js';

it('uses the installed OpenAI Responses decoder and fails closed on incomplete or wrong-model streams', async () => {
  const key = 'synthetic-transport-marker';
  const modelId = 'gpt-6.2-sol';
  let mode: 'valid' | 'incomplete' | 'wrong' = 'valid';
  let requests = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    requests++;
    assert.equal(String(input), 'https://api.openai.com/v1/responses');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + key);
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, modelId);
    assert.equal(body.store, false);
    assert.equal(body.stream, true);
    assert.equal(body.previous_response_id, undefined);
    assert.match(JSON.stringify(body.input), /Portable prior answer/);
    assert.doesNotMatch(JSON.stringify(body.input), /FOREIGN_PRIVATE_CANARY|FOREIGN_PRIVATE_OPTIONS/);
    const response = { id: 'resp_fixture', created_at: 1780000000, model: mode === 'wrong' ? 'another-model' : modelId };
    const reasoning = { id: 'rs_fixture', type: 'reasoning', summary: [], encrypted_content: 'private-reasoning-canary' };
    const output = { id: 'msg_fixture', type: 'message', role: 'assistant',
      content: [{ type: 'output_text', text: 'Native decoder reply.', annotations: [] }] };
    const events: unknown[] = [
      { type: 'response.created', response },
      { type: 'response.output_item.added', output_index: 0, item: reasoning },
      { type: 'response.output_item.done', output_index: 0, item: reasoning },
      { type: 'response.output_item.added', output_index: 1, item: { ...output, content: [] } },
      { type: 'response.output_text.delta', item_id: output.id, output_index: 1, content_index: 0, delta: 'Native decoder reply.' },
    ];
    if (mode !== 'incomplete') events.push({ type: 'response.completed', response: {
      ...response, status: 'completed', output: [output],
      usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 },
    } });
    return new Response(new TextEncoder().encode(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('')));
  };
  try {
    const model = createMastraChatGPTPlanTextModel({ modelId, resolveAccessToken: async () => key });
    const prompt: Parameters<typeof model.doStream>[0]['prompt'] = [
      { role: 'user', content: [{ type: 'text', text: 'Earlier request' }] },
      { role: 'assistant', content: [
        { type: 'reasoning', text: 'FOREIGN_PRIVATE_CANARY' },
        { type: 'text', text: 'Portable prior answer', providerOptions: { foreign: { marker: 'FOREIGN_PRIVATE_OPTIONS' } } },
      ] },
      { role: 'user', content: [{ type: 'text', text: 'Synthetic request' }] },
    ];
    const original = JSON.stringify(prompt);
    async function consume() {
      const { stream } = await model.doStream({ prompt });
      const parts = [];
      for await (const part of stream) parts.push(part);
      return parts;
    }
    const parts = await consume();
    assert.ok(parts.some(part => part.type === 'text-delta' && part.delta === 'Native decoder reply.'));
    assert.ok(parts.some(part => part.type === 'finish'));
    assert.doesNotMatch(JSON.stringify(parts), /private-reasoning-canary|synthetic-transport-marker/);
    mode = 'incomplete';
    await assert.rejects(consume(), /VICT_MASTRA_CHATGPT_PLAN_REPLY_FAILED/);
    mode = 'wrong';
    await assert.rejects(consume(), /VICT_MASTRA_CHATGPT_PLAN_REPLY_FAILED/);
    await assert.rejects(model.doStream({ prompt, abortSignal: AbortSignal.abort() }), /VICT_MASTRA_CHATGPT_PLAN_REPLY_FAILED/);
    assert.equal(JSON.stringify(prompt),original);
    await assert.rejects(model.doStream({ prompt: [...prompt,{role:'user',content:[{type:'file',data:new Uint8Array([1]),mediaType:'text/plain'}]}] }), /VICT_MASTRA_CHATGPT_PLAN_REPLY_FAILED/);
    assert.equal(requests, 3);
  } finally {
    globalThis.fetch = realFetch;
  }
});

it('captures only explicitly opted-in native summary deltas and fails closed on mismatch, malformed events and Stop', async () => {
  const key = 'synthetic-summary-credential';
  const modelId = 'gpt-6.2-sol';
  const prompt: Parameters<ReturnType<typeof createMastraChatGPTPlanTextModel>['doStream']>[0]['prompt'] = [
    { role: 'user', content: [{ type: 'text', text: 'Synthetic reasoning request' }] },
  ];
  type Mode = 'good' | 'private' | 'malformed' | 'wrong-model' | 'stop' | 'no-opt-in' | 'other-model';
  const expectedEndpoint = 'https://api.openai.com/v1/responses';
  const realFetch = globalThis.fetch;
  try {
    for (const mode of ['good', 'private', 'malformed', 'wrong-model', 'stop', 'no-opt-in', 'other-model'] as const satisfies readonly Mode[]) {
      const selected = mode === 'other-model' ? 'gpt-6.2-luna' : modelId;
      const eligible = mode !== 'no-opt-in' && mode !== 'other-model';
      const captured: unknown[] = [];
      const diagnostics: unknown[] = [];
      const cancel = new AbortController();
      let requests = 0;
      globalThis.fetch = async (input, init) => {
        requests++;
        assert.equal(String(input), expectedEndpoint);
        assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + key);
        const body = JSON.parse(String(init?.body));
        assert.equal(body.model, selected);
        assert.equal(body.reasoning?.summary, eligible ? 'auto' : undefined);
        assert.equal(body.store, false);
        assert.equal(body.stream, true);
        const response = { id: 'resp_summary', created_at: 1780000000, model: mode === 'wrong-model' ? 'unapproved-model' : selected };
        const item = { id: 'rs_test', type: 'reasoning', summary: [], encrypted_content: 'PRIVATE-ENCRYPTED-CANARY' };
        const scope = { item_id: item.id, output_index: 0, summary_index: 0 };
        const part = { type: 'summary_text', text: '' };
        const message = { id: 'msg_answer', type: 'message', role: 'assistant', content: [] };
        const events: unknown[] = [
          { type: 'response.created', response },
          { type: 'response.output_item.added', output_index: 0, item },
          { type: 'response.reasoning_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: 'RAW-PRIVATE-CANARY', sequence_number: 1 },
          { type: 'fixture.unknown', delta: 'UNKNOWN-CANARY' },
        ];
        if (mode !== 'private') events.push(
          { type: 'response.reasoning_summary_part.added', ...scope, part, sequence_number: 2 },
          ...(mode === 'malformed' ? [{ type: 'response.reasoning_summary_text.delta', ...scope, delta: 'MALFORMED-CANARY', sequence_number: -3 }] : []),
          { type: 'response.reasoning_summary_text.delta', ...scope, delta: 'Safe one. ', sequence_number: 3, obfuscation: 'OPAQUE-TRANSPORT-CANARY' },
          { type: 'response.reasoning_summary_text.delta', ...scope, delta: 'Safe two.', sequence_number: 4 },
          { type: 'response.reasoning_summary_part.done', ...scope, part: { ...part, text: 'Safe one. Safe two.' }, sequence_number: 5 },
        );
        events.push(
          { type: 'response.output_item.done', output_index: 0, item },
          { type: 'response.output_item.added', output_index: 1, item: message },
          { type: 'response.output_text.delta', item_id: message.id, output_index: 1, content_index: 0, delta: 'Ordinary answer.' },
          { type: 'response.completed', response: {
            ...response, status: 'completed', output: [message],
            usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 },
          } },
        );
        return new Response(new TextEncoder().encode(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('')));
      };
      const model = createMastraChatGPTPlanTextModel({
        modelId: selected, resolveAccessToken: async () => key,
        onSummaryDiagnostic: report => diagnostics.push(report),
        summarySource: {
          forCurrentTurn: () => mode === 'no-opt-in' ? undefined : event => {
            captured.push(event);
            if (mode === 'stop' && event.phase === 'delta') cancel.abort();
          },
        },
      });
      const normal: unknown[] = [];
      const consume = async () => {
        const { stream } = await model.doStream({ prompt, abortSignal: cancel.signal });
        for await (const part of stream) normal.push(part);
      };
      if (mode === 'wrong-model' || mode === 'stop')
        await assert.rejects(consume(), /VICT_MASTRA_CHATGPT_PLAN_REPLY_FAILED/);
      else {
        await consume();
        assert.match(JSON.stringify(normal), /Ordinary answer\./);
      }
      assert.equal(requests, 1);
      assert.doesNotMatch(JSON.stringify(normal), /Safe one|Safe two|CANARY|synthetic-summary-credential|reasoning-|rawValue/);
      const start = { phase: 'start', nativeId: 'rs_test:0' };
      const first = { phase: 'delta', nativeId: 'rs_test:0', text: 'Safe one. ' };
      if (mode === 'good') assert.deepEqual(captured, [
        start, first, { phase: 'delta', nativeId: 'rs_test:0', text: 'Safe two.' }, { phase: 'end', nativeId: 'rs_test:0' },
      ]);
      else if (mode === 'stop') assert.deepEqual(captured, [start, first]);
      else assert.deepEqual(captured, [], mode);
      assert.equal(diagnostics.length, 1, mode);
      assert.doesNotMatch(JSON.stringify(diagnostics), /Safe one|Safe two|CANARY|synthetic-summary-credential|rs_test|resp_summary/);
      assert.ok(Object.isFrozen(diagnostics[0]));
      const report = diagnostics[0] as Record<string, unknown>;
      assert.equal(report.terminal, mode === 'stop' ? 'cancelled' : mode === 'wrong-model' ? 'failed' : 'completed');
      assert.equal(report.identityConfirmed, mode !== 'wrong-model');
      assert.equal(report.request, mode === 'no-opt-in' ? 'source-not-ready' :
        mode === 'other-model' ? 'unsupported-model' : 'requested');
      assert.equal(report.matchedDeltas, mode === 'good' ? 2 : mode === 'stop' ? 1 : 0);
      assert.equal(report.filter, mode === 'malformed' ? 'event-shape' : undefined);
      if (mode === 'private') {
        assert.ok(Number(report.rawEvents) > 0);
        assert.equal(report.summaryEvents, 0);
      }
      if (mode === 'good') assert.equal(report.summaryEvents, 4);
      if (!eligible) assert.equal(report.rawEvents, 0);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});


it('rejects destination overrides before credential lookup and at lazy native resolution', async () => {
  const old = process.env.OPENAI_BASE_URL;
  const realFetch = globalThis.fetch;
  let credentialReads = 0;
  let fetches = 0;
  const endpointOverride = 'https://not-openai.invalid/v1';
  const modelId = 'gpt-6.2-sol';
  const prompt: Parameters<ReturnType<typeof createMastraChatGPTPlanTextModel>['doStream']>[0]['prompt'] = [
    { role: 'user', content: [{ type: 'text', text: 'Synthetic request' }] },
  ];
  globalThis.fetch = async () => { fetches++; throw new Error('No request expected'); };
  try {
    const resolveAccessToken = async () => { credentialReads++; return 'synthetic-token'; };
    process.env.OPENAI_BASE_URL = endpointOverride;
    const model = createMastraChatGPTPlanTextModel({ modelId, resolveAccessToken });
    await assert.rejects(model.doStream({ prompt }), /^Error: VICT_MASTRA_CHATGPT_PLAN_REPLY_FAILED$/);
    assert.equal(credentialReads, 0);

    delete process.env.OPENAI_BASE_URL;
    const lazyModel = createMastraChatGPTPlanTextModel({
      modelId,
      resolveAccessToken,
      summarySource: { forCurrentTurn() { process.env.OPENAI_BASE_URL = endpointOverride; return undefined; } },
    });
    await assert.rejects(lazyModel.doStream({ prompt }), /^Error: VICT_MASTRA_CHATGPT_PLAN_REPLY_FAILED$/);
    assert.equal(credentialReads, 1);
    assert.equal(fetches, 0);
  } finally {
    if (old === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = old;
    globalThis.fetch = realFetch;
  }
});
