import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runVictCli } from '@victframework/cli';
import { createHealerBindingOperator } from './cf02-healer-binding-operator.ts';
import { startHealerGovernance } from './cf02-healer-governance.ts';
import { createHealerWorkerPort, withFixtureDatabase } from './cf02-healer-worker.mjs';
import {
  prepareQuellightHealerSurface,
  startQuellightHealerServing,
} from './cf02-healer-surface.mjs';

const sha256 = (input) => createHash('sha256').update(input).digest('hex');
const exerciseResource = 'cf02.healer.exercise';
const evidenceResource = 'cf02.healer.run-evidence';
const allowedDraftActor = 'cf02-exercise-agent';
const enabledFixtureStages = ['turn-completed', 'capture', 'observation', 'publication'];
const storedFile = async (directory, name, value) => {
  const path = join(directory, name);
  await writeFile(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  return path;
};

export async function withInstalledFixture(environment, exercise) {
  const worker = await createHealerWorkerPort(environment);
  const preparedSurface = await prepareQuellightHealerSurface(environment);
  let service;
  let serving;
  try {
    const data = join(environment.app, '.cf02-proof');
    await mkdir(data);
    const renderEvidence = async (host) => {
      const preview = await startQuellightHealerServing(() => host);
      try {
        return await preview.read();
      } finally {
        await preview.close();
      }
    };
    service = await startHealerGovernance({
      sqlitePath: join(data, 'control.sqlite'),
      surface: preparedSurface.surface,
      worker,
      renderEvidence,
      register(input) {
        const operator = createHealerBindingOperator({
          ...input,
          authorize: (actor) => actor.actorId === allowedDraftActor,
        });
        return {
          port: {
            ...operator,
            async propose() {
              return { ok: false, code: 'VICT_DRAFT_NOT_FOUND' };
            },
          },
          async candidate(actor, digest) {
            const item = await operator.readAppliedCandidate(actor, digest);
            return (
              item && { base: item.base, mounted: item.candidate, editDigest: item.editDigest }
            );
          },
        };
      },
    });
    serving = await startQuellightHealerServing(service.currentHost);
    return await exercise({ service, serving, data, surfaceSource: preparedSurface.source });
  } finally {
    try {
      await serving?.close();
    } finally {
      try {
        await service?.close();
      } finally {
        await preparedSurface.close();
      }
    }
  }
}

async function transcript({ service, serving, data, surfaceSource }) {
  const events = [];
  async function cli(who, args, expectedError) {
    const bearer = {
      exercise: service.exerciseToken,
      unrelated: service.unrelatedToken,
      review: service.reviewToken,
      installer: service.installerToken,
    }[who];
    const output = [];
    const errors = [];
    const replaced = args.map((a, i) => (args[i - 1] === '--file' ? 'fixture-json' : a));
    const code = await runVictCli(
      [...args, '--json'],
      {
        stdout: (line) => output.push(line),
        stderr: (line) => errors.push(line),
      },
      { endpoint: service.endpoint, token: bearer },
    );
    if (expectedError) {
      assert(code !== 0, 'Expected refusal: ' + expectedError);
      const serialized = output.join('\n') + errors.join('\n');
      assert(serialized.includes(expectedError), serialized.slice(0, 320));
      events.push({ who, command: replaced, refused: expectedError });
      return undefined;
    }
    assert.equal(
      code,
      0,
      JSON.stringify({ cmd: replaced.slice(0, 2), error: errors.join('\n').slice(0, 256) }),
    );
    const value = JSON.parse(output.join('\n'));
    assert.equal(value.ok, true);
    events.push({ who, command: replaced, result: value.data });
    return value.data;
  }
  const offlineReader = async (args) => {
    let line = '';
    const status = await runVictCli([...args, '--json'], {
      stdout: (text) => {
        line += text;
      },
      stderr: () => {},
    });
    assert.equal(status, 0, 'DESCRIPTION_READER_REJECTED');
    const result = JSON.parse(line);
    return result.data ?? result;
  };
  async function page() {
    const snapshot = await service.inspect();
    assert(snapshot.ok);
    const ssr = await serving.read();
    const now = service.currentInstallation();
    assert(now);
    assert.equal(snapshot.artifact.snapshot.releaseVersion, ssr.releaseVersion);
    assert.equal(snapshot.artifact.snapshot.appVersion, ssr.applicationVersion);
    assert.equal(ssr.activationVersion, now.host.activationVersion);
    const artifact = await storedFile(
      data,
      'artifact-' + now.selectionRevision + '.json',
      snapshot.artifact,
    );
    return { artifact, snapshot: snapshot.artifact, ssr, selectionRevision: now.selectionRevision };
  }
  const initial = await page();
  const briefing = await offlineReader(['briefing', initial.artifact]);
  assert.equal(briefing.source.releaseVersion, initial.ssr.releaseVersion);
  // A large app can truncate the briefing's representative entry points.
  // Find the actual selected workflow key in the same authorized artifact.
  const workflow = initial.snapshot.snapshot.selections.find((stamp) => stamp.state === 'selected');
  assert(workflow);
  const releasedApp = briefing.source.appId;
  assert.equal(releasedApp, 'quellight');
  const trace = await offlineReader(['trace', initial.artifact, workflow.graphKey, 'downstream']);
  const observation = trace.nodes.find(
    (node) => node.kind === 'capability' && node.localId === 'cf02.healer.observe',
  );
  assert(observation);
  for (const stage of enabledFixtureStages) {
    assert(
      trace.nodes.some((node) => node.localId === stage),
      'MISSING_DECLARED_STAGE:' + stage,
    );
  }
  const send = initial.snapshot.entities.find(
    (node) => node.kind === 'action' && node.localId === 'conversation.send',
  );
  assert(send);
  const opaque = await offlineReader(['trace', initial.artifact, send.key, 'downstream']);
  assert(opaque.stops.some((stop) => stop.reason === 'host-boundary'));

  async function run(
    which,
    at,
    reference,
    who = 'exercise',
    input = { room: which },
    expectedError,
  ) {
    const file = await storedFile(data, 'run-' + randomUUID() + '.json', {
      resourceId: exerciseResource,
      releaseVersion: at.ssr.releaseVersion,
      mutation: { op: 'exercise', input, idempotencyKey: reference },
    });
    const dataResult = await cli(
      who,
      ['app', 'mutate', '--file', file, '--key', randomUUID()],
      expectedError,
    );
    if (dataResult) assert.equal(dataResult.result.activationVersion, at.ssr.activationVersion);
    return dataResult?.result;
  }
  const failed = await run('failing', initial, 'same-task');
  assert.deepEqual(failed.completedStages, enabledFixtureStages);
  assert.equal(failed.turn, 'settled');
  assert.equal(failed.learning, 'enabled');
  assert.equal(failed.code, 'MEMORY_MODEL_CONFIGURATION_INVALID');
  assert.equal(failed.publications, 0);
  const disabled = await run('disabled', initial, 'disabled-check');
  assert.equal(disabled.code, 'LEARNING_DISABLED');
  assert.equal(disabled.capture, 'intentionally-disabled');
  assert.equal(disabled.publications, 0);
  // Seed unrelated room only through current mounted behavior; it is not
  // revisited by the repair. Worker baseline independently verifies an
  // already published sibling and its native receipt remain untouched.
  const unrelated = await run('unrelated', initial, 'unrelated-check');
  await run('failing', initial, 'foreign', 'unrelated', undefined, 'VICT_ACTOR_SCOPE_DENIED');
  await run(
    'failing',
    initial,
    'invalid',
    'exercise',
    { room: 'failing', actorId: 'not-authority' },
    'VICT_COMMAND_FIELD_INVALID',
  );
  const evidence = async (at, who = 'exercise', denied) =>
    (
      await cli(
        who,
        [
          'app',
          'query',
          '--resourceId',
          evidenceResource,
          '--releaseVersion',
          at.ssr.releaseVersion,
        ],
        denied,
      )
    )?.result.records;
  assert.equal((await evidence(initial)).length, 3);
  await evidence(initial, 'unrelated', 'VICT_ACTOR_SCOPE_DENIED');

  await cli('exercise', ['draft', 'bind', observation.key, '1-invented'], 'VICT_DRAFT_INVALID');
  const proposal = await cli('exercise', ['draft', 'bind', observation.key, '1-offline-fixture']);
  const handle = proposal.proposalHandle;
  assert.equal(proposal.fromBindingRevision, '1-unavailable');
  assert.equal(proposal.candidateApplicationVersion, initial.ssr.applicationVersion);
  assert.notEqual(proposal.candidateReleaseVersion, initial.ssr.releaseVersion);
  await cli('exercise', ['draft', 'apply', handle], 'VICT_DRAFT_INVALID');
  assert.deepEqual(await cli('exercise', ['draft', 'check', handle]), proposal);
  const applied = await cli('exercise', ['draft', 'apply', handle]);
  assert.deepEqual(await cli('exercise', ['draft', 'apply', handle]), applied);
  assert.equal(
    await service.stageAppliedDraft(applied.editDigest),
    proposal.candidateReleaseVersion,
  );
  assert.deepEqual(await serving.read(), initial.ssr);

  async function propose(
    changesetId,
    version = proposal.candidateReleaseVersion,
    base = initial.selectionRevision,
  ) {
    const file = await storedFile(data, changesetId + '.json', {
      changesetId,
      base: {
        kind: 'release',
        subjectId: releasedApp,
        expectedVersion: initial.ssr.releaseVersion,
        expectedSelectionRevision: base,
      },
      operations: [{ kind: 'select-release', applicationId: releasedApp, releaseVersion: version }],
      rationale: 'Restore the isolated observer provider binding',
      riskClass: 'medium',
      requiredApproverCount: 1,
      expiresAt: Date.now() + 600_000,
    });
    return cli(
      'exercise',
      ['changeset', 'propose', '--file', file],
      base !== initial.selectionRevision ? 'VICT_CONTROL_BASE_STALE' : undefined,
    );
  }
  async function check(changesetId, kind, outcome = 'passed') {
    const response = await cli('exercise', ['changeset', 'check', changesetId, '--kind', kind]);
    assert.equal(response.run.outcome, outcome);
    if (outcome === 'passed') {
      const file = await storedFile(data, changesetId + '-' + kind + '.json', {
        changesetId,
        kind,
        runId: response.run.runId,
      });
      await cli('exercise', ['changeset', 'evidence', changesetId, '--file', file]);
    }
    return response.run;
  }
  await propose('healer-stale', proposal.candidateReleaseVersion, initial.selectionRevision + 1);
  await propose('healer-wrong-target', initial.ssr.releaseVersion);
  await check('healer-wrong-target', 'simulation', 'blocked');
  const changeset = 'healer-reviewed-change';
  const proposedChange = await propose(changeset);
  await check(changeset, 'validation');
  const simulation = await check(changeset, 'simulation');
  const candidatePreapproval = service.reviewedCandidate(proposedChange.changeset.contentHash);
  assert(candidatePreapproval, 'NO_PREAPPROVAL_WORKER_RECEIPT');
  assert.equal(candidatePreapproval.releaseVersion, proposal.candidateReleaseVersion);
  assert.equal(candidatePreapproval.publications, 1);
  assert.equal(candidatePreapproval.policyRevision, failed.policyRevision);
  assert.equal(
    candidatePreapproval.operationDigest,
    simulation.detail.operationIdentities?.[0] ?? simulation.detail.inputs.operationIdentities[0],
  );
  await cli(
    'exercise',
    ['changeset', 'decide', changeset, '--decision', 'approved'],
    'VICT_ACTOR_SCOPE_DENIED',
  );
  await cli(
    'installer',
    ['changeset', 'commit', changeset, '--key', 'test-no-approval'],
    'VICT_CONTROL_CHANGESET_NOT_APPROVED',
  );
  await assert.rejects(service.adoptCommitted(changeset), { code: 'VICT_ACTOR_SCOPE_DENIED' });
  assert.deepEqual(await serving.read(), initial.ssr);
  await cli('review', ['changeset', 'decide', changeset, '--decision', 'approved']);
  await cli('installer', ['changeset', 'commit', changeset, '--key', 'test-approved-apply']);
  assert.deepEqual(await serving.read(), initial.ssr);
  await service.adoptCommitted(changeset);
  const repairedRelease = await page();
  assert.equal(repairedRelease.ssr.releaseVersion, proposal.candidateReleaseVersion);
  assert.notEqual(repairedRelease.ssr.activationVersion, initial.ssr.activationVersion);
  assert.equal(candidatePreapproval.activationVersion, repairedRelease.ssr.activationVersion);

  const fixed = await run('repaired', repairedRelease, 'same-task');
  assert.deepEqual(fixed.completedStages, enabledFixtureStages);
  assert.equal(fixed.learning, failed.learning);
  assert.equal(fixed.policyRevision, failed.policyRevision);
  assert.equal(fixed.observation, 'settled');
  assert.equal(fixed.publications, 1);
  const replay = await run('repaired', repairedRelease, 'same-task');
  assert.deepEqual(replay, fixed);
  const disabledAgain = await run('disabled', repairedRelease, 'disabled-recheck');
  assert.equal(disabledAgain.policyRevision, disabled.policyRevision);
  assert.equal(disabledAgain.code, disabled.code);
  assert.equal(disabledAgain.capture, disabled.capture);
  assert.equal(disabledAgain.publications, 0);
  const former = await evidence(initial);
  assert.deepEqual(former, [failed, disabled, unrelated]);
  assert.equal(
    (await evidence(repairedRelease)).filter((row) => row.room === 'repaired').length,
    1,
  );
  return {
    schema: 'vict.cf02.healer-integrated@1',
    scope: 'synthetic isolated installed runtime; scripted qualification, not independent agent',
    source: surfaceSource,
    candidatePreapproval: { ...candidatePreapproval, controlRunId: simulation.runId },
    initial: initial.ssr,
    repaired: repairedRelease.ssr,
    initialDescription: sha256(await readFile(initial.artifact)),
    repairedDescription: sha256(await readFile(repairedRelease.artifact)),
    observed: {
      enabledFailure: failed,
      enabledRepair: fixed,
      disabledBefore: disabled,
      disabledAfter: disabledAgain,
    },
    decision: {
      missingApprovalDenied: true,
      wrongTargetBlocked: true,
      staleRejected: true,
      replaySameEffect: true,
    },
    events,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [sourceArchive, dependencyHost, pgBin, scratchParent, evidencePath] = process.argv.slice(2);
  if (!sourceArchive || !dependencyHost || !pgBin || !scratchParent || !evidencePath) {
    throw Error(
      'USAGE: cf02-healer-integrated.mjs exact-tar dependency-host pg-bin scratch-parent evidence-json',
    );
  }
  const report = await withFixtureDatabase(
    { sourceArchive, dependencyHost, pgBin, scratchParent },
    (environment) => withInstalledFixture(environment, transcript),
  );
  await storedFile(dirname(evidencePath), evidencePath.split(/[\\/]/).at(-1), report);
  console.log(
    JSON.stringify({
      schema: report.schema,
      scope: report.scope,
      checks: report.events.length,
      before: report.observed.enabledFailure.code,
      after: report.observed.enabledRepair.publications,
      disabled: report.observed.disabledAfter.code,
    }),
  );
}
