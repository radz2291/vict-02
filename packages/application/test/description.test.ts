import type { UiDocument } from '@victframework/ui';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  APPLICATION_RELEASE_SCHEMA,
  APPLICATION_DEFINITION_SCHEMA_V3,
  neutralJsonContract,
} from '@victframework/sdk';
import {
  compileApplication,
  compileApplicationRelease,
  createInstallationDescriptionCapture,
  createLocalDescriptionSlot,
  projectApplicationDescription,
  parseApplicationDescription,
  readDescriptionJourney,
  compareApplicationDescriptions,
  type ApplicationPlan,
  type LocalInstallationAuthorities,
} from '@victframework/application';
import {
  createInMemoryStores,
  createRuntime,
  readDescriptionActivation,
  readDescriptionDefault,
} from '@victframework/runtime';
import {
  compileProofPlan,
  proofApplication,
  proofBindings,
  noteResource,
} from '../../../examples/application-proof/src/lib/application/definition.js';

const marker = 'SYNTHETIC_PRIVATE_DESCRIPTION_MARKER';
const context = {
  renderer: { id: 'fixture-renderer', revision: '1' },
  dataAdapter: { id: 'fixture-data', revision: '1' },
};
function revised() {
  const source = structuredClone(proofApplication);
  const result = compileApplication({
    application: {
      ...source,
      revision: '2',
      routes: [...source.routes, { id: 'archive', path: '/archive', screenId: 's.home' }],
    },
    resources: [noteResource],
    ...proofBindings,
    contracts: proofBindings.contracts,
  });
  if (!result.ok) throw Error(result.issues.map((issue) => issue.code).join(','));
  return result.plan;
}
async function fixture() {
  const catalog = createInMemoryStores();
  const runtime = createRuntime({ stores: catalog });
  let calls = 0;
  runtime.registerCapability({
    id: 'test.describe',
    revision: '1',
    effect: 'pure',
    input: neutralJsonContract,
    output: neutralJsonContract,
    invoke: () => {
      calls++;
      throw Error(marker);
    },
  });
  const activated = await runtime.activate({
    id: 'test.graph',
    entry: 'start',
    nodes: [
      { id: 'start', capability: 'test.describe' },
      { id: 'finish', capability: 'test.describe' },
    ],
    edges: [{ from: 'start', to: 'finish', kind: 'success' }],
  });
  if (!activated.ok) throw Error('fixture activation did not compile');
  let generation = 0;
  const bind = (plan: ApplicationPlan) => {
    const result = compileApplicationRelease(
      {
        schema: APPLICATION_RELEASE_SCHEMA,
        applicationId: plan.applicationId,
        applicationRevision: plan.applicationRevision,
        applicationVersion: plan.applicationVersion,
        ...context,
        victCompatibility: '^0.1.0',
        activation: { kind: 'policy', selection: 'latest' },
      },
      plan,
      context,
    );
    if (!result.ok) throw Error(result.issues.map((issue) => issue.code).join(','));
    return { plan, release: result.release, context };
  };
  let active = bind(compileProofPlan());
  const install = (next: ReturnType<typeof bind>) => {
    active = next;
    generation++;
  };
  const authority: LocalInstallationAuthorities = {
    graphIds: ['test.graph'],
    readDeployment: async () => ({
      deploymentRef: 'test-install-' + generation,
      alias: 'local-fixture',
      generation: String(generation),
      appId: active.plan.applicationId,
      appVersion: active.plan.applicationVersion,
      releaseVersion: active.release.releaseVersion,
      structureDigest: projectApplicationDescription(active.plan).structureDigest,
      storeScope: marker,
    }),
    readBinding: async () => active,
    readSelection: async (graph) => readDescriptionDefault(catalog.catalog, graph),
    readActivationIdentity: async (version) => {
      const structure = await readDescriptionActivation(catalog.catalog, version);
      return structure
        ? { graphId: structure.graphId, activationVersion: structure.activationVersion, structure }
        : undefined;
    },
  };
  return {
    authority,
    bind,
    install,
    active: () => active,
    calls: () => calls,
    activated: activated.activationVersion,
  };
}
const project = projectApplicationDescription;
describe('CF02 Stage 1', () => {
  it('exports immutable canonical facts, without reading presentation text or parsing contracts', () => {
    const original = revised();
    const actions = Object.fromEntries(Object.entries(original.actions).reverse());
    const resources = Object.fromEntries(Object.entries(original.resources).reverse());
    const x = project(original);
    const forbidden = {
      ...original,
      payload: marker,
      config: { impossible: marker },
      contractParsers: {
        parse() {
          throw Error(marker);
        },
      },
    };
    expect(project(forbidden)).toEqual(x);
    expect(project({ ...original, actions, resources })).toEqual(x);
    expect(Object.isFrozen(x.entities)).toBe(true);
    expect(x.snapshot).toMatchObject({ origin: 'built', freshness: 'unknown', selections: [] });
    expect(JSON.stringify(x)).not.toMatch(
      /Stage 04 Proof|VICT Application Proof|SYNTHETIC_PRIVATE_DESCRIPTION_MARKER/,
    );
    expect(x.coverage).toHaveLength(10);
    expect(x.coverage.find((value) => value.area === 'host-boundaries')?.status).toBe('opaque');
    expect(
      x.entities.every((entity) => entity.evidence.every((source) => source.level === 'compiled')),
    ).toBe(true);
  });
  it('shows installed A while B remains draft, reflects installed B, and ignores a same-structure redeploy for digest', async () => {
    const f = await fixture();
    const capture = createInstallationDescriptionCapture(f.authority);
    const id = f.active().plan.applicationId;
    const a = await capture(id);
    expect(a.ok).toBe(true);
    const draft = f.bind(revised());
    const aAgain = await capture(id);
    expect(aAgain.ok).toBe(true);
    if (!a.ok || !aAgain.ok) throw Error('unavailable');
    expect(aAgain.artifact.structureDigest).toBe(a.artifact.structureDigest);
    expect(aAgain.artifact.entities.some((item) => item.localId === 'archive')).toBe(false);
    f.install(draft);
    const b = await capture(id);
    if (!b.ok) throw Error(b.code);
    expect(b.artifact.entities.find((item) => item.localId === 's.home')?.key).toBe(
      a.artifact.entities.find((item) => item.localId === 's.home')?.key,
    );
    expect(
      b.artifact.entities.some((item) => item.kind === 'route' && item.localId === 'archive'),
    ).toBe(true);
    expect(
      b.artifact.entities.some((item) => item.kind === 'workflow' && item.localId === 'test.graph'),
    ).toBe(true);
    expect(
      b.artifact.relations.some(
        (item) => item.kind === 'follows' && item.outcome?.kind === 'success',
      ),
    ).toBe(true);
    expect(b.artifact.structureDigest).not.toBe(a.artifact.structureDigest);
    const encoded = JSON.stringify(b.artifact);
    expect(encoded).not.toContain(marker);
    expect(b.artifact.snapshot.selections[0]).toMatchObject({
      state: 'selected',
      activationVersion: f.activated,
    });
    expect(f.calls()).toBe(0);
    f.install(draft);
    const redeploy = await capture(id);
    if (!redeploy.ok) throw Error(redeploy.code);
    const parsed = parseApplicationDescription(JSON.stringify(redeploy.artifact));
    expect(parsed.structureDigest).toBe(b.artifact.structureDigest);
    expect(parsed.snapshot.freshness).toBe('unknown');
    expect(parsed.snapshot.observedAt).toBe(redeploy.artifact.snapshot.observedAt);
    const start = parsed.entities.find((x) => x.kind === 'route' && x.localId === 'home')!;
    const journey = readDescriptionJourney(parsed, start.key);
    expect(journey.nodes.some((node) => node.kind === 'screen')).toBe(true);
    expect(compareApplicationDescriptions(a.artifact, b.artifact).entities.added).toContain(
      b.artifact.entities.find((node) => node.kind === 'route' && node.localId === 'archive')!.key,
    );
    expect(compareApplicationDescriptions(b.artifact, parsed).entities).toEqual({
      added: [],
      removed: [],
      changed: [],
    });
    expect(compareApplicationDescriptions(b.artifact, parsed).provenanceChanged).toBe(true);
    expect(() =>
      parseApplicationDescription(JSON.stringify({ ...parsed, privatePayload: marker })),
    ).toThrow('INVALID_EVIDENCE');
    const target = process.env.CF02_STAGE1_TEST_OUTPUT;
    if (target)
      for (const [filename, artifact] of [
        ['fixture-installed-a.json', a.artifact],
        ['fixture-installed-b.json', b.artifact],
        ['fixture-redeployed-b.json', parsed],
      ] as const) {
        writeFileSync(join(target, filename), JSON.stringify(artifact, null, 2) + '\n');
      }
    expect(redeploy.artifact.snapshot.deploymentRef).not.toBe(b.artifact.snapshot.deploymentRef);
  });
  it('does not claim installation on mixed bindings, unavailable receipts, old releases or ABA', async () => {
    const f = await fixture();
    const id = f.active().plan.applicationId;
    const old = f.active();
    const newVersion = f.bind(revised());
    f.install(newVersion);
    expect(
      await createInstallationDescriptionCapture({ ...f.authority, readBinding: async () => old })(
        id,
      ),
    ).toEqual({ ok: false, code: 'SOURCE_CONFLICT' });
    expect(
      await createInstallationDescriptionCapture({
        ...f.authority,
        readDeployment: async () => undefined,
      })(id),
    ).toEqual({ ok: false, code: 'SOURCE_UNAVAILABLE' });
    expect(
      await createInstallationDescriptionCapture({
        ...f.authority,
        readBinding: async () => {
          f.install(old);
          f.install(newVersion);
          return newVersion;
        },
      })(id),
    ).toEqual({ ok: false, code: 'CAPTURE_CHANGED' });
    let reads = 0;
    expect(
      await createInstallationDescriptionCapture({
        ...f.authority,
        readSelection: async () => ({
          state: 'selected',
          activationVersion: f.activated,
          revision: String(++reads),
        }),
      })(id),
    ).toEqual({ ok: false, code: 'CAPTURE_CHANGED' });
    expect(
      await createInstallationDescriptionCapture({
        ...f.authority,
        readActivationIdentity: async () => undefined,
      })(id),
    ).toEqual({ ok: false, code: 'SOURCE_CONFLICT' });
  });
  it('treats default selection without a receipt as unknown and sanitizes failed reads', async () => {
    const f = await fixture();
    const id = f.active().plan.applicationId;
    const observation = await createInstallationDescriptionCapture({
      ...f.authority,
      readSelection: async () => ({ state: 'unknown' }),
    })(id);
    if (!observation.ok) throw Error(observation.code);
    expect(observation.artifact.snapshot.selections).toEqual([
      { graphKey: expect.any(String), state: 'unknown', scope: 'release-default' },
    ]);
    expect(observation.artifact.entities.some((item) => item.kind === 'workflow')).toBe(false);
    expect(
      await createInstallationDescriptionCapture({
        ...f.authority,
        readBinding: async () => {
          throw Error(marker);
        },
      })(id),
    ).toEqual({ ok: false, code: 'INVALID_EVIDENCE' });
    expect(
      await createInstallationDescriptionCapture(
        { ...f.authority, readBinding: () => new Promise(() => {}) },
        10,
      )(id),
    ).toEqual({ ok: false, code: 'SOURCE_UNAVAILABLE' });
  });

  it('keeps named parallel workflow outcomes and stable IDs across activation revisions', () => {
    const plan = compileProofPlan();
    const flow = {
      graphId: 'synthetic.flow',
      activationVersion: 'activation-1',
      graphVersion: 'graph-1',
      entry: 'a',
      nodes: [{ id: 'a', capability: 'sample.capability' }, { id: 'b' }],
      bindings: [{ id: 'sample.capability', revision: '1' }],
      edges: [
        { from: 'a', to: 'b', outcome: { kind: 'branch', key: 'first' } },
        { from: 'a', to: 'b', outcome: { kind: 'branch', key: 'second' } },
      ],
    } as const;
    const a = project(plan, [flow]);
    const b = project(plan, [
      {
        ...flow,
        activationVersion: 'activation-2',
        bindings: [{ id: 'sample.capability', revision: '2' }],
      },
    ]);
    const keys = (artifact: typeof a) =>
      artifact.relations.filter((edge) => edge.kind === 'follows').map((edge) => edge.key);
    expect(new Set(keys(a)).size).toBe(2);
    expect(keys(b)).toEqual(keys(a));
    expect(b.entities.find((node) => node.localId === 'sample.capability')?.key).toBe(
      a.entities.find((node) => node.localId === 'sample.capability')?.key,
    );
    expect(a.entities.find((node) => node.kind === 'step' && node.localId === 'a')?.key).not.toBe(
      project(plan, [{ ...flow, graphId: 'other.flow' }]).entities.find(
        (node) => node.kind === 'step' && node.localId === 'a',
      )?.key,
    );
  });

  it('separates default-selection changes from feature changes and suppresses backend diagnostics', async () => {
    const f = await fixture();
    const id = f.active().plan.applicationId;
    const capture = (version: string, revision: string) =>
      createInstallationDescriptionCapture({
        ...f.authority,
        readSelection: async () => ({ state: 'selected', activationVersion: version, revision }),
        readActivationIdentity: async () => ({ graphId: 'test.graph', activationVersion: version }),
      })(id);
    const a = await capture('activation-a', '1');
    const b = await capture('activation-b', '2');
    const repeated = await capture('activation-a', '3');
    if (!a.ok || !b.ok || !repeated.ok) throw Error('fixture capture unavailable');
    const delta = compareApplicationDescriptions(a.artifact, b.artifact);
    expect(delta.entities).toEqual({ added: [], removed: [], changed: [] });
    expect(delta.selections).toEqual([
      expect.objectContaining({
        before: expect.objectContaining({ activationVersion: 'activation-a' }),
        after: expect.objectContaining({ activationVersion: 'activation-b' }),
      }),
    ]);
    expect(
      compareApplicationDescriptions(a.artifact, repeated.artifact).selections[0]?.after,
    ).toMatchObject({ activationVersion: 'activation-a', selectionRevision: '3' });
    await expect(
      readDescriptionDefault(
        {
          getSelection: async () => {
            throw Error('PRIVATE_BACKEND_MARKER');
          },
        },
        'test.graph',
      ),
    ).rejects.toMatchObject({ message: 'INVALID_EVIDENCE' });
    await expect(
      readDescriptionActivation(
        {
          get: async () => ({
            activationVersion: 'activation-a',
            graphId: 'test.graph',
            graphVersion: 'graph-version',
            capabilitySetVersion: 'caps',
            manifestSchema: 'schema',
            createdAt: 0,
            canonicalManifest: 'PRIVATE_MALFORMED_MANIFEST_MARKER',
          }),
        },
        'activation-a',
      ),
    ).rejects.toMatchObject({ message: 'INVALID_EVIDENCE' });
  });
  it('preserves explicit effects, resource field rules, and layout or branch priority while hiding authored literals', () => {
    const notes = (read: boolean) => {
      const copy = structuredClone(proofApplication);
      const first = copy.screens[0]!;
      const resource = {
        ...noteResource,
        fields: noteResource.fields.map((field) =>
          field.name === 'title' ? { ...field, required: !read } : field,
        ),
        mutations: noteResource.mutations?.map((op) =>
          op.op === 'create'
            ? { ...op, effect: read ? ('read' as const) : ('write' as const) }
            : op,
        ),
      };
      const compiled = compileApplication({
        application: {
          ...copy,
          screens: [
            { ...first, layout: read ? [...first.layout].reverse() : first.layout },
            ...copy.screens.slice(1),
          ],
        },
        ...proofBindings,
        resources: [resource],
      });
      if (!compiled.ok) throw Error(compiled.issues.map((issue) => issue.code).join(','));
      return project(compiled.plan);
    };
    const writable = notes(false),
      readable = notes(true);
    const create = readable.entities.find((node) => node.localId === 'act.create')!;
    expect(
      readable.relations.some((edge) => edge.from === create.key && edge.kind === 'reads'),
    ).toBe(true);
    expect(
      readable.relations.some((edge) => edge.from === create.key && edge.kind === 'writes'),
    ).toBe(false);
    const changed = compareApplicationDescriptions(writable, readable);
    expect(changed.entities.changed).toContain(
      readable.entities.find((node) => node.kind === 'field' && node.localId === 'title')!.key,
    );
    expect(
      changed.relations.changed.some((key) =>
        readable.relations.some((edge) => edge.key === key && edge.order !== undefined),
      ),
    ).toBe(true);

    const conditional = (reverse: boolean) => {
      const branches = [
        { when: 'first', children: ['text.first'] },
        { when: 'second', children: ['text.second'] },
      ];
      const literal = { type: 'literal', value: true } as const;
      const document: UiDocument = {
        schema: 'vict.ui-document@1',
        id: 'test.document',
        revision: '1',
        root: 'branch.root',
        nodes: {
          'branch.root': {
            id: 'branch.root',
            kind: 'conditional',
            branches: reverse ? branches.reverse() : branches,
          },
          'text.first': {
            id: 'text.first',
            kind: 'text',
            content: { type: 'literal', value: 'PRIVATE_REAL_UI_TEXT' },
          },
          'text.second': {
            id: 'text.second',
            kind: 'text',
            content: { type: 'literal', value: 'OTHER_PRIVATE_TEXT' },
          },
        },
        componentDefinitions: {},
        styleSources: {},
        tokens: {},
        assets: {},
        localState: {},
        conditions: {
          first: { kind: 'localState', id: 'first', when: literal },
          second: { kind: 'localState', id: 'second', when: literal },
        },
      };
      const product = compileApplication({
        application: {
          schema: APPLICATION_DEFINITION_SCHEMA_V3,
          id: 'test.branch',
          revision: '1',
          name: 'PRIVATE_REAL_APPLICATION_NAME',
          routes: [{ id: 'home', path: '/', screenId: 'main' }],
          screens: [
            {
              id: 'main',
              title: 'PRIVATE_REAL_SCREEN_TITLE',
              uiDocument: { documentId: 'test.document', revision: '1' },
            },
          ],
          actions: [],
          views: [],
          resources: [],
        },
        resources: [],
        uiDocuments: [{ document }],
      });
      if (!product.ok)
        throw Error(
          product.issues.map((issue) => issue.code).join(',') +
            ' ' +
            ('uiIssues' in product ? JSON.stringify(product.uiIssues) : ''),
        );
      return project(product.plan);
    };
    const first = conditional(false),
      second = conditional(true);
    const branchLinks = first.relations.filter((edge) => edge.outcome?.kind === 'branch');
    expect(branchLinks).toHaveLength(2);
    const priority = compareApplicationDescriptions(first, second);
    expect(priority.relations.changed).toEqual(branchLinks.map((edge) => edge.key));
    expect(priority.entities.added).toEqual([]);
    expect(priority.entities.removed).toEqual([]);
    expect(JSON.stringify(parseApplicationDescription(JSON.stringify(first)))).not.toMatch(
      /PRIVATE_REAL|OTHER_PRIVATE/,
    );
  });

  it('owns one active local host and issues a new generation on A to B to A', async () => {
    const f = await fixture();
    const a = f.active();
    const b = f.bind(revised());
    const slot = createLocalDescriptionSlot<string>({
      appId: a.plan.applicationId,
      alias: 'local',
      graphIds: ['test.graph'],
    });
    expect(await slot.inspect()).toEqual({ ok: false, code: 'SOURCE_UNAVAILABLE' });
    const install = (
      host: string,
      bind: typeof a,
      expected: string | null,
      deploymentRef: string,
    ) => {
      return slot.publish(
        {
          host,
          deploymentRef,
          plan: bind.plan,
          releaseManifest: bind.release.manifest,
          bindings: bind.context,
          runtime: f.authority,
        },
        expected,
      );
    };
    const first = install('server-a', a, null, 'deploy-a');
    expect(slot.currentHost()).toBe('server-a');
    const firstArtifact = await slot.inspect();
    if (!firstArtifact.ok) throw Error(firstArtifact.code);
    expect(firstArtifact.artifact.snapshot.releaseVersion).toBe(a.release.releaseVersion);
    expect(() => install('draft-b', b, null, 'deploy-b')).toThrow('SOURCE_CONFLICT');
    expect(slot.currentHost()).toBe('server-a');
    const second = install('server-b', b, first.generation, 'deploy-b');
    const third = install('server-a', a, second.generation, 'deploy-a');
    expect(new Set([first.generation, second.generation, third.generation]).size).toBe(3);
    expect(slot.currentHost()).toBe('server-a');
    let switched = false;
    // Capture the publication before starting the read and reuse the exact same
    // deployment ID after ABA, so the non-reused generation must catch it.
    const pub = publishRacing();
    expect(await slot.inspect()).toEqual({ ok: false, code: 'CAPTURE_CHANGED' });
    expect(slot.currentHost()).toBe('server-a');
    function publishRacing() {
      return slot.publish(
        {
          host: 'server-a',
          deploymentRef: 'deploy-a',
          plan: a.plan,
          releaseManifest: a.release.manifest,
          bindings: a.context,
          runtime: {
            ...f.authority,
            readActivationIdentity: async (version, scope, signal) => {
              if (!switched) {
                switched = true;
                const current = install('server-b', b, pub.generation, 'deploy-b');
                install('server-a', a, current.generation, 'deploy-a');
              }
              return f.authority.readActivationIdentity(version, scope, signal);
            },
          },
        },
        third.generation,
      );
    }
  });
});
