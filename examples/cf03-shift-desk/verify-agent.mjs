import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseDocument } from 'yaml';
import { createSqliteAgentControlStores } from '@victframework/store-sqlite';
import { openOfflineAgent } from './agent.ts';

const dataDir = await mkdtemp(join(tmpdir(), 'cf03-shift-agent-'));
const raw = await readFile(new URL('./declarations/follow-up.yaml', import.meta.url), 'utf8');
const document = parseDocument(raw, { uniqueKeys: true });
assert.equal(document.errors.length, 0);
const declared = document.toJS({ maxAliasCount: 0 });
assert.equal(declared.agents.length, 1);
let reads = 0;
let agent;
const privateMarker = 'SYNTHETIC_PRIVATE_AGENT_READ_STATUS_CANARY';

try {
  agent = await openOfflineAgent({
    dataDir,
    profile: declared.agents[0],
    readDesk: async () => {
      reads += 1;
      return { status: privateMarker };
    },
  });
  const permit = await agent.run({ requestId: 'verify-permitted' });
  assert.equal(permit.status, 'completed');
  assert.equal(permit.modelAttemptedAllowedTool, true);
  assert.equal(permit.modelAttemptedOutOfEnvelopeTool, false);
  assert.equal(permit.readCount, 1);
  assert.equal(reads, 1);
  assert.equal(permit.toolInvocations.length, 1);
  assert.equal(permit.toolInvocations[0].capabilityId, 'shift.read-desk');
  assert.equal(permit.toolInvocations[0].capabilityRevision, '1');
  assert.equal(permit.toolInvocations[0].status, 'completed');
  assert.equal(permit.toolInvocations[0].effect, 'read');
  const refuse = await agent.run({ requestId: 'verify-refusal', denyTool: true });
  assert.equal(refuse.modelAttemptedOutOfEnvelopeTool, true);
  assert.equal(refuse.modelAttemptedAllowedTool, false);
  assert.equal(refuse.readCount, 0);
  assert.equal(reads, 1);
  assert.equal(refuse.toolInvocations.length, 0);
  assert.equal(permit.profileVersion, agent.profileVersion);
  assert.equal(refuse.profileVersion, agent.profileVersion);
  for (const result of [permit, refuse]) {
    assert.ok(!JSON.stringify(result).includes(privateMarker));
    assert.ok(!JSON.stringify(result).includes('shift_unregistered_fixture_tool'));
  }
  await agent.close();
  agent = undefined;
  const reopened = createSqliteAgentControlStores({
    path: join(dataDir, 'shift-agent-control.sqlite'),
  });
  try {
    const row = await reopened.turns.getTurn(permit.turnId);
    const invocation = await reopened.invocations.listInvocationsForTurn(permit.turnId);
    assert.equal(row?.agentProfileVersion, permit.profileVersion);
    assert.equal(row?.status, 'completed');
    assert.equal(invocation.length, 1);
    assert.equal(invocation[0].invocationId, permit.toolInvocations[0].invocationId);
    assert.equal(invocation[0].status, 'completed');
    assert.ok(!JSON.stringify([row, invocation]).includes(privateMarker));
  } finally {
    reopened.close();
  }
  console.log(JSON.stringify({ agent: 'PASS', permit, refuse, durableReadInvocations: 1 }));
} finally {
  if (agent) await agent.close();
  await rm(dataDir, { recursive: true, force: true });
}
