import {
  compileApplicationRelease,
  createLocalDescriptionSlot,
  type ApplicationPlan,
  type CompileReleaseContext,
  type FrozenApplicationRelease,
  type LocalMountedApplication,
} from '@victframework/application';
import {
  createInMemoryStores,
  type RunResult,
  createRuntime,
  readDescriptionActivation,
  readDescriptionDefault,
} from '@victframework/runtime';
import {
  APPLICATION_RELEASE_SCHEMA,
  defineCapability,
  defineContract,
  type ApplicationGraphDefinition,
  type ApplicationRelease,
} from '@victframework/sdk';

export const HEALER_GRAPH_ID = 'g.cf02.healer.learning';
export const HEALER_OBSERVE_CAPABILITY = 'cf02.healer.observe';
export type ObserverBinding = 'unavailable' | 'offline-fixture';

// Fixture aliases only. The worker maps these to actor/room/job/native identities
// privately. No transcript, learned text or driver output crosses this port.
export type HealerRequest = Readonly<{ room: string; requestKey: string }>;
type TurnReceipt = Readonly<{ turn: 'settled' }>;
type CaptureReceipt =
  | Readonly<{ learning: 'enabled'; policyRevision: string; capture: 'queued' }>
  | Readonly<{ learning: 'disabled'; policyRevision: string; capture: 'intentionally-disabled' }>;
type ObserveReceipt =
  | Readonly<{ observation: 'blocked'; code: 'MEMORY_MODEL_CONFIGURATION_INVALID' }>
  | Readonly<{ observation: 'settled'; code: 'NONE' }>;
type PublicationReceipt = Readonly<{ publications: number }>;

export interface HealerWorkerPort {
  turn(input: HealerRequest): Promise<TurnReceipt>;
  capture(input: HealerRequest): Promise<CaptureReceipt>;
  observe(input: HealerRequest & { readonly binding: ObserverBinding }): Promise<ObserveReceipt>;
  publication(input: HealerRequest): Promise<PublicationReceipt>;
}

type Turn = HealerRequest & TurnReceipt;
type Capture = Turn & CaptureReceipt;
type Observation = Capture &
  (ObserveReceipt | Readonly<{ observation: 'skipped'; code: 'LEARNING_DISABLED' }>);
export type HealerOutcome = Omit<Observation, keyof HealerRequest> & PublicationReceipt;

type ActualIdentity = Readonly<{ id: string; revision: string }>;

/** Host objects already selected by trusted local composition. Never derive these from a manifest. */
export interface HealerSurface<RenderInput, RenderOutput> {
  readonly plan: ApplicationPlan;
  readonly renderer: ActualIdentity & {
    render(input: RenderInput, plan: ApplicationPlan): RenderOutput;
  };
  readonly dataAdapter: ActualIdentity;
  readonly componentRegistry?: {
    identity(): NonNullable<CompileReleaseContext['componentRegistry']>;
  };
}

function validToken(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
}

function data<T>(
  input: unknown,
  fields: string,
  accept: (record: Record<string, unknown>) => boolean,
): input is T {
  if (typeof input !== 'object' || input === null) return false;
  const prototype = Object.getPrototypeOf(input);
  if (prototype !== null && prototype !== Object.prototype) return false;
  const descriptors = Object.getOwnPropertyDescriptors(input);
  const keys = fields.split(' ');
  if (Reflect.ownKeys(descriptors).length !== keys.length) return false;
  for (const key of keys) {
    const descriptor = descriptors[key];
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) return false;
  }
  return accept(input as Record<string, unknown>);
}

const isRequest = (r: Record<string, unknown>) => validToken(r.room) && validToken(r.requestKey);
const isTurn = (r: Record<string, unknown>) => isRequest(r) && r.turn === 'settled';
const isCaptureReceipt = (r: Record<string, unknown>) =>
  validToken(r.policyRevision) &&
  ((r.learning === 'enabled' && r.capture === 'queued') ||
    (r.learning === 'disabled' && r.capture === 'intentionally-disabled'));
const isCapture = (r: Record<string, unknown>) => isTurn(r) && isCaptureReceipt(r);
const isObserved = (r: Record<string, unknown>) =>
  (r.observation === 'blocked' && r.code === 'MEMORY_MODEL_CONFIGURATION_INVALID') ||
  (r.observation === 'settled' && r.code === 'NONE');
const isObservationOutcome = (r: Record<string, unknown>) =>
  isCaptureReceipt(r) &&
  (r.learning === 'enabled'
    ? isObserved(r)
    : r.observation === 'skipped' && r.code === 'LEARNING_DISABLED');
const isPublication = (r: Record<string, unknown>) =>
  Number.isSafeInteger(r.publications) && (r.publications as number) >= 0;

function contract<T extends object>(
  id: string,
  fields: string,
  accept: (record: Record<string, unknown>) => boolean,
) {
  return defineContract<T>({
    id: 'cf02.healer.contract.' + id,
    revision: '1',
    expected: 'Closed synthetic healer fixture evidence',
    parse: (value) =>
      data<T>(value, fields, accept)
        ? { ok: true, value: Object.freeze({ ...value }) }
        : {
            ok: false,
            issues: [
              { code: 'invalid_type', path: '(root)', message: 'Invalid fixture evidence.' },
            ],
          },
  });
}

function only<T extends object>(
  input: unknown,
  fields: string,
  accept: (record: Record<string, unknown>) => boolean,
): T {
  if (!data<T>(input, fields, accept)) throw Error('HEALER_WORKER_RECEIPT_INVALID');
  return Object.freeze({ ...input });
}

async function workerReceipt<T>(invoke: () => Promise<T>): Promise<T> {
  try {
    return await invoke();
  } catch {
    throw Error('HEALER_WORKER_UNAVAILABLE');
  }
}

const requestFields = 'room requestKey';
const turnFields = requestFields + ' turn';
const captureFields = turnFields + ' learning policyRevision capture';
const observationFields = captureFields + ' observation code';
const finalFields = 'turn learning policyRevision capture observation code publications';

const requestContract = contract<HealerRequest>('request', requestFields, isRequest);
const turnContract = contract<Turn>('turn', turnFields, isTurn);
const captureContract = contract<Capture>('capture', captureFields, isCapture);
const observationContract = contract<Observation>(
  'observation',
  observationFields,
  (r) => isTurn(r) && isObservationOutcome(r),
);
const publicationContract = contract<HealerOutcome>(
  'publication',
  finalFields,
  (r) => r.turn === 'settled' && isObservationOutcome(r) && isPublication(r),
);

function toRequest(input: HealerRequest): HealerRequest {
  return { room: input.room, requestKey: input.requestKey };
}

/**
 * A dedicated executable fixture workflow, not a reconstruction of production
 * Send. Capture witnesses the outbox write committed by the turn; publication
 * witnesses the native write committed by the worker. Neither witness re-writes
 * those records. Runtime traces remain separate from the installed description.
 */
function workflow(): ApplicationGraphDefinition {
  return {
    id: HEALER_GRAPH_ID,
    entry: 'turn-completed',
    nodes: [
      { id: 'turn-completed', capability: 'cf02.healer.turn' },
      { id: 'capture', capability: 'cf02.healer.capture-receipt' },
      { id: 'observation', capability: HEALER_OBSERVE_CAPABILITY },
      { id: 'publication', capability: 'cf02.healer.publication-receipt' },
    ],
    edges: [
      { from: 'turn-completed', to: 'capture' },
      { from: 'capture', to: 'observation' },
      { from: 'observation', to: 'publication' },
    ],
  };
}

export interface HealerMountedHost<RenderInput, RenderOutput> {
  readonly plan: ApplicationPlan;
  readonly release: FrozenApplicationRelease;
  readonly activationVersion: string;
  render(input: RenderInput): RenderOutput;
  exercise(input: HealerRequest): Promise<RunResult<HealerOutcome>>;
}

const preparedHosts = new WeakMap<
  object,
  {
    readonly mount: object;
    readonly observerBinding: ObserverBinding;
    readonly worker: HealerWorkerPort;
    readonly renderer: ActualIdentity;
    readonly dataAdapter: ActualIdentity;
    readonly componentRegistry: object | undefined;
  }
>();

/**
 * Private fixture provenance: an operator cannot supply arbitrary callbacks,
 * roles or graph/code edits by fabricating a mounting wrapper.
 */
export function isScopedHealerRepair(base: object, candidate: { readonly host: object }): boolean {
  const before = preparedHosts.get(base);
  const after = preparedHosts.get(candidate.host);
  return (
    before?.observerBinding === 'unavailable' &&
    after?.observerBinding === 'offline-fixture' &&
    after.mount === candidate &&
    before.worker === after.worker &&
    before.renderer === after.renderer &&
    before.dataAdapter === after.dataAdapter &&
    before.componentRegistry === after.componentRegistry
  );
}

export function createHealerHostSlot<RenderInput, RenderOutput>(appId: string) {
  return createLocalDescriptionSlot<HealerMountedHost<RenderInput, RenderOutput>>({
    appId,
    alias: 'cf02-healer-local',
    graphIds: [HEALER_GRAPH_ID],
  });
}

/** Construct a candidate; creation never publishes, selects, serves or runs it. */
export async function prepareHealerMount<RenderInput, RenderOutput>(options: {
  deploymentRef: string;
  worker: HealerWorkerPort;
  observerBinding: ObserverBinding;
  surface: HealerSurface<RenderInput, RenderOutput>;
}): Promise<LocalMountedApplication<HealerMountedHost<RenderInput, RenderOutput>>> {
  const { deploymentRef, worker, observerBinding, surface } = options;
  if (observerBinding !== 'unavailable' && observerBinding !== 'offline-fixture') {
    throw Error('HEALER_OBSERVER_BINDING_UNSUPPORTED');
  }
  const stores = createInMemoryStores();
  const runtime = createRuntime({
    stores,
    authority: { grants: ['cf02.healer.exercise', 'cf02.healer.evidence'] },
  });

  runtime.registerCapability(
    defineCapability({
      id: 'cf02.healer.turn',
      revision: '1',
      effect: 'write',
      permissions: ['cf02.healer.exercise'],
      input: requestContract,
      output: turnContract,
      async invoke(input) {
        const receipt = only<TurnReceipt>(
          await workerReceipt(() => worker.turn(toRequest(input))),
          'turn',
          (r) => r.turn === 'settled',
        );
        return { ...toRequest(input), turn: receipt.turn };
      },
    }),
  );
  runtime.registerCapability(
    defineCapability({
      id: 'cf02.healer.capture-receipt',
      revision: '1',
      effect: 'read',
      permissions: ['cf02.healer.evidence'],
      input: turnContract,
      output: captureContract,
      async invoke(input) {
        const capture = only<CaptureReceipt>(
          await workerReceipt(() => worker.capture(toRequest(input))),
          'learning policyRevision capture',
          isCaptureReceipt,
        );
        return { ...input, ...capture };
      },
    }),
  );
  runtime.registerCapability(
    defineCapability({
      id: HEALER_OBSERVE_CAPABILITY,
      revision: '1-' + observerBinding,
      effect: 'write',
      permissions: ['cf02.healer.exercise'],
      input: captureContract,
      output: observationContract,
      async invoke(input) {
        if (input.learning === 'disabled') {
          return { ...input, observation: 'skipped', code: 'LEARNING_DISABLED' } as const;
        }
        const observed = only<ObserveReceipt>(
          await workerReceipt(() =>
            worker.observe({ ...toRequest(input), binding: observerBinding }),
          ),
          'observation code',
          isObserved,
        );
        return { ...input, ...observed };
      },
    }),
  );
  runtime.registerCapability(
    defineCapability({
      id: 'cf02.healer.publication-receipt',
      revision: '1',
      effect: 'read',
      permissions: ['cf02.healer.evidence'],
      input: observationContract,
      output: publicationContract,
      async invoke(input) {
        const { turn, learning, policyRevision, capture, observation, code } = input;
        const result = only<PublicationReceipt>(
          await workerReceipt(() => worker.publication(toRequest(input))),
          'publications',
          isPublication,
        );
        return {
          turn,
          learning,
          policyRevision,
          capture,
          observation,
          code,
          publications: result.publications,
        };
      },
    }),
  );

  const activation = await runtime.activate(workflow());
  if (!activation.ok) throw Error('HEALER_ACTIVATION_INVALID');
  const { activationVersion } = activation;
  const { plan, renderer, dataAdapter } = surface;
  const components = surface.componentRegistry?.identity();
  const actualRenderer = Object.freeze({ id: renderer.id, revision: renderer.revision });
  const actualAdapter = Object.freeze({ id: dataAdapter.id, revision: dataAdapter.revision });
  const bindings: CompileReleaseContext = Object.freeze({
    renderer: actualRenderer,
    dataAdapter: actualAdapter,
    ...(components ? { componentRegistry: components } : {}),
    selectedActivationVersion: activationVersion,
  });
  const manifest: ApplicationRelease = {
    schema: APPLICATION_RELEASE_SCHEMA,
    applicationId: plan.applicationId,
    applicationRevision: plan.applicationRevision,
    applicationVersion: plan.applicationVersion,
    renderer: actualRenderer,
    dataAdapter: actualAdapter,
    ...(components
      ? { components: { ...components, components: [...components.components] } }
      : {}),
    victCompatibility: '^0.1.0',
    activation: { kind: 'reference', activationVersion },
  };
  const compiled = compileApplicationRelease(manifest, plan, bindings);
  if (!compiled.ok) throw Error('HEALER_RELEASE_INVALID');
  const host: HealerMountedHost<RenderInput, RenderOutput> = Object.freeze({
    plan,
    release: compiled.release,
    activationVersion,
    render: (input: RenderInput) => renderer.render(input, plan),
    exercise: (input: HealerRequest) => runtime.run<HealerOutcome>(input, { mode: 'normal' }),
  });
  const mount = Object.freeze({
    deploymentRef,
    host,
    plan,
    releaseManifest: compiled.release.manifest,
    bindings,
    runtime: Object.freeze({
      readSelection: (id: string) => readDescriptionDefault(stores.catalog, id),
      async readActivationIdentity(version: string) {
        const structure = await readDescriptionActivation(stores.catalog, version);
        return (
          structure && {
            graphId: structure.graphId,
            activationVersion: structure.activationVersion,
            structure,
          }
        );
      },
    }),
  });
  preparedHosts.set(host, {
    mount,
    observerBinding,
    worker,
    renderer,
    dataAdapter,
    componentRegistry: surface.componentRegistry,
  });
  return mount;
}
