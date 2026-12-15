import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  authenticatedActorContext,
  createInMemoryAgentControlStores,
  InMemoryAgentTurnStore,
  type AgentControlStores,
  type AgentTurnAdmissionBinding,
  type AuthenticatedActorContext,
} from '@victframework/runtime';
import {
  createSqliteAgentControlStores,
  runMigrations,
  SCHEMA_MIGRATIONS,
} from '@victframework/store-sqlite';
import { describe, expect, it, vi } from 'vitest';
import {
  AgentTurnService,
  type AgentTurnExecutor,
  type AgentTurnAdmissionResolver,
} from '../src/index.js';

const owner = authenticatedActorContext(
  { actorId: 'owner-a', status: 'active', roles: ['administrator'], createdAt: 0 },
  'owner-a',
);
const outsider: AuthenticatedActorContext = authenticatedActorContext(
  { actorId: 'owner-b', status: 'active', roles: ['viewer'], createdAt: 0 },
  'owner-b',
);
const start = { threadId: 'thread-a', input: 'fixture-private-prompt', idempotencyKey: 'first' };

function defer() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function binding(id = 'a', revision = 'settings-1'): AgentTurnAdmissionBinding {
  return {
    schema: 'vict.agent-turn-admission@1',
    applicationId: 'fixture.agent-app',
    applicationReleaseVersion: 'release-1',
    releaseSelectionRevision: 1,
    selectionId: `selection-${id}`,
    settingsRevision: revision,
    policyRevision: 'policy-1',
    agentProfileVersion: `profile-${id}`,
    activationVersion: `activation-${id}`,
    providerConnectionId: `connection-${id}`,
    providerId: `provider-${id}`,
    modelId: `model-${id}`,
    behaviorMode: 'compact',
    allowedTools: [{ capabilityId: `fixture.read-${id}`, capabilityRevision: '1' }],
  };
}
function executor(stamp: AgentTurnAdmissionBinding, executeTurn: AgentTurnExecutor['executeTurn']) {
  return {
    agentProfileVersion: stamp.agentProfileVersion,
    activationVersion: stamp.activationVersion,
    executeTurn,
  };
}
function service(
  stores: AgentControlStores,
  resolveAdmission?: AgentTurnAdmissionResolver,
  legacy?: AgentTurnExecutor,
) {
  let count = 0;
  const id = () => `fixture-id-${++count}`;
  return new AgentTurnService({
    stores,
    resolveAdmission,
    executor: legacy,
    ids: {
      turnId: id,
      streamId: id,
      cancelId: id,
      invocationId: id,
      approvalId: id,
      idempotencyKey: id,
    },
  });
}

describe('trusted admission in the standard agent turn service', () => {
  it('writes a scoped pin before dispatch, removes unknown details and keeps it stable across a later settings change', async () => {
    const stores = createInMemoryAgentControlStores();
    let selected = binding();
    const dispatched: AgentTurnAdmissionBinding[] = [];
    const release = defer();
    const seen = defer();
    const resolve = vi.fn<AgentTurnAdmissionResolver>(({ actor, threadId }) => {
      if (actor.actorId !== owner.actorId || threadId !== start.threadId) return undefined;
      const captured = { ...selected, privateFixture: 'provider-secret-not-for-storage' };
      return {
        binding: captured,
        executor: executor(captured, async (command) => {
          const durable = await stores.turns.getTurn(command.turnId);
          expect(durable?.admission).toEqual(command.admission);
          expect(durable?.status).toBe('running');
          const admission = command.admission!;
          expect(Object.isFrozen(admission)).toBe(true);
          expect(Object.isFrozen(admission.allowedTools[0])).toBe(true);
          dispatched.push(admission);
          if (admission.settingsRevision === 'settings-1') {
            seen.resolve();
            await release.promise;
          }
          return { status: 'completed' };
        }),
      };
    });
    const turns = service(stores, resolve);
    const [one, duplicate] = await Promise.all([
      turns.startTurn(owner, start),
      turns.startTurn(owner, start),
    ]);
    await seen.promise;
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(duplicate.turn).toEqual(one.turn);
    expect(duplicate.outcomePromise).toBe(one.outcomePromise);
    expect(one.turn.admission).not.toHaveProperty('privateFixture');
    expect(one.turn).not.toHaveProperty('admissionRequestDigest');
    expect(JSON.stringify(await stores.turns.listTurns())).not.toMatch(
      /provider-secret|fixture-private-prompt/,
    );

    selected = binding('a', 'settings-2');
    const two = await turns.startTurn(owner, { ...start, idempotencyKey: 'second' });
    await two.outcomePromise;
    await expect(turns.startTurn(owner, { ...start, input: 'other' })).rejects.toMatchObject({
      code: 'VICT_COMMAND_IDEMPOTENCY_CONFLICT',
    });
    expect(dispatched.map((entry) => entry.settingsRevision)).toEqual(['settings-1', 'settings-2']);
    release.resolve();
    expect((await one.outcomePromise).admission?.settingsRevision).toBe('settings-1');
    expect(await turns.getTurn(owner, one.turn.turnId)).not.toHaveProperty(
      'admissionRequestDigest',
    );
    // PostgreSQL's adapter uses this same portable turn-store snapshot.
    const restored = new InMemoryAgentTurnStore(
      JSON.parse(JSON.stringify(stores.turns.exportSnapshot())),
    );
    expect(await restored.getTurn(one.turn.turnId)).toEqual(
      await stores.turns.getTurn(one.turn.turnId),
    );
  });

  it('fails closed on unauthorized scope/thread, stale guards and mismatched activation with no dispatch or durable turn', async () => {
    const stores = createInMemoryAgentControlStores();
    const chosen = binding();
    let activationVersion = chosen.activationVersion;
    const perform = vi.fn<AgentTurnExecutor['executeTurn']>(async () => ({ status: 'completed' }));
    const resolve = vi.fn<AgentTurnAdmissionResolver>(({ threadId }) =>
      threadId === start.threadId
        ? {
            binding: chosen,
            executor: { ...executor(chosen, perform), activationVersion },
          }
        : undefined,
    );
    const turns = service(stores, resolve);
    await expect(turns.startTurn(outsider, start)).rejects.toMatchObject({
      code: 'VICT_ACTOR_SCOPE_DENIED',
    });
    expect(resolve).not.toHaveBeenCalled();
    await expect(
      turns.startTurn(owner, { ...start, threadId: 'not-granted' }),
    ).rejects.toMatchObject({ code: 'VICT_TURN_ADMISSION_DENIED' });
    for (const stale of [
      { applicationReleaseVersion: 'old-release' },
      { expectedReleaseSelectionRevision: 2 },
      { selectionId: 'tampered-selection' },
      { expectedSettingsRevision: 'old-settings' },
    ]) {
      await expect(turns.startTurn(owner, { ...start, ...stale })).rejects.toMatchObject({
        code: 'VICT_TURN_ADMISSION_STALE',
      });
    }
    activationVersion = 'different-activation';
    await expect(turns.startTurn(owner, start)).rejects.toMatchObject({
      code: 'VICT_TURN_ADMISSION_INVALID',
    });
    expect(perform).not.toHaveBeenCalled();
    expect(await stores.turns.listTurns()).toEqual([]);
  });

  it('shares one release across overlapping profiles and enforces the selected tool subset before recording invocation intent', async () => {
    const stores = createInMemoryAgentControlStores();
    const both = defer();
    const finishSecond = defer();
    let count = 0;
    const turns = service(stores, ({ threadId }) => {
      const picked = binding(threadId.endsWith('-b') ? 'b' : 'a');
      return {
        binding: picked,
        executor: executor(picked, async (_, { abortSignal }) => {
          count += 1;
          if (count === 2) both.resolve();
          await both.promise;
          if (picked.selectionId === 'selection-a') {
            if (!abortSignal.aborted) {
              await new Promise<void>((resolve) =>
                abortSignal.addEventListener('abort', () => resolve(), { once: true }),
              );
            }
            return { status: 'cancelled' };
          }
          await finishSecond.promise;
          expect(abortSignal.aborted).toBe(false);
          return { status: 'completed' };
        }),
      };
    });
    const [one, two] = await Promise.all([
      turns.startTurn(owner, { ...start, selectionId: 'selection-a' }),
      turns.startTurn(owner, {
        ...start,
        idempotencyKey: 'second',
        threadId: 'thread-b',
        selectionId: 'selection-b',
      }),
    ]);
    await both.promise;
    expect(one.turn.applicationReleaseVersion).toBe(two.turn.applicationReleaseVersion);
    expect(one.turn.activationVersion).not.toBe(two.turn.activationVersion);
    const invoke = {
      turnId: one.turn.turnId,
      toolCallId: 'tool-call',
      toolName: 'read',
      capabilityId: 'fixture.read-b',
      capabilityRevision: '1',
      actorId: owner.actorId,
      effect: 'read' as const,
      argDigest: 'digest',
      argumentSummary: 'opaque',
    };
    await expect(turns.recordToolInvocationIntent(invoke)).rejects.toMatchObject({
      code: 'VICT_TURN_TOOL_DENIED',
    });
    await expect(
      turns.recordToolInvocationIntent({ ...invoke, capabilityId: 'fixture.read-a' }),
    ).resolves.toMatchObject({ status: 'intent' });
    expect((await turns.cancelTurn(owner, { turnId: one.turn.turnId })).turn).not.toHaveProperty(
      'admissionRequestDigest',
    );
    expect((await one.outcomePromise).status).toBe('cancelled');
    finishSecond.resolve();
    expect((await two.outcomePromise).status).toBe('completed');
  });

  it('round-trips SQLite, returns the same turn on a new service and fences cross-service dispatch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vict-turn-admission-'));
    const path = join(dir, 'control.db');
    const firstStore = createSqliteAgentControlStores({ path });
    const secondStore = createSqliteAgentControlStores({ path });
    let reopened: ReturnType<typeof createSqliteAgentControlStores> | undefined;
    try {
      const picked = binding();
      const crossed = defer();
      const dispatch = vi.fn<AgentTurnExecutor['executeTurn']>(async () => ({
        status: 'completed',
      }));
      let entered = 0;
      const resolve: AgentTurnAdmissionResolver = async () => {
        if (++entered === 2) crossed.resolve();
        await crossed.promise;
        return { binding: picked, executor: executor(picked, dispatch) };
      };
      const [one, two] = await Promise.all([
        service(firstStore, resolve).startTurn(owner, start),
        service(secondStore, resolve).startTurn(owner, start),
      ]);
      await Promise.all([one.outcomePromise, two.outcomePromise]);
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(two.turn.turnId).toBe(one.turn.turnId);
      expect(two.turn.streamId).toBe(one.turn.streamId);
      expect((await firstStore.turns.getTurn(one.turn.turnId))?.admission).toEqual(picked);
      firstStore.close();
      secondStore.close();
      reopened = createSqliteAgentControlStores({ path });
      const mustNotResolve = vi.fn<AgentTurnAdmissionResolver>();
      const replay = await service(reopened, mustNotResolve).startTurn(owner, start);
      expect(replay.turn).toMatchObject({
        turnId: one.turn.turnId,
        status: 'completed',
        admission: picked,
      });
      expect(mustNotResolve).not.toHaveBeenCalled();
    } finally {
      if (reopened === undefined) {
        firstStore.close();
        secondStore.close();
      }
      reopened?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reconciles an orphaned SQLite intent and enforces its persisted grant when reopened without a resolver', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vict-turn-interruption-'));
    const path = join(dir, 'control.db');
    const picked = binding();
    try {
      const first = createSqliteAgentControlStores({ path });
      let turnId: string;
      try {
        const interrupted = {
          ...first,
          turns: {
            ...first.turns,
            async startTurn(): Promise<never> {
              throw new Error('fixture interruption before dispatch');
            },
          },
        };
        const dispatch = vi.fn<AgentTurnExecutor['executeTurn']>();
        const turns = service(interrupted, () => ({
          binding: picked,
          executor: executor(picked, dispatch),
        }));
        await expect(turns.startTurn(owner, start)).rejects.toThrow(
          'fixture interruption before dispatch',
        );
        expect(dispatch).not.toHaveBeenCalled();
        const records = await first.turns.listTurns();
        expect(records).toHaveLength(1);
        expect(records[0]).toMatchObject({ status: 'intent', admission: picked });
        turnId = records[0]!.turnId;
      } finally {
        first.close();
      }
      const reopened = createSqliteAgentControlStores({ path });
      try {
        const legacy = service(reopened, undefined, {
          agentProfileVersion: 'legacy',
          executeTurn: async () => ({ status: 'completed' }),
        });
        // The absence of a resolver must never bypass a persisted grant.
        await expect(
          legacy.recordToolInvocationIntent({
            turnId,
            actorId: owner.actorId,
            toolCallId: 'fixture-call',
            toolName: 'read',
            capabilityId: 'not-on-the-grant',
            capabilityRevision: '1',
            effect: 'read',
            argDigest: 'digest',
            argumentSummary: 'opaque',
          }),
        ).rejects.toMatchObject({ code: 'VICT_TURN_TOOL_DENIED' });
        const mustNotResolve = vi.fn<AgentTurnAdmissionResolver>();
        const restarted = service(reopened, mustNotResolve);
        await expect(restarted.reconcileAfterRestart()).resolves.toMatchObject({
          cancelled: 0,
          failed: 1,
        });
        const replay = await restarted.startTurn(owner, start);
        expect(replay.turn).toMatchObject({
          turnId,
          status: 'failed',
          errorCode: 'VICT_TURN_INTERRUPTED',
          admission: picked,
        });
        expect(mustNotResolve).not.toHaveBeenCalled();
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('opens a schema-11 database without fabricating legacy turn provenance', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vict-agent-turn-legacy-'));
    const path = join(dir, 'control.db');
    try {
      const db = new DatabaseSync(path);
      try {
        runMigrations(db, {
          migrations: SCHEMA_MIGRATIONS.filter((migration) => migration.version <= 11),
        });
        const timestamp = new Date(0).toISOString();
        db.prepare(
          `INSERT INTO vict_agent_turn (
          turn_id, stream_id, thread_id, actor_id, agent_profile_version,
          activation_version, application_release_version, input_summary,
          status, created_at, updated_at, terminal_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        ).run(
          'turn-legacy',
          'stream-legacy',
          'thread-legacy',
          owner.actorId,
          'profile-legacy',
          null,
          'release-legacy',
          'user-input:length=4',
          'completed',
          timestamp,
          timestamp,
          timestamp,
        );
      } finally {
        db.close();
      }
      const migrated = createSqliteAgentControlStores({ path });
      try {
        const legacy = await migrated.turns.getTurn('turn-legacy');
        expect(legacy).toMatchObject({
          status: 'completed',
          applicationReleaseVersion: 'release-legacy',
        });
        expect(legacy).not.toHaveProperty('admission');
        expect(legacy).not.toHaveProperty('admissionRequestDigest');
      } finally {
        migrated.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('preserves legacy start semantics and refuses dynamic selection without a resolver', async () => {
    const stores = createInMemoryAgentControlStores();
    const pinned = binding();
    const legacy = vi.fn<AgentTurnExecutor['executeTurn']>(async () => ({ status: 'completed' }));
    const turns = service(stores, undefined, {
      agentProfileVersion: pinned.agentProfileVersion,
      executeTurn: legacy,
    });
    const turn = await turns.startTurn(owner, { threadId: start.threadId, input: 'fixture' });
    await turn.outcomePromise;
    expect(turn.turn).not.toHaveProperty('admission');
    expect(legacy).toHaveBeenCalledTimes(1);
    await expect(turns.startTurn(owner, { ...start, selectionId: 'a' })).rejects.toMatchObject({
      code: 'VICT_TURN_ADMISSION_UNAVAILABLE',
    });
    expect(legacy).toHaveBeenCalledTimes(1);
    const withUntrustedRelease = await turns.startTurn(owner, {
      ...start,
      applicationReleaseVersion: 'forged-hint',
    });
    expect(withUntrustedRelease.turn.applicationReleaseVersion).toBeUndefined();
    await withUntrustedRelease.outcomePromise;
    const directAnnotation = await turns.startTurn(owner, {
      threadId: start.threadId,
      input: 'trusted fixture',
      applicationReleaseVersion: 'direct-host-release',
    });
    expect(directAnnotation.turn.applicationReleaseVersion).toBe('direct-host-release');
    await directAnnotation.outcomePromise;
  });
});

describe('one-turn exact file references', () => {
  const fileA={fileId:'3e39ff87-82b6-4a75-be8b-811dbada8201',revision:'80cf6f89-8e8f-4596-9949-ffcd754ed333'};
  const fileB={fileId:'ba5bc804-7646-41ff-a68a-5731de9c83bf',revision:'9c322eb0-22c3-4dae-89c2-15da5963ce3c'};
  const newerA={...fileA,revision:'c073d395-e234-46df-b3a5-bd9225089d81'};
  it('pins ordered refs in durable admission and refuses a changed replay without dispatch',async()=>{
    const stores=createInMemoryAgentControlStores();
    const captured=vi.fn<AgentTurnExecutor['executeTurn']>(async command=>{
      expect(await stores.turns.getTurn(command.turnId)).toMatchObject({admission:{fileRefs:[fileA,fileB]}});
      return {status:'completed'};
    });
    const turns=service(stores,({selectors})=>{
      expect(Object.isFrozen(selectors.fileRefs)).toBe(true);
      expect(Object.isFrozen(selectors.fileRefs?.[0])).toBe(true);
      const pin={...binding(),allowedTools:[],fileRefs:selectors.fileRefs};
      return {binding:pin,executor:executor(pin,captured)};
    });
    const first=await turns.startTurn(owner,{...start,fileRefs:[{...fileA},{...fileB}]});
    expect((await first.outcomePromise).status).toBe('completed');
    expect((await turns.startTurn(owner,{...start,fileRefs:[fileA,fileB]})).turn.turnId).toBe(first.turn.turnId);
    expect(first.turn.admission?.fileRefs).toEqual([fileA,fileB]);
    for(const fileRefs of [[fileB,fileA],[newerA,fileB],undefined]){
      await expect(turns.startTurn(owner,{...start,fileRefs})).rejects.toMatchObject({code:'VICT_COMMAND_IDEMPOTENCY_CONFLICT'});
    }
    expect(captured).toHaveBeenCalledTimes(1);
  });
  it('rejects malformed, leaked or mismatched refs before any durable turn or effect',async()=>{
    const stores=createInMemoryAgentControlStores();
    const run=vi.fn<AgentTurnExecutor['executeTurn']>();
    let pin:AgentTurnAdmissionBinding={...binding(),allowedTools:[],fileRefs:[newerA]};
    const resolve=vi.fn<AgentTurnAdmissionResolver>(()=>({binding:pin,executor:executor(pin,run)}));
    const turns=service(stores,resolve);
    for(const fileRefs of [[],[fileA,fileA],[{...fileA,bytes:'must not pass'}],[{...fileA,revision:'latest'}]]){
      await expect(turns.startTurn(owner,{...start,fileRefs})).rejects.toMatchObject({code:'VICT_TURN_FILE_SELECTION_INVALID'});
    }
    expect(resolve).not.toHaveBeenCalled();
    await expect(turns.startTurn(owner,{...start,fileRefs:[fileA]})).rejects.toMatchObject({code:'VICT_TURN_ADMISSION_STALE'});
    await expect(turns.startTurn(owner,start)).rejects.toMatchObject({code:'VICT_TURN_ADMISSION_STALE'});
    pin={...binding(),fileRefs:[fileA]};
    await expect(turns.startTurn(owner,{...start,fileRefs:[fileA]})).rejects.toMatchObject({code:'VICT_TURN_ADMISSION_INVALID'});
    expect(run).not.toHaveBeenCalled();
    expect(await stores.turns.listTurns()).toEqual([]);
  });
});

describe('opaque provider model identifiers in trusted admission', () => {
  it('preserves model tildes but does not widen generic identifiers or accept controls, spaces or overlong vendor IDs', async () => {
    const stores = createInMemoryAgentControlStores();
    const modelId = '~anthropic/claude-sonnet-latest';
    const valid = { ...binding(), modelId };
    let selected = valid;
    const run = vi.fn<AgentTurnExecutor['executeTurn']>(async ({ admission }) => {
      expect(admission?.modelId).toBe(modelId);
      return { status: 'completed' };
    });
    const turns = service(stores, () => ({ binding: selected, executor: executor(selected, run) }));
    const { turn, outcomePromise } = await turns.startTurn(owner, start);
    await outcomePromise;
    expect((await stores.turns.getTurn(turn.turnId))?.admission?.modelId).toBe(modelId);

    const invalid = [
      { providerId: 'provider~a' },
      { providerConnectionId: 'connection~a' },
      { selectionId: 'selection~a' },
      { allowedTools: [{ capabilityId: 'fixture.read~a', capabilityRevision: '1' }] },
      ...['', 'a~b c', 'a~b\u0000', 'a~b\n', 'a~b?', '~'.repeat(129)].map((modelId) => ({ modelId })),
    ];
    for (const [index, patch] of invalid.entries()) {
      selected = { ...valid, ...patch };
      await expect(turns.startTurn(owner, { ...start, idempotencyKey: 'bad-' + index }))
        .rejects.toMatchObject({ code: 'VICT_TURN_ADMISSION_INVALID' });
    }
    expect(run).toHaveBeenCalledTimes(1);
    expect(await stores.turns.listTurns()).toHaveLength(1);
  });
});
