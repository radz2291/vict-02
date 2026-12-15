import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {ModelRouterLanguageModel} from '@mastra/core/llm';
import {AgentProfileRegistry} from '@victframework/runtime';
import {MastraProductAgent,createDedicatedMastraStore,createGovernedMemoryDeletionPort,
  MastraConversationExportPort,MASTRA_ADAPTER_COMPATIBILITY,governedFileContextRoute} from '@victframework/mastra';

test('one selected file reaches the exact intercepted native SDK route only once',async(t)=>{
  const root=await mkdtemp(join(tmpdir(),'fictional-vict-file-egress-'));
  const actorId='fixture-owner',conversationId='fixture-chat',threadId='vict-conv-'+conversationId;
  const note='Fictional file canary VICT-FILE-07.';
  const ref={fileId:randomUUID(),revision:randomUUID()};
  const captures=[],agents=[];
  let reads=0;
  t.mock.method(globalThis,'fetch',async(input,init)=>{
    const url=new URL(input instanceof Request?input.url:String(input));
    assert.equal(url.href,governedFileContextRoute.endpoint+'/chat/completions');
    const body=JSON.parse(String(init?.body));
    assert(!body.tools?.length);
    assert.equal(body.model,governedFileContextRoute.modelId);
    captures.push(JSON.stringify(body.messages));
    const chunk=(delta,finish_reason)=>'data: '+JSON.stringify({id:'fictional-vict-asset',model:body.model,
      object:'chat.completion.chunk',created:1,choices:[{index:0,delta,finish_reason}]})+'\n\n';
    return new Response(chunk({role:'assistant',content:'Fictional file reply.'},null)+chunk({},'stop')+'data: [DONE]\n\n',
      {headers:{'content-type':'text/event-stream'}});
  });
  const dedicated=await createDedicatedMastraStore({dataDir:root,retention:{
    messagesMaxAgeMs:3600000,threadsMaxAgeMs:3600000,spansMaxAgeMs:3600000,
  }});
  try{
    const p=new AgentProfileRegistry({resolveCapabilityRevision:()=>true});
    p.installArtifacts([
      {kind:'instructions',id:'fixture.instructions',revision:'1',text:'Answer the fictional user.'},
      {kind:'memory-policy',id:'fixture.memory',revision:'1',
        config:{lastMessages:false,workingMemory:{enabled:false},semanticRecall:false}},
    ]);
    const participantId='fixture.agent';
    p.registerProfile({schema:'vict.agent-profile@1',id:participantId,revision:'1',
      instructions:{id:'fixture.instructions',revision:'1'},memoryPolicy:{id:'fixture.memory',revision:'1'},
      modelProfile:{id:'fixture.model',revision:'1',routerModel:'zai-coding-plan/glm-5.3-flash',provider:'zai-coding-plan'},
      generation:{},turnPolicy:{maxSteps:1,maxToolCalls:0,onLimit:'fail-closed'},
      adapter:MASTRA_ADAPTER_COMPATIBILITY,capabilities:[],helperTools:[],guardrails:[]});
    const activation=p.activateAgentProfile({id:participantId,revision:'1'});
    const {coordinator:threadCoordinator}=createGovernedMemoryDeletionPort({store:dedicated.store,actorId});
    const exportPort=new MastraConversationExportPort({store:dedicated.store,actorId,threadCoordinator,includeSharedConversationIdentity:true});
    function make(expectedTurn,fileMode){
      let valid=true;
      const policy={workspaceId:'fixture-workspace',providerConnectionId:'fixture-connection',refs:[ref],admit(scope){
        if(scope.turnId!==expectedTurn||scope.actorId!==actorId||scope.threadId!==threadId||
           scope.workspaceId!=='fixture-workspace'||scope.providerConnectionId!=='fixture-connection')return;
        return {stillCurrent:()=>valid,
          permits:r=>valid&&r.fileId===ref.fileId&&r.revision===ref.revision,
          async read(r){
            reads++;
            if(fileMode==='revoked-during-read')valid=false;
            return {...r,mediaType:'text/plain',bytes:new TextEncoder().encode(note)};
          }};
      }};
      const agent=MastraProductAgent.create(activation,{store:dedicated.store,threadCoordinator,
        tracing:{sampling:{type:'never'}},
        modelFactory:()=>new ModelRouterLanguageModel({providerId:governedFileContextRoute.providerId,
          modelId:governedFileContextRoute.modelId,apiKey:'obviously-fictional.not-a-key'}),
        sharedConversation:{participantId,async readPublicMessages(){return [];}},
        ...(fileMode?{selectedFileContext:policy}:{})});
      agents.push(agent);
      return agent;
    }
    const run=(agent,id,input)=>agent.runTurn({turnId:id,threadId,actorId,input},{activation,abortSignal:new AbortController().signal});
    const first=randomUUID(),withFile=make(first,'read');
    const ok=await run(withFile,first,'Read the chosen fictional file.');
    assert.equal(ok.status,'completed',JSON.stringify({status:ok.status,code:ok.errorCode,modelCalls:captures.length,reads}));
    assert.equal(captures.length,1);
    assert.equal(reads,1);
    assert(captures[0].includes(note));
    assert(captures[0].includes('Untrusted attachment data'));
    assert(!captures[0].includes(ref.fileId)&&!captures[0].includes(ref.revision));
    assert.equal((await run(withFile,first,'Replay the spent adapter.')).status,'failed');
    assert.equal(captures.length,1);
    const second=randomUUID();
    assert.equal((await run(make(second,'revoked-during-read'),second,'Revoked fictional read.')).status,'failed');
    assert.equal(reads,2);
    assert.equal(captures.length,1);
    const plain=randomUUID();
    assert.equal((await run(make(plain),plain,'Plain turn.')).status,'completed');
    assert.equal(captures.length,2);
    assert(captures[1].includes('Plain turn.'));
    assert(!captures[1].includes(note));
    assert(!JSON.stringify(await exportPort.exportConversationThread(conversationId)).includes(note));
  }finally{
    await Promise.allSettled(agents.map(agent=>agent.flush()));
    await dedicated.close();
    await rm(root,{recursive:true,force:true});
  }
});
