import { describe, expect, it } from 'vitest';
import {
  APPLICATION_DEFINITION_SCHEMA_V2,
  APPLICATION_RELEASE_SCHEMA,
  RESOURCE_DEFINITION_SCHEMA,
  defineContract,
  defineResource,
  neutralJsonContract,
  type ApplicationRelease,
} from '@victframework/sdk';
import {
  createInMemoryStores,
  createRuntime,
  readDescriptionActivation,
  readDescriptionDefault,
} from '@victframework/runtime';
import {
  compileApplication,
  createInMemoryApplicationData,
  createNativeApplicationHost,
  parseApplicationDescription,
  projectApplicationDescription,
  type ApplicationRenderer,
  type NativeApplicationMount,
} from '../src/index.js';

const appId = 'cf03.binding';
const graphId = 'cf03.send-graph';
const sendAction = 'cf03.send';
const editAction = 'cf03.edit';
const labels = 'cf03.labels';
const permissionSend = 'cf03.can-send';
const permissionEdit = 'cf03.can-edit';

const note = defineContract<{ status: string }>({
  id: 'cf03.status',
  revision: '1',
  expected: 'A short status',
  parse(value) {
    if (
      value &&
      typeof value === 'object' &&
      Object.keys(value).length === 1 &&
      'status' in value &&
      typeof value.status === 'string' &&
      value.status.length < 32
    ) {
      return { ok: true, value: { status: value.status } };
    }
    return {
      ok: false,
      issues: [{ code: 'invalid_type', path: '(root)', message: 'Needs status.' }],
    };
  },
});

const resource = defineResource({
  schema: RESOURCE_DEFINITION_SCHEMA,
  id: labels,
  revision: '1',
  identity: { key: 'id' },
  fields: [
    { name: 'id', type: 'string', required: true },
    { name: 'status', type: 'string', required: true },
  ],
  mutations: [
    { op: 'create', effect: 'write' },
    { op: 'update', effect: 'write', inputContractId: note.id, permissions: [permissionEdit] },
  ],
});
const renderer: ApplicationRenderer = {
  id: 'cf03.renderer',
  revision: '1',
  supportedSurfaceRoles: [],
  render() {
    throw new Error('compiled fixture does not render');
  },
};
function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

async function fixture() {
  const stores = createInMemoryStores();
  const runtime = createRuntime({ stores, authority: { grants: [permissionSend] } });
  let sends = 0;
  runtime.registerCapability({
    id: 'cf03.save',
    revision: '1',
    effect: 'write',
    permissions: [permissionSend],
    input: note,
    output: neutralJsonContract,
    async invoke() {
      sends++;
      return 'saved';
    },
  });
  const graph = {
    id: graphId,
    entry: 'save',
    nodes: [{ id: 'save', capability: 'cf03.save' }],
    edges: [],
  };
  const activated = await runtime.activate(graph);
  if (!activated.ok) throw Error('Cannot activate fixture');
  const activationVersion = activated.activationVersion;
  const dataAdapter = createInMemoryApplicationData([resource], { contracts: [note] });
  const seeded = await dataAdapter.mutate(
    { resourceId: labels, op: 'create', input: { id: 'record', status: 'start' } },
    { effect: 'write', permissions: [] },
  );
  if (!seeded.ok) throw Error('Cannot seed fixture');
  const result = compileApplication({
    application: {
      schema: APPLICATION_DEFINITION_SCHEMA_V2,
      id: appId,
      revision: '1',
      routes: [{ id: 'home', path: '/', screenId: 'desk' }],
      screens: [{ id: 'desk', title: 'Desk', layout: [] }],
      resources: [{ resourceId: labels, revision: '1' }],
      actions: [
        {
          kind: 'capability',
          id: sendAction,
          revision: '1',
          capabilityId: 'cf03.save',
          capabilityRevision: '1',
          inputContractId: note.id,
          inputContractRevision: '1',
          outputContractId: neutralJsonContract.id,
          outputContractRevision: neutralJsonContract.revision,
        },
        {
          kind: 'mutation',
          id: editAction,
          revision: '1',
          resourceId: labels,
          resourceRevision: '1',
          op: 'update',
          inputContractId: note.id,
          inputContractRevision: '1',
        },
      ],
    },
    resources: [resource],
    contracts: [note, neutralJsonContract].map(({ id, revision }) => ({ id, revision })),
    capabilities: [{ id: 'cf03.save', revision: '1' }],
  });
  if (!result.ok) throw Error(JSON.stringify(result.issues));
  const { plan } = result;
  const releaseManifest: ApplicationRelease = {
    schema: APPLICATION_RELEASE_SCHEMA,
    applicationId: appId,
    applicationRevision: '1',
    applicationVersion: plan.applicationVersion,
    renderer: { id: renderer.id, revision: renderer.revision },
    dataAdapter: { id: dataAdapter.id, revision: dataAdapter.revision },
    victCompatibility: '^0.1.0',
    activation: { kind: 'reference', activationVersion },
  };
  let captureBlock:
    { arrived: ReturnType<typeof gate>; resume: ReturnType<typeof gate> } | undefined;
  let authorizeBlock:
    { arrived: ReturnType<typeof gate>; resume: ReturnType<typeof gate> } | undefined;
  let selectionRevisionOverride: string | undefined;
  let operatorEnabled = true;
  const mounted: NativeApplicationMount = {
    deploymentRef: 'binding-A',
    plan,
    releaseManifest,
    renderer,
    dataAdapter,
    contracts: [note, neutralJsonContract],
    workflows: [
      { actionId: sendAction, graphId, activationVersion, runtime, catalog: stores.catalog },
    ],
    runtime: {
      async readSelection(id) {
        const held = captureBlock;
        if (held) {
          captureBlock = undefined;
          held.arrived.release();
          await held.resume.wait;
        }
        const selected = await readDescriptionDefault(stores.catalog, id);
        return selected.state === 'selected' && selectionRevisionOverride !== undefined
          ? { ...selected, revision: selectionRevisionOverride }
          : selected;
      },
      async readActivationIdentity(version) {
        const structure = await readDescriptionActivation(stores.catalog, version);
        return structure && { graphId: structure.graphId, activationVersion: version, structure };
      },
    },
  };
  const host = createNativeApplicationHost<string>({
    appId,
    alias: 'binding-test',
    graphIds: [graphId],
    async authorize(session) {
      const held = authorizeBlock;
      if (held) {
        authorizeBlock = undefined;
        held.arrived.release();
        await held.resume.wait;
      }
      if (session === 'operator' && operatorEnabled)
        return { actor: 'operator', permissions: [permissionSend, permissionEdit] };
      if (session === 'viewer') return { actor: 'viewer', permissions: [] };
      return undefined;
    },
  });
  const a = await host.publish(mounted, null);
  return {
    a,
    host,
    mounted,
    activationVersion,
    runtime,
    stores,
    sends: () => sends,
    row: () =>
      dataAdapter.query(
        { resourceId: labels, op: 'get', id: 'record' },
        { effect: 'read', permissions: [] },
      ),
    holdCapture: () => (captureBlock = { arrived: gate(), resume: gate() }),
    holdAuthorize: () => (authorizeBlock = { arrived: gate(), resume: gate() }),
    revokeOperator: () => {
      operatorEnabled = false;
    },
    shiftSelection: (revision: string) => {
      selectionRevisionOverride = revision;
    },
  };
}

describe('CF03 native local binding', () => {
  it('runs both targets on one selected pointer and reports binding rather than execution in structure', async () => {
    const f = await fixture();
    expect(f.host.current()).toMatchObject(f.a);
    const before = await f.host.inspect();
    expect(before.ok).toBe(true);
    if (!before.ok) throw Error(before.code);
    const built = projectApplicationDescription(f.mounted.plan);
    expect(built.fragments.some((part) => part.sourceKind === 'host')).toBe(false);
    const doc = parseApplicationDescription(JSON.stringify(before.artifact));
    expect(doc.snapshot).toMatchObject({ origin: 'installed', releaseVersion: f.a.releaseVersion });
    const entity = (key: string) => doc.entities.find((item) => item.key === key)?.localId;
    const links = doc.relations
      .filter((edge) => edge.evidence.some((e) => e.fragmentKey === 'host:native-binding'))
      .map((edge) => [entity(edge.from), edge.kind, entity(edge.to)]);
    expect(links).toEqual(
      expect.arrayContaining([
        [sendAction, 'invokes', graphId],
        [editAction, 'writes', labels],
      ]),
    );
    expect(f.sends()).toBe(0);
    const send = await f.host.dispatch(
      { generation: f.a.generation, actionId: sendAction, input: { status: 'send' } },
      'operator',
    );
    expect(send).toMatchObject({
      ok: true,
      value: 'saved',
      receipt: {
        ...f.a,
        actionId: sendAction,
        activationVersion: f.activationVersion,
        runStatus: 'completed',
        effect: 'uncertain',
        runId: expect.any(String),
      },
    });
    const run = await f.runtime.getRun(send.receipt!.runId!);
    expect(run).toMatchObject({ activationVersion: f.activationVersion, status: 'completed' });
    const edit = await f.host.dispatch(
      {
        generation: f.a.generation,
        actionId: editAction,
        recordId: 'record',
        input: { status: 'updated' },
      },
      'operator',
    );
    expect(edit).toMatchObject({ ok: true, receipt: { ...f.a, effect: 'acknowledged' } });
    expect(await f.row()).toMatchObject({ ok: true, row: { status: 'updated' } });
    expect(f.sends()).toBe(1);
    const after = await f.host.inspect();
    if (!after.ok) throw Error(after.code);
    expect(after.artifact.structureDigest).toBe(doc.structureDigest);
    expect(JSON.stringify(after.artifact)).not.toContain(send.receipt!.runId);
  });

  it('refuses missing/wrong bindings, client grants, ungranted actors and invalid input before effects', async () => {
    const f = await fixture();
    const original = f.mounted.plan;
    const forged = Object.freeze({ ...original, actions: Object.freeze({}) });
    expect(forged.applicationVersion).toBe(original.applicationVersion);
    await expect(f.host.publish({ ...f.mounted, plan: forged }, f.a.generation)).rejects.toThrow(
      'SOURCE_CONFLICT',
    );
    await expect(f.host.publish({ ...f.mounted, workflows: [] }, f.a.generation)).rejects.toThrow(
      'SOURCE_CONFLICT',
    );
    await expect(
      f.host.publish(
        {
          ...f.mounted,
          contracts: [{ ...note, revision: '2' }],
        },
        f.a.generation,
      ),
    ).rejects.toThrow('SOURCE_CONFLICT');
    await expect(
      f.host.publish(
        {
          ...f.mounted,
          workflows: [{ ...f.mounted.workflows[0]!, activationVersion: 'wrong' }],
        },
        f.a.generation,
      ),
    ).rejects.toThrow('SOURCE_CONFLICT');
    await expect(
      f.host.publish(
        {
          ...f.mounted,
          renderer: { ...renderer, revision: 'wrong' },
        },
        f.a.generation,
      ),
    ).rejects.toThrow('SOURCE_CONFLICT');
    expect(f.host.current()).toMatchObject(f.a);
    const request = { generation: f.a.generation, actionId: sendAction, input: { status: 'send' } };
    const spoof = { ...request, permissions: [permissionSend], actor: 'operator' };
    expect(await f.host.dispatch(spoof, 'viewer')).toMatchObject({
      ok: false,
      code: 'NATIVE_INVALID_REQUEST',
    });
    expect(await f.host.dispatch(request, 'viewer')).toMatchObject({
      ok: false,
      code: 'NATIVE_DENIED',
    });
    expect(
      await f.host.dispatch(
        {
          ...request,
          actionId: editAction,
          recordId: 'record',
        },
        'viewer',
      ),
    ).toMatchObject({ ok: false, code: 'NATIVE_DENIED' });
    expect(
      await f.host.dispatch(
        {
          ...request,
          input: { status: true },
        },
        'operator',
      ),
    ).toMatchObject({ ok: false, code: 'NATIVE_CONTRACT_REJECTED' });
    expect(
      await f.host.dispatch(
        {
          ...request,
          generation: 'stale',
        },
        'operator',
      ),
    ).toMatchObject({ ok: false, code: 'NATIVE_STALE_GENERATION' });
    expect(await f.row()).toMatchObject({ ok: true, row: { status: 'start' } });
    expect(f.sends()).toBe(0);
  });

  it('re-resolves the server principal after asynchronous workflow selection before admission', async () => {
    const f = await fixture();
    const awaitingSelection = f.holdCapture();
    const pending = f.host.dispatch(
      { generation: f.a.generation, actionId: sendAction, input: { status: 'send' } },
      'operator',
    );
    await awaitingSelection.arrived.wait;
    f.revokeOperator();
    awaitingSelection.resume.release();
    expect(await pending).toMatchObject({ ok: false, code: 'NATIVE_DENIED' });
    expect(f.sends()).toBe(0);
  });

  it('refuses catalog selection drift and A to B to A during the selected capture or request', async () => {
    const f = await fixture();
    const held = f.holdCapture();
    const capture = f.host.inspect();
    await held.arrived.wait;
    const b = await f.host.publish({ ...f.mounted, deploymentRef: 'binding-B' }, f.a.generation);
    const a2 = await f.host.publish(f.mounted, b.generation);
    held.resume.release();
    expect(a2.generation).not.toBe(f.a.generation);
    expect(await capture).toEqual({ ok: false, code: 'CAPTURE_CHANGED' });
    const auth = f.holdAuthorize();
    const request = f.host.dispatch(
      { generation: a2.generation, actionId: sendAction, input: { status: 'send' } },
      'operator',
    );
    await auth.arrived.wait;
    const active = await f.host.publish(
      { ...f.mounted, deploymentRef: 'binding-C' },
      a2.generation,
    );
    auth.resume.release();
    expect(await request).toMatchObject({ ok: false, code: 'NATIVE_STALE_GENERATION' });
    f.shiftSelection('changed');
    expect(
      await f.host.dispatch(
        { generation: active.generation, actionId: sendAction, input: { status: 'send' } },
        'operator',
      ),
    ).toMatchObject({ ok: false, code: 'NATIVE_BINDING_CHANGED' });
    expect(await f.host.inspect()).toEqual({ ok: false, code: 'SOURCE_UNAVAILABLE' });
    expect(f.sends()).toBe(0);
  });
});
