import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
const map = 'http://127.0.0.1:' + process.env.CF03_MAP_PORT;
const fixture = 'http://127.0.0.1:' + process.env.CF03_MAP_PROOF_PORT + '/trusted-fixture';
const artifacts = process.env.CF03_MAP_EVIDENCE_DIR;
if (artifacts) await mkdir(artifacts, { recursive: true });
const doc = () => fetch(map + '/api/map/structure').then((r) => r.json());
const trusted = async (kind, fields = {}) => {
  const res = await fetch(fixture, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + process.env.CF03_MAP_PROOF_KEY,
    },
    body: JSON.stringify({ kind, ...fields }),
  });
  assert.equal(res.status, 200, 'Trusted fixture failed: ' + kind);
  return res.json();
};
const negative = async (url, init, status) => assert.equal((await fetch(url, init)).status, status);
await negative(map + '/api/actions', { method: 'POST' }, 405);
await negative(
  map + '/api/map/structure',
  { headers: { Origin: 'http://untrusted.invalid' } },
  403,
);
await negative(fixture, { method: 'POST' }, 403);
await negative(map + '/fixture.ts', {}, 403);
await negative(map + '/vite.config.ts', {}, 403);
const tab = await fetch('http://127.0.0.1:' + process.env.CF03_MAP_CDP_PORT + '/json/list')
  .then((r) => r.json())
  .then((items) => items.find((x) => x.type === 'page'));
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});
let seq = 0;
const browserErrors = [];
ws.addEventListener('message', (e) => {
  const msg = JSON.parse(e.data);
  if (msg.method === 'Runtime.exceptionThrown')
    browserErrors.push(
      msg.params.exceptionDetails.description ??
        msg.params.exceptionDetails.exception?.description ??
        msg.params.exceptionDetails.text,
    );
});
const call = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    const listener = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.id !== id) return;
      ws.removeEventListener('message', listener);
      if (msg.error) reject(Error(msg.error.message));
      else resolve(msg.result);
    };
    ws.addEventListener('message', listener);
    ws.send(JSON.stringify({ id, method, params }));
  });
const value = async (expression) => {
  const reply = await call('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  });
  if (reply.exceptionDetails) throw Error(JSON.stringify(reply.exceptionDetails));
  return reply.result.value;
};
async function wait(expression) {
  for (let i = 0; i < 150; i++) {
    if (await value(expression).catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw Error(
    'Browser expectation failed: ' + expression + '\n' + (await value('document.body.innerText')),
  );
}
const click = (button) =>
  value(
    `[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(button)}).click()`,
  );
const outline = (id) =>
  value(`document.querySelector(${JSON.stringify('[data-outline="' + id + '"]')}).click()`);
const seen = (selector, content) =>
  wait(
    `document.querySelector(${JSON.stringify(selector)})?.textContent.includes(${JSON.stringify(content)})`,
  );
const look = async (id, expected) => {
  await value(
    "document.querySelector('#attempt').focus();document.querySelector('#attempt').select()",
  );
  await call('Input.insertText', { text: id });
  await click('Look up receipt');
  await wait(`document.querySelector('[data-receipt="${expected}"]')`);
};
async function screen(name) {
  if (artifacts) {
    const { data } = await call('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: false,
    });
    await writeFile(join(artifacts, name + '.png'), Buffer.from(data, 'base64'));
  }
}
try {
  await call('Runtime.enable');
  await call('Emulation.setDeviceMetricsOverride', {
    width: 1460,
    height: 1010,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await call('Page.navigate', { url: map + '/' });
  await seen('[data-freshness]', 'Fresh');
  await click('Revision details');
  const a = await trusted('capture');
  assert.equal(a.schedule.intervalSeconds, 3600);
  await seen('[data-generation]', a.generation);
  await outline('shift.edit-desk');
  const framed = `(() => {
    const node = document.querySelector('.structure-canvas .svelte-flow__node.selected')?.getBoundingClientRect();
    const canvas = document.querySelector('.structure-canvas')?.getBoundingClientRect();
    return node && canvas && node.width >= 170 && Math.abs(node.x + node.width / 2 - canvas.x - canvas.width / 2) < 45 &&
      Math.abs(node.y + node.height / 2 - canvas.y - canvas.height / 2) < 45;
  })()`;
  await wait(framed);
  await value('document.querySelector(\'button[aria-label="Fit all"]\').click()');
  await wait(
    "document.querySelector('.structure-canvas .svelte-flow__node.selected')?.getBoundingClientRect().width < 145",
  );
  await outline('shift.edit-desk');
  await wait(framed);
  await seen('[data-purpose]', 'Save the current shift status');
  await seen('[data-source-location]', 'declarations/desk.yaml:');
  await click('Revision details');
  await click('Open source location');
  await seen('[data-open-source]', 'declarations/desk.yaml, lines 19');
  await seen('[data-open-source]', 'Authored purpose · line');
  await seen('[data-source-excerpt]', "'action:shift.edit-desk': Save the current shift status");
  await screen('06-open-source-location');
  await click('Close location');
  await click('Compare revisions');
  await seen('[data-interval-diff]', '3,600 seconds → 60 seconds');
  await seen('.comparison', 'Selected: hourly baseline');
  await seen('.comparison', 'base app version is unchanged');
  await click('Compare revisions');
  await click('Revision details');
  const act = await trusted('act');
  await look(act.attemptId, 'denied');
  await call('Network.setCookie', {
    name: 'cf03_map_receipt',
    value: process.env.CF03_MAP_RECEIPT_KEY,
    url: map,
    httpOnly: true,
    sameSite: 'Strict',
    path: '/api/map/attempt',
  });
  await look(act.attemptId, 'observed');
  await seen('[data-receipt]', 'acknowledged');
  await seen('[data-receipt]', 'not applicable to this direct action');
  await look('known-but-absent', 'absent');
  await look(act.attemptId, 'observed');
  await click('Revision details');
  await value("document.querySelector('.detail').scrollTop=0;window.scrollTo(0,0)");
  await screen('01-shift-action');
  await outline('shift.follow-up-timer');
  const tick = await trusted('tick', { at: '2026-12-06T12:00:00.000Z' });
  await look(tick.attemptId, 'observed');
  await seen('[data-receipt]', 'Workflow run: completed');
  await wait(
    'document.querySelector(\'[data-related="shift.run-follow-up"][data-relation=triggers]\')',
  );
  await seen('[data-receipt]', 'Provider effect: uncertain');
  await value("document.querySelector('.detail').scrollTop=0;window.scrollTo(0,0)");
  await screen('02-scheduled-workflow');
  await outline('shift.run-follow-up');
  await look(tick.attemptId, 'unavailable');
  const live = await doc();
  assert.equal(live.layers.installed.generation, a.generation);
  const trigger = live.entities.find(
    (e) => e.kind === 'trigger' && e.localId === 'shift.follow-up-timer',
  );
  const scheduleAction = live.entities.find(
    (e) => e.kind === 'action' && e.localId === 'shift.run-follow-up',
  );
  assert.ok(
    live.relations.some(
      (r) => r.kind === 'triggers' && r.from === trigger.key && r.to === scheduleAction.key,
    ),
  );
  assert.ok(!JSON.stringify(live).includes('SYNTHETIC_RECORD_MUST_NOT_REACH_MAP'));
  assert.ok(!JSON.stringify(live).includes('runId'));
  assert.ok(!JSON.stringify(live).includes('/workspace/'));
  const sourceUrl = (stamp, subject) =>
    map +
    '/api/map/source?' +
    new URLSearchParams({ generation: stamp.generation, digest: stamp.digest, subject });
  const currentSource = await fetch(sourceUrl(a, scheduleAction.key)).then((r) => r.json());
  assert.deepEqual(Object.keys(currentSource).sort(), [
    'excerpt',
    'location',
    'name',
    'purpose',
    'state',
  ]);
  assert.equal(currentSource.location.file, 'declarations/follow-up.yaml');
  assert.ok(!JSON.stringify(currentSource).includes('intervalSeconds:'));
  const triggerLocationA = await fetch(sourceUrl(a, trigger.key)).then((r) => r.json());
  assert.match(triggerLocationA.excerpt.text, /^    intervalSeconds: 3600$/);
  assert.ok(triggerLocationA.excerpt.line > triggerLocationA.location.line);
  await negative(sourceUrl(a, '/etc/passwd'), {}, 409);
  await trusted('source', { value: 'nonmatching' });
  await negative(sourceUrl(a, scheduleAction.key), {}, 409);
  await click('Refresh snapshot');
  await seen('[data-source-state]', 'Unavailable');
  await trusted('source', { value: 'draft' });
  await click('Refresh snapshot');
  await seen('[data-layer="draft"]', 'Available');
  await seen('[data-source-state]', 'Unavailable');
  await negative(sourceUrl(a, scheduleAction.key), {}, 409);
  await trusted('source', { value: 'absent' });
  await click('Refresh snapshot');
  await seen('[data-layer="saved"]', 'Unavailable');
  await trusted('source', { value: 'saved' });
  await trusted('retain', { enabled: true });
  const b = await trusted('select', { source: 'changed' });
  assert.notEqual(b.generation, a.generation);
  await negative(sourceUrl(a, scheduleAction.key), {}, 409);
  await click('Refresh snapshot');
  await seen('[data-freshness]', 'Stale');
  await seen('[data-layer="installed"]', 'Stale');
  await screen('03-retained-stale');
  await trusted('retain', { enabled: false });
  await click('Refresh snapshot');
  await click('Revision details');
  await seen('[data-generation]', b.generation);
  await seen('[data-freshness]', 'Fresh');
  const newStamp = await trusted('capture');
  assert.equal(newStamp.schedule.intervalSeconds, 60);
  await negative(sourceUrl(a, scheduleAction.key), {}, 409);
  const currentNewSource = await fetch(sourceUrl(newStamp, scheduleAction.key)).then((r) =>
    r.json(),
  );
  assert.equal(currentNewSource.state, 'available');
  const newTriggerLocation = await fetch(sourceUrl(newStamp, trigger.key)).then((r) => r.json());
  assert.equal(newTriggerLocation.excerpt.text, '    intervalSeconds: 60');
  await outline('shift.follow-up-timer');
  await click('Open source location');
  await seen('[data-source-excerpt]', 'intervalSeconds: 60');
  await screen('08-open-selected-schedule-scalar');
  await click('Close location');
  await click('Revision details');
  await click('Compare revisions');
  await seen('[data-interval-diff]', '3,600 seconds → 60 seconds');
  await seen('.comparison', 'Selected: one-minute revision');
  const compare = await fetch(
    map +
      '/api/map/compare?' +
      new URLSearchParams({ generation: newStamp.generation, digest: newStamp.digest }),
  ).then((r) => r.json());
  assert.equal(compare.saved.appVersion, compare.draft.appVersion);
  assert.notEqual(compare.saved.sourceDigest, compare.draft.sourceDigest);
  assert.equal(compare.draft.sourceDigest, compare.selected.sourceDigest);
  assert.equal(compare.selected.releaseVersion, newStamp.release);
  await screen('07-compare-revisions');
  await outline('shift.edit-desk');
  await look(act.attemptId, 'unavailable');

  await click('UI-only fixture');
  await seen('[data-ui-only]', 'not applicable');
  assert.equal(await value("document.querySelector('#attempt')===null"), true);
  await wait("document.querySelector('[data-canvas=graph] .structured-source-node')");
  const inventory = () =>
    value(
      `[...document.querySelectorAll('.canvas .structured-source-node')].map(e=>({text:e.innerText,icon:!!e.querySelector('svg'),ports:[...e.querySelectorAll('.port-control')].map(p=>p.getAttribute('aria-label'))})).sort((a,b)=>a.text.localeCompare(b.text))`,
    );
  const graph = await inventory();
  const edgeInventory = () =>
    value(
      `[...document.querySelectorAll('.canvas .svelte-flow__edge')].map(e=>e.getAttribute('data-id')).sort()`,
    );
  const graphEdges = await edgeInventory();
  assert.ok(graphEdges.length >= 5);
  const traceFromPort = async () => {
    await value(
      'document.querySelector(\'.canvas [aria-label^="Select outgoing Slot connections"]\').focus()',
    );
    await call('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
    });
    await call('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
    });
    await wait("document.querySelector('.canvas .vict-structure-edge.traced')");
    await seen('[data-detail]', 'slot');
    return value(
      `[...document.querySelectorAll('.canvas .vict-structure-edge.traced')].map(e=>e.closest('.svelte-flow__edge')?.getAttribute('data-id')).sort()`,
    );
  };
  assert.ok(
    graph.length >= 5 &&
      graph.some((card) => card.ports.length > 0) &&
      graph.every((card) => card.icon),
  );
  await outline('canvas');
  await wait("document.querySelector('[data-occurrence]')");
  const occurrence = await value("document.querySelector('[data-occurrence]').textContent");
  await wait(framed);
  await screen('04-ui-only-app-map');
  const graphTrace = await traceFromPort();
  await outline('canvas');
  await click('Designer comparison');
  await wait("document.querySelector('[data-canvas=designer] .structured-source-node')");
  await value(
    "document.querySelector('[data-canvas=designer] .node-group-toggle[aria-expanded=false]')?.click()",
  );
  await wait(
    "document.querySelectorAll('[data-canvas=designer] .structured-source-node').length >= 6",
  );
  assert.deepEqual(await inventory(), graph);
  assert.deepEqual(await edgeInventory(), graphEdges);
  await seen('[data-occurrence]', occurrence);
  await screen('05-designer-structure');
  assert.deepEqual(await traceFromPort(), graphTrace);
  assert.deepEqual(browserErrors, []);
  console.log(
    JSON.stringify({
      result: 'PASS',
      original: a.generation,
      changed: b.generation,
      designerCards: graph.length,
    }),
  );
} finally {
  ws.close();
}
