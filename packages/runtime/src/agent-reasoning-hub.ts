/**
 * In-process transport for the negotiated, live-only reasoning companion.
 * No database/store dependency, no replay API, and no access to v1 sequencing.
 *
 * The authenticated host owns registration and authorization. A client may
 * supply only a lookup id; ownership is checked against the registered scope.
 * The caller must wire the abort signal/iterator return to client disconnect.
 */
import {
  AGENT_REASONING_SCHEMA,
  isValidAgentStreamId,
  parseAgentReasoningEvent,
  type AgentReasoningEvent,
  type AgentReasoningScope,
} from '@victframework/contracts';

const MAX_STREAMS = 256;
const MAX_SUBSCRIBERS = 8;
const MAX_SEGMENTS = 32;
const MAX_QUEUED_FRAMES = 16;
const MAX_QUEUED_DELTA_UNITS = 16_384;
const DRAIN_TIMEOUT_MS = 10_000;
const SCOPE_KEYS = ['actorId', 'workspaceId', 'threadId', 'turnId', 'streamId'] as const;
const DONE = Object.freeze({ done: true, value: undefined } as const);

export interface AgentReasoningLiveSubscription {
  /**
   * Content-free connection notice, not a sequence/cursor. After the run
   * produced anything, this new reader starts with no old text.
   */
  readonly continuity: 'live' | 'transient-not-replayed';
  readonly events: AsyncIterableIterator<AgentReasoningEvent>;
  /**
   * Recheck immediately before each synchronous transport write, with no await
   * between this check and the write. Stop may have settled while next() was
   * already resolved. Keep at most one pulled frame at the transport boundary;
   * do not queue these frames elsewhere or retry a rejected frame.
   */
  mayWrite(event: AgentReasoningEvent): boolean;
  close(): void;
}

export interface AgentReasoningLivePublisher {
  publish(input: unknown): boolean;
  /** On Stop, synchronously cancel before awaiting a provider operation. */
  finish(outcome: 'completed' | 'interrupted' | 'cancelled'): void;
}

interface Subscriber {
  push(event: AgentReasoningEvent): void;
  discardDeltas(segmentId?: string): void;
  finish(): void;
}

interface Stream {
  scope: AgentReasoningScope;
  seq: number;
  closing: boolean;
  seen: Set<string>;
  open: Set<string>;
  subscribers: Set<Subscriber>;
}

function createSubscriber(
  continuity: AgentReasoningLiveSubscription['continuity'],
  remove: () => void,
  signal?: AbortSignal,
): AgentReasoningLiveSubscription & Subscriber {
  const seen = new Set<string>();
  const cancelledSegments = new Set<string>();
  let cancelled = false;
  let revoked = false;
  let queue: AgentReasoningEvent[] = [];
  let units = 0;
  let pending: ((next: IteratorResult<AgentReasoningEvent>) => void) | undefined;
  let done = false;
  let draining = false;
  let drain: ReturnType<typeof setTimeout> | undefined;

  function clear(): void {
    if (done) return;
    done = true;
    if (drain !== undefined) clearTimeout(drain);
    signal?.removeEventListener('abort', close);
    queue = [];
    units = 0;
    seen.clear();
    remove();
    pending?.(DONE);
    pending = undefined;
  }

  function close(): void {
    revoked = true;
    clear();
  }

  function mayWrite(event: AgentReasoningEvent): boolean {
    return (
      !revoked &&
      !signal?.aborted &&
      (event.kind !== 'reasoning.delta' || (!cancelled && !cancelledSegments.has(event.segmentId)))
    );
  }

  function discardDeltas(segmentId?: string): void {
    if (segmentId === undefined) cancelled = true;
    else cancelledSegments.add(segmentId);
    queue = queue.filter((event) => {
      if (
        event.kind !== 'reasoning.delta' ||
        (segmentId !== undefined && event.segmentId !== segmentId)
      )
        return true;
      units -= event.delta.length;
      return false;
    });
  }

  function push(event: AgentReasoningEvent): void {
    if (done || draining || event.kind === 'reasoning.unavailable') return;
    if (event.kind === 'reasoning.started') seen.add(event.segmentId);
    else if (!seen.has(event.segmentId)) return; // Late subscription: no orphan delta or end.
    if (event.kind === 'reasoning.ended') {
      seen.delete(event.segmentId);
      if (event.outcome === 'cancelled') discardDeltas(event.segmentId);
    }
    if (pending) {
      const deliver = pending;
      pending = undefined;
      deliver({ done: false, value: event });
      return;
    }
    const size = event.kind === 'reasoning.delta' ? event.delta.length : 0;
    if (queue.length >= MAX_QUEUED_FRAMES || units + size > MAX_QUEUED_DELTA_UNITS) {
      close(); // Drop the slow reader only, not the run or another reader.
      return;
    }
    queue.push(event);
    units += size;
  }

  function finish(): void {
    if (done || draining) return;
    draining = true;
    if (!queue.length) clear();
    else {
      drain = setTimeout(close, DRAIN_TIMEOUT_MS);
      drain.unref?.();
    }
  }

  const events: AsyncIterableIterator<AgentReasoningEvent> = {
    [Symbol.asyncIterator](): AsyncIterableIterator<AgentReasoningEvent> {
      return this;
    },
    async next(): Promise<IteratorResult<AgentReasoningEvent>> {
      const event = queue.shift();
      if (event) {
        if (event.kind === 'reasoning.delta') units -= event.delta.length;
        if (!queue.length && draining) clear();
        return { done: false, value: event };
      }
      if (done || draining) return DONE;
      if (pending) {
        close(); // One outstanding pull; do not allocate unbounded waiters.
        return DONE;
      }
      return new Promise((resolve) => {
        pending = resolve;
      });
    },
    async return(): Promise<IteratorResult<AgentReasoningEvent>> {
      close();
      return DONE;
    },
  };

  signal?.addEventListener('abort', close, { once: true });
  return { continuity, events, mayWrite, close, push, discardDeltas, finish };
}

export class AgentReasoningLiveHub<Principal> {
  readonly #streams = new Map<string, Stream>();
  // A settled stream has no subscription/replay route, but its readers may
  // still own queued frames and expiry timers. Charge that drain to the same
  // global capacity until the last reader releases its queue.
  readonly #retiring = new Set<Stream>();
  readonly #authorize: (
    principal: Principal,
    scope: AgentReasoningScope,
  ) => boolean | Promise<boolean>;

  constructor(options: {
    authorize: (principal: Principal, scope: AgentReasoningScope) => boolean | Promise<boolean>;
  }) {
    this.#authorize = options.authorize;
  }

  /** Server-only registration with the already-admitted exact scope. */
  register(input: AgentReasoningScope): AgentReasoningLivePublisher | undefined {
    const { streamId, actorId, workspaceId, threadId, turnId } = input;
    const scope = Object.freeze({ streamId, actorId, workspaceId, threadId, turnId });
    if (
      !SCOPE_KEYS.every((key) => isValidAgentStreamId(scope[key])) ||
      this.#streams.has(streamId) ||
      this.#streams.size + this.#retiring.size >= MAX_STREAMS
    )
      return;
    const stream: Stream = {
      scope,
      seq: 0,
      closing: false,
      seen: new Set(),
      open: new Set(),
      subscribers: new Set(),
    };
    this.#streams.set(streamId, stream);

    function deliver(event: AgentReasoningEvent): void {
      for (const reader of stream.subscribers) reader.push(event);
    }

    return {
      publish: (input) => {
        if (stream.closing) return false;
        const result = parseAgentReasoningEvent(input);
        if (!result.ok) return false;
        const event = result.event;
        if (
          event.kind === 'reasoning.unavailable' ||
          event.seq !== stream.seq + 1 ||
          !SCOPE_KEYS.every((key) => event[key] === scope[key])
        )
          return false;
        if (event.kind === 'reasoning.started') {
          if (stream.seen.has(event.segmentId) || stream.seen.size >= MAX_SEGMENTS) return false;
          stream.seen.add(event.segmentId);
          stream.open.add(event.segmentId);
        } else if (!stream.open.has(event.segmentId)) return false;
        else if (event.kind === 'reasoning.ended') stream.open.delete(event.segmentId);
        stream.seq = event.seq;
        deliver(event);
        return true;
      },
      finish: (outcome) => {
        if (stream.closing) return;
        stream.closing = true;
        this.#streams.delete(streamId);
        if (stream.subscribers.size) this.#retiring.add(stream);
        if (outcome === 'cancelled') {
          for (const reader of stream.subscribers) reader.discardDeltas();
        }
        for (const segmentId of stream.open) {
          deliver(
            Object.freeze({
              ...scope,
              schema: AGENT_REASONING_SCHEMA,
              seq: ++stream.seq,
              kind: 'reasoning.ended',
              segmentId,
              outcome: outcome === 'cancelled' ? 'cancelled' : 'interrupted',
            }),
          );
        }
        stream.open.clear();
        stream.seen.clear();
        for (const reader of stream.subscribers) reader.finish();
      },
    };
  }

  /**
   * Each connection is separately authorized; caller cannot forge registration
   * fields or request a cursor. Absent, ended and denied all return undefined.
   */
  async subscribe(
    principal: Principal,
    streamId: string,
    signal?: AbortSignal,
  ): Promise<AgentReasoningLiveSubscription | undefined> {
    if (!isValidAgentStreamId(streamId) || signal?.aborted) return;
    const stream = this.#streams.get(streamId);
    if (!stream) return;
    try {
      if ((await this.#authorize(principal, stream.scope)) !== true) return;
    } catch {
      return; // Fail closed without adding provider or authorization details.
    }
    // A previous stream with this id might have settled during authorization.
    if (
      stream.closing ||
      this.#streams.get(streamId) !== stream ||
      signal?.aborted ||
      stream.subscribers.size >= MAX_SUBSCRIBERS
    )
      return;
    const reader = createSubscriber(
      stream.seq === 0 ? 'live' : 'transient-not-replayed',
      () => {
        stream.subscribers.delete(reader);
        if (stream.closing && stream.subscribers.size === 0) this.#retiring.delete(stream);
      },
      signal,
    );
    stream.subscribers.add(reader);
    return {
      continuity: reader.continuity,
      events: reader.events,
      mayWrite: reader.mayWrite,
      close: reader.close,
    };
  }
}
