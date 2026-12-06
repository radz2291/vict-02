import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { compileApplication, compileApplicationRelease } from '@victframework/application';
import { ControlPlaneService } from '@victframework/control';
import {
  authenticatedActorContext,
  createRuntime,
  readDescriptionActivation,
  readDescriptionDefault,
} from '@victframework/runtime';
import {
  APPLICATION_DEFINITION_SCHEMA_V3,
  APPLICATION_RELEASE_SCHEMA,
  defineGraph,
  neutralJsonContract,
} from '@victframework/sdk';
import { createSqliteAgentControlStores, createSqliteStores } from '@victframework/store-sqlite';

const scopedActor = (id, scopes) =>
  authenticatedActorContext({ actorId: id, status: 'active', roles: [], scopes, createdAt: 0 }, id);
const author = scopedActor('healer.author', ['changeset.propose', 'changeset.revise']);
const reviewer = scopedActor('healer.reviewer', ['changeset.approve']);
const installer = scopedActor('healer.installer', [
  'changeset.commit',
  'release.read',
  'release.publish',
  'release.select',
]);
const unrelated = scopedActor('healer.unrelated', ['release.read']);

function openRecords(path) {
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE IF NOT EXISTS fixture_records (id TEXT PRIMARY KEY)');
  db.prepare('INSERT OR IGNORE INTO fixture_records VALUES (?)').run('prior-record');
  return {
    insert: db.prepare('INSERT OR IGNORE INTO fixture_records VALUES (?)'),
    list: () =>
      db
        .prepare('SELECT id FROM fixture_records ORDER BY id')
        .all()
        .map((row) => row.id),
    close: () => db.close(),
  };
}

async function qualify(root, fault) {
  const id = 'cf03.healer.' + fault;
  const graphId = id + '.save';
  const capabilityId = id + '.dependency';
  const grant = id + '.write';
  const recordsPath = join(root, fault + '-records.sqlite');
  const records = openRecords(recordsPath);
  const executionStore = new AsyncLocalStorage();
  const stores = createSqliteAgentControlStores({ path: join(root, fault + '-control.sqlite') });
  const running = createSqliteStores({ path: join(root, fault + '-current.sqlite') });
  const variants = [];
  const byVersion = new Map();
  const attested = new Map();

  async function prepare(revision, mode) {
    const runtimeStores = createSqliteStores({
      path: join(root, fault + '-' + revision + '.sqlite'),
    });
    variants.push(runtimeStores);
    const runtime = createRuntime({
      stores: runtimeStores,
      authority: { grants: [grant] },
    });
    runtime.registerCapability({
      id: capabilityId,
      revision,
      effect: 'write',
      idempotency: 'keyed',
      input: neutralJsonContract,
      output: neutralJsonContract,
      permissions: [grant],
      invoke(input) {
        if (mode === 'unavailable') throw Error('Synthetic dependency unavailable');
        if (!['review-journey', 'repaired-record'].includes(input)) throw Error('Unexpected input');
        // Both exact-candidate simulation and normal execution use the same
        // registered callback. A distinct temporary database isolates the former.
        const target = executionStore.getStore();
        if (!target) throw Error('Missing trusted fixture storage context');
        target.insert.run(input);
        return input;
      },
    });
    const graph = defineGraph({
      id: graphId,
      entry: 'persist',
      nodes: [
        { id: 'persist', capability: mode === 'unbound' ? capabilityId + '.absent' : capabilityId },
      ],
      edges: [],
    });
    const activation = await runtime.activate(graph);
    if (!activation.ok) {
      assert.deepEqual(await readDescriptionDefault(runtimeStores.catalog, graphId), {
        state: 'unknown',
      });
      return { activation, tryJourney: () => runtime.run('repaired-record', { mode: 'normal' }) };
    }
    const selection = await readDescriptionDefault(runtimeStores.catalog, graphId);
    assert.equal(selection.activationVersion, activation.activationVersion);
    const structure = await readDescriptionActivation(
      runtimeStores.catalog,
      selection.activationVersion,
    );
    assert.equal(structure.activationVersion, selection.activationVersion);
    assert.deepEqual(structure.bindings, [{ id: capabilityId, revision }]);
    const picked = runtime.activeGraph(graphId);
    assert.equal(picked.activationVersion, selection.activationVersion);
    const plan = compileApplication({
      application: {
        schema: APPLICATION_DEFINITION_SCHEMA_V3,
        id,
        name: 'Offline Healer ' + fault,
        revision,
        routes: [{ id: 'status', path: '/', screenId: 'status' }],
        screens: [
          {
            id: 'status',
            title: 'Fixture status',
            layout: [
              {
                name: 'main',
                surfaces: [{ role: 'text', id: 'heading', content: 'Offline workflow fixture' }],
              },
            ],
          },
        ],
        actions: [],
        resources: [],
        views: [],
      },
      resources: [],
    });
    assert(plan.ok, JSON.stringify(plan));
    // Headless fixture: no browser surface or renderer behavior is claimed.
    const renderer = { id: 'fixture-headless', revision: '1' };
    const dataAdapter = { id: 'fixture-sqlite', revision: '1' };
    const release = compileApplicationRelease(
      {
        schema: APPLICATION_RELEASE_SCHEMA,
        applicationId: id,
        applicationRevision: revision,
        applicationVersion: plan.plan.applicationVersion,
        renderer,
        dataAdapter,
        victCompatibility: '^0.1.0',
        activation: { kind: 'reference', activationVersion: picked.activationVersion },
      },
      plan.plan,
      { renderer, dataAdapter, selectedActivationVersion: picked.activationVersion },
    );
    assert(release.ok, JSON.stringify(release));
    const candidate = {
      activation,
      graph,
      structure,
      release: {
        applicationId: id,
        releaseVersion: release.release.releaseVersion,
        applicationVersion: plan.plan.applicationVersion,
        rendererIdentity: 'fixture-headless@1',
        componentRegistryIdentity: 'none@1',
        dataAdapterIdentity: 'fixture-sqlite@1',
        activationBinding: picked.activationVersion,
      },
      async exercise(key, target = records) {
        const run = await executionStore.run(target, () => runtime.run(key, { mode: 'normal' }));
        assert.equal(run.activationVersion, picked.activationVersion);
        return run;
      },
    };
    byVersion.set(candidate.release.releaseVersion, candidate);
    return candidate;
  }

  const reviewRecords = openRecords(join(root, fault + '-review-records.sqlite'));
  try {
    const ids = () => 'healer-' + randomUUID();
    const service = new ControlPlaneService({
      stores,
      catalog: running.catalog,
      ids: { auditId: ids, changesetId: ids, changesetApprovalId: ids, controlRunId: ids },
      simulator: {
        simulatorId: 'cf03.healer.exact-fixture@1',
        async simulate({ record, operationIdentities }) {
          const [operation] = record.operations;
          const candidate =
            operation?.kind === 'select-release' && byVersion.get(operation.releaseVersion);
          let passes = false;
          if (operationIdentities.length === 1 && candidate && operation.applicationId === id) {
            const run = await candidate.exercise('review-journey', reviewRecords);
            passes =
              run.status === 'completed' &&
              run.output === 'review-journey' &&
              reviewRecords.list().includes('review-journey') &&
              !records.list().includes('review-journey');
            if (passes)
              attested.set(record.contentHash, {
                runId: run.runId,
                activation: run.activationVersion,
              });
          }
          return {
            outcome: passes ? 'passed' : 'blocked',
            operations: operationIdentities.map((operationDigest, operationIndex) => ({
              operationDigest,
              operationIndex,
              outcome: passes ? 'applied' : 'blocked',
              ...(passes ? {} : { code: 'VICT_CONTROL_OPERATION_INVALID' }),
            })),
          };
        },
      },
    });
    const original = await prepare('1', fault === 'dependency' ? 'unavailable' : 'healthy');
    assert(original.release);
    await service.publishRelease(installer, original.release);
    const selected = await service.selectRelease(installer, {
      applicationId: id,
      releaseVersion: original.release.releaseVersion,
    });

    const savedSelection = (await stores.control.listReleaseSelections(id)).at(-1);
    let diagnosis;
    if (fault === 'binding') {
      const missing = await prepare('2', 'unbound');
      assert.equal(missing.activation.ok, false);
      assert(
        missing.activation.issues.some((issue) =>
          JSON.stringify(issue).includes(capabilityId + '.absent'),
        ),
      );
      await assert.rejects(missing.tryJourney, { code: 'VICT_RUNTIME_NO_ACTIVE_GRAPH' });
      diagnosis = {
        boundary: 'activation',
        refusedJourney: 'VICT_RUNTIME_NO_ACTIVE_GRAPH',
        issues: missing.activation.issues.map((issue) => issue.code),
      };
    } else {
      const failed = await original.exercise('repaired-record');
      assert.equal(failed.status, 'failed');
      assert(
        failed.trace.some(
          (event) =>
            event.code === 'VICT_RUNTIME_CAPABILITY_THREW' ||
            event.error?.code === 'VICT_RUNTIME_CAPABILITY_THREW',
        ),
        JSON.stringify(failed.trace),
      );
      diagnosis = {
        boundary: 'execution',
        code: 'VICT_RUNTIME_CAPABILITY_THREW',
        runId: failed.runId,
      };
    }
    assert.deepEqual(records.list(), ['prior-record']);

    async function propose(candidate) {
      await service.publishRelease(installer, candidate.release);
      const proposed = await service.propose(author, {
        changesetId: ids(),
        base: {
          kind: 'release',
          subjectId: id,
          expectedVersion: selected.releaseVersion,
          expectedSelectionRevision: selected.selectionRevision,
        },
        operations: [
          {
            kind: 'select-release',
            applicationId: id,
            releaseVersion: candidate.release.releaseVersion,
          },
        ],
        rationale: 'Repair the exact offline fixture dependency.',
        riskClass: 'medium',
        requiredApproverCount: 1,
        expiresAt: Date.now() + 60_000,
      });
      const validation = await service.executeChangeSetCheck(author, {
        changesetId: proposed.changesetId,
        kind: 'validation',
      });
      assert.equal(validation.outcome, 'passed');
      await service.attachValidationEvidence(author, {
        changesetId: proposed.changesetId,
        runId: validation.runId,
      });
      const simulation = await service.executeChangeSetCheck(author, {
        changesetId: proposed.changesetId,
        kind: 'simulation',
      });
      return { proposed, simulation };
    }

    const stillBroken = await prepare('3', 'unavailable');
    const blocked = await propose(stillBroken);
    assert.equal(blocked.simulation.outcome, 'blocked');
    // A genuine reviewer decision cannot substitute for failed behavior evidence.
    await service.attachSimulationEvidence(author, {
      changesetId: blocked.proposed.changesetId,
      runId: blocked.simulation.runId,
    });
    const blockedDecision = await service.decide(reviewer, {
      changesetId: blocked.proposed.changesetId,
      decision: 'approved',
    });
    assert.equal(blockedDecision.record.status, 'approved');
    await assert.rejects(
      () => service.commit(installer, { changesetId: blocked.proposed.changesetId }),
      { code: 'VICT_CONTROL_EVIDENCE_FAILED' },
    );
    assert.deepEqual((await stores.control.listReleaseSelections(id)).at(-1), savedSelection);
    assert.deepEqual(records.list(), ['prior-record']);

    const repair = await prepare('4', 'healthy');
    const checked = await propose(repair);
    assert.equal(checked.simulation.outcome, 'passed');
    assert(
      attested.get(checked.proposed.contentHash)?.activation ===
        repair.activation.activationVersion,
    );
    await service.attachSimulationEvidence(author, {
      changesetId: checked.proposed.changesetId,
      runId: checked.simulation.runId,
    });
    await assert.rejects(
      () =>
        service.decide(unrelated, {
          changesetId: checked.proposed.changesetId,
          decision: 'approved',
        }),
      { code: 'VICT_ACTOR_SCOPE_DENIED' },
    );
    await assert.rejects(
      () => service.commit(installer, { changesetId: checked.proposed.changesetId }),
      { code: 'VICT_CONTROL_CHANGESET_NOT_APPROVED' },
    );
    assert.deepEqual((await stores.control.listReleaseSelections(id)).at(-1), savedSelection);
    assert.deepEqual(records.list(), ['prior-record']);

    await service.decide(reviewer, {
      changesetId: checked.proposed.changesetId,
      decision: 'approved',
    });
    const commit = await service.commit(installer, { changesetId: checked.proposed.changesetId });
    assert.equal(commit.record.status, 'committed');
    const after = (await stores.control.listReleaseSelections(id)).at(-1);
    assert.equal(after.releaseVersion, repair.release.releaseVersion);
    assert.equal(after.selectionRevision, selected.selectionRevision + 1);
    const applied = await stores.control.listOperationReceipts(commit.record.changesetId);
    assert.equal(applied.length, 1);
    assert.equal(applied[0].state, 'applied');
    const readBack = await service.getSelectedRelease(installer, id);
    assert.equal(readBack.activationBinding, repair.activation.activationVersion);
    const installed = byVersion.get(readBack.releaseVersion);
    assert.equal(installed, repair);
    const recovered = await installed.exercise('repaired-record');
    assert.equal(recovered.status, 'completed');
    assert.equal(recovered.output, 'repaired-record');
    assert.deepEqual(records.list(), ['prior-record', 'repaired-record']);

    const reopened = openRecords(recordsPath);
    try {
      assert.deepEqual(reopened.list(), ['prior-record', 'repaired-record']);
    } finally {
      reopened.close();
    }
    return {
      fixture: id,
      diagnosis,
      failedRepair: blocked.simulation.outcome,
      deniedApprovalAndNoPreapprovalSelection: true,
      base: selected.releaseVersion,
      selected: after.releaseVersion,
      activation: recovered.activationVersion,
      changeSet: commit.record.changesetId,
      testedRun: attested.get(checked.proposed.contentHash).runId,
      recoveredRun: recovered.runId,
      durableRows: records.list().length,
    };
  } finally {
    records.close();
    reviewRecords.close();
    await Promise.allSettled([
      stores.close(),
      running.dispose(),
      ...variants.map((item) => item.dispose()),
    ]);
  }
}

const temp = await mkdtemp(join(tmpdir(), 'cf03-healer-'));
try {
  const proofs = [];
  for (const fault of ['binding', 'dependency']) proofs.push(await qualify(temp, fault));
  console.log(JSON.stringify({ instrument: 'Healer', proofs }, null, 2));
} finally {
  await rm(temp, { recursive: true, force: true });
}
