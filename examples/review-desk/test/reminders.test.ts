import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSqliteStores } from '@victframework/store-sqlite';
import { occurrenceAt, openDeskReminders, reminderGraph, schedule } from '../src/reminders.js';
import { openReviewDesk } from '../src/storage.js';

const at = (value: string) => Date.parse(value);

async function withTemporaryDatabases(
  work: (paths: { product: string; runs: string }) => Promise<void>,
) {
  const parent = resolve(tmpdir());
  const dir = await mkdtemp(join(parent, 'review-desk-reminders-'));
  try {
    await work({ product: join(dir, 'product.db'), runs: join(dir, 'runtime.db') });
  } finally {
    // Only this fresh, exact test directory and no shared/environment tree.
    if (!dir.startsWith(parent + sep + 'review-desk-reminders-'))
      throw Error('TEST_DIRECTORY_INVALID');
    await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
  }
}

describe('Review Desk daily inbox delivery', () => {
  it('maps project 09:00 independently of the host time zone', () => {
    expect(schedule).toMatchObject({
      timeZone: 'Asia/Kuala_Lumpur',
      localTime: '09:00',
      graphId: reminderGraph.id,
    });
    expect(occurrenceAt(at('2026-12-01T00:59:59.999Z'))).toEqual({
      scheduledDay: '2026-11-30',
      scheduledAt: at('2026-11-30T01:00:00.000Z'),
    });
    expect(occurrenceAt(at('2026-12-01T01:00:00.000Z'))).toEqual({
      scheduledDay: '2026-12-01',
      scheduledAt: at('2026-12-01T01:00:00.000Z'),
    });
    expect(occurrenceAt(at('2026-12-02T00:59:00.000Z'))).toEqual({
      scheduledDay: '2026-12-01',
      scheduledAt: at('2026-12-01T01:00:00.000Z'),
    });
    expect(occurrenceAt(at('2026-12-02T01:00:00.000Z'))?.scheduledDay).toBe('2026-12-02');
  });

  it('does not send early or sweep older days; same-day repeats create one row', async () => {
    await withTemporaryDatabases(async (paths) => {
      let now = at('2026-12-01T00:59:59.999Z');
      const storage = openReviewDesk(paths.product);
      let host: Awaited<ReturnType<typeof openDeskReminders>> | undefined;
      try {
        storage.seed();
        host = await openDeskReminders({ storage, runDatabasePath: paths.runs, clock: () => now });
        expect((await host.tick())?.status).toBe('completed');
        expect(storage.inbox()).toEqual([]);
        now = at('2026-12-02T00:59:00.000Z'); // 23h 59m after the Dec 1 occurrence.
        const [first, second] = await Promise.all([host.tick(), host.tick()]);
        expect(first).toEqual(second);
        expect(first?.status).toBe('completed');
        expect(storage.inbox()).toEqual([
          {
            cutId: 'cut-current',
            scheduledDay: '2026-12-01',
            scheduledAt: at('2026-12-01T01:00:00.000Z'),
          },
        ]);
        now = at('2026-12-04T01:00:00.000Z'); // Do not backfill earlier missed days.
        expect((await host.tick())?.status).toBe('completed');
        expect(storage.inbox().map((row) => row.scheduledDay)).toEqual([
          '2026-12-01',
          '2026-12-04',
        ]);
      } finally {
        try {
          await host?.close();
        } finally {
          storage.close();
        }
      }
    });
  });

  it('starts the real wake callback without needing a manual tick', async () => {
    await withTemporaryDatabases(async (paths) => {
      const storage = openReviewDesk(paths.product);
      let host: Awaited<ReturnType<typeof openDeskReminders>> | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        storage.seed();
        let signal!: () => void;
        const committed = new Promise<void>((resolve) => {
          signal = resolve;
        });
        let fail!: (error: unknown) => void;
        const failed = new Promise<never>((_, reject) => {
          fail = reject;
        });
        host = await openDeskReminders({
          storage,
          runDatabasePath: paths.runs,
          clock: () => at('2026-12-01T04:00:00.000Z'),
          afterInboxCommit: signal,
        });
        host.start({ onError: fail });
        timer = setTimeout(() => fail(Error('STARTUP_WAKE_NOT_OBSERVED')), 2_000);
        await Promise.race([committed, failed]);
        expect(storage.inbox().map((row) => row.scheduledDay)).toEqual(['2026-12-01']);
      } finally {
        clearTimeout(timer);
        try {
          await host?.close();
        } finally {
          storage.close();
        }
      }
    });
  });

  it(
    'recovers after the inbox write survives an actual Node process exit before workflow acknowledgement',
    { timeout: 20_000 },
    async () => {
      await withTemporaryDatabases(async (paths) => {
        const firstNow = at('2026-12-01T02:00:00.000Z');
        const source = new URL('../src/', import.meta.url);
        const child = spawnSync(
          process.execPath,
          [
            '--experimental-strip-types',
            '--input-type=module',
            '--eval',
            `import { registerHooks } from 'node:module';
        const { paths, source, firstNow } = JSON.parse(process.argv[1]);
        registerHooks({
          resolve(specifier, context, next) {
            if (specifier === './storage.js' && context.parentURL === new URL('reminders.ts', source).href) {
              return next('./storage.ts', context);
            }
            return next(specifier, context);
          },
        });
        const { openReviewDesk } = await import(new URL('storage.ts', source));
        const { openDeskReminders } = await import(new URL('reminders.ts', source));
        const storage = openReviewDesk(paths.product);
        storage.seed();
        const host = await openDeskReminders({
          storage, runDatabasePath: paths.runs, clock: () => firstNow,
          afterInboxCommit() { process.exit(86); },
        });
        host.start({ onError() { process.exit(87); } });
        setTimeout(() => process.exit(87), 5000);`,
            JSON.stringify({ paths, source: source.href, firstNow }),
          ],
          {
            windowsHide: true,
            timeout: 15_000,
            encoding: 'utf8',
            env: { ...process.env, NODE_OPTIONS: '' },
          },
        );
        expect(child.status, child.stderr || child.error?.message).toBe(86);
        const runId = schedule.id + ':2026-12-01';
        const interrupted = createSqliteStores({ path: paths.runs });
        try {
          const run = await interrupted.orchestration!.getOrchestrationRun(runId);
          expect(run?.status).toBe('running');
        } finally {
          await interrupted.dispose();
        }
        const storage = openReviewDesk(paths.product);
        let host: Awaited<ReturnType<typeof openDeskReminders>> | undefined;
        try {
          expect(storage.inbox()).toHaveLength(1); // The child committed before exit.
          host = await openDeskReminders({
            storage,
            runDatabasePath: paths.runs,
            clock: () => firstNow + 31_000,
          });
          expect(await host.tick()).toMatchObject({ runId, status: 'completed' });
          expect(await host.tick()).toMatchObject({ runId, status: 'completed' });
          expect(storage.inbox()).toEqual([
            {
              cutId: 'cut-current',
              scheduledDay: '2026-12-01',
              scheduledAt: at('2026-12-01T01:00:00.000Z'),
            },
          ]);
        } finally {
          try {
            await host?.close();
          } finally {
            storage.close();
          }
        }
      });
    },
  );

  it('reopens the actual stores after committed delivery loses its acknowledgement and fires the VICT retry timer once', async () => {
    await withTemporaryDatabases(async (paths) => {
      let now = at('2026-12-01T03:30:00.000Z');
      let injected = 0;
      const storage = openReviewDesk(paths.product);
      let host: Awaited<ReturnType<typeof openDeskReminders>> | undefined;
      let runId: string | undefined;
      try {
        storage.seed();
        host = await openDeskReminders({
          storage,
          runDatabasePath: paths.runs,
          clock: () => now,
          afterInboxCommit: () => {
            injected++;
            throw Error('FIXTURE_DROPPED_INBOX_ACK');
          },
        });
        const result = await host.tick();
        runId = result?.runId;
        expect(result?.status).toBe('running'); // Durable retry is pending, not a graph wait.
        expect(injected).toBe(1);
        expect(storage.inbox()).toHaveLength(1);
      } finally {
        try {
          await host?.close();
        } finally {
          storage.close();
        }
      }

      now += 1_001;
      const recovered = openReviewDesk(paths.product);
      const newHost = await openDeskReminders({
        storage: recovered,
        runDatabasePath: paths.runs,
        clock: () => now,
      });
      try {
        expect(newHost.activationVersion).toBe(host?.activationVersion);
        expect(await newHost.tick()).toMatchObject({ runId, status: 'completed', timersFired: 1 });
        expect(await newHost.tick()).toMatchObject({ runId, status: 'completed', timersFired: 0 });
        expect(recovered.inbox()).toEqual([
          {
            cutId: 'cut-current',
            scheduledDay: '2026-12-01',
            scheduledAt: at('2026-12-01T01:00:00.000Z'),
          },
        ]);
      } finally {
        await newHost.close();
        recovered.close();
      }
    });
  });
});
