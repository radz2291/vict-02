import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AgentProfileRegistry } from '@victframework/runtime';
import { MastraProductAgent, createDeterministicOfflineModel, createDedicatedMastraStore,
  createGovernedMemoryDeletionPort, MastraConversationExportPort, MASTRA_ADAPTER_COMPATIBILITY } from '@victframework/mastra';

const actorId = 'shared-proof-owner';
const convo = 'shared-proof';
const threadId = 'vict-conv-' + convo;
const dir = mkdtempSync(join(tmpdir(), 'vict-shared-proof-'));
const store = await createDedicatedMastraStore({dataDir:dir,retention:{
  messagesMaxAgeMs:3600000,threadsMaxAgeMs:3600000,spansMaxAgeMs:3600000,
}});
const {coordinator:threadCoordinator} = createGovernedMemoryDeletionPort({store:store.store,actorId});
const exportPort = new MastraConversationExportPort({store:store.store,actorId,threadCoordinator,includeSharedConversationIdentity:true});
const legacyExport = new MastraConversationExportPort({store:store.store,actorId,threadCoordinator});
const captures = [];
const completed = new Set();
const agents = [];

function prepare(id, instructions, memory = false) {
  const p = new AgentProfileRegistry({resolveCapabilityRevision:()=>true});
  p.installArtifacts([
    {kind:'instructions',id:'proof.instructions',revision:'1',text:instructions},
    {kind:'memory-policy',id:'proof.memory',revision:'1',
      config:{lastMessages:memory,workingMemory:{enabled:false},semanticRecall:false}},
  ]);
  p.registerProfile({schema:'vict.agent-profile@1',id,revision:'1',
    instructions:{id:'proof.instructions',revision:'1'},memoryPolicy:{id:'proof.memory',revision:'1'},
    modelProfile:{id:'proof.model',revision:'1',routerModel:'offline-fixture/deterministic-1',provider:'offline-fixture'},
    generation:{},turnPolicy:{maxSteps:1,maxToolCalls:0,onLimit:'fail-closed'},adapter:MASTRA_ADAPTER_COMPATIBILITY,
    capabilities:[],helperTools:[],guardrails:[]});
  const activation=p.activateAgentProfile({id,revision:'1'});
  const model=createDeterministicOfflineModel({script:new Proxy(Object.create(null),{
    get:()=>({kind:'text',text:id==='proof.tori'?'The object is a blue notebook.':'It was a blue notebook.'}),
  })});
  const agent=MastraProductAgent.create(activation,{store:store.store,threadCoordinator,
    tracing:{sampling:{type:'never'}},modelFactory:()=>({...model,
      doStream(request){captures.push({id,prompt:JSON.stringify(request.prompt)});return model.doStream(request);},
    }),sharedConversation:{participantId:id,async readPublicMessages(request){
      assert.equal(request.actorId,actorId);assert.equal(request.threadId,threadId);
      const archive=await exportPort.exportConversationThread(convo);
      return (archive?.messages??[]).filter(m=>m.sharedConversation&&completed.has(m.sharedConversation.turnId)&&
        (m.role==='user'||m.role==='assistant')&&m.text).map(m=>({role:m.role,content:m.text}));
    }},
  });
  agents.push(agent);
  return {agent,activation};
}
async function run(prepared,input) {
  const turnId=randomUUID();
  const outcome=await prepared.agent.runTurn({turnId,threadId,actorId,input},{activation:prepared.activation});
  assert.equal(outcome.status,'completed',JSON.stringify({status:outcome.status,errorCode:outcome.errorCode}));
  completed.add(turnId);
  return turnId;
}
try {
  assert.throws(()=>prepare('proof.implicit','Should never run',9),/no implicit memory/);
  const t=prepare('proof.tori','TORI_ONLY_INSTRUCTIONS');
  const r=prepare('proof.reviewer','REVIEWER_ONLY_INSTRUCTIONS');
  const t1=await run(t,'Remember the object.');
  const domain=await store.store.getStore('memory');
  await domain.saveMessages({messages:[{
    id:randomUUID(),threadId,resourceId:'vict-actor-'+actorId,role:'assistant',createdAt:new Date(),
    content:{format:2,parts:[{type:'text',text:'PRIVATE_UNSTAMPED_CANARY'}]},
  }]});
  const r2=await run(r,'What was the object?');
  const t3=await run(t,'Thanks for the review.');
  const projected=(await exportPort.exportConversationThread(convo)).messages.filter(m=>m.role==='assistant'&&m.sharedConversation);
  assert.deepEqual(projected.map(m=>[m.sharedConversation.turnId,m.sharedConversation.participantId]),
    [[t1,'proof.tori'],[r2,'proof.reviewer'],[t3,'proof.tori']]);
  assert.ok((await legacyExport.exportConversationThread(convo)).messages.every(m=>!m.sharedConversation));
  const reviewer=captures.find(c=>c.id==='proof.reviewer').prompt;
  assert.match(reviewer,/blue notebook/);
  assert.match(reviewer,/REVIEWER_ONLY_INSTRUCTIONS/);
  assert.doesNotMatch(reviewer,/TORI_ONLY_INSTRUCTIONS|PRIVATE_UNSTAMPED_CANARY/);
  console.log('PASS same-thread A/B/A; exact per-turn identities; native explicit context; unmarked/system exclusion; unchanged legacy export; implicit-memory configuration denied');
} finally {
  await Promise.allSettled(agents.map(agent=>agent.flush()));
  await store.close();
}
