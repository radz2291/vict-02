import { describe, expect, it, vi } from 'vitest';
import {
  AGENT_REASONING_SCHEMA,
  type AgentReasoningEvent,
  type AgentReasoningPayload,
} from '@victframework/contracts';
import { AgentReasoningLiveHub } from '../src/agent-reasoning-hub.js';

const scope = {
  streamId: 'r-1',
  actorId: 'owner',
  workspaceId: 'work-1',
  threadId: 'thread-1',
  turnId: 'turn-1',
};
const START = { kind: 'reasoning.started', segmentId: 'part-1', displayKind: 'summary' } as const;
const DELTA = { kind: 'reasoning.delta', segmentId: 'part-1', delta: 'Cannot replay me.' } as const;
const END = { kind: 'reasoning.ended', segmentId: 'part-1', outcome: 'completed' } as const;

const frame = (seq: number, payload: AgentReasoningPayload) => ({
  ...scope,
  schema: AGENT_REASONING_SCHEMA,
  seq,
  ...payload,
});

async function collect(events: AsyncIterable<AgentReasoningEvent>): Promise<AgentReasoningEvent[]> {
  const out: AgentReasoningEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}

function setup() {
  const hub = new AgentReasoningLiveHub<typeof scope>({
    authorize: (principal, admitted) =>
      Object.entries(admitted).every(
        ([key, value]) => principal[key as keyof typeof scope] === value,
      ),
  });
  const producer = hub.register(scope)!;
  return { hub, producer };
}

describe('transient reasoning runtime hub', () => {
  it('checks authoritative scope on each subscription and rejects malformed or cross-scope publications', async () => {
    const { hub, producer } = setup();
    expect(hub.register(scope)).toBeUndefined();
    expect(await hub.subscribe(scope, 'missing')).toBeUndefined();
    for (const field of ['actorId', 'workspaceId', 'threadId', 'turnId'] as const) {
      expect(await hub.subscribe({ ...scope, [field]: 'other' }, scope.streamId)).toBeUndefined();
    }
    const reader = (await hub.subscribe(scope, scope.streamId))!;
    expect(reader.continuity).toBe('live');
    expect(producer.publish({ ...frame(1, START), actorId: 'other' })).toBe(false);
    expect(producer.publish(frame(1, DELTA))).toBe(false);
    expect(producer.publish(frame(2, START))).toBe(false);
    expect(producer.publish(frame(1, START))).toBe(true);
    expect(producer.publish({ ...frame(2, DELTA), opaque: 'private' })).toBe(false);
    expect(producer.publish(frame(2, DELTA))).toBe(true);
    expect(producer.publish(frame(3, END))).toBe(true);
    expect(producer.publish(frame(4, START))).toBe(false);
    producer.finish('completed');
    const received = await collect(reader.events);
    expect(received).toEqual([frame(1, START), frame(2, DELTA), frame(3, END)]);
    expect(await hub.subscribe(scope, scope.streamId)).toBeUndefined();
  });

  it('never replays bytes or orphan lifecycle, and late subscribers can read a new segment', async () => {
    const { hub, producer } = setup();
    const first = (await hub.subscribe(scope, scope.streamId))!;
    producer.publish(frame(1, START));
    producer.publish(frame(2, DELTA));
    first.close();
    const second = (await hub.subscribe(scope, scope.streamId))!;
    expect(second.continuity).toBe('transient-not-replayed');
    producer.publish(frame(3, DELTA)); // Original segment is unknown to the new reader.
    producer.publish(frame(4, END));
    const extension = { ...START, segmentId: 'part-2' };
    producer.publish(frame(5, extension));
    producer.finish('completed');
    expect(await collect(second.events)).toEqual([
      frame(5, extension),
      frame(6, { ...END, segmentId: 'part-2', outcome: 'interrupted' }),
    ]);
    expect(await collect(first.events)).toEqual([]);
  });

  it('drops queued deltas on Stop, closes exactly once, and fences subsequent publication', async () => {
    const { hub, producer } = setup();
    const reader = (await hub.subscribe(scope, scope.streamId))!;
    producer.publish(frame(1, START));
    producer.publish(frame(2, DELTA));
    producer.finish('cancelled');
    producer.finish('completed');
    expect(producer.publish(frame(3, { ...DELTA, delta: 'Late private bytes.' }))).toBe(false);
    expect(await collect(reader.events)).toEqual([
      frame(1, START),
      frame(3, { ...END, outcome: 'cancelled' }),
    ]);
  });

  it('drops queued deltas when the trusted producer sends a cancellation end first', async () => {
    const { hub, producer } = setup();
    const reader = (await hub.subscribe(scope, scope.streamId))!;
    producer.publish(frame(1, START));
    producer.publish(frame(2, DELTA));
    producer.publish(frame(3, { ...END, outcome: 'cancelled' }));
    producer.finish('cancelled');
    expect(await collect(reader.events)).toEqual([
      frame(1, START),
      frame(3, { ...END, outcome: 'cancelled' }),
    ]);
  });

  it('rejects a resolved in-flight delta at the last-mile write check after Stop', async () => {
    const { hub, producer } = setup();
    const reader = (await hub.subscribe(scope, scope.streamId))!;
    producer.publish(frame(1, START));
    const start = await reader.events.next();
    expect(start.done).toBe(false);
    expect(reader.mayWrite(start.value)).toBe(true);

    const pendingWrite = reader.events.next();
    producer.publish(frame(2, DELTA)); // Resolves pending next(), but consumer has not resumed.
    producer.publish(frame(3, { ...END, outcome: 'cancelled' }));
    const pulled = await pendingWrite;
    expect(pulled.value).toEqual(frame(2, DELTA));
    expect(reader.mayWrite(pulled.value)).toBe(false);

    producer.finish('cancelled');
    const terminal = await reader.events.next();
    expect(terminal.value).toEqual(frame(3, { ...END, outcome: 'cancelled' }));
    expect(reader.mayWrite(terminal.value)).toBe(true);
    reader.close();
    expect(reader.mayWrite(terminal.value)).toBe(false);
  });

  it('charges retiring reader queues to global capacity until drained or expired', async () => {
    vi.useFakeTimers();
    try {
      const hub = new AgentReasoningLiveHub<string>({
        authorize: (actor) => actor === scope.actorId,
      });
      const readers = [];
      for (let i = 0; i < 256; i++) {
        const pinned = { ...scope, streamId: `retiring-${i}` };
        const producer = hub.register(pinned)!;
        readers.push((await hub.subscribe(scope.actorId, pinned.streamId))!);
        producer.publish({ ...frame(1, START), ...pinned });
        producer.publish({ ...frame(2, DELTA), ...pinned });
        producer.finish('completed');
      }
      expect(await hub.subscribe(scope.actorId, 'retiring-0')).toBeUndefined();
      expect(hub.register(scope)).toBeUndefined();
      await collect(readers[0]!.events);
      const admitted = hub.register(scope)!;
      expect(admitted).toBeDefined();
      expect(hub.register({ ...scope, streamId: 'capacity-test' })).toBeUndefined();
      vi.advanceTimersByTime(10_001);
      expect(await readers[1]!.events.next()).toEqual({ done: true, value: undefined });
      const released = hub.register({ ...scope, streamId: 'capacity-test' })!;
      expect(released).toBeDefined();
      admitted.finish('completed');
      released.finish('completed');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not attach after a raced finish, id replacement, or client abort during authorization', async () => {
    let allow!: (allowed: boolean) => void;
    const hub = new AgentReasoningLiveHub<string>({
      authorize: () =>
        new Promise((resolve) => {
          allow = resolve;
        }),
    });
    const producer = hub.register(scope)!;
    const first = hub.subscribe('owner', scope.streamId);
    producer.finish('interrupted');
    const next = hub.register({ ...scope, turnId: 'replacement' })!;
    allow(true);
    expect(await first).toBeUndefined();
    const controller = new AbortController();
    const second = hub.subscribe('owner', scope.streamId, controller.signal);
    controller.abort();
    allow(true);
    expect(await second).toBeUndefined();
    next.finish('interrupted');
  });

  it('isolates backpressure, abort frees pending readers, and terminated queues expire', async () => {
    vi.useFakeTimers();
    try {
      const { hub, producer } = setup();
      const slow = (await hub.subscribe(scope, scope.streamId))!;
      const fast = (await hub.subscribe(scope, scope.streamId))!;
      const disconnect = new AbortController();
      const cancelled = (await hub.subscribe(scope, scope.streamId, disconnect.signal))!;
      const wait = cancelled.events.next();
      disconnect.abort();
      expect(await wait).toEqual({ done: true, value: undefined });
      const waitStart = fast.events.next();
      producer.publish(frame(1, START));
      expect((await waitStart).value).toEqual(frame(1, START));
      for (let seq = 2; seq <= 20; seq++) {
        const next = fast.events.next();
        producer.publish(frame(seq, DELTA));
        expect((await next).value).toEqual(frame(seq, DELTA));
      }
      expect(await slow.events.next()).toEqual({ done: true, value: undefined });
      const late = (await hub.subscribe(scope, scope.streamId))!;
      producer.publish(frame(21, { ...START, segmentId: 'queued-part' }));
      producer.finish('interrupted');
      vi.advanceTimersByTime(10_001);
      expect(await late.events.next()).toEqual({ done: true, value: undefined });
      expect(await fast.events.next()).toEqual({ done: true, value: undefined });
    } finally {
      vi.useRealTimers();
    }
  });
});
