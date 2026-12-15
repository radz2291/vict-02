import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentProfileRegistry } from '@victframework/runtime';
import { AGENT_PROFILE_SCHEMA, APPLICATION_RELEASE_SCHEMA } from '@victframework/sdk';
import { checked, scaffold } from '../../scaffolder/src/composite.js';
import {
  createInMemoryApplicationData,
  createNativeApplicationHost,
  prepareNativeAgentApplicationAssembly,
  projectAppInspector,
  type ApplicationRenderer,
  type NativeApplicationMount,
} from '../src/index.js';

const appId = 'example.agent-only';
const refs = [
  { id: 'example.navigator', revision: '1' },
  { id: 'example.analyst', revision: '2' },
] as const;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const registry = new AgentProfileRegistry();
  registry.installArtifacts([
    {
      kind: 'instructions',
      id: 'example.instructions',
      revision: '1',
      text: 'private prompt fixture',
    },
    {
      kind: 'memory-policy',
      id: 'example.memory',
      revision: '1',
      config: { lastMessages: 4, workingMemory: { enabled: false }, semanticRecall: false },
    },
  ]);
  const root = mkdtempSync(join(tmpdir(), 'vict-agent-assembly-'));
  roots.push(root);
  const modules = ['declarations/navigator.yaml', 'declarations/analyst.yaml'];
  const fragments = refs.map((ref, index) => [
    modules[index],
    {
      id: index === 0 ? 'navigator' : 'analyst',
      ...(index === 0
        ? {
            routes: [{ id: 'home', path: '/', screenId: 'room' }],
            screens: [{ id: 'room', title: 'Room', layout: [] }],
          }
        : {}),
      agents: [
        {
          schema: AGENT_PROFILE_SCHEMA,
          ...ref,
          instructions: { id: 'example.instructions', revision: '1' },
          modelProfile: {
            id: 'example.model',
            revision: '1',
            provider: 'offline-fixture',
            routerModel: 'offline-fixture/private-model-fixture',
          },
          generation: {},
          turnPolicy: { maxSteps: 4, maxToolCalls: 1, onLimit: 'fail-closed' },
          memoryPolicy: { id: 'example.memory', revision: '1' },
          adapter: { id: '@victframework/mastra', revision: '1', runtimePackages: {} },
        },
      ],
    },
  ]);
  scaffold(
    root,
    {
      app: {
        format: 'vict-composite@1',
        app: {
          id: appId,
          name: 'Agent Room',
          revision: '1',
          composition: {},
        },
        modules,
      },
      fragments,
    },
    {},
  );
  const { candidate, plan, sourceEvidence } = checked(root, {});
  const activations = candidate.assembly.agents.map((profile) => {
    registry.registerProfile(profile);
    return registry.activateAgentProfile({ id: profile.id, revision: profile.revision });
  });
  const renderer: ApplicationRenderer = {
    id: 'example.renderer',
    revision: '1',
    supportedSurfaceRoles: [],
    render() {
      throw new Error('Host composition fixture only');
    },
  };
  const dataAdapter = createInMemoryApplicationData([]);
  const mount = {
    deploymentRef: 'test-graph-free-agents',
    plan,
    renderer,
    dataAdapter,
    releaseManifest: {
      schema: APPLICATION_RELEASE_SCHEMA,
      applicationId: appId,
      applicationRevision: '1',
      applicationVersion: plan.applicationVersion,
      renderer: { id: renderer.id, revision: renderer.revision },
      dataAdapter: { id: dataAdapter.id, revision: dataAdapter.revision },
      victCompatibility: '^0.1.0',
      activation: { kind: 'policy', selection: 'latest' },
    },
    contracts: [],
    workflows: [],
    runtime: {
      async readSelection() {
        throw new Error('Graph-free mount must not query a workflow');
      },
      async readActivationIdentity() {
        throw new Error('Graph-free mount must not query a workflow');
      },
    },
  } satisfies NativeApplicationMount;
  const host = createNativeApplicationHost({
    appId,
    alias: 'test-agent-release',
    graphIds: [],
    authorize: () => undefined,
  });
  const input = {
    mount,
    declaredAgentProfiles: candidate.assembly.agents.map(({ id, revision }) => ({ id, revision })),
    agentActivations: activations,
    contractRefs: [],
    capabilityRefs: [],
  };
  return {
    host,
    input,
    activations,
    source: {
      state: 'saved' as const,
      evidence: sourceEvidence,
      readFile: (portable: string) => readFileSync(join(root, portable), 'utf8'),
    },
  };
}

describe('graph-free native agent assembly', () => {
  it('selects two exact activations on one native release and exposes structural App Map evidence only', async () => {
    const { host, input, activations, source } = fixture();
    const mounted = prepareNativeAgentApplicationAssembly(input);
    expect(mounted.workflows).toEqual([]);
    const first = await host.publish(mounted, null);
    const selected = host.current();
    if (selected?.assembly?.schema !== 'vict.native-agent-application-assembly@1')
      throw new Error('Missing agent assembly');
    const { assembly } = selected;
    expect(assembly.schedules).toEqual([]);
    expect(assembly.activation).toBeUndefined();
    expect(assembly.agentActivations).toEqual(
      [1, 0].map((index) => ({
        ...refs[index],
        profileVersion: activations[index]!.agentProfileVersion,
        activationVersion: activations[index]!.activationVersion,
      })),
    );
    expect(Object.isFrozen(assembly.agentActivations[0])).toBe(true);
    const observed = await host.inspect();
    if (!observed.ok) throw new Error(observed.code);
    expect(observed.artifact.snapshot.selections).toEqual([]);
    const inspector = projectAppInspector({
      descriptionJson: JSON.stringify(observed.artifact),
      source,
      installed: {
        freshness: observed.artifact.snapshot.freshness,
        observedGeneration: first.generation,
        ...first,
        appVersion: observed.artifact.snapshot.appVersion,
        structureDigest: observed.artifact.structureDigest,
        assembly,
      },
    });
    expect(inspector.layers.assembly).toEqual({
      state: 'matched',
      assemblyVersion: assembly.assemblyVersion,
    });
    expect(
      inspector.entities
        .filter(({ kind }) => kind === 'agent')
        .map(({ localId, revision }) => [localId, revision]),
    ).toEqual([
      ['example.analyst', '2'],
      ['example.navigator', '1'],
    ]);
    expect(
      inspector.entities.filter(({ kind }) => kind === 'agent').map(({ source }) => source),
    ).toMatchObject([
      { state: 'matched', span: { file: 'declarations/analyst.yaml' } },
      { state: 'matched', span: { file: 'declarations/navigator.yaml' } },
    ]);
    expect(inspector.entities.some(({ kind }) => kind === 'workflow' || kind === 'trigger')).toBe(
      false,
    );
    expect(JSON.stringify({ inspector, assembly })).not.toMatch(
      /private prompt fixture|private-model-fixture/,
    );

    const reordered = prepareNativeAgentApplicationAssembly({
      ...input,
      declaredAgentProfiles: [...refs].reverse(),
      agentActivations: [...activations].reverse(),
    });
    await host.publish(reordered, first.generation);
    expect(host.current()?.assembly?.assemblyVersion).toBe(assembly.assemblyVersion);
    const second = host.current()!;
    await host.publish({ ...reordered }, second.generation);
    expect(host.current()?.assembly).toBeUndefined();
  });

  it('refuses omitted, duplicate, mutable, foreign or revision-drifted activations', () => {
    const { input, activations } = fixture();
    const invalid = [
      { ...input, agentActivations: [activations[0]!] },
      { ...input, agentActivations: [activations[0]!, activations[0]!] },
      { ...input, agentActivations: [activations[0]!, { ...activations[1]! }] },
      { ...input, declaredAgentProfiles: [refs[0], { ...refs[1], id: 'example.foreign' }] },
      { ...input, declaredAgentProfiles: [refs[0], { ...refs[1], revision: '3' }] },
    ];
    for (const attempt of invalid)
      expect(() => prepareNativeAgentApplicationAssembly(attempt)).toThrow(
        'NATIVE_ASSEMBLY_INVALID',
      );
  });
});
