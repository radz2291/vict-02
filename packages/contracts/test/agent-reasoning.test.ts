import { describe, expect, it } from 'vitest';
import {
  AGENT_REASONING_MAX_DELTA,
  AGENT_REASONING_SCHEMA,
  parseAgentReasoningEvent,
  validateAgentStreamEvent,
} from '../src/index.js';

const envelope = {
  schema: AGENT_REASONING_SCHEMA,
  streamId: 'private-lane',
  actorId: 'owner',
  workspaceId: 'workspace-1',
  threadId: 'thread-1',
  turnId: 'turn-1',
  seq: 1,
};
const start = {
  ...envelope,
  kind: 'reasoning.started',
  segmentId: 'segment-1',
  displayKind: 'summary',
};
const delta = {
  ...envelope,
  kind: 'reasoning.delta',
  segmentId: 'segment-1',
  delta: 'Public summary',
};

describe('opt-in transient reasoning schema', () => {
  it('accepts both display kinds, lifecycle, and a content-free reconnect notice', () => {
    const valid = [
      start,
      { ...start, displayKind: 'reasoning' },
      delta,
      ...['completed', 'interrupted', 'cancelled'].map((outcome) => ({
        ...envelope,
        kind: 'reasoning.ended',
        segmentId: 'segment-1',
        outcome,
      })),
      { ...envelope, seq: 8, kind: 'reasoning.unavailable', reason: 'transient-not-replayed' },
    ];
    for (const frame of valid) {
      const result = parseAgentReasoningEvent(frame);
      expect(result).toEqual({ ok: true, event: frame });
      if (result.ok) {
        expect(result.event).not.toBe(frame);
        expect(Object.isFrozen(result.event)).toBe(true);
      }
    }
  });

  it('rejects malformed, oversized, foreign, extra, and private payloads without echoing them', () => {
    const privateCanary = 'never-printed-provider-signature';
    const invalid = [
      null,
      [],
      { ...start, schema: 'vict.agent-stream@1' },
      { ...start, kind: 'provider.reasoning' },
      { ...start, actorId: 'owner impersonator' },
      { ...start, workspaceId: '' },
      { ...start, segmentId: 's'.repeat(129) },
      { ...start, seq: 0 },
      { ...start, seq: 1.5 },
      { ...start, seq: NaN },
      { ...start, seq: Infinity },
      { ...start, displayKind: 'private' },
      { ...delta, delta: '' },
      { ...delta, delta: 'a'.repeat(AGENT_REASONING_MAX_DELTA + 1) },
      { ...delta, delta: 'bad\u0000text' },
      { ...delta, delta: { text: 'nested' } },
      { ...delta, providerMetadata: privateCanary },
      { ...delta, signature: privateCanary },
      { ...delta, [Symbol('opaque')]: privateCanary },
      {
        ...envelope,
        kind: 'reasoning.unavailable',
        reason: 'transient-not-replayed',
        text: privateCanary,
      },
      { ...envelope, kind: 'reasoning.ended', segmentId: 'segment-1', outcome: 'stopped' },
      { ...delta, displayKind: 'summary' },
      Object.create(delta),
      new Proxy(
        {},
        {
          ownKeys() {
            throw new Error(privateCanary);
          },
        },
      ),
    ];
    for (const frame of invalid) {
      const result = parseAgentReasoningEvent(frame);
      expect(result).toEqual({ ok: false, code: 'VICT_REASONING_INVALID_FRAME' });
      expect(JSON.stringify(result)).not.toContain(privateCanary);
    }
  });

  it('rejects accessors without invoking them', () => {
    let reads = 0;
    const forged = {
      ...delta,
      get delta() {
        reads++;
        return 'not plain data';
      },
    };
    expect(parseAgentReasoningEvent(forged).ok).toBe(false);
    expect(reads).toBe(0);
  });

  it('does not add these kinds to the settled legacy stream contract', () => {
    expect(
      validateAgentStreamEvent({
        streamId: envelope.streamId,
        actorId: envelope.actorId,
        threadId: envelope.threadId,
        turnId: envelope.turnId,
        agentProfileVersion: 'profile-1',
        seq: 1,
        kind: 'response.started',
      }).ok,
    ).toBe(true);
    for (const frame of [start, delta]) expect(validateAgentStreamEvent(frame).ok).toBe(false);
  });
});
