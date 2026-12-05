import { createRuntime, VictStoreError } from '@victframework/runtime';
import { defineContract, defineGraph } from '@victframework/sdk';
import { createSqliteStores } from '@victframework/store-sqlite';
import { REVIEW_DESK_ZONE, type ReviewDeskStore } from './storage.js';

export const schedule = Object.freeze({
  schema: 'review-desk.schedule@1',
  id: 'review-desk.daily-reminder',
  cadence: 'daily',
  localTime: '09:00',
  timeZone: REVIEW_DESK_ZONE,
  maxCatchUpMs: 24 * 60 * 60 * 1000,
  graphId: 'review-desk.reminders',
  delivery: 'app-inbox',
} as const);

export const reminderCapabilities = Object.freeze([
  Object.freeze({ id: 'review-desk.reminder.eligible', revision: '1' }),
  Object.freeze({ id: 'review-desk.reminder.inbox', revision: '1' }),
  Object.freeze({ id: 'review-desk.reminder.skip', revision: '1' }),
  Object.freeze({ id: 'review-desk.reminder.route', revision: '1' }),
] as const);

export const reminderGraph = defineGraph({
  id: schedule.graphId,
  entry: 'eligible',
  nodes: [
    { id: 'eligible', capability: reminderCapabilities[0].id },
    { id: 'route', kind: 'decision', capability: reminderCapabilities[3].id },
    {
      id: 'inbox',
      capability: reminderCapabilities[1].id,
      retry: {
        maxAttempts: 3,
        retryOn: ['VICT_RUNTIME_CAPABILITY_THREW'],
        backoff: { kind: 'fixed', delayMs: 1_000 },
      },
    },
    { id: 'skip', capability: reminderCapabilities[2].id },
  ],
  edges: [
    { from: 'eligible', to: 'route', kind: 'success' },
    { from: 'route', to: 'inbox', kind: 'route', key: 'eligible' },
    { from: 'route', to: 'skip', kind: 'route', key: 'not-due' },
  ],
});

interface Occurrence {
  readonly scheduledDay: string;
  readonly scheduledAt: number;
}
interface DraftDelivery {
  readonly occurrence: Occurrence;
  readonly cutIds: readonly string[];
}
interface Receipt {
  readonly written: number;
}
const day = 24 * 60 * 60 * 1000;
const formatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: schedule.timeZone,
  calendar: 'iso8601',
  numberingSystem: 'latn',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
function civil(at: number): Date {
  const parts = formatter.formatToParts(at);
  const n = (key: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === key)?.value);
  return new Date(Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute')));
}
function localNine(date: Date): number {
  const [h, m] = schedule.localTime.split(':').map(Number);
  const localTime = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), h, m);
  // Infer the configured zone offset, then verify the civil inverse. This
  // fixture uses Kuala Lumpur only; a nonexistent/ambiguous local-time
  // policy for arbitrary user-supplied zones is not part of this release.
  const instant = localTime - (civil(localTime).getTime() - localTime);
  if (civil(instant).getTime() !== localTime) throw Error('DESK_REMINDER_TIME_UNAVAILABLE');
  return instant;
}
function isFresh(now: number, occurrence: Occurrence): boolean {
  const age = now - occurrence.scheduledAt;
  return age >= 0 && age <= schedule.maxCatchUpMs;
}
export function occurrenceAt(now: number): Occurrence | undefined {
  if (!Number.isSafeInteger(now) || !Number.isFinite(new Date(now).getTime()) || now < 0) {
    throw Error('DESK_REMINDER_CLOCK_INVALID');
  }
  const local = civil(now);
  let date = local;
  let at = localNine(date);
  if (at > now) {
    date = new Date(local.getTime() - day);
    at = localNine(date);
  }
  const occurrence = Object.freeze({
    scheduledDay: date.toISOString().slice(0, 10),
    scheduledAt: at,
  });
  return isFresh(now, occurrence) ? occurrence : undefined;
}
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value) as object | null);
const has = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
function readOccurrence(value: unknown): Occurrence | undefined {
  if (
    !record(value) ||
    !has(value, ['scheduledDay', 'scheduledAt']) ||
    typeof value.scheduledDay !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/u.test(value.scheduledDay) ||
    typeof value.scheduledAt !== 'number' ||
    !Number.isSafeInteger(value.scheduledAt) ||
    value.scheduledAt < 0 ||
    value.scheduledAt >= 253402300800000
  )
    return undefined;
  const exact = occurrenceAt(value.scheduledAt);
  if (exact?.scheduledAt !== value.scheduledAt || exact.scheduledDay !== value.scheduledDay)
    return undefined;
  return exact;
}
function contract<T>(id: string, read: (value: unknown) => T | undefined) {
  return defineContract<T>({
    id,
    revision: '1',
    expected: 'A closed Review Desk reminder record',
    parse(input) {
      const value = read(input);
      return value === undefined
        ? {
            ok: false,
            issues: [{ code: 'invalid_type', path: '(root)', message: 'Invalid reminder record.' }],
          }
        : { ok: true, value };
    },
  });
}
const occurrenceContract = contract('review-desk.reminder.occurrence', readOccurrence);
const decisionContract = contract<{ route: 'eligible' | 'not-due'; value: DraftDelivery }>(
  'review-desk.reminder.eligibility',
  (input) => {
    if (
      !record(input) ||
      !has(input, ['route', 'value']) ||
      (input.route !== 'eligible' && input.route !== 'not-due')
    )
      return undefined;
    const value = readDelivery(input.value);
    return value && (input.route === 'eligible') === value.cutIds.length > 0
      ? { route: input.route, value }
      : undefined;
  },
);
function readDelivery(value: unknown): DraftDelivery | undefined {
  if (!record(value) || !has(value, ['occurrence', 'cutIds'])) return undefined;
  const occurrence = readOccurrence(value.occurrence);
  if (
    !occurrence ||
    !Array.isArray(value.cutIds) ||
    value.cutIds.length > 128 ||
    !value.cutIds.every((id) => typeof id === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/u.test(id)) ||
    new Set(value.cutIds).size !== value.cutIds.length
  )
    return undefined;
  return { occurrence, cutIds: [...value.cutIds] };
}
const deliveryContract = contract('review-desk.reminder.delivery', readDelivery);
const receiptContract = contract<Receipt>('review-desk.reminder.receipt', (value) =>
  record(value) &&
  has(value, ['written']) &&
  typeof value.written === 'number' &&
  Number.isSafeInteger(value.written) &&
  value.written >= 0 &&
  value.written <= 128
    ? { written: value.written }
    : undefined,
);

interface Options {
  readonly storage: Pick<ReviewDeskStore, 'listDueCuts' | 'putReminder'>;
  /** A dedicated Review Desk operational database, separate from product storage. */
  readonly runDatabasePath: string;
  readonly clock?: { readonly now: () => number } | (() => number);
  /** Synthetic proof only. A lost acknowledgement must not duplicate inbox delivery. */
  readonly afterInboxCommit?: () => void;
}
const runIdFor = (occurrence: Occurrence) => schedule.id + ':' + occurrence.scheduledDay;

export async function openDeskReminders(options: Options) {
  const stores = createSqliteStores({ path: options.runDatabasePath });
  const clock = options.clock;
  const now = typeof clock === 'function' ? clock : () => (clock ? clock.now() : Date.now());
  let startingId: string | undefined;
  const runtime = createRuntime({
    stores,
    clock: { now },
    ids: {
      runId: () => {
        if (!startingId) throw Error('DESK_REMINDER_OCCURRENCE_REQUIRED');
        return startingId;
      },
    },
    orchestration: { concurrency: 1 },
  });
  runtime.registerCapability({
    ...reminderCapabilities[0],
    effect: 'read',
    input: occurrenceContract,
    output: deliveryContract,
    invoke: (occurrence: Occurrence) => {
      const cutIds = isFresh(now(), occurrence)
        ? options.storage.listDueCuts(occurrence.scheduledAt).map(({ cutId }) => cutId)
        : [];
      return { occurrence, cutIds };
    },
  });
  runtime.registerCapability({
    ...reminderCapabilities[3],
    effect: 'pure',
    input: deliveryContract,
    output: decisionContract,
    invoke: (value: DraftDelivery) => ({
      route: value.cutIds.length ? ('eligible' as const) : ('not-due' as const),
      value,
    }),
  });
  runtime.registerCapability({
    ...reminderCapabilities[1],
    effect: 'write',
    idempotency: 'keyed',
    input: deliveryContract,
    output: receiptContract,
    invoke: ({ occurrence, cutIds }: DraftDelivery, context) => {
      if (!context.idempotencyKey) throw Error('DESK_REMINDER_KEY_REQUIRED');
      if (!isFresh(now(), occurrence)) return { written: 0 };
      let written = 0;
      for (const cutId of cutIds) {
        // Product storage rechecks eligibility atomically with its own stable
        // (cutId, local day) key, independent of attempt or host identity.
        if (options.storage.putReminder({ ...occurrence, cutId }).created) written++;
      }
      options.afterInboxCommit?.();
      return { written };
    },
  });
  runtime.registerCapability({
    ...reminderCapabilities[2],
    effect: 'pure',
    input: deliveryContract,
    output: receiptContract,
    invoke: () => ({ written: 0 }),
  });

  const activate = async () => {
    try {
      const installed = await stores.catalog.getSelection(reminderGraph.id);
      const result = installed
        ? await runtime.restoreActivation(reminderGraph)
        : await runtime.activate(reminderGraph);
      if (!result.ok) {
        const codes = result.issues?.map((issue) => issue.code).join(',');
        throw Error('DESK_REMINDER_ACTIVATION_UNAVAILABLE' + (codes ? ':' + codes : ''));
      }
      return result.activationVersion;
    } catch (error) {
      await stores.dispose();
      throw error;
    }
  };
  const activationVersion = await activate();

  async function deliver() {
    const occurrence = occurrenceAt(now());
    if (!occurrence) return undefined;
    // Refuse work if the authority changed since this host restored its declaration.
    const selected = await stores.catalog.getSelection(reminderGraph.id);
    if (selected?.activationVersion !== activationVersion)
      throw Error('DESK_REMINDER_ACTIVATION_CHANGED');
    const runId = runIdFor(occurrence);
    const existing = async () => {
      const run = await stores.orchestration!.getOrchestrationRun(runId);
      if (
        run &&
        (run.graphId !== reminderGraph.id || run.activationVersion !== activationVersion)
      ) {
        throw Error('DESK_REMINDER_RUN_CONFLICT');
      }
      return run;
    };
    if (!(await existing())) {
      try {
        startingId = runId;
        const run = await runtime.run<Receipt>(occurrence);
        return { occurrence, runId, status: run.status, timersFired: 0 };
      } catch (error) {
        if (
          !(error instanceof VictStoreError) ||
          error.code !== 'VICT_STORE_RUN_CONFLICT' ||
          !(await existing())
        )
          throw error;
      } finally {
        startingId = undefined;
      }
    }
    // Only the dedicated SQLite runtime owns these runs. Safely reclaim any
    // expired accepted work, then use VICT's actual due-timer pump for replay.
    await runtime.recoverOrchestration({ concurrency: 1 });
    const timer = await runtime.processDueTimers({ runId });
    const run = await runtime.resumeRun<Receipt>(runId, { concurrency: 1 });
    return { occurrence, runId, status: run.status, timersFired: timer.fired };
  }

  let running: ReturnType<typeof deliver> | undefined;
  let closed = false;
  let interval: ReturnType<typeof setInterval> | undefined;
  function tick() {
    if (closed) return Promise.reject(Error('DESK_REMINDER_HOST_CLOSED'));
    return (running ??= deliver().finally(() => {
      running = undefined;
    }));
  }
  function start(input: { readonly pollMs?: number; readonly onError: (error: unknown) => void }) {
    if (closed || interval !== undefined) throw Error('DESK_REMINDER_HOST_UNAVAILABLE');
    const ms = input.pollMs ?? 60_000;
    if (!Number.isSafeInteger(ms) || ms < 1_000 || ms > 300_000)
      throw Error('DESK_REMINDER_POLL_INVALID');
    const wake = () => {
      void tick()
        .catch(input.onError)
        .catch(() => undefined);
    };
    interval = setInterval(wake, ms);
    wake();
  }
  return Object.freeze({
    activationVersion,
    catalog: {
      get: stores.catalog.get.bind(stores.catalog),
      getSelection: stores.catalog.getSelection.bind(stores.catalog),
    },
    tick,
    start,
    async close() {
      closed = true;
      clearInterval(interval);
      try {
        await running;
      } finally {
        await stores.dispose();
      }
    },
  });
}
