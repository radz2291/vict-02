/*! Quellight modified this adapter for VHOST-025 to verify current durable message IDs and final assistant text and preserve output-free saves. See NOTICE and LICENSE. */
import { nativeRecallToolBinding } from './native-recall.js';
import { Agent } from '@mastra/core/agent';
import { ModelRouterLanguageModel } from '@mastra/core/llm';
import { RequestContext } from '@mastra/core/request-context';
import type { MastraDBMessage } from '@mastra/core/agent/message-list';
import { removeWorkingMemoryTags } from '@mastra/core/memory';
import { Mastra } from '@mastra/core';
import { Memory } from '@mastra/memory';
import type { Observability } from '@mastra/observability';
import { Observability as ObservabilityClass, MastraStorageExporter } from '@mastra/observability';
import type {
  VictMastraStore,
  MastraThreadCoordination,
  MastraThreadTurnHandle,
} from './storage-types.js';
import { MastraMemoryService } from './native-memory.js';
import { HostedPostgresMastraStore } from './postgres-storage.js';
import { MastraSanitizedLogger } from './safe-logger.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { awaitAgentDelivery, snapshotAgentTurnFileRefs } from '@victframework/runtime';
import type {
  AgentProfileActivation,
  AgentTurnExecutionContext,
  AgentTurnOutcome,
  AgentTurnRequest,
  ProductAgentPort,
} from '@victframework/runtime';
import type { AgentStreamEvent, AgentStreamUsage } from '@victframework/contracts';
import {
  MASTRA_ADAPTER_COMPATIBILITY,
  MASTRA_POSTGRES_ADAPTER_COMPATIBILITY,
  MASTRA_MANAGED_MEMORY_ADAPTER_COMPATIBILITY,
  MASTRA_SOURCE_RECALL_ADAPTER_COMPATIBILITY,
  MASTRA_RECOVERABLE_MEMORY_ADAPTER_COMPATIBILITY,
  type MastraPinnedPackageName,
} from './compatibility.js';
import {
  bridgeHelperToolToMastra,
  sanitizeToolName,
  type HelperToolGateVerdict,
} from './helper-tools.js';
import {
  normalizeCapabilityToolResultEvent,
  sanitizeCapabilityToolName,
  isGovernedDiscoveryReadTool,
  capabilityInputValidationHooks,
} from './tool-bridge.js';
import { isCapabilityToolFailureCode } from './tool-bridge.js';
import { inspectControlField } from './control-envelope.js';
import { VictMastraCompositionError } from './memory.js';
import { governedToolSearchTools, openGovernedToolSearch, type GovernedToolSearchPolicy } from './governed-tool-search.js';
import { governedSkillToolNames, openGovernedSkills, type GovernedSkillPolicy } from './governed-skills.js';
import { LibSQLStore } from '@mastra/libsql';
import { bindSharedWorkingMemoryModel, isConcreteWorkingMemoryModel, openSharedWorkingMemoryTurn,
  type SharedWorkingMemoryPolicy, type SharedWorkingMemoryTurn } from './shared-working-memory.js';
import { routeForGovernedFileContext, openGovernedFileContext,
  type OpenGovernedFileContext } from './governed-file-context.js';
import { appendSettledGuardedToolTurn } from './guarded-completion.js';
import { assertBranchStoreAgentMode, guardedBranchLifecycle, guardedBranchMemoryOptions, isGuardedBranchStore } from './branch-store-protection.js';

/**
 * The Mastra-backed `ProductAgentPort` implementation (Stage 06A).
 *
 * Construction and turn discipline (AI-004, amendment §6.4):
 * - the adapter is built from ONE immutable `AgentProfileActivation`
 *   snapshot; every Mastra primitive it owns (Agent, Memory, tools,
 *   observability) is DERIVED from that frozen snapshot and the dedicated
 *   store — never from a live registry;
 * - the profile's adapter compatibility marker and every pinned runtime
 *   package version MUST exactly match this adapter build's supported
 *   marker BEFORE any model factory is invoked (fail closed);
 * - `modelFactory` is invoked EXACTLY ONCE; the returned model instance is
 *   the instance that executes every turn, and the observed provider/model
 *   metadata is derived from THAT SAME instance (never from a discarded
 *   model);
 * - all configuration is defensively captured at construction: later
 *   caller mutation of the config object has no effect on any turn;
 * - a turn receives ONLY the snapshot it pins: later registry mutation or
 *   re-activation cannot affect it, and the turn never consults a live
 *   mutable registry, processor list, model profile, or tool map;
 * - results crossing back are sanitized VICT structures: raw Mastra/
 *   provider errors, stack traces, chunk types, author thrown messages,
 *   and arbitrary guardrail codes never cross the neutral boundary;
 * - the per-turn tool budget (`maxToolCalls`) is enforced independently of
 *   the step limit through a turn-scoped async context — counts never leak
 *   between concurrent turns.
 */

/** Stable sanitized adapter-level failure codes (never raw content). */
export type MastraAdapterErrorCode =
  | 'VICT_MASTRA_ADAPTER_COMPATIBILITY_MISMATCH'
  | 'VICT_MASTRA_TOOL_NAME_COLLISION'
  | 'VICT_AGENT_TRACE_POLICY_UNSAFE'
  | 'VICT_AGENT_THREAD_ACTOR_MISMATCH'
  | 'VICT_AGENT_THREAD_FENCED'
  | 'VICT_AGENT_STRUCTURED_OUTPUT_REJECTED'
  | 'VICT_AGENT_STRUCTURED_OUTPUT_FAILED'
  | 'VICT_AGENT_TOOL_LIMIT_EXCEEDED'
  | 'VICT_AGENT_TURN_PERSISTENCE_UNCONFIRMED'
  | 'VICT_AGENT_GUARDRAIL_REJECTED'
  | 'VICT_AGENT_TURN_FAILED';

/** Structured, non-echoing adapter configuration/execution failure. */
export class VictMastraAdapterError extends Error {
  readonly code: MastraAdapterErrorCode;

  constructor(code: MastraAdapterErrorCode, message: string) {
    super(message);
    this.name = 'VictMastraAdapterError';
    this.code = code;
  }
}

/** The single stable framework code for guardrail failures without a declared code. */
export const GUARDRAIL_REJECTED_CODE = 'VICT_GUARDRAIL_REJECTED';

/** Neutral payload-safe tracing policy (MSTR-008). */
export interface MastraTracingPolicy {
  /** Explicit sampling strategy (never left at defaults). */
  readonly sampling:
    | { readonly type: 'always' }
    | { readonly type: 'never' }
    | { readonly type: 'ratio'; readonly probability: number };
  /**
   * Payload-safety switches. In this Stage 06A revision hiding is MANDATORY:
   * both flags default to `true` and only `true` is accepted — full-payload
   * tracing is an explicit protected opt-in that arrives with a separate
   * retention policy in a later, explicitly governed change. The accepted
   * type is `true` only; runtime validation rejects every other value
   * (plain-JavaScript callers included) BEFORE any execution.
   */
  readonly hideInput?: true;
  readonly hideOutput?: true;
}

/** Configuration for one adapter instance. */
/** Plain, already authorized user-visible conversation text; never tool or private memory. */
export type MastraSharedConversationMessage = Readonly<{ role: 'user' | 'assistant'; content: string }>;

/** Host-only opt-in for an activation with no implicit memory input. */
export interface MastraSharedConversationBinding {
  /** Explicit private context, separately authorized for this local native turn. */
  readonly workingMemory?: SharedWorkingMemoryPolicy;
  /** Stable participant identity selected by server admission, never a browser author label. */
  readonly participantId: string;
  /** The host must authorize the frozen request and participant against the admitted conversation. */
  readPublicMessages(request: Readonly<Pick<AgentTurnRequest, 'turnId' | 'threadId' | 'actorId'>>):
    Promise<readonly MastraSharedConversationMessage[]>;
}

export type MastraSelectedFilePolicy = Readonly<Pick<OpenGovernedFileContext,'refs'|'admit'|'mediaType'> & {
  workspaceId:string;
  providerConnectionId:string;
}>;

export interface MastraProductAgentConfig {
  /** Requires a fresh one-turn adapter on the exact supported native route. */
  readonly selectedFileContext?: MastraSelectedFilePolicy;
  readonly sharedConversation?: MastraSharedConversationBinding;
  /** The dedicated file-backed Mastra store (physically separate from VICT stores). */
  readonly store: VictMastraStore;
  /**
   * Resolves the pinned model-profile declaration to a model
   * configuration. Stage 06A compositions supply the deterministic offline
   * fixture; provider-bound factories arrive in Stage 07 with credentials
   * resolved through the protected port — credential VALUES never pass
   * through this adapter. The factory is invoked EXACTLY ONCE per adapter;
   * the returned model is the instance that executes.
   */
  readonly modelFactory: (modelProfile: {
    readonly id: string;
    readonly revision: string;
    readonly routerModel: string;
    readonly provider: string;
    readonly providerCredentialVar?: string;
  }) => unknown;
  /** Sanitized operational logger; raw upstream text/objects never leave this boundary. */
  readonly logger?: MastraSanitizedLogger;
  /** Payload-safe tracing policy (defaults hide both directions). */
  readonly tracing?: MastraTracingPolicy;
  /** Injected clock (epoch ms). */
  readonly clock?: () => number;
  /**
   * The process-local thread coordinator shared with the governed deletion
   * port. REQUIRED: an in-flight turn holds its thread against deletion
   * until the turn is fully settled (deletion fences the thread and waits),
   * and a turn starting on a fenced (deleted) thread is refused — so a
   * completed deletion can never be undone by a still-running turn. An
   * unfenced configuration violates the deletion guarantee and is REJECTED
   * at construction (before any execution); the supported composition path
   * (`createGovernedMemoryDeletionPort`) hands the SAME coordinator
   * instance to both sides automatically.
   */
  readonly threadCoordinator: MastraThreadCoordination;
  /** Exact policy service for the opt-in managed-context compatibility profile. */
  readonly managedMemory?: MastraMemoryService;
  /** Optional read-only skill admission. This never changes the capability envelope. */
  readonly governedSkills?: GovernedSkillPolicy;
  readonly governedToolSearch?: GovernedToolSearchPolicy;
  /**
   * Stage 06B: the governed capability tools built by the VICT tool bridge
   * from THIS activation's frozen authority envelope. The adapter verifies
   * every provided tool name maps to a pinned envelope capability and
   * rejects any collision with helper-tool names (fail closed at
   * construction — never a silent overwrite or an authority widening).
   */
  readonly capabilityTools?: Readonly<Record<string, unknown>>;
}

/**
 * Declared trust policy for model-supplied stream metadata:
 * - a tool NAME is trusted metadata only when it matches a PINNED helper
 *   tool of this activation; anything else (including model-fabricated
 *   names) is normalized to the stable placeholder 'unknown' before it can
 *   appear in normalized events;
 * - a tool-CALL ID is a bounded correlation handle: only bounded safe
 *   identifier characters are accepted; anything else is normalized to
 *   'unknown'. Neither is ever used for authority decisions.
 */
const TOOL_CALL_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const UNTRUSTED_TOOL_METADATA_PLACEHOLDER = 'unknown';

/**
 * The resolved, adapter-owned model metadata (recorded, never hashed). */
export interface MastraAdapterMetadata {
  /** The pinned activation identity the adapter is bound to. */
  readonly agentProfileVersion: string;
  readonly activationVersion: string;
  /** Provider/model identity observed from the EXECUTING model, when supplied. */
  readonly providerModelIdentity?: string;
}

/**
 * Validate and DEEP-FREEZE the tracing policy at the public runtime
 * boundary. Enforced for every caller (plain JavaScript included):
 * - `hideInput`/`hideOutput` may be ABSENT (safe default `true` applies);
 *   when supplied they must be EXACTLY `true` — `false`, strings, numbers,
 *   and hostile values fail configuration;
 * - `sampling` must be a recognized strategy with a finite probability in
 *   [0, 1] for the ratio strategy.
 * A configuration using `hideInput: false` or `hideOutput: false` is
 * rejected before any model or store interaction.
 */
function validateAndFreezeTracingPolicy(
  policy: MastraTracingPolicy | undefined,
): Readonly<Required<MastraTracingPolicy>> {
  try {
    return validateAndFreezeTracingPolicyUnsafe(policy);
  } catch (error) {
    if (error instanceof VictMastraAdapterError) {
      throw error;
    }
    // Hostile getters/proxies (a property access that THROWS) are untrusted
    // configuration: the failure is sanitized to the stable, non-echoing
    // policy code — the raw error (and any canary it carries) never escapes.
    throw new VictMastraAdapterError(
      'VICT_AGENT_TRACE_POLICY_UNSAFE',
      'The tracing policy could not be validated safely; hostile property access is rejected.',
    );
  }
}

function validateAndFreezeTracingPolicyUnsafe(
  policy: MastraTracingPolicy | undefined,
): Readonly<Required<MastraTracingPolicy>> {
  const resolved: {
    sampling: MastraTracingPolicy['sampling'];
    hideInput: true;
    hideOutput: true;
  } = {
    sampling: { type: 'always' },
    hideInput: true,
    hideOutput: true,
  };
  if (policy !== undefined) {
    if (typeof policy !== 'object' || policy === null || Array.isArray(policy)) {
      throw new VictMastraAdapterError(
        'VICT_AGENT_TRACE_POLICY_UNSAFE',
        'The tracing policy must be a plain object.',
      );
    }
    for (const key of Object.keys(policy)) {
      if (!['sampling', 'hideInput', 'hideOutput'].includes(key)) {
        throw new VictMastraAdapterError(
          'VICT_AGENT_TRACE_POLICY_UNSAFE',
          `The tracing policy declares unknown field '${key}'; the policy schema is closed.`,
        );
      }
    }
    if (policy.hideInput !== undefined && policy.hideInput !== true) {
      throw new VictMastraAdapterError(
        'VICT_AGENT_TRACE_POLICY_UNSAFE',
        "The tracing policy 'hideInput' may be absent (safe default true) or exactly true; every other value — including false — is rejected.",
      );
    }
    if (policy.hideOutput !== undefined && policy.hideOutput !== true) {
      throw new VictMastraAdapterError(
        'VICT_AGENT_TRACE_POLICY_UNSAFE',
        "The tracing policy 'hideOutput' may be absent (safe default true) or exactly true; every other value — including false — is rejected.",
      );
    }
    if (policy.sampling !== undefined) {
      const sampling = policy.sampling as Record<string, unknown>;
      if (typeof sampling !== 'object' || sampling === null) {
        throw new VictMastraAdapterError(
          'VICT_AGENT_TRACE_POLICY_UNSAFE',
          'The tracing sampling strategy must be a plain object.',
        );
      }
      if (sampling['type'] === 'always' || sampling['type'] === 'never') {
        resolved.sampling =
          sampling['type'] === 'always'
            ? ({ type: 'always' } as const)
            : ({ type: 'never' } as const);
      } else if (sampling['type'] === 'ratio') {
        const probability = sampling['probability'];
        if (
          typeof probability !== 'number' ||
          !Number.isFinite(probability) ||
          probability < 0 ||
          probability > 1
        ) {
          throw new VictMastraAdapterError(
            'VICT_AGENT_TRACE_POLICY_UNSAFE',
            'The ratio sampling probability must be a finite number within [0, 1].',
          );
        }
        resolved.sampling = { type: 'ratio', probability };
      } else {
        throw new VictMastraAdapterError(
          'VICT_AGENT_TRACE_POLICY_UNSAFE',
          "The tracing sampling strategy must be 'always', 'never', or a bounded 'ratio'.",
        );
      }
    }
  }
  return deepFreeze(resolved);
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
    Object.freeze(value);
  }
  return value;
}

/**
 * Error-redaction span formatter (MSTR-008 payload-safe discipline).
 *
 * The pinned Mastra observability records RAW error objects (message and
 * stack) on failed spans even when input/output hiding is on. Raw provider
 * errors are forbidden content at the VICT boundary (CONT-005/OBS-002;
 * amendment §10), so the exporter-level formatter replaces every span
 * error with a stable, non-echoing record BEFORE persistence: only the
 * fact that a failure occurred is retained. This runs on the EXPORTED
 * span projection (plain data), never on the internal span object.
 */
function errorRedactionSpanFormatter(): (span: Record<string, unknown>) => Record<string, unknown> {
  return (span: Record<string, unknown>) => {
    if (span['error'] !== null && span['error'] !== undefined) {
      return { ...span, error: { victRedacted: true, code: 'VICT_AGENT_TURN_FAILED' } };
    }
    return span;
  };
}

/** Create the payload-safe observability composition: explicit sampling + storage exporter. */
function composeObservability(policy: Readonly<Required<MastraTracingPolicy>>): Observability {
  return new ObservabilityClass({
    configs: {
      vict: {
        serviceName: 'vict-mastra-adapter',
        sampling:
          policy.sampling.type === 'ratio'
            ? ({ type: 'ratio', probability: policy.sampling.probability } as never)
            : policy.sampling.type === 'never'
              ? ({ type: 'never' } as never)
              : ({ type: 'always' } as never),
        exporters: [
          new MastraStorageExporter({
            customSpanFormatter: errorRedactionSpanFormatter() as never,
          }),
        ],
      },
    },
  });
}

/**
 * Prove the activation's adapter compatibility marker EXACTLY matches this
 * adapter build's supported marker (id, revision, and every pinned runtime
 * package version). Any mismatch refuses construction — an activation
 * resolved under a different adapter/runtime combination never executes.
 */
function assertAdapterCompatibility(
  activation: AgentProfileActivation,
  hosted: boolean,
  recall: boolean,
  recoverable: boolean,
): void {
  const marker = recoverable
    ? MASTRA_RECOVERABLE_MEMORY_ADAPTER_COMPATIBILITY
    : recall
      ? MASTRA_SOURCE_RECALL_ADAPTER_COMPATIBILITY
      : activation.memoryPolicy.artifact.config.managedContext
        ? MASTRA_MANAGED_MEMORY_ADAPTER_COMPATIBILITY
        : hosted
          ? MASTRA_POSTGRES_ADAPTER_COMPATIBILITY
          : MASTRA_ADAPTER_COMPATIBILITY;
  const declared = activation.profile.profile.adapter;
  if (declared.id !== marker.id) {
    throw new VictMastraAdapterError(
      'VICT_MASTRA_ADAPTER_COMPATIBILITY_MISMATCH',
      `The activation declares adapter id '${declared.id}' but this adapter is '${marker.id}'; refusing to execute.`,
    );
  }
  if (declared.revision !== marker.revision) {
    throw new VictMastraAdapterError(
      'VICT_MASTRA_ADAPTER_COMPATIBILITY_MISMATCH',
      `The activation declares adapter revision '${declared.revision}' but this adapter is revision '${marker.revision}'; refusing to execute.`,
    );
  }
  const declaredPackages = Object.entries(declared.runtimePackages ?? {}) as Array<
    [MastraPinnedPackageName | string, string]
  >;
  const supportedPackages = Object.entries(marker.runtimePackages);
  if (declaredPackages.length !== supportedPackages.length) {
    throw new VictMastraAdapterError(
      'VICT_MASTRA_ADAPTER_COMPATIBILITY_MISMATCH',
      'The activation pins a different set of runtime packages than this adapter supports; refusing to execute.',
    );
  }
  for (const [name, version] of declaredPackages) {
    const supported = (marker.runtimePackages as Record<string, string>)[name];
    if (supported === undefined || supported !== version) {
      throw new VictMastraAdapterError(
        'VICT_MASTRA_ADAPTER_COMPATIBILITY_MISMATCH',
        `The activation pins runtime package '${name}' at '${version}' but this adapter supports '${String(supported ?? 'nothing')}'; refusing to execute.`,
      );
    }
  }
}

/** Adapter implementation of the neutral ProductAgentPort. */
export class MastraProductAgent implements ProductAgentPort {
  readonly #activation: AgentProfileActivation;
  /** Defensively captured configuration — caller mutation is invisible. */
  readonly #store: VictMastraStore;
  readonly #sharedConversation?: MastraSharedConversationBinding;
  readonly #workingMemoryModel?: Readonly<{providerId:string;modelId:string}>;
  readonly #selectedFiles?: MastraSelectedFilePolicy & {readonly model:ModelRouterLanguageModel};
  readonly #logger: MastraSanitizedLogger;
  readonly #threadCoordinator: MastraThreadCoordination;
  readonly #tracing: Readonly<Required<MastraTracingPolicy>>;
  readonly #agent: Agent;
  readonly #memory: Memory;
  readonly #managedContext?: ReturnType<MastraMemoryService['bindContext']>;
  readonly #governedSkills?: GovernedSkillPolicy;
  readonly #discovery?: Readonly<{policy:GovernedToolSearchPolicy;candidates:readonly {ref:{id:string;revision:string};name:string;tool:unknown}[]}>;
  readonly #observability: Observability | undefined;
  readonly #metadata: Readonly<MastraAdapterMetadata>;
  /** Threads known for quiescence bookkeeping (ids only, never ownership). */
  readonly #knownThreads = new Set<string>();
  /** The PINNED helper-tool names: the only trusted tool-name metadata. */
  readonly #pinnedToolNames: ReadonlySet<string>;
  /**
   * Actor-aware ownership cache: threadId → the ONLY actor that may use it
   * (the resource binding). A thread bound to actor A is never usable by
   * actor B — neither through this cache nor through the store.
   */
  readonly #threadOwners = new Map<string, string>();
  /** Per-turn tool-budget scope: counts never leak between turns. The
   * `budgetDenied` flag is the AUTHORITATIVE denial record — it is set at
   * the gate itself and does not depend on any denial envelope surviving
   * the helper's application output contract. */
  readonly #turnScope = new AsyncLocalStorage<{
    remainingToolCalls: number | null;
    budgetDenied: boolean;
    workingMemory?: SharedWorkingMemoryTurn;
  }>();

  private constructor(
    activation: AgentProfileActivation,
    config: MastraProductAgentConfig,
    model: unknown,
    metadata: MastraAdapterMetadata,
  ) {
    this.#activation = activation;
    // Unfenced compositions are rejected BEFORE anything is constructed:
    // without the shared coordinator an in-flight turn could persist
    // messages after a completed deletion, silently violating the deletion
    // guarantee.
    if (config.threadCoordinator === undefined) {
      throw new VictMastraCompositionError(
        'The Mastra adapter requires the process-local thread coordinator shared with the governed deletion port; unfenced compositions are rejected before execution.',
      );
    }
    this.#store = config.store;
    if (config.selectedFileContext && model instanceof ModelRouterLanguageModel) {
      const file = config.selectedFileContext;
      const refs = snapshotAgentTurnFileRefs(file.refs);
      if(!refs)throw new VictMastraCompositionError('Invalid selected file references.');
      this.#selectedFiles = Object.freeze({refs,mediaType:file.mediaType,workspaceId:file.workspaceId,
        providerConnectionId:file.providerConnectionId,admit:file.admit.bind(file),model});
    }
    if (config.sharedConversation) {
      this.#sharedConversation = Object.freeze({
        participantId: config.sharedConversation.participantId,
        readPublicMessages: config.sharedConversation.readPublicMessages.bind(config.sharedConversation),
        ...(config.sharedConversation.workingMemory ? {workingMemory:Object.freeze({
          admit:config.sharedConversation.workingMemory.admit.bind(config.sharedConversation.workingMemory),
          requiredForModelEgress:true as const,
        })} : {}),
      });
    }
    this.#logger =
      config.logger ??
      (config.store instanceof HostedPostgresMastraStore
        ? config.store.safeLogger
        : new MastraSanitizedLogger());
    this.#threadCoordinator = config.threadCoordinator;
    this.#governedSkills = config.governedSkills && Object.freeze({
      workspaceId: config.governedSkills.workspaceId,
      admit: config.governedSkills.admit.bind(config.governedSkills),
    });
    this.#tracing = validateAndFreezeTracingPolicy(config.tracing);
    this.#metadata = deepFreeze(metadata);
    const profile = activation.profile.profile;

    // Memory from the pinned policy (exact revision, resolved at activation).
    const memoryConfig = activation.memoryPolicy.artifact.config;
    if (memoryConfig.managedContext)
      this.#managedContext = config.managedMemory!.bindContext(
        config.store as HostedPostgresMastraStore,
        memoryConfig.managedContext,
        config.capabilityTools?.recall,
      );
    this.#memory = new Memory({
      storage: this.#store,
      ...guardedBranchMemoryOptions(this.#store),
      options: {
        lastMessages: memoryConfig.lastMessages === false ? false : memoryConfig.lastMessages,
        ...(config.sharedConversation ? {semanticRecall:false,observationalMemory:false} : {}),
        workingMemory: {
          enabled: memoryConfig.workingMemory.enabled,
          ...(memoryConfig.workingMemory.template !== undefined
            ? { template: memoryConfig.workingMemory.template }
            : {}),
        } as never,
      } as never,
    });

    this.#memory.__setLogger(this.#logger);

    // Helper tools: bridged from the FROZEN snapshot bindings only. Mastra
    // tool names derived from helper ids must never alias — a collision is
    // detected and rejected BEFORE the agent is created (never silently
    // overwritten). The original stable VICT helper id stays on the tool
    // binding; the sanitized name is only the model-facing alias.
    const tools: Record<string, unknown> = {};
    const toolNameOwner = new Map<string, string>();
    for (const binding of activation.helperTools) {
      const toolName = sanitizeToolName(binding.artifact.id);
      const previous = toolNameOwner.get(toolName);
      if (previous !== undefined) {
        throw new VictMastraAdapterError(
          'VICT_MASTRA_TOOL_NAME_COLLISION',
          `Helper tools '${previous}' and '${binding.artifact.id}' both map to the Mastra tool name '${toolName}'; refusing to alias (the original VICT helper ids and revisions stay authoritative in the activation).`,
        );
      }
      toolNameOwner.set(toolName, binding.artifact.id);
      tools[toolName] = bridgeHelperToolToMastra(binding, () => this.#toolBudgetGate());
    }
    // Stage 06B: governed capability tools from the frozen authority
    // envelope. Every tool name MUST map to a pinned envelope capability
    // (extra/unknown tools fail construction) and must never alias a helper
    // tool name (VICT_MASTRA_TOOL_NAME_COLLISION).
    const envelopeNames = new Set(
      activation.capabilities.map((reference) => sanitizeCapabilityToolName(reference.id)),
    );
    for (const [toolName, tool] of Object.entries(config.capabilityTools ?? {})) {
      if (!envelopeNames.has(toolName)) {
        throw new VictMastraAdapterError(
          'VICT_MASTRA_TOOL_NAME_COLLISION',
          `A capability tool name does not map to any pinned authority-envelope capability; out-of-envelope tools are refused at construction.`,
        );
      }
      const previous = toolNameOwner.get(toolName);
      if (previous !== undefined) {
        throw new VictMastraAdapterError(
          'VICT_MASTRA_TOOL_NAME_COLLISION',
          `Tools '${previous}' and the capability tool '${toolName}' collide on one Mastra tool name; refusing to alias.`,
        );
      }
      toolNameOwner.set(toolName, 'capability:' + toolName);
      tools[toolName] = tool;
    }
    this.#pinnedToolNames = new Set(Object.keys(tools));
    const eagerTools={...tools};
    if (config.governedToolSearch) {
      const source=config.governedToolSearch;
      const refs=source.candidates.map(({id,revision})=>Object.freeze({id,revision}));
      const exact=new Set<string>();
      const candidates=refs.map(ref=>{
        const name=sanitizeCapabilityToolName(ref.id);
        if(exact.has(name)||!activation.capabilities.some(row=>row.id===ref.id&&row.revision===ref.revision)||
           !Object.hasOwn(config.capabilityTools??{},name)||!isGovernedDiscoveryReadTool(tools[name],ref.id,ref.revision))throw new VictMastraCompositionError('Tool discovery needs an exact admitted capability.');
        exact.add(name);
        delete eagerTools[name];
        return Object.freeze({ref,name,tool:tools[name]});
      });
      if(governedToolSearchTools.some(name=>Object.hasOwn(tools,name)))
        throw new VictMastraCompositionError('Tool discovery helper collides with an admitted tool.');
      this.#discovery=Object.freeze({policy:Object.freeze({workspaceId:source.workspaceId,admit:source.admit.bind(source),candidates:Object.freeze(refs)}),
        candidates:Object.freeze(candidates)});
    }

    // The REAL pinned Mastra Agent, derived from the frozen snapshot, bound
    // to the ONE model instance the factory produced.
    const scopedModel = this.#sharedConversation?.workingMemory;
    if(scopedModel && isConcreteWorkingMemoryModel(model)) {
      this.#workingMemoryModel = Object.freeze({providerId:model.provider,modelId:model.modelId});
    }
    this.#agent = new Agent({
      id: `vict-agent-${profile.id}`,
      name: profile.id,
      instructions: activation.instructions.artifact.text,
      model: (scopedModel && isConcreteWorkingMemoryModel(model)
        ? bindSharedWorkingMemoryModel(model, () => this.#turnScope.getStore()?.workingMemory, true)
        : model) as never,
      ...(Object.keys(eagerTools).length > 0 ? { tools: eagerTools as never } : {}),
      memory: this.#memory,
      hooks: capabilityInputValidationHooks(tools),
    });

    this.#agent.__setLogger(this.#logger);

    if (this.#tracing.sampling.type !== 'never') {
      // Registering on a Mastra instance binds the storage exporter so
      // traces are persisted into the DEDICATED observability domain.
      const observability = composeObservability(this.#tracing);
      this.#observability = observability;
      const mastra = new Mastra({
        agents: { [profile.id]: this.#agent },
        storage: this.#store,
      ...guardedBranchMemoryOptions(this.#store),
        observability,
        logger: this.#logger,
      });
      void mastra;
    } else {
      // Registration propagates the safe logger to upstream tools and memory
      // even when trace sampling is disabled.
      void new Mastra({
        agents: { [profile.id]: this.#agent },
        storage: this.#store,
      ...guardedBranchMemoryOptions(this.#store),
        logger: this.#logger,
      });
    }
  }

  /**
   * Build one adapter bound to one activation snapshot. Every construction
   * input is either the frozen snapshot or composition-owned dedicated
   * infrastructure — a live registry never reaches this boundary.
   *
   * Failure ordering (all BEFORE any model or store interaction):
   * 1. the tracing policy is validated (unsafe configurations rejected);
   * 2. the adapter compatibility marker is proven exact;
   * 3. `modelFactory` is invoked EXACTLY ONCE — its returned model is the
   *    instance that executes and the only source of observed metadata.
   */
  static create(
    activation: AgentProfileActivation,
    config: MastraProductAgentConfig,
  ): MastraProductAgent {
    // 0. Deletion fencing is UNAVOIDABLE in supported composition: a
    // configuration without the shared thread coordinator is rejected
    // before any validation, factory call, or store interaction.
    if (config.threadCoordinator === undefined) {
      throw new VictMastraCompositionError(
        'The Mastra adapter requires the process-local thread coordinator shared with the governed deletion port; unfenced compositions are rejected before execution.',
      );
    }
    // 1. Tracing safety first: an unsafe configuration never executes.
    validateAndFreezeTracingPolicy(config.tracing);
    // 2. Exact adapter-marker validation before anything is constructed.
    if (
      config.store instanceof HostedPostgresMastraStore &&
      config.threadCoordinator !== config.store.coordinator
    ) {
      throw new VictMastraCompositionError('Hosted storage requires its own durable coordinator.');
    }
    const policy = activation.memoryPolicy.artifact.config;
    const shared = config.sharedConversation;
    assertBranchStoreAgentMode(config.store, shared !== undefined);
    if (shared &&
        (shared.participantId !== activation.profile.profile.id || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(shared.participantId) ||
         typeof shared.readPublicMessages !== 'function' || policy.lastMessages !== false ||
         policy.workingMemory.enabled || policy.semanticRecall !== false || policy.managedContext ||
         config.managedMemory || config.capabilityTools?.recall !== undefined)) {
      throw new VictMastraCompositionError('Shared conversation requires explicit text context and no implicit memory or recall.');
    }
    if (shared?.workingMemory !== undefined &&
        (!shared.workingMemory || typeof shared.workingMemory.admit !== 'function' ||
          shared.workingMemory.requiredForModelEgress !== true ||
          !(config.store instanceof LibSQLStore) || isGuardedBranchStore(config.store) ||
          Object.keys(config.capabilityTools ?? {}).length !== 0 || activation.helperTools.length !== 0 ||
          (config.governedSkills !== undefined || config.governedToolSearch !== undefined) ||
          validateAndFreezeTracingPolicy(config.tracing).sampling.type !== 'never')) {
      throw new VictMastraCompositionError('Explicit working memory requires a qualified local text-only turn without tracing or tools.');
    }
    const file = config.selectedFileContext;
    if (file !== undefined &&
        (!file || !shared || shared.workingMemory !== undefined ||
          typeof file.admit !== 'function' || !snapshotAgentTurnFileRefs(file.refs) ||
          typeof file.workspaceId !== 'string' || !file.workspaceId ||
          typeof file.providerConnectionId !== 'string' || !file.providerConnectionId ||
          !(config.store instanceof LibSQLStore) || isGuardedBranchStore(config.store) ||
          Object.keys(config.capabilityTools ?? {}).length !== 0 || activation.helperTools.length !== 0 ||
          (config.governedSkills !== undefined || config.governedToolSearch !== undefined) ||
          validateAndFreezeTracingPolicy(config.tracing).sampling.type !== 'never')) {
      throw new VictMastraCompositionError('Selected file context requires a qualified local text-only turn without tracing or tools.');
    }
    const managed = policy.managedContext;
    if (managed) {
      if (
        !(config.store instanceof HostedPostgresMastraStore) ||
        !(config.managedMemory instanceof MastraMemoryService) ||
        activation.memoryPolicy.artifact.config.lastMessages !== false ||
        activation.memoryPolicy.artifact.config.workingMemory.enabled
      )
        throw new VictMastraCompositionError(
          'Managed context requires its exact native service with duplicate history and working memory injection disabled.',
        );
      config.managedMemory.bindContext(config.store, managed);
    } else if (config.managedMemory)
      throw new VictMastraCompositionError('Managed memory requires a pinned activation binding.');
    const sourceRecall = nativeRecallToolBinding(config.capabilityTools?.recall);
    if (sourceRecall && sourceRecall.owner !== config.managedMemory)
      throw new VictMastraCompositionError(
        'Native recall must belong to the exact managed memory service.',
      );
    assertAdapterCompatibility(
      activation,
      config.store instanceof HostedPostgresMastraStore,
      Boolean(
        config.managedMemory &&
        nativeRecallToolBinding(config.capabilityTools?.recall, config.managedMemory),
      ),
      config.store instanceof HostedPostgresMastraStore &&
        config.store.memoryProfile === 'native-thread-recoverable',
    );
    // 3. ONE factory invocation; metadata derives from the SAME returned
    // model instance that will execute every turn.
    const modelProfile = activation.profile.profile.modelProfile;
    const model = config.modelFactory({
      id: modelProfile.id,
      revision: modelProfile.revision,
      routerModel: modelProfile.routerModel,
      provider: modelProfile.provider,
      ...(modelProfile.providerCredentialVar !== undefined
        ? { providerCredentialVar: modelProfile.providerCredentialVar }
        : {}),
    }) as { providerModelIdentity?: string; provider?: unknown; modelId?: unknown };
    const observedIdentity =
      typeof model?.providerModelIdentity === 'string'
        ? model.providerModelIdentity
        : typeof model?.provider === 'string' && typeof model?.modelId === 'string'
          ? `${model.provider}/${model.modelId}`
          : undefined;
    if (shared?.workingMemory && !isConcreteWorkingMemoryModel(model))
      throw new VictMastraCompositionError('Explicit working memory requires one concrete unwrapped V2 model.');
    const fileRoute = file && routeForGovernedFileContext(file.mediaType);
    if (fileRoute && (!(model instanceof ModelRouterLanguageModel) ||
      model.provider !== fileRoute.providerId ||
      model.modelId !== fileRoute.modelId || model.specificationVersion !== 'v2'))
      throw new VictMastraCompositionError('Selected file context requires the exact qualified model.');
    return new MastraProductAgent(activation, config, model, {
      agentProfileVersion: activation.agentProfileVersion,
      activationVersion: activation.activationVersion,
      ...(observedIdentity !== undefined ? { providerModelIdentity: observedIdentity } : {}),
    });
  }

  /** The adapter's immutable binding metadata (defensive frozen capture). */
  get metadata(): Readonly<MastraAdapterMetadata> {
    return this.#metadata;
  }

  /**
   * The per-turn tool budget gate, evaluated inside the turn's async
   * context. Every helper-tool invocation consumes one call BEFORE any
   * contract or implementation work; `maxToolCalls: 0` denies every
   * invocation, and higher limits stop before invocation number
   * `limit + 1`. A tool reached outside any turn scope is denied. Every
   * denial is recorded in the AUTHORITATIVE per-turn state (the turn's
   * scope) at the gate itself — the turn fails closed with the stable
   * limit code even if the denial envelope never survives the helper's
   * application output contract. A tool reached outside any turn scope is
   * denied.
   */
  /**
   * The per-turn capability-tool budget gate, shared with the governed
   * tool bridge (Stage 06B): capability tool invocations consume the SAME
   * turn-scoped budget as helper tools, and a denial blocks the protected
   * effect BEFORE any durable intent or invocation.
   */
  capabilityBudgetGate(): HelperToolGateVerdict {
    return this.#toolBudgetGate();
  }

  #toolBudgetGate(): HelperToolGateVerdict {
    const scope = this.#turnScope.getStore();
    if (scope === undefined) {
      return 'outside-turn';
    }
    if (scope.remainingToolCalls === null) return 'allowed';
    if (scope.remainingToolCalls <= 0) {
      scope.budgetDenied = true;
      return 'denied';
    }
    scope.remainingToolCalls -= 1;
    return 'allowed';
  }

  /**
   * After the owner stops admission, drain active turn streams, settle background memory saves, wait for the pinned
   * store's message persistence to go QUIESCENT (the pinned Mastra save
   * queue is debounced behind `settled()`), and flush buffered
   * observability spans so a following store close never loses durable
   * records (close/reopen and fresh-process fixtures rely on this).
   */
  async flush(): Promise<void> {
    await Promise.allSettled(this.#activeTurns);
    try {
      await this.#memory.settled();
    } catch {
      // settle failures do not block flush of the remaining signals
    }
    await this.#awaitMemoryQuiescence();
    try {
      await this.#observability?.flush();
    } catch {
      // documented: flush failure is surfaced by the store owner's own close
    }
  }

  /**
   * Deterministic readiness barrier over the pinned Mastra save queue:
   * saves are debounced (documented `debounceMs` 100ms, with a 1s staleness
   * flush), so quiescence is sampled only after the debounce window has
   * fully elapsed and is confirmed by two consecutive stable per-thread
   * counts. Bounded; never unbounded waiting.
   */
  async #awaitMemoryQuiescence(): Promise<void> {
    const domain = await this.#store.getStore('memory');
    if (domain === undefined) {
      return;
    }
    const SAVE_DEBOUNCE_BOUND_MS = 150; // > documented 100ms debounce
    await new Promise((resolve) => setTimeout(resolve, SAVE_DEBOUNCE_BOUND_MS));
    let lastCounts = '';
    let stableRounds = 0;
    for (let attempt = 0; attempt < 40 && stableRounds < 2; attempt += 1) {
      const counts: string[] = [];
      for (const threadId of this.#knownThreads) {
        try {
          const listed = await domain.listMessages({ threadId });
          counts.push(`${threadId}:${listed.messages.length}`);
        } catch {
          counts.push(`${threadId}:error`);
        }
      }
      const serialized = counts.join('|');
      if (serialized === lastCounts) {
        stableRounds += 1;
      } else {
        stableRounds = 0;
        lastCounts = serialized;
      }
      if (stableRounds < 2) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
  }

  /**
   * Verify the current attempt's expected transcript messages against the
   * dedicated store inside the thread fence. A history count, queue
   * acknowledgement or unrelated save cannot prove this.
   */
  async #awaitDurableTurnPersistence(
    threadId: string,
    resourceId: string,
    expectedMessages: readonly MastraDBMessage[],
    signal: AbortSignal | undefined,
  ): Promise<boolean> {
    if (expectedMessages.length === 0) return false;
    const domain = await this.#store.getStore('memory');
    if (domain === undefined) return false;
    // Mastra may append later steps to an existing assistant row. Also match
    // the final text using the same working-memory redaction as its storage
    // paths, so an earlier committed version cannot prove the finished reply.
    const transcriptText = (message: MastraDBMessage): string =>
      message.content.parts
        .filter((part) => part.type === 'text')
        .map((part) => removeWorkingMemoryTags(part.text).trim())
        .join('');
    const expected = new Map(
      expectedMessages.map((message) => [
        message.id,
        { role: message.role, text: transcriptText(message) },
      ]),
    );
    const messageIds = [...expected.keys()];
    // Keep each exact lookup within both PostgreSQL and SQLite bind limits.
    const batchSize = 200;
    const deadline = performance.now() + 15_000;
    do {
      signal?.throwIfAborted();
      try {
        const remaining = new Set(messageIds);
        for (let offset = 0; offset < messageIds.length; offset += batchSize) {
          signal?.throwIfAborted();
          const { messages } = await domain.listMessagesById({
            messageIds: messageIds.slice(offset, offset + batchSize),
          });
          for (const message of messages) {
            const witness = expected.get(message.id);
            if (
              witness?.role === message.role &&
              message.threadId === threadId &&
              message.resourceId === resourceId &&
              witness.text === transcriptText(message)
            ) {
              remaining.delete(message.id);
            }
          }
        }
        if (remaining.size === 0) return true;
      } catch {
        // transient read failure: keep polling within the bound
      }
      const remainingMs = deadline - performance.now();
      if (remainingMs <= 0) break;
      await delay(Math.min(100, remainingMs), undefined, { signal });
    } while (performance.now() < deadline);
    return false;
  }

  get agentProfileVersion(): string {
    return this.#metadata.agentProfileVersion;
  }

  readonly #activeTurns = new Set<Promise<AgentTurnOutcome>>();

  /** Run one turn against the pinned snapshot (see module docs). */
  async runTurn(
    request: AgentTurnRequest,
    context: AgentTurnExecutionContext,
  ): Promise<AgentTurnOutcome> {
    // The whole turn runs inside its own tool-budget scope: counts are
    // turn-local and can never leak between concurrent turns; the
    // authoritative denial flag lives in the same scope.
    const run = this.#turnScope.run(
      {
        remainingToolCalls:
          this.#activation.profile.profile.turnPolicy.schema === 'vict.agent-turn-policy@2'
            ? null
            : this.#activation.profile.profile.turnPolicy.maxToolCalls,
        budgetDenied: false,
      },
      () => this.#runTurnScoped(request, context),
    );
    this.#activeTurns.add(run);
    try {
      return await run;
    } finally {
      this.#activeTurns.delete(run);
    }
  }

  async #runTurnScoped(
    request: AgentTurnRequest,
    context: AgentTurnExecutionContext,
  ): Promise<AgentTurnOutcome> {
    const events: AgentStreamEvent[] = [];
    const base = {
      streamId: context.streamId ?? `vict-stream-${request.turnId}`,
      turnId: request.turnId,
      threadId: request.threadId,
      actorId: request.actorId,
      agentProfileVersion: this.#metadata.agentProfileVersion,
      ...(context.victRunId !== undefined ? { victRunId: context.victRunId } : {}),
    };
    let seq = 0;
    const emit = async (event: Record<string, unknown>): Promise<void> => {
      if (context.abortSignal?.aborted && event.kind !== 'response.cancelled')
        throw Error('VICT_AGENT_DELIVERY_CANCELLED');
      seq += 1;
      const full = { ...base, seq, ...event } as unknown as AgentStreamEvent;
      events.push(full);
      const delivery = await awaitAgentDelivery(
        context.onEvent?.(full, context.abortSignal),
        context.abortSignal,
      );
      if (!delivery.delivered && event.kind !== 'response.cancelled')
        throw Error('VICT_AGENT_DELIVERY_CANCELLED');
    };

    const turnFailure = async (code: string): Promise<AgentTurnOutcome> => {
      await emit({ kind: 'response.failed', code });
      return {
        status: 'failed',
        events,
        errorCode: code,
      };
    };

    // Deletion fencing: hold this thread against governed deletion for the
    // whole turn (release only after the final persistence barrier), so a
    // completed deletion can never be partially undone by this turn's
    // still-pending saves. A turn starting on an already-fenced (deleted)
    // thread is refused; a thread owned by another actor is refused.
    if (this.#managedContext && !this.#managedContext.authorizesActor(request.actorId))
      return await turnFailure('VICT_AGENT_THREAD_ACTOR_MISMATCH');
    let threadHandle: MastraThreadTurnHandle;
    try {
      threadHandle = await this.#threadCoordinator.beginTurn(
        request.threadId,
        `vict-actor-${request.actorId}`,
      );
    } catch (error) {
      const candidate = error instanceof Error && 'code' in error ? error.code : undefined;
      const code =
        candidate === 'VICT_AGENT_THREAD_FENCED' ||
        candidate === 'VICT_AGENT_THREAD_ACTOR_MISMATCH' ||
        candidate === 'VICT_AGENT_THREAD_BUSY'
          ? candidate
          : 'VICT_AGENT_TURN_PERSISTENCE_UNCONFIRMED';
      this.#logger.error('thread-claim-failed');
      return await turnFailure(code);
    }

    let skills: Awaited<ReturnType<typeof openGovernedSkills>>;
    let discovery: Awaited<ReturnType<typeof openGovernedToolSearch>>;
    let fileContext: ReturnType<typeof openGovernedFileContext>|undefined;
    const execute = async (): Promise<AgentTurnOutcome> => {
      try {
        // 1. Neutral input processors (declared order) transform the input
        // text. They are untrusted author code: any throw — and any non-string
        // transform result — is a sanitized, deterministic turn failure;
        // runTurn never rejects with a raw author message.
        let inputText = request.input;
        try {
          for (const binding of this.#activation.processors) {
            inputText = binding.artifact.transform(inputText);
            if (typeof inputText !== 'string') {
              return await turnFailure('VICT_AGENT_TURN_FAILED');
            }
          }
        } catch {
          return await turnFailure('VICT_AGENT_TURN_FAILED');
        }

        const profile = this.#activation.profile.profile;
        const generation = profile.generation;
        const tracingPolicy = this.#tracing;

        // 2. The REAL pinned Mastra stream, memory-scoped by VICT identities.
        const memoryResource = `vict-actor-${request.actorId}`;
        const guardedStore = isGuardedBranchStore(this.#store);
        let guardedToolTurn = guardedStore && this.#activation.capabilities.length > 0;
        let stream;
        try {
          const memoryThread = await this.#ensureThread(request.threadId, memoryResource);
          const selected = await this.#managedContext?.select({
            threadId: request.threadId,
            actorId: request.actorId,
            turnId: request.turnId,
            activationVersion: this.#activation.activationVersion,
            agentProfileVersion: this.#activation.agentProfileVersion,
            instructionsRef: {
              id: this.#activation.instructions.artifact.id,
              revision: this.#activation.instructions.artifact.revision,
            },
            memoryPolicyRef: {
              id: this.#activation.memoryPolicy.artifact.id,
              revision: this.#activation.memoryPolicy.artifact.revision,
            },
          });
          const shared = this.#sharedConversation;
          const publicContext = shared && await shared.readPublicMessages(Object.freeze({
            turnId: request.turnId, threadId: request.threadId, actorId: request.actorId,
          }));
          if (shared && (!Array.isArray(publicContext) || publicContext.some((message) =>
            !message || (message.role !== 'user' && message.role !== 'assistant') ||
            typeof message.content !== 'string'))) {
            throw new VictMastraCompositionError('Shared conversation supplied invalid message context.');
          }
          context.abortSignal?.throwIfAborted();
          if (this.#governedSkills && !governedSkillToolNames.some(name => this.#pinnedToolNames.has(name))) {
            skills = await openGovernedSkills(this.#governedSkills, {
              actorId: request.actorId, threadId: request.threadId, turnId: request.turnId,
              agentProfileVersion: this.#metadata.agentProfileVersion,
              activationVersion: this.#activation.activationVersion,
            }, context.abortSignal, () => this.#toolBudgetGate() === 'allowed');
          }
          context.abortSignal?.throwIfAborted();
          // Admitted read-only skills still cause native tool continuations, which
          // must use the same settled append as effect-tool turns on a guarded store.
          if(this.#discovery){
            discovery=await openGovernedToolSearch(this.#discovery.policy,{
              actorId:request.actorId,threadId:request.threadId,turnId:request.turnId,
              agentProfileVersion:this.#metadata.agentProfileVersion,activationVersion:this.#activation.activationVersion,
            },this.#discovery.candidates,context.abortSignal,()=>this.#toolBudgetGate()==='allowed');
          }
          if (guardedStore && (skills||discovery)) guardedToolTurn = true;
          const turnScope = this.#turnScope.getStore();
          if (shared?.workingMemory) {
            if (!this.#workingMemoryModel || !turnScope) throw new VictMastraCompositionError('Missing private turn scope.');
            turnScope.workingMemory = openSharedWorkingMemoryTurn(shared.workingMemory, Object.freeze({
              actorId:request.actorId, threadId:request.threadId, turnId:request.turnId, participantId:shared.participantId,
              activationVersion:this.#activation.activationVersion, agentProfileVersion:this.#activation.agentProfileVersion,
              ...this.#workingMemoryModel,
            }), this.#memory, context.abortSignal);
          }
          const selectedFiles = this.#selectedFiles;
          const fileRequestContext = selectedFiles ? new RequestContext() : undefined;
          if (selectedFiles && fileRequestContext) {
            if(!context.abortSignal)throw new VictMastraCompositionError('Missing selected file cancellation scope.');
            const fileRoute = routeForGovernedFileContext(selectedFiles.mediaType);
            fileContext = openGovernedFileContext({
              refs:selectedFiles.refs, mediaType:selectedFiles.mediaType, model:selectedFiles.model, requestContext:fileRequestContext,
              abortSignal:context.abortSignal, admit:selectedFiles.admit,
              scope:{
                actorId:request.actorId, threadId:request.threadId, turnId:request.turnId,
                workspaceId:selectedFiles.workspaceId, providerConnectionId:selectedFiles.providerConnectionId,
                providerId:fileRoute.providerId, modelId:fileRoute.modelId,
              },
            });
          }
          stream = await this.#agent.stream(inputText, {
            ...(fileContext ? { requestContext:fileRequestContext, inputProcessors:[fileContext.processor] }
              : skills||discovery ? { inputProcessors:[...(discovery?[discovery.processor]:[]),...(skills?[skills.processor]:[])] } : {}),
            ...(publicContext ? { context: publicContext.map(({ role, content }) => ({ role, content })) } : {}),
            ...(selected ? { context: selected.context, system: selected.systemMessage } : {}),
            memory: {
              thread: memoryThread,
              resource: memoryResource,
              ...(guardedToolTurn ? { options: { readOnly: true } } : {}),
            },
            // Guarded tool continuation may revisit an earlier assistant ID.
            // Read only until the one settled append; keep per-step writes elsewhere.
            savePerStep: !guardedToolTurn,
            ...(profile.turnPolicy.schema === 'vict.agent-turn-policy@2'
              ? { stopWhen: () => false }
              : { maxSteps: profile.turnPolicy.maxSteps }),
            // Declared generation behavior is passed through the pinned
            // invocation boundary EXACTLY as declared (absent stays absent).
            modelSettings: {
              ...(generation.temperature !== undefined
                ? { temperature: generation.temperature }
                : {}),
              ...(generation.topP !== undefined ? { topP: generation.topP } : {}),
              ...(generation.maxOutputTokens !== undefined
                ? { maxOutputTokens: generation.maxOutputTokens }
                : {}),
              ...(selectedFiles ? { maxRetries:0 } : generation.maxRetries !== undefined
                ? { maxRetries: generation.maxRetries }
                : {}),
            },
            ...(context.abortSignal !== undefined ? { abortSignal: context.abortSignal } : {}),
            tracingOptions: {
              hideInput: tracingPolicy.hideInput,
              hideOutput: tracingPolicy.hideOutput,
              metadata: {
                victTurnId: request.turnId,
                victActorId: request.actorId,
                victThread: request.threadId,
                victAgentProfileVersion: this.#metadata.agentProfileVersion,
                ...(context.victRunId !== undefined ? { victRunId: context.victRunId } : {}),
              },
            },
          } as never);
        } catch (error) {
          // Construction-level failures (actor mismatch, fenced thread,
          // provider resolution) are sanitized — never a raw error.
          if (error instanceof VictMastraAdapterError) {
            return await turnFailure(error.code);
          }
          if (error instanceof Error && error.name === 'MastraThreadFenceError') {
            return await turnFailure('VICT_AGENT_THREAD_FENCED');
          }
          if (error instanceof Error && error.name === 'MastraThreadActorMismatchError') {
            return await turnFailure('VICT_AGENT_THREAD_ACTOR_MISMATCH');
          }
          return await turnFailure('VICT_AGENT_TURN_FAILED');
        }

        // 3. Normalize the stream deterministically; sanitize every failure.
        let completedText = '';
        let usage: AgentStreamUsage | undefined;
        let status: AgentTurnOutcome['status'] = 'completed';
        let errorCode: string | undefined;
        let toolLimitExceeded = false;
        let completedSteps = 0;
        let stepLimitExceeded = false;
        let nativeStreamDropped = false;
        let terminalSeen = false;
        const pendingToolCalls = new Map<string, string>();
        // Occurrence terminal-milestone discipline (Stage 06B tool-state
        // truthfulness): the FIRST terminal milestone for a tool-call
        // occurrence identity is FINAL. A later result for the same
        // occurrence can never add a contradicting terminal (both
        // `tool.failed` AND `tool.completed` for one logical occurrence is
        // impossible by construction) nor a duplicate one. Non-terminal
        // reports (`in_progress`) never enter this map — the occurrence's
        // terminal milestone stays reserved for the owner's truthful
        // settlement. A call with an unusable identity shares the stable
        // placeholder id; for indistinguishable occurrences first-terminal-
        // wins is the only coherent rule.
        const settledToolCalls = new Map<string, 'completed' | 'failed'>();
        const emitToolTerminal = async (
          toolCallId: string,
          toolName: string,
          terminal: 'completed' | 'failed',
          code?: string,
        ): Promise<void> => {
          if (settledToolCalls.has(toolCallId)) {
            return;
          }
          settledToolCalls.set(toolCallId, terminal);
          if (terminal === 'completed') {
            await emit({ kind: 'tool.completed', toolCallId, toolName });
          } else {
            await emit({
              kind: 'tool.failed',
              toolCallId,
              toolName,
              code: code ?? 'VICT_TOOL_FAILED',
            });
          }
        };

        const outputStream = stream.fullStream;
        // Only producer-side failure is an interrupted provider stream. A
        // failed public sink or owner Stop must never create a recovery row.
        const nativeChunks = async function* () {
          try {
            yield* outputStream.values({ preventCancel: true });
          } catch (error) {
            nativeStreamDropped = !terminalSeen && !context.abortSignal?.aborted;
            throw error;
          }
        };
        try {
          await emit({ kind: 'response.started' });
          for await (const chunk of nativeChunks()) {
            if (context.abortSignal?.aborted) continue;
            const type = (chunk as { type?: string }).type;
            const payload = (chunk as { payload?: Record<string, unknown> }).payload ?? {};
            // Declared trust policy for model-supplied metadata: a tool NAME
            // is trusted only when it matches a PINNED helper tool; a tool
            // CALL ID must be a bounded safe identifier. Anything else is
            // normalized to the stable placeholder before it can appear in
            // normalized events (never forwarded as trusted metadata).
            const trustToolName = (value: unknown): string => {
              const raw = typeof value === 'string' ? value : '';
              return this.#pinnedToolNames.has(raw) ||
                (skills && governedSkillToolNames.some(name => name === raw)) ||
                (discovery && governedToolSearchTools.some(name => name === raw))
                ? raw : UNTRUSTED_TOOL_METADATA_PLACEHOLDER;
            };
            const trustToolCallId = (value: unknown): string => {
              const raw = typeof value === 'string' ? value : '';
              return TOOL_CALL_ID_PATTERN.test(raw) ? raw : UNTRUSTED_TOOL_METADATA_PLACEHOLDER;
            };
            switch (type) {
              case 'tool-call': {
                const toolCallId = trustToolCallId(payload.toolCallId);
                const toolName = trustToolName(payload.toolName);
                pendingToolCalls.set(toolCallId, toolName);
                await emit({ kind: 'tool.requested', toolCallId, toolName });
                await emit({ kind: 'tool.started', toolCallId, toolName });
                break;
              }
              case 'tool-result': {
                const toolCallId = trustToolCallId(payload.toolCallId);
                const toolName =
                  trustToolName(payload.toolName) === UNTRUSTED_TOOL_METADATA_PLACEHOLDER
                    ? (pendingToolCalls.get(toolCallId) ?? UNTRUSTED_TOOL_METADATA_PLACEHOLDER)
                    : (payload.toolName as string);
                // The tool result value is UNTRUSTED (it may be a hostile
                // container): every marker/milestone read goes through the
                // shared total control-envelope inspection — direct member
                // reads on a hostile Proxy can invoke a `get` trap and throw,
                // which would abort the whole turn with a raw error.
                const result = payload.result as unknown;
                const helperFailureField = inspectControlField(result, 'victHelperFailure');
                const helperMarkerPresent =
                  helperFailureField.kind === 'data' ||
                  helperFailureField.kind === 'present-unreadable';
                const helperFailureCode =
                  helperFailureField.kind === 'data' && typeof helperFailureField.value === 'string'
                    ? helperFailureField.value
                    : undefined;
                const errorField = inspectControlField(result, 'error');
                const resultReportsError = errorField.kind === 'data' && errorField.value === true;
                // Mastra reports a schema-rejected tool input as a tool
                // result carrying `{ error: true }` (with the sanitized
                // message from our Standard-Schema wrapper).
                const failed =
                  helperMarkerPresent || resultReportsError || payload.isError === true;
                if (helperFailureCode === 'VICT_HELPER_TOOL_LIMIT_EXCEEDED') {
                  toolLimitExceeded = true;
                }
                // Stage 06B tool-state truthfulness: the governed capability
                // bridge's results are normalized through ONE closed mapping
                // (the same function the bridge-level suites pin). A replay
                // envelope is validated structurally at this boundary:
                // `completed` → tool.completed; failed/declined/cancelled/
                // outcome_unknown → tool.failed with the stable safe code;
                // `in_progress` → NONTERMINAL (a running, unresolved, or
                // ambiguous invocation NEVER produces a terminal event —
                // zero tool.completed while the durable status is running);
                // unknown/malformed/contradictory envelopes → tool.failed
                // (fail closed, never completion, no envelope content
                // forwarded — events carry stable codes only).
                const capabilityEvent = normalizeCapabilityToolResultEvent(result);
                if (capabilityEvent.kind !== 'not-capability') {
                  if (capabilityEvent.kind === 'completed' && failed) {
                    // A hostile/contradictory chunk (completion content on a
                    // failure-marked result) can never normalize as
                    // completion: fail closed.
                    await emitToolTerminal(
                      toolCallId,
                      toolName,
                      'failed',
                      'VICT_CAPABILITY_OUTCOME_UNKNOWN',
                    );
                    break;
                  }
                  if (capabilityEvent.kind === 'completed') {
                    await emitToolTerminal(toolCallId, toolName, 'completed');
                  } else if (capabilityEvent.kind === 'failed') {
                    await emitToolTerminal(toolCallId, toolName, 'failed', capabilityEvent.code);
                  }
                  // `nonterminal` (the `in_progress` replay): the documented
                  // non-terminal policy — no terminal event is emitted; the
                  // occurrence's milestone stays open for the owner's
                  // truthful settlement.
                  break;
                }
                // Stage 06B: the governed capability bridge's structured safe
                // denials (decline, awaiting timeout, authority denial) are
                // honest tool failures with their stable non-echoing codes.
                // The code is checked against the bridge's CLOSED vocabulary:
                // an arbitrary or hostile value can never become an event
                // code (it normalizes to VICT_CAPABILITY_OUTCOME_UNKNOWN).
                const capabilityFailureField = inspectControlField(result, 'victCapabilityFailure');
                if (
                  capabilityFailureField.kind === 'data' &&
                  typeof capabilityFailureField.value === 'string'
                ) {
                  await emitToolTerminal(
                    toolCallId,
                    toolName,
                    'failed',
                    isCapabilityToolFailureCode(capabilityFailureField.value)
                      ? capabilityFailureField.value
                      : 'VICT_CAPABILITY_OUTCOME_UNKNOWN',
                  );
                  break;
                }
                if (failed) {
                  await emitToolTerminal(toolCallId, toolName, 'failed', 'VICT_TOOL_FAILED');
                } else {
                  await emitToolTerminal(toolCallId, toolName, 'completed');
                }
                break;
              }
              case 'tool-error': {
                // A FAILED tool execution arrives as a tool-error chunk (for
                // example, a contract-invalid input, or a budget denial whose
                // envelope could not survive the helper's output contract):
                // the raw error payload is never forwarded — only the stable
                // sanitized event.
                const toolCallId = trustToolCallId(payload.toolCallId);
                const toolName =
                  trustToolName(payload.toolName) === UNTRUSTED_TOOL_METADATA_PLACEHOLDER
                    ? (pendingToolCalls.get(toolCallId) ?? UNTRUSTED_TOOL_METADATA_PLACEHOLDER)
                    : (payload.toolName as string);
                await emitToolTerminal(toolCallId, toolName, 'failed', 'VICT_TOOL_FAILED');
                break;
              }
              case 'text-delta': {
                if (nativeStreamDropped) break;
                const delta = typeof payload.text === 'string' ? payload.text : '';
                await emit({ kind: 'text.delta', delta });
                completedText += delta;
                break;
              }
              case 'step-finish':
                completedSteps += 1;
                break;
              case 'finish': {
                terminalSeen = true;
                const finishStep = payload.stepResult as { reason?: unknown } | undefined;
                // Mastra already owns the provider finish reason and conversation
                // persistence. A provider limit is not a completed answer or a Stop.
                if (status === 'completed' && finishStep?.reason === 'length') {
                  status = 'failed';
                  errorCode = 'VICT_AGENT_PROVIDER_OUTPUT_LIMIT';
                }
                const finishPayload = (
                  payload as {
                    output?: {
                      steps?: readonly unknown[];
                      usage?: {
                        inputTokens?: unknown;
                        outputTokens?: unknown;
                        totalTokens?: unknown;
                      };
                    };
                  }
                ).output;
                const readCount = (value: unknown): number =>
                  typeof value === 'number' && Number.isFinite(value) ? value : 0;
                // A natural final answer is allowed on the last permitted step.
                // A final tool-call step at the configured bound still needs another model step.
                stepLimitExceeded =
                  profile.turnPolicy.schema !== 'vict.agent-turn-policy@2' &&
                  finishStep?.reason === 'tool-calls' &&
                  Math.max(completedSteps, finishPayload?.steps?.length ?? 0) >= profile.turnPolicy.maxSteps;
                const inputTokens = readCount(finishPayload?.usage?.inputTokens);
                const outputTokens = readCount(finishPayload?.usage?.outputTokens);
                usage = {
                  inputTokens,
                  outputTokens,
                  totalTokens:
                    readCount(finishPayload?.usage?.totalTokens) || inputTokens + outputTokens,
                };
                break;
              }
              case 'error': {
                nativeStreamDropped ||= !terminalSeen;
                // Raw provider/Mastra error objects NEVER cross: stable code only.
                status = 'failed';
                errorCode = 'VICT_AGENT_TURN_FAILED';
                break;
              }
              case 'abort':
                status = 'cancelled';
                break;
              default:
                break;
            }
          }
          if (status === 'completed' && context.abortSignal?.aborted === true) {
            status = 'cancelled';
          } else if (status === 'completed' && !terminalSeen) {
            nativeStreamDropped = true;
            status = 'failed';
            errorCode = 'VICT_AGENT_TURN_FAILED';
          }
        } catch {
          if (context.abortSignal?.aborted) {
            // The governor has stopped delivery. Let the public stream reach EOF
            // without forwarding any later chunks so the provider can finish cleanup.
            try {
              for await (const _discard of outputStream) { /* never publish */ }
            } catch { /* A terminal stream error cannot publish later chunks. */ }
          } else {
            // Preserve existing behavior for non-cancellation delivery errors.
            await outputStream.cancel().catch(() => {});
          }
          status = context.abortSignal?.aborted ? 'cancelled' : 'failed';
          errorCode = status === 'cancelled' ? undefined : 'VICT_AGENT_TURN_FAILED';
        }

        const traceId =
          typeof (stream as { traceId?: unknown }).traceId === 'string'
            ? (stream as { traceId: string }).traceId
            : undefined;

        // 4. Structured-output contract (declared, exact revision): its
        // ACTUAL parser semantics — captured by reference at activation —
        // run on the completed text. Failures are sanitized and stable. The
        // returned verdict object is UNTRUSTED author data: its property
        // access happens inside the protected boundary, and a hostile getter
        // collapses to the same sanitized failure instead of rejecting
        // runTurn with a raw error.
        if (status === 'completed' && this.#activation.structuredOutput !== undefined) {
          try {
            const verdict = this.#activation.structuredOutput.artifact.parse(completedText) as {
              ok?: unknown;
            };
            if (verdict?.ok !== true) {
              status = 'failed';
              errorCode = 'VICT_AGENT_STRUCTURED_OUTPUT_REJECTED';
            }
          } catch {
            status = 'failed';
            errorCode = 'VICT_AGENT_STRUCTURED_OUTPUT_FAILED';
          }
        }

        // 5. Guardrails (declared order) check the completed text — fail
        // closed. Guardrails are untrusted: a THROWING guardrail, a THROWING
        // property access on its returned verdict, and any code not declared
        // in the artifact's closed failure-code set all map to the single
        // stable framework code. Arbitrary author strings and raw canaries
        // are never embedded into public VICT error codes.
        if (status === 'completed') {
          for (const binding of this.#activation.guardrails) {
            try {
              const verdict = binding.artifact.check(completedText) as {
                ok?: unknown;
                code?: unknown;
              };
              if (verdict?.ok !== true) {
                status = 'failed';
                const returnedCode = typeof verdict?.code === 'string' ? verdict.code : undefined;
                const declared = binding.artifact.failureCodes;
                errorCode =
                  returnedCode !== undefined &&
                  declared !== undefined &&
                  declared.includes(returnedCode)
                    ? `VICT_GUARDRAIL_${returnedCode}`
                    : GUARDRAIL_REJECTED_CODE;
                break;
              }
            } catch {
              status = 'failed';
              errorCode = GUARDRAIL_REJECTED_CODE;
              break;
            }
          }
        }

        // 6. The per-turn tool budget is enforced independently of the step
        // limit: the turn fails closed with a stable sanitized code when the
        // budget blocked an invocation. The AUTHORITATIVE denial record is
        // the turn scope's flag — set at the gate itself — so the failure
        // does not depend on any denial envelope surviving the helper's
        // application output contract.
        if (status === 'completed') {
          const scope = this.#turnScope.getStore();
          if (toolLimitExceeded || scope?.budgetDenied === true) {
            status = 'failed';
            errorCode = 'VICT_AGENT_TOOL_LIMIT_EXCEEDED';
          } else if (stepLimitExceeded) {
            status = 'failed';
            errorCode = 'VICT_AGENT_STEP_LIMIT_EXCEEDED';
          }
        }

        // Await the same authoritative store used by successful responses before
        // exposing the cutoff receipt. No second transcript or completed milestone.
        if (!guardedToolTurn && errorCode === 'VICT_AGENT_PROVIDER_OUTPUT_LIMIT' && completedText !== '') {
          this.#knownThreads.add(request.threadId);
          let settled = false;
          try {
            const expectedMessages = stream.messageList.getPersisted.response
              .db().filter((message) => message.role === 'assistant');
            await this.#memory.settled();
            settled = expectedMessages.length > 0 && await this.#awaitDurableTurnPersistence(
              request.threadId, memoryResource, expectedMessages, context.abortSignal,
            );
            if (settled) {
              settled = false;
              const domain = await this.#store.getStore('memory');
              if (!domain) throw Error('VICT_MASTRA_MEMORY_DOMAIN_UNAVAILABLE');
              const ids = expectedMessages
                .filter((message) => message.content.parts.some((part) => part.type === 'text' && part.text !== ''))
                .map((message) => message.id);
              const owned = (message: MastraDBMessage) => ids.includes(message.id) &&
                message.role === 'assistant' && message.threadId === request.threadId &&
                message.resourceId === memoryResource;
              const before = (await domain.listMessagesById({ messageIds: ids })).messages.filter(owned);
              if (ids.length > 0 && before.length === new Set(ids).size) {
                context.abortSignal?.throwIfAborted();
                // Keep the exact persisted public content under the existing
                // per-thread fence. No extra transcript row or provider dispatch.
                await domain.updateMessages({ messages: before.map(({ id, content }) => ({
                  id, content: { ...content, metadata: {
                    ...content.metadata, victAssistantCompletion: 'provider-output-limit',
                  } },
                })) });
                const after = (await domain.listMessagesById({ messageIds: ids })).messages.filter(owned);
                settled = ids.every((id) => after.some((message) => message.id === id &&
                  message.content.metadata?.victAssistantCompletion === 'provider-output-limit'));
              }
            }
          } catch {
            context.abortSignal?.throwIfAborted();
          }
          if (context.abortSignal?.aborted) {
            status = 'cancelled';
            errorCode = undefined;
          } else if (!settled) {
            errorCode = 'VICT_AGENT_TURN_PERSISTENCE_UNCONFIRMED';
          } else {
            await emit({ kind: 'memory.updated', threadId: request.threadId });
          }
        }

        // Native Mastra does not save an unfinished first step after a stream
        // drop. Save only text already authorised and delivered via VICT, to
        // the same existing thread, after proving the current native input.
        // Leave mixed/multi-step traces to native persistence, rather than
        // duplicating their existing assistant rows or tool interactions.
        if (!guardedToolTurn && nativeStreamDropped && status === 'failed' &&
            errorCode === 'VICT_AGENT_TURN_FAILED' && completedText !== '' &&
            pendingToolCalls.size === 0 &&
            removeWorkingMemoryTags(completedText) === completedText &&
            !context.abortSignal?.aborted) {
          try {
            this.#knownThreads.add(request.threadId);
            const transcript = stream.messageList.getPersisted;
            const input = transcript.input.db().filter((message) => message.role === 'user');
            const observed = transcript.response.db();
            await this.#memory.settled();
            const domain = await this.#store.getStore('memory');
            if (domain && input.length === 1 && observed.length <= 1 &&
                await this.#awaitDurableTurnPersistence(request.threadId, memoryResource, input, context.abortSignal)) {
              context.abortSignal?.throwIfAborted();
              const id = observed[0]?.id ?? ('vict-dropped-' + createHash('sha256')
                .update(JSON.stringify([memoryResource, request.threadId, request.turnId])).digest('hex'));
              const before = (await domain.listMessagesById({ messageIds: [id] })).messages;
              const scoped = (message: MastraDBMessage) => message.id === id &&
                message.threadId === request.threadId && message.resourceId === memoryResource && message.role === 'assistant';
              const complete = (message: MastraDBMessage) => scoped(message) &&
                message.content.parts.length === 1 && message.content.parts[0]?.type === 'text' &&
                message.content.parts[0].text === completedText &&
                message.content.metadata?.victAssistantCompletion === 'provider-stream-dropped';
              // Some Mastra versions commit a text + error row when the provider disconnects.
              // Update only that same turn's witnessed row, never a mismatched or mixed tool row.
              const matchingErrorRow = (message: MastraDBMessage) => scoped(message) &&
                message.content.parts.some(part => part.type === 'error') &&
                message.content.parts.every(part => part.type === 'text' || part.type === 'error') &&
                message.content.parts.map(part => part.type === 'text' ? part.text : '').join('') === completedText;
              const nativeRow = observed[0] && matchingErrorRow(observed[0]) && before.length === 1 &&
                before[0] && matchingErrorRow(before[0]) ? before[0] : undefined;
              if (nativeRow || (!observed.length && before.length === 0)) {
                context.abortSignal?.throwIfAborted();
                await domain.saveMessages({ messages: [{
                  id, threadId: request.threadId, resourceId: memoryResource, role: 'assistant',
                  createdAt: nativeRow?.createdAt ?? new Date(Math.max(Date.now(), input[0]!.createdAt.getTime() + 1)),
                  content: { format: 2, parts: [{ type: 'text', text: completedText }],
                    metadata: { ...nativeRow?.content.metadata, victAssistantCompletion: 'provider-stream-dropped' } },
                }] });
              }
              if ((await domain.listMessagesById({ messageIds: [id] })).messages.some(complete)) {
                context.abortSignal?.throwIfAborted();
                await emit({ kind: 'memory.updated', threadId: request.threadId });
                errorCode = 'VICT_AGENT_PROVIDER_STREAM_DROPPED';
              }
            }
          } catch {
            context.abortSignal?.throwIfAborted();
            // Do not claim the partial was saved without a readback witness.
          }
        }

        // 7. Terminal milestones + usage.
        if (usage !== undefined) {
          await emit({ kind: 'usage.updated', usage });
        }
        if (status === 'completed') {
          // `getPersisted` is Mastra's complete response set, including steps
          // removed from its unsaved queue. These are expected IDs. Only the
          // exact store read below proves they were actually committed.
          this.#knownThreads.add(request.threadId);
          let settled = false;
          try {
            const transcript = stream.messageList.getPersisted;
            const assistant = transcript.response
              .db()
              .filter((message) => message.role === 'assistant');
            // A successful empty result has no assistant row. Its exact input
            // commit is still required. A text-bearing result always requires
            // an assistant witness, even if the stream exposed no such ID.
            const expectedMessages =
              assistant.length === 0 && completedText === ''
                ? transcript.input.db().filter((message) => message.role === 'user')
                : assistant;
            await this.#memory.settled();
            if (guardedToolTurn) {
              await appendSettledGuardedToolTurn({
                threadId: request.threadId,
                resourceId: memoryResource,
                users: transcript.input.db().filter((message) => message.role === 'user'),
                assistants: assistant,
                memory: await this.#store.getStore('memory'),
                signal: context.abortSignal,
              });
            }
            settled = await this.#awaitDurableTurnPersistence(
              request.threadId,
              memoryResource,
              expectedMessages,
              context.abortSignal,
            );
            const shared = this.#sharedConversation;
            if (settled && shared) {
              const input = transcript.input.db().filter((message) => message.role === 'user');
              settled = input.length === 1 && await this.#stampSharedConversationRows(
                request, memoryResource, shared.participantId, [...input, ...assistant], context.abortSignal,
              );
            }
          } catch {
            // A content read can succeed before provenance commit or readback fails.
            // The earlier true persistence witness must not survive that failure.
            settled = false;
            context.abortSignal?.throwIfAborted();
          }
          if (!settled) {
            return await turnFailure('VICT_AGENT_TURN_PERSISTENCE_UNCONFIRMED');
          }
          await emit({ kind: 'memory.updated', threadId: request.threadId });
          // Durable content milestones carry a bounded REFERENCE to the
          // completed content inside the designated, actor-authorized
          // conversation store (vict-actor-<actorId> resource, thread+turn
          // address) — never the content itself. The full text was already
          // durably persisted to that store above (durable-before-milestone),
          // so authorized readers reconstruct it from the authoritative
          // conversation domain under its retention/deletion/export policy.
          await emit({
            kind: 'content.completed',
            contentRef: `conversation:vict-actor-${request.actorId}/${request.threadId}/${request.turnId}`,
          });
          await emit({ kind: 'response.completed' });
          return {
            status,
            text: completedText,
            events,
            ...(usage !== undefined ? { usage } : {}),
            ...(this.#metadata.providerModelIdentity !== undefined
              ? { providerModelIdentity: this.#metadata.providerModelIdentity }
              : {}),
            ...(traceId !== undefined ? { traceId } : {}),
          };
        }
        if (status === 'cancelled') {
          this.#knownThreads.add(request.threadId);
          await emit({ kind: 'response.cancelled' });
          return {
            status,
            events,
            ...(usage !== undefined ? { usage } : {}),
            ...(traceId !== undefined ? { traceId } : {}),
          };
        }
        return await turnFailure(errorCode ?? 'VICT_AGENT_TURN_FAILED');
      } catch {
        if (context.abortSignal?.aborted) {
          if (!events.some((event) => event.kind === 'response.cancelled'))
            await emit({ kind: 'response.cancelled' });
          return { status: 'cancelled', events };
        }
        return { status: 'failed', events, errorCode: 'VICT_AGENT_TURN_FAILED' };
      }
    };
    try {
      return await threadHandle.run(execute);
    } catch {
      this.#logger.error('thread-scope-failed');
      return await turnFailure('VICT_AGENT_TURN_PERSISTENCE_UNCONFIRMED');
    } finally {
      try {
        this.#turnScope.getStore()?.workingMemory?.close();
        fileContext?.close();
        discovery?.close();
        await skills?.close().catch(() => this.#logger.error('skill-scope-close-failed'));
        await threadHandle.release();
      } catch {
        this.#logger.error('thread-release-failed');
      }
    }
  }

  /**
   * Ensure the thread exists and is owned by the VICT actor. Ownership is
   * an ACTOR/RESOURCE binding, never a bare thread-presence cache:
   * - the process-local cache stores the owning actor per thread;
   * - a cache hit under a DIFFERENT actor is refused;
   * - the store's thread record is checked for its immutable resource
   *   binding, so a thread already associated with actor A is never usable
   *   by actor B across close/reopen either.
   */
  async #stampSharedConversationRows(
    request: AgentTurnRequest, resourceId: string, participantId: string,
    expected: readonly MastraDBMessage[], signal: AbortSignal | undefined,
  ): Promise<boolean> {
    const domain = await this.#store.getStore('memory');
    if (!domain) return false;
    const roles = new Map(expected.map(({ id, role }) => [id, role]));
    if (roles.size !== expected.length) return false;
    const ids = [...roles.keys()];
    const owned = (message: MastraDBMessage) => message.threadId === request.threadId &&
      message.resourceId === resourceId && message.role === roles.get(message.id);
    const rows = (await domain.listMessagesById({ messageIds: ids })).messages.filter(owned);
    if (rows.length !== ids.length) return false;
    signal?.throwIfAborted();
    const metadata = Object.freeze({ turnId: request.turnId, participantId,
      activationVersion: this.#activation.activationVersion,
      agentProfileVersion: this.#activation.agentProfileVersion,
    });
    const guarded = guardedBranchLifecycle(this.#store);
    if (guarded) {
      const stampRows: { messageId: string; role: 'user' | 'assistant' }[] = [];
      for (const { id, role } of rows) {
        if (role !== 'user' && role !== 'assistant') return false;
        stampRows.push({ messageId: id, role });
      }
      await guarded.stampTurn({ threadId: request.threadId, resourceId, stamp: metadata, rows: stampRows });
    } else {
      await domain.updateMessages({ messages: rows.map(({ id, content }) => ({
        id, content: { ...content, metadata: { ...content.metadata, victSharedConversation: metadata } },
      })) });
    }
    const confirmed = (await domain.listMessagesById({ messageIds: ids })).messages.filter(owned);
    return confirmed.length === ids.length && confirmed.every((message) => {
      const value = message.content.metadata?.victSharedConversation as Record<string, unknown> | undefined;
      return value?.turnId === request.turnId && value.participantId === participantId &&
        value.activationVersion === metadata.activationVersion &&
        value.agentProfileVersion === metadata.agentProfileVersion;
    });
  }

  async #ensureThread(threadId: string, resourceId: string): Promise<string> {
    const cachedOwner = this.#threadOwners.get(threadId);
    if (cachedOwner !== undefined) {
      if (cachedOwner !== resourceId) {
        throw new VictMastraAdapterError(
          'VICT_AGENT_THREAD_ACTOR_MISMATCH',
          'The thread is already associated with a different actor; cross-actor thread use is refused.',
        );
      }
      if (!isGuardedBranchStore(this.#store)) return threadId;
    }
    const domain = await this.#store.getStore('memory');
    if (domain === undefined) {
      throw new VictMastraAdapterError(
        'VICT_AGENT_TURN_FAILED',
        'VICT_MASTRA_MEMORY_DOMAIN_UNAVAILABLE',
      );
    }
    // Unscoped existence check first: a thread that exists under ANOTHER
    // resource is refused (never re-created or hijacked under this actor).
    const unscoped = await domain.getThreadById({ threadId });
    if (unscoped !== null && unscoped !== undefined) {
      if (unscoped.resourceId !== resourceId) {
        throw new VictMastraAdapterError(
          'VICT_AGENT_THREAD_ACTOR_MISMATCH',
          'The thread is already associated with a different actor; cross-actor thread use is refused.',
        );
      }
      this.#threadOwners.set(threadId, resourceId);
      return threadId;
    }
    if (cachedOwner !== undefined && isGuardedBranchStore(this.#store))
      throw new VictMastraAdapterError('VICT_AGENT_THREAD_FENCED','The previously admitted guarded thread is unavailable.');
    await this.#memory.createThread({
      threadId,
      resourceId,
      title: `vict-conversation-${threadId}`,
      metadata: { victResourceId: resourceId, victThread: threadId },
    });
    this.#threadOwners.set(threadId, resourceId);
    return threadId;
  }
}
