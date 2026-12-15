import test from 'node:test';
import assert from 'node:assert/strict';
import { getModelReasoningOptions } from '@mastra/core/llm';
import { readMastraRouterReasoningCatalog as read } from '../src/router-reasoning-catalog.js';

test('projects exact GLM Coding Plan controls without adding off or display permissions', () => {
  const id = 'zai-coding-plan/glm-5.3-flash';
  const result = read(id);
  assert.deepEqual(result, { state: 'known', options: [{ type: 'effort', values: ['low','high','max'] }] });
  assert.ok(Object.isFrozen(result));
  if (result.state !== 'known') throw new Error('catalog');
  assert.ok(Object.isFrozen(result.options));
  const effort = result.options[0];
  if (effort?.type !== 'effort') throw new Error('catalog');
  assert.ok(Object.isFrozen(effort.values));
  assert.notEqual(effort.values, (getModelReasoningOptions(id)?.[0] as {values:string[]}).values);
});

test('preserves provider differences and exact absent vs no-control results', () => {
  for (const id of ['openai/o3','anthropic/claude-opus-4-6','google/gemini-2.5-pro','openai/gpt-4o']) {
    const source = getModelReasoningOptions(id);
    const expected = source === undefined ? { state:'unknown' } : { state:'known', options:source };
    assert.deepEqual(read(id),expected);
  }
  assert.deepEqual(read('openai/gpt-4o'),{state:'known',options:[]});
  for (const id of ['zai-coding-plan/not-a-registered-model','custom-model/example','zai-coding-plan/','glm-5.3-flash',' zai/glm-5.3-flash']) {
    assert.deepEqual(read(id),{state:'unknown'});
  }
});
