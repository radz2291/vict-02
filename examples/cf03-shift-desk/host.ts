import { createHash, timingSafeEqual } from 'node:crypto';
import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  createComponentRegistry,
  createNativeApplicationHost,
  createNativeScheduleRunner,
  prepareNativeApplicationAssembly,
  type ApplicationRenderer,
  type NativeApplicationMount,
} from '@victframework/application';
import { createSqliteApplicationData } from '@victframework/appdata-sqlite';
import {
  createRuntime,
  readDescriptionDefault,
  readDescriptionActivation,
} from '@victframework/runtime';
import { checked } from '@victframework/scaffolder/composite';
import { APPLICATION_RELEASE_SCHEMA, defineGraph } from '@victframework/sdk';
import { createSqliteStores } from '@victframework/store-sqlite';
import { openOfflineAgent, type ShiftAgentTurnReceipt } from './agent.js';
import {
  contracts,
  deskRow,
  nativeOptions,
  occurrenceInput,
  recordId,
  reminderRow,
} from './contracts.js';

type Role = 'editor' | 'viewer' | 'scheduler';
export type BrowserRole = Exclude<Role, 'scheduler'>;
type HostContext = Role | undefined;
type ScheduleContext = { token?: string; internal?: symbol };
type Source = 'original' | 'changed' | 'invalid' | 'missing-provider';

const editGrant = 'shift.desk.edit';
const writeGrant = 'shift.follow-up.run';
const tickGrant = 'shift.clock.tick';
const capabilityId = 'shift.follow-up';
const knownSessions = Object.freeze({
  editor: { actor: 'shift.editor', permissions: [editGrant] },
  viewer: { actor: 'shift.viewer', permissions: [] },
  scheduler: { actor: 'shift.scheduler', permissions: [writeGrant] },
});
const reader = { permissions: [], effect: 'read' } as const;
const producer = Object.freeze({ id: 'shift.local-clock', revision: '1' });
const validSource = (source: string): source is Source =>
  source === 'original' ||
  source === 'changed' ||
  source === 'invalid' ||
  source === 'missing-provider';
const sameSecret = (actual: string | undefined, expected: string | undefined) => {
  if (!actual || !expected) return false;
  const a = Buffer.from(actual),
    b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};

export async function startShiftDesk({
  sourceRoot,
  dataDir,
  renderer,
  fixtureKey,
  now: initialNow,
}: {
  sourceRoot: string;
  dataDir: string;
  renderer: ApplicationRenderer;
  fixtureKey?: string;
  now?: () => Date;
}) {
  const initial = checked(sourceRoot, nativeOptions);
  const firstGraph = initial.candidate.assembly.workflows[0];
  if (!firstGraph) throw Error('SHIFT_WORKFLOW_REQUIRED');
  const registry = createComponentRegistry('shift.svelte', '1');
  const host = createNativeApplicationHost<HostContext>({
    appId: initial.plan.applicationId,
    alias: 'shift.local',
    graphIds: [firstGraph.id],
    authorize: (context) => (context === undefined ? undefined : knownSessions[context]),
  });
  const db = new DatabaseSync(join(dataDir, 'occurrences.sqlite'));
  db.exec(
    'CREATE TABLE IF NOT EXISTS occurrences (occurrence_key TEXT PRIMARY KEY, app_id TEXT NOT NULL, schedule_id TEXT NOT NULL, scheduled_at TEXT NOT NULL)',
  );
  const claim = db.prepare(
    'INSERT OR IGNORE INTO occurrences(occurrence_key,app_id,schedule_id,scheduled_at) VALUES (?,?,?,?)',
  );
  const internalClock = Symbol('trusted local clock');
  let fixedTime: Date | undefined;
  const now = () => fixedTime ?? initialNow?.() ?? new Date();
  const tickRunner = createNativeScheduleRunner<ScheduleContext, HostContext>({
    host,
    claimStore: {
      async claim({ occurrenceKey, appId, scheduleId, scheduledAt }) {
        return claim.run(occurrenceKey, appId, scheduleId, scheduledAt).changes === 1;
      },
    },
    authorizeTick(context) {
      return context.internal === internalClock || sameSecret(context.token, fixtureKey)
        ? { producer, permissions: [tickGrant], dispatchContext: 'scheduler' }
        : undefined;
    },
    now,
  });

  const dataAdapter = createSqliteApplicationData({
    path: join(dataDir, 'records.sqlite'),
    resources: initial.candidate.resourceDefinitions,
    contracts,
  });
  async function readDesk() {
    const result = await dataAdapter.query(
      { resourceId: 'shift_desk', op: 'get', id: recordId },
      reader,
    );
    const parsed = deskRow.parse(result.ok ? result.row : undefined);
    if (!parsed.ok) throw Error('SHIFT_DESK_UNAVAILABLE');
    return parsed.value;
  }
  const closers: Array<() => Promise<void>> = [];
  const agentReceipts = new Map<string, ShiftAgentTurnReceipt>();
  async function close() {
    await Promise.allSettled(closers.splice(0).map((closeOne) => closeOne()));
    dataAdapter.close();
    db.close();
  }
  async function candidateSource(source: Source) {
    if (source === 'original') return sourceRoot;
    const copy = await mkdtemp(join(dataDir, 'candidate-yaml-'));
    await cp(sourceRoot, copy, {
      recursive: true,
      filter: (from) =>
        from === sourceRoot || basename(from) === 'declarations' || from.endsWith('.yaml'),
    });
    const file = join(copy, 'declarations', 'follow-up.yaml');
    const original = await readFile(file, 'utf8');
    if (!original.includes('intervalSeconds: 3600') || !original.includes('kind: utc-interval'))
      throw Error('SHIFT_FIXTURE_SOURCE_CHANGED');
    await writeFile(
      file,
      source === 'changed'
        ? original.replace('intervalSeconds: 3600', 'intervalSeconds: 60')
        : source === 'missing-provider'
          ? original.replaceAll(
              "{ id: shift.read-desk, revision: '1' }",
              "{ id: shift.read-desk, revision: '99' }",
            )
          : original.replace('kind: utc-interval', 'kind: unsupported-external-hook'),
    );
    return copy;
  }
  async function publishSource(source: Source, expectedGeneration: string | null) {
    const compiled = checked(await candidateSource(source), nativeOptions);
    const { workflows, agents, triggers, contractRefs, capabilityRefs } =
      compiled.candidate.assembly;
    const workflow = workflows[0];
    const workflowAgent = workflow?.agent;
    const profile = agents.find(
      ({ id, revision }) => workflowAgent?.id === id && workflowAgent.revision === revision,
    );
    if (
      workflows.length !== 1 ||
      agents.length !== 1 ||
      !workflow ||
      !profile ||
      !workflowAgent ||
      workflow.id !== firstGraph?.id
    )
      throw Error('SHIFT_MOUNT_SCOPE');
    // Runtime selection for a staged YAML candidate is deliberately private.
    // Its catalog is not the selected application's catalog.
    const work = await mkdtemp(join(dataDir, 'mount-'));
    const stores = createSqliteStores({ path: join(work, 'runtime.sqlite') });
    const agent = await openOfflineAgent({
      dataDir: work,
      profile,
      readDesk: async () => ({ status: (await readDesk()).status }),
    });
    const runtime = createRuntime({
      stores,
      authority: { grants: [writeGrant] },
      clock: { now: () => now().getTime() },
    });
    const closeOne = async () => {
      await Promise.allSettled([stores.dispose(), agent.close()]);
    };
    try {
      runtime.registerCapability({
        id: capabilityId,
        revision: '1',
        effect: 'write',
        idempotency: 'keyed',
        permissions: [writeGrant],
        input: occurrenceInput,
        output: reminderRow,
        async invoke({ occurrenceKey, scheduledAt }) {
          const rowBefore = await readDesk();
          const agentResult = await agent.run({ requestId: occurrenceKey });
          const tool = agentResult.toolInvocations[0];
          if (
            agentResult.toolInvocations.length !== 1 ||
            agentResult.readCount !== 1 ||
            agentResult.modelAttemptedOutOfEnvelopeTool ||
            agentResult.status !== 'completed' ||
            agentResult.profileVersion !== agent.profileVersion ||
            tool?.capabilityId !== 'shift.read-desk' ||
            tool.capabilityRevision !== '1' ||
            tool.status !== 'completed'
          )
            throw Error('SHIFT_AGENT_TOOL_UNPROVEN');
          const id = createHash('sha256').update(occurrenceKey).digest('hex');
          const created = await dataAdapter.mutate(
            {
              resourceId: 'shift_reminders',
              op: 'create',
              idempotencyKey: id,
              input: { id, scheduledAt, status: rowBefore.status },
            },
            { permissions: [writeGrant], effect: 'write' },
          );
          if (!created.ok) throw Error('SHIFT_REMINDER_CREATE_FAILED');
          const parsed = reminderRow.parse(created.row);
          if (!parsed.ok) throw Error('SHIFT_REMINDER_ROW_FAILED');
          if (agentReceipts.size >= 64) agentReceipts.delete(agentReceipts.keys().next().value!);
          agentReceipts.set(occurrenceKey, agentResult);
          return parsed.value;
        },
      });
      const activated = await runtime.activate(defineGraph(workflow.graph));
      if (!activated.ok) throw Error('SHIFT_NATIVE_ACTIVATION_REFUSED');
      const plan = compiled.plan;
      const version = activated.activationVersion;
      const mount: NativeApplicationMount = {
        deploymentRef: 'shift.fixture',
        plan,
        releaseManifest: {
          schema: APPLICATION_RELEASE_SCHEMA,
          applicationId: plan.applicationId,
          applicationRevision: plan.applicationRevision,
          applicationVersion: plan.applicationVersion,
          renderer: { id: renderer.id, revision: renderer.revision },
          dataAdapter: { id: dataAdapter.id, revision: dataAdapter.revision },
          components: registry.identity(),
          victCompatibility: '^0.1.0',
          activation: { kind: 'reference', activationVersion: version },
        },
        renderer,
        componentRegistry: registry,
        dataAdapter,
        contracts,
        workflows: [
          {
            actionId: workflow.actionId,
            graphId: workflow.id,
            activationVersion: version,
            runtime,
            catalog: stores.catalog,
          },
        ],
        runtime: {
          readSelection: (id) => readDescriptionDefault(stores.catalog, id),
          async readActivationIdentity(activationVersion) {
            const structure = await readDescriptionActivation(stores.catalog, activationVersion);
            return (
              structure && {
                graphId: structure.graphId,
                activationVersion: structure.activationVersion,
                structure,
              }
            );
          },
        },
      };
      const mounted = prepareNativeApplicationAssembly({
        mount,
        schedules: triggers,
        contractRefs,
        capabilityRefs,
        workflowAgent,
        agentActivation: agent.activation,
        agentProfiles: [
          { id: profile.id, revision: profile.revision, profileVersion: agent.profileVersion },
        ],
      });
      const selected = await host.publish(mounted, expectedGeneration);
      closers.push(closeOne);
      return selected;
    } catch (error) {
      await closeOne();
      throw error;
    }
  }
  try {
    const existing = await dataAdapter.query(
      { resourceId: 'shift_desk', op: 'get', id: recordId },
      reader,
    );
    if (!existing.ok && existing.code !== 'DATA_UNKNOWN_IDENTITY')
      throw Error('SHIFT_DESK_SEED_READ');
    if (!existing.ok || !existing.row) {
      const seeded = await dataAdapter.mutate(
        {
          resourceId: 'shift_desk',
          op: 'create',
          input: { id: recordId, status: 'Awaiting update' },
        },
        { permissions: ['shift.seed'], effect: 'write' },
      );
      if (!seeded.ok) throw Error('SHIFT_DESK_SEED');
    }
    await publishSource('original', null);
    return {
      host,
      close,
      async view() {
        const [desk, reminders] = await Promise.all([
          readDesk(),
          dataAdapter.query({ resourceId: 'shift_reminders', op: 'list', limit: 40 }, reader),
        ]);
        if (!reminders.ok) throw Error('SHIFT_REMINDERS_UNAVAILABLE');
        return { desk, reminders: reminders.rows ?? [] };
      },
      owned(token: string | undefined) {
        return sameSecret(token, fixtureKey);
      },
      tick: (request: Parameters<typeof tickRunner.tick>[0], token: string | undefined) =>
        tickRunner.tick(request, { ...(token === undefined ? {} : { token }) }),
      async tickInternal() {
        const active = host.current();
        if (!active?.assembly) return;
        for (const schedule of active.assembly.schedules) {
          const interval = schedule.intervalSeconds * 1000;
          const scheduledAt = new Date(
            Math.floor(now().getTime() / interval) * interval,
          ).toISOString();
          await tickRunner.tick(
            {
              generation: active.generation,
              scheduleId: schedule.id,
              scheduleRevision: schedule.revision,
              scheduledAt,
            },
            { internal: internalClock },
          );
        }
      },
      async proofControl(token: string | undefined, command: Record<string, unknown>) {
        if (!sameSecret(token, fixtureKey)) return { ok: false, code: 'SHIFT_CONTROL_DENIED' };
        const active = host.current();
        if (!active) return { ok: false, code: 'SHIFT_CONTROL_UNAVAILABLE' };
        if (command.kind === 'clock' && typeof command.now === 'string') {
          const time = new Date(command.now);
          if (!Number.isFinite(time.getTime()) || time.toISOString() !== command.now)
            return { ok: false, code: 'SHIFT_CLOCK_INVALID' };
          fixedTime = time;
          return { ok: true };
        }
        if (
          command.kind === 'select' &&
          typeof command.source === 'string' &&
          validSource(command.source)
        ) {
          try {
            const selected = await publishSource(command.source, active.generation);
            return { ok: true, selection: selected };
          } catch {
            return { ok: false, code: 'SHIFT_CANDIDATE_REFUSED' };
          }
        }
        if (command.kind === 'agent-receipt' && typeof command.occurrenceKey === 'string') {
          const receipt = agentReceipts.get(command.occurrenceKey);
          return receipt
            ? { ok: true, receipt }
            : { ok: false, code: 'SHIFT_AGENT_RECEIPT_MISSING' };
        }
        return { ok: false, code: 'SHIFT_CONTROL_UNKNOWN' };
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
