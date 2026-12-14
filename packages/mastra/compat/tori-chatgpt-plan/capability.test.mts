import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createMastraProviderCapabilityResolver,
  mastraProviderMeetsRequirements,
} from '../../src/provider-capabilities.ts';

const model = { routeId: 'fixture-plan', providerId: 'fixture-provider', modelId: 'fixture-model' };
const enabled = { ...model, chatRegistered: true, connection: 'enabled' as const };

test('exact tools and summary support do not depend on one another', () => {
  const resolve = createMastraProviderCapabilityResolver([
    { ...model, nativeTools: 'unsupported', thinking: { format: 'summary', availability: 'all-turns' } },
    { ...model, modelId: 'tools-only', nativeTools: 'supported', thinking: 'unsupported' },
  ]);
  const summary = resolve(enabled);
  assert.equal(summary.chat, 'supported');
  assert.equal(summary.nativeTools, 'unsupported');
  assert.equal(summary.thinking, 'supported');
  assert.equal(summary.thinkingDisplay?.format, 'summary');
  assert.equal(mastraProviderMeetsRequirements(summary, ['nativeTools']), false);
  const tools = resolve({ ...enabled, modelId: 'tools-only' });
  assert.equal(tools.thinking, 'unsupported');
  assert.equal(mastraProviderMeetsRequirements(tools, ['nativeTools']), true);
  const both = createMastraProviderCapabilityResolver([
    { ...model, nativeTools: 'supported', thinking: { format: 'reasoning', availability: 'all-turns' } },
  ])(enabled);
  assert.equal(mastraProviderMeetsRequirements(both, ['nativeTools', 'thinking']), true);
  assert.equal(both.thinkingDisplay?.availability, 'all-turns');
});

test('alternate endpoints and mismatched identities never inherit support', () => {
  const resolve = createMastraProviderCapabilityResolver([{ ...model, nativeTools: 'supported' }]);
  for (const change of [{ routeId: 'other' }, { providerId: 'other' }, { modelId: 'other' },
    { customEndpoint: true }, { chatRegistered: false }]) {
    const decision = resolve({ ...enabled, ...change });
    assert.equal(decision.nativeTools, 'unverified');
    assert.equal(decision.thinking, 'unverified');
    assert.equal(mastraProviderMeetsRequirements(decision, ['nativeTools']), false);
  }
});

test('qualification supplies no connection scope', () => {
  const resolve = createMastraProviderCapabilityResolver([{ ...model, nativeTools: 'supported',
    thinking: { format: 'reasoning', availability: 'tool-free' } }]);
  for (const connection of ['disabled', 'missing'] as const) {
    const decision = resolve({ ...enabled, connection });
    assert.equal(decision.nativeTools, 'supported');
    assert.equal(decision.thinkingDisplay?.availability, 'tool-free');
    assert.equal(mastraProviderMeetsRequirements(decision, ['nativeTools']), false);
  }
});

test('ambiguous duplicate qualification fails closed', () => {
  assert.throws(() => createMastraProviderCapabilityResolver([model, model]), /DUPLICATE_PROVIDER_CAPABILITY/);
});
