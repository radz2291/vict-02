import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { checked, compose, compositeDeclarationReferences } from '../src/composite.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const resource = {
  schema: 'vict.resource@1',
  id: 'desk-records',
  revision: '1',
  identity: { key: 'id' },
  fields: [
    { name: 'id', type: 'string', required: true },
    { name: 'status', type: 'string', required: true },
  ],
  queries: { detail: {} },
  mutations: [
    { op: 'update', effect: 'write', inputContractId: 'contract.edit', permissions: ['desk.edit'] },
  ],
};
const update = {
  kind: 'mutation',
  id: 'desk.update',
  revision: '1',
  resourceId: 'desk-records',
  resourceRevision: '1',
  op: 'update',
  inputContractId: 'contract.edit',
  inputContractRevision: '1',
};
const reminder = {
  kind: 'capability',
  id: 'desk.remind',
  revision: '1',
  capabilityId: 'desk.send',
  capabilityRevision: '1',
  inputContractId: 'contract.occurrence',
  inputContractRevision: '1',
};
const desk = {
  id: 'desk',
  routes: [{ id: 'desk', path: '/desk/:id', screenId: 'desk.screen' }],
  screens: [
    {
      id: 'desk.screen',
      title: 'Desk',
      layout: [{ name: 'main', surfaces: [{ role: 'form', id: 'edit', formId: 'desk.edit' }] }],
    },
  ],
  resources: [resource],
  actions: [update],
  views: [
    {
      viewId: 'desk.detail',
      resourceId: 'desk-records',
      resourceRevision: '1',
      fields: ['status'],
    },
  ],
  forms: [
    {
      formId: 'desk.edit',
      resourceId: 'desk-records',
      resourceRevision: '1',
      inputContractId: 'contract.edit',
      inputContractRevision: '1',
      fields: [{ name: 'status', label: 'Status', required: true, widget: 'text' }],
      submitActionId: 'desk.update',
    },
  ],
};
const schedule = {
  id: 'desk.shift',
  revision: '1',
  kind: 'utc-interval',
  actionId: 'desk.remind',
  permission: 'desk.tick',
  producer: { id: 'desk.scheduler', revision: '1' },
  intervalSeconds: 60,
  windowSeconds: 10,
};
const followUp = {
  id: 'follow-up',
  actions: [reminder],
  workflows: [
    {
      id: 'desk.workflow',
      revision: '1',
      actionId: 'desk.remind',
      agent: { id: 'desk.agent', revision: '1' },
      graph: {
        id: 'desk.workflow',
        entry: 'send',
        nodes: [{ id: 'send', capability: 'desk.send' }],
        edges: [],
      },
    },
  ],
  agents: [
    {
      schema: 'vict.agent-profile@1',
      id: 'desk.agent',
      revision: '1',
      instructions: { id: 'desk.instructions', revision: '1' },
      modelProfile: {
        id: 'desk.model',
        revision: '1',
        provider: 'offline-fixture',
        routerModel: 'offline-fixture/private-marker',
      },
      generation: {},
      turnPolicy: { maxSteps: 3, maxToolCalls: 1, onLimit: 'fail-closed' },
      memoryPolicy: { id: 'desk.memory', revision: '1' },
      capabilities: [{ id: 'desk.read', revision: '1' }],
      adapter: { id: 'desk.adapter', revision: '1', runtimePackages: {} },
    },
  ],
  triggers: [schedule],
  contractRefs: [
    { id: 'contract.edit', revision: '1' },
    { id: 'contract.occurrence', revision: '1' },
  ],
  capabilityRefs: [
    { id: 'desk.send', revision: '1' },
    { id: 'desk.read', revision: '1' },
  ],
};
const native = { contracts: followUp.contractRefs, capabilities: followUp.capabilityRefs };

function fixture(deskModule: object = desk, followModule: object = followUp) {
  const root = mkdtempSync(join(tmpdir(), 'vict-cf03-composite-'));
  roots.push(root);
  mkdirSync(join(root, 'declarations'));
  writeFileSync(
    join(root, 'app.yaml'),
    stringify({
      format: 'vict-composite@1',
      app: { id: 'app.cf03-desk', name: 'Desk', revision: '1', composition: {} },
      modules: ['declarations/desk.yaml', 'declarations/follow-up.yaml'],
    }),
  );
  writeFileSync(join(root, 'declarations/desk.yaml'), stringify(deskModule));
  writeFileSync(join(root, 'declarations/follow-up.yaml'), stringify(followModule));
  return root;
}

it('lowers authored resources, views and forms through the existing compiler and retains exact source-safe refs', () => {
  const result = checked(fixture(), native);
  expect(result.plan.resources['desk-records']?.mutations?.[0]?.op).toBe('update');
  expect(result.plan.views['desk.detail']?.resourceId).toBe('desk-records');
  expect(result.plan.forms['desk.edit']?.submitActionId).toBe('desk.update');
  expect(result.candidate.assembly.triggers[0]).toEqual(schedule);
  expect(result.candidate.assembly.workflows[0]?.graph.entry).toBe('send');
  expect(result.sourceEvidence.entries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        key: 'resource:desk-records@1',
        span: expect.objectContaining({ file: 'declarations/desk.yaml' }),
      }),
      expect.objectContaining({ key: 'view:desk.detail' }),
      expect.objectContaining({ key: 'form:desk.edit' }),
      expect.objectContaining({ key: 'agent:desk.agent@1' }),
      expect.objectContaining({ key: 'trigger:desk.shift@1' }),
    ]),
  );
  expect(Object.isFrozen(result.candidate.assembly.workflows[0]?.graph.nodes)).toBe(true);
  expect(Object.isFrozen(result.candidate.resourceDefinitions[0]?.fields)).toBe(true);
  const evidence = compositeDeclarationReferences(result.candidate);
  expect(evidence?.workflows).toEqual([
    {
      id: 'desk.workflow',
      revision: '1',
      actionId: 'desk.remind',
      agent: { id: 'desk.agent', revision: '1' },
    },
  ]);
  expect(JSON.stringify(evidence)).not.toMatch(/private-marker|instructions|runtimePackages|nodes/);
});

it('rejects duplicate authored resource ids across modules and refuses adapter overrides', () => {
  expect(() =>
    compose(fixture(desk, { ...followUp, resources: [{ ...resource, revision: '2' }] })),
  ).toThrow(/follow-up\.yaml:\d+:\d+ Duplicate resource declaration/);
  expect(() => checked(fixture(), { ...native, resources: [resource] })).toThrow(
    /desk\.yaml:\d+:\d+ Native resource catalogue conflicts/,
  );
  expect(() =>
    checked(fixture({ ...desk, forms: [{ ...desk.forms[0], resourceRevision: '2' }] }), native),
  ).toThrow('VICT compiler refused');
});

it('refuses missing exact registry entries, inconsistent actions and unsupported schedules without treating declarations as authority', () => {
  expect(() =>
    checked(fixture(), { ...native, capabilities: [{ id: 'desk.send', revision: '2' }] }),
  ).toThrow(/follow-up\.yaml:\d+:\d+ Expected one matching exact native registry entry/);
  expect(() =>
    compose(fixture(desk, { ...followUp, triggers: [{ ...schedule, kind: 'cron' }] })),
  ).toThrow(/follow-up\.yaml:\d+:\d+ Invalid native UTC schedule declaration/);
  expect(() =>
    compose(fixture(desk, { ...followUp, triggers: [{ ...schedule, actionId: 'desk.update' }] })),
  ).toThrow(/follow-up\.yaml:\d+:\d+ Expected the exact declared workflow action/);
  expect(() =>
    compose(
      fixture(desk, {
        ...followUp,
        agents: [{ ...followUp.agents[0], capabilities: [{ id: 'desk.read', revision: '2' }] }],
      }),
    ),
  ).toThrow(/follow-up\.yaml:\d+:\d+ Agent tools must have a declared exact capability reference/);
});

it('refuses workflow profile revision drift before preparing a native mount', () => {
  expect(() =>
    checked(
      fixture(desk, {
        ...followUp,
        workflows: [{ ...followUp.workflows[0], agent: { id: 'desk.agent', revision: '2' } }],
      }),
      native,
    ),
  ).toThrow(/follow-up\.yaml:\d+:\d+ Workflow agent must resolve to the exact declared profile/);
});

it('does not add a default CLI references field on a legacy-shaped module', () => {
  const candidate = compose(fixture({ id: 'desk' }, { id: 'follow-up' }));
  expect(compositeDeclarationReferences(candidate)).toBeUndefined();
});

it('compiles two distinct agent profiles from separate YAML modules without a graph or schedule', () => {
  const profile = { ...followUp.agents[0]!, capabilities: [] };
  const analyst = { ...profile, id: 'desk.analyst', revision: '2' };
  const home = { ...desk, agents: [profile] };
  const candidate = checked(fixture(home, { id: 'follow-up', agents: [analyst] }), native);
  expect(compositeDeclarationReferences(candidate.candidate)?.agents).toEqual([
    { id: profile.id, revision: profile.revision },
    { id: analyst.id, revision: analyst.revision },
  ]);
  expect(candidate.candidate.assembly.workflows).toEqual([]);
  expect(candidate.candidate.assembly.triggers).toEqual([]);
  expect(candidate.sourceEvidence.entries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        key: 'agent:desk.agent@1',
        span: expect.objectContaining({ file: 'declarations/desk.yaml' }),
      }),
      expect.objectContaining({
        key: 'agent:desk.analyst@2',
        span: expect.objectContaining({ file: 'declarations/follow-up.yaml' }),
      }),
    ]),
  );
  expect(() =>
    compose(fixture(home, { id: 'follow-up', agents: [{ ...profile, revision: '2' }] })),
  ).toThrow(/Duplicate agent declaration/);
  const alternateAction = {...reminder,id:'desk.check'};
  const alternateGraph = {...structuredClone(followUp.workflows[0]!.graph),id:'desk.check-workflow'};
  const composed = checked(fixture(desk,{
    ...followUp,
    agents:[profile,structuredClone(analyst)],
    actions:[reminder,alternateAction],
    workflows:[followUp.workflows[0],{id:alternateGraph.id,revision:'1',
      graph:alternateGraph,actionId:alternateAction.id,agent:{id:analyst.id,revision:analyst.revision}}],
    triggers:[schedule,{...structuredClone(schedule),id:'desk.second-shift',actionId:alternateAction.id,
      intervalSeconds:86400,phaseSeconds:1800}],
  }),native);
  expect(composed.candidate.assembly.agents).toHaveLength(2);
  expect(composed.candidate.assembly.workflows).toHaveLength(2);
  expect(composed.candidate.assembly.triggers[1]).toMatchObject({id:'desk.second-shift',phaseSeconds:1800});
  expect(composed.sourceEvidence.entries.map(({key}) => key)).toContain('trigger:desk.second-shift@1');
  expect(() => compose(fixture(desk,{
    ...followUp,workflows:[followUp.workflows[0],{...structuredClone(followUp.workflows[0]),id:alternateGraph.id,graph:alternateGraph}],
  }))).toThrow(/one native workflow/);
});
