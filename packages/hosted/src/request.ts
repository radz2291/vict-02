import type { HostedCoordinationStore, HostedLease } from '@victframework/runtime';

export interface HostedActor {
  /** Returned by trusted server authentication; never copied directly from body/query fields. */
  readonly actorId: string;
}

const refusalCodes = [
  'HOSTED_IDEMPOTENCY_CONFLICT',
  'HOSTED_AUTHORIZATION_DENIED',
  'HOSTED_ACTIVATION_MISMATCH',
  'HOSTED_STALE_CONTINUATION',
  'HOSTED_SCOPE_UNAVAILABLE',
] as const;
export type HostedRequestRefusalCode = (typeof refusalCodes)[number];

/** Explicit command refusals survive durable observation without exposing raw errors. */
export class HostedRequestRefusal extends Error {
  readonly code: HostedRequestRefusalCode;
  constructor(code: HostedRequestRefusalCode) {
    const safe = refusalCodes.includes(code) ? code : 'HOSTED_AUTHORIZATION_DENIED';
    super(safe);
    this.name = 'HostedRequestRefusal';
    this.code = safe;
  }
}

export interface HostedBinding {
  readonly runId: string;
  readonly activationVersion: string;
}

export interface HostedWorkContext extends HostedBinding {
  readonly actor: HostedActor;
  readonly lease: HostedLease;
  readonly signal: AbortSignal;
  readonly deadline: number;
  remainingMs(): number;
  /** Call before starting each independently bounded unit. This grants no effect authority. */
  requireTime(minimumMs?: number): void;
}

export interface HostedObservation<T = unknown> extends HostedBinding {
  /** Fresh, actor-authorized durable state, read after the ownership fence is released. */
  readonly actorId: string;
  readonly recordRevision: number;
  readonly status: 'running' | 'waiting' | 'blocked' | 'completed' | 'failed' | 'cancelled';
  /** If any issued effect/command receipt is unresolved, a parked run is not safe continuation proof. */
  readonly effects?: 'uncertain' | 'settled';
  /** Authorized application result. Never copied to operational logs by this package. */
  readonly result?: T;
}

export interface HostedRequestSession<T = unknown> {
  readonly binding: HostedBinding;
  readonly lease: HostedLease;
  readonly coordination: Pick<HostedCoordinationStore, 'release'>;
  /**
   * All writes MUST use the lease-bound operational/storage adapter. A callback
   * receives no blanket effect grant. Abort is cooperative; already-issued external
   * effects remain subject to the runtime's durable receipt/reconciliation policy.
   */
  execute(context: HostedWorkContext): Promise<void>;
  /** Must authorize this actor and return exact durable run/activation identities. */
  observe(): Promise<HostedObservation<T> | undefined>;
  /** Close request-owned resources. Do not close a shared pool owned by another request. */
  dispose(): Promise<void>;
}

export type HostedLogCode =
  | 'authentication_failed'
  | 'input_rejected'
  | 'open_failed'
  | 'work_failed'
  | 'budget_expired'
  | 'request_aborted'
  | 'release_failed'
  | 'observation_failed'
  | 'identity_mismatch'
  | 'cleanup_failed'
  | 'settlement_expired';

export interface HostedRequestOptions<Input, Output = unknown> {
  readonly workMs: number;
  readonly settlementMs: number;
  readonly authenticate: (request: Request, signal: AbortSignal) => Promise<HostedActor | null>;
  readonly parse: (request: Request, actor: HostedActor, signal: AbortSignal) => Promise<Input>;
  /** Acquire a durable lease and restore/validate exact activation here, after authentication. */
  readonly open: (
    input: Input,
    actor: HostedActor,
    signal: AbortSignal,
  ) => Promise<HostedRequestSession<Output>>;
  /** Receives an enum only, never a throwable, provider payload, identifier or request value. */
  readonly log?: (event: Readonly<{ code: HostedLogCode }>) => void;
  readonly clock?: () => number;
}

type StageResult<T> =
  | { kind: 'value'; value: T }
  | { kind: 'error'; refusal?: HostedRequestRefusalCode }
  | { kind: 'deadline' };
type WorkEnd = 'settled' | 'failed' | 'budget' | 'aborted';

function validIdentity(value: string): boolean {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024;
}
function response(status: number, body: unknown): Response {
  return Response.json(body, {
    status,
    headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  });
}
function uncertain(reason: string, cleanup: 'complete' | 'unconfirmed' = 'complete'): Response {
  return response(503, {
    status: 'uncertain',
    reason,
    cleanup,
    nextAction: 'inspect_durable_state',
  });
}
function refused(code: HostedRequestRefusalCode): Response {
  return response(code === 'HOSTED_AUTHORIZATION_DENIED' ? 403 : 409, { status: 'refused', code });
}

/**
 * A request composition boundary, not another execution engine. The runtime/stores
 * retain activation, authorization, replay, recovery and external-effect authority.
 *
 * The work deadline aborts cooperative I/O, then release() durably fences late
 * writes. A response is derived only from the durable observation. No automatic
 * retry or continuation is emitted for a running/unknown/blocked effect.
 */
export function createHostedRequestHandler<Input, Output = unknown>(
  options: HostedRequestOptions<Input, Output>,
): (request: Request) => Promise<Response> {
  if (
    !Number.isSafeInteger(options.workMs) ||
    options.workMs < 10 ||
    options.workMs > 240_000 ||
    !Number.isSafeInteger(options.settlementMs) ||
    options.settlementMs < 10 ||
    options.settlementMs > 30_000
  ) {
    throw new Error('HOSTED_BUDGET_INVALID');
  }
  const clock = options.clock ?? Date.now;
  const log = (code: HostedLogCode): void => {
    // Diagnostic sinks cannot expand an execution's authority or break cleanup.
    try {
      options.log?.(Object.freeze({ code }));
    } catch {
      /* caller-owned sink failed */
    }
  };

  return async (request: Request): Promise<Response> => {
    const controller = new AbortController();
    const deadline = clock() + options.workMs;
    let abortKind: 'budget' | 'aborted' = 'budget';
    let notifyStop: (value: StageResult<never>) => void = () => undefined;
    const stopped = new Promise<StageResult<never>>((resolve) => {
      notifyStop = resolve;
    });
    const stop = (kind: 'budget' | 'aborted'): void => {
      if (controller.signal.aborted) return;
      abortKind = kind;
      controller.abort();
      log(kind === 'budget' ? 'budget_expired' : 'request_aborted');
      notifyStop({ kind: 'deadline' });
    };
    const requestAbort = (): void => stop('aborted');
    request.signal.addEventListener('abort', requestAbort, { once: true });
    const timer = setTimeout(() => stop('budget'), options.workMs);
    if (request.signal.aborted) stop('aborted');

    const stage = <T>(work: Promise<T>): Promise<StageResult<T>> =>
      Promise.race([
        work.then(
          (value) => ({ kind: 'value', value }) as const,
          (error: unknown) =>
            ({
              kind: 'error',
              ...(error instanceof HostedRequestRefusal && refusalCodes.includes(error.code)
                ? { refusal: error.code }
                : {}),
            }) as const,
        ),
        stopped,
      ]);
    const finishTimer = (): void => {
      clearTimeout(timer);
      request.signal.removeEventListener('abort', requestAbort);
    };
    let session: HostedRequestSession<Output> | undefined;
    try {
      if (controller.signal.aborted) return uncertain('request_aborted');
      const auth = await stage(
        Promise.resolve().then(() => options.authenticate(request, controller.signal)),
      );
      if (auth.kind !== 'value') {
        log('authentication_failed');
        return auth.kind === 'deadline'
          ? uncertain(abortKind)
          : response(503, { status: 'unavailable', code: 'HOSTED_AUTH_UNAVAILABLE' });
      }
      const actor = auth.value;
      if (!actor || !validIdentity(actor.actorId)) return response(401, { status: 'unauthorized' });
      const parsed = await stage(
        Promise.resolve().then(() => options.parse(request, actor, controller.signal)),
      );
      if (parsed.kind !== 'value') {
        log('input_rejected');
        return parsed.kind === 'deadline'
          ? uncertain(abortKind)
          : response(400, { status: 'invalid_request' });
      }
      const opening = Promise.resolve().then(() =>
        options.open(parsed.value, actor, controller.signal),
      );
      const opened = await stage(opening);
      if (opened.kind !== 'value') {
        log('open_failed');
        // If opening completes after its budget, it still owns disposal. No work
        // runs on the late session. Lease expiry also fences a process killed here.
        if (opened.kind === 'deadline')
          void opening.then(
            async (late) => {
              try {
                await late.coordination.release(late.lease);
              } catch {
                log('release_failed');
              }
              try {
                await late.dispose();
              } catch {
                log('cleanup_failed');
              }
            },
            () => undefined,
          );
        if (opened.kind === 'error' && opened.refusal) return refused(opened.refusal);
        return uncertain(
          opened.kind === 'deadline' ? abortKind : 'open_failed',
          opened.kind === 'deadline' ? 'unconfirmed' : 'complete',
        );
      }
      session = opened.value;
      if (
        session.lease.actorId !== actor.actorId ||
        session.lease.purpose !== 'work' ||
        !validIdentity(session.binding.runId) ||
        !validIdentity(session.binding.activationVersion)
      ) {
        log('identity_mismatch');
        return await settle(session, actor, 'failed', 'identity_mismatch');
      }
      const context: HostedWorkContext = Object.freeze({
        ...session.binding,
        actor: Object.freeze({ actorId: actor.actorId }),
        lease: session.lease,
        signal: controller.signal,
        deadline,
        remainingMs: (): number => Math.max(0, deadline - clock()),
        requireTime: (minimumMs = 1): void => {
          if (
            !Number.isFinite(minimumMs) ||
            minimumMs < 0 ||
            controller.signal.aborted ||
            deadline - clock() < minimumMs
          ) {
            throw new Error('HOSTED_WORK_BUDGET_EXHAUSTED');
          }
        },
      });
      let end: WorkEnd;
      let workRefusal: HostedRequestRefusalCode | undefined;
      if (controller.signal.aborted) end = abortKind;
      else {
        const work = await stage(Promise.resolve().then(() => session!.execute(context)));
        end = work.kind === 'value' ? 'settled' : work.kind === 'error' ? 'failed' : abortKind;
        if (work.kind === 'error') workRefusal = work.refusal;
        if (end === 'failed') log('work_failed');
      }
      return await settle(session, actor, end, undefined, workRefusal);
    } finally {
      finishTimer();
    }

    async function settle(
      current: HostedRequestSession<Output>,
      actor: HostedActor,
      end: WorkEnd,
      forcedUncertain?: string,
      refusal?: HostedRequestRefusalCode,
    ): Promise<Response> {
      // Stop issuing new cooperative work even when a model finishes just after
      // the winning promise. Release invalidates only this lease, never a successor.
      controller.abort();
      let settlementTimer: ReturnType<typeof setTimeout> | undefined;
      const settlementDeadline = new Promise<Response>((resolve) => {
        settlementTimer = setTimeout(() => {
          log('settlement_expired');
          resolve(uncertain('settlement_unconfirmed', 'unconfirmed'));
        }, options.settlementMs);
      });
      const settlement = (async (): Promise<Response> => {
        let result: Response;
        try {
          await current.coordination.release(current.lease);
        } catch {
          log('release_failed');
          result = uncertain('ownership_release_unconfirmed');
          try {
            await current.dispose();
          } catch {
            log('cleanup_failed');
            return uncertain('cleanup_unconfirmed', 'unconfirmed');
          }
          return result;
        }
        if (refusal) result = refused(refusal);
        else if (forcedUncertain) result = uncertain(forcedUncertain);
        else {
          try {
            const observed = await current.observe();
            if (
              !observed ||
              observed.actorId !== actor.actorId ||
              observed.runId !== current.binding.runId ||
              observed.activationVersion !== current.binding.activationVersion ||
              !Number.isSafeInteger(observed.recordRevision) ||
              observed.recordRevision < 1 ||
              !['running', 'waiting', 'blocked', 'completed', 'failed', 'cancelled'].includes(
                observed.status,
              ) ||
              (observed.effects !== undefined &&
                !['uncertain', 'settled'].includes(observed.effects))
            ) {
              log('identity_mismatch');
              result = uncertain('durable_identity_unconfirmed');
            } else if (observed.effects === 'uncertain') {
              result = uncertain('effect_outcome_unconfirmed');
            } else if (observed.status === 'running') {
              result = uncertain(
                end === 'settled' ? 'run_not_settled' : 'effect_outcome_unconfirmed',
              );
            } else {
              const identity = {
                runId: observed.runId,
                activationVersion: observed.activationVersion,
                recordRevision: observed.recordRevision,
              };
              result = response(
                observed.status === 'waiting' ? 202 : observed.status === 'blocked' ? 409 : 200,
                {
                  status: observed.status,
                  ...identity,
                  ...(observed.status === 'waiting' ? { continuation: identity } : {}),
                  ...(observed.status === 'blocked' ? { nextAction: 'inspect_durable_state' } : {}),
                  ...(observed.status === 'completed' && observed.result !== undefined
                    ? { result: observed.result }
                    : {}),
                },
              );
            }
          } catch {
            log('observation_failed');
            result = uncertain('durable_state_unavailable');
          }
        }
        try {
          await current.dispose();
        } catch {
          log('cleanup_failed');
          return uncertain('cleanup_unconfirmed', 'unconfirmed');
        }
        return result;
      })();
      try {
        return await Promise.race([settlement, settlementDeadline]);
      } finally {
        if (settlementTimer !== undefined) clearTimeout(settlementTimer);
      }
    }
  };
}

/** Bounded body reader for use by the authenticated parse callback. */
export async function readHostedJson(
  request: Request,
  maximumBytes = 64 * 1024,
  signal?: AbortSignal,
): Promise<unknown> {
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 1 || maximumBytes > 4 * 1024 * 1024) {
    throw new Error('HOSTED_BODY_LIMIT_INVALID');
  }
  if (!request.body || signal?.aborted) throw new Error('HOSTED_BODY_INVALID');
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  const abort = (): void => {
    void reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    while (true) {
      if (signal?.aborted) throw new Error('HOSTED_BODY_ABORTED');
      const item = await reader.read();
      if (item.done) break;
      total += item.value.byteLength;
      if (total > maximumBytes) throw new Error('HOSTED_BODY_TOO_LARGE');
      parts.push(item.value);
    }
    if (signal?.aborted) throw new Error('HOSTED_BODY_ABORTED');
    const joined = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
      joined.set(part, offset);
      offset += part.byteLength;
    }
    try {
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(joined)) as unknown;
    } catch {
      throw new Error('HOSTED_BODY_INVALID');
    }
  } finally {
    signal?.removeEventListener('abort', abort);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
