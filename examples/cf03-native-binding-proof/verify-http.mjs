import assert from 'node:assert/strict';
const origin = process.env.CF03_RELAY_ORIGIN ?? 'http://127.0.0.1:5272';
const status = async (path, options) => {
  const r = await fetch(origin + path, options);
  return [r.status, await r.json()];
};
const session = async (role) => {
  const r = await fetch(origin + '/api/fixture/session?role=' + role, { method: 'POST' });
  assert.equal(r.status, 200);
  return r.headers.get('set-cookie').split(';')[0];
};
const [init, s] = await status('/api/desk');
assert.equal(init, 200);
assert.deepEqual(s.messages, []);
const send = {
  generation: s.generation,
  actionId: 'relay.send',
  input: { text: 'Roads open', author: 'You', participant: 'user' },
};
const edit = {
  generation: s.generation,
  actionId: 'relay.edit-desk',
  recordId: 'dispatch',
  input: { status: 'Gate open' },
};
const editor = await session('editor'),
  viewer = await session('viewer');
const dispatch = (cookie, request) =>
  status('/api/actions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie },
    body: JSON.stringify(request),
  });
const deniedSend = await dispatch(viewer, send),
  deniedEdit = await dispatch(viewer, edit);
assert.equal(deniedSend[0], 403);
assert.equal(deniedEdit[0], 403);
assert.equal(
  (await dispatch(editor, { ...send, generation: 'stale' }))[1].code,
  'NATIVE_STALE_GENERATION',
);
assert.equal(
  (
    await dispatch(viewer, { ...send, permissions: ['relay.message.send'], actor: 'relay.editor' })
  )[1].code,
  'NATIVE_INVALID_REQUEST',
);
assert.equal(
  (await dispatch(editor, { ...edit, input: { status: '' } }))[1].code,
  'NATIVE_CONTRACT_REJECTED',
);
assert.deepEqual((await status('/api/desk'))[1].messages, []);
assert.equal((await status('/api/desk'))[1].desk.status, 'Awaiting update');
const [sent, sendResult] = await dispatch(editor, send);
console.log('send', JSON.stringify(sendResult));
assert.equal(sent, 200);
assert.equal(sendResult.receipt.runStatus, 'completed');
assert.equal(sendResult.receipt.effect, 'uncertain');
const [edited, editResult] = await dispatch(editor, edit);
console.log('edit', JSON.stringify(editResult));
assert.equal(edited, 200);
assert.equal(editResult.receipt.effect, 'acknowledged');
assert.equal(editResult.receipt.releaseVersion, sendResult.receipt.releaseVersion);
assert.equal(editResult.receipt.generation, sendResult.receipt.generation);
const [captured, structure] = await status('/api/structure');
assert.equal(captured, 200);
const d = structure.artifact;
assert.equal(d.snapshot.origin, 'installed');
const entities = new Map(d.entities.map((e) => [e.key, e]));
const links = d.relations.map((r) => [
  r.kind,
  entities.get(r.from)?.localId,
  entities.get(r.to)?.localId,
]);
assert.ok(links.some((r) => r.join('/') === 'invokes/relay.send/relay.send-workflow'));
assert.ok(links.some((r) => r.join('/') === 'writes/relay.edit-desk/relay_desk'));
assert.equal(
  (await status('/api/receipts/' + sendResult.receipt.runId, { headers: { cookie: viewer } }))[0],
  403,
);
const [read, receipt] = await status('/api/receipts/' + sendResult.receipt.runId, {
  headers: { cookie: editor },
});
assert.equal(read, 200);
assert.equal(receipt.activationVersion, sendResult.receipt.activationVersion);
assert.equal(receipt.status, 'completed');
const [reloaded, after] = await status('/api/desk');
assert.equal(reloaded, 200);
assert.deepEqual(
  after.messages.map((x) => x.text),
  ['Roads open'],
);
assert.equal(after.desk.status, 'Gate open');
console.log(
  JSON.stringify({
    result: 'PASS',
    installedOrigin: d.snapshot.origin,
    generation: sendResult.receipt.generation,
    release: sendResult.receipt.releaseVersion,
    activation: receipt.activationVersion,
    run: receipt.runId,
    viewerDenials: 2,
    staleRefused: true,
    spoofRefused: true,
    malformedRefused: true,
    workflowRows: after.messages.length,
    deskStatus: after.desk.status,
  }),
);
