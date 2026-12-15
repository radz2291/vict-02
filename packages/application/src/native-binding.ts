import type { ApplicationRelease, Contract } from '@victframework/sdk';
import { isCompiledApplicationPlan, type ApplicationPlan } from './compile.js';
import type { ApplicationDataAdapter } from './data.js';
import { DescriptionError, structuralToken } from './description.js';
import type { LocalInstallationAuthorities } from './installation-description.js';
import { createLocalDescriptionSlot } from './local-description-slot.js';
import {
  readNativeApplicationAssembly,
  type NativeSelectedApplicationAssembly,
} from './native-application-assembly.js';
import type { ActionResult, ApplicationRenderer, ComponentRegistry } from './renderer.js';
import { sha256 } from './sha256.js';

type RuntimeEvidence = Pick<
  LocalInstallationAuthorities,
  'readSelection' | 'readActivationIdentity'
>;
type ContractRef = { readonly id: string; readonly revision: string };
type SelectedGraph = {
  readonly id: string;
  readonly version: string;
  readonly activationVersion: string;
  readonly capabilitySetVersion: string;
  readonly entryNodeId: string;
};
type WorkflowRun = {
  readonly runId: string;
  readonly graphId: string;
  readonly graphVersion: string;
  readonly capabilitySetVersion: string;
  readonly activationVersion: string;
  readonly status: string;
  readonly output?: unknown;
};

export interface NativeWorkflowRegistration {
  readonly actionId: string;
  readonly graphId: string;
  readonly activationVersion: string;
  /** Real runtime of the mounted release; run snapshots its current activation synchronously. */
  readonly runtime: {
    activeGraph(): SelectedGraph | undefined;
    run(input: unknown, options: { readonly mode: 'normal' }): Promise<WorkflowRun>;
  };
  /** Catalog used by that runtime; never request-supplied. */
  readonly catalog: {
    get(version: string): Promise<
      | {
          readonly activationVersion: string;
          readonly graphId: string;
          readonly graphVersion: string;
          readonly capabilitySetVersion: string;
          readonly canonicalManifest: string;
        }
      | undefined
    >;
  };
}

/** Host authority supplies the actor and release, never the browser. */
export interface NativeAgentActionContext {
  readonly actorId: string;
  readonly permissions: readonly string[];
  readonly releaseVersion: string;
}
export interface NativeAgentActionOutcome {
  readonly turnId: string;
  readonly value: unknown;
}
export type NativeAgentActionRegistration<Context = unknown> = {
  readonly actionId: string;
  readonly capabilityId: string;
  readonly capabilityRevision: string;
  readonly input: ContractRef;
  readonly output: ContractRef;
} & (
  | {
      readonly operation: 'send';
      start(
        input: unknown,
        context: NativeAgentActionContext,
        requestContext: Context,
      ): Promise<NativeAgentActionOutcome>;
    }
  | {
      readonly operation: 'stop';
      cancel(
        input: unknown,
        context: NativeAgentActionContext,
        requestContext: Context,
      ): Promise<NativeAgentActionOutcome>;
    }
);

/** Trusted composition surface. Control must atomically validate and claim the
 * durable confirmation; neither the browser nor this host creates it. */
export interface NativeOwnerCommandScope extends NativeAgentActionContext {
  readonly generation: string;
  readonly applicationId: string;
  readonly actionId: string;
  readonly resourceId: string;
  readonly operation: string;
  readonly recordId: string;
  readonly confirmationId: string;
}
export interface NativeOwnerCommandRegistration<Context = unknown> {
  readonly action: ContractRef;
  readonly resource: ContractRef;
  readonly operation: string;
  readonly permission: string;
  readonly input: ContractRef;
  readonly output: ContractRef;
  executeConfirmed(
    input: unknown,
    scope: Readonly<NativeOwnerCommandScope>,
    context: Context,
  ): Promise<
    | { readonly state: 'denied' | 'uncertain' }
    | { readonly state: 'acknowledged'; readonly confirmationId: string; readonly value: unknown }
  >;
}
export interface NativeOwnerCommandRequest extends NativeActionRequest {
  readonly releaseVersion: string;
  readonly recordId: string;
  readonly confirmationId: string;
}
export interface NativeApplicationMount {
  readonly deploymentRef: string;
  readonly plan: ApplicationPlan;
  readonly releaseManifest: ApplicationRelease;
  readonly renderer: ApplicationRenderer;
  readonly componentRegistry?: ComponentRegistry;
  readonly dataAdapter: ApplicationDataAdapter;
  readonly contracts: readonly Contract[];
  readonly workflows: readonly NativeWorkflowRegistration[];
  readonly agentActions?: readonly NativeAgentActionRegistration[];
  readonly ownerCommands?: readonly NativeOwnerCommandRegistration[];
  /** Passive source reading the same selected native activation, not run evidence. */
  readonly runtime: RuntimeEvidence;
}
export interface NativeActionRequest {
  readonly generation: string;
  readonly actionId: string;
  readonly input?: unknown;
  readonly recordId?: string;
}
export interface NativeActionReceipt {
  readonly generation: string;
  readonly releaseVersion: string;
  readonly actionId: string;
  readonly activationVersion?: string;
  readonly runId?: string;
  readonly runStatus?: 'completed' | 'not-completed';
  readonly agentTurnId?: string;
  readonly agentTurnOperation?: 'send' | 'stop';
  readonly ownerConfirmationId?: string;
  /** Acknowledgement by the selected provider, not general exactly-once proof. */
  readonly effect: 'acknowledged' | 'uncertain';
}
export type NativeActionResult = ActionResult & { readonly receipt?: NativeActionReceipt };
export interface NativeActor {
  readonly actor: string;
  readonly permissions: readonly string[];
}

type BindingTarget =
  | {
      readonly kind: 'workflow';
      readonly actionId: string;
      readonly graphId: string;
      readonly activationVersion: string;
    }
  | {
      readonly kind: 'mutation';
      readonly actionId: string;
      readonly resourceId: string;
      readonly effect: 'read' | 'write';
    }
  | {
      readonly kind: 'owner-command';
      readonly actionId: string;
      readonly resourceId: string;
      readonly operation: string;
      readonly effect: 'irreversible';
      readonly permission: string;
      readonly inputContract: ContractRef;
      readonly outputContract: ContractRef;
    }
  | {
      readonly kind: 'agent-turn';
      readonly actionId: string;
      readonly operation: NativeAgentActionRegistration['operation'];
      readonly capabilityId: string;
      readonly capabilityRevision: string;
      readonly scope: 'agent.turn.start' | 'agent.turn.cancel';
      readonly inputContract: ContractRef;
      readonly outputContract: ContractRef;
    };
export interface NativeHostDescriptionEvidence {
  readonly digest: string;
  readonly targets: readonly BindingTarget[];
}
export interface NativeHostEvidenceHandle {
  readonly __nativeHostEvidenceHandle?: never;
}
const issued = new WeakMap<
  NativeHostEvidenceHandle,
  { readonly plan: ApplicationPlan; readonly evidence: NativeHostDescriptionEvidence }
>();
export function readNativeHostEvidence(
  handle: NativeHostEvidenceHandle,
  plan: ApplicationPlan,
): NativeHostDescriptionEvidence | undefined {
  const known = issued.get(handle);
  return known?.plan === plan ? known.evidence : undefined;
}

type Binding = BindingTarget & {
  readonly permissions: readonly string[];
  readonly input: Contract;
  readonly output?: Contract;
} & (
    | {
        readonly kind: 'workflow';
        readonly provider: NativeWorkflowRegistration;
        readonly exact: SelectedGraph;
      }
    | { readonly kind: 'mutation'; readonly op: string }
    | {
        readonly kind: 'owner-command';
        readonly executeConfirmed: NativeOwnerCommandRegistration['executeConfirmed'];
      }
    | {
        readonly kind: 'agent-turn';
        readonly execute: (
          input: unknown,
          context: NativeAgentActionContext,
          requestContext: unknown,
        ) => Promise<NativeAgentActionOutcome>;
      }
  );
type MountedHost = {
  readonly assembly?: NativeSelectedApplicationAssembly;
  readonly plan: ApplicationPlan;
  readonly renderer: ApplicationRenderer;
  readonly componentRegistry?: ComponentRegistry;
  readonly bindings: ReadonlyMap<string, Binding>;
  readonly mutate: ApplicationDataAdapter['mutate'];
  readonly readSelection: RuntimeEvidence['readSelection'];
  readonly selectionRevisions: ReadonlyMap<string, string>;
};
const invalid = (): never => {
  throw new DescriptionError('SOURCE_CONFLICT');
};
const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid();
const values = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : invalid());
const identical = (a: unknown, b: ContractRef | undefined): boolean => {
  if (!b) return a === null;
  const x = record(a);
  return x.id === b.id && x.revision === b.revision;
};
const sameGraph = (current: SelectedGraph | undefined, exact: SelectedGraph): boolean =>
  current !== undefined &&
  current.id === exact.id &&
  current.version === exact.version &&
  current.activationVersion === exact.activationVersion &&
  current.capabilitySetVersion === exact.capabilitySetVersion &&
  current.entryNodeId === exact.entryNodeId;
const safe = (code: string): NativeActionResult => ({
  ok: false,
  code,
  message: 'The native action did not complete.',
});

/** Owner request bodies are detached plain transport data, not executable
 * values. Reject accessors rather than structuredClone invoking them. */
function snapshotOwnerInput(value: unknown, seen = new WeakSet<object>()): unknown {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  )
    return value;
  if (typeof value !== 'object' || seen.has(value)) return invalid();
  const array = Array.isArray(value);
  const prototype = Object.getPrototypeOf(value);
  if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null)
    return invalid();
  seen.add(value);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors);
  if (array) {
    const length = descriptors.length?.value;
    if (typeof length !== 'number' || keys.length !== length + 1) return invalid();
    const result: unknown[] = [];
    for (let i = 0; i < length; i++) {
      const member = descriptors[String(i)];
      if (!member || !('value' in member) || !member.enumerable) return invalid();
      result.push(snapshotOwnerInput(member.value, seen));
    }
    return Object.freeze(result);
  }
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    if (
      typeof key !== 'string' ||
      key === '__proto__' ||
      key === 'prototype' ||
      key === 'constructor'
    )
      return invalid();
    const member = descriptors[key];
    if (!member || !('value' in member) || !member.enumerable) return invalid();
    Object.defineProperty(result, key, {
      value: snapshotOwnerInput(member.value, seen),
      enumerable: true,
    });
  }
  return Object.freeze(result);
}

/** Single-process local host. Give HTTP clients the narrow dispatch/read endpoints, not this controller. */
export function createNativeApplicationHost<Context>(options: {
  readonly appId: string;
  readonly alias: string;
  readonly graphIds: readonly string[];
  readonly authorize: (
    context: Context,
  ) => NativeActor | undefined | Promise<NativeActor | undefined>;
  /** Separate deliberate owner authentication; never falls through to authorize. */
  readonly authorizeOwnerCommand?: (
    context: Context,
  ) => NativeActor | undefined | Promise<NativeActor | undefined>;
}) {
  const slot = createLocalDescriptionSlot<MountedHost>(options);
  const authenticate = options.authorize;
  const authenticateOwner = options.authorizeOwnerCommand;
  const graphIds = new Set(options.graphIds);

  async function actorWithGrants(context: Context, required: readonly string[], owner = false) {
    const actor = await (owner ? authenticateOwner?.(context) : authenticate(context));
    if (!actor || typeof actor.actor !== 'string' || !Array.isArray(actor.permissions))
      return undefined;
    const actorId = structuralToken(actor.actor);
    const permissions = Object.freeze(actor.permissions.map(structuralToken));
    if (required.some((permission) => !permissions.includes(permission))) return undefined;
    return { actorId, permissions };
  }

  async function publish(mounted: NativeApplicationMount, expectedGeneration: string | null) {
    if ((slot.currentSelection()?.generation ?? null) !== expectedGeneration) return invalid();
    const { plan, releaseManifest, deploymentRef, renderer, componentRegistry, dataAdapter } =
      mounted;
    if (!isCompiledApplicationPlan(plan)) return invalid();
    const assembly = readNativeApplicationAssembly(mounted);
    const composition = assembly?.schema === 'vict.native-composed-application-assembly@1' ? assembly : undefined;
    if ((releaseManifest.activation?.kind === 'references') !== (composition !== undefined)) return invalid();
    const readSelection = mounted.runtime.readSelection.bind(mounted.runtime);
    const readActivationIdentity = mounted.runtime.readActivationIdentity.bind(mounted.runtime);
    const mutate = dataAdapter.mutate.bind(dataAdapter);
    if (typeof renderer.render !== 'function' || typeof dataAdapter.query !== 'function')
      return invalid();
    if (plan.components.length && !componentRegistry) return invalid();
    for (const reference of plan.components)
      if (!componentRegistry?.resolve(reference).ok) return invalid();

    const contracts = new Map<string, Contract[]>();
    for (const contract of mounted.contracts) {
      structuralToken(contract.id);
      structuralToken(contract.revision);
      const versions = contracts.get(contract.id) ?? [];
      if (
        typeof contract.parse !== 'function' ||
        versions.some((v) => v.revision === contract.revision)
      )
        return invalid();
      versions.push(
        Object.freeze({
          id: contract.id,
          revision: contract.revision,
          expected: contract.expected,
          parse: contract.parse.bind(contract),
        }),
      );
      contracts.set(contract.id, versions);
    }
    if (
      assembly?.contractRefs.some(
        (ref) => !contracts.get(ref.id)?.some((registered) => registered.revision === ref.revision),
      )
    )
      return invalid();
    function contract(id: string, revision?: string): Contract {
      const matches = (contracts.get(id) ?? []).filter(
        (value) => revision === undefined || value.revision === revision,
      );
      if (matches.length !== 1 || !matches[0]) return invalid();
      return matches[0];
    }
    const workflowByAction = new Map<string, NativeWorkflowRegistration>();
    for (const registered of mounted.workflows) {
      if (workflowByAction.has(registered.actionId)) return invalid();
      workflowByAction.set(
        registered.actionId,
        Object.freeze({
          actionId: registered.actionId,
          graphId: registered.graphId,
          activationVersion: registered.activationVersion,
          runtime: Object.freeze({
            activeGraph: registered.runtime.activeGraph.bind(registered.runtime),
            run: registered.runtime.run.bind(registered.runtime),
          }),
          catalog: Object.freeze({ get: registered.catalog.get.bind(registered.catalog) }),
        }),
      );
    }
    const agentActionById = new Map<string, NativeAgentActionRegistration>();
    for (const registration of mounted.agentActions ?? []) {
      const actionId = structuralToken(registration.actionId);
      if (agentActionById.has(actionId) || workflowByAction.has(actionId)) return invalid();
      agentActionById.set(actionId, registration);
    }
    const ownerCommands = new Map<string, NativeOwnerCommandRegistration>();
    for (const registration of mounted.ownerCommands ?? []) {
      const actionId = structuralToken(registration.action.id);
      if (
        !authenticateOwner ||
        ownerCommands.has(actionId) ||
        agentActionById.has(actionId) ||
        workflowByAction.has(actionId)
      )
        return invalid();
      ownerCommands.set(actionId, registration);
    }
    const bindings = new Map<string, Binding>();
    const targets: BindingTarget[] = [];
    for (const action of Object.values(plan.actions)) {
      if (action.kind !== 'capability' && action.kind !== 'mutation') continue;
      const input = contract(action.inputContractId, action.inputContractRevision);
      const output =
        action.outputContractId === undefined
          ? undefined
          : contract(action.outputContractId, action.outputContractRevision);
      const codecs = { input, ...(output === undefined ? {} : { output }) };
      if (action.kind === 'mutation') {
        const resource = plan.resources[action.resourceId];
        const operation = resource?.mutations?.find((entry) => entry.op === action.op);
        if (
          !resource ||
          resource.revision !== action.resourceRevision ||
          !operation ||
          (operation.inputContractId ?? resource.inputContract) !== input.id ||
          (operation.outputContractId ?? resource.outputContract) !== output?.id
        )
          return invalid();
        const permissions = [
          ...new Set([
            ...(resource.authorization?.permissions ?? []),
            ...(operation.permissions ?? []),
          ]),
        ]
          .map(structuralToken)
          .sort();
        if (operation.effect === 'irreversible') {
          const registration = ownerCommands.get(action.id);
          if (
            !registration ||
            !output ||
            !identical(registration.action, action) ||
            !identical(registration.resource, resource) ||
            registration.operation !== operation.op ||
            !operation.permissions?.includes(structuralToken(registration.permission)) ||
            !identical(registration.input, input) ||
            !identical(registration.output, output) ||
            typeof registration.executeConfirmed !== 'function' ||
            (assembly &&
              ![input, output].every((codec) =>
                assembly.contractRefs.some((ref) => identical(ref, codec)),
              ))
          )
            return invalid();
          const target = Object.freeze({
            kind: 'owner-command' as const,
            actionId: action.id,
            resourceId: resource.id,
            operation: operation.op,
            effect: 'irreversible' as const,
            permission: registration.permission,
            inputContract: Object.freeze({ id: input.id, revision: input.revision }),
            outputContract: Object.freeze({ id: output.id, revision: output.revision }),
          });
          targets.push(target);
          bindings.set(
            action.id,
            Object.freeze({
              ...target,
              input,
              output,
              permissions: Object.freeze(permissions),
              executeConfirmed: registration.executeConfirmed.bind(registration),
            }),
          );
          ownerCommands.delete(action.id);
          continue;
        }
        const target = Object.freeze({
          kind: 'mutation' as const,
          actionId: action.id,
          resourceId: resource.id,
          effect: operation.effect,
        });
        targets.push(target);
        bindings.set(
          action.id,
          Object.freeze({
            ...target,
            ...codecs,
            permissions: Object.freeze(permissions),
            op: operation.op,
          }),
        );
        continue;
      }

      const agentAction = agentActionById.get(action.id);
      if (agentAction) {
        const { operation, capabilityId, capabilityRevision } = agentAction;
        if (
          (operation !== 'send' && operation !== 'stop') ||
          action.capabilityId !== capabilityId ||
          action.capabilityRevision !== capabilityRevision ||
          !identical(agentAction.input, input) ||
          !output ||
          !identical(agentAction.output, output) ||
          (assembly &&
            (!assembly.capabilityRefs.some(
              (ref) => ref.id === capabilityId && ref.revision === capabilityRevision,
            ) ||
              ![input, output].every((codec) =>
                assembly.contractRefs.some((ref) => identical(ref, codec)),
              )))
        )
          return invalid();
        const handler = operation === 'send' ? agentAction.start : agentAction.cancel;
        if (typeof handler !== 'function') return invalid();
        const scope = operation === 'send' ? 'agent.turn.start' : 'agent.turn.cancel';
        const target = Object.freeze({
          kind: 'agent-turn' as const,
          actionId: action.id,
          operation,
          capabilityId,
          capabilityRevision,
          scope,
          inputContract: Object.freeze({ id: input.id, revision: input.revision }),
          outputContract: Object.freeze({ id: output.id, revision: output.revision }),
        });
        targets.push(target);
        bindings.set(
          action.id,
          Object.freeze({
            ...target,
            ...codecs,
            permissions: Object.freeze([scope]),
            execute: handler.bind(agentAction),
          }),
        );
        agentActionById.delete(action.id);
        continue;
      }

      const provider = workflowByAction.get(action.id);
      if (!provider || !graphIds.has(provider.graphId)) return invalid();
      workflowByAction.delete(action.id);
      const version = structuralToken(provider.activationVersion);
      const graphId = structuralToken(provider.graphId);
      if (
        composition
          ? !composition.workflows.some((row) => row.actionId === action.id &&
              row.graphId === graphId && row.activationVersion === version)
          : releaseManifest.activation?.kind !== 'reference' ||
            releaseManifest.activation.activationVersion !== version
      )
        return invalid();
      const stored = await provider.catalog.get(version);
      if (!stored || stored.graphId !== graphId || stored.activationVersion !== version)
        return invalid();
      const manifest = record(JSON.parse(stored.canonicalManifest) as unknown);
      const graph = record(manifest.graph);
      const entryNodeId = graph.entry;
      if (
        manifest.graphId !== graphId ||
        graph.id !== graphId ||
        manifest.activationVersion !== version ||
        manifest.graphVersion !== stored.graphVersion ||
        manifest.capabilitySetVersion !== stored.capabilitySetVersion ||
        typeof entryNodeId !== 'string'
      )
        return invalid();
      const entry = values(graph.nodes)
        .map(record)
        .find((node) => node.id === entryNodeId);
      if (entry?.capability !== action.capabilityId) return invalid();
      const effective = values(manifest.bindings).map(record);
      const matched = effective.filter((entry) => entry.capability === action.capabilityId);
      const entryBinding = matched[0];
      if (
        matched.length !== 1 ||
        !entryBinding ||
        entryBinding.revision !== action.capabilityRevision ||
        !identical(entryBinding.input, input) ||
        !identical(entryBinding.output, output)
      )
        return invalid();
      const needed = new Set<string>();
      for (const item of effective) {
        if (
          assembly &&
          (!assembly.capabilityRefs.some(
            (ref) => ref.id === item.capability && ref.revision === item.revision,
          ) ||
            [item.input, item.output].some(
              (codec) =>
                codec !== null && !assembly.contractRefs.some((ref) => identical(codec, ref)),
            ))
        )
          return invalid();
        if (!['pure', 'read', 'write'].includes(String(item.effect))) return invalid();
        if (item.authority === undefined) continue;
        const perms = record(item.authority).permissions;
        if (perms === undefined) continue;
        for (const permission of values(perms)) {
          if (typeof permission !== 'string') return invalid();
          needed.add(structuralToken(permission));
        }
      }
      const exact = Object.freeze({
        id: graphId,
        activationVersion: version,
        version: stored.graphVersion,
        capabilitySetVersion: stored.capabilitySetVersion,
        entryNodeId,
      });
      if (!sameGraph(provider.runtime.activeGraph(), exact)) return invalid();
      const target = Object.freeze({
        kind: 'workflow' as const,
        actionId: action.id,
        graphId,
        activationVersion: version,
      });
      targets.push(target);
      bindings.set(
        action.id,
        Object.freeze({
          ...target,
          ...codecs,
          permissions: Object.freeze([...needed].sort()),
          provider,
          exact,
        }),
      );
    }
    if (workflowByAction.size || agentActionById.size || ownerCommands.size) return invalid();
    const pinned = [...bindings.values()].filter((value) => value.kind === 'workflow')
      .sort((a, b) => a.graphId < b.graphId ? -1 : a.graphId > b.graphId ? 1 : 0);
    if (composition && (pinned.length !== composition.workflows.length ||
        new Set(pinned.map(({ graphId }) => graphId)).size !== pinned.length)) return invalid();
    const selectionRevisions = new Map<string, string>();
    for (const binding of pinned) {
      const evidence = await readSelection(
        binding.graphId,
        'native-preparation',
        new AbortController().signal,
      );
      if (evidence.state !== 'selected' || evidence.activationVersion !== binding.activationVersion)
        return invalid();
      selectionRevisions.set(binding.graphId, structuralToken(evidence.revision));
      const actual = await readActivationIdentity(
        binding.activationVersion,
        'native-preparation',
        new AbortController().signal,
      );
      const structure = actual?.structure;
      if (
        !structure ||
        actual.graphId !== binding.graphId ||
        actual.activationVersion !== binding.activationVersion ||
        structure.graphId !== binding.graphId ||
        structure.activationVersion !== binding.activationVersion ||
        structure.graphVersion !== binding.exact.version ||
        structure.entry !== binding.exact.entryNodeId
      )
        return invalid();
    }
    if (pinned.some((binding) => !sameGraph(binding.provider.runtime.activeGraph(), binding.exact)))
      return invalid();
    const handle: NativeHostEvidenceHandle = Object.freeze({});
    const sorted = Object.freeze(
      targets.sort((a, b) => (a.actionId < b.actionId ? -1 : a.actionId > b.actionId ? 1 : 0)),
    );
    const evidence = Object.freeze({
      digest: 'sha256:' + sha256(JSON.stringify(sorted)),
      targets: sorted,
    });
    issued.set(handle, { plan, evidence });
    const first = pinned[0];
    return slot.publish(
      {
        deploymentRef,
        plan,
        releaseManifest,
        nativeEvidence: handle,
        host: Object.freeze({
          ...(assembly ? { assembly } : {}),
          plan,
          renderer,
          ...(componentRegistry ? { componentRegistry } : {}),
          bindings,
          mutate,
          readSelection,
          selectionRevisions,
        }),
        bindings: {
          renderer,
          dataAdapter,
          ...(componentRegistry ? { componentRegistry: componentRegistry.identity() } : {}),
          ...(composition ? {
            selectedActivationReferences: pinned.map(({ graphId, activationVersion }) => ({ graphId, activationVersion })),
            selectedCompositionVersion: composition.assemblyVersion,
          } : first ? { selectedActivationVersion: first.activationVersion } : {}),
        },
        runtime: {
          async readSelection(graph, scope, signal) {
            // Graph catalogue identities not mounted in this composed release
            // cannot leak as selected via a retained catalogue/adapter.
            if (composition && !selectionRevisions.has(graph)) return { state: 'unknown' };
            const result = await readSelection(graph, scope, signal);
            if (
              pinned.some(
                (target) =>
                  target.graphId === graph &&
                  (!sameGraph(target.provider.runtime.activeGraph(), target.exact) ||
                    result.state !== 'selected' ||
                    result.activationVersion !== target.activationVersion ||
                    result.revision !== selectionRevisions.get(graph)),
              )
            )
              return { state: 'unknown' };
            return result;
          },
          readActivationIdentity,
        },
      },
      expectedGeneration,
    );
  }

  async function dispatch(
    request: NativeActionRequest,
    context: Context,
  ): Promise<NativeActionResult> {
    try {
      const provided = record(request);
      const prototype = Object.getPrototypeOf(provided);
      const fields = Object.getOwnPropertyDescriptors(provided);
      const allowed = ['generation', 'actionId', 'input', 'recordId'];
      if (
        (prototype !== Object.prototype && prototype !== null) ||
        Reflect.ownKeys(fields).some(
          (key) => typeof key !== 'string' || !allowed.includes(key) || !('value' in fields[key]!),
        )
      )
        return safe('NATIVE_INVALID_REQUEST');
      const generation: unknown = fields.generation?.value;
      const actionId: unknown = fields.actionId?.value;
      const recordId: unknown = fields.recordId?.value;
      const input: unknown = fields.input?.value;
      if (
        typeof generation !== 'string' ||
        typeof actionId !== 'string' ||
        (recordId !== undefined && typeof recordId !== 'string')
      )
        return safe('NATIVE_INVALID_REQUEST');
      const selection = slot.currentSelection();
      const host = slot.currentHost();
      if (!selection || !host || generation !== selection.generation)
        return safe('NATIVE_STALE_GENERATION');
      const binding = host.bindings.get(actionId);
      if (!binding || binding.kind === 'owner-command') return safe('NATIVE_UNKNOWN_ACTION');
      const actor = await actorWithGrants(context, binding.permissions);
      if (!actor) return safe('NATIVE_DENIED');
      const { actorId, permissions } = actor;
      if (!binding.input.parse(input).ok) return safe('NATIVE_CONTRACT_REJECTED');
      if (slot.currentSelection() !== selection) return safe('NATIVE_STALE_GENERATION');
      const base = { ...selection, actionId: binding.actionId };
      if (binding.kind === 'mutation') {
        const receipt = { ...base, effect: 'uncertain' as const };
        try {
          const result = await host.mutate(
            {
              resourceId: binding.resourceId,
              op: binding.op,
              input,
              ...(recordId === undefined ? {} : { id: recordId }),
            },
            { actor: actorId, permissions, effect: binding.effect },
          );
          if (!result.ok) return { ...safe('NATIVE_MUTATION_REFUSED'), receipt };
          const value = result.row ?? null;
          if (binding.output && !binding.output.parse(value).ok)
            return { ...safe('NATIVE_OUTPUT_REJECTED'), receipt };
          return { ok: true, value, receipt: { ...base, effect: 'acknowledged' } };
        } catch {
          return { ...safe('NATIVE_EFFECT_UNCERTAIN'), receipt };
        }
      }
      if (recordId !== undefined) return safe('NATIVE_INVALID_REQUEST');
      if (binding.kind === 'agent-turn') {
        const receipt = {
          ...base,
          agentTurnOperation: binding.operation,
          effect: 'uncertain' as const,
        };
        try {
          const effect = await binding.execute(
            input,
            Object.freeze({
              actorId,
              permissions,
              releaseVersion: selection.releaseVersion,
            }),
            context,
          );
          const acknowledged = {
            ...receipt,
            agentTurnId: structuralToken(effect.turnId),
            effect: 'acknowledged' as const,
          };
          if (!binding.output?.parse(effect.value).ok)
            return { ...safe('NATIVE_OUTPUT_REJECTED'), receipt: acknowledged };
          return { ok: true, value: effect.value, receipt: acknowledged };
        } catch {
          return { ...safe('NATIVE_EFFECT_UNCERTAIN'), receipt };
        }
      }
      const selected = await host.readSelection(
        binding.graphId,
        selection.generation,
        new AbortController().signal,
      );
      if (slot.currentSelection() !== selection) return safe('NATIVE_STALE_GENERATION');
      // The catalog read can suspend after the first grant check. Re-resolve the
      // same server principal immediately before admission; no client claim can
      // carry a grant across that await.
      const admitted = await actorWithGrants(context, binding.permissions);
      if (slot.currentSelection() !== selection) return safe('NATIVE_STALE_GENERATION');
      if (!admitted || admitted.actorId !== actorId) return safe('NATIVE_DENIED');
      if (
        selected.state !== 'selected' ||
        selected.activationVersion !== binding.activationVersion ||
        selected.revision !== host.selectionRevisions.get(binding.graphId) ||
        !sameGraph(binding.provider.runtime.activeGraph(), binding.exact)
      )
        return safe('NATIVE_BINDING_CHANGED');
      const receipt = {
        ...base,
        activationVersion: binding.activationVersion,
        effect: 'uncertain' as const,
      };
      try {
        const run = await binding.provider.runtime.run(input, { mode: 'normal' });
        if (
          run.graphId !== binding.graphId ||
          run.activationVersion !== binding.activationVersion ||
          run.graphVersion !== binding.exact.version ||
          run.capabilitySetVersion !== binding.exact.capabilitySetVersion
        )
          return { ...safe('NATIVE_EFFECT_UNCERTAIN'), receipt };
        const exactReceipt = {
          ...receipt,
          runId: structuralToken(run.runId),
          runStatus:
            run.status === 'completed' ? ('completed' as const) : ('not-completed' as const),
        };
        if (run.status !== 'completed')
          return { ...safe('NATIVE_EFFECT_UNCERTAIN'), receipt: exactReceipt };
        if (binding.output && !binding.output.parse(run.output).ok)
          return { ...safe('NATIVE_OUTPUT_REJECTED'), receipt: exactReceipt };
        return {
          ok: true,
          value: run.output ?? null,
          receipt: exactReceipt,
        };
      } catch {
        return { ...safe('NATIVE_EFFECT_UNCERTAIN'), receipt };
      }
    } catch {
      return safe('NATIVE_INVALID_REQUEST');
    }
  }
  /** Trusted host only. Never expose this method through ordinary action transport.
   * The installed Control service owns confirmation, replay and outcome truth. */
  async function dispatchOwnerCommand(
    request: NativeOwnerCommandRequest,
    context: Context,
  ): Promise<NativeActionResult> {
    try {
      const value = record(request),
        prototype = Object.getPrototypeOf(value);
      const fields = Object.getOwnPropertyDescriptors(value);
      const allowed = [
        'generation',
        'releaseVersion',
        'actionId',
        'recordId',
        'confirmationId',
        'input',
      ];
      if (
        (prototype !== Object.prototype && prototype !== null) ||
        Reflect.ownKeys(fields).some(
          (key) => typeof key !== 'string' || !allowed.includes(key) || !('value' in fields[key]!),
        )
      )
        return safe('NATIVE_INVALID_REQUEST');
      const field = (key: string) => structuralToken(fields[key]?.value);
      const generation = field('generation'),
        releaseVersion = field('releaseVersion'),
        actionId = field('actionId');
      const recordId = field('recordId'),
        confirmationId = field('confirmationId');
      const selection = slot.currentSelection(),
        host = slot.currentHost();
      if (
        !selection ||
        !host ||
        generation !== selection.generation ||
        releaseVersion !== selection.releaseVersion
      )
        return safe('NATIVE_STALE_GENERATION');
      const binding = host.bindings.get(actionId);
      if (binding?.kind !== 'owner-command') return safe('NATIVE_UNKNOWN_ACTION');
      const input = snapshotOwnerInput(fields.input?.value);
      const actor = await actorWithGrants(context, binding.permissions, true);
      if (!actor) return safe('NATIVE_DENIED');
      const parsed = binding.input.parse(input);
      if (!parsed.ok) return safe('NATIVE_CONTRACT_REJECTED');
      if (slot.currentSelection() !== selection) return safe('NATIVE_STALE_GENERATION');
      const scope = Object.freeze({
        ...actor,
        generation,
        releaseVersion,
        applicationId: host.plan.applicationId,
        actionId,
        resourceId: binding.resourceId,
        operation: binding.operation,
        recordId,
        confirmationId,
      });
      const receipt = {
        ...selection,
        actionId,
        ownerConfirmationId: confirmationId,
        effect: 'uncertain' as const,
      };
      try {
        const result = await binding.executeConfirmed(parsed.value, scope, context);
        if (result.state === 'denied') return safe('NATIVE_OWNER_CONFIRMATION_DENIED');
        if (result.state !== 'acknowledged' || result.confirmationId !== confirmationId)
          return { ...safe('NATIVE_EFFECT_UNCERTAIN'), receipt };
        const output = binding.output?.parse(result.value);
        if (!output?.ok) return { ...safe('NATIVE_OUTPUT_REJECTED'), receipt };
        return { ok: true, value: output.value, receipt: { ...receipt, effect: 'acknowledged' } };
      } catch {
        return { ...safe('NATIVE_EFFECT_UNCERTAIN'), receipt };
      }
    } catch {
      return safe('NATIVE_INVALID_REQUEST');
    }
  }

  return Object.freeze({
    publish,
    dispatch,
    dispatchOwnerCommand,
    inspect: slot.inspect,
    current() {
      const selection = slot.currentSelection();
      const host = slot.currentHost();
      if (!selection || !host) return undefined;
      const { plan, renderer, componentRegistry, assembly } = host;
      return Object.freeze({
        ...selection,
        ...(assembly ? { assembly } : {}),
        plan,
        renderer,
        ...(componentRegistry ? { componentRegistry } : {}),
      });
    },
  });
}
