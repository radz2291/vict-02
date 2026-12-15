import { afterAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CapabilityDefinition, Contract } from '@victframework/sdk';
import {
  authenticatedActorContext,
  createInMemoryAgentControlStores,
  AgentStreamHub,
  type AgentApprovalRecord,
  type AgentControlStores,
  type AgentToolInvocationRecord,
} from '@victframework/runtime';
import type { AuthenticatedActorContext } from '@victframework/runtime';
import { AgentProfileRegistry } from '@victframework/runtime';
import {
  MASTRA_ADAPTER_COMPATIBILITY,
  createDeterministicOfflineModel,
  createDedicatedMastraStore,
  MastraThreadCoordinator,
} from '../src/index.js';
import { AgentTurnService } from '@victframework/control';
import {
  composeMastraTurnExecutor,
  prepareMastraTurnExecutor,
  type MastraTurnExecutorDeps,
} from '../src/turn-executor.js';

/**
 * Stage 06B — governed end-to-end execution: a REAL pinned Mastra agent,
 * the deterministic offline model, a governed capability tool bridge, the
 * durable control stores, and the stream hub.
 *
 * Proven end to end:
 * - a model-selected PROTECTED tool call suspends durably
 *   (`tool.awaiting_approval` + the turn's awaiting-approval state);
 * - the approver's decision commits BEFORE the effect; the capability
 *   executes exactly once; the turn completes honestly;
 * - decline never invokes the capability and yields a safe failure event;
 * - cancellation during the approval wait records durable intent and
   produces one honest terminal outcome.
 */

const tempDirs: string[] = [];
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};
afterAll(() => {
  // Windows file-lock races on teardown must not fail the suite; the temp
  // directories are disposable, so removal retries in the background.
  for (const dir of tempDirs) {
    const attempt = (remaining: number): void => {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        if (remaining > 0) {
          setTimeout(() => attempt(remaining - 1), 500);
        }
      }
    };
    attempt(10);
  }
});

const TEST_RETENTION = {
  messagesMaxAgeMs: 3_600_000,
  threadsMaxAgeMs: 86_400_000,
  spansMaxAgeMs: 3_600_000,
};

function contract(id: string, ok: (value: unknown) => boolean): Contract<unknown> {
  return {
    id,
    revision: '1',
    expected: 'bounded test contract',
    descriptiveJsonSchema: { type: 'object' },
    parse: (input: unknown) =>
      ok(input)
        ? { ok: true, value: input }
        : { ok: false, issues: [{ code: 'INVALID', path: 'input', message: 'invalid' }] },
  };
}

interface Composition {
  stores: AgentControlStores;
  requester: AuthenticatedActorContext;
  approver: AuthenticatedActorContext;
  turnService: ReturnType<typeof composeMastraTurnExecutor>['turnService'];
  capability: CapabilityDefinition;
  invokeLog: unknown[];
  liveEvents: Parameters<AgentStreamHub['publish']>[0][];
  close(): Promise<void>;
}

let idCounter = 0;

type OfflineOptions = NonNullable<Parameters<typeof createDeterministicOfflineModel>[0]>;
type OfflineScript = NonNullable<OfflineOptions['script']>;
async function compose(
  script: OfflineScript,
  failCancelledPublication = false,
  usePreparedExecutor = false,
  mismatchedGrant = false,
  discovery?: {allowsHelper:(name:string)=>boolean;allowsCapability:()=>boolean;observe?:(call:unknown)=>void;},
): Promise<Composition> {
  const dir = tempDir('vict-turn-executor-');
  const dedicated = await createDedicatedMastraStore({ dataDir: dir, retention: TEST_RETENTION });
  const capability: CapabilityDefinition = {
    id: 'cap.notes.write',
    revision: '3',
    effect: discovery ? 'read' : 'write',
    description: 'Read the camera notes for a fictional scene.',
    input: contract(
      'cap.notes.write.input',
      (value) => typeof value === 'object' && value !== null,
    ),
    output: contract(
      'cap.notes.write.output',
      (value) => typeof value === 'object' && value !== null,
    ),
    invoke: async (input: unknown) => ({ saved: true, echo: input }),
  } as CapabilityDefinition;
  const registry = new AgentProfileRegistry({
    resolveCapabilityRevision: () => true,
  });
  registry.installArtifacts([
    {
      kind: 'instructions',
      id: 'instructions.ara',
      revision: '1',
      text: 'Be deterministic and brief.',
    },
    {
      kind: 'memory-policy',
      id: 'memory-policy.ara',
      revision: '1',
      config: { lastMessages: 10, workingMemory: { enabled: false }, semanticRecall: false },
    },
    {
      kind: 'guardrail',
      id: 'guardrail.length',
      revision: '1',
      check: (text: string) =>
        text.length <= 1000 ? { ok: true } : { ok: false, code: 'TOO_LONG' },
      failureCodes: ['TOO_LONG'],
    },
  ]);
  registry.registerProfile({
    schema: 'vict.agent-profile@1',
    id: 'agent.ara.governed',
    revision: '1',
    instructions: { id: 'instructions.ara', revision: '1' },
    modelProfile: {
      id: 'model.ara',
      revision: '1',
      routerModel: 'offline-fixture/deterministic-1',
      provider: 'offline-fixture',
    },
    generation: {},
    turnPolicy: { maxSteps: 8, maxToolCalls: 4, onLimit: 'fail-closed' },
    memoryPolicy: { id: 'memory-policy.ara', revision: '1' },
    guardrails: [{ id: 'guardrail.length', revision: '1' }],
    helperTools: [],
    capabilities: [{ id: 'cap.notes.write', revision: '3' }],
    adapter: {
      id: MASTRA_ADAPTER_COMPATIBILITY.id,
      revision: MASTRA_ADAPTER_COMPATIBILITY.revision,
      runtimePackages: { ...MASTRA_ADAPTER_COMPATIBILITY.runtimePackages },
    },
  });
  const activation = registry.activateAgentProfile({ id: 'agent.ara.governed', revision: '1' });

  const stores = createInMemoryAgentControlStores();
  await stores.actors.upsert({
    actorId: 'actor-user',
    status: 'active',
    roles: ['developer', 'approver'],
    createdAt: 0,
  });
  await stores.actors.upsert({
    actorId: 'actor-approver',
    status: 'active',
    roles: ['approver'],
    createdAt: 0,
  });
  const requester = authenticatedActorContext(await stores.actors.get('actor-user'), 'actor-user');
  const approver = authenticatedActorContext(
    await stores.actors.get('actor-approver'),
    'actor-approver',
  );

  const originalLedger = stores.streamLedger;
  const ledger = failCancelledPublication
    ? {
        latestSeq: originalLedger.latestSeq.bind(originalLedger),
        listEventsFrom: originalLedger.listEventsFrom.bind(originalLedger),
        listStreamIds: originalLedger.listStreamIds.bind(originalLedger),
        appendEvent: async (command: Parameters<typeof originalLedger.appendEvent>[0]) => {
          if (command.kind === 'response.cancelled') throw Error('cancel receipt storage failed');
          return originalLedger.appendEvent(command);
        },
      }
    : originalLedger;
  const hub = new AgentStreamHub({ ledger, clock: () => Date.now() });
  const liveEvents: Composition['liveEvents'] = [];
  const publish = hub.publish.bind(hub);
  vi.spyOn(hub, 'publish').mockImplementation(async (event) => {
    liveEvents.push(event);
    return publish(event);
  });
  const invokeLog: unknown[] = [];
  const turnServiceRef: { current: Composition['turnService'] | undefined } = {
    current: undefined,
  };
  const deps: MastraTurnExecutorDeps = {
    stores,
    activation,
    hub,
    clock: () => Date.now(),
    ids: {
      turnId: () => `turn-x${(idCounter += 1)}`,
      streamId: () => `stream-x${idCounter}`,
      invocationId: () => `inv-x${idCounter}`,
      approvalId: () => `approval-x${idCounter}`,
      idempotencyKey: () => `key-x${idCounter}`,
      cancelId: () => `cancel-x${idCounter}`,
    },
    agentConfig: {
      store: dedicated.store,
      threadCoordinator: new MastraThreadCoordinator(),
      modelFactory: () => {
        const model=createDeterministicOfflineModel({script});
        const run=model.doStream.bind(model);
        return discovery?{...model,doStream(options:Parameters<typeof run>[0]){
          discovery.observe?.(options);
          return run(options);
        }}:model;
      },
      ...(discovery?{governedToolSearch:{
        workspaceId:'fictional-workspace',
        candidates:[{id:capability.id,revision:capability.revision}],
        admit:scope=>({scope,stillCurrent:()=>true,allowsHelper:discovery.allowsHelper,
          allowsCapability:discovery.allowsCapability}),
      }}:{}),
    },
    capabilityBridge: {
      resolveCapability: (id, revision) =>
        id === capability.id && revision === capability.revision ? capability : undefined,
      invoke: async (definition, input, context) => {
        void definition;
        void context;
        invokeLog.push(input);
        return capability.invoke(input, {} as never);
      },
      recordInvocationIntent: (input) =>
        turnServiceRef.current?.recordToolInvocationIntent(
          input,
        ) as Promise<AgentToolInvocationRecord>,
      claimInvocationRun: (command) => stores.invocations.claimInvocationRun(command),
      settleInvocationRun: (command) => stores.invocations.settleInvocationRun(command),
      settleInvocationPending: (command) => stores.invocations.settleInvocationPending(command),
      reconcileAbandonedRun: (command) => stores.invocations.reconcileAbandonedRun(command),
      requestApproval: (input) =>
        turnServiceRef.current?.requestApproval(input) as Promise<AgentApprovalRecord>,
      consumeApproval: (binding) =>
        turnServiceRef.current?.consumeApproval(binding) as Promise<
          { approved: true } | { approved: false; reasonCode: string }
        >,
      updateInvocationStatus: (command) => stores.invocations.updateInvocationStatus(command),
      findExistingApproval: async (invocationId) => {
        const approvals = await stores.approvals.listApprovalsForInvocation(invocationId);
        return approvals.at(0)?.approvalId;
      },
      pollApprovalDecision: async (approvalId) => {
        const record = await stores.approvals.getApproval(approvalId);
        return record === undefined ? undefined : { status: record.status };
      },
      pollIntervalMs: 5,
      approvalExpiryMs: 30_000,
    },
  };
  const composition = (() => {
    if (!usePreparedExecutor) return composeMastraTurnExecutor(deps);
    const prepared = prepareMastraTurnExecutor({ ...deps, allowedTools: [] });
    expect(prepared.capabilityTools).toEqual({});
    expect(Object.isFrozen(prepared.executor)).toBe(true);
    expect(prepared.executor.agentProfileVersion).toBe(activation.agentProfileVersion);
    expect(prepared.executor.activationVersion).toBe(activation.activationVersion);
    return {
      ...prepared,
      turnService: new AgentTurnService({
        stores,
        resolveAdmission: () => ({
          executor: prepared.executor,
          binding: {
            schema: 'vict.agent-turn-admission@1',
            applicationId: 'test-application',
            applicationReleaseVersion: 'test-release',
            releaseSelectionRevision: 1,
            selectionId: 'test-selection',
            settingsRevision: 'test-settings',
            policyRevision: 'test-policy',
            agentProfileVersion: activation.agentProfileVersion,
            activationVersion: activation.activationVersion,
            providerConnectionId: 'test-connection',
            providerId: 'fixture',
            modelId: 'fixture-a',
            behaviorMode: 'test-mode',
            allowedTools: mismatchedGrant
              ? [{ capabilityId: capability.id, capabilityRevision: capability.revision }]
              : [],
          },
        }),
        ...(deps.ids === undefined ? {} : { ids: deps.ids }),
      }),
    };
  })();
  turnServiceRef.current = composition.turnService;
  return {
    stores,
    requester,
    approver,
    turnService: composition.turnService,
    capability,
    invokeLog,
    liveEvents,
    close: async () => {
      await composition.productAgent.flush();
      await dedicated.close();
    },
  };
}

describe('governed agent-turn execution (real pinned Mastra, offline)', () => {
  // The real pinned Mastra pipeline (dedicated store, memory settle,
  // streaming, approval waits) needs more than the default test timeout.
  const LONG = 120_000;
  it(
    'a separately prepared exact executor runs a resolved turn through the host-owned service and original stream',
    { timeout: LONG },
    async () => {
      const composition = await compose(
        { 'Hello Tori': { kind: 'text', text: 'Prepared executor is running.' } },
        false,
        true,
      );
      try {
        const started = await composition.turnService.startTurn(composition.requester, {
          threadId: 'vict-conv-prepared-executor',
          input: 'Hello Tori',
          idempotencyKey: 'prepared-executor',
        });
        const outcome = await started.outcomePromise;
        expect(outcome.status).toBe('completed');
        expect(
          composition.liveEvents
            .filter((event) => event.kind === 'text.delta')
            .map((event) => event.delta)
            .join(''),
        ).toContain('Prepared executor is running.');
        const events = await composition.stores.streamLedger.listEventsFrom(
          started.turn.streamId,
          0,
        );
        expect(events.filter((event) => event.kind === 'response.completed')).toHaveLength(1);
      } finally {
        await composition.close();
      }
    },
  );

  it(
    'refuses a mismatched resolved tool grant before any model event',
    { timeout: LONG },
    async () => {
      const composition = await compose({}, false, true, true);
      try {
        const started = await composition.turnService.startTurn(composition.requester, {
          threadId: 'vict-conv-denied-executor',
          input: 'No dispatch.',
          idempotencyKey: 'prepared-denied',
        });
        const outcome = await started.outcomePromise;
        expect(outcome.status).toBe('failed');
        expect(outcome.errorCode).toBe('VICT_MASTRA_TOOL_GRANT_INVALID');
        expect(composition.liveEvents).toEqual([]);
      } finally {
        await composition.close();
      }
    },
  );

  it(
    'a protected tool call suspends durably, the approval commits before the effect, and the turn completes',
    { timeout: LONG },
    async () => {
      const composition = await compose({
        'Use the tool': {
          kind: 'tool-call',
          toolName: 'cap_notes_write',
          args: { text: 'note-body' },
          thenText: 'TOOL-DONE',
        },
      });
      const { stores, requester, approver, turnService } = composition;
      try {
        const started = await turnService.startTurn(requester, {
          threadId: 'vict-conv-gov-1',
          input: 'Use the tool',
        });
        // Wait for the durable pending approval.
        let approvalId = '';
        for (let i = 0; i < 400 && approvalId === ''; i += 1) {
          await new Promise((resolve) => setTimeout(resolve, 10));
          approvalId = (await stores.approvals.listOpenApprovals()).at(0)?.approvalId ?? '';
        }
        expect(approvalId).not.toBe('');
        const awaiting = await stores.turns.getTurn(started.turn.turnId);
        expect(awaiting?.status).toBe('awaiting-approval');
        // The approval decision commits (durable) BEFORE the effect proceeds.
        await turnService.decideToolApproval(approver, {
          approvalId,
          decision: 'approved',
        });
        const outcome = await started.outcomePromise;
        expect(outcome.status).toBe('completed');
        // Exactly one durable invocation record, completed exactly once.
        const invocations = await stores.invocations.listInvocationsForTurn(started.turn.turnId);
        expect(invocations).toHaveLength(1);
        expect(invocations[0]?.status).toBe('completed');
        // The result summary is framework metadata only: shape, never values/keys.
        expect(invocations[0]?.resultSummary).toMatch(/^object\(\d+ fields\)$/);
        // The durable stream ledger carries the awaiting-approval milestone.
        const ledgerRows = await stores.streamLedger.listEventsFrom(started.turn.streamId, 0);
        const kinds = ledgerRows.map((row) => row.kind);
        expect(kinds).toContain('tool.awaiting_approval');
        expect(kinds).toContain('response.completed');
        // Strictly monotonic sequences across the whole stream.
        const seqs = ledgerRows.map((row) => row.seq);
        expect(seqs.every((seq, index) => index === 0 || seq > (seqs[index - 1] as number))).toBe(
          true,
        );
      } finally {
        await composition.close();
      }
    },
  );

  it(
    'decline never invokes the capability and the turn completes with a safe failure event',
    { timeout: LONG },
    async () => {
      const composition = await compose({
        'Use the tool': {
          kind: 'tool-call',
          toolName: 'cap_notes_write',
          args: { text: 'note-body' },
          thenText: 'AFTER-DECLINE',
        },
      });
      const { stores, requester, approver, turnService } = composition;
      try {
        const started = await turnService.startTurn(requester, {
          threadId: 'vict-conv-gov-2',
          input: 'Use the tool',
        });
        let approvalId = '';
        for (let i = 0; i < 400 && approvalId === ''; i += 1) {
          await new Promise((resolve) => setTimeout(resolve, 10));
          approvalId = (await stores.approvals.listOpenApprovals()).at(0)?.approvalId ?? '';
        }
        await turnService.decideToolApproval(approver, { approvalId, decision: 'declined' });
        const outcome = await started.outcomePromise;
        expect(outcome.status).toBe('completed'); // the model received the safe decline
        const ledgerRows = await stores.streamLedger.listEventsFrom(started.turn.streamId, 0);
        const kinds = ledgerRows.map((row) => row.kind);
        expect(kinds).toContain('tool.failed');
        expect(kinds).not.toContain('tool.completed');
        void stores;
      } finally {
        await composition.close();
      }
    },
  );

  it(
    'cancellation during the approval wait produces one honest terminal outcome',
    { timeout: LONG },
    async () => {
      const composition = await compose({
        'Use the tool': {
          kind: 'tool-call',
          toolName: 'cap_notes_write',
          args: { text: 'note-body' },
          thenText: 'SHOULD-NOT-ARRIVE',
        },
      });
      const { stores, requester, turnService } = composition;
      try {
        const started = await turnService.startTurn(requester, {
          threadId: 'vict-conv-gov-3',
          input: 'Use the tool',
        });
        let approvalId = '';
        for (let i = 0; i < 400 && approvalId === ''; i += 1) {
          await new Promise((resolve) => setTimeout(resolve, 10));
          approvalId = (await stores.approvals.listOpenApprovals()).at(0)?.approvalId ?? '';
        }
        expect(approvalId).not.toBe('');
        const cancel = await turnService.cancelTurn(requester, {
          turnId: started.turn.turnId,
          reasonCode: 'user',
        });
        expect(cancel.accepted).toBe(true);
        const outcome = await started.outcomePromise;
        expect(outcome.status).toBe('cancelled');
        // The capability was NEVER invoked.
        expect(composition.invokeLog.length).toBe(0);
        // The ledger carries exactly one cancelled terminal milestone.
        const ledgerRows = await stores.streamLedger.listEventsFrom(started.turn.streamId, 0);
        expect(ledgerRows.filter((row) => row.kind === 'response.cancelled')).toHaveLength(1);
        const turn = await stores.turns.getTurn(started.turn.turnId);
        expect(turn?.status).toBe('cancelled');
        void approvalId;
      } finally {
        await composition.close();
      }
    },
  );
});

it('reports a cancellation publication failure rather than hiding an unrecorded durable terminal milestone', async () => {
  const composition = await compose(
    {
      'Cancel with publication failure': {
        kind: 'tool-call',
        toolName: 'cap_notes_write',
        args: { text: 'not permitted' },
        thenText: 'MUST NOT EXECUTE',
      },
    },
    true,
  );
  const { stores, requester, turnService } = composition;
  try {
    const started = await turnService.startTurn(requester, {
      threadId: 'cancel-publication-failure',
      input: 'Cancel with publication failure',
    });
    for (let i = 0; i < 400 && !(await stores.approvals.listOpenApprovals()).length; i++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    expect((await stores.approvals.listOpenApprovals()).length).toBe(1);
    await turnService.cancelTurn(requester, { turnId: started.turn.turnId, reasonCode: 'user' });
    const outcome = await started.outcomePromise;
    expect(outcome).toMatchObject({
      status: 'failed',
      errorCode: 'VICT_TURN_STREAM_PERSISTENCE_FAILED',
    });
    expect(composition.invokeLog).toEqual([]);
    expect(
      (await stores.streamLedger.listEventsFrom(started.turn.streamId, 0)).some(
        (event) => event.kind === 'response.cancelled',
      ),
    ).toBe(false);
  } finally {
    await composition.close();
  }
}, 120000);


it('searches, explicitly loads and invokes the exact existing VICT read bridge through native discovery',async()=>{
  const visible:string[][]=[];
  const composition=await compose({
    'choose a read tool':{kind:'tool-chain',thenText:'Fictional scene reviewed.',calls:[
      {toolName:'search_tools',args:{query:'camera scene notes'}},
      {toolName:'load_tool',args:{toolName:'cap_notes_write'}},
      {toolName:'cap_notes_write',args:{text:'fixture'}},
    ]},
  },false,false,false,{allowsHelper:()=>true,allowsCapability:()=>true,observe:call=>{
    visible.push(((call as {tools?:readonly {name:string}[]}).tools??[]).map(t=>t.name));
  }});
  try{
    const start=await composition.turnService.startTurn(composition.requester,{
      threadId:'fictional-scene-thread',input:'choose a read tool',
    });
    expect((await start.outcomePromise).status).toBe('completed');
    expect(composition.invokeLog).toEqual([{text:'fixture'}]);
    expect(visible[0]).toEqual(expect.arrayContaining(['search_tools','load_tool']));
    expect(visible[0]).not.toContain('cap_notes_write');
    expect(visible[1]).not.toContain('cap_notes_write');
    expect(visible[2]).toContain('cap_notes_write');
    expect(visible.flat()).not.toContain('cap.notes.write');
  }finally{await composition.close();}
},30000);

it('keeps parked candidates unavailable without both helpers and refuses a cached capability after revoke',async()=>{
  const script:OfflineScript={
    'choose a read tool':{kind:'tool-chain',thenText:'No private result.',calls:[
      {toolName:'search_tools',args:{query:'camera scene notes'}},
      {toolName:'load_tool',args:{toolName:'cap_notes_write'}},
      {toolName:'cap_notes_write',args:{text:'fixture'}},
    ]},
    'plain reply':{kind:'text',text:'Fictional plain reply.'},
  };
  const visible:string[][]=[];
  let callCount=0,granted=true;
  let c=await compose(script,false,false,false,{allowsHelper:name=>name!=='load_tool',allowsCapability:()=>true,observe:call=>{
    visible.push(((call as {tools?:readonly {name:string}[]}).tools??[]).map(t=>t.name));
  }});
  try{
    const started=await c.turnService.startTurn(c.requester,{threadId:'fictional-no-helpers',input:'plain reply'});
    expect((await started.outcomePromise).status).toBe('completed');
    expect(visible.flat()).toEqual([]);
  }finally{await c.close();}
  c=await compose(script,false,false,false,{allowsHelper:()=>true,allowsCapability:()=>granted,observe:()=>{
    callCount++;if(callCount===3)granted=false;
  }});
  try{
    const started=await c.turnService.startTurn(c.requester,{threadId:'fictional-revoke',input:'choose a read tool'});
    await started.outcomePromise;
    expect(callCount).toBeGreaterThanOrEqual(3);
    expect(c.invokeLog).toEqual([]);
  }finally{await c.close();}
},30000);
