import { expect, it } from 'vitest';
import { compileApplication } from '@victframework/application';
import { createInMemoryStores, createRuntime } from '@victframework/runtime';
import {
  APPLICATION_DEFINITION_SCHEMA,
  defineApplication,
  defineCapability,
  defineContract,
} from '@victframework/sdk';
import {
  createDeskReleaseSlot,
  prepareDeskRelease,
  type DeskReleaseSelection,
} from '../src/release.js';

const appId = 'app.review-desk';
const graphId = 'g.review-desk.approval';
const renderer = { id: 'renderer.desk', revision: '1' };
const dataAdapter = { id: 'adapter.desk', revision: '1' };

async function mount(revision: '1' | '2', workflowId = graphId) {
  const app = defineApplication({
    schema: APPLICATION_DEFINITION_SCHEMA,
    id: appId,
    name: 'Review Desk',
    revision,
    routes: [{ id: 'home', path: '/', screenId: 'screen.review-desk' }],
    screens: [
      {
        id: 'screen.review-desk',
        title: 'Review Desk',
        layout: [
          {
            name: 'main',
            surfaces: [{ role: 'text', id: 'status.title', content: 'Cuts in review' }],
          },
        ],
      },
    ],
    resources: [],
    components: [],
    views: [],
    forms: [],
    actions: [],
    compatibility: { applicationSchema: APPLICATION_DEFINITION_SCHEMA },
  });
  const compiled = compileApplication({
    application: app,
    resources: [],
    contracts: [],
    capabilities: [],
    components: [],
  });
  if (!compiled.ok) throw Error(compiled.issues.map(({ code }) => code).join(','));
  const stores = createInMemoryStores();
  const runtime = createRuntime({ stores });
  const capability = 'desk.review.' + revision;
  const contract = defineContract<string>({
    id: 'desk.test.str',
    revision: '1',
    expected: 'string',
    parse: (value) =>
      typeof value === 'string'
        ? { ok: true, value }
        : {
            ok: false,
            issues: [{ code: 'INVALID_TYPE', path: '$', message: 'Expected string.' }],
          },
  });
  runtime.registerCapability(
    defineCapability({
      id: capability,
      revision: '1',
      effect: 'pure',
      input: contract,
      output: contract,
      invoke: () => revision,
    }),
  );
  const activation = await runtime.activate({
    id: workflowId,
    entry: 'review',
    nodes: [{ id: 'review', capability }],
    edges: [],
  });
  if (!activation.ok) throw Error('fixture activation failed');
  return {
    host: Object.freeze({ revision }),
    plan: compiled.plan,
    renderer,
    dataAdapter,
    catalog: stores.catalog,
    graphId: workflowId,
    expectedActivationVersion: activation.activationVersion,
    deploymentRef: 'review-desk-' + revision,
  };
}

it('compiles native Review Desk releases but changes the mount only for the exact selected candidate', async () => {
  const a = await mount('1');
  const b = await mount('2');
  const first = await prepareDeskRelease(a);
  const next = await prepareDeskRelease(b);
  if (!first.ok) throw Error(first.code);
  if (!next.ok) throw Error(next.code);

  let selection: DeskReleaseSelection | undefined = {
    applicationId: appId,
    releaseVersion: first.candidate.release.releaseVersion,
    selectionRevision: 1,
  };
  let onRead: (() => void) | undefined;
  const slot = createDeskReleaseSlot({
    appId,
    graphIds: [graphId],
    async readSelectedRelease() {
      const snapshot = selection;
      onRead?.();
      return snapshot;
    },
  });
  const installed = await slot.install(first.candidate, null);
  if (!installed.ok) throw Error(installed.code);
  const generation = installed.receipt.generation;
  expect(slot.currentHost()).toBe(a.host);
  expect(await slot.inspect()).toMatchObject({
    ok: true,
    artifact: {
      snapshot: { releaseVersion: first.candidate.release.releaseVersion },
    },
  });
  expect(await prepareDeskRelease({ ...b, victCompatibility: '^99.0.0' })).toEqual({
    ok: false,
    code: 'RELEASE_COMPATIBILITY_UNMET',
  });
  expect(
    await prepareDeskRelease({ ...b, expectedActivationVersion: a.expectedActivationVersion }),
  ).toEqual({
    ok: false,
    code: 'DESK_ACTIVATION_NOT_SELECTED',
  });
  expect(await slot.install(next.candidate, generation)).toEqual({
    ok: false,
    code: 'DESK_SELECTED_RELEASE_MISMATCH',
  });
  expect(slot.currentHost()).toBe(a.host);

  selection = {
    applicationId: appId,
    releaseVersion: next.candidate.release.releaseVersion,
    selectionRevision: 2,
  };
  onRead = () => {
    selection = { ...selection!, selectionRevision: 4 };
    onRead = undefined;
  };
  expect(await slot.install(next.candidate, generation)).toEqual({
    ok: false,
    code: 'DESK_SELECTED_RELEASE_MISMATCH',
  });
  expect(slot.currentHost()).toBe(a.host);
  expect(await slot.install(next.candidate, 'stale-generation')).toEqual({
    ok: false,
    code: 'DESK_INSTALLATION_CONFLICT',
  });
  expect(slot.currentHost()).toBe(a.host);
  expect(await slot.install(next.candidate, generation)).toMatchObject({
    ok: true,
    receipt: { releaseVersion: next.candidate.release.releaseVersion, selectionRevision: 4 },
  });
  expect(slot.currentHost()).toBe(b.host);
});

it('separately witnesses a reminder in its exact scoped catalog without changing the primary release identity', async () => {
  const reminderGraph = 'g.review-desk.reminders';
  const approval = await mount('1');
  const reminder = await mount('1', reminderGraph);
  const additionalCatalogs = {
    [reminderGraph]: {
      catalog: reminder.catalog,
      expectedActivationVersion: reminder.expectedActivationVersion,
    },
  };
  const approvalOnly = await prepareDeskRelease(approval);
  const combined = await prepareDeskRelease({ ...approval, additionalCatalogs });
  if (!approvalOnly.ok) throw Error(approvalOnly.code);
  if (!combined.ok) throw Error(combined.code);
  expect(combined.candidate.release.releaseVersion).toBe(
    approvalOnly.candidate.release.releaseVersion,
  );
  expect(await combined.candidate.runtime.readSelection('g.unknown', '', new AbortController().signal)).toEqual({
    state: 'unknown',
  });
  const selection = {
    applicationId: appId,
    releaseVersion: combined.candidate.release.releaseVersion,
    selectionRevision: 1,
  };
  const slot = createDeskReleaseSlot({
    appId,
    graphIds: [graphId, reminderGraph],
    readSelectedRelease: async () => selection,
  });
  expect(await slot.install(combined.candidate, null)).toMatchObject({ ok: true });
  const installed = await slot.inspect();
  if (!installed.ok) throw Error(installed.code);
  expect(
    installed.artifact.snapshot.selections
      .map((entry) => entry.state === 'selected' && entry.activationVersion)
      .sort(),
  ).toEqual([approval.expectedActivationVersion, reminder.expectedActivationVersion].sort());

  const stale = await prepareDeskRelease({ ...approval, additionalCatalogs });
  if (!stale.ok) throw Error(stale.code);
  const controlReplacement = createDeskReleaseSlot({
    appId,
    graphIds: [graphId, reminderGraph],
    readSelectedRelease: async () => selection,
  });
  await reminder.catalog.select({
    graphId: reminderGraph,
    activationVersion: reminder.expectedActivationVersion,
  });
  expect(await controlReplacement.install(stale.candidate, null)).toEqual({
    ok: false,
    code: 'DESK_ACTIVATION_CHANGED',
  });
  expect(controlReplacement.currentHost()).toBe(undefined);
});
