import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { PoolClient } from 'pg';
import { expect, it, vi } from 'vitest';
import type { HostedLease } from '@victframework/runtime';
import { PostgresCoordinationStore } from '@victframework/store-postgres';
import type { MastraPostgresCoordination, PostgresMastraStoreOptions } from '../src/index.js';
import { PostgresDatabase } from '../../store-postgres/src/driver.js';

it('exports the public coordination port without a private emitted import', () => {
  const dist = new URL('../dist/', import.meta.url);
  const output = readdirSync(dist).filter((name) => /\.(?:js|d\.ts)$/.test(name));
  expect(output).toContain('postgres-storage.js');
  expect(output).toContain('postgres-storage.d.ts');
  for (const name of output) {
    expect(readFileSync(fileURLToPath(new URL(name, dist)), 'utf8'), name).not.toContain(
      '@victframework/store-postgres',
    );
  }
  const declaration = readFileSync(new URL('index.d.ts', dist), 'utf8');
  expect(declaration).toContain('MastraPostgresCoordination');
});

it('accepts the real PostgreSQL store and checks the resource lease inside the same fenced transaction', async () => {
  // Real VICT transaction and coordination logic; only the pg I/O is scripted.
  // The unconditional test does not require a running PostgreSQL installation.
  const db = new PostgresDatabase({
    connectionString: 'postgresql://fixture@127.0.0.1/fixture',
    tls: 'disable-loopback-only',
    namespace: 'fixture',
  });
  const store = new PostgresCoordinationStore(db);
  const options = {
    coordination: store,
    schemaName: 'fixture_memory',
    migration: 'verify',
  } satisfies PostgresMastraStoreOptions;
  const port: MastraPostgresCoordination = options.coordination;
  const thread = {
    scopeId: 'thread',
    actorId: 'actor',
    ownerId: 'worker',
    fence: 3,
    expiresAt: 10_000,
    purpose: 'work',
  } as const satisfies HostedLease;
  const resource = { ...thread, scopeId: 'resource' };
  let resourceFence = 3;
  const calls: string[] = [];
  const query = vi.fn(async (sql: string, values?: unknown[]) => {
    if (sql.includes('.coordination WHERE')) {
      const scope = values?.[1];
      calls.push('check:' + scope);
      return {
        rows: [
          {
            actor_id: thread.actorId,
            owner_id: thread.ownerId,
            fence: String(scope === 'resource' ? resourceFence : thread.fence),
            purpose: 'work',
            expires_ms: String(thread.expiresAt),
            deleted: false,
          },
        ],
      };
    }
    if (sql.includes('.operational WHERE')) return { rows: [{ snapshot: null }] };
    if (sql.includes('clock_timestamp')) return { rows: [{ now_ms: '1' }] };
    if (['BEGIN', 'COMMIT', 'ROLLBACK', 'fixture-sql'].includes(sql)) calls.push(sql);
    return { rows: [] };
  });
  const borrowedClient = { query, release: vi.fn() } as unknown as PoolClient;
  // pg exposes connect overloads; the production driver uses the promise form.
  vi.spyOn(db.pool, 'connect').mockImplementation((() =>
    Promise.resolve(borrowedClient)) as typeof db.pool.connect);
  const exercise = (invalidate: boolean) =>
    port.withFence(thread, async (client) => {
      expect(client).toBe(borrowedClient);
      await port.assertInTransaction(client, resource);
      await client.query('fixture-sql');
      if (invalidate) resourceFence += 1;
      await port.assertInTransaction(client, resource);
    });

  try {
    await exercise(false);
    expect(calls).toEqual([
      'BEGIN',
      'check:thread',
      'check:resource',
      'fixture-sql',
      'check:resource',
      'check:thread',
      'COMMIT',
    ]);
    calls.length = 0;
    await expect(exercise(true)).rejects.toMatchObject({ code: 'HOSTED_FENCED' });
    expect(calls).toEqual([
      'BEGIN',
      'check:thread',
      'check:resource',
      'fixture-sql',
      'check:resource',
      'ROLLBACK',
    ]);
  } finally {
    await db.close();
  }
});
