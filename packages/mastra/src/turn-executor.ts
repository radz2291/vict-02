import type {
  AgentProfileActivation,
  AgentControlStores,
  AgentTurnAdmissionBinding,
} from '@victframework/runtime';
import { AgentStreamHub, sameAgentTurnFileRefs, snapshotAgentTurnFileRefs } from '@victframework/runtime';
import type { AgentStreamEvent } from '@victframework/contracts';
import { AgentTurnService, type AgentTurnExecutor } from '@victframework/control';
import { MastraProductAgent } from './adapter.js';
import type { MastraProductAgentConfig } from './adapter.js';
import { routeForGovernedFileContext } from './governed-file-context.js';
import { MASTRA_ADAPTER_REVISION } from './compatibility.js';
import {
  openMastraProviderSummary,
  type MastraProviderSummaryBinding,
} from './provider-summary.js';
import {
  buildCapabilityTools,
  createCapabilityLiveRunRegistry,
  runWithBridgeTurnScope,
  sanitizeCapabilityToolName,
  type CapabilityBridgeDeps,
} from './tool-bridge.js';

/**
 * Stage 06B — the Mastra-backed turn executor (implements the neutral
 * `AgentTurnExecutor` port from `@victframework/control`).
 *
 * Composition:
 * - the ProductAgent port (adapter) executes the pinned turn;
 * - the stream hub assigns per-stream monotonic sequences over the durable
 *   ledger and persists durable milestones;
 * - the governed capability tools bridge model tool selection through the
 *   VICT authorization boundary (built INSIDE the composition so the SAME
 *   tool instances are both validated by the adapter against the frozen
 *   authority envelope and wired to the durable approval ports);
 * - cancellation propagates the service's `AbortSignal` into the adapter;
 * - every normalized event is validated by the FINAL `vict.agent-stream@1`
 *   schema at the hub's publish gate (fail closed).
 */

export interface MastraTurnExecutorDeps {
  readonly stores: AgentControlStores;
  readonly activation: AgentProfileActivation;
  /** The adapter configuration WITHOUT the capability tools (injected here). */
  readonly agentConfig: MastraProductAgentConfig;
  readonly hub: AgentStreamHub;
  readonly capabilityBridge: CapabilityBridgeDeps;
  /** Optional trusted provider summary path; never a v1 emission destination. */
  readonly providerSummary?: MastraProviderSummaryBinding;
  readonly clock?: () => number;
  readonly ids?: ConstructorParameters<typeof AgentTurnService>[0]['ids'];
}

/** The composed turn service + executor pair for one deployment. */
export interface MastraTurnComposition {
  readonly turnService: AgentTurnService;
  readonly productAgent: MastraProductAgent;
  readonly capabilityTools: Record<string, unknown>;
}

/** One immutable activation's executor, for a trusted shared turn service. */
export interface PreparedMastraTurnExecutor {
  readonly executor: AgentTurnExecutor & { readonly activationVersion: string };
  readonly productAgent: MastraProductAgent;
  readonly capabilityTools: Record<string, unknown>;
}

/**
 * Prepare a registered executor without creating an independent turn service.
 * The native host supplies the exact selected activation and a protected
 * model factory; it must not resolve either from client-controlled fields.
 */
export function prepareMastraTurnExecutor(
  deps: Omit<MastraTurnExecutorDeps, 'clock' | 'ids'> & {
    /** Required when this executor serves resolved admissions. Empty means no governed tools. */
    readonly allowedTools?: AgentTurnAdmissionBinding['allowedTools'];
  },
): PreparedMastraTurnExecutor {
  const exactToolKey = (id: string, revision: string) => JSON.stringify([id, revision]);
  const keys = (grant: AgentTurnAdmissionBinding['allowedTools']) =>
    grant.map((ref) => exactToolKey(ref.capabilityId, ref.capabilityRevision));
  const allowed = deps.allowedTools === undefined ? undefined : new Set(keys(deps.allowedTools));
  const exactNames = new Map(
    deps.activation.capabilities.map((ref) => [
      exactToolKey(ref.id, ref.revision),
      sanitizeCapabilityToolName(ref.id),
    ]),
  );
  if (
    allowed &&
    (allowed.size !== deps.allowedTools?.length || [...allowed].some((key) => !exactNames.has(key)))
  ) {
    throw new Error('VICT_MASTRA_TOOL_GRANT_INVALID');
  }
  const emit = async (event: AgentStreamEvent): Promise<void> => {
    // Every event crosses the final vict.agent-stream@1 schema gate at the
    // hub's publish boundary; durable kinds are persisted there.
    await deps.hub.publish(event);
  };

  // ONE live-owner registry per composition (store domain): two
  // independent compositions in one process with colliding local
  // invocation ids must never share or await each other's live-owner
  // registrations. With no live owner in its own composition, a duplicate
  // reconciles the attempt conservatively (fail closed) — never against
  // another composition's owner.
  const liveRunRegistry =
    deps.capabilityBridge.liveRunRegistry ?? createCapabilityLiveRunRegistry();
  // Both governed and helper tools consume the adapter's turn-local budget.
  // Tools are constructed before the agent; execution before it is ready is denied.
  let consumeTurnToolBudget: NonNullable<CapabilityBridgeDeps['budgetGate']> = () => 'outside-turn';
  const hostBudgetGate = deps.capabilityBridge.budgetGate;
  const allCapabilityTools = buildCapabilityTools(deps.activation, {
    ...deps.capabilityBridge,
    liveRunRegistry,
    budgetGate: () => {
      const hostVerdict = hostBudgetGate?.();
      if (hostVerdict !== undefined && hostVerdict !== 'allowed') return hostVerdict;
      return consumeTurnToolBudget();
    },
    // Live-owner attempt fencing (single-process envelope): the durable
    // claim is the single ownership gate; settlements are EXACT-BINDING on
    // the attempt fence, and an abandoned running attempt is reconciled
    // conservatively to the fenced, non-replayable outcome_unknown.
    claimInvocationRun: async (command) => deps.stores.invocations.claimInvocationRun(command),
    settleInvocationRun: async (command) => deps.stores.invocations.settleInvocationRun(command),
    settleInvocationPending: async (command) =>
      deps.stores.invocations.settleInvocationPending(command),
    reconcileAbandonedRun: async (command) =>
      deps.stores.invocations.reconcileAbandonedRun(command),
    // The durable awaiting-approval milestone is AWAITED: it is part of the
    // governed durable ordering and never fire-and-forget. A persistence
    // failure fails the tool closed BEFORE any effect exists (the approval
    // record and the awaiting-approval milestone stay consistent).
    emitAwaitingApproval: async (event: AgentStreamEvent) => {
      await emit(event);
    },
  });

  const capabilityTools =
    allowed === undefined
      ? allCapabilityTools
      : Object.freeze(
          Object.fromEntries(
            [...allowed].map((key) => {
              const name = exactNames.get(key)!;
              return [name, allCapabilityTools[name]];
            }),
          ),
        );
  const fileSetup = deps.agentConfig.selectedFileContext;
  const pinnedFileContext = fileSetup && Object.freeze({
    refs: snapshotAgentTurnFileRefs(fileSetup.refs),
    providerConnectionId: fileSetup.providerConnectionId,
    route: routeForGovernedFileContext(fileSetup.mediaType),
  });
  const productAgent = MastraProductAgent.create(deps.activation, {
    ...deps.agentConfig,
    capabilityTools,
  });

  consumeTurnToolBudget = () => productAgent.capabilityBudgetGate();
  const providerSummary = deps.providerSummary && Object.freeze({
    ...deps.providerSummary,
    route: Object.freeze({ ...deps.providerSummary.route }),
  });
  const executor: PreparedMastraTurnExecutor['executor'] = Object.freeze({
    agentProfileVersion: deps.activation.agentProfileVersion,
    activationVersion: deps.activation.activationVersion,
    executeTurn: async (
      command: {
        readonly turnId: string;
        readonly streamId: string;
        readonly threadId: string;
        readonly actorId: string;
        readonly input: string;
        readonly inputSummary: string;
        readonly admission?: AgentTurnAdmissionBinding;
      },
      handle: {
        readonly abortSignal: AbortSignal;
        emitEvent(event: AgentStreamEvent): Promise<void>;
      },
    ): Promise<{
      readonly status: 'completed' | 'failed' | 'cancelled';
      readonly text?: string;
      readonly errorCode?: string;
    }> => {
      const admitted = command.admission;
      if (!sameAgentTurnFileRefs(admitted?.fileRefs, pinnedFileContext?.refs) ||
          (pinnedFileContext && (admitted?.providerConnectionId !== pinnedFileContext.providerConnectionId ||
            admitted?.providerId !== pinnedFileContext.route.providerId ||
            admitted?.modelId !== pinnedFileContext.route.modelId))) {
        return { status:'failed', errorCode:'VICT_MASTRA_FILE_CONTEXT_SCOPE_INVALID' };
      }
      if (admitted !== undefined) {
        const expected = keys(admitted.allowedTools);
        if (
          !allowed ||
          expected.length !== allowed.size ||
          !expected.every((key) => allowed.has(key)) ||
          admitted.activationVersion !== deps.activation.activationVersion ||
          admitted.agentProfileVersion !== deps.activation.agentProfileVersion
        ) {
          return { status: 'failed', errorCode: 'VICT_MASTRA_TOOL_GRANT_INVALID' };
        }
      }
      // Durable milestones are AWAITED through a SERIALIZED emission chain:
      // each publication starts only after the previous one settled, so a
      // strictly ordered, exactly-once durable sequence holds even for
      // asynchronous adapters (collecting already-started promises and
      // awaiting them later does NOT guarantee order). A durable
      // publication failure is NEVER swallowed: it makes the turn outcome
      // truthfully failed instead of silently dropping a milestone.
      let emissionChain = Promise.resolve();
      let publicationFailure = false;
      const awaitEmission = async (emit: () => Promise<void>): Promise<void> => {
        const run = emissionChain.then(emit, emit);
        emissionChain = run.catch(() => undefined);
        try {
          await run;
        } catch {
          publicationFailure = true;
        }
      };
      // Optional display must never affect authoritative turn execution.
      const summary = (() => {
        if (!providerSummary || !admitted) return;
        const modelPin = deps.activation.profile.profile.modelProfile;
        const identity = admitted.providerId + '/' + admitted.modelId;
        if (modelPin.provider !== admitted.providerId || modelPin.routerModel !== identity ||
            productAgent.metadata.providerModelIdentity !== identity) return;
        try {
          return openMastraProviderSummary({
            binding: providerSummary,
            providerId: admitted.providerId,
            modelId: admitted.modelId,
            adapterRevision: MASTRA_ADAPTER_REVISION,
            signal: handle.abortSignal,
            scope: {
              actorId: command.actorId, turnId: command.turnId,
              threadId: command.threadId, streamId: command.streamId,
            },
          });
        } catch {
          return;
        }
      })();
      let summaryOutcome: 'completed' | 'failed' | 'cancelled' = 'failed';
      const execute = () => runWithBridgeTurnScope(
        {
          turnId: command.turnId,
          streamId: command.streamId,
          actorId: command.actorId,
          agentProfileVersion: deps.activation.agentProfileVersion,
          threadId: command.threadId,
          abortSignal: handle.abortSignal,
        },
        () =>
          productAgent.runTurn(
            {
              turnId: command.turnId,
              threadId: command.threadId,
              actorId: command.actorId,
              input: command.input,
            },
            {
              activation: deps.activation,
              abortSignal: handle.abortSignal,
              streamId: command.streamId,
              onEvent: (event: AgentStreamEvent) => awaitEmission(() => emit(event)),
            },
          ),
      );
      const outcome = await (async () => {
        try {
          const result = await (summary ? summary.run(execute) : execute());
          // The transient display must not settle successfully before durable emissions.
          await emissionChain;
          summaryOutcome = result.status === 'cancelled' ? 'cancelled'
            : result.status === 'completed' && !publicationFailure ? 'completed' : 'failed';
          return result;
        } finally {
          try { summary?.finish(handle.abortSignal.aborted ? 'cancelled' : summaryOutcome); } catch {
            // Transient display never changes the authoritative outcome.
          }
        }
      })();
      // The chain has fully settled before the turn outcome is produced.
      await emissionChain;
      // Correlation: record the Mastra trace identity on the VICT turn
      // record (IDs only — never payloads).
      await deps.stores.turns.recordTurnCorrelation(command.turnId, {
        ...(outcome.traceId !== undefined ? { traceId: outcome.traceId } : {}),
      });
      if (publicationFailure) {
        // A turn with a durably unrecorded milestone is NOT a
        // normal completion: report the truthful persistence failure (the
        // turn store records the same status through the terminal gate).
        return { status: 'failed', errorCode: 'VICT_TURN_STREAM_PERSISTENCE_FAILED' };
      }
      return {
        status: outcome.status,
        ...(outcome.text !== undefined ? { text: outcome.text } : {}),
        ...(outcome.errorCode !== undefined ? { errorCode: outcome.errorCode } : {}),
      };
    },
  });
  return { executor, productAgent, capabilityTools };
}

/** Legacy single-executor composition retains its original result and API. */
export function composeMastraTurnExecutor(deps: MastraTurnExecutorDeps): MastraTurnComposition {
  const { executor, productAgent, capabilityTools } = prepareMastraTurnExecutor(deps);
  const turnService = new AgentTurnService({
    stores: deps.stores,
    executor,
    clock: deps.clock ?? (() => Date.now()),
    ...(deps.ids !== undefined ? { ids: deps.ids } : {}),
  });
  return { turnService, productAgent, capabilityTools };
}
