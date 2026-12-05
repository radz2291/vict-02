import { describe, expect, it, vi } from 'vitest';
import {
  createHostedRequestHandler,
  HostedRequestRefusal,
  readHostedEnvironment,
  readHostedJson,
  type HostedObservation,
  type HostedRequestSession,
} from '../src/index.js';
import {
  createVercelDailyCron,
  createVercelNodeConfiguration,
  validateVercelNodeBudget,
  VERCEL_HOBBY_NODE_PROFILE,
} from '../src/vercel.js';
import type { HostedLease } from '@victframework/runtime';

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const lease: HostedLease = {
  scopeId: 'records',
  actorId: 'actor-a',
  ownerId: 'worker-a',
  fence: 1,
  expiresAt: 9_999_999_999_999,
  purpose: 'work',
};
const binding = { runId: 'run-a', activationVersion: 'activation-a' };
const observation: HostedObservation = {
  ...binding,
  actorId: 'actor-a',
  recordRevision: 3,
  status: 'completed',
  result: { count: 7 },
};

function fixture(changes: Partial<HostedRequestSession> = {}) {
  const events: string[] = [];
  const session: HostedRequestSession = {
    binding,
    lease,
    coordination: {
      release: vi.fn(async () => {
        events.push('release');
      }),
    },
    execute: vi.fn(async () => {
      events.push('execute');
    }),
    observe: vi.fn(async () => {
      events.push('observe');
      return observation;
    }),
    dispose: vi.fn(async () => {
      events.push('dispose');
    }),
    ...changes,
  };
  const logs: unknown[] = [];
  const auth = vi.fn(async () => ({ actorId: 'actor-a' }));
  const parse = vi.fn(async () => ({ command: 'count' }));
  const open = vi.fn(async () => session);
  const options = {
    workMs: 1000,
    settlementMs: 1000,
    authenticate: auth,
    parse,
    open,
    log: (event: unknown) => logs.push(event),
  };
  return {
    session,
    events,
    logs,
    auth,
    parse,
    open,
    options,
    handler: createHostedRequestHandler(options),
  };
}
const request = (): Request =>
  new Request('https://example.test/records', { method: 'POST', body: '{}' });

describe('hosted request composition', () => {
  it('authenticates before opening and reports only fresh durable observation, after awaited close', async () => {
    const f = fixture();
    const result = await f.handler(request());
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({
      status: 'completed',
      ...binding,
      recordRevision: 3,
      result: { count: 7 },
    });
    expect(f.events).toEqual(['execute', 'release', 'observe', 'dispose']);
    expect(result.headers.get('cache-control')).toBe('no-store');
    expect(f.auth.mock.invocationCallOrder[0]).toBeLessThan(f.open.mock.invocationCallOrder[0]!);
  });

  it('rejects unauthenticated requests before parsing input or acquiring resources', async () => {
    const f = fixture();
    const handler = createHostedRequestHandler({ ...f.options, authenticate: async () => null });
    const result = await handler(request());
    expect(result.status).toBe(401);
    expect(f.parse).not.toHaveBeenCalled();
    expect(f.open).not.toHaveBeenCalled();
  });

  it('does not leak authentication or malformed-argument errors or request canaries', async () => {
    const canary = 'CANARY_secret_credentials_arguments';
    const f = fixture();
    const failedAuth = createHostedRequestHandler({
      ...f.options,
      authenticate: async () => {
        throw new Error(canary);
      },
    });
    const authResponse = await failedAuth(request());
    expect(authResponse.status).toBe(503);
    const failedInput = createHostedRequestHandler({
      ...f.options,
      parse: async () => {
        throw new Error(canary);
      },
    });
    const parseResponse = await failedInput(request());
    expect(parseResponse.status).toBe(400);
    expect(
      JSON.stringify(f.logs) + (await authResponse.text()) + (await parseResponse.text()),
    ).not.toContain(canary);
    expect(f.logs).toEqual([{ code: 'authentication_failed' }, { code: 'input_rejected' }]);
  });

  it('returns a continuation only for a durable waiting state and exact identity', async () => {
    const f = fixture({ observe: async () => ({ ...observation, status: 'waiting' }) });
    const result = await f.handler(request());
    const body = await result.json();
    expect(result.status).toBe(202);
    expect(body).toEqual({
      status: 'waiting',
      ...binding,
      recordRevision: 3,
      continuation: { ...binding, recordRevision: 3 },
    });
    expect(body).not.toHaveProperty('result');
  });

  it('does not offer continuation for a parked run with an unresolved effect receipt', async () => {
    const f = fixture({
      observe: async () => ({ ...observation, status: 'waiting', effects: 'uncertain' }),
    });
    const result = await f.handler(request());
    expect(result.status).toBe(503);
    const body = await result.json();
    expect(body).toMatchObject({ status: 'uncertain', reason: 'effect_outcome_unconfirmed' });
    expect(body).not.toHaveProperty('continuation');
  });

  it.each(['running', 'blocked'] as const)(
    'does not automatically replay or continue %s work',
    async (status) => {
      const f = fixture({ observe: async () => ({ ...observation, status }) });
      const result = await f.handler(request());
      const body = await result.json();
      expect(result.status).toBe(status === 'running' ? 503 : 409);
      expect(body).not.toHaveProperty('continuation');
      expect(body.nextAction).toBe('inspect_durable_state');
      expect(f.session.execute).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    { actorId: 'actor-b' },
    { activationVersion: 'new-activation' },
    { runId: 'another-run' },
    { recordRevision: 0 },
  ])('refuses observed actor/activation/run/revision mismatch: %j', async (mismatch) => {
    const f = fixture({ observe: async () => ({ ...observation, ...mismatch }) });
    const result = await f.handler(request());
    expect(result.status).toBe(503);
    expect(await result.json()).toMatchObject({
      status: 'uncertain',
      reason: 'durable_identity_unconfirmed',
    });
    expect(f.session.dispose).toHaveBeenCalledOnce();
  });

  it('never starts work with a deletion lease or another actor lease', async () => {
    const f = fixture({ lease: { ...lease, purpose: 'deletion' } });
    expect((await f.handler(request())).status).toBe(503);
    expect(f.session.execute).not.toHaveBeenCalled();
    expect(f.session.coordination.release).toHaveBeenCalledWith(f.session.lease);
    expect(f.session.dispose).toHaveBeenCalledOnce();
  });

  it('fences timed-out work, observes uncertainty, and never reports effect cancellation', async () => {
    let released = false;
    let lateWriteRejected = false;
    const f = fixture({
      coordination: {
        release: async () => {
          released = true;
        },
      },
      execute: async (ctx) => {
        await delay(35);
        expect(ctx.signal.aborted).toBe(true);
        lateWriteRejected = released;
      },
      observe: async () => ({ ...observation, status: 'running' }),
    });
    const handler = createHostedRequestHandler({ ...f.options, workMs: 10 });
    const result = await handler(request());
    expect(result.status).toBe(503);
    expect(await result.json()).toEqual({
      status: 'uncertain',
      reason: 'effect_outcome_unconfirmed',
      cleanup: 'complete',
      nextAction: 'inspect_durable_state',
    });
    expect(released).toBe(true);
    await delay(45);
    expect(lateWriteRejected).toBe(true);
    expect(f.logs).toContainEqual({ code: 'budget_expired' });
  });

  it('keeps a confirmed commit truthful even when execution throws afterwards', async () => {
    const f = fixture({
      execute: async () => {
        throw new Error('CANARY_provider_secret');
      },
    });
    const result = await f.handler(request());
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ status: 'completed', ...binding });
    expect(f.logs).toEqual([{ code: 'work_failed' }]);
  });

  it('does not misreport a command conflict as replay success because an older run completed', async () => {
    const f = fixture({
      execute: async () => {
        throw new HostedRequestRefusal('HOSTED_IDEMPOTENCY_CONFLICT');
      },
    });
    const result = await f.handler(request());
    expect(result.status).toBe(409);
    expect(await result.json()).toEqual({ status: 'refused', code: 'HOSTED_IDEMPOTENCY_CONFLICT' });
    expect(f.session.observe).not.toHaveBeenCalled();
    expect(f.session.dispose).toHaveBeenCalledOnce();
  });

  it('fails closed on release or database observation loss without raw driver payloads', async () => {
    const canary = 'CANARY_driver_password';
    const f = fixture({
      coordination: {
        release: async () => {
          throw new Error(canary);
        },
      },
    });
    const result = await f.handler(request());
    expect(result.status).toBe(503);
    expect(f.session.observe).not.toHaveBeenCalled();
    expect((await result.text()) + JSON.stringify(f.logs)).not.toContain(canary);
    expect(f.logs).toEqual([{ code: 'release_failed' }]);
    expect(f.session.dispose).toHaveBeenCalledOnce();
  });

  it('marks cleanup unconfirmed when cleanup exceeds the settlement reserve', async () => {
    const f = fixture({
      dispose: async () => {
        await delay(60);
      },
    });
    const handler = createHostedRequestHandler({ ...f.options, settlementMs: 10 });
    const result = await handler(request());
    expect(result.status).toBe(503);
    expect(await result.json()).toMatchObject({
      status: 'uncertain',
      cleanup: 'unconfirmed',
      reason: 'settlement_unconfirmed',
    });
    await delay(70);
  });

  it('releases and closes a late-opening session without executing it', async () => {
    const f = fixture();
    const handler = createHostedRequestHandler({
      ...f.options,
      workMs: 10,
      open: async () => {
        await delay(35);
        return f.session;
      },
    });
    const result = await handler(request());
    expect(result.status).toBe(503);
    expect(await result.json()).toMatchObject({ cleanup: 'unconfirmed' });
    await delay(45);
    expect(f.session.execute).not.toHaveBeenCalled();
    expect(f.session.coordination.release).toHaveBeenCalledOnce();
    expect(f.session.dispose).toHaveBeenCalledOnce();
  });

  it('handles a request already aborted without opening anything', async () => {
    const f = fixture();
    const signal = AbortSignal.abort();
    expect((await f.handler(new Request('https://example.test', { signal }))).status).toBe(503);
    expect(f.auth).not.toHaveBeenCalled();
    expect(f.open).not.toHaveBeenCalled();
  });
});

describe('bounded input and trusted server environment', () => {
  it('reads a bounded valid JSON body and rejects over-budget bytes and malformed UTF-8', async () => {
    expect(await readHostedJson(request())).toEqual({});
    await expect(
      readHostedJson(new Request('https://example.test', { method: 'POST', body: '123456' }), 5),
    ).rejects.toThrow('HOSTED_BODY_TOO_LARGE');
    await expect(
      readHostedJson(
        new Request('https://example.test', { method: 'POST', body: new Uint8Array([0xff]) }),
      ),
    ).rejects.toThrow('HOSTED_BODY_INVALID');
  });
  it('keeps credentials server-side and rejects TLS downgrade parameters without echoing values', () => {
    const env = {
      VICT_DATABASE_URL: 'postgresql://user:CANARY_secret@db.example.test/owned',
      VICT_STORAGE_NAMESPACE: 'records',
    };
    const parsed = readHostedEnvironment(env);
    expect(parsed.tls).toEqual({});
    expect(parsed.poolMax).toBe(2);
    for (const suffix of ['?sslmode=disable', '?sslmode=require', '?sslrootcert=CANARY_secret']) {
      try {
        readHostedEnvironment({ ...env, VICT_DATABASE_URL: env.VICT_DATABASE_URL + suffix });
        throw new Error('did not reject');
      } catch (error) {
        expect(String(error)).toContain('HOSTED_TLS_REQUIRED');
        expect(String(error)).not.toContain('CANARY_secret');
      }
    }
    expect(() =>
      readHostedEnvironment({ ...env, VICT_STORAGE_NAMESPACE: 'public; drop schema' }),
    ).toThrow('HOSTED_NAMESPACE_INVALID');
    expect(() => readHostedEnvironment({ ...env, VICT_POOL_MAX: '1000' })).toThrow(
      'HOSTED_POOL_INVALID',
    );
    expect(() => readHostedEnvironment({ ...env, VICT_WORK_MS: 'Infinity' })).toThrow(
      'HOSTED_BUDGET_INVALID',
    );
  });
  it('provides only bounded Vercel configuration, with no automatic cron or provisioning', () => {
    expect(createVercelNodeConfiguration()).toEqual({
      $schema: 'https://openapi.vercel.sh/vercel.json',
      functions: { 'api/**/*.ts': { maxDuration: 60 } },
    });
    expect(
      VERCEL_HOBBY_NODE_PROFILE.workMs +
        VERCEL_HOBBY_NODE_PROFILE.settlementMs +
        VERCEL_HOBBY_NODE_PROFILE.responseReserveMs,
    ).toBe(60_000);
    expect(() => validateVercelNodeBudget({ workMs: 240_000, settlementMs: 10_000 })).toThrow(
      'HOSTED_VERCEL_BUDGET_INVALID',
    );
    expect(() => validateVercelNodeBudget(VERCEL_HOBBY_NODE_PROFILE)).not.toThrow();
    expect(createVercelDailyCron('/api/maintenance', 4, 30)).toEqual({
      path: '/api/maintenance',
      schedule: '30 4 * * *',
    });
    expect(() => createVercelDailyCron('/api/maintenance', 24)).toThrow('HOSTED_CRON_INVALID');
    expect(() => createVercelNodeConfiguration('../api/**')).toThrow(
      'HOSTED_FUNCTION_PATH_INVALID',
    );
  });
});
