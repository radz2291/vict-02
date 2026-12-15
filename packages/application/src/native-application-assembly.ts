import { isCompiledApplicationPlan } from './compile.js';
import { structuralToken } from './description.js';
import type {
  createNativeApplicationHost,
  NativeActionResult,
  NativeApplicationMount,
} from './native-binding.js';
import { sha256 } from './sha256.js';

export interface NativeAssemblyReference {
  readonly id: string;
  readonly revision: string;
}

export interface NativeScheduleDeclaration extends NativeAssemblyReference {
  readonly kind: 'utc-interval';
  readonly actionId: string;
  readonly permission: string;
  readonly producer: NativeAssemblyReference;
  readonly intervalSeconds: number;
  /** Optional positive UTC phase within the interval, in whole seconds. */
  readonly phaseSeconds?: number;
  readonly windowSeconds: number;
}

export interface NativeAgentProfileStamp extends NativeAssemblyReference {
  readonly profileVersion: string;
}

/** Trusted, already activated agent input. This structural boundary avoids
 * adding Runtime to Application's package dependencies. */
export interface NativeAgentActivation {
  readonly activationVersion: string;
  readonly agentProfileVersion: string;
  readonly profile: Readonly<{
    agentProfileVersion: string;
    profile: NativeAssemblyReference;
  }>;
}
export interface NativeWorkflowAgentStamp extends NativeAgentProfileStamp {
  readonly activationVersion: string;
}

/** Checked composition facts; distinct from an installed selection stamp or a run receipt. */
export interface NativeApplicationAssembly {
  readonly schema: 'vict.native-application-assembly@1';
  readonly assemblyVersion: string;
  readonly appId: string;
  readonly applicationVersion: string;
  readonly activation: Readonly<{ graphId: string; activationVersion: string }>;
  readonly agentProfiles: readonly NativeAgentProfileStamp[];
  readonly workflowAgent?: NativeWorkflowAgentStamp;
  readonly schedules: readonly NativeScheduleDeclaration[];
  readonly contractRefs: readonly NativeAssemblyReference[];
  readonly capabilityRefs: readonly NativeAssemblyReference[];
}

/**
 * A selected native release can contain agent profiles with no workflow graph
 * or schedule. These stamps identify exact activations; they confer no run authority.
 */
export interface NativeAgentApplicationAssembly {
  readonly schema: 'vict.native-agent-application-assembly@1';
  readonly assemblyVersion: string;
  readonly appId: string;
  readonly applicationVersion: string;
  readonly agentProfiles: readonly NativeAgentProfileStamp[];
  readonly agentActivations: readonly NativeWorkflowAgentStamp[];
  readonly activation?: never;
  readonly workflowAgent?: never;
  readonly schedules: readonly [];
  readonly contractRefs: readonly NativeAssemblyReference[];
  readonly capabilityRefs: readonly NativeAssemblyReference[];
}

export interface NativeComposedWorkflowStamp {
  readonly actionId: string;
  readonly graphId: string;
  readonly activationVersion: string;
  readonly agent?: NativeWorkflowAgentStamp;
}

/** A local, exact native collection. It is a binding, not owner approval. */
export interface NativeComposedApplicationAssembly {
  readonly schema: 'vict.native-composed-application-assembly@1';
  readonly assemblyVersion: string;
  readonly appId: string;
  readonly applicationVersion: string;
  readonly contributionSetDigest: string;
  readonly activation?: never;
  readonly workflowAgent?: never;
  readonly workflows: readonly NativeComposedWorkflowStamp[];
  readonly agentProfiles: readonly NativeAgentProfileStamp[];
  readonly agentActivations: readonly NativeWorkflowAgentStamp[];
  readonly schedules: readonly NativeScheduleDeclaration[];
  readonly contractRefs: readonly NativeAssemblyReference[];
  readonly capabilityRefs: readonly NativeAssemblyReference[];
}

export type NativeSelectedApplicationAssembly =
  NativeApplicationAssembly | NativeAgentApplicationAssembly | NativeComposedApplicationAssembly;

export const NATIVE_AGENT_PROFILE_LIMIT = 16;

const DAY_SECONDS = 86400;
const invalid = (): never => {
  throw new Error('NATIVE_ASSEMBLY_INVALID');
};

function fields(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return invalid();
  const names = Reflect.ownKeys(value);
  if (
    names.length !== keys.length ||
    names.some((name) => typeof name !== 'string' || !keys.includes(name))
  )
    return invalid();
  const result: Record<string, unknown> = Object.create(null);
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !('value' in descriptor)) return invalid();
    result[key] = descriptor.value;
  }
  return result;
}

function token(value: unknown): string {
  return typeof value === 'string' ? structuralToken(value) : invalid();
}

function reference(value: unknown): NativeAssemblyReference {
  const ref = fields(value, ['id', 'revision']);
  return Object.freeze({ id: token(ref.id), revision: token(ref.revision) });
}

/** Closed, intentionally narrow UTC grammar shared by YAML and trusted host preparation. */
export function validateNativeScheduleDeclaration(value: unknown): NativeScheduleDeclaration {
  const phased = typeof value === 'object' && value !== null && Object.hasOwn(value, 'phaseSeconds');
  const s = fields(value, [
    'id',
    'revision',
    'kind',
    'actionId',
    'permission',
    'producer',
    'intervalSeconds',
    'windowSeconds',
    ...(phased ? ['phaseSeconds'] : []),
  ]);
  const { intervalSeconds, windowSeconds, phaseSeconds } = s;
  if (
    s.kind !== 'utc-interval' ||
    typeof intervalSeconds !== 'number' ||
    !Number.isSafeInteger(intervalSeconds) ||
    intervalSeconds < 60 ||
    intervalSeconds > DAY_SECONDS ||
    DAY_SECONDS % intervalSeconds !== 0 ||
    (phased && (typeof phaseSeconds !== 'number' || !Number.isSafeInteger(phaseSeconds) ||
      phaseSeconds <= 0 || phaseSeconds >= intervalSeconds)) ||
    typeof windowSeconds !== 'number' ||
    !Number.isSafeInteger(windowSeconds) ||
    windowSeconds < 1 ||
    windowSeconds > Math.min(intervalSeconds, 300)
  )
    return invalid();
  return Object.freeze({
    id: token(s.id),
    revision: token(s.revision),
    kind: 'utc-interval',
    actionId: token(s.actionId),
    permission: token(s.permission),
    producer: reference(s.producer),
    intervalSeconds,
    ...(typeof phaseSeconds === 'number' ? { phaseSeconds } : {}),
    windowSeconds,
  });
}

function references(
  input: readonly NativeAssemblyReference[],
  allowEmpty = false,
): readonly NativeAssemblyReference[] {
  if (!Array.isArray(input) || (!allowEmpty && input.length === 0) || input.length > 64)
    return invalid();
  const result = input.map(reference);
  const key = (r: NativeAssemblyReference) => JSON.stringify([r.id, r.revision]);
  if (new Set(result.map(key)).size !== result.length) return invalid();
  result.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  return Object.freeze(result);
}

const issuedAssemblies = new WeakMap<NativeApplicationMount, NativeSelectedApplicationAssembly>();

/** Package internal: copying a mount never gives access to an issued assembly selection. */
export function readNativeApplicationAssembly(
  mount: NativeApplicationMount,
): NativeSelectedApplicationAssembly | undefined {
  return issuedAssemblies.get(mount);
}

/**
 * Prepare an isolated candidate mount; does not activate a graph, write records
 * or replace the live selection. The bootstrapper owns the actual candidate
 * runtime/catalog, and must not activate it in the live mount's catalog.
 * Profile stamps are supplied at the trusted, compiled agent registry boundary,
 * not taken from a request or accepted as executable policy.
 */
export function prepareNativeApplicationAssembly(options: {
  readonly mount: NativeApplicationMount;
  readonly agentProfiles: readonly NativeAgentProfileStamp[];
  readonly schedules: readonly NativeScheduleDeclaration[];
  readonly contractRefs: readonly NativeAssemblyReference[];
  readonly capabilityRefs: readonly NativeAssemblyReference[];
  /** Exact declaration reference and actual frozen activation used by the specialist. */
  readonly workflowAgent?: NativeAssemblyReference;
  readonly agentActivation?: NativeAgentActivation;
}): NativeApplicationMount {
  const { mount } = options;
  if (
    !isCompiledApplicationPlan(mount.plan) ||
    mount.workflows.length !== 1 ||
    options.schedules.length !== 1 ||
    options.agentProfiles.length > NATIVE_AGENT_PROFILE_LIMIT
  )
    return invalid();
  const workflow = mount.workflows[0]!;
  const action = mount.plan.actions[workflow.actionId];
  const s = validateNativeScheduleDeclaration(options.schedules[0]);
  const pin = mount.releaseManifest.activation;
  if (
    !action ||
    action.kind !== 'capability' ||
    action.id !== s.actionId ||
    !pin ||
    pin.kind !== 'reference' ||
    pin.activationVersion !== workflow.activationVersion
  )
    return invalid();
  const stamps = options.agentProfiles.map((value) => {
    const stamp = fields(value, ['id', 'revision', 'profileVersion']);
    return Object.freeze({
      id: token(stamp.id),
      revision: token(stamp.revision),
      profileVersion: token(stamp.profileVersion),
    });
  });
  if (new Set(stamps.map(({ id }) => id)).size !== stamps.length) return invalid();
  stamps.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  let workflowAgent: NativeWorkflowAgentStamp | undefined;
  if (options.workflowAgent !== undefined || options.agentActivation !== undefined) {
    const { id, revision } = reference(options.workflowAgent);
    const activated = options.agentActivation;
    if (
      !activated ||
      !Object.isFrozen(activated) ||
      !Object.isFrozen(activated.profile) ||
      !Object.isFrozen(activated.profile.profile) ||
      activated.profile.profile.id !== id ||
      activated.profile.profile.revision !== revision ||
      activated.profile.agentProfileVersion !== activated.agentProfileVersion
    )
      return invalid();
    const profileVersion = token(activated.agentProfileVersion);
    if (
      !stamps.some(
        (p) => p.id === id && p.revision === revision && p.profileVersion === profileVersion,
      )
    )
      return invalid();
    workflowAgent = Object.freeze({
      id,
      revision,
      profileVersion,
      activationVersion: token(activated.activationVersion),
    });
  }
  const descriptor = {
    schema: 'vict.native-application-assembly@1' as const,
    appId: token(mount.plan.applicationId),
    applicationVersion: token(mount.plan.applicationVersion),
    activation: Object.freeze({
      graphId: token(workflow.graphId),
      activationVersion: token(workflow.activationVersion),
    }),
    agentProfiles: Object.freeze(stamps),
    ...(workflowAgent ? { workflowAgent } : {}),
    schedules: Object.freeze([s]),
    contractRefs: references(options.contractRefs),
    capabilityRefs: references(options.capabilityRefs),
  };
  const assembly = Object.freeze({
    ...descriptor,
    assemblyVersion: 'nasm1_' + sha256(JSON.stringify(descriptor)),
  });
  // Snapshot mutable caller containers, retaining actual provider objects.
  const releaseManifest = structuredClone(mount.releaseManifest);
  if (releaseManifest.activation) Object.freeze(releaseManifest.activation);
  const prepared = Object.freeze({
    ...mount,
    releaseManifest: Object.freeze(releaseManifest),
    workflows: Object.freeze([Object.freeze({ ...workflow })]),
  });
  issuedAssemblies.set(prepared, assembly);
  return prepared;
}

function exactAgentActivations(
  declaredAgentProfiles: readonly NativeAssemblyReference[],
  agentActivations: readonly NativeAgentActivation[],
): readonly NativeWorkflowAgentStamp[] {
  if (!Array.isArray(declaredAgentProfiles) || !Array.isArray(agentActivations) ||
      agentActivations.length !== declaredAgentProfiles.length) return invalid();
  const declared = new Map<string, string>();
  for (const raw of declaredAgentProfiles) {
    const { id, revision } = reference(raw);
    if (declared.has(id)) return invalid();
    declared.set(id, revision);
  }
  const seen = new Set<string>();
  const activations = agentActivations.map((activated) => {
    if (
      !activated ||
      !Object.isFrozen(activated) ||
      !activated.profile ||
      !Object.isFrozen(activated.profile) ||
      !activated.profile.profile ||
      !Object.isFrozen(activated.profile.profile) ||
      activated.agentProfileVersion !== activated.profile.agentProfileVersion
    )
      return invalid();
    const id = token(activated.profile.profile.id);
    const revision = token(activated.profile.profile.revision);
    if (declared.get(id) !== revision || seen.has(id)) return invalid();
    seen.add(id);
    return Object.freeze({
      id,
      revision,
      profileVersion: token(activated.agentProfileVersion),
      activationVersion: token(activated.activationVersion),
    });
  });
  if (new Set(activations.map((entry) => entry.activationVersion)).size !== activations.length)
    return invalid();
  activations.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return Object.freeze(activations);
}

/**
 * Prepare a graph-free mount using activations produced by the same trusted
 * runtime registry that will serve admission. An app initializer must supply
 * both the exact composed declarations and the registry's immutable results.
 * Provider objects and executable policy are never exposed by this projection.
 */
export function prepareNativeAgentApplicationAssembly(options: {
  readonly mount: NativeApplicationMount;
  readonly declaredAgentProfiles: readonly NativeAssemblyReference[];
  readonly agentActivations: readonly NativeAgentActivation[];
  readonly contractRefs: readonly NativeAssemblyReference[];
  readonly capabilityRefs: readonly NativeAssemblyReference[];
}): NativeApplicationMount {
  const { mount } = options;
  if (
    !isCompiledApplicationPlan(mount.plan) ||
    mount.workflows.length !== 0 ||
    mount.releaseManifest.activation?.kind !== 'policy' ||
    mount.releaseManifest.activation.selection !== 'latest' ||
    !Array.isArray(options.declaredAgentProfiles) ||
    !Array.isArray(options.agentActivations) ||
    !options.declaredAgentProfiles.length ||
    options.declaredAgentProfiles.length > NATIVE_AGENT_PROFILE_LIMIT ||
    options.agentActivations.length !== options.declaredAgentProfiles.length
  )
    return invalid();

  const activations = exactAgentActivations(options.declaredAgentProfiles, options.agentActivations);
  const descriptor = {
    schema: 'vict.native-agent-application-assembly@1' as const,
    appId: token(mount.plan.applicationId),
    applicationVersion: token(mount.plan.applicationVersion),
    agentProfiles: Object.freeze(
      activations.map(({ id, revision, profileVersion }) =>
        Object.freeze({ id, revision, profileVersion }),
      ),
    ),
    agentActivations: Object.freeze(activations),
    schedules: Object.freeze([] as const),
    contractRefs: references(options.contractRefs, true),
    capabilityRefs: references(options.capabilityRefs, true),
  };
  const assembly: NativeAgentApplicationAssembly = Object.freeze({
    ...descriptor,
    assemblyVersion: 'naasm1_' + sha256(JSON.stringify(descriptor)),
  });
  const releaseManifest = structuredClone(mount.releaseManifest);
  if (releaseManifest.activation) Object.freeze(releaseManifest.activation);
  const prepared = Object.freeze({
    ...mount,
    releaseManifest: Object.freeze(releaseManifest),
    workflows: Object.freeze([]),
  });
  issuedAssemblies.set(prepared, assembly);
  return prepared;
}

type NativeComposedIdentityInputs = Readonly<{
  contributionSetDigest: string;
  declaredAgentProfiles: readonly NativeAssemblyReference[];
  agentActivations: readonly NativeAgentActivation[];
  schedules: readonly NativeScheduleDeclaration[];
  contractRefs: readonly NativeAssemblyReference[];
  capabilityRefs: readonly NativeAssemblyReference[];
  workflowAgents?: readonly Readonly<{ actionId: string; agent: NativeAssemblyReference }>[];
}>;
export type NativeComposedManifestInput = NativeComposedIdentityInputs & Readonly<{
  plan: NativeApplicationMount['plan'];
  releaseManifest: Omit<NativeApplicationMount['releaseManifest'], 'activation'>;
  workflowIdentities: readonly Readonly<Pick<NativeComposedWorkflowStamp, 'actionId' | 'graphId' | 'activationVersion'>>[];
}>;

/** Deterministic identity only, from trusted compiler and reviewed static
 * descriptors. Never issues a mount or grants authority. */
export function projectNativeComposedManifest(options: NativeComposedManifestInput) {
  const { plan, contributionSetDigest } = options;
  if (!isCompiledApplicationPlan(plan) ||
      !/^sha256:[a-f0-9]{64}$/u.test(contributionSetDigest) ||
      !Array.isArray(options.workflowIdentities) || !Array.isArray(options.schedules) ||
      (options.workflowAgents !== undefined && !Array.isArray(options.workflowAgents))) return invalid();
  const agentActivations = exactAgentActivations(options.declaredAgentProfiles, options.agentActivations);
  const workflowAgents = new Map<string, NativeWorkflowAgentStamp>();
  for (const value of options.workflowAgents ?? []) {
    const row = fields(value, ['actionId', 'agent']);
    const actionId = token(row.actionId);
    const ref = reference(row.agent);
    const agent = agentActivations.find(({ id, revision }) => id === ref.id && revision === ref.revision);
    if (!agent || workflowAgents.has(actionId)) return invalid();
    workflowAgents.set(actionId, agent);
  }
  const actionIds = new Set<string>();
  const graphIds = new Set<string>();
  const identities = options.workflowIdentities.map((entry) => {
    const row = fields(entry, ['actionId', 'graphId', 'activationVersion']);
    return { actionId: token(row.actionId), graphId: token(row.graphId), activationVersion: token(row.activationVersion) };
  }).sort((a, b) => a.graphId < b.graphId ? -1 : a.graphId > b.graphId ? 1 : 0);
  const workflows = Object.freeze(identities.map((row) => {
    const actionId = token(row.actionId), graphId = token(row.graphId);
    if (actionIds.has(actionId) || graphIds.has(graphId) || plan.actions[actionId]?.kind !== 'capability')
      return invalid();
    actionIds.add(actionId);
    graphIds.add(graphId);
    const agent = workflowAgents.get(actionId);
    workflowAgents.delete(actionId);
    return Object.freeze({
      actionId, graphId, activationVersion: token(row.activationVersion), ...(agent ? { agent } : {}),
    });
  }));
  if (workflowAgents.size > 0) return invalid();
  const scheduleIds = new Set<string>();
  const schedules = options.schedules.map((value) => {
    const schedule = validateNativeScheduleDeclaration(value);
    if (scheduleIds.has(schedule.id) || !actionIds.has(schedule.actionId)) return invalid();
    scheduleIds.add(schedule.id);
    return schedule;
  });
  schedules.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const descriptor = {
    schema: 'vict.native-composed-application-assembly@1' as const,
    appId: token(plan.applicationId),
    applicationVersion: token(plan.applicationVersion),
    contributionSetDigest,
    workflows,
    agentProfiles: Object.freeze(agentActivations.map(({ id, revision, profileVersion }) =>
      Object.freeze({ id, revision, profileVersion }))),
    agentActivations,
    schedules: Object.freeze(schedules),
    contractRefs: references(options.contractRefs, true),
    capabilityRefs: references(options.capabilityRefs, true),
  };
  const assembly = Object.freeze({ ...descriptor, assemblyVersion: 'ncasm1_' + sha256(JSON.stringify(descriptor)) });
  const manifest = structuredClone(options.releaseManifest);
  const releaseManifest: NativeApplicationMount['releaseManifest'] = Object.freeze({
    ...manifest,
    activation: Object.freeze({
      kind: 'references' as const,
      references: Object.freeze(workflows.map(({ graphId, activationVersion }) =>
        Object.freeze({ graphId, activationVersion }))),
      compositionVersion: assembly.assemblyVersion,
    }),
  });
  return Object.freeze({ assembly, releaseManifest });
}

/** Only the ordinary path issues a mount with the serving bindings. */
export function prepareNativeComposedApplicationAssembly(options: NativeComposedIdentityInputs & {
  readonly mount: Omit<NativeApplicationMount, 'releaseManifest'> & {
    readonly releaseManifest: Omit<NativeApplicationMount['releaseManifest'], 'activation'>;
  };
}): NativeApplicationMount {
  const { mount, ...identity } = options;
  if (!Array.isArray(mount.workflows)) return invalid();
  const registrations = [...mount.workflows].sort((a, b) => a.graphId < b.graphId ? -1 : a.graphId > b.graphId ? 1 : 0);
  const { assembly, releaseManifest } = projectNativeComposedManifest({
    ...identity,
    plan: mount.plan,
    releaseManifest: mount.releaseManifest,
    workflowIdentities: registrations.map(({ actionId, graphId, activationVersion }) =>
      ({ actionId, graphId, activationVersion })),
  });
  const prepared: NativeApplicationMount = Object.freeze({
    ...mount,
    releaseManifest,
    workflows: Object.freeze(registrations.map((row) => Object.freeze({ ...row }))),
  });
  issuedAssemblies.set(prepared, assembly);
  return prepared;
}

export interface NativeScheduleTick {
  readonly generation: string;
  readonly scheduleId: string;
  readonly scheduleRevision: string;
  readonly scheduledAt: string;
}
/**
 * Trusted clock helper. Propose only the current open occurrence; never backfill
 * or infer admission from a proposal. The runner still rechecks selection,
 * permission, UTC window and durable claim.
 */
export function currentNativeScheduleTick(
  generation: string,
  input: NativeScheduleDeclaration,
  now: Date,
): NativeScheduleTick | undefined {
  const schedule = validateNativeScheduleDeclaration(input);
  const clock = now.getTime();
  if (!Number.isFinite(clock) || clock < 0) return;
  const interval = schedule.intervalSeconds * 1000;
  const phase = (schedule.phaseSeconds ?? 0) * 1000;
  const due = Math.floor((clock - phase) / interval) * interval + phase;
  if (due < 0 || clock - due >= schedule.windowSeconds * 1000) return;
  const scheduledAt = new Date(due).toISOString();
  if (!/^\d{4}-/u.test(scheduledAt)) return;
  return Object.freeze({
    generation: token(generation), scheduleId: schedule.id,
    scheduleRevision: schedule.revision, scheduledAt,
  });
}
export interface NativeScheduleClaim {
  readonly occurrenceKey: string;
  readonly appId: string;
  readonly scheduleId: string;
  readonly scheduledAt: string;
}
export interface NativeScheduleClaimStore {
  /** Atomically and durably insert the unique key or refuse an existing one. */
  claim(claim: NativeScheduleClaim): Promise<boolean>;
}
export interface NativeSchedulePrincipal<DispatchContext> {
  readonly producer: NativeAssemblyReference;
  readonly permissions: readonly string[];
  readonly dispatchContext: DispatchContext;
}
type ScheduleFailure =
  | 'NATIVE_SCHEDULE_INVALID'
  | 'NATIVE_SCHEDULE_DENIED'
  | 'NATIVE_SCHEDULE_STALE'
  | 'NATIVE_SCHEDULE_WINDOW'
  | 'NATIVE_SCHEDULE_REPLAY'
  | 'NATIVE_SCHEDULE_STORE'
  | 'NATIVE_SCHEDULE_DISPATCH';
export type NativeScheduleResult =
  | {
      readonly ok: true;
      readonly occurrenceKey: string;
      readonly selection: Readonly<{
        generation: string;
        releaseVersion: string;
        assemblyVersion: string;
      }>;
      readonly result: NativeActionResult & { readonly ok: true };
    }
  | {
      readonly ok: false;
      readonly code: ScheduleFailure;
      readonly occurrenceKey?: string;
      readonly result?: NativeActionResult;
    };

const denied = (code: ScheduleFailure, occurrenceKey?: string): NativeScheduleResult =>
  occurrenceKey === undefined ? { ok: false, code } : { ok: false, code, occurrenceKey };

function utcOccurrence(value: unknown): number {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.000Z$/u.test(value))
    return invalid();
  const millis = Date.parse(value);
  if (!Number.isSafeInteger(millis) || millis < 0 || new Date(millis).toISOString() !== value)
    return invalid();
  return millis;
}

/**
 * Trusted internal tick admission, not a timer loop. Claim-before-dispatch is
 * at-most-one admission per occurrence across reopen, generation and rollback.
 * A crash after claim can lose that tick: no external effect is asserted, and
 * no dispatch is retried here. Native orchestration owns admitted-run recovery.
 */
export function createNativeScheduleRunner<TickContext, DispatchContext>(options: {
  readonly host: Pick<
    ReturnType<typeof createNativeApplicationHost<DispatchContext>>,
    'current' | 'dispatch'
  >;
  readonly claimStore: NativeScheduleClaimStore;
  readonly authorizeTick: (
    context: TickContext,
  ) =>
    | NativeSchedulePrincipal<DispatchContext>
    | undefined
    | Promise<NativeSchedulePrincipal<DispatchContext> | undefined>;
  readonly now?: () => Date;
}) {
  const current = options.host.current.bind(options.host);
  const dispatch = options.host.dispatch.bind(options.host);
  const claim = options.claimStore.claim.bind(options.claimStore);
  const authorize = options.authorizeTick;
  const now = options.now ?? (() => new Date());

  async function tick(
    raw: NativeScheduleTick,
    context: TickContext,
  ): Promise<NativeScheduleResult> {
    let generation: string;
    let scheduleId: string;
    let scheduleRevision: string;
    let scheduledAt: string;
    let due: number;
    try {
      const req = fields(raw, ['generation', 'scheduleId', 'scheduleRevision', 'scheduledAt']);
      generation = token(req.generation);
      scheduleId = token(req.scheduleId);
      scheduleRevision = token(req.scheduleRevision);
      due = utcOccurrence(req.scheduledAt);
      scheduledAt = new Date(due).toISOString();
    } catch {
      return denied('NATIVE_SCHEDULE_INVALID');
    }
    const selected = current();
    const assembly = selected?.assembly;
    if (!selected || selected.generation !== generation || !assembly)
      return denied('NATIVE_SCHEDULE_STALE');
    const schedule = assembly.schedules.find(({ id }) => id === scheduleId);
    if (!schedule || schedule.revision !== scheduleRevision) return denied('NATIVE_SCHEDULE_STALE');
    function inWindow(): boolean {
      const clock = now().getTime();
      return (
        Number.isFinite(clock) &&
        due % (schedule!.intervalSeconds * 1000) === (schedule!.phaseSeconds ?? 0) * 1000 &&
        clock >= due &&
        clock - due < schedule!.windowSeconds * 1000
      );
    }
    function stillSelected(): boolean {
      const latest = current();
      return (
        latest?.generation === generation &&
        latest.releaseVersion === selected!.releaseVersion &&
        latest.assembly === assembly
      );
    }
    async function permitted() {
      const p = await authorize(context);
      if (
        !p ||
        p.producer.id !== schedule!.producer.id ||
        p.producer.revision !== schedule!.producer.revision ||
        !Array.isArray(p.permissions) ||
        !p.permissions.includes(schedule!.permission)
      )
        return undefined;
      return p;
    }
    let first: NativeSchedulePrincipal<DispatchContext> | undefined;
    try {
      first = await permitted();
    } catch {
      return denied('NATIVE_SCHEDULE_DENIED');
    }
    if (!first) return denied('NATIVE_SCHEDULE_DENIED');
    if (!stillSelected()) return denied('NATIVE_SCHEDULE_STALE');
    if (!inWindow()) return denied('NATIVE_SCHEDULE_WINDOW');
    // Deliberately excludes revision, release and generation: rollback and
    // republishing cannot repeat a previous occurrence of the same schedule.
    const occurrenceKey =
      'ns1_' + sha256(JSON.stringify([assembly.appId, schedule.id, scheduledAt]));
    try {
      if ((await claim({ occurrenceKey, appId: assembly.appId, scheduleId, scheduledAt })) !== true)
        return denied('NATIVE_SCHEDULE_REPLAY', occurrenceKey);
    } catch {
      return denied('NATIVE_SCHEDULE_STORE', occurrenceKey);
    }
    let refreshed: NativeSchedulePrincipal<DispatchContext> | undefined;
    try {
      refreshed = await permitted();
    } catch {
      return denied('NATIVE_SCHEDULE_DENIED', occurrenceKey);
    }
    if (!refreshed) return denied('NATIVE_SCHEDULE_DENIED', occurrenceKey);
    if (!stillSelected()) return denied('NATIVE_SCHEDULE_STALE', occurrenceKey);
    if (!inWindow()) return denied('NATIVE_SCHEDULE_WINDOW', occurrenceKey);
    const selection = Object.freeze({
      generation,
      releaseVersion: selected.releaseVersion,
      assemblyVersion: assembly.assemblyVersion,
    });
    try {
      const result = await dispatch(
        {
          generation,
          actionId: schedule.actionId,
          input: { occurrenceKey, scheduledAt, scheduleId, scheduleRevision },
        },
        refreshed.dispatchContext,
      );
      return result.ok
        ? { ok: true, occurrenceKey, selection, result }
        : { ok: false, code: 'NATIVE_SCHEDULE_DISPATCH', occurrenceKey, result };
    } catch {
      return denied('NATIVE_SCHEDULE_DISPATCH', occurrenceKey);
    }
  }
  return Object.freeze({ tick });
}
