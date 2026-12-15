import assert from 'node:assert/strict';
import test from 'node:test';
import { appendSettledGuardedToolTurn } from '../src/guarded-completion.ts';

const threadId = 'fictional-thread';
const resourceId = 'vict-actor-fictional';
const user = Object.freeze({ id: 'u1', role: 'user', threadId, resourceId });
const assistant = Object.freeze({ id: 'a1', role: 'assistant', threadId, resourceId });
const options = (patch = {}) => ({threadId, resourceId, users: [user], assistants: [assistant], ...patch});

test('writes one ordered native batch, and allows an exact input-only completion', async () => {
  const calls = [];
  const memory = { async saveMessages(request) { calls.push(request); } };
  await appendSettledGuardedToolTurn(options({memory}));
  assert.deepEqual(calls, [{messages: [user, assistant]}]);
  await appendSettledGuardedToolTurn(options({memory, assistants: []}));
  assert.deepEqual(calls, [{messages: [user, assistant]}, {messages: [user]}]);
});

test('never writes duplicate IDs, wrong scope, roles or input count', async () => {
  let writes = 0;
  const memory = { async saveMessages() { writes++; } };
  const invalid = [
    {users: []}, {users: [user, {...user, id: 'u2'}]}, {users: [{...user, role:'assistant'}]},
    {assistants: [{...assistant, id:'u1'}]}, {assistants:[assistant, assistant]},
    {assistants: [{...assistant, id:''}]}, {assistants: [{...assistant, role:'tool'}]},
    {users: [{...user, threadId:'foreign'}]}, {assistants: [{...assistant, resourceId:'foreign'}]},
    {memory: undefined},
  ];
  for (const patch of invalid) {
    await assert.rejects(appendSettledGuardedToolTurn(options({memory, ...patch})), /VICT_AGENT_GUARDED_APPEND_REJECTED/);
  }
  assert.equal(writes, 0);
});

test('honors cancellation before the native write and does not retry a rejected write', async () => {
  let writes = 0;
  const expected = new Error('fixture-cancelled');
  const ac = new AbortController();
  ac.abort(expected);
  const memory = { async saveMessages() { writes++; throw Error('fixture-store-failure'); } };
  await assert.rejects(appendSettledGuardedToolTurn(options({memory, signal: ac.signal})), expected);
  assert.equal(writes, 0);
  await assert.rejects(appendSettledGuardedToolTurn(options({memory})), /fixture-store-failure/);
  assert.equal(writes, 1);
});
