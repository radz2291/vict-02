import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compileApplication,
  createInMemoryApplicationData,
  readDescriptionTrace,
} from '@victframework/application';
import { APPLICATION_DEFINITION_SCHEMA, defineApplication } from '@victframework/sdk';
import {
  createHealerHostSlot,
  HEALER_GRAPH_ID,
  HEALER_OBSERVE_CAPABILITY,
  prepareHealerMount,
} from './cf02-healer-runtime.ts';

// Runtime/installed-binding proof only: callback and surface doubles here do
// NOT prove Quellight worker behavior, genuine SSR or a governed promotion.
function surface() {
  const definition = defineApplication({
    schema: APPLICATION_DEFINITION_SCHEMA,
    id: 'app.cf02-healer-fixture',
    revision: '1',
    name: 'Isolated healer binding fixture',
    routes: [{ id: 'home', path: '/', screenId: 'home' }],
    screens: [
      {
        id: 'home',
        title: 'Healer binding fixture',
        layout: [
          {
            name: 'main',
            surfaces: [
              {
                role: 'action',
                id: 'node.send',
                actionId: 'act.send',
                label: 'Send',
              },
            ],
          },
        ],
      },
    ],
    actions: [{ kind: 'local', id: 'act.send', revision: '1' }],
    resources: [],
    compatibility: { applicationSchema: APPLICATION_DEFINITION_SCHEMA },
  });
  const compiled = compileApplication({ application: definition, resources: [] });
  assert.equal(compiled.ok, true, JSON.stringify(compiled));
  return {
    plan: compiled.plan,
    renderer: {
      id: 'fixture.renderer',
      revision: '1',
      render(input, plan) {
        return { input, appVersion: plan.applicationVersion };
      },
    },
    dataAdapter: createInMemoryApplicationData([]),
  };
}

function double() {
  const calls = [];
  const worker = {
    async turn(input) {
      calls.push(['turn', input]);
      return { turn: 'settled' };
    },
    async capture(input) {
      calls.push(['capture', input]);
      return input.room === 'disabled'
        ? {
            learning: 'disabled',
            policyRevision: 'policy-disabled',
            capture: 'intentionally-disabled',
          }
        : { learning: 'enabled', policyRevision: 'policy-enabled', capture: 'queued' };
    },
    async observe(input) {
      calls.push(['observe', input]);
      return input.binding === 'unavailable'
        ? { observation: 'blocked', code: 'MEMORY_MODEL_CONFIGURATION_INVALID' }
        : { observation: 'settled', code: 'NONE' };
    },
    async publication(input) {
      calls.push(['publication', input]);
      return { publications: Number(input.room === 'repaired') };
    },
  };
  return { calls, worker };
}

function find(artifact, kind, localId) {
  const found = artifact.entities.find((n) => n.kind === kind && n.localId === localId);
  assert.ok(found, kind + ':' + localId);
  return found;
}

test('installed graph, bound releases and executed graph agree in the runtime binding fixture', async () => {
  const s = surface();
  const { calls, worker } = double();
  const slot = createHealerHostSlot(s.plan.applicationId);
  const prepare = (observerBinding, deploymentRef) =>
    prepareHealerMount({ worker, surface: s, observerBinding, deploymentRef });
  assert.deepEqual(await slot.inspect(), { ok: false, code: 'SOURCE_UNAVAILABLE' });
  const broken = await prepare('unavailable', 'release-before');
  const fixed = await prepare('offline-fixture', 'release-after');
  assert.deepEqual(calls, []);
  assert.equal(slot.currentHost(), undefined);
  assert.equal(broken.host.plan.applicationVersion, fixed.host.plan.applicationVersion);
  assert.notEqual(broken.host.release.releaseVersion, fixed.host.release.releaseVersion);
  assert.notEqual(broken.host.activationVersion, fixed.host.activationVersion);

  const before = slot.publish(broken, null);
  const installation = await slot.inspect();
  assert.equal(installation.ok, true, JSON.stringify(installation));
  const a = installation.artifact;
  assert.equal(a.snapshot.releaseVersion, before.releaseVersion);
  assert.equal(a.snapshot.appVersion, slot.currentHost().render('synthetic').appVersion);
  assert.equal(a.snapshot.origin, 'installed');
  assert.equal(a.snapshot.freshness, 'current');
  assert.deepEqual(calls, []);
  assert.equal(a.snapshot.selections[0].activationVersion, broken.host.activationVersion);
  assert.equal(find(a, 'workflow', HEALER_GRAPH_ID).revision, broken.host.activationVersion);

  const steps = ['turn-completed', 'capture', 'observation', 'publication'].map((id) =>
    find(a, 'step', id),
  );
  const trace = readDescriptionTrace(JSON.stringify(a), steps[0].key, { direction: 'downstream' });
  assert.deepEqual(
    trace.edges.filter((edge) => edge.kind === 'follows').map((edge) => [edge.from, edge.to]),
    steps.slice(0, -1).map((step, i) => [step.key, steps[i + 1].key]),
  );
  const send = find(a, 'action', 'act.send');
  const sendTrace = readDescriptionTrace(JSON.stringify(a), send.key, { direction: 'downstream' });
  assert.ok(sendTrace.stops.some((stop) => stop.reason === 'host-boundary'));
  assert.ok(!sendTrace.nodes.some((node) => node.key === steps[0].key));

  const miss = await slot.currentHost().exercise({ room: 'failing', requestKey: 'round-a' });
  assert.equal(miss.status, 'completed', JSON.stringify(miss));
  assert.equal(miss.activationVersion, broken.host.activationVersion);
  assert.deepEqual(miss.output, {
    turn: 'settled',
    learning: 'enabled',
    policyRevision: 'policy-enabled',
    capture: 'queued',
    observation: 'blocked',
    code: 'MEMORY_MODEL_CONFIGURATION_INVALID',
    publications: 0,
  });
  assert.deepEqual(
    calls.map(([stage]) => stage),
    ['turn', 'capture', 'observe', 'publication'],
  );
  assert.equal(calls[2][1].binding, 'unavailable');
  assert.match(find(a, 'capability', HEALER_OBSERVE_CAPABILITY).revision, /unavailable$/);

  assert.throws(() => slot.publish(fixed, null));
  assert.equal(slot.currentHost(), broken.host);
  slot.publish(fixed, before.generation);
  const after = await slot.inspect();
  assert.equal(after.ok, true, JSON.stringify(after));
  assert.match(
    find(after.artifact, 'capability', HEALER_OBSERVE_CAPABILITY).revision,
    /offline-fixture$/,
  );
  assert.equal(after.artifact.snapshot.releaseVersion, fixed.host.release.releaseVersion);
  const recovered = await slot.currentHost().exercise({ room: 'repaired', requestKey: 'round-a' });
  assert.equal(
    recovered.activationVersion,
    after.artifact.snapshot.selections[0].activationVersion,
  );
  assert.equal(recovered.output.publications, 1);
  assert.equal(recovered.output.observation, 'settled');
  assert.equal(calls[6][1].binding, 'offline-fixture');

  const block = await slot.currentHost().exercise({ room: 'disabled', requestKey: 'round-a' });
  assert.equal(block.output.learning, 'disabled');
  assert.equal(block.output.code, 'LEARNING_DISABLED');
  assert.equal(block.output.publications, 0);
  assert.deepEqual(
    calls.slice(8).map(([stage]) => stage),
    ['turn', 'capture', 'publication'],
  );
});

test('forged fixture arguments, observer binding and extra worker data fail without leaking values', async () => {
  const s = surface();
  const { calls, worker } = double();
  const create = (observerBinding) =>
    prepareHealerMount({ worker, surface: s, observerBinding, deploymentRef: 'bad-input-fixture' });
  await assert.rejects(create('raw-secret-provider'), {
    message: 'HEALER_OBSERVER_BINDING_UNSUPPORTED',
  });
  const mounted = await create('offline-fixture');
  const bad = await mounted.host.exercise({
    room: 'failing',
    requestKey: 'round-b',
    binding: 'raw-secret-provider',
  });
  assert.notEqual(bad.status, 'completed');
  assert.deepEqual(calls, []);
  assert.ok(!JSON.stringify(bad).includes('raw-secret-provider'));
  worker.capture = async () => ({
    learning: 'enabled',
    policyRevision: 'policy-enabled',
    capture: 'queued',
    rawTrace: 'secret-canary',
  });
  const leaked = await mounted.host.exercise({ room: 'failing', requestKey: 'round-b' });
  assert.notEqual(leaked.status, 'completed');
  assert.ok(!JSON.stringify(leaked).includes('secret-canary'));
  assert.deepEqual(
    calls.map(([stage]) => stage),
    ['turn'],
  );
});
