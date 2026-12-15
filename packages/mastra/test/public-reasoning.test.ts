import { describe, expect, it, vi } from 'vitest';
import { type AgentReasoningEvent } from '@victframework/contracts';
import { AgentReasoningLiveHub } from '@victframework/runtime';
import {
  createMastraTransientReasoningProjection,
  type MastraPublicReasoningPart,
  type MastraReasoningDisplayPolicy,
} from '../src/public-reasoning.js';

const route = {
  provider: 'fixture-provider',
  model: 'fixture-m6',
  endpoint: 'fixture-responses',
  adapterRevision: 'adapter-1',
  configurationRevision: 'explicit-display-enabled-1',
};
const scope = {
  streamId: 'companion-1',
  actorId: 'owner',
  workspaceId: 'ws-1',
  turnId: 'turn-1',
  threadId: 'thread-1',
};
const START = { phase: 'start', nativeId: 'provider-part', displayKind: 'summary' } as const;
const DELTA = { phase: 'delta', nativeId: 'provider-part', text: 'Approved text.' } as const;
const END = { phase: 'end', nativeId: 'provider-part' } as const;
const privateCanary = 'opaque-private-reasoning';

function fixture(forward?: (event: AgentReasoningEvent) => void) {
  const events: AgentReasoningEvent[] = [];
  // A synthetic trusted decoder maps provenance by identity. Unknown Mastra
  // chunks, client booleans, and opaque metadata are not self-authenticating.
  const approved = new WeakMap<object, MastraPublicReasoningPart>();
  const decode = vi.fn((chunk: unknown) =>
    typeof chunk === 'object' && chunk !== null ? approved.get(chunk) : undefined,
  );
  const policy: MastraReasoningDisplayPolicy = {
    route,
    decode,
    allowedDisplayKinds: ['summary', 'reasoning'],
    displayEvidenceId: 'fixture-only',
  };
  const options = {
    scope,
    admittedRoute: route,
    policies: [policy],
    onLiveEvent: (event: AgentReasoningEvent) => {
      events.push(event);
      forward?.(event);
    },
  };
  const projector = createMastraTransientReasoningProjection(options)!;
  const publish = (part: MastraPublicReasoningPart) => {
    const native = { type: 'synthetic-provenance', signature: privateCanary };
    approved.set(native, part);
    projector.acceptNativeChunk(native);
  };
  return { ...options, projector, policy, publish, events, decode };
}

describe('Mastra transient public reasoning projection boundary (synthetic)', () => {
  it('feeds separate authorized delivery with incremental text and synchronous Stop', async () => {
    const hub = new AgentReasoningLiveHub<string>({
      authorize: (actor, admitted) => actor === admitted.actorId && admitted.workspaceId === 'ws-1',
    });
    const producer = hub.register(scope)!;
    const receiver = (await hub.subscribe('owner', scope.streamId))!;
    const f = fixture((event) => {
      if (!producer.publish(event)) throw new Error('invalid live publication');
    });
    f.publish(START);
    expect((await receiver.events.next()).value).toMatchObject({ kind: 'reasoning.started' });
    f.publish(DELTA);
    expect((await receiver.events.next()).value).toMatchObject({ seq: 2, delta: 'Approved text.' });
    f.publish({ ...DELTA, text: 'Second delta.' });
    expect((await receiver.events.next()).value).toMatchObject({ seq: 3, delta: 'Second delta.' });
    const reconnect = (await hub.subscribe('owner', scope.streamId))!;
    expect(reconnect.continuity).toBe('transient-not-replayed');
    f.projector.settle('cancelled');
    producer.finish('cancelled');
    f.publish({ ...DELTA, text: privateCanary });
    expect((await receiver.events.next()).value).toMatchObject({ seq: 4, outcome: 'cancelled' });
    expect(await receiver.events.next()).toMatchObject({ done: true });
    expect(await reconnect.events.next()).toMatchObject({ done: true });
    expect(JSON.stringify(f.events)).not.toContain(privateCanary);
  });

  it('is fail-closed for absent, changed and ambiguous exact policies', () => {
    const f = fixture();
    expect(createMastraTransientReasoningProjection({ ...f, policies: [] })).toBeUndefined();
    expect(
      createMastraTransientReasoningProjection({ ...f, policies: [f.policy, f.policy] }),
    ).toBeUndefined();
    expect(
      createMastraTransientReasoningProjection({
        ...f,
        policies: [{ ...f.policy, displayEvidenceId: '' }],
      }),
    ).toBeUndefined();
    expect(
      createMastraTransientReasoningProjection({ ...f, scope: { ...scope, workspaceId: '' } }),
    ).toBeUndefined();
    for (const key of Object.keys(route)) {
      expect(
        createMastraTransientReasoningProjection({
          ...f,
          admittedRoute: { ...route, [key]: 'mismatch' },
        }),
      ).toBeUndefined();
    }
    expect(f.decode).not.toHaveBeenCalled();
  });

  it('projects only approved parts, with fresh segment IDs and independent gapless sequence', () => {
    const f = fixture();
    f.projector.acceptNativeChunk({ type: 'reasoning-delta', text: privateCanary, public: true });
    f.publish(DELTA);
    f.publish(START);
    f.publish(START);
    f.publish(DELTA);
    f.publish({ ...DELTA, text: 'Continued.' });
    f.projector.acceptNativeChunk({
      phase: 'delta',
      nativeId: START.nativeId,
      text: privateCanary,
    });
    f.publish(END);
    f.publish(END);
    f.publish(DELTA);
    f.publish(START);
    f.publish({ phase: 'start', nativeId: 'other-part', displayKind: 'reasoning' });
    f.projector.settle('completed');
    expect(f.events).toEqual([
      {
        ...scope,
        schema: 'vict.agent-reasoning@1',
        seq: 1,
        kind: 'reasoning.started',
        segmentId: 'segment-1',
        displayKind: 'summary',
      },
      {
        ...scope,
        schema: 'vict.agent-reasoning@1',
        seq: 2,
        kind: 'reasoning.delta',
        segmentId: 'segment-1',
        delta: 'Approved text.',
      },
      {
        ...scope,
        schema: 'vict.agent-reasoning@1',
        seq: 3,
        kind: 'reasoning.delta',
        segmentId: 'segment-1',
        delta: 'Continued.',
      },
      {
        ...scope,
        schema: 'vict.agent-reasoning@1',
        seq: 4,
        kind: 'reasoning.ended',
        segmentId: 'segment-1',
        outcome: 'completed',
      },
      {
        ...scope,
        schema: 'vict.agent-reasoning@1',
        seq: 5,
        kind: 'reasoning.started',
        segmentId: 'segment-2',
        displayKind: 'reasoning',
      },
      {
        ...scope,
        schema: 'vict.agent-reasoning@1',
        seq: 6,
        kind: 'reasoning.ended',
        segmentId: 'segment-2',
        outcome: 'interrupted',
      },
    ]);
    expect(JSON.stringify(f.events)).not.toMatch(/opaque-private|provider-part|signature/);
  });

  it('never calls the decoder after cancellation, fences late events and does not replay any text', () => {
    const f = fixture();
    f.publish(START);
    f.publish(DELTA);
    f.projector.settle('cancelled');
    const calls = f.decode.mock.calls.length;
    f.publish(END);
    f.publish(DELTA);
    f.projector.settle('completed');
    expect(f.decode.mock.calls).toHaveLength(calls);
    expect(f.events.map((e) => e.kind)).toEqual([
      'reasoning.started',
      'reasoning.delta',
      'reasoning.ended',
    ]);
    expect(f.events.at(-1)).toMatchObject({ outcome: 'cancelled' });
    expect(Object.keys(f.projector).sort()).toEqual(['acceptNativeChunk', 'settle']);
  });

  it('preserves long approved segments while bounding frames, identities and mixed decoded fields', () => {
    const f = fixture();
    f.publish(START);
    f.publish({
      ...DELTA,
      providerOptions: { signature: privateCanary },
    } as MastraPublicReasoningPart);
    f.publish({ ...DELTA, text: 'x'.repeat(4_097) });
    for (let i = 0; i < 5; i++) f.publish({ ...DELTA, text: 'x'.repeat(4_096) });
    f.publish(END);
    expect(f.events.map((e) => e.kind)).toEqual([
      'reasoning.started',
      ...Array(5).fill('reasoning.delta'),
      'reasoning.ended',
    ]);
    expect(f.events.at(-1)).toMatchObject({ outcome: 'completed' });
    for (let i = 0; i < 50; i++) f.publish({ ...START, nativeId: `native-${i}` });
    f.projector.settle('failed');
    expect(f.events.filter((e) => e.kind === 'reasoning.started')).toHaveLength(32);
    expect(f.events.filter((e) => e.kind === 'reasoning.ended')).toHaveLength(32);
    expect(JSON.stringify(f.events)).not.toContain(privateCanary);
  });

  it('restricts permitted classes without widening or weakening unknown routes', () => {
    const f = fixture();
    const projection = createMastraTransientReasoningProjection({
      ...f,
      policies: [
        {
          ...f.policy,
          allowedDisplayKinds: ['summary'],
          decode: () => ({ ...START, displayKind: 'reasoning' }),
        },
      ],
    })!;
    projection.acceptNativeChunk({});
    projection.settle('completed');
    expect(f.events).toHaveLength(0);
  });

  it('does not throw or emit provider errors when a decoder or sink fails', () => {
    const f = fixture();
    const sink = vi.fn(() => {
      throw new Error(privateCanary);
    });
    const projection = createMastraTransientReasoningProjection({
      ...f,
      onLiveEvent: sink,
      policies: [
        {
          ...f.policy,
          decode: (chunk) => {
            if (chunk === 'drop') throw new Error(privateCanary);
            return START;
          },
        },
      ],
    })!;
    expect(() => projection.acceptNativeChunk('drop')).not.toThrow();
    expect(() => projection.acceptNativeChunk('valid')).not.toThrow();
    projection.acceptNativeChunk('ignored');
    projection.settle('failed');
    expect(sink).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(sink.mock.calls)).not.toContain(privateCanary);
  });
});
