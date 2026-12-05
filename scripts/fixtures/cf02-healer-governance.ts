import { randomUUID } from 'node:crypto';
import { ControlPlaneService, type ChangeSetSimulator } from '@victframework/control';
import {
  AgentStreamHub,
  changeSetOperationIdentity,
  createInMemoryStores,
  VictControlError,
  type AuthenticatedActorContext,
} from '@victframework/runtime';
import { createSqliteAgentControlStores } from '@victframework/store-sqlite';
import {
  createLocalTestAuthenticator,
  createServerAuthenticator,
  createVictHttpServer,
  listenVictHttpServer,
  VictCommandService,
  type DraftOperatorPort,
  type ServerActorContext,
} from '@victframework/server';
import {
  createHealerHostSlot,
  prepareHealerMount,
  HEALER_GRAPH_ID,
  type HealerMountedHost,
  type HealerSurface,
  type HealerWorkerPort,
} from './cf02-healer-runtime.ts';

const evidenceResource = 'cf02.healer.run-evidence';
const exerciseResource = 'cf02.healer.exercise';
const fixtureActor = 'cf02-exercise-agent';
const reviewActor = 'cf02-reviewer';
const installActor = 'cf02-installer';
const foreignActor = 'cf02-unrelated-agent';

type Installation<In, Out> = Readonly<{
  generation: string;
  releaseVersion: string;
  selectionRevision: number;
  host: HealerMountedHost<In, Out>;
}>;
type Candidate<In, Out> = Awaited<ReturnType<typeof prepareHealerMount<In, Out>>>;
type ReconciledDraft<In, Out> = Readonly<{
  base: Pick<Installation<In, Out>, 'generation' | 'releaseVersion' | 'selectionRevision'>;
  mounted: Candidate<In, Out>;
  editDigest: string;
}>;

function denial(): never {
  throw new VictControlError('VICT_ACTOR_SCOPE_DENIED', 'Synthetic evidence authority denied.');
}
function invalid(): never {
  throw new VictControlError(
    'VICT_COMMAND_FIELD_INVALID',
    'Only closed synthetic fields are allowed.',
  );
}
function stale(): never {
  throw new VictControlError(
    'VICT_CONTROL_BASE_STALE',
    'The installed fixture occurrence changed.',
  );
}
const token = () => randomUUID().replaceAll('-', '');
const permittedRooms = new Set(['failing', 'repaired', 'disabled', 'unrelated']);
const bounded = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(v);

function exact(data: unknown, keys: string[]): data is Record<string, unknown> {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return false;
  const proto = Object.getPrototypeOf(data);
  if (proto !== Object.prototype && proto !== null) return false;
  const desc = Object.getOwnPropertyDescriptors(data);
  return (
    Reflect.ownKeys(desc).length === keys.length &&
    keys.every((k) => !!desc[k]?.enumerable && Object.hasOwn(desc[k]!, 'value'))
  );
}

/** A successful render, terminal workflow, or claimed approval is insufficient. */
export function passedHealerCandidate(
  run: Awaited<ReturnType<HealerMountedHost<unknown, unknown>['exercise']>>,
  activationVersion: string,
): boolean {
  const stages = run.trace.flatMap((event) =>
    event.type === 'node.completed' ? [event.nodeId] : [],
  );
  const out = run.output;
  return (
    run.status === 'completed' &&
    run.graphId === HEALER_GRAPH_ID &&
    run.activationVersion === activationVersion &&
    JSON.stringify(stages) ===
      JSON.stringify(['turn-completed', 'capture', 'observation', 'publication']) &&
    out?.turn === 'settled' &&
    out.learning === 'enabled' &&
    out.capture === 'queued' &&
    out.observation === 'settled' &&
    out.code === 'NONE' &&
    out.publications === 1
  );
}

/**
 * A loopback-only synthetic operator harness. The proposing/exercising actor
 * cannot publish, select, commit or approve releases, even via other commands.
 * Approval and the serving pointer are deliberately owned by different paths.
 */
export async function startHealerGovernance<In, Out>(options: {
  sqlitePath: string;
  surface: HealerSurface<In, Out>;
  worker: HealerWorkerPort;
  renderEvidence(host: HealerMountedHost<In, Out>): Promise<{
    applicationVersion: string;
    releaseVersion: string;
    activationVersion: string;
  }>;
  register(input: {
    appId: string;
    currentInstallation: () => Installation<In, Out> | undefined;
    inspect: ReturnType<typeof createHealerHostSlot<In, Out>>['inspect'];
    prepareCandidate: (binding: 'offline-fixture') => Promise<Candidate<In, Out>>;
  }): {
    port: DraftOperatorPort;
    candidate(
      actor: ServerActorContext,
      digest: string,
    ): Promise<ReconciledDraft<In, Out> | undefined>;
  };
}) {
  const appId = options.surface.plan.applicationId;
  const stores = createSqliteAgentControlStores({ path: options.sqlitePath });
  const slot = createHealerHostSlot<In, Out>(appId);
  let active: Installation<In, Out> | undefined;
  let pending: ReconciledDraft<In, Out> | undefined;
  const receipts: Readonly<Record<string, unknown>>[] = [];
  const operations = new Map<string, Promise<Readonly<Record<string, unknown>>>>();
  const verifiedSimulation = new Map<
    string,
    Readonly<{
      contentHash: string;
      operationDigest: string;
      releaseVersion: string;
      activationVersion: string;
      workerRunId: string;
      policyRevision: string;
      publications: 1;
    }>
  >();
  const reviewToken = token();
  const exerciseToken = token();
  const unrelatedToken = token();
  const installerToken = token();
  let http: ReturnType<typeof createVictHttpServer> | undefined;
  try {
    for (const entry of [
      { actorId: fixtureActor, roles: ['developer', 'operator'] },
      { actorId: foreignActor, roles: ['developer', 'operator'] },
      { actorId: reviewActor, roles: ['approver'] },
      { actorId: installActor, roles: ['administrator'] },
    ] as const) {
      await stores.actors.upsert({
        actorId: entry.actorId,
        roles: [...entry.roles],
        status: 'active',
        createdAt: 1,
      });
    }

    const resolve = createServerAuthenticator({
      directory: stores.actors,
      authenticator: createLocalTestAuthenticator({
        [exerciseToken]: fixtureActor,
        [reviewToken]: reviewActor,
        [installerToken]: installActor,
        [unrelatedToken]: foreignActor,
      }),
    });
    const scoped = async (value: string | undefined): Promise<ServerActorContext> => {
      const actor = await resolve.resolve(value);
      if (actor.actorId === installActor || actor.actorId === reviewActor) return actor;
      const allowed = new Set([
        'app.data.read',
        'app.data.write',
        'release.read',
        'run.read',
        'changeset.read',
        'changeset.propose',
        'changeset.revise',
      ]);
      return Object.freeze({
        ...actor,
        scopes: Object.freeze(actor.scopes.filter((scope) => allowed.has(scope))),
      });
    };
    const installContext: AuthenticatedActorContext = await scoped(installerToken);
    const currentInstallation = () => active;
    const bind = options.register({
      appId,
      currentInstallation,
      inspect: slot.inspect,
      prepareCandidate: (observerBinding) =>
        prepareHealerMount({
          deploymentRef: 'healer-candidate-' + randomUUID(),
          worker: options.worker,
          surface: options.surface,
          observerBinding,
        }),
    });

    const simulator: ChangeSetSimulator = {
      simulatorId: 'cf02.healer.installed-candidate',
      async simulate({ record, operationIdentities }) {
        const draft = pending;
        const op = record.operations[0];
        let passes = false;
        if (
          draft &&
          active &&
          record.base.subjectId === appId &&
          record.base.expectedVersion === draft.base.releaseVersion &&
          record.base.expectedSelectionRevision === draft.base.selectionRevision &&
          active.generation === draft.base.generation &&
          record.operations.length === 1 &&
          op?.kind === 'select-release' &&
          op.applicationId === appId &&
          op.releaseVersion === draft.mounted.host.release.releaseVersion
        ) {
          const candidate = draft.mounted.host;
          const rendered = await options.renderEvidence(candidate);
          const operationDigest = operationIdentities[0];
          if (
            operationDigest &&
            active?.generation === draft.base.generation &&
            pending === draft &&
            rendered.applicationVersion === draft.mounted.plan.applicationVersion &&
            rendered.releaseVersion === op.releaseVersion &&
            rendered.activationVersion === candidate.activationVersion
          ) {
            // Exact candidate, real archived workflow, isolated test room.
            // Same logical request on rerun; no exercise through live serving.
            const run = await candidate.exercise({
              room: 'candidate-check',
              requestKey: 'preapproval-verification',
            });
            const output = run.output;
            if (
              output &&
              passedHealerCandidate(run, candidate.activationVersion) &&
              active?.generation === draft.base.generation &&
              pending === draft
            ) {
              verifiedSimulation.set(
                record.contentHash,
                Object.freeze({
                  contentHash: record.contentHash,
                  operationDigest,
                  releaseVersion: op.releaseVersion,
                  activationVersion: run.activationVersion,
                  workerRunId: run.runId,
                  policyRevision: output.policyRevision,
                  publications: 1,
                }),
              );
              passes = true;
            }
          }
        }
        return {
          outcome: passes ? 'passed' : 'blocked',
          operations: operationIdentities.map((operationDigest, operationIndex) => ({
            operationDigest,
            operationIndex,
            outcome: passes ? 'applied' : 'blocked',
            ...(passes ? {} : { code: 'VICT_CONTROL_OPERATION_INVALID' }),
          })),
        };
      },
    };
    const id = () => 'healer-' + randomUUID();
    const control = new ControlPlaneService({
      stores,
      catalog: createInMemoryStores().catalog,
      simulator,
      ids: { auditId: id, changesetId: id, changesetApprovalId: id, controlRunId: id },
    });

    async function release(mounted: Candidate<In, Out>) {
      const { renderer, dataAdapter, componentRegistry, selectedActivationVersion } =
        mounted.bindings;
      if (selectedActivationVersion !== mounted.host.activationVersion)
        throw Error('UNBOUND_ACTIVATION');
      return control.publishRelease(installContext, {
        applicationId: appId,
        releaseVersion: mounted.host.release.releaseVersion,
        applicationVersion: mounted.plan.applicationVersion,
        rendererIdentity: renderer.id + '@' + renderer.revision,
        componentRegistryIdentity: componentRegistry
          ? componentRegistry.registryId + '@' + componentRegistry.revision
          : 'none',
        dataAdapterIdentity: dataAdapter.id + '@' + dataAdapter.revision,
        activationBinding: selectedActivationVersion,
      });
    }
    function install(mounted: Candidate<In, Out>, selectionRevision: number) {
      const receipt = slot.publish(mounted, active?.generation ?? null);
      active = Object.freeze({ ...receipt, selectionRevision, host: mounted.host });
      return active;
    }

    const initial = await prepareHealerMount({
      deploymentRef: 'healer-initial-' + randomUUID(),
      worker: options.worker,
      surface: options.surface,
      observerBinding: 'unavailable',
    });
    const starting = await release(initial);
    const selected = await control.selectRelease(installContext, {
      applicationId: appId,
      releaseVersion: starting.releaseVersion,
    });
    install(initial, selected.selectionRevision);

    const appData = {
      async query(actor: ServerActorContext, payload: Record<string, unknown>) {
        if (actor.actorId !== fixtureActor) return denial();
        if (
          !exact(payload, ['resourceId', 'releaseVersion']) ||
          payload.resourceId !== evidenceResource ||
          !bounded(payload.releaseVersion)
        )
          return invalid();
        return { records: receipts.filter((row) => row.releaseVersion === payload.releaseVersion) };
      },
      async mutate(actor: ServerActorContext, payload: Record<string, unknown>) {
        if (actor.actorId !== fixtureActor) return denial();
        const install = active;
        if (
          !exact(payload, ['resourceId', 'releaseVersion', 'mutation']) ||
          payload.resourceId !== exerciseResource ||
          !exact(payload.mutation, ['op', 'input', 'idempotencyKey'])
        )
          return invalid();
        const { op, input, idempotencyKey } = payload.mutation;
        if (
          op !== 'exercise' ||
          !bounded(idempotencyKey) ||
          !exact(input, ['room']) ||
          typeof input.room !== 'string' ||
          !permittedRooms.has(input.room)
        )
          return invalid();
        if (!install || install.releaseVersion !== payload.releaseVersion) return stale();
        const room = input.room;
        const key = JSON.stringify([room, idempotencyKey]);
        const prior = operations.get(key);
        if (prior) return await prior;
        if (operations.size >= 24) return invalid();
        // One execution per synthetic logical case. No result includes worker
        // text or identity and no draft/selection code is reachable here.
        const task = async () => {
          const run = await install.host.exercise({ room, requestKey: idempotencyKey });
          const output = run.status === 'completed' ? run.output : undefined;
          const evidence = Object.freeze({
            room,
            reference: idempotencyKey,
            releaseVersion: install.releaseVersion,
            selectionRevision: install.selectionRevision,
            activationVersion: run.activationVersion,
            graphId: run.graphId,
            runId: run.runId,
            status: run.status,
            completedStages: run.trace.flatMap((event) =>
              event.type === 'node.completed' ? [event.nodeId] : [],
            ),
            ...(output
              ? {
                  turn: output.turn,
                  learning: output.learning,
                  policyRevision: output.policyRevision,
                  capture: output.capture,
                  observation: output.observation,
                  code: output.code,
                  publications: output.publications,
                }
              : { code: 'HEALER_RUN_UNAVAILABLE' }),
          });
          receipts.push(evidence);
          return evidence;
        };
        const inFlight = task();
        operations.set(key, inFlight);
        return await inFlight;
      },
    };

    http = createVictHttpServer({
      stores,
      auth: { resolve: scoped },
      draftOperator: bind.port,
      commandService: new VictCommandService({ stores, controlPlane: control, appData }),
      hub: new AgentStreamHub({ ledger: stores.streamLedger, clock: Date.now }),
    });
    const port = await listenVictHttpServer(http);

    return {
      endpoint: 'http://127.0.0.1:' + port,
      inspect: slot.inspect,
      currentHost: slot.currentHost,
      currentInstallation,
      reviewedCandidate: (contentHash: string) => verifiedSimulation.get(contentHash),
      exerciseToken,
      unrelatedToken,
      reviewToken,
      installerToken,
      async stageAppliedDraft(editDigest: string) {
        const draft = await bind.candidate(await scoped(exerciseToken), editDigest);
        if (
          !draft ||
          draft.editDigest !== editDigest ||
          !active ||
          draft.base.generation !== active.generation ||
          draft.base.releaseVersion !== active.releaseVersion ||
          draft.base.selectionRevision !== active.selectionRevision
        )
          return stale();
        const published = await release(draft.mounted);
        if (active?.generation !== draft.base.generation) return stale();
        pending = draft;
        return published.releaseVersion;
      },
      async adoptCommitted(changesetId: string) {
        const draft = pending;
        const base = active;
        if (!draft || !base || draft.base.generation !== base.generation) return stale();
        const record = await stores.control.getChangeSet(changesetId);
        const op = record?.operations[0];
        if (
          record?.status !== 'committed' ||
          record.riskClass !== 'medium' ||
          !record.validation ||
          !record.simulation ||
          record.operations.length !== 1 ||
          record.base.subjectId !== appId ||
          record.base.expectedVersion !== base.releaseVersion ||
          record.base.expectedSelectionRevision !== base.selectionRevision ||
          op?.kind !== 'select-release' ||
          op.applicationId !== appId ||
          op.releaseVersion !== draft.mounted.host.release.releaseVersion
        )
          return denial();
        const digest = changeSetOperationIdentity({
          changesetId,
          operation: op,
          operationIndex: 0,
          contentHash: record.contentHash,
        });
        const checked = verifiedSimulation.get(record.contentHash);
        if (
          !checked ||
          checked.operationDigest !== digest ||
          checked.releaseVersion !== op.releaseVersion ||
          checked.activationVersion !== draft.mounted.host.activationVersion
        )
          return denial();
        const opReceipts = await stores.control.listOperationReceipts(changesetId);
        if (
          opReceipts.length !== 1 ||
          opReceipts[0]?.operationDigest !== digest ||
          opReceipts[0]?.state !== 'applied'
        )
          return denial();
        const head = (await stores.control.listReleaseSelections(appId)).at(-1);
        if (
          active !== base ||
          pending !== draft ||
          head?.operationId !== digest ||
          head.releaseVersion !== op.releaseVersion ||
          head.selectionRevision !== base.selectionRevision + 1
        )
          return stale();
        return install(draft.mounted, head.selectionRevision);
      },
      async close() {
        try {
          await http?.close();
        } finally {
          stores.close();
        }
      },
    };
  } catch (error) {
    try {
      await http?.close();
    } finally {
      stores.close();
    }
    throw error;
  }
}
