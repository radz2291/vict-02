import { describe, expect, it } from 'vitest';
import { neutralJsonContract } from '@victframework/sdk';
import { capabilityInvokeDerivesFrom, createRuntime, gateCapabilityInvoke } from '../src/index.js';

describe('capability authority wrapper identity', () => {
  it('recognizes only exact framework wrappers and preserves default-deny grants', async () => {
    const original = async () => ({ value: 'safe' });
    const definition = {
      id: 'library.read',
      revision: '1',
      effect: 'read' as const,
      description: 'Read an authorized library source.',
      input: neutralJsonContract,
      output: neutralJsonContract,
      permissions: ['library.read'],
      invoke: original,
    };
    const denied = gateCapabilityInvoke(definition);
    const permitted = gateCapabilityInvoke(definition, { grants: ['library.read'] });
    const twice = gateCapabilityInvoke(
      { ...definition, invoke: permitted },
      { grants: ['library.read'] },
    );
    expect(capabilityInvokeDerivesFrom(twice, original)).toBe(true);
    expect(capabilityInvokeDerivesFrom(denied, original)).toBe(true);
    expect(capabilityInvokeDerivesFrom(async () => original(), original)).toBe(false);
    expect(capabilityInvokeDerivesFrom(null, original)).toBe(false);
    await expect(denied({}, {} as never)).rejects.toThrow();
    await expect(twice({}, {} as never)).resolves.toEqual({ value: 'safe' });
    const runtime = createRuntime();
    expect(() => runtime.registerCapability(definition)).not.toThrow();
    expect(() =>
      runtime.registerCapability({ ...definition, id: 'invalid', description: 1 as never }),
    ).toThrow();
  });
});
