import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {ModelRouterLanguageModel} from '@mastra/core/llm';
import {AgentProfileRegistry} from '@victframework/runtime';
import {MastraProductAgent,createDedicatedMastraStore,createGovernedMemoryDeletionPort,
  MastraConversationExportPort,MASTRA_ADAPTER_COMPATIBILITY,governedPdfFileContextRoute as governedFileContextRoute,governedPdfFileContext} from '@victframework/mastra';

test('explicit selected PDF reaches the exact intercepted native SDK route only once',async(t)=>{
  const root=await mkdtemp(join(tmpdir(),'fictional-vict-file-egress-'));
  const actorId='fixture-owner',conversationId='fixture-chat',threadId='vict-conv-'+conversationId;
  const objects=[
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>',
  ];
  let content='%PDF-1.4\n';
  const offsets=objects.map((body,i)=>{
    const offset=content.length;
    content+=(i+1)+' 0 obj\n'+body+'\nendobj\n';
    return String(offset).padStart(10,'0');
  });
  const xref=content.length;
  content+='xref\n0 4\n0000000000 65535 f \n'+offsets.map(o=>o+' 00000 n \n').join('')+
    'trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
  const pdf=Buffer.from(content,'ascii');
  const dataUrl='data:application/pdf;base64,'+pdf.toString('base64');
  const ref={fileId:randomUUID(),revision:randomUUID()};
  const captures=[],agents=[],controllers=new Map();
  let reads=0;
  t.mock.method(globalThis,'fetch',async(input,init)=>{
    const url=new URL(input instanceof Request?input.url:String(input));
    assert.equal(url.href,governedFileContextRoute.endpoint+'/responses');
    const body=JSON.parse(String(init?.body));
    assert(!body.tools?.length);
    assert.equal(body.model,governedFileContextRoute.modelId);
    captures.push(body);
    const answer='Fictional file reply.';
    const item={type:'message',role:'assistant',id:'msg_fixture',status:'in_progress',content:[]};
    const content={type:'output_text',text:answer,annotations:[]};
    const usage={input_tokens:7,output_tokens:7,total_tokens:14,input_tokens_details:{cached_tokens:0},output_tokens_details:{reasoning_tokens:0}};
    const response={id:'resp_fixture',object:'response',model:body.model,created_at:1,status:'in_progress'};
    const events=[
      {type:'response.created',response},
      {type:'response.output_item.added',output_index:0,item},
      {type:'response.output_text.delta',item_id:item.id,output_index:0,content_index:0,delta:answer},
      {type:'response.output_item.done',output_index:0,item:{...item,status:'completed',content:[content]}},
      {type:'response.completed',response:{...response,status:'completed',usage}},
    ];
    return new Response(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''),{headers:{'content-type':'text/event-stream'}});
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
      modelProfile:{id:'fixture.model',revision:'1',routerModel:'openai/gpt-4.1-mini',provider:'openai'},
      generation:{},turnPolicy:{maxSteps:1,maxToolCalls:0,onLimit:'fail-closed'},
      adapter:MASTRA_ADAPTER_COMPATIBILITY,capabilities:[],helperTools:[],guardrails:[]});
    const activation=p.activateAgentProfile({id:participantId,revision:'1'});
    let {coordinator:threadCoordinator}=createGovernedMemoryDeletionPort({store:dedicated.store,actorId});
    const exportPort=()=>new MastraConversationExportPort({store:dedicated.store,actorId,threadCoordinator,includeSharedConversationIdentity:true});
    function make(expectedTurn,fileMode){
      let valid=true;
      const policy={workspaceId:'fixture-workspace',providerConnectionId:'fixture-connection',
        mediaType:governedPdfFileContext.mediaType,
        refs:fileMode==='multi'?[ref,{fileId:randomUUID(),revision:randomUUID()}]:[ref],admit(scope){
        if(scope.turnId!==expectedTurn||scope.actorId!==actorId||scope.threadId!==threadId||
           scope.workspaceId!=='fixture-workspace'||scope.providerConnectionId!=='fixture-connection')return;
        return {stillCurrent:()=>valid,
          permits:r=>valid&&r.fileId===ref.fileId&&r.revision===ref.revision,
          async read(r){
            reads++;
            if(fileMode==='revoked-during-read')valid=false;
            if(fileMode==='aborted-during-read')controllers.get(expectedTurn).abort();
            let bytes=pdf;
            if(fileMode==='trailing')bytes=Buffer.concat([pdf,Buffer.from([0])]);
            if(fileMode==='oversized')bytes=Buffer.alloc(governedPdfFileContext.maxEncodedBytes+1);
            if(fileMode==='xref')bytes=Buffer.from(content.replace('startxref\n'+xref,'startxref\n9'));
            if(fileMode==='magic'){bytes=Buffer.from(pdf);bytes[0]^=1;}
            return {...r,revision:fileMode==='wrong-revision'?randomUUID():r.revision,
              mediaType:fileMode==='wrong-mime'?'text/plain':'application/pdf',bytes};
          }};
      }};
      const agent=MastraProductAgent.create(activation,{store:dedicated.store,threadCoordinator,
        tracing:{sampling:{type:'never'}},
        modelFactory:()=>new ModelRouterLanguageModel({providerId:governedFileContextRoute.providerId,
          modelId:governedFileContextRoute.modelId,url:fileMode==='alternate-endpoint'?'https://not-the-provider.invalid/v1':governedFileContextRoute.endpoint,
          api:fileMode==='legacy-chat'?'chat':'responses',
          apiKey:fileMode==='non-api-key'?'fictional-oauth-style-token':'sk-fictional-never-dispatched'}),
        sharedConversation:{participantId,async readPublicMessages(){return [];}},
        ...(fileMode?{selectedFileContext:policy}:{})});
      agents.push(agent);
      return agent;
    }
    const run=(agent,id,input)=>{
      const controller=new AbortController(); controllers.set(id,controller);
      return agent.runTurn({turnId:id,threadId,actorId,input},{activation,abortSignal:controller.signal});
    };
    const first=randomUUID(),withFile=make(first,'read');
    const ok=await run(withFile,first,'Read the chosen fictional file.');
    assert.equal(ok.status,'completed',JSON.stringify({status:ok.status,code:ok.errorCode,modelCalls:captures.length,reads}));
    assert.equal(captures.length,1);
    assert.equal(reads,1);
    const parts=captures[0].input.at(-1).content;
    assert.deepEqual(parts.filter(part=>part.type!=='input_text'),[{type:'input_file',filename:'attachment.pdf',file_data:dataUrl}]);
    assert.equal(captures[0].store,false);
    const firstWire=JSON.stringify(captures[0]);
    assert(firstWire.includes('untrusted reference data'));
    assert(!firstWire.includes('Untrusted attachment data'));
    assert(!firstWire.includes(ref.fileId)&&!firstWire.includes(ref.revision));
    assert.equal((await run(withFile,first,'Replay the spent adapter.')).status,'failed');
    for(const mode of ['revoked-during-read','wrong-revision','wrong-mime','trailing','magic','xref','oversized','multi','alternate-endpoint','legacy-chat','non-api-key']){
      const id=randomUUID();
      assert.equal((await run(make(id,mode),id,'Denied fictional PDF.')).status,'failed',mode);
      assert.equal(captures.length,1,mode);
    }
    assert.equal(reads,8);
    const aborted=randomUUID();
    assert.notEqual((await run(make(aborted,'aborted-during-read'),aborted,'Cancelled fictional PDF.')).status,'completed');
    assert.equal(reads,9);
    assert.equal(captures.length,1);
    await Promise.all(agents.splice(0).map(agent=>agent.flush()));
    await dedicated.close();
    dedicated=await open();
    ({coordinator:threadCoordinator}=createGovernedMemoryDeletionPort({store:dedicated.store,actorId}));
    const plain=randomUUID();
    assert.equal((await run(make(plain),plain,'Plain turn after cold reopen.')).status,'completed');
    assert.equal(captures.length,2);
    assert(JSON.stringify(captures[1]).includes('Plain turn after cold reopen.'));
    assert(!JSON.stringify(captures[1]).includes('input_file')&&!JSON.stringify(captures[1]).includes(dataUrl));
    const exported=JSON.stringify(await exportPort().exportConversationThread(conversationId));
    assert(exported.includes('Fictional file reply.'));
    assert(!exported.includes(dataUrl)&&!exported.includes(pdf.toString('base64'))&&!exported.includes(ref.fileId)&&!exported.includes(ref.revision));
  }finally{
    await Promise.allSettled(agents.map(agent=>agent.flush()));
    await dedicated.close();
    await rm(root,{recursive:true,force:true});
  }
});
