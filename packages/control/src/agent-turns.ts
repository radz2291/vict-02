import type {
  AgentControlStores,
  AgentTurnAdmissionBinding,
  AgentTurnRecord,
  EffectApprovalDisposition,
} from '@victframework/runtime';
import { assertActorScope, VictControlError, sameAgentTurnFileRefs, snapshotAgentTurnFileRefs, type AgentTurnFileRef } from '@victframework/runtime';
import type { AgentStreamEvent } from '@victframework/contracts';
import { sha256 } from '@victframework/contracts/sha256';
import type {
  AgentApprovalRecord,
  AgentToolInvocationRecord,
  AuthenticatedActorContext,
} from '@victframework/runtime';
import type { EffectClass } from '@victframework/kernel';

/**
 * Stage 06B — the agent-turn governance service.
 *
 * Owns the VICT-authoritative turn/approval/cancellation semantics above
 * the neutral durable stores:
 *
 * - turn intents are durable BEFORE any execution;
 * - protected tool invocations record a durable intent BEFORE invocation
 *   and a VICT-authoritative pending approval record when policy requires;
 * - approval decisions bind to the EXACT capability/argument/turn identity;
 * - cancellation records durable intent, is actor-authorized, idempotent,
 *   and fences late results;
 * - restart reconciliation forces one honest terminal state for open turns.
 *
 * The transport-neutral `AgentTurnExecutor` port is implemented by the
 * optional agent-framework adapter (`@victframework/mastra`); this package never
 * imports it (dependency direction).
 */

/** The neutral turn executor port (implemented by the optional adapter). */
export interface AgentTurnExecutor {
  /** The agent-profile identity this executor is bound to. */
  readonly agentProfileVersion: string;
  /** Required for a selected executor; optional for the legacy single binding. */
  readonly activationVersion?: string;
  /** Execute one turn; the executor emits events through the handle. */
  executeTurn(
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
  }>;
}

/** Closed selectors from the command. None conveys execution authority. */
export interface AgentTurnAdmissionSelectors {
  readonly selectionId?: string;
  readonly applicationReleaseVersion?: string;
  readonly expectedReleaseSelectionRevision?: number;
  readonly expectedSettingsRevision?: string;
  readonly fileRefs?: readonly AgentTurnFileRef[];
}

export interface AgentTurnStartInput extends AgentTurnAdmissionSelectors {
  readonly threadId: string;
  readonly input: string;
  readonly inputSummary?: string;
  readonly idempotencyKey?: string;
}

export interface ResolvedAgentTurnAdmission {
  readonly binding: AgentTurnAdmissionBinding;
  readonly executor: AgentTurnExecutor;
}

/**
 * Trusted host seam. Authorize the actor/thread, read the native release
 * occurrence and approved activation catalog, and resolve permitted settings,
 * credentials and the restrictive tool grant as a single snapshot. The
 * returned executor must stay bound to that snapshot, not consult live mutable
 * defaults at dispatch. Only binding metadata, never credentials, is persisted.
 */
export type AgentTurnAdmissionResolver = (request: {
  readonly actor: AuthenticatedActorContext;
  readonly threadId: string;
  readonly selectors: AgentTurnAdmissionSelectors;
}) => ResolvedAgentTurnAdmission | undefined | Promise<ResolvedAgentTurnAdmission | undefined>;

export interface AgentTurnServiceOptions {
  readonly stores: AgentControlStores;
  /** The bound turn executor (optional: commands fail closed without one). */
  readonly executor?: AgentTurnExecutor;
  /**
   * When supplied, all starts use this fail-closed path, never legacy fallback.
   * On startup, reconcile abandoned turns before admitting or replaying HTTP
   * traffic. A persisted intent cannot be safely dispatched after a restart.
   */
  readonly resolveAdmission?: AgentTurnAdmissionResolver;
  readonly clock?: () => number;
  readonly ids?: {
    turnId(): string;
    streamId(): string;
    invocationId(): string;
    approvalId(): string;
    idempotencyKey(): string;
    cancelId(): string;
  };
  /** Maximum bounded input summary length (default 120). */
  readonly inputSummaryLimit?: number;
}

/** A tool-approval policy for one pinned capability envelope entry. */
export type ToolApprovalPolicy = {
  readonly capabilityId: string;
  readonly capabilityRevision: string;
  readonly effect: EffectClass;
  /** Whether invoking this capability requires a VICT approval record. */
  readonly requiresApproval: boolean;
};

/** The turn governance result of starting a turn. */
export interface AgentTurnStartResult {
  readonly turn: AgentTurnRecord;
  readonly outcomePromise: Promise<AgentTurnRecord>;
}

export class AgentTurnService {
  readonly #stores: AgentControlStores;
  readonly #executor: AgentTurnExecutor | undefined;
  readonly #resolveAdmission: AgentTurnAdmissionResolver | undefined;
  readonly #admitting = new Map<
    string,
    { digest: string; result: Promise<AgentTurnStartResult> }
  >();
  readonly #outcomes = new Map<string, Promise<AgentTurnRecord>>();
  readonly #clock: () => number;
  readonly #ids: Required<NonNullable<AgentTurnServiceOptions['ids']>>;
  readonly #inputSummaryLimit: number;
  readonly #active = new Map<string, AbortController>();

  constructor(options: AgentTurnServiceOptions) {
    this.#stores = options.stores;
    this.#executor = options.executor;
    this.#resolveAdmission = options.resolveAdmission;
    this.#clock = options.clock ?? (() => Date.now());
    this.#ids = {
      turnId: options.ids?.turnId ?? failIds,
      streamId: options.ids?.streamId ?? failIds,
      invocationId: options.ids?.invocationId ?? failIds,
      approvalId: options.ids?.approvalId ?? failIds,
      idempotencyKey: options.ids?.idempotencyKey ?? failIds,
      cancelId: options.ids?.cancelId ?? failIds,
    };
    this.#inputSummaryLimit = options.inputSummaryLimit ?? 120;
  }

  /** The executor's pinned profile identity (composition inspection). */
  get executorProfileVersion(): string | undefined {
    return this.#executor?.agentProfileVersion;
  }

  /** Start a turn: admit an immutable binding, durably record intent, then execute. */
  async startTurn(
    actor: AuthenticatedActorContext,
    input: AgentTurnStartInput,
  ): Promise<AgentTurnStartResult> {
    assertActorScope(actor, 'agent.turn.start');
    if (this.#resolveAdmission === undefined && this.#executor === undefined) {
      throw new VictControlError(
        'VICT_TURN_EXECUTOR_UNAVAILABLE',
        'No agent-turn executor is composed in this deployment; turns cannot start.',
      );
    }
    if (typeof input.threadId !== 'string' || input.threadId.length === 0) {
      throw new VictControlError('VICT_TURN_THREAD_REQUIRED', 'A turn requires a thread id.');
    }
    if (this.#resolveAdmission === undefined) {
      // Preserve the legacy direct composition's optional release annotation.
      // A version on an idempotent command is a client guard, not provenance:
      // the older command path did not attach it to trusted legacy records.
      if (
        input.selectionId !== undefined ||
        input.expectedReleaseSelectionRevision !== undefined ||
        input.expectedSettingsRevision !== undefined ||
        input.fileRefs !== undefined
      ) {
        throw new VictControlError(
          'VICT_TURN_ADMISSION_UNAVAILABLE',
          'Turn selection is not composed.',
        );
      }
      const legacyInput =
        input.idempotencyKey === undefined
          ? input
          : { threadId: input.threadId, input: input.input };
      return this.#startBound(actor, legacyInput, this.#ids.turnId(), this.#executor!);
    }

    if (
      typeof input.idempotencyKey !== 'string' ||
      !/^[a-zA-Z0-9._:-]{1,128}$/.test(input.idempotencyKey)
    ) {
      throw new VictControlError(
        'VICT_COMMAND_IDEMPOTENCY_KEY_INVALID',
        'A selected turn requires a bounded idempotency key.',
      );
    }
    const fileRefs = input.fileRefs === undefined ? undefined : snapshotAgentTurnFileRefs(input.fileRefs);
    if (input.fileRefs !== undefined && !fileRefs) {
      throw new VictControlError('VICT_TURN_FILE_SELECTION_INVALID', 'The selected file references are not valid.');
    }
    const selectors = Object.freeze({
      ...(fileRefs ? { fileRefs } : {}),
      ...(input.selectionId !== undefined ? { selectionId: input.selectionId } : {}),
      ...(input.applicationReleaseVersion !== undefined
        ? { applicationReleaseVersion: input.applicationReleaseVersion }
        : {}),
      ...(input.expectedReleaseSelectionRevision !== undefined
        ? { expectedReleaseSelectionRevision: input.expectedReleaseSelectionRevision }
        : {}),
      ...(input.expectedSettingsRevision !== undefined
        ? { expectedSettingsRevision: input.expectedSettingsRevision }
        : {}),
    });
    const pinnedInput = { threadId: input.threadId, input: input.input };
    // Same logical request owns one durable identity even if the HTTP
    // command lease expired after the original intent was written.
    const turnId = `admitted:${sha256(JSON.stringify([actor.actorId, input.idempotencyKey]))}`;
    const digest = sha256(JSON.stringify([pinnedInput.threadId, pinnedInput.input, selectors]));
    const inFlight = this.#admitting.get(turnId);
    if (inFlight !== undefined) {
      if (inFlight.digest !== digest) throw replayConflict();
      return inFlight.result;
    }
    const result = this.#startSelected(
      actor,
      pinnedInput,
      selectors,
      turnId,
      digest,
      this.#resolveAdmission,
    );
    this.#admitting.set(turnId, { digest, result });
    try {
      return await result;
    } finally {
      this.#admitting.delete(turnId);
    }
  }

  async #startSelected(
    actor: AuthenticatedActorContext,
    input: AgentTurnStartInput,
    selectors: AgentTurnAdmissionSelectors,
    turnId: string,
    digest: string,
    resolve: AgentTurnAdmissionResolver,
  ): Promise<AgentTurnStartResult> {
    const prior = await this.#stores.turns.getTurn(turnId);
    if (prior !== undefined) return this.#replaySelected(actor, prior, digest);
    const resolved = await resolve({ actor, threadId: input.threadId, selectors });
    if (resolved === undefined) {
      throw new VictControlError(
        'VICT_TURN_ADMISSION_DENIED',
        'The requested turn selection is not available.',
      );
    }
    const binding = snapshotAdmission(resolved.binding);
    if (
      resolved.executor.agentProfileVersion !== binding.agentProfileVersion ||
      resolved.executor.activationVersion !== binding.activationVersion ||
      typeof resolved.executor.executeTurn !== 'function'
    ) {
      throw new VictControlError(
        'VICT_TURN_ADMISSION_INVALID',
        'The admitted executor does not match its binding.',
      );
    }
    if (
      (selectors.applicationReleaseVersion !== undefined &&
        selectors.applicationReleaseVersion !== binding.applicationReleaseVersion) ||
      (selectors.selectionId !== undefined && selectors.selectionId !== binding.selectionId) ||
      (selectors.expectedReleaseSelectionRevision !== undefined &&
        selectors.expectedReleaseSelectionRevision !== binding.releaseSelectionRevision) ||
      (selectors.expectedSettingsRevision !== undefined &&
        selectors.expectedSettingsRevision !== binding.settingsRevision) ||
      !sameAgentTurnFileRefs(selectors.fileRefs, binding.fileRefs)
    ) {
      throw new VictControlError(
        'VICT_TURN_ADMISSION_STALE',
        'The requested turn selection has changed.',
      );
    }
    // Capture the exact function once even if the composition is later replaced.
    const executor = Object.freeze({
      agentProfileVersion: binding.agentProfileVersion,
      activationVersion: binding.activationVersion,
      executeTurn: resolved.executor.executeTurn.bind(resolved.executor),
    });
    return this.#startBound(actor, input, turnId, executor, binding, digest);
  }

  #replaySelected(
    actor: AuthenticatedActorContext,
    turn: AgentTurnRecord,
    digest: string,
  ): AgentTurnStartResult {
    if (
      turn.actorId !== actor.actorId ||
      turn.admission === undefined ||
      turn.admissionRequestDigest !== digest
    ) {
      throw replayConflict();
    }
    const safeTurn = publicTurn(turn);
    return {
      turn: safeTurn,
      outcomePromise: this.#outcomes.get(turn.turnId) ?? Promise.resolve(safeTurn),
    };
  }

  async #startBound(
    actor: AuthenticatedActorContext,
    input: AgentTurnStartInput,
    turnId: string,
    executor: AgentTurnExecutor,
    binding?: AgentTurnAdmissionBinding,
    admissionRequestDigest?: string,
  ): Promise<AgentTurnStartResult> {
    const now = this.#clock();
    const intent: AgentTurnRecord = {
      turnId,
      streamId: this.#ids.streamId(),
      threadId: input.threadId,
      actorId: actor.actorId,
      agentProfileVersion: executor.agentProfileVersion,
      activationVersion: binding?.activationVersion,
      applicationReleaseVersion:
        binding?.applicationReleaseVersion ?? input.applicationReleaseVersion,
      ...(binding !== undefined ? { admission: binding, admissionRequestDigest } : {}),
      inputSummary: safeInputSummary(input.input, this.#inputSummaryLimit),
      status: 'intent',
      createdAt: now,
      updatedAt: now,
      terminalAt: undefined,
      errorCode: undefined,
      traceId: undefined,
      victRunId: undefined,
      mastraRunId: undefined,
    };

    let started: AgentTurnRecord;
    try {
      // Durable intent BEFORE execution. Creation and the intent→running
      // transition fence a second process racing under an expired HTTP lease.
      await this.#stores.turns.createTurnIntent(intent);
      started = await this.#stores.turns.startTurn(turnId, this.#clock());
    } catch (error) {
      if (
        admissionRequestDigest === undefined ||
        !(error instanceof VictControlError) ||
        !['VICT_CONTROL_TURN_COLLISION', 'VICT_CONTROL_TURN_INVALID_TRANSITION'].includes(
          error.code,
        )
      )
        throw error;
      const prior = await this.#stores.turns.getTurn(turnId);
      if (prior === undefined) throw error;
      return this.#replaySelected(actor, prior, admissionRequestDigest);
    }

    const controller = new AbortController();
    this.#active.set(turnId, controller);
    const outcomePromise = this.#runTurn(started, controller, input.input, executor, binding)
      .then(publicTurn)
      .finally(() => this.#outcomes.delete(turnId));
    this.#outcomes.set(turnId, outcomePromise);
    return { turn: publicTurn(started), outcomePromise };
  }

  async #runTurn(
    started: AgentTurnRecord,
    controller: AbortController,
    input: string,
    executor: AgentTurnExecutor,
    admission?: AgentTurnAdmissionBinding,
  ): Promise<AgentTurnRecord> {
    const turnId = started.turnId;
    try {
      // A concurrent Stop may reach the store in the gap between durable
      // admission and process-local dispatch. Never call the selected
      // executor after observing an accepted cancellation.
      if (
        admission !== undefined &&
        ((await this.#stores.turns.hasCancelIntent(turnId)) || controller.signal.aborted)
      ) {
        return await this.#stores.turns.completeTurn({
          turnId,
          status: 'cancelled',
          at: this.#clock(),
          errorCode: 'VICT_TURN_CANCELLED',
        });
      }
      const outcome = await executor.executeTurn(
        {
          turnId,
          streamId: started.streamId,
          threadId: started.threadId,
          actorId: started.actorId,
          input,
          inputSummary: started.inputSummary,
          ...(admission !== undefined ? { admission } : {}),
        },
        {
          abortSignal: controller.signal,
          emitEvent: async (event: AgentStreamEvent) => {
            // Durable milestones are recorded by the executor's bridge; the
            // service's emit gate exists for hub-independent compositions.
            await Promise.resolve(event);
          },
        },
      );
      const completed = await this.#stores.turns.completeTurn({
        turnId,
        status: outcome.status,
        at: this.#clock(),
        ...(outcome.errorCode !== undefined ? { errorCode: outcome.errorCode } : {}),
      });
      return completed;
    } catch (error) {
      // One honest terminal outcome; raw executor errors never propagate
      // into durable records beyond the stable code.
      const fenced = await this.#stores.turns
        .completeTurn({
          turnId,
          status: 'failed',
          at: this.#clock(),
          errorCode: 'VICT_TURN_FAILED',
        })
        .catch(() => this.#stores.turns.getTurn(turnId));
      if (fenced === undefined) {
        throw error;
      }
      return fenced;
    } finally {
      this.#active.delete(turnId);
    }
  }

  /**
   * Record a durable cancellation intent (actor-authorized, idempotent) and
   * propagate the abort signal to the running turn. Never claims reversal
   * of already committed effects.
   */
  async cancelTurn(
    actor: AuthenticatedActorContext,
    input: { turnId: string; reasonCode?: string },
  ): Promise<{ turn: AgentTurnRecord | undefined; accepted: boolean; duplicate: boolean }> {
    // The requesting actor must own the turn OR hold the operator cancel scope.
    const turn = await this.#requireTurn(input.turnId);
    const owns = turn.actorId === actor.actorId;
    if (!owns) {
      assertActorScope(actor, 'agent.turn.cancel');
    }
    const cancelId = this.#ids.cancelId();
    const result = await this.#stores.turns.recordCancelIntent({
      turnId: input.turnId,
      cancelId,
      actorId: actor.actorId,
      reasonCode: input.reasonCode ?? 'user',
      at: this.#clock(),
    });
    // Propagate the abort signal to the in-flight executor (cooperative).
    this.#active.get(input.turnId)?.abort();
    let final = turn;
    if (result.accepted) {
      // The durable intent is authoritative; the turn terminates with
      // exactly one honest cancelled event through the executor's terminal
      // gate. Here we only record the intent; the executor's abort listener
      // completes the turn. If the turn is not in flight in THIS process
      // (restart), the reconcile path completes it.
      const inFlight = this.#active.has(input.turnId);
      if (!inFlight) {
        final = await this.#stores.turns.completeTurn({
          turnId: input.turnId,
          status: 'cancelled',
          at: this.#clock(),
          errorCode: 'VICT_TURN_CANCELLED',
        });
      }
    }
    await this.#stores.control.appendAuditEvent({
      auditId: `audit-cancel-${cancelId}`,
      at: this.#clock(),
      actorId: actor.actorId,
      action: 'turn.cancelled',
      subjectType: 'agent-turn',
      subjectId: input.turnId,
      summary: result.duplicate ? 'duplicate cancel intent' : 'cancel intent recorded',
    });
    return { turn: publicTurn(final), accepted: result.accepted, duplicate: result.duplicate };
  }

  /** Inspect one turn (safe record). */
  async getTurn(actor: AuthenticatedActorContext, turnId: string): Promise<AgentTurnRecord> {
    assertActorScope(actor, 'run.read');
    const turn = await this.#stores.turns.getTurn(turnId);
    if (turn === undefined) {
      throw new VictControlError('VICT_TURN_MISSING', 'The turn does not exist.');
    }
    // Cross-actor inspection is denied (viewers see their own turns).
    if (turn.actorId !== actor.actorId && !actor.scopes.includes('operator.resolve')) {
      throw new VictControlError(
        'VICT_TURN_ACTOR_MISMATCH',
        'The turn belongs to a different actor.',
      );
    }
    return publicTurn(turn);
  }

  /** Record a durable tool-invocation intent (durable BEFORE invocation).
   *
   * VICT-M-1: the truthful effect-policy decision evidence
   * (`approvalRequired`, `approvalDisposition`, `effectPolicyIdentity`)
   * is supplied by the CALLING BRIDGE from its resolved policy — never
   * from capability code — and is stamped immutably onto the durable
   * record at intent time. */
  async recordToolInvocationIntent(input: {
    turnId: string;
    toolCallId: string;
    toolName: string;
    capabilityId: string;
    capabilityRevision: string;
    effect: EffectClass;
    actorId: string;
    argDigest: string;
    argumentSummary: string;
    approvalRequired?: boolean;
    approvalDisposition?: EffectApprovalDisposition;
    effectPolicyIdentity?: string;
  }): Promise<AgentToolInvocationRecord> {
    // Validate against the persisted pin even if this process was composed
    // with only a legacy executor after reopening the same store.
    const turn = await this.#stores.turns.getTurn(input.turnId);
    if (turn === undefined && this.#resolveAdmission !== undefined) {
      throw new VictControlError('VICT_TURN_MISSING', 'The turn does not exist.');
    }
    if (
      turn?.admission !== undefined &&
      (turn.actorId !== input.actorId ||
        !turn.admission.allowedTools.some(
          (grant) =>
            grant.capabilityId === input.capabilityId &&
            grant.capabilityRevision === input.capabilityRevision,
        ) ||
        !['running', 'awaiting-approval'].includes(turn.status) ||
        (await this.#stores.turns.hasCancelIntent(turn.turnId)))
    ) {
      throw new VictControlError(
        'VICT_TURN_TOOL_DENIED',
        'This capability is outside the admitted turn grant.',
      );
    }
    const invocationId = this.#ids.invocationId();
    const now = this.#clock();
    // The idempotency key is DETERMINISTIC over the logical invocation
    // identity: the same turn + tool call + arguments + capability revision
    // is ONE logical invocation across retries, resumes, and restarts.
    const idempotencyKey = `${input.turnId}:${input.toolCallId}:${input.capabilityId}:${input.capabilityRevision}:${input.argDigest}`;
    return this.#stores.invocations.recordInvocationIntent({
      invocationId,
      turnId: input.turnId,
      toolCallId: input.toolCallId,
      toolName: input.toolName,
      capabilityId: input.capabilityId,
      capabilityRevision: input.capabilityRevision,
      effect: input.effect,
      idempotencyKey,
      actorId: input.actorId,
      argDigest: input.argDigest,
      argumentSummary: input.argumentSummary,
      status: 'intent',
      createdAt: now,
      updatedAt: now,
      completedAt: undefined,
      resultSummary: undefined,
      errorCode: undefined,
      approvalRequired: input.approvalRequired,
      approvalDisposition: input.approvalDisposition,
      effectPolicyIdentity: input.effectPolicyIdentity,
    });
  }

  /**
   * Create the durable pending approval record for a protected invocation
   * and suspend the turn durably (awaiting-approval) BEFORE awaiting the
   * decision.
   */
  async requestApproval(input: {
    invocation: AgentToolInvocationRecord;
    agentProfileVersion: string;
    expiresAt: number;
  }): Promise<AgentApprovalRecord> {
    const approvalId = this.#ids.approvalId();
    const now = this.#clock();
    const record = await this.#stores.approvals.createPendingApproval({
      approvalId,
      kind: 'tool-invocation',
      turnId: input.invocation.turnId,
      invocationId: input.invocation.invocationId,
      toolCallId: input.invocation.toolCallId,
      toolName: input.invocation.toolName,
      capabilityId: input.invocation.capabilityId,
      capabilityRevision: input.invocation.capabilityRevision,
      effect: input.invocation.effect,
      actorId: input.invocation.actorId,
      agentProfileVersion: input.agentProfileVersion,
      argDigest: input.invocation.argDigest,
      environment: 'local',
      requiredApproverRole: 'approver',
      status: 'pending',
      createdAt: now,
      expiresAt: input.expiresAt,
      decidedAt: undefined,
      approverActorId: undefined,
      decisionReason: undefined,
    });
    await this.#stores.turns.awaitApproval(input.invocation.turnId, now, approvalId);
    return record;
  }

  /**
   * Decide a tool approval (VICT-authoritative). The product agent cannot
   * approve itself: the approver must hold the approval scope AND be
   * distinct from the requesting actor.
   */
  async decideToolApproval(
    actor: AuthenticatedActorContext,
    input: {
      approvalId: string;
      decision: 'approved' | 'declined';
      reason?: string;
    },
  ): Promise<AgentApprovalRecord> {
    assertActorScope(
      actor,
      input.decision === 'approved' ? 'agent.tool.approve' : 'agent.tool.decline',
    );
    const record = await this.#stores.approvals.getApproval(input.approvalId);
    if (record === undefined) {
      throw new VictControlError('VICT_APPROVAL_MISSING', 'The approval record does not exist.');
    }
    // NO SELF-APPROVAL: the requesting actor can never decide its own
    // protected action.
    if (record.actorId === actor.actorId) {
      throw new VictControlError(
        'VICT_APPROVAL_SELF_DENIED',
        'The requesting actor cannot approve its own protected action.',
      );
    }
    const decided = await this.#stores.approvals.decideApproval({
      approvalId: input.approvalId,
      approverActorId: actor.actorId,
      decision: input.decision,
      decidedAt: this.#clock(),
      ...(input.reason !== undefined ? { decisionReason: boundedReason(input.reason) } : {}),
    });
    await this.#stores.control.appendAuditEvent({
      auditId: `audit-approval-${input.approvalId}-${decided.decidedAt ?? 0}`,
      at: this.#clock(),
      actorId: actor.actorId,
      action: 'approval.decided',
      subjectType: 'approval',
      subjectId: input.approvalId,
      summary: input.decision,
    });
    if (input.decision === 'declined') {
      // Decline resolves the invocation durably without invoking the
      // capability; the turn resumes with the tool failure outcome.
      await this.#stores.invocations.updateInvocationStatus({
        invocationId: record.invocationId,
        status: 'declined',
        at: this.#clock(),
        errorCode: 'VICT_TOOL_DECLINED',
      });
    }
    return decided;
  }

  /**
   * Consume an approval for a specific invocation: verify the EXACT binding
   * (actor, activation profile, capability, revision, turn, tool call,
   * invocation, digest, effect, expiry) before the effect may execute.
   * Idempotent; wrong bindings are denied.
   */
  async consumeApproval(binding: {
    approvalId: string;
    actorId: string;
    agentProfileVersion: string;
    capabilityId: string;
    capabilityRevision: string;
    turnId: string;
    toolCallId: string;
    invocationId: string;
    argDigest: string;
    effect: EffectClass;
    at: number;
  }): Promise<{ approved: true } | { approved: false; reasonCode: string }> {
    const record = await this.#stores.approvals.getApproval(binding.approvalId);
    if (record === undefined) {
      return { approved: false, reasonCode: 'VICT_APPROVAL_MISSING' };
    }
    const mismatch = (field: string): { approved: false; reasonCode: string } => ({
      approved: false,
      reasonCode: `VICT_APPROVAL_BINDING_MISMATCH:${field}`,
    });
    if (record.status !== 'approved') {
      return { approved: false, reasonCode: `VICT_APPROVAL_NOT_APPROVED:${record.status}` };
    }
    if (record.expiresAt <= binding.at) {
      await this.#stores.approvals.expireApproval({
        approvalId: binding.approvalId,
        at: binding.at,
      });
      return { approved: false, reasonCode: 'VICT_APPROVAL_EXPIRED' };
    }
    if (record.actorId !== binding.actorId) return mismatch('actor');
    if (record.agentProfileVersion !== binding.agentProfileVersion) return mismatch('agentProfile');
    if (record.capabilityId !== binding.capabilityId) return mismatch('capabilityId');
    if (record.capabilityRevision !== binding.capabilityRevision)
      return mismatch('capabilityRevision');
    if (record.turnId !== binding.turnId) return mismatch('turn');
    if (record.toolCallId !== binding.toolCallId) return mismatch('toolCall');
    if (record.invocationId !== binding.invocationId) return mismatch('invocation');
    if (record.argDigest !== binding.argDigest) return mismatch('argDigest');
    if (record.effect !== binding.effect) return mismatch('effect');
    return { approved: true };
  }

  /**
   * Restart reconciliation: every open turn becomes one honest terminal
   * state. Turns with a durable cancel intent become `cancelled`; every
   * other open turn becomes `failed` with `VICT_TURN_INTERRUPTED` (the
   * process restart interrupted it). Pending approvals are preserved.
   */
  async reconcileAfterRestart(): Promise<{
    readonly cancelled: number;
    readonly failed: number;
    readonly pendingApprovals: number;
  }> {
    const open = await this.#stores.turns.listOpenTurns();
    let cancelled = 0;
    let failed = 0;
    for (const turn of open) {
      const hasCancel = await this.#stores.turns.hasCancelIntent(turn.turnId);
      if (hasCancel) {
        await this.#stores.turns.reconcileTurn({
          turnId: turn.turnId,
          status: 'cancelled',
          reasonCode: 'VICT_TURN_CANCELLED',
          at: this.#clock(),
        });
        cancelled += 1;
      } else {
        await this.#stores.turns.reconcileTurn({
          turnId: turn.turnId,
          status: 'failed',
          reasonCode: 'VICT_TURN_INTERRUPTED',
          at: this.#clock(),
        });
        failed += 1;
      }
    }
    const pendingApprovals = (await this.#stores.approvals.listOpenApprovals()).length;
    return { cancelled, failed, pendingApprovals };
  }

  async #requireTurn(turnId: string): Promise<AgentTurnRecord> {
    const turn = await this.#stores.turns.getTurn(turnId);
    if (turn === undefined) {
      throw new VictControlError('VICT_TURN_MISSING', 'The turn does not exist.');
    }
    return turn;
  }
}

/**
 * Framework-metadata-only summary of user input (DATA-005). The summary is
 * derived from the transport envelope ONLY — never the prompt text, never
 * samples, never payload-derived key names, never a reversible digest of
 * the content.
 */
export function safeInputSummary(input: string, _limit: number): string {
  return `user-input:length=${input.length}`;
}

function publicTurn(turn: AgentTurnRecord): AgentTurnRecord {
  if (turn.admissionRequestDigest === undefined) return turn;
  const { admissionRequestDigest: _guard, ...safe } = turn;
  return safe;
}

function replayConflict(): VictControlError {
  return new VictControlError(
    'VICT_COMMAND_IDEMPOTENCY_CONFLICT',
    'The same turn key refers to a different request.',
  );
}

const ADMISSION_ID = /^[a-zA-Z0-9._:/@+-]{1,128}$/;
// An admitted provider model is an opaque vendor identifier, not a VICT ID.
// Preserve native registry spellings (for example OpenRouter's '~' aliases).
// The trusted route resolver still checks exact provider/connection membership.
const ADMISSION_MODEL_ID = /^[a-zA-Z0-9._:/@+~-]{1,128}$/;
function invalidAdmission(): never {
  throw new VictControlError(
    'VICT_TURN_ADMISSION_INVALID',
    'The host did not resolve an exact turn binding.',
  );
}
function admissionId(value: unknown): string {
  if (typeof value !== 'string' || !ADMISSION_ID.test(value)) return invalidAdmission();
  return value;
}
function admissionModelId(value: unknown): string {
  if (typeof value !== 'string' || !ADMISSION_MODEL_ID.test(value)) return invalidAdmission();
  return value;
}
function snapshotAdmission(source: AgentTurnAdmissionBinding): AgentTurnAdmissionBinding {
  if (
    !source ||
    source.schema !== 'vict.agent-turn-admission@1' ||
    !Number.isSafeInteger(source.releaseSelectionRevision) ||
    source.releaseSelectionRevision < 1 ||
    !Array.isArray(source.allowedTools) ||
    source.allowedTools.length > 256
  )
    return invalidAdmission();
  const fileRefs = source.fileRefs === undefined ? undefined : snapshotAgentTurnFileRefs(source.fileRefs);
  if (source.fileRefs !== undefined && (!fileRefs || source.allowedTools.length !== 0)) return invalidAdmission();
  const keys = new Set<string>();
  const allowedTools = source.allowedTools.map((entry) => {
    if (!entry) return invalidAdmission();
    const capabilityId = admissionId(entry.capabilityId);
    const capabilityRevision = admissionId(entry.capabilityRevision);
    const key = JSON.stringify([capabilityId, capabilityRevision]);
    if (keys.has(key)) return invalidAdmission();
    keys.add(key);
    return Object.freeze({ capabilityId, capabilityRevision });
  });
  return Object.freeze({
    schema: 'vict.agent-turn-admission@1',
    applicationId: admissionId(source.applicationId),
    applicationReleaseVersion: admissionId(source.applicationReleaseVersion),
    releaseSelectionRevision: source.releaseSelectionRevision,
    selectionId: admissionId(source.selectionId),
    settingsRevision: admissionId(source.settingsRevision),
    policyRevision: admissionId(source.policyRevision),
    agentProfileVersion: admissionId(source.agentProfileVersion),
    activationVersion: admissionId(source.activationVersion),
    providerConnectionId: admissionId(source.providerConnectionId),
    providerId: admissionId(source.providerId),
    modelId: admissionModelId(source.modelId),
    behaviorMode: admissionId(source.behaviorMode),
    allowedTools: Object.freeze(allowedTools),
    ...(fileRefs ? { fileRefs } : {}),
  });
}

function failIds(): string {
  throw new VictControlError(
    'VICT_TURN_IDS_REQUIRED',
    'The AgentTurnService requires an injected id factory.',
  );
}

function boundedReason(reason: string): string {
  const bounded = reason.slice(0, 200);
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(bounded)
    ? '(unsafe reason)'
    : bounded;
}
