/**
 * Transient projection for one already-authorized Mastra run.
 *
 * The caller pins an admitted route and binds the sink to that turn's authorized,
 * negotiated live transport. Do not connect this sink to the v1 ledger, tracing,
 * or memory. This module deliberately ships no provider display policies.
 */
import {
  AGENT_REASONING_SCHEMA,
  isAgentReasoningDelta,
  isAgentReasoningDisplayKind,
  isValidAgentStreamId,
  parseAgentReasoningEvent,
  type AgentReasoningDisplayKind,
  type AgentReasoningEvent,
  type AgentReasoningOutcome,
  type AgentReasoningPayload,
  type AgentReasoningScope,
} from '@victframework/contracts';

const MAX_SEGMENTS = 32;

/** A snapshot from trusted admission, never client-selected transport metadata. */
export interface MastraReasoningRoute {
  readonly provider: string;
  readonly model: string;
  readonly endpoint: string;
  readonly adapterRevision: string;
  /** Identifies the exact provider request configuration, including display opt-in. */
  readonly configurationRevision: string;
}

/**
 * Route-specific decoder output: identify actual display-approved provider part
 * provenance (not just Mastra's generic reasoning chunk discriminator).
 */
export type MastraPublicReasoningPart =
  | {
      readonly phase: 'start';
      readonly nativeId: string;
      readonly displayKind: AgentReasoningDisplayKind;
    }
  | { readonly phase: 'delta'; readonly nativeId: string; readonly text: string }
  | { readonly phase: 'end'; readonly nativeId: string };

export interface MastraReasoningDisplayPolicy {
  readonly route: MastraReasoningRoute;
  /** Revision of independently qualified, reviewable provider display-policy evidence. */
  readonly displayEvidenceId: string;
  readonly allowedDisplayKinds: readonly AgentReasoningDisplayKind[];
  /** Trusted installed code proving provenance for each native chunk. */
  readonly decode: (nativeChunk: unknown) => MastraPublicReasoningPart | undefined;
}

export interface MastraTransientReasoningProjection {
  acceptNativeChunk(chunk: unknown): void;
  /** Call synchronously at the cancellation fence, before awaiting provider Stop. */
  settle(outcome: 'completed' | 'failed' | 'cancelled'): void;
}

const routeFields = [
  'provider',
  'model',
  'endpoint',
  'adapterRevision',
  'configurationRevision',
] as const;

function approvedPart(value: unknown): MastraPublicReasoningPart | undefined {
  try {
    if (typeof value !== 'object' || value === null) return;
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return;
    const props = Object.getOwnPropertyDescriptors(value);
    const read = (key: string): unknown => {
      const p = Object.hasOwn(props, key) ? props[key] : undefined;
      return p?.enumerable && Object.hasOwn(p, 'value') ? p.value : undefined;
    };
    const keys = Reflect.ownKeys(props);
    const phase = read('phase');
    const nativeId = read('nativeId');
    if (!isValidAgentStreamId(nativeId)) return;
    if (phase === 'start' && keys.length === 3) {
      const displayKind = read('displayKind');
      return isAgentReasoningDisplayKind(displayKind)
        ? { phase, nativeId, displayKind }
        : undefined;
    }
    if (phase === 'delta' && keys.length === 3) {
      const text = read('text');
      return isAgentReasoningDelta(text) ? { phase, nativeId, text } : undefined;
    }
    if (phase === 'end' && keys.length === 2) return { phase, nativeId };
  } catch {
    // A hostile/ambiguous chunk is unavailable, not a logging opportunity.
  }
}

export function createMastraTransientReasoningProjection(options: {
  readonly scope: AgentReasoningScope;
  readonly admittedRoute: MastraReasoningRoute;
  readonly policies: readonly MastraReasoningDisplayPolicy[];
  readonly onLiveEvent: (event: AgentReasoningEvent) => void;
}): MastraTransientReasoningProjection | undefined {
  const { admittedRoute, policies, onLiveEvent } = options;
  if (
    !routeFields.every(
      (key) => typeof admittedRoute[key] === 'string' && admittedRoute[key].length > 0,
    )
  )
    return;
  const exact = policies.filter((policy) =>
    routeFields.every((key) => policy.route[key] === admittedRoute[key]),
  );
  const policy = exact[0];
  if (
    exact.length !== 1 ||
    !policy ||
    !isValidAgentStreamId(policy.displayEvidenceId) ||
    policy.allowedDisplayKinds.length === 0 ||
    !policy.allowedDisplayKinds.every(isAgentReasoningDisplayKind)
  )
    return;

  const { streamId, actorId, workspaceId, threadId, turnId } = options.scope;
  const scope = { streamId, actorId, workspaceId, threadId, turnId };
  if (!Object.values(scope).every(isValidAgentStreamId)) return;
  const allowed = new Set(policy.allowedDisplayKinds);
  const decode = policy.decode;
  const seen = new Set<string>();
  const open = new Map<string, { id: string }>();
  let seq = 0;
  let closed = false;
  let sinkFailed = false;

  function emit(payload: AgentReasoningPayload): void {
    if (sinkFailed) return;
    const parsed = parseAgentReasoningEvent({
      ...scope,
      ...payload,
      schema: AGENT_REASONING_SCHEMA,
      seq: seq + 1,
    });
    if (!parsed.ok) return;
    seq++;
    try {
      onLiveEvent(parsed.event);
    } catch {
      // Publication is optional and cannot fail or leak into the main agent turn.
      closed = true;
      sinkFailed = true;
      open.clear();
      seen.clear();
    }
  }

  function end(nativeId: string, id: string, outcome: AgentReasoningOutcome) {
    open.delete(nativeId);
    emit({ kind: 'reasoning.ended', segmentId: id, outcome });
  }

  function acceptNativeChunk(chunk: unknown): void {
    if (closed) return;
    let part: MastraPublicReasoningPart | undefined;
    try {
      part = approvedPart(decode(chunk));
    } catch {
      return;
    }
    if (!part || closed) return;
    if (part.phase === 'start') {
      if (seen.has(part.nativeId) || seen.size >= MAX_SEGMENTS || !allowed.has(part.displayKind))
        return;
      seen.add(part.nativeId);
      const id = `segment-${seen.size}`;
      open.set(part.nativeId, { id });
      emit({ kind: 'reasoning.started', segmentId: id, displayKind: part.displayKind });
      return;
    }
    const segment = open.get(part.nativeId);
    if (!segment) return;
    if (part.phase === 'end') {
      end(part.nativeId, segment.id, 'completed');
      return;
    }
    // This layer holds segment identities, not text. Bound each frame at validation
    // and in-flight data at the hub's per-reader queue rather than truncate a run.
    emit({ kind: 'reasoning.delta', segmentId: segment.id, delta: part.text });
  }

  function settle(outcome: 'completed' | 'failed' | 'cancelled'): void {
    if (closed) return;
    closed = true;
    const terminal = outcome === 'cancelled' ? 'cancelled' : 'interrupted';
    // An open segment without a provider end is interrupted even if the turn completed.
    const pending = [...open.values()];
    open.clear();
    seen.clear();
    for (const segment of pending)
      emit({ kind: 'reasoning.ended', segmentId: segment.id, outcome: terminal });
  }

  return { acceptNativeChunk, settle };
}
