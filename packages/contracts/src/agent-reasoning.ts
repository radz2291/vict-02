/**
 * Neutral, opt-in display projection. This is a separate transient stream, not
 * another kind in the frozen, replayable `vict.agent-stream@1` vocabulary.
 * Only approved public provider text enters this surface; normal transport
 * authorization and route eligibility must be established before publishing.
 */
import { isValidAgentStreamId } from './agent-stream.js';

export const AGENT_REASONING_SCHEMA = 'vict.agent-reasoning@1';
export const AGENT_REASONING_MAX_DELTA = 4_096;
export const AGENT_REASONING_DISPLAY_KINDS = ['reasoning', 'summary'] as const;
export const AGENT_REASONING_OUTCOMES = ['completed', 'cancelled', 'interrupted'] as const;

export type AgentReasoningDisplayKind = (typeof AGENT_REASONING_DISPLAY_KINDS)[number];
export type AgentReasoningOutcome = (typeof AGENT_REASONING_OUTCOMES)[number];

export interface AgentReasoningScope {
  /** Identity of this transient companion stream; not a v1 stream cursor. */
  readonly streamId: string;
  readonly actorId: string;
  readonly workspaceId: string;
  readonly threadId: string;
  readonly turnId: string;
}

export type AgentReasoningPayload =
  | {
      readonly kind: 'reasoning.started';
      readonly segmentId: string;
      readonly displayKind: AgentReasoningDisplayKind;
    }
  | {
      readonly kind: 'reasoning.delta';
      readonly segmentId: string;
      readonly delta: string;
    }
  | {
      readonly kind: 'reasoning.ended';
      readonly segmentId: string;
      readonly outcome: AgentReasoningOutcome;
    }
  | {
      readonly kind: 'reasoning.unavailable';
      /** Reconnect never replays previously sent text. */
      readonly reason: 'transient-not-replayed';
    };

export type AgentReasoningEvent = AgentReasoningScope &
  AgentReasoningPayload & {
    readonly schema: typeof AGENT_REASONING_SCHEMA;
    /** Positive sequence, independent of v1. The first observed live seq can exceed 1. */
    readonly seq: number;
  };

const SCOPE_KEYS = ['streamId', 'actorId', 'workspaceId', 'threadId', 'turnId'] as const;
const BASE_KEYS = ['schema', 'seq', 'kind', ...SCOPE_KEYS];
const KIND_KEYS = {
  'reasoning.started': ['segmentId', 'displayKind'],
  'reasoning.delta': ['segmentId', 'delta'],
  'reasoning.ended': ['segmentId', 'outcome'],
  'reasoning.unavailable': ['reason'],
} as const;

export type AgentReasoningParseResult =
  | { readonly ok: true; readonly event: AgentReasoningEvent }
  | { readonly ok: false; readonly code: 'VICT_REASONING_INVALID_FRAME' };

const invalid = Object.freeze({ ok: false, code: 'VICT_REASONING_INVALID_FRAME' } as const);

export function isAgentReasoningDisplayKind(value: unknown): value is AgentReasoningDisplayKind {
  return value === 'reasoning' || value === 'summary';
}

export function isAgentReasoningDelta(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > AGENT_REASONING_MAX_DELTA)
    return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code === 127 || (code < 32 && code !== 9 && code !== 10 && code !== 13)) return false;
  }
  return true;
}

/**
 * Closed, schema-neutral parsing. Returns a plain frozen copy, never echoes
 * rejected values or unknown keys, and does not evaluate input accessors.
 * Actor/turn authorization and multi-frame lifecycle are caller obligations.
 */
export function parseAgentReasoningEvent(input: unknown): AgentReasoningParseResult {
  try {
    if (typeof input !== 'object' || input === null) return invalid;
    const prototype = Object.getPrototypeOf(input);
    if (prototype !== Object.prototype && prototype !== null) return invalid;

    const descriptors = Object.getOwnPropertyDescriptors(input);
    const kind = descriptors.kind?.value;
    if (typeof kind !== 'string' || !Object.hasOwn(KIND_KEYS, kind)) return invalid;
    const keys = [...BASE_KEYS, ...KIND_KEYS[kind as keyof typeof KIND_KEYS]];
    const ownKeys = Reflect.ownKeys(descriptors);
    if (ownKeys.length !== keys.length) return invalid;
    const payload: Record<string, unknown> = Object.create(null);
    for (const key of keys) {
      if (!Object.hasOwn(descriptors, key)) return invalid;
      const descriptor = descriptors[key];
      if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) return invalid;
      payload[key] = descriptor.value;
    }
    if (
      payload.schema !== AGENT_REASONING_SCHEMA ||
      typeof payload.seq !== 'number' ||
      !Number.isSafeInteger(payload.seq) ||
      payload.seq < 1 ||
      !SCOPE_KEYS.every((key) => isValidAgentStreamId(payload[key]))
    )
      return invalid;

    if (kind !== 'reasoning.unavailable' && !isValidAgentStreamId(payload.segmentId))
      return invalid;
    if (kind === 'reasoning.started' && !isAgentReasoningDisplayKind(payload.displayKind))
      return invalid;
    if (kind === 'reasoning.delta' && !isAgentReasoningDelta(payload.delta)) return invalid;
    if (
      kind === 'reasoning.ended' &&
      payload.outcome !== 'completed' &&
      payload.outcome !== 'cancelled' &&
      payload.outcome !== 'interrupted'
    )
      return invalid;
    if (kind === 'reasoning.unavailable' && payload.reason !== 'transient-not-replayed')
      return invalid;
    return { ok: true, event: Object.freeze(payload) as unknown as AgentReasoningEvent };
  } catch {
    return invalid;
  }
}
