import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {ModelRouterLanguageModel} from '@mastra/core/llm';
import {AgentProfileRegistry} from '@victframework/runtime';
import {MastraProductAgent,createDedicatedMastraStore,createGovernedMemoryDeletionPort,
  MastraConversationExportPort,MASTRA_ADAPTER_COMPATIBILITY,governedFileContextRoute,governedPngFileContext} from '@victframework/mastra';

test('explicit selected PNG reaches the exact intercepted native SDK route only once',async(t)=>{
  const root=await mkdtemp(join(tmpdir(),'fictional-vict-file-egress-'));
  const actorId='fixture-owner',conversationId='fixture-chat',threadId='vict-conv-'+conversationId;
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC','base64');
  const oversizedDimensions=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAEAEAAAABCAIAAAA+gZcVAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC','base64');
  const dataUrl='data:image/png;base64,'+png.toString('base64');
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
  const open=()=>createDedicatedMastraStore({dataDir:root,retention:{
    messagesMaxAgeMs:3600000,threadsMaxAgeMs:3600000,spansMaxAgeMs:3600000,
  }});
  let dedicated=await open();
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
    let {coordinator:threadCoordinator}=createGovernedMemoryDeletionPort({store:dedicated.store,actorId});
    const exportPort=()=>new MastraConversationExportPort({store:dedicated.store,actorId,threadCoordinator,includeSharedConversationIdentity:true});
    function make(expectedTurn,fileMode){
      let valid=true;
      const policy={workspaceId:'fixture-workspace',providerConnectionId:'fixture-connection',
        mediaType:fileMode==='text-lane'?undefined:governedPngFileContext.mediaType,
        refs:fileMode==='multi'?[ref,{fileId:randomUUID(),revision:randomUUID()}]:[ref],admit(scope){
        if(scope.turnId!==expectedTurn||scope.actorId!==actorId||scope.threadId!==threadId||
           scope.workspaceId!=='fixture-workspace'||scope.providerConnectionId!=='fixture-connection')return;
        return {stillCurrent:()=>valid,
          permits:r=>valid&&r.fileId===ref.fileId&&r.revision===ref.revision,
          async read(r){
            reads++;
            if(fileMode==='revoked-during-read')valid=false;
            let bytes=png;
            if(fileMode==='trailing')bytes=Buffer.concat([png,Buffer.from([0])]);
            if(fileMode==='oversized')bytes=Buffer.alloc(governedPngFileContext.maxEncodedBytes+1);
            if(fileMode==='dimensions')bytes=oversizedDimensions;
            if(fileMode==='crc'){bytes=Buffer.from(png);bytes[33]^=1;}
            return {...r,revision:fileMode==='wrong-revision'?randomUUID():r.revision,
              mediaType:fileMode==='wrong-mime'?'text/plain':'image/png',bytes};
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
    const parts=JSON.parse(captures[0]).at(-1).content;
    assert.deepEqual(parts.filter(part=>part.type!=='text'),[{type:'image_url',image_url:{url:dataUrl}}]);
    assert(captures[0].includes('untrusted visual reference data'));
    assert(!captures[0].includes('Untrusted attachment data'));
    assert(!captures[0].includes(ref.fileId)&&!captures[0].includes(ref.revision));
    assert.equal((await run(withFile,first,'Replay the spent adapter.')).status,'failed');
    for(const mode of ['revoked-during-read','wrong-revision','wrong-mime','text-lane','trailing','crc','dimensions','oversized','multi']){
      const id=randomUUID();
      assert.equal((await run(make(id,mode),id,'Denied fictional image.')).status,'failed',mode);
      assert.equal(captures.length,1,mode);
    }
    assert.equal(reads,9);
    await Promise.all(agents.splice(0).map(agent=>agent.flush()));
    await dedicated.close();
    dedicated=await open();
    ({coordinator:threadCoordinator}=createGovernedMemoryDeletionPort({store:dedicated.store,actorId}));
    const plain=randomUUID();
    assert.equal((await run(make(plain),plain,'Plain turn after cold reopen.')).status,'completed');
    assert.equal(captures.length,2);
    assert(captures[1].includes('Plain turn after cold reopen.'));
    assert(!captures[1].includes('image_url')&&!captures[1].includes(dataUrl));
    const exported=JSON.stringify(await exportPort().exportConversationThread(conversationId));
    assert(exported.includes('Fictional file reply.'));
    assert(!exported.includes(dataUrl)&&!exported.includes(png.toString('base64'))&&!exported.includes(ref.fileId)&&!exported.includes(ref.revision));
  }finally{
    await Promise.allSettled(agents.map(agent=>agent.flush()));
    await dedicated.close();
    await rm(root,{recursive:true,force:true});
  }
});
