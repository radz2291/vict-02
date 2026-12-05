import { afterEach, expect, it } from 'vitest';
import { runVictCli } from '@victframework/cli';
import type { DraftOperatorPort } from '../src/index.js';
import { bearer, get, httpFixture, post, operatorToken, userToken } from './fixtures.js';

const endpointPath = '/vict/v1/draft/operator/';
const request = { structuralKey: '["app.proof","surface","s.home","sa.summarize"]', position: 1 };
const handle = 'draft-fixture-offer';
const preview = {
  proposalHandle: handle,
  draftRevision: 1,
  fromIndex: 3,
  toIndex: 1,
  candidateApplicationVersion: 'a1_proof',
};
const applied = { status: 'applied' as const, draftRevision: 2, editDigest: 'a'.repeat(64) };
const unsafeMarker = 'proof-only-value-that-must-not-echo';
const open: Array<Awaited<ReturnType<typeof httpFixture>>> = [];
afterEach(async () => {
  for (const fixture of open.splice(0)) await fixture.close();
});

async function fixture(operator?: DraftOperatorPort) {
  const candidate = await httpFixture(operator);
  open.push(candidate);
  return candidate;
}

it('registers no draft capability on a stock server', async () => {
  const { port } = await fixture();
  for (const verb of ['propose', 'bind', 'check', 'apply']) {
    const result = await post(port, endpointPath + verb, { payload: request }, bearer(userToken()));
    expect(result).toEqual({ status: 404, body: { ok: false, code: 'VICT_HTTP_ROUTE_UNKNOWN' } });
  }
});

it('authenticates and scope-checks before dispatch; refuses open payloads and unsupported verbs', async () => {
  let calls = 0;
  const port = (
    await fixture({
      async propose() {
        calls++;
        return { ok: true, data: preview };
      },
      async check() {
        calls++;
        return { ok: true, data: preview };
      },
      async apply() {
        calls++;
        return { ok: true, data: applied };
      },
    })
  ).port;
  const noToken = await post(port, endpointPath + 'propose', { payload: request });
  expect(noToken.status).toBe(401);
  const operator = await post(
    port,
    endpointPath + 'apply',
    { payload: { proposalHandle: handle } },
    bearer(operatorToken()),
  );
  expect(operator).toEqual({ status: 403, body: { ok: false, code: 'VICT_DRAFT_DENIED' } });
  const authenticated = bearer(userToken());
  for (const [verb, payload] of [
    ['propose', { ...request, actorId: unsafeMarker }],
    ['propose', { ...request, position: '1' }],
    ['propose', { ...request, position: 65536 }],
    ['check', { proposalHandle: handle, roles: [unsafeMarker] }],
    ['apply', { proposalHandle: handle, targetId: unsafeMarker }],
  ] as const) {
    const result = await post(port, endpointPath + verb, { payload }, authenticated);
    expect(result).toEqual({ status: 400, body: { ok: false, code: 'VICT_DRAFT_INVALID' } });
  }
  const topLevel = await post(
    port,
    endpointPath + 'propose',
    { payload: request, command: unsafeMarker },
    authenticated,
  );
  expect(topLevel.status).toBe(400);
  expect(JSON.stringify(topLevel.body)).not.toContain(unsafeMarker);
  const method = await get(port, endpointPath + 'apply', authenticated);
  expect(method.status).toBe(405);
  expect(calls).toBe(0);
});

it('runs real CLI and HTTP with server identity, a closed result, and a distinct apply', async () => {
  const calls: unknown[] = [];
  const port = (
    await fixture({
      async propose(actor, change) {
        calls.push(['propose', actor.actorId, change]);
        return { ok: true, data: { ...preview, private: unsafeMarker } };
      },
      async check(actor, proposalHandle) {
        calls.push(['check', actor.actorId, proposalHandle]);
        return proposalHandle === handle
          ? { ok: true, data: preview }
          : { ok: false, code: 'VICT_DRAFT_NOT_FOUND' };
      },
      async apply(actor, proposalHandle, signal) {
        calls.push(['apply', actor.actorId, proposalHandle, signal.aborted]);
        return { ok: true, data: applied };
      },
    })
  ).port;

  async function cli(...argv: string[]) {
    const out: string[] = [];
    const err: string[] = [];
    const exit = await runVictCli(
      ['draft', ...argv, '--json'],
      {
        stdout: (line) => out.push(line),
        stderr: (line) => err.push(line),
      },
      { endpoint: 'http://127.0.0.1:' + port, token: userToken().slice('Bearer '.length) },
    );
    expect(err).toEqual([]);
    expect(out).toHaveLength(1);
    return { exit, json: JSON.parse(out[0]!) as unknown };
  }

  expect(await cli('apply', handle, '--actorId', unsafeMarker)).toEqual({
    exit: 1,
    json: { ok: false, command: 'draft', error: 'INVALID_DRAFT_ARGUMENTS' },
  });
  expect(await cli('propose', request.structuralKey, String(request.position))).toEqual({
    exit: 0,
    json: { ok: true, command: 'draft propose', data: preview },
  });
  expect(await cli('check', handle)).toEqual({
    exit: 0,
    json: { ok: true, command: 'draft check', data: preview },
  });
  expect(await cli('check', 'unknown-fixture-handle')).toEqual({
    exit: 2,
    json: { ok: false, command: 'draft check', error: 'VICT_DRAFT_NOT_FOUND' },
  });
  expect(calls).toEqual([
    ['propose', 'actor-user', request],
    ['check', 'actor-user', handle],
    ['check', 'actor-user', 'unknown-fixture-handle'],
  ]);
  expect(await cli('apply', handle)).toEqual({
    exit: 0,
    json: { ok: true, command: 'draft apply', data: applied },
  });
  expect(calls.at(-1)).toEqual(['apply', 'actor-user', handle, false]);
});

it('maps proposal refusals and host failures without echoing raw data', async () => {
  const { port } = await fixture({
    async propose() {
      throw Error(unsafeMarker);
    },
    async check() {
      return { ok: false, code: 'VICT_DRAFT_STALE' };
    },
    async apply() {
      return { ok: true, data: { ...applied, editDigest: unsafeMarker } };
    },
  });
  const headers = bearer(userToken());
  const proposes = await post(port, endpointPath + 'propose', { payload: request }, headers);
  const checks = await post(
    port,
    endpointPath + 'check',
    { payload: { proposalHandle: handle } },
    headers,
  );
  const applies = await post(
    port,
    endpointPath + 'apply',
    { payload: { proposalHandle: handle } },
    headers,
  );
  expect(proposes).toEqual({ status: 503, body: { ok: false, code: 'VICT_DRAFT_UNAVAILABLE' } });
  expect(checks).toEqual({ status: 409, body: { ok: false, code: 'VICT_DRAFT_STALE' } });
  expect(applies).toEqual({ status: 503, body: { ok: false, code: 'VICT_DRAFT_UNAVAILABLE' } });
});

it('keeps binding hidden unless separately opted in and carries only a closed prepared binding', async () => {
  const calls: unknown[] = [];
  const reorderOnly = await fixture({
    async propose() {
      return { ok: true, data: preview };
    },
    async check() {
      return { ok: true, data: preview };
    },
    async apply() {
      return { ok: true, data: applied };
    },
  });
  const bindingKey = '["app.synthetic","observer","g.worker","observe"]';
  const bindingRevision = '1-offline-fixture';
  const bindingRequest = { structuralKey: bindingKey, bindingRevision };
  const bindingPreview = {
    kind: 'binding' as const,
    proposalHandle: handle,
    draftRevision: 1,
    fromBindingRevision: '1-unavailable',
    toBindingRevision: bindingRevision,
    candidateApplicationVersion: 'a1_proof',
    candidateReleaseVersion: 'r1_exact_candidate',
  };
  const headers = bearer(userToken());
  expect(
    await post(reorderOnly.port, endpointPath + 'bind', { payload: bindingRequest }, headers),
  ).toEqual({
    status: 404,
    body: { ok: false, code: 'VICT_HTTP_ROUTE_UNKNOWN' },
  });

  const bound = await fixture({
    async propose() {
      return { ok: true, data: preview };
    },
    async bind(actor, request) {
      calls.push(['bind', actor.actorId, request]);
      return { ok: true, data: { ...bindingPreview, private: unsafeMarker } };
    },
    async check(actor, proposalHandle) {
      calls.push(['check', actor.actorId, proposalHandle]);
      return { ok: true, data: bindingPreview };
    },
    async apply(actor, proposalHandle) {
      calls.push(['apply', actor.actorId, proposalHandle]);
      return { ok: true, data: applied };
    },
  });
  expect(
    await post(
      bound.port,
      endpointPath + 'bind',
      { payload: bindingRequest },
      bearer(operatorToken()),
    ),
  ).toEqual({
    status: 403,
    body: { ok: false, code: 'VICT_DRAFT_DENIED' },
  });
  expect(
    await post(
      bound.port,
      endpointPath + 'bind',
      { payload: { ...bindingRequest, permissions: [unsafeMarker] } },
      headers,
    ),
  ).toEqual({
    status: 400,
    body: { ok: false, code: 'VICT_DRAFT_INVALID' },
  });
  expect(calls).toEqual([]);

  async function cli(...args: string[]) {
    const out: string[] = [];
    const exit = await runVictCli(
      ['draft', ...args, '--json'],
      {
        stdout: (line) => out.push(line),
        stderr: () => {},
      },
      { endpoint: 'http://127.0.0.1:' + bound.port, token: userToken().slice('Bearer '.length) },
    );
    return { exit, json: JSON.parse(out[0]!) as unknown };
  }
  expect(await cli('bind', bindingKey, bindingRevision)).toEqual({
    exit: 0,
    json: { ok: true, command: 'draft bind', data: bindingPreview },
  });
  expect(await cli('bind', bindingKey, 'other-revision')).toEqual({
    exit: 2,
    json: { ok: false, command: 'draft bind', error: 'VICT_DRAFT_UNAVAILABLE' },
  });
  expect(await cli('check', 'other-handle')).toEqual({
    exit: 2,
    json: { ok: false, command: 'draft check', error: 'VICT_DRAFT_UNAVAILABLE' },
  });
  expect(await cli('check', handle)).toEqual({
    exit: 0,
    json: { ok: true, command: 'draft check', data: bindingPreview },
  });
  expect(calls).not.toContainEqual(['apply', 'actor-user', handle]);
  expect(await cli('apply', handle)).toEqual({
    exit: 0,
    json: { ok: true, command: 'draft apply', data: applied },
  });
  expect(calls[0]).toEqual(['bind', 'actor-user', bindingRequest]);
  expect(calls.at(-1)).toEqual(['apply', 'actor-user', handle]);
});
