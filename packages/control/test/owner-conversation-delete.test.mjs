import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {authenticatedActorContext,ConversationDeletionCoordinator} from '@victframework/runtime';
import {createSqliteAgentGovernanceStore} from '@victframework/store-sqlite';
import {OwnerConversationDeleteCommand,ownerConversationDeleteTreeStamp} from '../dist/index.js';

// Unit qualification of the public Control boundary. This is a synthetic
// participant, not a reusable Tori/VICT production erasure store.
function participant(path){
 const db=new DatabaseSync(path);
 db.exec(`CREATE TABLE IF NOT EXISTS grants (id TEXT PRIMARY KEY, target TEXT NOT NULL, expires_at INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS fences (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL UNIQUE, conversation_id TEXT NOT NULL UNIQUE, target TEXT NOT NULL, state TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, document TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS memory (id TEXT PRIMARY KEY, payload TEXT NOT NULL);`);
 const parse=row=>row?{receiptId:row.id,target:JSON.parse(row.target),...(row.state?{state:row.state}:{expiresAt:row.expires_at})}:undefined;
 const tx={
  readCurrent(actorId,workspaceId,chatId){
   const row=db.prepare('SELECT document FROM chats WHERE id=?').get(chatId);
   const current=row&&JSON.parse(row.document);
   return current?.target.actorId===actorId&&current?.target.workspaceId===workspaceId?current:undefined;
  },
  readGrant(id){return parse(db.prepare('SELECT * FROM grants WHERE id=?').get(id));},
  readFence(id){return parse(db.prepare('SELECT * FROM fences WHERE id=?').get(id));},
  hasExclusiveLeafFence(f){return tx.readTargetFence(f.target)?.receiptId===f.receiptId ? verifyLeaf : false;},
  readTargetFence(target){return parse(db.prepare('SELECT * FROM fences WHERE chat_id=? OR conversation_id=?').get(target.chatId,target.conversationId));},
  putGrant(g){db.prepare('INSERT INTO grants VALUES(?,?,?)').run(g.receiptId,JSON.stringify(g.target),g.expiresAt);},
  revokeGrant(id){db.prepare('DELETE FROM grants WHERE id=?').run(id);},
  consumeAndFence(g){
   assert.equal(db.prepare('DELETE FROM grants WHERE id=?').run(g.receiptId).changes,1);
   db.prepare("INSERT INTO fences VALUES(?,?,?,?,'deleting')").run(g.receiptId,g.target.chatId,g.target.conversationId,JSON.stringify(g.target));
   if(consumeFault)throw Error('SYNTHETIC_PRIVATE_TRANSACTION_ERROR');
  },
  finish(f){db.prepare("UPDATE fences SET state='deleted' WHERE id=? AND state='deleting'").run(f.receiptId);},
 };
 let erasure=true,verifyLeaf=true,consumeFault=false;
 return {
  db,tx,setErasure(value){erasure=value;},setVerifyLeaf(value){verifyLeaf=value;},setConsumeFault(value){consumeFault=value;},
  canErase:()=>erasure,
  transaction(fn){db.exec('BEGIN IMMEDIATE');try{const result=fn(tx);db.exec('COMMIT');return result;}catch(error){db.exec('ROLLBACK');throw error;}},
  listDeleting(){return db.prepare("SELECT * FROM fences WHERE state='deleting'").all().map(parse);},
 };
}

const owner=authenticatedActorContext({actorId:'owner.fixture',roles:[],scopes:['conversation.delete'],status:'active',createdAt:0},'owner.fixture');
const foreign=authenticatedActorContext({actorId:'foreign.fixture',roles:[],scopes:['conversation.delete'],status:'active',createdAt:0},'foreign.fixture');
const noPermit=authenticatedActorContext({actorId:'read.fixture',roles:[],scopes:['conversation.read'],status:'active',createdAt:0},'read.fixture');
const selection={workspaceId:'workspace.fixture',chatId:'chat.fixture',archiveRevision:2};
const target={...selection,actorId:owner.actorId,conversationId:'synthetic.thread',lineageRevision:'lineage.1',releaseVersion:'release.1'};
let t=10000;

test('owner confirmation durably owns one scoped erasure, refuses unsafe scope, and delegates recovery',async()=>{
 const root=mkdtempSync(join(tmpdir(),'vict-owner-delete-control-'));
 const frame=join(root,'owner.db'), journal=join(root,'journal.db');
 let authority=participant(frame),governance=createSqliteAgentGovernanceStore({path:journal});
 let domainEffects=0,memoryEffects=0,interruptMemory=true,enteredMemory, releaseMemory;
 let rendezvous=new Promise(resolve=>{enteredMemory=resolve;});
 const activate=()=>new OwnerConversationDeleteCommand({authority,clock:()=>t,
  coordinator:new ConversationDeletionCoordinator({governance,
   domain:{async deleteConversation(id){
    domainEffects++;const row=authority.db.prepare('SELECT chat_id FROM fences WHERE conversation_id=?').get(id);
    if(!row) throw new Error('unexpected dispatch without fence');
    return {deleted:authority.db.prepare('DELETE FROM chats WHERE id=?').run(row.chat_id).changes===1};
   }},
   memory:{async deleteConversationThread(id){
    memoryEffects++;if(interruptMemory){
     enteredMemory(); await new Promise(resolve=>{ releaseMemory=resolve; });
     throw new Error('SYNTHETIC_PRIVATE_CANARY');
    }
    return {deleted:authority.db.prepare('DELETE FROM memory WHERE id=?').run(id).changes===1};
   }}
  })
 });
 let command=activate();
 const patch=(attributes={})=>authority.db.prepare('INSERT OR REPLACE INTO chats VALUES(?,?)').run(selection.chatId,
  JSON.stringify({target,title:'Synthetic private title',archived:true,userCreated:true,busy:false,lineage:'leaf',...attributes}));
 const readMemory=()=>authority.db.prepare('SELECT count(*) n FROM memory WHERE id=?').get(target.conversationId).n;
 const refused={status:'refused'};
 try{
  patch();
  authority.db.prepare('INSERT INTO memory VALUES (?,?)').run(target.conversationId,'synthetic payload');
  authority.db.prepare('INSERT INTO memory VALUES (?,?)').run('other.conversation','preserve independently');
  await assert.rejects(command.confirm(noPermit,selection));
  assert.deepEqual(await command.confirm(owner,selection),refused);
  assert.deepEqual(await command.confirm(owner,{...selection,confirmation:{receiptId:'missing'}}),refused);
  assert.deepEqual(command.prepare(foreign,selection),refused);
  for(const disallowed of [{lineage:'unknown'},{lineage:'referenced'},{busy:true},{busy:undefined},{archived:false},{userCreated:false}]){
   patch(disallowed); assert.deepEqual(command.prepare(owner,selection),refused);
  }
  patch();authority.setErasure(false);assert.deepEqual(command.prepare(owner,selection),refused);
  authority.setErasure(true);
  authority.setErasure('unknown');assert.deepEqual(command.prepare(owner,selection),refused);
  authority.setErasure(true);
  const cancelled=command.prepare(owner,selection);
  assert.equal(cancelled.status,'confirmation-required');assert.equal(cancelled.title,'Synthetic private title');
  const cancelledRequest={...selection,confirmation:{receiptId:cancelled.receiptId}};
  assert.deepEqual(command.cancel(foreign,cancelledRequest),refused);
  assert.deepEqual(command.cancel(owner,cancelledRequest),{status:'cancelled'});
  assert.deepEqual(await command.confirm(owner,cancelledRequest),refused);
  assert.deepEqual(authority.listDeleting(),[]); assert.equal((await governance.listDeletionIntents()).length,0);
  const expires=command.prepare(owner,selection);
  t=expires.expiresAt;
  assert.deepEqual(await command.confirm(owner,{...selection,confirmation:{receiptId:expires.receiptId}}),refused);
  const approved=command.prepare(owner,selection),backup=command.prepare(owner,selection);
  const request={...selection,confirmation:{receiptId:approved.receiptId}};
  assert.deepEqual(await command.confirm(foreign,request),refused);
  assert.deepEqual(await command.confirm(owner,{...request,archiveRevision:9}),refused);
  patch({target:{...target,lineageRevision:'lineage.changed'}});
  assert.deepEqual(await command.confirm(owner,request),refused);
  patch({target:{...target,releaseVersion:'release.changed'}});
  assert.deepEqual(await command.confirm(owner,request),refused);
  patch({lineage:'unknown'});
  assert.deepEqual(await command.confirm(owner,request),refused);
  patch({lineage:'referenced'});
  assert.deepEqual(await command.confirm(owner,request),refused);
  patch({busy:true});assert.deepEqual(await command.confirm(owner,request),refused);
  patch();authority.setErasure(false);assert.deepEqual(await command.confirm(owner,request),refused);
  assert.equal(domainEffects,0);assert.equal(memoryEffects,0);assert.equal(readMemory(),1);
  authority.setErasure(true);
  authority.setConsumeFault(true);
  assert.deepEqual(await command.confirm(owner,request),{status:'unavailable'});
  assert.ok(authority.tx.readGrant(approved.receiptId));
  assert.equal(authority.tx.readFence(approved.receiptId),undefined);
  assert.equal(domainEffects,0);assert.equal(memoryEffects,0);
  authority.setConsumeFault(false);
  const confirming=command.confirm(owner,request);
  await rendezvous;
  assert.equal(authority.tx.readGrant(approved.receiptId),undefined);
  assert.equal(authority.tx.readFence(approved.receiptId).state,'deleting');
  assert.deepEqual(await command.confirm(owner,request),{status:'deleting'});
  assert.deepEqual(await command.confirm(owner,{...selection,confirmation:{receiptId:backup.receiptId}}),refused);
  assert.equal(memoryEffects,1);
  releaseMemory();
  assert.deepEqual(await confirming,{status:'deleting'});
  assert.equal(readMemory(),1);
  governance.close();authority.db.close();
  authority=participant(frame);governance=createSqliteAgentGovernanceStore({path:journal}); command=activate();
  interruptMemory=false;authority.setErasure(false);
  await command.resumeFenced();
  assert.equal(memoryEffects,1);
  authority.setErasure(true);
  assert.deepEqual(await command.confirm(owner,request),{status:'deleting'});
  assert.equal(memoryEffects,1);
  authority.setVerifyLeaf(false);
  await command.resumeFenced();
  assert.equal(memoryEffects,1);
  authority.setVerifyLeaf('unknown');
  await command.resumeFenced();
  assert.equal(memoryEffects,1);
  authority.setVerifyLeaf(true);
  const a=command.resumeFenced(),b=command.resumeFenced();await Promise.all([a,b]);
  assert.deepEqual(await command.confirm(owner,request),{status:'deleted'});
  assert.equal(domainEffects,1);assert.equal(memoryEffects,2);assert.equal(readMemory(),0);
  assert.equal(authority.db.prepare("SELECT count(*) n FROM memory WHERE id='other.conversation'").get().n,1);
  assert.equal((await governance.listDeletionIntents()).length,1);
  const intent=(await governance.listDeletionIntents())[0];
  assert.equal(intent.state,'completed');
  assert.deepEqual(intent.receipts.map(x=>x.step),['application-domain','memory-store']);
 }finally{governance.close();authority.db.close();}
});

test('exact tree owner approval cannot be forged, broadened, settled by a leaf receipt or partial result',async()=>{
  const path=join(mkdtempSync(join(tmpdir(),'vict-owner-tree-candidate-')),'owner.db');
  const p=participant(path);
  const tree={nativeRootId:'native.root',nativeResourceId:'vict.actor.fixture',nativeTopologyRevision:'14',
    nativeThreadIds:['native.root','native.child'],controlThreadIds:['vict-conv-synthetic.thread','branch.control']};
  const makeTree=(scope=tree)=>{
    const ts={...target,tree:scope};
    return {...ts,lineageRevision:ownerConversationDeleteTreeStamp(ts)};
  };
  const inactive=makeTree();
  const seed=(chosen,lineage)=>p.db.prepare('INSERT OR REPLACE INTO chats VALUES (?,?)').run(selection.chatId,
    JSON.stringify({ target:chosen,title:'Synthetic archive',userCreated:true,archived:true,busy:false,lineage }));
  let calls=0,leafCalls=0,receiptState='pending',verify=true;
  const leafCoordinator={async deleteConversation(){leafCalls++;throw Error('unexpected leaf dispatch');}};
  const approval=(receiptId)=>({...selection,confirmation:{receiptId}});
  const ownerAuthority={...p,canEraseTree:()=>true,
    transaction(fn){return p.transaction(tx=>fn({...tx,hasExclusiveTreeFence:()=>verify}));},
  };
  const configure=()=>new OwnerConversationDeleteCommand({authority:ownerAuthority,coordinator:leafCoordinator,
    treeCoordinator:{async deleteConversationTree(fence){
      calls++;
      assert.deepEqual(fence.target.tree.controlThreadIds,['branch.control','vict-conv-synthetic.thread']);
      const packet={status:'completed',receiptId:fence.receiptId,operationId:'vict-tree-'+fence.receiptId,
        lineageRevision:fence.target.lineageRevision,completedSteps:['application-domain','control-tree','memory-tree','cold-database-files']};
      if(receiptState==='pending')return {...packet,status:'pending',completedSteps:['application-domain','control-tree']};
      if(receiptState==='wrong-operation')return {...packet,operationId:'vict-tree-other'};
      return packet;
    }},
  });
  let cmd=configure();
  const capableLeaf=new OwnerConversationDeleteCommand({authority:p,coordinator:leafCoordinator});
  try{
    seed(inactive,'exclusive-tree');
    assert.deepEqual(capableLeaf.prepare(owner,selection),{status:'refused'});
    assert.deepEqual(cmd.prepare(owner,{...selection,nativeThreadIds:['invented']}),{status:'refused'});
    seed({...inactive,tree:undefined},'leaf');
    assert.deepEqual(cmd.prepare(owner,selection),{status:'refused'});
    seed(target,'leaf');
    const legacy=cmd.prepare(owner,selection);
    assert.equal(legacy.status,'confirmation-required');
    seed(inactive,'exclusive-tree');
    assert.deepEqual(await cmd.confirm(owner,approval(legacy.receiptId)),{status:'refused'});
    const approved=cmd.prepare(owner,selection);
    assert.equal(approved.status,'confirmation-required');
    seed(makeTree({...tree,nativeThreadIds:[...tree.nativeThreadIds,'independent.sibling']}),'exclusive-tree');
    assert.deepEqual(await cmd.confirm(owner,approval(approved.receiptId)),{status:'refused'});
    seed(inactive,'exclusive-tree');
    assert.deepEqual(await cmd.confirm(foreign,approval(approved.receiptId)),{status:'refused'});
    verify=false;
    assert.deepEqual(await cmd.confirm(owner,approval(approved.receiptId)),{status:'deleting'});
    assert.equal(calls,0);
    assert.equal(p.listDeleting().length,1);
    assert.equal(p.tx.readGrant(approved.receiptId),undefined);
    verify=true;
    await capableLeaf.resumeFenced();
    assert.equal(leafCalls,0);
    cmd=configure();
    await cmd.resumeFenced();
    assert.equal(calls,1);
    assert.deepEqual(await cmd.confirm(owner,approval(approved.receiptId)),{status:'deleting'});
    receiptState='wrong-operation';
    await cmd.resumeFenced();
    assert.deepEqual(await cmd.confirm(owner,approval(approved.receiptId)),{status:'deleting'});
    receiptState='completed';
    await cmd.resumeFenced();
    assert.equal(calls,3);
    assert.deepEqual(await cmd.confirm(owner,approval(approved.receiptId)),{status:'deleted'});
    assert.equal(leafCalls,0);
  }finally{p.db.close();}
});
