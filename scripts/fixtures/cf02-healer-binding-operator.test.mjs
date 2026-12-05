import assert from 'node:assert/strict';
import test from 'node:test';
import { compileApplication, createInMemoryApplicationData } from '@victframework/application';
import { APPLICATION_DEFINITION_SCHEMA, defineApplication } from '@victframework/sdk';
import {
  createHealerHostSlot,
  HEALER_GRAPH_ID,
  HEALER_OBSERVE_CAPABILITY,
  prepareHealerMount,
} from './cf02-healer-runtime.ts';
import { createHealerBindingOperator } from './cf02-healer-binding-operator.ts';

const appId = 'app.cf02-healer-fixture';
const target = JSON.stringify([
  appId,
  'capability',
  'graph:' + HEALER_GRAPH_ID,
  HEALER_OBSERVE_CAPABILITY,
]);
const request = { structuralKey: target, bindingRevision: '1-offline-fixture' };
const actor = { actorId: 'self', scopes: ['changeset.propose', 'changeset.revise'] };
const other = { ...actor, actorId: 'other' };

async function fixture({ prepare, authorize } = {}) {
  const result = compileApplication({
    application: defineApplication({
      schema: APPLICATION_DEFINITION_SCHEMA,
      id: appId,
      revision: '1',
      name: 'Operator fixture',
      routes: [{ id: 'root', path: '/', screenId: 'root' }],
      screens: [
        {
          id: 'root',
          title: 'Root',
          layout: [
            {
              name: 'main',
              surfaces: [{ role: 'text', id: 't.root', content: 'Fixture' }],
            },
          ],
        },
      ],
      actions: [],
      resources: [],
      compatibility: { applicationSchema: APPLICATION_DEFINITION_SCHEMA },
    }),
    resources: [],
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  const surface = {
    plan: result.plan,
    dataAdapter: createInMemoryApplicationData([]),
    renderer: { id: 'cf02.fixture-renderer', revision: '1', render: () => 'fixture' },
  };
  const worker = new Proxy(
    {},
    {
      get() {
        assert.fail('draft planning calls no worker');
      },
    },
  );
  const mount = (observerBinding) =>
    prepareHealerMount({
      worker,
      observerBinding,
      surface,
      deploymentRef: 'operator-' + observerBinding,
    });
  const broken = await mount('unavailable');
  const fixed = await mount('offline-fixture');
  const slot = createHealerHostSlot(appId);
  let selection,
    selectionRevision = 0;
  function select(candidate) {
    selection = slot.publish(candidate, selection?.generation ?? null);
    selectionRevision++;
  }
  select(broken);
  const operator = createHealerBindingOperator({
    appId,
    currentInstallation: () => ({
      ...selection,
      selectionRevision,
      host: slot.currentHost(),
    }),
    inspect: slot.inspect,
    prepareCandidate: prepare ? () => prepare(fixed) : async () => fixed,
    authorize: (actor, verb) => (authorize ? authorize(actor, verb) : true),
  });
  return {
    broken,
    fixed,
    operator,
    slot,
    select,
    reorderOccurrence() {
      selectionRevision++;
    },
  };
}

test('typed private draft journal binds immutable candidate and cannot select it', async () => {
  const { broken, fixed, operator, slot } = await fixture();
  const signal = new AbortController().signal;
  assert.deepEqual(await operator.bind(actor, { ...request, bindingRevision: 'untrusted' }), {
    ok: false,
    code: 'VICT_DRAFT_INVALID',
  });
  assert.deepEqual(
    await operator.bind(actor, { ...request, structuralKey: target.replace(appId, 'other-app') }),
    { ok: false, code: 'VICT_DRAFT_INVALID' },
  );
  assert.deepEqual(await operator.bind({ ...actor, scopes: [] }, request), {
    ok: false,
    code: 'VICT_DRAFT_DENIED',
  });
  const first = await operator.bind(actor, request);
  const second = await operator.bind(actor, request);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.deepEqual(await operator.check(other, first.data.proposalHandle), {
    ok: false,
    code: 'VICT_DRAFT_NOT_FOUND',
  });
  assert.deepEqual(await operator.apply(actor, first.data.proposalHandle, signal), {
    ok: false,
    code: 'VICT_DRAFT_INVALID',
  });
  assert.equal(slot.currentHost(), broken.host);
  assert.deepEqual(await operator.check(actor, first.data.proposalHandle), first);
  assert.deepEqual(await operator.apply(actor, second.data.proposalHandle, signal), {
    ok: false,
    code: 'VICT_DRAFT_INVALID',
  });
  assert.equal(first.data.candidateReleaseVersion, fixed.host.release.releaseVersion);
  assert.equal(first.data.fromBindingRevision, '1-unavailable');
  assert.equal(first.data.toBindingRevision, '1-offline-fixture');
  const [one, replayDuring] = await Promise.all([
    operator.apply(actor, first.data.proposalHandle, signal),
    operator.apply(actor, first.data.proposalHandle, signal),
  ]);
  assert.equal(one.ok, true, JSON.stringify(one));
  assert.deepEqual(replayDuring, one);
  assert.deepEqual(await operator.check(actor, first.data.proposalHandle), {
    ok: false,
    code: 'VICT_DRAFT_STALE',
  });
  assert.deepEqual(await operator.apply(actor, first.data.proposalHandle, signal), one);
  assert.deepEqual(await operator.apply(actor, second.data.proposalHandle, signal), {
    ok: false,
    code: 'VICT_DRAFT_STALE',
  });
  assert.equal(one.data.draftRevision, 1);
  assert.equal(operator.readAppliedCandidate(actor, one.data.editDigest).candidate, fixed);
  assert.equal(operator.readAppliedCandidate(other, one.data.editDigest), undefined);
  assert.equal(operator.readAppliedCandidate(actor, 'other-digest'), undefined);
  assert.equal(slot.currentHost(), broken.host);
  const current = await slot.inspect();
  assert.equal(current.artifact.snapshot.releaseVersion, broken.host.release.releaseVersion);
});

test('stale occurrence, cancelled delivery and wrong scope do not issue candidates', async () => {
  const { operator, broken, fixed, select, reorderOccurrence } = await fixture();
  const signal = new AbortController().signal;
  const old = await operator.bind(actor, request);
  assert.equal(old.ok, true);
  assert.deepEqual(await operator.check(actor, old.data.proposalHandle), old);
  select(fixed);
  select(broken);
  assert.deepEqual(await operator.apply(actor, old.data.proposalHandle, signal), {
    ok: false,
    code: 'VICT_DRAFT_STALE',
  });
  const middle = await operator.bind(actor, request);
  assert.equal(middle.ok, true);
  reorderOccurrence(); // A new authoritative release occurrence even if render did not change.
  assert.deepEqual(await operator.check(actor, middle.data.proposalHandle), {
    ok: false,
    code: 'VICT_DRAFT_STALE',
  });
  const newest = await operator.bind(actor, request);
  assert.equal(newest.ok, true);
  assert.deepEqual(
    await operator.apply(
      { ...actor, scopes: ['changeset.propose'] },
      newest.data.proposalHandle,
      signal,
    ),
    { ok: false, code: 'VICT_DRAFT_DENIED' },
  );
  assert.deepEqual(await operator.check(actor, newest.data.proposalHandle), newest);
  const stopped = new AbortController();
  stopped.abort();
  const stoppedResult = await operator.apply(actor, newest.data.proposalHandle, stopped.signal);
  assert.deepEqual(stoppedResult, { ok: false, code: 'VICT_DRAFT_CANCELLED' });
  assert.deepEqual(await operator.apply(actor, newest.data.proposalHandle, signal), stoppedResult);
  assert.equal(operator.readAppliedCandidate(actor, 'unknown'), undefined);
});

test('selection changes and actor scope are rechecked after asynchronous preparation', async () => {
  let release;
  let awaitPrepare;
  const prepared = new Promise((resolve) => {
    release = resolve;
  });
  const entered = new Promise((resolve) => {
    awaitPrepare = resolve;
  });
  let permitted = true;
  const { operator, reorderOccurrence } = await fixture({
    prepare: async (fixed) => {
      awaitPrepare();
      await prepared;
      return fixed;
    },
    authorize: () => permitted,
  });
  const attempt = operator.bind(actor, request);
  await entered;
  reorderOccurrence();
  release();
  assert.deepEqual(await attempt, { ok: false, code: 'VICT_DRAFT_STALE' });
  permitted = false;
  assert.deepEqual(await operator.bind(actor, request), { ok: false, code: 'VICT_DRAFT_DENIED' });
});

test('candidate transition must be the compiled selected offline fixture revision', async () => {
  const { operator, broken } = await fixture({
    prepare: async (fixed) =>
      Object.freeze({
        ...fixed,
        runtime: {
          ...fixed.runtime,
          async readActivationIdentity(version, scope) {
            const actual = await fixed.runtime.readActivationIdentity(version, scope);
            return {
              ...actual,
              structure: {
                ...actual.structure,
                bindings: actual.structure.bindings.map((binding) =>
                  binding.id === HEALER_OBSERVE_CAPABILITY
                    ? { ...binding, revision: 'unregistered-provider' }
                    : binding,
                ),
              },
            };
          },
        },
      }),
  });
  assert.ok(broken);
  assert.deepEqual(await operator.bind(actor, request), { ok: false, code: 'VICT_DRAFT_INVALID' });
});
