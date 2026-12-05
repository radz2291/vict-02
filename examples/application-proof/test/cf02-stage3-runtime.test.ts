import { createLocalDescriptionSlot } from '@victframework/application';
import { describe, expect, it } from 'vitest';
import {
  compileProofPlan,
  proofApplication,
  proofDefinitionWithSummarizeBinding,
  PROOF_SUMMARIZE_ACTION,
} from '$lib/application/definition';
import {
  createProofServer,
  prepareProofBindingMount,
  type ProofExecutionHost,
} from '$lib/application/server';

describe('CF02 Stage 3 exact Summarize binding', () => {
  it('changes one readable binding field and executes the selected revision through the same host', async () => {
    const newerDefinition = proofDefinitionWithSummarizeBinding('2');
    expect(newerDefinition).toEqual({
      ...proofApplication,
      actions: proofApplication.actions.map(action => action.id === PROOF_SUMMARIZE_ACTION
        ? { ...action, capabilityRevision: '2' } : action),
    });
    const original = await prepareProofBindingMount('1', 'proof-before');
    const candidate = await prepareProofBindingMount('2', 'proof-after', {
      dataAdapter: original.host.dataAdapter,
    });
    expect(candidate.host.dataAdapter).toBe(original.host.dataAdapter);
    expect(candidate.plan.applicationVersion).not.toBe(original.plan.applicationVersion);
    expect(candidate.host.activationVersion).not.toBe(original.host.activationVersion);
    expect(candidate.host.releaseVersion).not.toBe(original.host.releaseVersion);
    expect(await original.host.runCount()).toBe(0);
    expect(await candidate.host.runCount()).toBe(0);

    const slot = createLocalDescriptionSlot<ProofExecutionHost>({
      appId: original.plan.applicationId, alias: 'stage3-test', graphIds: ['g.proof.summarize'],
    });
    const before = slot.publish(original, null);
    const sameInput = Object.freeze({ id: 'note-1', title: 'hello' });
    expect(await slot.currentHost()!.dispatch(PROOF_SUMMARIZE_ACTION, sameInput))
      .toEqual({ ok: true, value: { summary: 'hello (5 chars)' } });
    await expect(prepareProofBindingMount('not-a-binding', 'bad-binding')).rejects
      .toThrow('PROOF_SUMMARIZE_BINDING_UNAVAILABLE');
    expect(slot.currentHost()).toBe(original.host);
    expect(await slot.currentHost()!.dispatch(PROOF_SUMMARIZE_ACTION, sameInput))
      .toEqual({ ok: true, value: { summary: 'hello (5 chars)' } });
    expect(await candidate.host.runCount()).toBe(0);
    slot.publish(candidate, before.generation);
    expect(await slot.currentHost()!.dispatch(PROOF_SUMMARIZE_ACTION, sameInput))
      .toEqual({ ok: true, value: { summary: 'HELLO' } });
    const captured = await slot.inspect();
    expect(captured.ok).toBe(true);
    if (!captured.ok) throw Error(captured.code);
    expect(captured.artifact.snapshot).toMatchObject({
      origin: 'installed', releaseVersion: candidate.host.releaseVersion,
      selections: [{ activationVersion: candidate.host.activationVersion }],
    });
    expect(await original.host.runCount()).toBe(2);
    expect(await candidate.host.runCount()).toBe(1);
  });

  it('rejects a mismatched executable contract and refuses a displaced runtime activation', async () => {
    const declared = proofDefinitionWithSummarizeBinding('2');
    const misbound = compileProofPlan({
      ...declared,
      actions: declared.actions.map(action =>
        action.id === PROOF_SUMMARIZE_ACTION && action.kind === 'capability'
          ? { ...action, inputContractId: 'proof.note.delete' }
          : action,
      ),
    });
    expect(() => createProofServer(misbound)).toThrow('PROOF_SUMMARIZE_BINDING_INCOMPATIBLE');
    const server = createProofServer();
    await server.release();
    const other = await server.runtime.activate({
      id: 'g.proof.displaced', entry: 'other',
      nodes: [{ id: 'other', capability: 'proof.summarize' }], edges: [],
    });
    expect(other.ok).toBe(true);
    expect(await server.dispatch(PROOF_SUMMARIZE_ACTION, { id: 'note-1', title: 'hello' }))
      .toMatchObject({ ok: false, code: 'RUN_FAILED' });
    expect(await server.runCount()).toBe(0);
  });
});
