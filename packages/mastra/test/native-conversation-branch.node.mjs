import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AgentTurnService } from '@victframework/control';
import { AgentProfileRegistry, AgentStreamHub, authenticatedActorContext } from '@victframework/runtime';
import { createSqliteAgentControlStores } from '@victframework/store-sqlite';
import {
  MASTRA_ADAPTER_COMPATIBILITY, createDedicatedMastraStore, createDeterministicOfflineModel,
  createGovernedMemoryDeletionPort, executeMemoryPrune, createMastraConversationBranchPort,
  prepareMastraTurnExecutor, mastraThreadIdForConversation, conversationIdForThreadId,
} from '@victframework/mastra';

const directory = mkdtempSync(join(tmpdir(),'vict-native-branch-proof-'));
const owner = 'branch-owner';
const root = 'root', accepted = new Set([root]);
const ids = {turnId:randomUUID,streamId:randomUUID,invocationId:randomUUID,approvalId:randomUUID,idempotencyKey:randomUUID,cancelId:randomUUID};
const activity = [];
let siblingReady, releaseSibling;
const siblingStarted=new Promise(resolve=>{siblingReady=resolve;});
const siblingGate=new Promise(resolve=>{releaseSibling=resolve;});
let markActive;
let active = new Promise(resolve=>{markActive=resolve;});
const registry = new AgentProfileRegistry();
registry.installArtifacts([
  {kind:'instructions',id:'proof.instructions',revision:'1',text:'Only this synthetic proof.'},
  {kind:'memory-policy',id:'proof.memory',revision:'1',config:{lastMessages:false,workingMemory:{enabled:false},semanticRecall:false}},
]);
registry.registerProfile({
  schema:'vict.agent-profile@1',id:'proof.agent',revision:'1',
  instructions:{id:'proof.instructions',revision:'1'},memoryPolicy:{id:'proof.memory',revision:'1'},
  modelProfile:{id:'proof.model',revision:'1',routerModel:'offline-fixture/deterministic-1',provider:'offline-fixture'},
  generation:{},turnPolicy:{schema:'vict.agent-turn-policy@2',mode:'until-completion-or-cancel'},adapter:MASTRA_ADAPTER_COMPATIBILITY,
});
const activation = registry.activateAgentProfile({id:'proof.agent',revision:'1'});
const deny = () => { throw new Error('unexpected tool dispatch'); };

async function host() {
  const dedicated = await createDedicatedMastraStore({dataDir:directory,experimentalConversationBranches:true,retention:{messagesMaxAgeMs:3600000,threadsMaxAgeMs:3600000,spansMaxAgeMs:3600000}});
  const stores = createSqliteAgentControlStores({path:join(directory,'vict.sqlite')});
  await stores.actors.upsert({actorId:owner,status:'active',roles:['developer'],createdAt:0});
  const actor=authenticatedActorContext(await stores.actors.get(owner),owner);
  const {coordinator, deletionPort}=createGovernedMemoryDeletionPort({store:dedicated.store,actorId:owner});
  let service, runningConversation;
  const port=createMastraConversationBranchPort({
    store:dedicated.store,threadCoordinator:coordinator,actorId:owner,
    authorizeConversation:id=>accepted.has(id), readTurn:id=>service.getTurn(actor,id).catch(()=>undefined),
  });
  const model = createDeterministicOfflineModel({script:new Proxy(Object.create(null),{get:(_target,key)=>({kind:'text',text:'Reply for '+String(key)})})});
  const {executor,productAgent}=prepareMastraTurnExecutor({
    stores,activation,hub:new AgentStreamHub({ledger:stores.streamLedger}),allowedTools:[],
    capabilityBridge:{resolveCapability:()=>undefined,invoke:deny,recordInvocationIntent:deny,claimInvocationRun:deny,
      settleInvocationRun:deny,settleInvocationPending:deny,reconcileAbandonedRun:deny,
      requestApproval:deny,consumeApproval:deny,updateInvocationStatus:deny},
    agentConfig:{store:dedicated.store,threadCoordinator:coordinator,tracing:{sampling:{type:'never'}},
      sharedConversation:{participantId:'proof.agent',async readPublicMessages(request){
        assert.equal(request.actorId,owner);
        const id=conversationIdForThreadId(request.threadId);
        runningConversation=id;
        return (await port.read(id)).map(({role,text})=>({role,content:text}));
      }},
      modelFactory:()=>({...model, async doStream(request){
        const prompt=JSON.stringify(request.prompt);
        activity.push({conversationId:runningConversation,prompt});
        if(prompt.includes('KEEP_RUNNING_SIBLING') && !prompt.includes('Reply for KEEP_RUNNING_SIBLING')){
          siblingReady();
          await siblingGate;
          assert.notEqual(request.abortSignal?.aborted,true,'Stop in a different branch cannot abort this signal');
        }
        if(prompt.includes('INTERRUPT_THIS_ONE')){
          markActive();
          await new Promise((resolve,reject)=>{
            request.abortSignal.addEventListener('abort',()=>reject(request.abortSignal.reason),{once:true});
          });
        }
        return model.doStream(request);
      }}),
    },
  });
  service=new AgentTurnService({stores,ids,resolveAdmission({actor:caller,threadId}){
    if(caller.actorId!==owner||!accepted.has(conversationIdForThreadId(threadId))) return;
    return {executor,binding:{schema:'vict.agent-turn-admission@1',applicationId:'vict.native-branch',
      applicationReleaseVersion:'test-release',releaseSelectionRevision:1,selectionId:'synthetic-choice',
      settingsRevision:'1',policyRevision:'1',agentProfileVersion:activation.agentProfileVersion,
      activationVersion:activation.activationVersion,providerConnectionId:'offline',providerId:'offline-fixture',
      modelId:'deterministic-1',behaviorMode:'synthetic-chat',allowedTools:[]}};
  }});
  await service.reconcileAfterRestart();
  return {port,dedicated,deletionPort,store:stores,service,actor,coordinator,
    async close(){await productAgent.flush(); await dedicated.close(); stores.close();}};
}
let runtime=await host();
function start(conversation,input,key) {
  return runtime.service.startTurn(runtime.actor,{threadId:mastraThreadIdForConversation(conversation),input,idempotencyKey:key});
}
async function send(conversation,input,key){
  const turn=await start(conversation,input,key);
  const settled=await turn.outcomePromise;
  assert.equal(settled.status,'completed',settled.errorCode);
  return settled;
}
async function branch(conversationId,cutoffMessageId,requestId) {
  const fork=await runtime.port.branch({conversationId,cutoffMessageId,requestId});
  accepted.add(fork.conversationId);
  return fork.conversationId;
}
try {
  const first=await send(root,'KEEP_THIS_PREFIX','keep');
  await send(root,'REPLACE_THIS_ORIGINAL','orig');
  const [keepUser,keepReply,original]=await runtime.port.read(root);
  await assert.rejects(branch(root,'','before-first'),{code:'BRANCH_UNAVAILABLE'});
  assert.equal(keepReply.turnId,first.turnId);
  assert.equal(keepReply.sourceConversationId,root);
  const strayId=randomUUID();
  const domain=await runtime.dedicated.store.getStore('memory');
  await domain.saveMessages({messages:[{
    id:strayId,threadId:mastraThreadIdForConversation(root),resourceId:'vict-actor-'+owner,
    role:'assistant',type:'v2',createdAt:new Date(),
    content:{format:2,parts:[{type:'text',text:'PRIVATE_UNSTAMPED_HISTORY'}]},
  }]});
  const calls=activity.length;
  const edit=await branch(root,keepReply.id,'edit-01');
  const other=await branch(root,original.id,'sibling-01');
  assert.notEqual(edit,other);
  assert.equal(await branch(root,keepReply.id,'edit-01'),edit);
  await assert.rejects(branch(root,original.id,'edit-01'),{code:'BRANCH_REPLAY_CONFLICT'});
  await assert.rejects(branch(root,strayId,'private'),{code:'BRANCH_UNAVAILABLE'});
  await assert.rejects(branch('unauthorized',keepReply.id,'foreign'),{code:'BRANCH_UNAVAILABLE'});
  assert.deepEqual((await runtime.port.read(edit)).map(row=>row.id),[keepUser.id,keepReply.id]);
  assert.equal((await runtime.port.parent(edit)).parentConversationId,root);
  assert.equal((await runtime.port.listChildren(root)).length,2);
  assert.equal(activity.length,calls,'branch, navigation, and replay are inert');
  await send(other,'SIBLING_ONLY_HISTORY','sibling-turn');
  const edited=await send(edit,'EDITED_USER_MESSAGE','edited-turn');
  assert.equal((await send(edit,'EDITED_USER_MESSAGE','edited-turn')).turnId,edited.turnId);
  assert.equal(activity.filter(call=>call.conversationId===edit).length,1);
  const modelPrompt=activity.find(call=>call.conversationId===edit).prompt;
  assert.match(modelPrompt,/KEEP_THIS_PREFIX/);
  assert.match(modelPrompt,/EDITED_USER_MESSAGE/);
  assert.doesNotMatch(modelPrompt,/REPLACE_THIS_ORIGINAL|PRIVATE_UNSTAMPED_HISTORY|SIBLING_ONLY_HISTORY/);
  assert.match(JSON.stringify(await runtime.port.read(root)),/REPLACE_THIS_ORIGINAL/);
  assert.doesNotMatch(JSON.stringify(await runtime.port.read(root)),/EDITED_USER_MESSAGE/);
  const cursor=(await runtime.port.read(edit)).at(-1).id;
  const nested=await branch(edit,cursor,'nested');
  assert.equal((await runtime.port.parent(nested)).parentConversationId,edit);
  assert.doesNotMatch(JSON.stringify(await runtime.port.read(nested)),/SIBLING_ONLY_HISTORY|REPLACE_THIS_ORIGINAL/);
  await assert.rejects(branch(nested,original.id,'unreachable'),{code:'BRANCH_UNAVAILABLE'});
  const independent=await start(other,'KEEP_RUNNING_SIBLING','sibling-pause');
  await siblingStarted;
  const stopped=await start(edit,'INTERRUPT_THIS_ONE','stop-01');
  await active;
  await assert.rejects(branch(edit,cursor,'must-not-create'),{code:'BRANCH_BUSY'});
  const stoppedResult=await runtime.service.cancelTurn(runtime.actor,{turnId:stopped.turn.turnId});
  assert.equal(stoppedResult.accepted,true);
  assert.equal((await stopped.outcomePromise).status,'cancelled');
  assert.equal((await runtime.service.getTurn(runtime.actor,independent.turn.turnId)).status,'running');
  releaseSibling();
  assert.equal((await independent.outcomePromise).status,'completed');
  assert.doesNotMatch(JSON.stringify(await runtime.port.read(edit)),/INTERRUPT_THIS_ONE/);
  await assert.rejects(runtime.deletionPort.deleteConversationThread(root),/BRANCH_MAINTENANCE_UNAVAILABLE/);
  await assert.rejects(executeMemoryPrune({store:runtime.dedicated.store,retention:{messagesMaxAgeMs:1}}),/BRANCH_MAINTENANCE_UNAVAILABLE/);
  await runtime.close(); runtime=await host();
  assert.equal((await runtime.port.parent(nested)).parentConversationId,edit);
  assert.equal((await runtime.port.read(edit)).at(-1).turnId,edited.turnId);
  assert.equal(await branch(root,keepReply.id,'edit-01'),edit);
  const after=await send(nested,'NESTED_FOLLOWUP','nested-followup');
  assert.equal(after.threadId,mastraThreadIdForConversation(nested));
  assert.match(activity.at(-1).prompt,/KEEP_THIS_PREFIX/);
  assert.match(activity.at(-1).prompt,/EDITED_USER_MESSAGE/);
  assert.doesNotMatch(activity.at(-1).prompt,/REPLACE_THIS_ORIGINAL|SIBLING_ONLY_HISTORY|PRIVATE_UNSTAMPED_HISTORY|INTERRUPT_THIS_ONE/);
  console.log('PASS packaged VICT native branch edit-prefix, single governed edit send, genuine receipt lineage, actor and stale denials, selective Stop, inert navigation, and LibSQL + VICT reopen');
} finally { releaseSibling(); await runtime.close(); }
