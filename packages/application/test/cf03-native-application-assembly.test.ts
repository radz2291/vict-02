import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  AGENT_PROFILE_SCHEMA,
  APPLICATION_DEFINITION_SCHEMA_V2,
  APPLICATION_RELEASE_SCHEMA,
  defineContract,
  neutralJsonContract,
  type ApplicationRelease,
} from '@victframework/sdk';
import {
  AgentProfileRegistry,
  createInMemoryStores,
  createRuntime,
  readDescriptionActivation,
  readDescriptionDefault,
} from '@victframework/runtime';
import {
  compileApplication,
  createInMemoryApplicationData,
  createNativeApplicationHost,
  createNativeScheduleRunner,
  currentNativeScheduleTick,
  prepareNativeApplicationAssembly,
  prepareNativeComposedApplicationAssembly,
  projectAppInspector,
  validateNativeScheduleDeclaration,
  type ApplicationRenderer,
  type NativeApplicationMount,
  type NativeScheduleClaimStore,
} from '../src/index.js';

const appId = 'cf03.schedule-test';
const graphId = 'cf03.schedule-graph';
const actionId = 'cf03.follow-up';
const dispatchPermission = 'cf03.can-run-follow-up';
const tickPermission = 'cf03.can-tick-follow-up';
const producer = { id: 'cf03.internal-clock', revision: '1' };
const dueA = '2026-12-06T12:00:00.000Z';
const dueB = '2026-12-06T12:01:00.000Z';

const scheduleA = validateNativeScheduleDeclaration({
  id: 'cf03.follow-up-clock',
  revision: '1',
  kind: 'utc-interval',
  actionId,
  intervalSeconds: 60,
  windowSeconds: 12,
  permission: tickPermission,
  producer,
});
const input = defineContract({
  id: 'cf03.schedule-input',
  revision: '1',
  expected: 'A selected UTC schedule occurrence',
  parse(value) {
    if (
      value !== null &&
      typeof value === 'object' &&
      Object.keys(value).length === 4 &&
      ['occurrenceKey', 'scheduledAt', 'scheduleId', 'scheduleRevision'].every(
        (key) => key in value && typeof (value as Record<string, unknown>)[key] === 'string',
      )
    ) {
      return { ok: true, value };
    }
    return {
      ok: false,
      issues: [{ code: 'invalid_type', path: '(root)', message: 'Expected occurrence.' }],
    };
  },
});
const renderer: ApplicationRenderer = {
  id: 'cf03.scheduler-renderer',
  revision: '1',
  supportedSurfaceRoles: [],
  render() {
    throw Error('scheduler fixture has no browser');
  },
};

async function fixture(collection = false) {
  const definitions = [{actionId, graphId}, ...(collection ? [{actionId: 'cf03.check', graphId: 'cf03.check-graph'}] : [])];
  const observed: string[] = [];
  const dataAdapter = createInMemoryApplicationData([], { contracts: [input] });
  const compiled = compileApplication({
    application: {
      schema: APPLICATION_DEFINITION_SCHEMA_V2,
      id: appId,
      revision: '1',
      routes: [{ id: 'home', path: '/', screenId: 'desk' }],
      screens: [{ id: 'desk', title: 'Desk', layout: [] }],
      resources: [],
      actions: definitions.map(({actionId}) => ({
          kind: 'capability' as const,
          id: actionId,
          revision: '1',
          capabilityId: 'cf03.save-follow-up',
          capabilityRevision: '1',
          inputContractId: input.id,
          inputContractRevision: '1',
          outputContractId: neutralJsonContract.id,
          outputContractRevision: neutralJsonContract.revision,
      })),
    },
    resources: [],
    contracts: [input, neutralJsonContract].map(({ id, revision }) => ({ id, revision })),
    capabilities: [{ id: 'cf03.save-follow-up', revision: '1' }],
  });
  if (!compiled.ok) throw Error(JSON.stringify(compiled.issues));
  const { plan } = compiled;
  async function mount(deploymentRef: string) {
    // Candidate preparation uses a separate graph catalog/runtime; only the
    // record data/occurrence adapter is reused across staged releases.
    const workflows = await Promise.all(definitions.map(async ({actionId, graphId}) => {
      const stores = createInMemoryStores();
      const runtime = createRuntime({ stores, authority: { grants: [dispatchPermission] } });
      runtime.registerCapability({
        id: 'cf03.save-follow-up',
        revision: '1',
        effect: 'write',
        permissions: [dispatchPermission],
        input,
        output: neutralJsonContract,
        async invoke(value) {
          observed.push(actionId);
          return value;
        },
      });
      const graph = {
        id: graphId,
        entry: 'follow-up',
        nodes: [{ id: 'follow-up', capability: 'cf03.save-follow-up' }],
        edges: [],
      };
      const activated = await runtime.activate(graph);
      if (!activated.ok) throw Error('Cannot activate fixture');
      const { activationVersion } = activated;
      return { actionId, graphId, activationVersion, runtime, catalog: stores.catalog };
    }));
    const { activationVersion } = workflows[0]!;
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
    return {
      deploymentRef,
      plan,
      releaseManifest,
      renderer,
      dataAdapter,
      contracts: [input, neutralJsonContract],
      workflows,
      runtime: {
        readSelection: (id) => {
          const flow = workflows.find(({graphId}) => graphId === id);
          return flow ? readDescriptionDefault(flow.catalog, id) : {state:'unknown'} as const;
        },
        async readActivationIdentity(version) {
          const flow = workflows.find(({activationVersion}) => activationVersion === version);
          if (!flow) return;
          const structure = await readDescriptionActivation(flow.catalog, version);
          return structure && { graphId: structure.graphId, activationVersion: version, structure };
        },
      },
    } satisfies NativeApplicationMount;
  }
  const host = createNativeApplicationHost<string>({
    appId,
    alias: 'stage03-schedule',
    graphIds: definitions.map(({graphId}) => graphId),
    authorize: (context) =>
      context === 'assistant-worker'
        ? { actor: context, permissions: [dispatchPermission] }
        : undefined,
  });
  return { host, mount, observed, invocations: () => observed.length };
}

const pins = {
  contractRefs: [input, neutralJsonContract].map(({ id, revision }) => ({ id, revision })),
  capabilityRefs: [{ id: 'cf03.save-follow-up', revision: '1' }],
};
const agent = { id: 'cf03.follow-up-advisor', revision: '1', profileVersion: 'test_profile_1' };
const tickFor = (
  generation: string,
  scheduledAt = dueA,
  scheduleRevision = scheduleA.revision,
) => ({
  generation,
  scheduleId: scheduleA.id,
  scheduleRevision,
  scheduledAt,
});
const authorized = (role: string) =>
  role === 'scheduler'
    ? { producer, permissions: [tickPermission], dispatchContext: 'assistant-worker' }
    : undefined;

function durable(path: string) {
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE IF NOT EXISTS claims (occurrence_key TEXT PRIMARY KEY NOT NULL)');
  const claimStore: NativeScheduleClaimStore = {
    async claim({ occurrenceKey }) {
      return db.prepare('INSERT OR IGNORE INTO claims VALUES(?)').run(occurrenceKey).changes === 1;
    },
  };
  return { claimStore, close: () => db.close() };
}

describe('CF03 native application assembly and occurrence admission', () => {
  it('pins checked composition on the real native selection and keeps application version meaning distinct', async () => {
    const { host, mount } = await fixture();
    const a = await mount('deployment-a');
    const aPrepared = prepareNativeApplicationAssembly({
      ...pins,
      mount: a,
      agentProfiles: [agent],
      schedules: [scheduleA],
    });
    const pubA = await host.publish(aPrepared, null);
    const selectedA = host.current()!;
    expect(selectedA.assembly).toMatchObject({
      appId,
      applicationVersion: selectedA.plan.applicationVersion,
      agentProfiles: [agent],
      schedules: [scheduleA],
      activation: { graphId, activationVersion: a.workflows[0]!.activationVersion },
    });
    expect(Object.isFrozen(selectedA.assembly)).toBe(true);
    expect(Object.isFrozen(selectedA.assembly?.schedules[0]?.producer)).toBe(true);
    expect(JSON.stringify(await host.inspect())).not.toContain('test_profile_1');
    const b = await mount('deployment-b');
    const bPrepared = prepareNativeApplicationAssembly({
      ...pins,
      mount: b,
      schedules: [{ ...scheduleA, revision: '2', windowSeconds: 20 }],
      agentProfiles: [{ ...agent, revision: '2', profileVersion: 'test_profile_2' }],
    });
    await expect(host.publish(bPrepared, null)).rejects.toThrow('SOURCE_CONFLICT');
    expect(host.current()?.generation).toBe(pubA.generation);
    const pubB = await host.publish(bPrepared, pubA.generation);
    const selectedB = host.current()!;
    expect(selectedB.plan.applicationVersion).toBe(selectedA.plan.applicationVersion);
    expect(selectedB.assembly?.assemblyVersion).not.toBe(selectedA.assembly?.assemblyVersion);
    const rolled = await host.publish(aPrepared, pubB.generation);
    expect(rolled.generation).not.toBe(pubA.generation);
    expect(host.current()?.assembly).toEqual(selectedA.assembly);
    // Stage 02's ordinary publish remains available, but a cloned object
    // cannot borrow the prepared assembly's private issuance record.
    const copy = await host.publish(
      { ...aPrepared, deploymentRef: 'ordinary-copy' },
      rolled.generation,
    );
    expect(host.current()?.generation).toBe(copy.generation);
    expect(host.current()?.assembly).toBeUndefined();
  });

  it('checks workflow delegation against the actual activated profile and exports identity only', async () => {
    const { host, mount } = await fixture();
    const registry = new AgentProfileRegistry();
    registry.installArtifacts([
      {
        kind: 'instructions',
        id: 'cf03.instructions',
        revision: '1',
        text: 'Do not expose this prompt.',
      },
      {
        kind: 'memory-policy',
        id: 'cf03.memory',
        revision: '1',
        config: { lastMessages: 4, workingMemory: { enabled: false }, semanticRecall: false },
      },
    ]);
    registry.registerProfile({
      schema: AGENT_PROFILE_SCHEMA,
      id: agent.id,
      revision: agent.revision,
      instructions: { id: 'cf03.instructions', revision: '1' },
      modelProfile: {
        id: 'cf03.model',
        revision: '1',
        routerModel: 'offline-fixture/test',
        provider: 'offline-fixture',
      },
      generation: {},
      turnPolicy: { maxSteps: 4, maxToolCalls: 1, onLimit: 'fail-closed' },
      memoryPolicy: { id: 'cf03.memory', revision: '1' },
      adapter: { id: '@victframework/mastra', revision: '1', runtimePackages: {} },
    });
    const workflowAgent = { id: agent.id, revision: agent.revision };
    const agentActivation = registry.activateAgentProfile(workflowAgent);
    const prepared = {
      ...pins,
      mount: await mount('activation-proof'),
      schedules: [scheduleA],
      agentProfiles: [{ ...workflowAgent, profileVersion: agentActivation.agentProfileVersion }],
      workflowAgent,
      agentActivation,
    };
    expect(() =>
      prepareNativeApplicationAssembly({
        ...prepared,
        workflowAgent: { ...workflowAgent, revision: '2' },
      }),
    ).toThrow('NATIVE_ASSEMBLY_INVALID');
    expect(() => prepareNativeApplicationAssembly({ ...prepared, agentProfiles: [agent] })).toThrow(
      'NATIVE_ASSEMBLY_INVALID',
    );
    const { agentActivation: ignored, ...withoutActivation } = prepared;
    expect(ignored.activationVersion).toBeTruthy();
    expect(() => prepareNativeApplicationAssembly(withoutActivation)).toThrow(
      'NATIVE_ASSEMBLY_INVALID',
    );
    await host.publish(prepareNativeApplicationAssembly(prepared), null);
    expect(host.current()?.assembly?.workflowAgent).toEqual({
      ...workflowAgent,
      profileVersion: agentActivation.agentProfileVersion,
      activationVersion: agentActivation.activationVersion,
    });
    expect(JSON.stringify(host.current()?.assembly)).not.toContain('Do not expose this prompt.');
  });

  it('authenticates the exact UTC occurrence and keeps a durable claim across reopen and rollback', async () => {
    const path = mkdtempSync(join(tmpdir(), 'vict-cf03-occurrence-'));
    let store = durable(join(path, 'claims.sqlite'));
    try {
      const { host, mount, invocations } = await fixture();
      const a = prepareNativeApplicationAssembly({
        ...pins,
        mount: await mount('mount-a'),
        schedules: [scheduleA],
        agentProfiles: [agent],
      });
      const b = prepareNativeApplicationAssembly({
        ...pins,
        mount: await mount('mount-b'),
        schedules: [{ ...scheduleA, revision: '2' }],
        agentProfiles: [agent],
      });
      const initial = await host.publish(a, null);
      let now = new Date('2026-12-06T12:00:05.000Z');
      const opts = { host, authorizeTick: authorized, now: () => now };
      let runner = createNativeScheduleRunner({ ...opts, claimStore: store.claimStore });
      const tick = tickFor(initial.generation);
      expect(await runner.tick(tick, 'viewer')).toEqual({
        ok: false,
        code: 'NATIVE_SCHEDULE_DENIED',
      });
      expect(
        await runner.tick({ ...tick, scheduledAt: '2026-12-06T12:00:00+00:00' }, 'scheduler'),
      ).toEqual({
        ok: false,
        code: 'NATIVE_SCHEDULE_INVALID',
      });
      expect(
        await runner.tick({ ...tick, scheduledAt: '2026-12-06T12:00:01.000Z' }, 'scheduler'),
      ).toEqual({
        ok: false,
        code: 'NATIVE_SCHEDULE_WINDOW',
      });
      expect(await runner.tick(tickFor(initial.generation, dueB), 'scheduler')).toEqual({
        ok: false,
        code: 'NATIVE_SCHEDULE_WINDOW',
      });
      expect(invocations()).toBe(0);
      const first = await runner.tick(tick, 'scheduler');
      expect(first).toMatchObject({
        ok: true,
        selection: { generation: initial.generation, releaseVersion: initial.releaseVersion },
        result: { ok: true, receipt: { effect: 'uncertain', runStatus: 'completed' } },
      });
      expect(invocations()).toBe(1);

      store.close();
      store = durable(join(path, 'claims.sqlite'));
      runner = createNativeScheduleRunner({ ...opts, claimStore: store.claimStore });
      const pubB = await host.publish(b, initial.generation);
      expect(await runner.tick(tick, 'scheduler')).toEqual({
        ok: false,
        code: 'NATIVE_SCHEDULE_STALE',
      });
      expect(await runner.tick(tickFor(pubB.generation, dueA, '2'), 'scheduler')).toMatchObject({
        ok: false,
        code: 'NATIVE_SCHEDULE_REPLAY',
      });
      const restored = await host.publish(a, pubB.generation);
      expect(await runner.tick(tickFor(restored.generation), 'scheduler')).toMatchObject({
        ok: false,
        code: 'NATIVE_SCHEDULE_REPLAY',
      });
      now = new Date('2026-12-06T12:01:12.000Z');
      expect(await runner.tick(tickFor(restored.generation, dueB), 'scheduler')).toEqual({
        ok: false,
        code: 'NATIVE_SCHEDULE_WINDOW',
      });
      expect(invocations()).toBe(1);
    } finally {
      store.close();
      rmSync(path, { recursive: true, force: true });
    }
  });

  it('uses the declared phase for 08:30 in Asia/Kuching and does not replay after reopening', async () => {
    const path = mkdtempSync(join(tmpdir(), 'vict-cf03-phased-occurrence-'));
    const filename = join(path, 'claims.sqlite');
    let store = durable(filename);
    try {
      const { host, mount, invocations } = await fixture();
      const phased = validateNativeScheduleDeclaration({
        ...scheduleA, intervalSeconds: 86400, phaseSeconds: 1800,
      });
      const selected = await host.publish(prepareNativeApplicationAssembly({
        ...pins, mount: await mount('mount-phased'), schedules: [phased], agentProfiles: [agent],
      }), null);
      const due = '2026-12-06T00:30:00.000Z';
      expect(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kuching', hour: '2-digit', minute: '2-digit' }).format(new Date(due))).toBe('08:30');
      let now = new Date('2026-12-06T00:00:05.000Z');
      const opts = { host, authorizeTick: authorized, now: () => now };
      let runner = createNativeScheduleRunner({ ...opts, claimStore: store.claimStore });
      expect(await runner.tick(tickFor(selected.generation, '2026-12-06T00:00:00.000Z'), 'scheduler'))
        .toEqual({ ok: false, code: 'NATIVE_SCHEDULE_WINDOW' });
      expect(invocations()).toBe(0);
      now = new Date('2026-12-06T00:30:02.000Z');
      const tick = currentNativeScheduleTick(selected.generation, phased, now)!;
      expect(tick).toEqual(tickFor(selected.generation, due));
      expect(currentNativeScheduleTick(selected.generation, phased, new Date('2026-12-06T00:31:00.000Z'))).toBeUndefined();
      const first = await runner.tick(tick, 'scheduler');
      expect(first).toMatchObject({ ok: true, result: { ok: true, receipt: { runStatus: 'completed' } } });
      store.close();
      store = durable(filename);
      runner = createNativeScheduleRunner({ ...opts, claimStore: store.claimStore });
      expect(await runner.tick(tick, 'scheduler')).toMatchObject({
        ok: false, code: 'NATIVE_SCHEDULE_REPLAY', occurrenceKey: first.occurrenceKey,
      });
      expect(invocations()).toBe(1);
    } finally {
      store.close();
      rmSync(path, { recursive: true, force: true });
    }
  });

  it('installs exact two workflow and schedule bindings with two real registry profiles and independent receipts', async () => {
    const {host, mount, observed} = await fixture(true);
    const firstMount = await mount('composition-first');
    const registry = new AgentProfileRegistry();
    registry.installArtifacts([
      {kind:'instructions', id:'collection.instructions', revision:'1', text:'Private fixture instructions'},
      {kind:'memory-policy', id:'collection.memory', revision:'1', config:{
        lastMessages:4, workingMemory:{enabled:false}, semanticRecall:false,
      }},
    ]);
    const declaredAgentProfiles = [{id:'collection.first',revision:'1'},{id:'collection.second',revision:'1'}];
    for (const profile of declaredAgentProfiles) registry.registerProfile({
      schema:AGENT_PROFILE_SCHEMA, ...profile,
      instructions:{id:'collection.instructions',revision:'1'},
      modelProfile:{id:'collection.model',revision:'1',provider:'offline-fixture',routerModel:'offline-fixture/model'},
      generation:{}, turnPolicy:{maxSteps:4,maxToolCalls:1,onLimit:'fail-closed'},
      memoryPolicy:{id:'collection.memory',revision:'1'},
      adapter:{id:'@victframework/mastra',revision:'1',runtimePackages:{}},
    });
    const agentActivations = declaredAgentProfiles.map((profile) => registry.activateAgentProfile(profile));
    const secondarySchedule = {...scheduleA,id:'cf03.second-clock',actionId:'cf03.check'};
    const contributionSetDigest = 'sha256:' + 'a'.repeat(64);
    const options = {...pins, mount:firstMount, declaredAgentProfiles, agentActivations,
      schedules:[scheduleA,secondarySchedule], contributionSetDigest,
      workflowAgents:[
        {actionId,agent:declaredAgentProfiles[0]!},
        {actionId:'cf03.check',agent:declaredAgentProfiles[1]!},
      ],
    };
    expect(() => prepareNativeComposedApplicationAssembly({...options,schedules:[scheduleA,scheduleA]}))
      .toThrow('NATIVE_ASSEMBLY_INVALID');
    expect(() => prepareNativeComposedApplicationAssembly({...options,schedules:[{...scheduleA,actionId:'missing'}]}))
      .toThrow('NATIVE_ASSEMBLY_INVALID');
    const prepared = prepareNativeComposedApplicationAssembly(options);
    await expect(host.publish({...prepared},null)).rejects.toThrow('SOURCE_CONFLICT');
    const published = await host.publish(prepared,null);
    const selected = host.current()!;
    const assembly = selected.assembly!;
    expect(assembly).toMatchObject({
      schema:'vict.native-composed-application-assembly@1',contributionSetDigest,
      workflows:[
        {actionId:'cf03.check',graphId:'cf03.check-graph',agent:{id:'collection.second'}},
        {actionId,graphId,agent:{id:'collection.first'}},
      ],
      agentProfiles:declaredAgentProfiles, schedules:[scheduleA,secondarySchedule],
    });
    const captured = await host.inspect();
    expect(captured.ok).toBe(true);
    if (!captured.ok) throw Error('missing actual selected inspection');
    const projection = projectAppInspector({
      descriptionJson:JSON.stringify(captured.artifact),
      installed:{freshness:'current',observedGeneration:selected.generation,generation:selected.generation,
        releaseVersion:selected.releaseVersion,appVersion:selected.plan.applicationVersion,
        structureDigest:captured.artifact.structureDigest,assembly},
    });
    expect(projection.layers.assembly.state).toBe('matched');
    expect(projection.relations.filter((r) => r.kind === 'triggers')).toHaveLength(2);
    expect(projection.relations.filter((r) => r.kind === 'binds' && r.from.includes('"workflow"') && r.to.includes('"agent"')))
      .toHaveLength(2);
    const path = mkdtempSync(join(tmpdir(),'vict-composed-claims-'));
    const file = join(path,'claims.sqlite');
    let store = durable(file);
    try {
      const date = new Date('2026-12-06T12:00:03.000Z');
      const config = {host,now:() => date,authorizeTick:authorized};
      let runner = createNativeScheduleRunner({...config,claimStore:store.claimStore});
      const first = currentNativeScheduleTick(published.generation,scheduleA,date)!;
      const second = currentNativeScheduleTick(published.generation,secondarySchedule,date)!;
      for (const [tick, action, graph] of [[first,actionId,graphId],[second,'cf03.check','cf03.check-graph']] as const) {
        const registration = firstMount.workflows.find(({graphId}) => graphId === graph)!;
        expect(await runner.tick(tick,'scheduler')).toMatchObject({
          ok:true,result:{receipt:{releaseVersion:published.releaseVersion,actionId:action,
            activationVersion:registration.activationVersion,runStatus:'completed'}},
        });
      }
      expect(observed).toEqual([actionId,'cf03.check']);
      store.close(); store = durable(file);
      runner = createNativeScheduleRunner({...config,claimStore:store.claimStore});
      expect(await runner.tick(second,'scheduler')).toMatchObject({ok:false,code:'NATIVE_SCHEDULE_REPLAY'});
      const changed = prepareNativeComposedApplicationAssembly({
        ...options, contributionSetDigest:'sha256:'+'b'.repeat(64),
      });
      const changedSelection = await host.publish(changed,published.generation);
      expect(changedSelection.releaseVersion).not.toBe(published.releaseVersion);
      expect(await runner.tick(first,'scheduler')).toMatchObject({ok:false,code:'NATIVE_SCHEDULE_STALE'});
      expect(observed).toHaveLength(2);
    } finally {
      store.close(); rmSync(path,{recursive:true,force:true});
    }
  });

  it('fails closed after a durable claim if the producer loses authority', async () => {
    const { host, mount, invocations } = await fixture();
    const prepared = prepareNativeApplicationAssembly({
      ...pins,
      mount: await mount('deployment-authority'),
      agentProfiles: [agent],
      schedules: [scheduleA],
    });
    const selected = await host.publish(prepared, null);
    let blocked = false;
    const runner = createNativeScheduleRunner({
      host,
      now: () => new Date('2026-12-06T12:00:05.000Z'),
      authorizeTick: (role: string) => (blocked ? undefined : authorized(role)),
      claimStore: {
        async claim() {
          blocked = true;
          return true;
        },
      },
    });
    expect(await runner.tick(tickFor(selected.generation), 'scheduler')).toMatchObject({
      ok: false,
      code: 'NATIVE_SCHEDULE_DENIED',
      occurrenceKey: expect.stringMatching(/^ns1_/),
    });
    expect(invocations()).toBe(0);
  });

  it('rejects invalid schedule grammar and an assembly lacking exact matching targets', async () => {
    const { host, mount } = await fixture();
    const binding = await mount('deployment-invalid');
    for (const broken of [
      { ...scheduleA, kind: 'cron' },
      { ...scheduleA, intervalSeconds: 59 },
      { ...scheduleA, intervalSeconds: 61 },
      { ...scheduleA, phaseSeconds: 0 },
      { ...scheduleA, phaseSeconds: 60 },
      { ...scheduleA, phaseSeconds: 1.5 },
      { ...scheduleA, phaseSeconds: undefined },
      { ...scheduleA, windowSeconds: 61 },
      { ...scheduleA, producer: { ...producer, untrusted: true } },
      { ...scheduleA, extra: true },
    ])
      expect(() => validateNativeScheduleDeclaration(broken)).toThrow('NATIVE_ASSEMBLY_INVALID');
    expect(() =>
      prepareNativeApplicationAssembly({
        ...pins,
        mount: { ...binding, workflows: [] },
        schedules: [scheduleA],
        agentProfiles: [agent],
      }),
    ).toThrow('NATIVE_ASSEMBLY_INVALID');
    expect(() =>
      prepareNativeApplicationAssembly({
        ...pins,
        mount: binding,
        schedules: [{ ...scheduleA, actionId: 'cf03.not-mounted' }],
        agentProfiles: [agent],
      }),
    ).toThrow('NATIVE_ASSEMBLY_INVALID');
    const issued = prepareNativeApplicationAssembly({
      ...pins,
      mount: binding,
      schedules: [scheduleA],
      agentProfiles: [agent],
    });
    const selected = await host.publish(issued, null);
    const wrongPins = prepareNativeApplicationAssembly({
      ...pins,
      mount: await mount('wrong-capability-revision'),
      schedules: [scheduleA],
      agentProfiles: [agent],
      capabilityRefs: [{ id: 'cf03.save-follow-up', revision: '2' }],
    });
    await expect(host.publish(wrongPins, selected.generation)).rejects.toThrow('SOURCE_CONFLICT');
    expect(host.current()?.generation).toBe(selected.generation);
  });
});
