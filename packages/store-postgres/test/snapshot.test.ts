import { describe, expect, it } from 'vitest';
import {
  captureRuntimeStoreSnapshot,
  restoreRuntimeStoreSnapshot,
} from '../../runtime/src/store-snapshot.js';
import {
  InMemoryAgentGovernanceStore,
  InMemoryCommandIdempotencyStore,
  InMemoryAgentStreamLedgerStore,
} from '@victframework/runtime';
import { PostgresDatabase } from '../src/driver.js';

describe('portable operational snapshot fidelity', () => {
  it('round-trips nested maps, absent values, object keys and insertion order without tag collisions', () => {
    const state = {
      records: new Map<string, unknown>([
        [
          'a',
          {
            payload: { $map: ['literal'], type: 'map', absent: undefined },
            values: new Map([
              ['z', 1],
              ['a', 2],
            ]),
          },
        ],
        ['b', undefined],
      ]),
      events: [undefined, null, 0, false, ''],
    };
    const snapshot = captureRuntimeStoreSnapshot('test@1', state);
    const restored = { records: new Map<string, unknown>(), events: [] as unknown[] };
    restoreRuntimeStoreSnapshot(JSON.parse(JSON.stringify(snapshot)), 'test@1', restored);
    expect(restored).toEqual(state);
    expect([...restored.records.keys()]).toEqual(['a', 'b']);
    expect([
      ...(restored.records.get('a') as { values: Map<string, number> }).values.keys(),
    ]).toEqual(['z', 'a']);
    restored.records.clear();
    expect(state.records.size).toBe(2);
  });

  it('rejects incompatible/tampered snapshots and nonpersistent values', () => {
    const snapshot = captureRuntimeStoreSnapshot('test@1', { records: new Map() });
    expect(() =>
      restoreRuntimeStoreSnapshot({ ...snapshot, payload: snapshot.payload + ' ' }, 'test@1', {
        records: new Map(),
      }),
    ).toThrow('VICT_STORE_SNAPSHOT_INVALID');
    expect(() => restoreRuntimeStoreSnapshot(snapshot, 'test@2', { records: new Map() })).toThrow(
      'VICT_STORE_SNAPSHOT_INVALID',
    );
    expect(() => restoreRuntimeStoreSnapshot(snapshot, 'test@1', { wrongSlot: new Map() })).toThrow(
      'VICT_STORE_SNAPSHOT_INVALID',
    );
    for (const value of [NaN, Infinity, () => 1, new Date()]) {
      expect(() =>
        captureRuntimeStoreSnapshot('test@1', { records: new Map([['bad', value]]) }),
      ).toThrow('VICT_STORE_SNAPSHOT_INVALID');
    }
  });

  it('keeps governed deletion receipts and forward-only state across engine reconstruction', async () => {
    let store = new InMemoryAgentGovernanceStore();
    await store.recordDeletionIntent({
      intentId: 'delete-1',
      conversationId: 'conversation-1',
      actorId: 'actor-1',
      createdAt: 1000,
      state: 'pending',
      receipts: [],
    });
    store = new InMemoryAgentGovernanceStore(store.exportSnapshot());
    await expect(store.updateDeletionIntentState('delete-1', 'completed')).rejects.toThrow(
      'VICT_AGENT_DELETION_STATE_SKIP',
    );
    await store.recordDeletionReceipt('delete-1', 'application-domain', 1001);
    await store.updateDeletionIntentState('delete-1', 'application-domain-deleted');
    store = new InMemoryAgentGovernanceStore(store.exportSnapshot());
    await store.recordDeletionReceipt('delete-1', 'memory-store', 1002);
    await store.updateDeletionIntentState('delete-1', 'completed');
    store = new InMemoryAgentGovernanceStore(store.exportSnapshot());
    expect(await store.listOpenDeletionIntents()).toEqual([]);
    expect((await store.getDeletionIntent('delete-1'))?.receipts).toHaveLength(2);
    await expect(store.updateDeletionIntentState('delete-1', 'pending')).rejects.toThrow(
      'VICT_AGENT_DELETION_STATE_REGRESSION',
    );
  });

  it('makes each snapshot kind noninterchangeable', () => {
    const snapshot = new InMemoryCommandIdempotencyStore().exportSnapshot();
    expect(() => new InMemoryAgentStreamLedgerStore(snapshot)).toThrow(
      'VICT_STORE_SNAPSHOT_INVALID',
    );
  });
});

describe('PostgreSQL transport boundary', () => {
  it('refuses URL TLS overrides, remote plaintext, unknown TLS properties and unbounded pools before opening a socket', () => {
    const base = {
      connectionString: 'postgres://test:test@localhost:5432/vict',
      namespace: 'test',
    };
    expect(
      () =>
        new PostgresDatabase({
          ...base,
          connectionString: base.connectionString + '?sslmode=disable',
        }),
    ).toThrow('HOSTED_INVALID_INPUT');
    expect(
      () =>
        new PostgresDatabase({
          ...base,
          connectionString: 'postgres://test:test@db.example/vict',
          tls: 'disable-loopback-only',
        }),
    ).toThrow('HOSTED_INVALID_INPUT');
    expect(
      () => new PostgresDatabase({ ...base, tls: { rejectUnauthorized: false } as never }),
    ).toThrow('HOSTED_INVALID_INPUT');
    expect(() => new PostgresDatabase({ ...base, maxConnections: 100 })).toThrow(
      'HOSTED_INVALID_INPUT',
    );
    expect(() => new PostgresDatabase({ ...base, schema: 'bad;DROP TABLE victim' })).toThrow(
      'HOSTED_INVALID_INPUT',
    );
  });
});
