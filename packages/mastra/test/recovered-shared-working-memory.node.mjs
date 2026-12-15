import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {AgentProfileRegistry} from '@victframework/runtime';
import {MastraProductAgent,createDeterministicOfflineModel,createDedicatedMastraStore,
  createGovernedMemoryDeletionPort,MastraConversationExportPort,MASTRA_ADAPTER_COMPATIBILITY,
  strictSharedWorkingMemoryEgress} from '@victframework/mastra';

test('private local working memory is admitted only by an exact live model-egress lease',async()=>{
  const root=await mkdtemp(join(tmpdir(),'fictional-vict-memory-egress-'));
  const actorId='fixture-owner',conversationId='fixture-chat',threadId='vict-conv-'+conversationId;
  const nativeThreadId='fixture-private-note-thread',nativeResourceId='fixture-private-resource';
  const note='Fictional private note canary VICT-EGRESS-006.';
  const captures=[],agents=[];
  const dedicated=await createDedicatedMastraStore({dataDir:root,retention:{
    messagesMaxAgeMs:3600000,threadsMaxAgeMs:3600000,spansMaxAgeMs:3600000,
  }});
  try{
    assert.equal(strictSharedWorkingMemoryEgress,'vict.shared-working-memory.strict@1');
    const p=new AgentProfileRegistry({resolveCapabilityRevision:()=>true});
    p.installArtifacts([
      {kind:'instructions',id:'fixture.instructions',revision:'1',text:'Answer the fictional user.'},
      {kind:'memory-policy',id:'fixture.memory',revision:'1',
        config:{lastMessages:false,workingMemory:{enabled:false},semanticRecall:false}},
    ]);
    const participantId='fixture.agent';
    p.registerProfile({schema:'vict.agent-profile@1',id:participantId,revision:'1',
      instructions:{id:'fixture.instructions',revision:'1'},memoryPolicy:{id:'fixture.memory',revision:'1'},
      modelProfile:{id:'fixture.model',revision:'1',routerModel:'offline-fixture/deterministic-1',provider:'offline-fixture'},
      generation:{},turnPolicy:{maxSteps:1,maxToolCalls:0,onLimit:'fail-closed'},
      adapter:MASTRA_ADAPTER_COMPATIBILITY,capabilities:[],helperTools:[],guardrails:[]});
    const activation=p.activateAgentProfile({id:participantId,revision:'1'});
    const memory=await dedicated.store.getStore('memory');
    await memory.saveThread({thread:{id:nativeThreadId,resourceId:nativeResourceId,title:'Fictional private note',
      metadata:{workingMemory:note},createdAt:new Date(),updatedAt:new Date()}});
    const {coordinator:threadCoordinator}=createGovernedMemoryDeletionPort({store:dedicated.store,actorId});
    const exportPort=new MastraConversationExportPort({store:dedicated.store,actorId,threadCoordinator,includeSharedConversationIdentity:true});
    let current='fixture-r1', permittedTurn;
    const policy={requiredForModelEgress:true,admit(scope){
      if(scope.turnId!==permittedTurn||scope.actorId!==actorId||scope.threadId!==threadId||scope.participantId!==participantId||
        scope.providerId!=='offline-fixture'||scope.modelId!=='deterministic-1'||
        scope.activationVersion!==activation.activationVersion||scope.agentProfileVersion!==activation.agentProfileVersion)return;
      return {scope,approvedForModelEgress:true,nativeThreadId,nativeResourceId,memoryRevision:'fixture-r1',readCurrentRevision:()=>current};
    }};
    const setup=(workingMemory,tracing={sampling:{type:'never'}})=>{
      const offline=createDeterministicOfflineModel({script:new Proxy(Object.create(null),{
        get:()=>({kind:'text',text:'Fictional public reply.'}),
      })});
      const agent=MastraProductAgent.create(activation,{store:dedicated.store,threadCoordinator,tracing,
        modelFactory:()=>({...offline,doStream(input){
          captures.push(JSON.stringify(input.prompt));
          return offline.doStream(input);
        }}),
        sharedConversation:{participantId,async readPublicMessages(){return [{role:'assistant',content:'Fictional shared history.'}];},
          ...(workingMemory?{workingMemory}:{})}});
      agents.push(agent);
      return agent;
    };
    const run=(agent,id,input)=>agent.runTurn({turnId:id,threadId,actorId,input},{activation});
    const requested=setup(policy),plain=setup();
    const plainResult=await run(plain,randomUUID(),'Plain turn.');
    assert.equal(plainResult.status,'completed');
    assert(!captures.at(-1).includes(note));
    permittedTurn=randomUUID();
    const admitted=await run(requested,permittedTurn,'Explicit note turn.');
    assert.equal(admitted.status,'completed',JSON.stringify({status:admitted.status,code:admitted.errorCode,modelCalls:captures.length}));
    assert(captures.at(-1).includes(note));
    assert(captures.at(-1).includes('Fictional shared history.'));
    current='fixture-r2';
    permittedTurn=randomUUID();
    const callCount=captures.length;
    const refused=await run(requested,permittedTurn,'Stale explicit note turn.');
    assert.equal(refused.status,'failed');
    assert.equal(captures.length,callCount);
    current='fixture-r1';
    assert.equal((await run(requested,randomUUID(),'Not the selected turn.')).status,'failed');
    assert.equal(captures.length,callCount);
    assert.equal((await run(plain,randomUUID(),'Plain after refusal.')).status,'completed');
    assert(!captures.at(-1).includes(note));
    const exported=await exportPort.exportConversationThread(conversationId);
    assert(exported?.messages.length>0);
    assert(!JSON.stringify(exported).includes(note));
    assert.throws(()=>setup({...policy,requiredForModelEgress:undefined}),/qualified local text-only turn/);
  }finally{
    await Promise.allSettled(agents.map(agent=>agent.flush()));
    await dedicated.close();
    await rm(root,{recursive:true,force:true});
  }
});
