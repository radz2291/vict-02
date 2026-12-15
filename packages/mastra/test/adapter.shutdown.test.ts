import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as nextEventLoopTurn } from 'node:timers/promises';
import { it } from 'vitest';
import { AgentProfileRegistry } from '@victframework/runtime';
import { AGENT_PROFILE_SCHEMA } from '@victframework/sdk';
import {
  createDedicatedMastraStore,
  createDeterministicOfflineModel,
  MASTRA_ADAPTER_COMPATIBILITY,
  MastraProductAgent,
  MastraThreadCoordinator,
  OFFLINE_MODEL_ID,
  OFFLINE_MODEL_PROVIDER,
} from '@victframework/mastra';

it('does not close storage ahead of either pending workflow delete after Stop', { timeout: 15_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'vict-shutdown-'));
  const retention = { messagesMaxAgeMs: 3_600_000, threadsMaxAgeMs: 3_600_000, spansMaxAgeMs: 3_600_000 };
  const memory = await createDedicatedMastraStore({ dataDir: directory, retention });
  const stop = new AbortController();
  const registry = new AgentProfileRegistry({ resolveCapabilityRevision: () => false });
  const instructions = { id: 'fixture.instructions', revision: '1' };
  const memoryPolicy = { id: 'fixture.memory', revision: '1' };
  registry.installArtifacts([
    { kind:'instructions', ...instructions, text:'Deterministic offline fixture.' },
    { kind:'memory-policy', ...memoryPolicy, config:{lastMessages:4,workingMemory:{enabled:false},semanticRecall:false} },
  ]);
  registry.registerProfile({schema:AGENT_PROFILE_SCHEMA,id:'fixture.shutdown',revision:'1',instructions,memoryPolicy,
    modelProfile:{id:'fixture.model',revision:'1',provider:OFFLINE_MODEL_PROVIDER,routerModel:OFFLINE_MODEL_PROVIDER+'/'+OFFLINE_MODEL_ID},
    generation:{},turnPolicy:{maxSteps:3,maxToolCalls:2,onLimit:'fail-closed'},
    adapter:MASTRA_ADAPTER_COMPATIBILITY,capabilities:[]});
  const activation = registry.activateAgentProfile({id:'fixture.shutdown',revision:'1'});
  const agent = MastraProductAgent.create(activation, {
    store:memory.store, threadCoordinator:new MastraThreadCoordinator(),
    modelFactory:()=>createDeterministicOfflineModel({script:{hello:{kind:'text',text:'synthetic answer'}}}),
    tracing:{sampling:{type:'never'}},
  });
  const workflows = await memory.store.getStore('workflows');
  assert.ok(workflows);
  const originalDelete = workflows.deleteWorkflowRunById.bind(workflows);
  const gates = Array.from({length:2},()=>({entered:Promise.withResolvers<void>(),release:Promise.withResolvers<void>()}));
  const completed: string[] = [];
  let calls = 0;
  workflows.deleteWorkflowRunById = async args => {
    const gate = gates[calls++];
    assert.ok(gate,'the pinned ordinary agent run deletes two snapshots');
    gate.entered.resolve();
    await gate.release.promise;
    await originalDelete(args);
    completed.push(args.workflowName);
  };
  const events: string[] = [];
  const stopped = Promise.withResolvers<void>();
  const turn = agent.runTurn({turnId:'fixture-turn',threadId:'fixture-thread',actorId:'fixture-actor',input:'hello'}, {
    activation,abortSignal:stop.signal,onEvent:event=>{
      events.push(event.kind);
      if (event.kind==='text.delta') {
        stop.abort();
        stopped.resolve();
      }
    },
  });
  try {
    await stopped.promise;
    const closing = agent.flush().then(()=>assert.equal(completed.length,2,'flush must wait for both deletes'));
    const cancellationBeforeRelease = turn.then(()=>assert.fail('adapter settled before terminal workflow cleanup'));
    for (const gate of gates) {
      await Promise.race([
        gate.entered.promise,
        closing.then(()=>assert.fail('flush overtook workflow terminal cleanup')),
        cancellationBeforeRelease,
      ]);
      await Promise.race([nextEventLoopTurn(),cancellationBeforeRelease]);
      gate.release.resolve();
    }
    await closing;
    assert.equal(new Set(completed).size,2);
    assert.equal((await turn).status,'cancelled');
    assert.deepEqual(events,['response.started','text.delta','response.cancelled']);
  } finally {
    for (const gate of gates) gate.release.resolve();
    await turn;
    await memory.close();
    await rm(directory,{recursive:true,force:true}).catch(error=>{
      if(error?.code!=='EBUSY')throw error; // Windows can retain a fixture handle until process exit.
    });
  }
});
