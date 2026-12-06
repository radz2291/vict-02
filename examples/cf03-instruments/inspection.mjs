import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer as createPort } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'vite';

const root = resolve(import.meta.dirname, '../..');
const dir = await mkdtemp(join(tmpdir(), 'vict-cf03-instruments-'));
const server = await createServer({
  configFile: join(root, 'examples/cf03-app-map/vite.config.ts'),
});
let fixture;
await server.listen();
try {
  const probe = createPort();
  await new Promise((yes) => probe.listen(0, '127.0.0.1', yes));
  const port = probe.address().port;
  await new Promise((yes) => probe.close(yes));
  const secret = randomBytes(24).toString('hex');
  const receiptKey = randomBytes(24).toString('hex');
  const { openFixture } = await server.ssrLoadModule('/fixture.ts');
  const { readAppInspectorBriefing, readAppInspectorTrace } = await server.ssrLoadModule(
    '@victframework/application',
  );
  fixture = await openFixture(join(root, 'examples/cf03-shift-desk'), dir, {
    port,
    secret,
    receiptKey,
  });
  const control = async (body, key = secret) =>
    fetch('http://127.0.0.1:' + port + '/trusted-fixture', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
      body: JSON.stringify(body),
    });
  const confirmed = async (command) => {
    const response = await control(command);
    assert.equal(response.status, 200, JSON.stringify(command));
    return response.json();
  };
  const capture = await confirmed({ kind: 'capture' });
  assert.equal((await control({ kind: 'capture' }, 'wrong')).status, 403);
  const model = await fixture.structural();
  const access = { state: 'allowed', model };
  const briefing = readAppInspectorBriefing(access);
  assert.equal(briefing.state, 'available');
  assert.equal(briefing.source.releaseVersion, capture.release);
  assert.equal(briefing.source.generation, capture.generation);
  assert.equal(briefing.source.structureDigest, capture.digest);
  assert.equal(briefing.source.freshness, 'current');
  assert.equal(briefing.authority.grants, 'not-inferred');
  assert.equal(briefing.authority.dispatch, false);
  assert.equal(briefing.authority.receipts, false);
  const expectedDomains = [
    'ui',
    'routes',
    'actions',
    'resources',
    'contracts',
    'capabilities',
    'workflows',
    'agents',
    'triggers',
    'host-boundaries',
  ];
  assert.deepEqual(
    briefing.domains.map((x) => x.area),
    expectedDomains,
  );
  assert.ok(briefing.domains.every((row) => row.entries.length));
  const select = (kind, localId) => {
    const matches = model.entities.filter((x) => x.kind === kind && x.localId === localId);
    assert.equal(matches.length, 1, kind + ':' + localId);
    return matches[0];
  };
  const mutation = select('action', 'shift.edit-desk');
  const trigger = select('trigger', 'shift.follow-up-timer');
  const follow = select('action', 'shift.run-follow-up');
  const workflow = select('workflow', 'shift.follow-up-workflow');
  const agent = select('agent', 'shift.agent');
  const button = model.relations.find((e) => e.to === mutation.key && e.kind === 'invokes');
  const form = model.relations.find((e) => e.to === mutation.key && e.kind === 'binds');
  const editOwner = briefing.domains
    .find((d) => d.area === 'actions')
    .entries.find((e) => e.key === mutation.key);
  assert.equal(
    editOwner.source.purpose.text,
    'Save the current shift status through the governed desk resource.',
  );
  assert.equal(editOwner.source.span.file, 'declarations/desk.yaml');
  assert.ok(editOwner.source.span.line > 0);
  assert.equal(editOwner.revision, '1');
  const safeTrace = (key, direction, options) =>
    readAppInspectorTrace(access, key, { direction, ...options });
  const downstream = safeTrace(mutation.key, 'downstream');
  assert.ok(downstream.edges.some((e) => e.kind === 'writes' && e.from === mutation.key));
  assert.ok(downstream.details.some((e) => e.key === mutation.key && e.source.state === 'matched'));
  const actionCallers = safeTrace(mutation.key, 'upstream', { depth: 3 });
  assert.ok([button, form].some((e) => e && actionCallers.edges.some(({ key }) => key === e.key)));
  const route = model.entities.find((e) => e.kind === 'route' && e.localId === 'shift.desk');
  const routeTrail = safeTrace(route.key, 'downstream', { depth: 6 });
  assert.ok(routeTrail.nodes.some((n) => n.key === mutation.key));
  const scheduled = safeTrace(trigger.key, 'downstream');
  assert.ok(
    scheduled.edges.some(
      (e) => e.from === trigger.key && e.to === follow.key && e.kind === 'triggers',
    ),
  );
  assert.ok(
    scheduled.edges.some(
      (e) => e.from === follow.key && e.to === workflow.key && e.kind === 'invokes',
    ),
  );
  assert.ok(
    scheduled.edges.some(
      (e) => e.from === workflow.key && e.to === agent.key && e.kind === 'binds',
    ),
  );
  assert.ok(
    scheduled.edges.some(
      (e) =>
        e.kind === 'invokes' &&
        scheduled.nodes.some(
          (n) => n.key === e.to && n.kind === 'capability' && n.localId === 'shift.follow-up',
        ),
    ),
  );
  const impact = safeTrace(workflow.key, 'upstream');
  assert.ok(impact.nodes.some((n) => n.key === trigger.key));
  assert.equal(safeTrace(trigger.key, 'downstream', { depth: 0 }).edges.length, 0);
  for (const [kind, options] of [
    ['depth', { depth: 0 }],
    ['nodes', { nodes: 1 }],
    ['edges', { edges: 0 }],
  ]) {
    assert.ok(safeTrace(trigger.key, 'downstream', options).omittedByLimit[kind] > 0);
  }
  assert.throws(() => safeTrace('looks-like-a-node', 'downstream'));
  assert.throws(() => safeTrace(trigger.key, 'downstream', { depth: 21 }));
  assert.equal(readAppInspectorBriefing({ state: 'denied' }).state, 'denied');
  assert.equal(
    readAppInspectorTrace({ state: 'unavailable' }, trigger.key, { direction: 'downstream' }).state,
    'unavailable',
  );
  const boundary = model.entities.find((e) => e.kind === 'host-boundary');
  const stopped = safeTrace(boundary.key, 'upstream');
  assert.equal(stopped.edges.length, 0);
  assert.deepEqual(stopped.stops, [{ key: boundary.key, reason: 'host-boundary' }]);

  // Use the same native action dispatch and scheduled producer as the qualified app;
  // receipt projection remains separately authorized from both inspection tools.
  const act = await confirmed({ kind: 'act' });
  const tick = await confirmed({ kind: 'tick', at: '2026-12-06T00:00:00.000Z' });
  const unprivileged = { headers: {} };
  const privileged = { headers: { cookie: 'cf03_map_receipt=' + receiptKey } };
  assert.deepEqual(await fixture.attempt(unprivileged, tick.attemptId, trigger.key), {
    state: 'denied',
  });
  const actionResult = await fixture.attempt(privileged, act.attemptId, mutation.key);
  const tickResult = await fixture.attempt(privileged, tick.attemptId, trigger.key);
  assert.equal(actionResult.state, 'observed');
  assert.equal(actionResult.receipt.effect, 'acknowledged');
  assert.equal(tickResult.state, 'observed');
  assert.equal(tickResult.receipt.runStatus, 'completed');
  assert.equal(tickResult.receipt.effect, 'uncertain');
  assert.equal(tickResult.receipt.generation, capture.generation);

  await confirmed({ kind: 'source', value: 'nonmatching' });
  const wrong = readAppInspectorBriefing({ state: 'allowed', model: await fixture.structural() });
  const wrongTimer = wrong.domains
    .find((d) => d.area === 'triggers')
    .entries.find((e) => e.key === trigger.key);
  assert.equal(wrongTimer.source.state, 'unavailable');
  await confirmed({ kind: 'source', value: 'saved' });
  await confirmed({ kind: 'retain', enabled: true });
  await confirmed({ kind: 'select', source: 'changed' });
  const stale = { state: 'allowed', model: await fixture.structural() };
  assert.equal(readAppInspectorBriefing(stale).state, 'stale');
  assert.equal(readAppInspectorTrace(stale, trigger.key, { direction: 'upstream' }).state, 'stale');
  await confirmed({ kind: 'select', source: 'original' });
  assert.equal(
    readAppInspectorBriefing({ state: 'allowed', model: await fixture.structural() }).state,
    'stale',
  );
  await confirmed({ kind: 'retain', enabled: false });
  const again = readAppInspectorBriefing({ state: 'allowed', model: await fixture.structural() });
  assert.equal(again.state, 'available');
  assert.notEqual(again.source.generation, capture.generation);

  const evidence = {
    briefing,
    interactive: { downstream, actionCallers, routeTrail },
    schedule: { downstream: scheduled, upstream: impact },
    stopped,
  };
  const output = JSON.stringify(evidence);
  for (const forbidden of [
    'SYNTHETIC_RECORD_',
    secret,
    receiptKey,
    act.attemptId,
    tick.attemptId,
    dir,
  ])
    assert.ok(!output.includes(forbidden));
  console.log(
    JSON.stringify({
      ok: true,
      scope: 'in-process authorized structure; separate local fixture dispatch and receipt readers',
      evidence,
      adverse: [
        'bad-scope',
        'receipt-denied',
        'wrong-file-digest',
        'stale-ABA',
        'trace-limits',
        'unknown-key',
        'opaque-stop',
      ],
    }),
  );
} finally {
  await fixture?.close();
  await server.close();
  await rm(dir, { recursive: true, force: true });
}
