import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertBranchStoreAgentMode, assertUnbranchedMaintenance,
  guardedBranchLifecycle, guardedBranchMemoryOptions,
  isBranchStore, isGuardedBranchStore, protectBranchStore, protectGuardedBranchStore,
} from '../src/branch-store-protection.ts';

test('exact guarded store identity binds its registered native lifecycle', async () => {
  const seen = [];
  const guarded = {};
  const other = {};
  const lifecycle = Object.freeze({
    initializeEmptyQualificationStore: async () => {},
    revision: async () => 0n,
    stampTurn: async (input) => { seen.push(input); },
  });
  protectGuardedBranchStore(guarded, lifecycle);
  assert.equal(isBranchStore(guarded), true);
  assert.equal(isGuardedBranchStore(guarded), true);
  assert.equal(guardedBranchLifecycle(guarded), lifecycle);
  assert.equal(await guardedBranchLifecycle(guarded).revision(), 0n);
  const fictional = { threadId: 'thread', resourceId: 'resource', stamp: {turnId: 'turn', participantId: 'participant', activationVersion: 'activation', agentProfileVersion: 'profile'}, rows: [{messageId: 'row', role:'user'}] };
  await guardedBranchLifecycle(guarded).stampTurn(fictional);
  assert.deepEqual(seen, [fictional]);
  assert.equal(guardedBranchLifecycle(other), undefined);
  assert.deepEqual(guardedBranchMemoryOptions(guarded), { dedicatedConversationTree: true });
  assert.deepEqual(guardedBranchMemoryOptions(other), {});
});

test('ordinary branch protection does not grant guarded lifecycle or unbranched operations', () => {
  const ordinary = {};
  protectBranchStore(ordinary);
  assert.equal(isBranchStore(ordinary), true);
  assert.equal(isGuardedBranchStore(ordinary), false);
  assert.equal(guardedBranchLifecycle(ordinary), undefined);
  assert.throws(() => assertUnbranchedMaintenance(ordinary), /VICT_MASTRA_BRANCH_MAINTENANCE_UNAVAILABLE/);
  assert.throws(() => assertBranchStoreAgentMode(ordinary, false), /VICT_MASTRA_BRANCH_REQUIRES_SHARED_TRANSCRIPT/);
  assert.doesNotThrow(() => assertBranchStoreAgentMode(ordinary, true));
});
