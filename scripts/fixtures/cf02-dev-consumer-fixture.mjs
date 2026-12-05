import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { compileApplicationPlaybook, compileApplicationRelease, createLocalDescriptionSlot } from '@victframework/application';
import { defineCapability, defineContract, defineGraph, APPLICATION_RELEASE_SCHEMA } from '@victframework/sdk';
import {
  createRuntime, readDescriptionActivation, readDescriptionDefault,
  createInMemoryAgentControlStores, createInMemoryStores, AgentStreamHub,
} from '@victframework/runtime';
import { createSqliteStores } from '@victframework/store-sqlite';
import { ControlPlaneService } from '@victframework/control';
import { createLocalTestAuthenticator, createServerAuthenticator, createVictHttpServer, listenVictHttpServer, VictCommandService } from '@victframework/server';
import { VictHttpClient } from '@victframework/cli';

const playbook = compileApplicationPlaybook({
  schema: 'vict.application.playbook-request@1',
  playbookId: 'routed-workspace', playbookVersion: '1',
  parameters: {
    appId: 'app.offline-review', revision: '1', name: 'Offline review',
    pages: [{ id: 'home', path: '/', title: 'Offline review',
      regions: [{ name: 'main', blocks: [{ kind: 'text', id: 'note', content: 'Review a private local note.' }] }],
    }],
  },
});
if (!playbook.ok) throw Error('Could not compile consumer declaration: ' + playbook.code);
const plan = playbook.plan;
const graphId = 'g.offline-review';
const text = defineContract({
  id: 'offline.text', revision: '1', expected: 'short text',
  parse: (input) => typeof input === 'string' && input.length < 100
    ? { ok: true, value: input }
    : { ok: false, issues: [{ code: 'INVALID_TYPE', path: '(root)', message: 'Expected short text.' }] },
});
const variants = ['a', 'b'].map((id) => {
  const capability = defineCapability({ id: 'offline.review.' + id, revision: '1', input: text, output: text,
    effect: 'pure', invoke: (input) => id + ':' + input });
  const graph = defineGraph({
    id: graphId, entry: 'wait',
    nodes: [{ id: 'wait', kind: 'wait', wait: { kind: 'signal', name: 'review', contract: text.id } },
      { id: 'finish', capability: capability.id }],
    edges: [{ from: 'wait', to: 'finish', kind: 'success' }],
  });
  return { capability, graph };
});
const [a, b] = variants;
const db = 'consumer-' + randomUUID() + '.sqlite';
const open = () => {
  const stores = createSqliteStores({ path: db });
  const runtime = createRuntime({ stores });
  for (const { capability } of variants) runtime.registerCapability(capability);
  return { stores, runtime };
};
const first = open();
let oldRunId, newRunId, activationA, activationB;
try {
  activationA = await first.runtime.activate(a.graph);
  assert(activationA.ok);
  const old = await first.runtime.run('hello');
  assert.equal(old.status, 'waiting');
  oldRunId = old.runId;
  activationB = await first.runtime.activate(b.graph);
  assert(activationB.ok && activationB.activationVersion !== activationA.activationVersion);
  const current = await first.runtime.run('hello');
  assert.equal(current.status, 'waiting');
  newRunId = current.runId;
  for (const [run, expected, version] of [[old, 'a:hello', activationA], [current, 'b:hello', activationB]]) {
    const delivered = await first.runtime.signal({
      runId: run.runId, waitId: run.waits[0].waitId, signalId: 'test-review-' + run.runId,
      signalName: 'review', payload: 'hello',
    });
    assert(delivered.ok, delivered.code);
    const finished = await first.runtime.resumeRun(run.runId);
    assert.equal(finished.status, 'completed');
    assert.equal(finished.output, expected);
    assert.equal(finished.activationVersion, version.activationVersion);
  }
} finally {
  await first.stores.dispose();
}

const restored = open();
let proof;
try {
  const exact = await restored.runtime.restoreActivation(b.graph, { activationVersion: activationB.activationVersion });
  assert(exact.ok);
  assert.equal(exact.activationVersion, activationB.activationVersion);
  for (const [id, version] of [[oldRunId, activationA], [newRunId, activationB]]) {
    const persisted = await restored.runtime.getRun(id);
    assert.equal(persisted?.status, 'completed');
    assert.equal(persisted?.activationVersion, version.activationVersion);
  }
  const bindings = { renderer: { id: 'offline-renderer', revision: '1' }, dataAdapter: { id: 'offline-sqlite', revision: '1' },
    selectedActivationVersion: exact.activationVersion };
  const manifest = {
    schema: APPLICATION_RELEASE_SCHEMA,
    applicationId: plan.applicationId, applicationRevision: plan.applicationRevision, applicationVersion: plan.applicationVersion,
    renderer: bindings.renderer, dataAdapter: bindings.dataAdapter, victCompatibility: '^0.1.0',
    activation: { kind: 'reference', activationVersion: exact.activationVersion },
  };
  const incompatible = compileApplicationRelease({ ...manifest, victCompatibility: '^99.0.0' }, plan, bindings);
  assert(!incompatible.ok && incompatible.issues.some(({ code }) => code === 'RELEASE_COMPATIBILITY_UNMET'));
  const compiled = compileApplicationRelease(manifest, plan, bindings);
  assert(compiled.ok);
  const slot = createLocalDescriptionSlot({ appId: plan.applicationId, alias: 'offline-review', graphIds: [graphId] });
  slot.publish({
    host: plan, deploymentRef: 'private-dev-consumer', plan, releaseManifest: compiled.release.manifest, bindings,
    runtime: {
      readSelection: (graph) => readDescriptionDefault(restored.stores.catalog, graph),
      async readActivationIdentity(version) {
        const facts = await readDescriptionActivation(restored.stores.catalog, version);
        return facts && { graphId: facts.graphId, activationVersion: facts.activationVersion, structure: facts };
      },
    },
  }, null);
  const inspected = await slot.inspect();
  assert(inspected.ok && inspected.artifact.snapshot.freshness === 'current');
  assert.equal(inspected.artifact.snapshot.releaseVersion, compiled.release.releaseVersion);
  const workflow = inspected.artifact.entities.find((entity) => entity.kind === 'workflow' && entity.localId === graphId);
  assert(workflow);
  writeFileSync('installed-description.json', JSON.stringify(inspected.artifact));
  proof = { releaseVersion: compiled.release.releaseVersion, activationVersion: exact.activationVersion, workflowKey: workflow.key };
} finally {
  await restored.stores.dispose();
}

const stores = createInMemoryAgentControlStores();
await stores.actors.upsert({ actorId: 'private-ci', roles: ['developer'], status: 'active', createdAt: 1 });
const auth = createServerAuthenticator({
  directory: stores.actors,
  authenticator: createLocalTestAuthenticator({ 'cf02-local-fixture': 'private-ci' }),
});
const controlPlane = new ControlPlaneService({ stores, catalog: createInMemoryStores().catalog });
const controlHttp = createVictHttpServer({
  stores, auth, commandService: new VictCommandService({ stores, controlPlane, clock: Date.now }),
  hub: new AgentStreamHub({ ledger: stores.streamLedger, clock: Date.now }),
});
try {
  const port = await listenVictHttpServer(controlHttp);
  const client = new VictHttpClient({ endpoint: 'http://127.0.0.1:' + port, token: 'cf02-local-fixture' });
  const actor = await client.request('POST', '/vict/v1/actor/whoami', { payload: {} });
  assert.equal(actor.actorId, 'private-ci');
} finally {
  await controlHttp.close();
}
console.log(JSON.stringify({ ok: true, ...proof, runVersionPinned: true, reopenPreservedRun: true,
  incompatibleReleaseRefused: true, authenticatedLoopback: true, compiledPlaybook: true }));
