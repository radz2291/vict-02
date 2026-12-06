// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSqliteApplicationData } from '@victframework/appdata-sqlite';
import { AgentStreamHub, createInMemoryAgentControlStores, createInMemoryStores, changeSetOperationIdentity } from '@victframework/runtime';
import { ControlPlaneService, type ChangeSetSimulator } from '@victframework/control';
import {
  createLocalTestAuthenticator, createServerAuthenticator,
  createVictHttpServer, listenVictHttpServer, VictCommandService,
  type DraftOperatorPort,
} from '@victframework/server';
import { runVictCli, VictHttpClient, CLI_COMMANDS } from '@victframework/cli';
import { readDescriptionTrace, readDescriptionBriefing, compileApplicationRelease } from '@victframework/application';
import { afterEach, expect, it } from 'vitest';
import { createProofServer } from '$lib/application/server';
import { noteInputContract, noteDeleteInputContract, noteResource, proofApplication } from '$lib/application/definition';
import { createProofDraftOperator, summarizeKey } from './operator-fixture';
import { startOperatorServing } from './operator-serving';

const close: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(close.splice(0).map((stop) => stop()));
}, 30_000);

async function fixture(options: {
  install?: boolean;
  beforeCommit?: () => Promise<void>;
  simulator?: ChangeSetSimulator;
  proofServer?: ReturnType<typeof createProofServer>;
} = {}) {
  const actors = new Set(['author', 'other']);
  const stores = createInMemoryAgentControlStores();
  for (const actorId of actors) {
    await stores.actors.upsert({ actorId, roles: ['developer'], status: 'active', createdAt: 1 });
  }
  await stores.actors.upsert({ actorId: 'installer', roles: ['administrator'], status: 'active', createdAt: 1 });
  await stores.actors.upsert({ actorId: 'reviewer', roles: ['approver'], status: 'active', createdAt: 1 });
  const auth = createServerAuthenticator({
    directory: stores.actors,
    authenticator: createLocalTestAuthenticator({
      local1: 'author', local2: 'other', installer: 'installer', reviewer: 'reviewer',
    }),
  });
  const operator = createProofDraftOperator({
    authorize: (actorId) => actors.has(actorId),
    beforeCommit: options.beforeCommit,
  });
  const port: DraftOperatorPort = operator.port;
  const server = options.proofServer ?? createProofServer();
  const mount = () => server.prepareMount('fixture-' + randomUUID());
  const ids = () => 'fixture-' + randomUUID();
  const controlPlane = new ControlPlaneService({
    stores, catalog: createInMemoryStores().catalog, simulator: options.simulator,
    ids: { changesetId: ids, changesetApprovalId: ids, controlRunId: ids, auditId: ids },
  });
  const http = createVictHttpServer({
    stores, auth, draftOperator: port,
    commandService: new VictCommandService({ stores, controlPlane, clock: Date.now }),
    hub: new AgentStreamHub({ ledger: stores.streamLedger, clock: Date.now }),
  });
  const endpoint = 'http://127.0.0.1:' + await listenVictHttpServer(http);
  close.push(http.close);
  if (options.install !== false) operator.install(await mount(), proofApplication, 1);
  async function command(args: string[], token = 'local1') {
    const out: string[] = [];
    const code = await runVictCli([...args, '--json'], {
      stdout: (line) => out.push(line), stderr: () => {},
    }, { endpoint, token });
    return { code, result: JSON.parse(out.join('\n')) };
  }
  const cli = (args: string[], token?: string) => command(['draft', ...args], token);
  async function govern<T>(name: string, payload: object, token = 'local1', key: string = randomUUID()) {
    const spec = CLI_COMMANDS[name]!;
    return await new VictHttpClient({ endpoint, token }).request(spec.method, spec.path, {
      payload: { ...payload }, idempotencyKey: key,
    }) as T;
  }
  return { operator, cli, auth, mount, actors, stores, controlPlane, govern, command };
}

async function prepare(f: Awaited<ReturnType<typeof fixture>>) {
  const proposed = await f.cli(['propose', summarizeKey, '2']);
  expect(proposed).toMatchObject({ code: 0, result: { ok: true, data: {
    draftRevision: 1, fromIndex: 3, toIndex: 2,
  } } });
  const handle: string = proposed.result.data.proposalHandle;
  expect((await f.cli(['check', handle])).result).toMatchObject({ ok: true, data: proposed.result.data });
  return handle;
}
it('changes the real compiled declaration only in the draft, through authenticated typed commands', async () => {
  const f = await fixture();
  const before = await f.operator.inspect();
  const handle = await prepare(f);
  const other = await f.cli(['apply', handle], 'local2');
  expect(other).toMatchObject({ code: 2, result: { ok: false, error: 'VICT_DRAFT_NOT_FOUND' } });
  const applied = await f.cli(['apply', handle]);
  expect(applied).toMatchObject({ code: 0, result: { ok: true, data: {
    status: 'applied', draftRevision: 2, editDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
  } } });
  expect(await f.cli(['apply', handle])).toEqual(applied);
  const draft = f.operator.readAppliedDraft(handle);
  expect(draft?.candidate.definition.screens[0]?.layout?.[1]?.surfaces.map((s) => s.id).slice(2, 4))
    .toEqual(['sa.summarize', 'sa.clear']);
  expect(f.operator.serve()?.applicationVersion).not.toBe(draft?.candidate.plan.applicationVersion);
  const after = await f.operator.inspect();
  expect(before.ok && after.ok && before.artifact.structureDigest === after.artifact.structureDigest).toBe(true);
});

it('refuses detached-only, different app, unmapped and opaque targets without disclosing private draft identifiers', async () => {
  const f = await fixture({ install: false });
  expect((await f.cli(['propose', summarizeKey, '2'])).result).toMatchObject({ error: 'VICT_DRAFT_UNAVAILABLE' });
  f.operator.install(await f.mount(), proofApplication, 1);
  const snap = await f.operator.inspect();
  const opaque = snap.ok && snap.artifact.entities.find((entry) => entry.kind === 'host-boundary')?.key;
  expect(opaque).toBeTruthy();
  for (const target of [JSON.stringify(['wrong.app','node','s.home','sa.summarize']), 'unknown-node', opaque as string]) {
    expect((await f.cli(['propose', target, '2'])).result).toMatchObject({ error: 'VICT_DRAFT_NOT_FOUND' });
  }
  const proposal = await f.cli(['propose', summarizeKey, '2']);
  expect((await f.cli(['apply', proposal.result.data.proposalHandle])).result)
    .toMatchObject({ error: 'VICT_DRAFT_INVALID' });
});

it.each(['revision', 'occurrence'] as const)('refuses a replaced draft %s after preview', async (kind) => {
  const f = await fixture();
  const handle = await prepare(f);
  f.operator.supersede(kind);
  expect((await f.cli(['apply', handle])).result).toMatchObject({ error: 'VICT_DRAFT_STALE' });
  expect(f.operator.readAppliedDraft(handle)).toBeUndefined();
});
it('retains the original release occurrence even when an identical release is installed again', async () => {
  const f = await fixture();
  const handle = await prepare(f);
  f.operator.install(await f.mount(), proofApplication, 2);
  expect((await f.cli(['apply', handle])).result).toMatchObject({ error: 'VICT_DRAFT_STALE' });
});

it('rechecks cancellation, permission and revision at the atomic journal', async () => {
  let beforeCommit: () => Promise<void> = async () => {};
  const f = await fixture({ beforeCommit: () => beforeCommit() });
  const actor = await f.auth.resolve('local1');
  const cancel = new AbortController();
  const cancelled = await prepare(f);
  beforeCommit = async () => { cancel.abort(); };
  expect(await f.operator.port.apply(actor, cancelled, cancel.signal)).toMatchObject({
    ok: false, code: 'VICT_DRAFT_CANCELLED',
  });
  expect(f.operator.readAppliedDraft(cancelled)).toBeUndefined();

  const denied = await prepare(f);
  beforeCommit = async () => { f.actors.delete(actor.actorId); };
  expect((await f.cli(['apply', denied])).result).toMatchObject({ error: 'VICT_DRAFT_DENIED' });
  expect(f.operator.readAppliedDraft(denied)).toBeUndefined();

  f.actors.add(actor.actorId);
  const stale = await prepare(f);
  beforeCommit = async () => { f.operator.supersede('revision'); };
  expect((await f.cli(['apply', stale])).result).toMatchObject({ error: 'VICT_DRAFT_STALE' });
  expect(f.operator.readAppliedDraft(stale)).toBeUndefined();
});

it('CF03 Operator: serves a candidate only after exact tested evidence and preserves real records on denials', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cf03-operator-'));
  const open = (name: string) => createSqliteApplicationData({
    path: join(dir, name + '.sqlite'), resources: [noteResource],
    contracts: [noteInputContract, noteDeleteInputContract],
  });
  const activeData = open('serving');
  const previewData = open('isolated-preview');
  close.push(async () => {
    activeData.close(); previewData.close();
    await rm(dir, { recursive: true, force: true });
  });
  const activeExecution = createProofServer(undefined, { dataAdapter: activeData });
  const originalRecord = { id: 'operator-live-record', title: 'Keep this note' };
  expect(await activeExecution.dispatch('act.create', originalRecord)).toMatchObject({ ok: true });
  const durableBaseline = await activeExecution.listNotes();
  expect(durableBaseline).toContainEqual(originalRecord);
  const preserveData = async () => expect(await activeExecution.listNotes()).toEqual(durableBaseline);
  const appId = proofApplication.id;
  type Mounted = Awaited<ReturnType<ReturnType<typeof createProofServer>['prepareMount']>>;
  let candidate: { mount: Mounted; release: string; position: number; preview: ReturnType<typeof createProofServer> } | undefined;
  let renderedCandidate: { applicationVersion: string; surfaceIds: readonly string[] } | undefined;
  const f = await fixture({
    install: false,
    proofServer: activeExecution,
    simulator: {
      simulatorId: 'cf02.proof.real-ssr',
      async simulate({ record, operationIdentities }) {
        const op = record.operations[0];
        const material = candidate;
        const exact =
          material && record.operations.length === 1 &&
          op?.kind === 'select-release' && op.applicationId === appId &&
          op.releaseVersion === material.release &&
          renderedCandidate?.applicationVersion === material.mount.plan.applicationVersion &&
          renderedCandidate.surfaceIds.indexOf('sa.summarize') === material.position;
        let valid = false;
        if (exact && material) {
          const before = await material.preview.runCount();
          const result = await material.preview.dispatch('act.summarize', { id: 'operator-preview', title: 'candidate' });
          const runs = await material.preview.runtime.listRuns();
          const run = runs.at(-1);
          valid = result.ok && (result.value as { summary?: string })?.summary === 'candidate (9 chars)' &&
            runs.length === before + 1 &&
            run?.activationVersion === material.mount.bindings.selectedActivationVersion &&
            material === candidate;
        }
        const status = valid ? 'applied' : 'blocked';
        return {
          outcome: valid ? 'passed' : 'blocked',
          operations: operationIdentities.map((operationDigest, operationIndex) => ({
            operationIndex, operationDigest, outcome: status,
            ...(valid ? {} : { code: 'VICT_CONTROL_OPERATION_INVALID' }),
          })),
        };
      },
    },
  });

  async function publish(mount: Mounted) {
    const compiled = compileApplicationRelease(mount.releaseManifest, mount.plan, mount.bindings);
    if (!compiled.ok) throw Error('INVALID_BOUND_CANDIDATE');
    const release = compiled.release.releaseVersion;
    const { renderer, componentRegistry, dataAdapter, selectedActivationVersion } = mount.bindings;
    await f.govern('release publish', {
      releaseVersion: release, applicationId: appId, applicationVersion: mount.plan.applicationVersion,
      rendererIdentity: renderer.id + '@' + renderer.revision,
      componentRegistryIdentity: componentRegistry.registryId + '@' + componentRegistry.revision,
      dataAdapterIdentity: dataAdapter.id + '@' + dataAdapter.revision,
      activationBinding: selectedActivationVersion,
    }, 'installer');
    return release;
  }

  const initial = await f.mount();
  const originalVersion = await publish(initial);
  const installer = await f.auth.resolve('installer');
  const original = await f.controlPlane.selectRelease(installer, { applicationId: appId, releaseVersion: originalVersion });
  f.operator.install(initial, proofApplication, original.selectionRevision);
  const activeHost = await startOperatorServing(f.operator.serve);
  close.push(activeHost.close);
  const originalPage = await activeHost.read();
  const handles = await prepare(f);
  await expect(f.cli(['apply', handles], 'local2')).resolves.toMatchObject({
    result: { error: 'VICT_DRAFT_NOT_FOUND' },
  });
  expect(await activeHost.read()).toEqual(originalPage);
  await preserveData();
  const draftApply = await f.cli(['apply', handles]);
  expect(draftApply).toMatchObject({ code: 0, result: { ok: true, data: { draftRevision: 2 } } });
  const resolved = f.operator.readAppliedDraft(handles);
  if (!resolved) throw Error('DRAFT_RECEIPT_REQUIRED');
  const servingCandidate = createProofServer(resolved.candidate.plan, { dataAdapter: activeData });
  const candidatePreview = createProofServer(resolved.candidate.plan, { dataAdapter: previewData });
  const mounted = await servingCandidate.prepareMount('candidate-' + randomUUID());
  const previewMount = await candidatePreview.prepareMount('preview-' + randomUUID());
  const nextVersion = await publish(mounted);
  expect(nextVersion).not.toBe(originalVersion);
  expect(previewMount.bindings.selectedActivationVersion).toBe(mounted.bindings.selectedActivationVersion);
  expect(compileApplicationRelease(previewMount.releaseManifest, previewMount.plan, previewMount.bindings))
    .toMatchObject({ ok: true, release: { releaseVersion: nextVersion } });
  expect(await candidatePreview.dispatch('act.create', { id:'private-preview', title:'Not a serving record' }))
    .toMatchObject({ ok: true });
  await preserveData();
  candidate = { mount: mounted, release: nextVersion, position: resolved.candidate.toIndex, preview: candidatePreview };
  const previewHost = await startOperatorServing(() => candidate!.mount.plan);
  try {
    renderedCandidate = await previewHost.read();
  } finally {
    await previewHost.close();
  }
  expect(renderedCandidate.surfaceIds.indexOf('sa.summarize'))
    .toBeLessThan(renderedCandidate.surfaceIds.indexOf('sa.clear'));
  expect(await activeHost.read()).toEqual(originalPage);

  async function propose(id: string, target = nextVersion) {
    return f.govern('changeset propose', {
      changesetId: id, base: {
        kind: 'release', subjectId: appId, expectedVersion: resolved!.base.releaseVersion,
        expectedSelectionRevision: resolved!.base.selectionRevision,
      },
      operations: [{ kind: 'select-release', applicationId: appId, releaseVersion: target }],
      rationale: 'Test reviewed reorder',
      riskClass: 'medium', requiredApproverCount: 1, expiresAt: Date.now() + 300_000,
    });
  }
  async function check(changesetId: string, kind: 'validation' | 'simulation') {
    const { run } = await f.govern<{ run: { runId: string; outcome: string } }>('changeset check', { changesetId, kind });
    if (run.outcome === 'passed') await f.govern('changeset evidence', { changesetId, kind, runId: run.runId });
    return run;
  }
  async function decide(changesetId: string, decision: string, token = 'reviewer') {
    return f.govern('changeset decide', { changesetId, decision }, token);
  }
  async function commit(changesetId: string, key?: string) {
    return f.govern('changeset commit', { changesetId }, 'installer', key);
  }

  await propose('wrong-release', originalVersion);
  expect((await check('wrong-release', 'simulation')).outcome).toBe('blocked');
  await propose('declined');
  expect((await check('declined', 'validation')).outcome).toBe('passed');
  expect((await check('declined', 'simulation')).outcome).toBe('passed');
  await decide('declined', 'declined');
  await expect(commit('declined')).rejects.toMatchObject({ code: 'VICT_CONTROL_CHANGESET_NOT_APPROVED' });
  await preserveData();
  expect(await activeHost.read()).toEqual(originalPage);

  await propose('approved');
  const validation = await check('approved', 'validation');
  const simulation = await check('approved', 'simulation');
  expect(validation.outcome).toBe('passed');
  expect(simulation.outcome).toBe('passed');
  await expect(decide('approved', 'approved', 'local1')).rejects.toMatchObject({ code: 'VICT_ACTOR_SCOPE_DENIED' });
  await expect(commit('approved')).rejects.toMatchObject({ code: 'VICT_CONTROL_CHANGESET_NOT_APPROVED' });
  await preserveData();
  await decide('approved', 'approved');
  await propose('stale-after-aba');
  await expect(f.govern('changeset evidence', {
    changesetId: 'stale-after-aba', kind: 'simulation', runId: simulation.runId,
  })).rejects.toMatchObject({ code: expect.stringMatching(/^VICT_CONTROL_EVIDENCE_/) });
  expect((await check('stale-after-aba', 'validation')).outcome).toBe('passed');
  expect((await check('stale-after-aba', 'simulation')).outcome).toBe('passed');
  await decide('stale-after-aba', 'approved');
  expect(await activeHost.read()).toEqual(originalPage);
  const successfulKey = randomUUID();
  expect(await commit('approved', successfulKey)).toMatchObject({ result: { record: { status: 'committed' } } });
  expect(await commit('approved', successfulKey)).toMatchObject({ changeset: { status: 'committed' } });

  // The private installer does not accept a caller-provided release version.
  // It adopts only the selected receipt from this exact approved operation.
  const committed = await f.stores.control.getChangeSet('approved');
  if (committed?.status !== 'committed' || committed.operations.length !== 1 ||
      committed.validation?.runId !== validation.runId || committed.simulation?.runId !== simulation.runId) {
    throw Error('NO_COMMITTED_PROOF');
  }
  const operationDigest = changeSetOperationIdentity({
    changesetId: committed.changesetId, contentHash: committed.contentHash,
    operationIndex: 0, operation: committed.operations[0]!,
  });
  const receipts = await f.stores.control.listOperationReceipts(committed.changesetId);
  expect(receipts).toEqual([expect.objectContaining({ state: 'applied', operationDigest })]);
  const selected = await f.stores.control.listReleaseSelections(appId);
  expect(selected).toHaveLength(2);
  const head = selected.at(-1);
  if (head?.operationId !== operationDigest || head.releaseVersion !== nextVersion ||
      head.selectionRevision !== original.selectionRevision + 1) throw Error('WRONG_SELECTED_RELEASE');
  f.operator.install(mounted, resolved.candidate.definition, head.selectionRevision);
  expect(await activeHost.read()).toEqual(renderedCandidate);
  await preserveData();
  expect(await f.command(['release', 'selected', '--applicationId', appId], 'installer')).toMatchObject({
    code: 0, result: { ok: true, data: { release: { releaseVersion: nextVersion } } },
  });
  const installed = await f.operator.inspect();
  if (!installed.ok) throw Error(installed.code);
  expect(installed.artifact.snapshot.releaseVersion).toBe(nextVersion);
  expect(installed.artifact.snapshot.appVersion).toBe(renderedCandidate.applicationVersion);
  const artifact = JSON.stringify(installed.artifact);
  expect(readDescriptionBriefing(artifact).source.releaseVersion).toBe(nextVersion);
  const trace = readDescriptionTrace(artifact, summarizeKey, { direction: 'upstream' });
  expect(trace.edges).toContainEqual(expect.objectContaining({
    kind: 'contains', to: summarizeKey, order: resolved.candidate.toIndex,
  }));

  // Actual isolated A → B → A. The restore is fixture administrator setup,
  // not an effect available to the draft operator/proposing agent.
  const restored = await f.controlPlane.rollbackRelease(installer, {
    applicationId: appId, targetReleaseVersion: originalVersion,
  });
  f.operator.install(initial, proofApplication, restored.selectionRevision);
  expect(await activeHost.read()).toEqual(originalPage);
  await expect(commit('stale-after-aba')).rejects.toMatchObject({ code: 'VICT_CONTROL_BASE_STALE' });
  expect(await activeHost.read()).toEqual(originalPage);
  expect(await f.stores.control.listReleaseSelections(appId)).toHaveLength(3);
  await preserveData();
  activeData.close();
  const reopened = open('serving');
  try {
    const recovered = createProofServer(undefined, { dataAdapter: reopened });
    expect(await recovered.listNotes()).toEqual(durableBaseline);
  } finally {
    reopened.close();
  }
  if (process.env.CF03_OPERATOR_EVIDENCE_FILE) {
    await writeFile(process.env.CF03_OPERATOR_EVIDENCE_FILE, JSON.stringify({
      gate: 'CF03-05 Operator',
      scope: 'local synthetic application proof',
      draft: { revision: draftApply.result.data.draftRevision, applicationVersion: resolved.candidate.plan.applicationVersion },
      tested: { validationRunId: validation.runId, simulationRunId: simulation.runId, activationVersion: mounted.bindings.selectedActivationVersion },
      committed: { contentHash: committed.contentHash, operationDigest, releaseVersion: nextVersion, selectionRevision: head.selectionRevision },
      installed: { appVersion: installed.artifact.snapshot.appVersion, releaseVersion: installed.artifact.snapshot.releaseVersion, structureDigest: installed.artifact.structureDigest },
      negative: { otherActorDraftApply: 'VICT_DRAFT_NOT_FOUND', selfApproval: 'VICT_ACTOR_SCOPE_DENIED', unapprovedCommit: 'VICT_CONTROL_CHANGESET_NOT_APPROVED', staleAfterRollback: 'VICT_CONTROL_BASE_STALE' },
      persistentRecords: { retainedCount: durableBaseline.length, previewWritesIsolated: true, reopenedIntact: true },
    }, null, 2) + '\n');
  }
}, 120_000);
