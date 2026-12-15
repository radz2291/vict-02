import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,readFileSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {streamEventPayloadOf} from '@victframework/runtime';
import {createSqliteAgentControlStores,createSqliteConversationControlErasure,openDatabase} from '../dist/index.js';

test('scoped SQLite erasure requires an exclusive fence, rejects busy work and old WAL snapshots, and preserves other conversations',async()=>{
 const path=join(mkdtempSync(join(tmpdir(),'vict-control-erase-proof-')),'control.sqlite');
 let handle=openDatabase({path,busyTimeoutMs:50});
 let stores=createSqliteAgentControlStores({database:handle.db});
 let db=handle.db;
 const actorId='owner.fixture',threadId='vict-conv-delete-fixture',fenceId='owner-confirmation-fixture';
 const scope={actorId,threadId,fenceId};
 const canary='synthetic scoped native control canary';
 const turn={turnId:'turn-delete',streamId:'stream-delete',threadId,actorId,agentProfileVersion:'fixture-profile',
  inputSummary:canary,status:'intent',createdAt:1,updatedAt:1};
 await stores.turns.createTurnIntent(turn);
 await stores.turns.createTurnIntent({...turn,turnId:'keep-turn',streamId:'keep-stream',threadId:'keep-thread',inputSummary:'unrelated record'});
 const iso=new Date(1).toISOString();
 db.prepare('INSERT INTO vict_agent_turn_cancel VALUES (?,?,?,?,?)').run(turn.turnId,'cancel-delete',actorId,canary,iso);
 db.prepare('INSERT INTO vict_agent_turn_tool_slot VALUES (?,?,?,?,?)').run(turn.turnId,'tool-delete',canary,0,'call-delete');
 db.prepare(`INSERT INTO vict_agent_tool_invocation (invocation_id,turn_id,tool_call_id,tool_name,capability_id,
   capability_revision,effect,idempotency_key,actor_id,arg_digest,argument_summary,status,created_at,updated_at)
   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run('inv-delete',turn.turnId,'call-delete','tool-delete','capability-delete','1','read',
    'key-delete',actorId,canary,canary,'outcome_unknown',iso,iso);
 db.prepare(`INSERT INTO vict_agent_approval (approval_id,kind,turn_id,invocation_id,tool_call_id,tool_name,capability_id,
  capability_revision,effect,actor_id,agent_profile_version,arg_digest,environment,required_approver_role,status,created_at,expires_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run('approval-delete','tool-invocation',turn.turnId,'inv-delete','call-delete',
   'tool-delete','capability-delete','1','read',actorId,turn.agentProfileVersion,canary,'fixture','owner','pending',iso,iso);
 const marker=(id)=>({streamId:id,kind:'response.started',payload:streamEventPayloadOf({kind:'response.started',threadId:id===turn.streamId?threadId:'keep-thread',turnId:id===turn.streamId?turn.turnId:'keep-turn',actorId,agentProfileVersion:'fixture-profile'}),at:1});
 await stores.streamLedger.appendEvent(marker(turn.streamId));
 await stores.streamLedger.appendEvent(marker('keep-stream'));
 db.prepare('INSERT INTO vict_audit_event VALUES (?,?,?,?,?,?,?)').run('audit-delete',new Date(1).toISOString(),actorId,
  'turn.cancelled','agent-turn',turn.turnId,canary);
 db.prepare('INSERT INTO vict_audit_event VALUES (?,?,?,?,?,?,?)').run('audit-keep',new Date(1).toISOString(),actorId,
  'turn.cancelled','agent-turn','keep-turn','unrelated record');
 let permitted=false;
 const install=()=>createSqliteConversationControlErasure({database:db,verifyFence:s=>
  permitted&&s.actorId===actorId&&s.threadId===threadId&&s.fenceId===fenceId});
 let eraser=install();
 assert.equal(eraser.erase(scope).status,'refused');
 permitted=true;
 assert.equal(eraser.erase({...scope,actorId:'foreign.fixture'}).status,'refused');
 assert.equal(eraser.erase(scope).status,'refused');
 db.prepare("UPDATE vict_agent_turn SET status='completed' WHERE turn_id=?").run(turn.turnId);
 assert.equal(eraser.erase(scope).status,'refused','uncertain tool effect cannot disappear');
 db.prepare("UPDATE vict_agent_tool_invocation SET status='completed' WHERE turn_id=?").run(turn.turnId);
 assert.equal(eraser.erase(scope).status,'refused','pending tool approval cannot disappear');
 db.prepare("UPDATE vict_agent_approval SET status='declined' WHERE turn_id=?").run(turn.turnId);
 db.prepare(`INSERT INTO vict_command_idempotency (actor_id,command,idempotency_key,request_digest,status,created_at)
  VALUES(?,?,?,?,?,?)`).run(actorId,'agent.turn.start','remote-fixture',canary,'pending',iso);
 assert.equal(eraser.erase(scope).status,'refused','unknown command replay scope must not be guessed');
 assert.ok(await stores.turns.getTurn(turn.turnId));
 db.prepare("DELETE FROM vict_command_idempotency WHERE idempotency_key='remote-fixture'").run();
 // Reader predates erasure; completion is not reported until WAL truncation passes.
 const reader=openDatabase({path,busyTimeoutMs:50});
 reader.db.exec('BEGIN');
 assert.ok(reader.db.prepare('SELECT 1 FROM vict_agent_turn WHERE turn_id=?').get(turn.turnId));
 try{
  assert.equal(eraser.erase(scope).status,'checkpoint-pending');
  assert.equal(await stores.turns.getTurn(turn.turnId),undefined);
  assert.deepEqual(await stores.streamLedger.listEventsFrom(turn.streamId,0),[]);
  assert.ok(await stores.turns.getTurn('keep-turn'));
  assert.equal((await stores.streamLedger.listEventsFrom('keep-stream',0)).length,1);
  assert.equal(db.prepare('SELECT count(*) n FROM vict_audit_event').get().n,1);
  for(const table of ['vict_agent_turn_cancel','vict_agent_turn_tool_slot','vict_agent_tool_invocation','vict_agent_approval']){
   assert.equal(db.prepare('SELECT count(*) n FROM '+table).get().n,0);
  }
  assert.throws(()=>db.prepare('INSERT INTO vict_agent_turn_tool_slot VALUES (?,?,?,?,?)').run(turn.turnId,'tool-late',canary,0,'call-late'));
  assert.throws(()=>db.prepare('INSERT INTO vict_audit_event VALUES (?,?,?,?,?,?,?)').run('audit-late',iso,actorId,'approval.decided','approval','approval-delete',canary));
  await assert.rejects(stores.turns.createTurnIntent({...turn,turnId:'late-turn',streamId:'late-stream'}));
  await assert.rejects(stores.streamLedger.appendEvent(marker(turn.streamId)));
 }finally{reader.db.exec('ROLLBACK');reader.close();}
 assert.equal(eraser.erase(scope).status,'erased');
 assert.equal(existsSync(path+'-wal')?statSync(path+'-wal').size:0,0);
 assert.equal(readFileSync(path).includes(Buffer.from(canary)),false);
 assert.equal(eraser.erase(scope).status,'erased');
 assert.equal(eraser.erase({...scope,fenceId:'wrong-confirmation'}).status,'refused');
 handle.close();
 handle=openDatabase({path,busyTimeoutMs:50});db=handle.db;
 stores=createSqliteAgentControlStores({database:db});
 try{
  await assert.rejects(stores.turns.createTurnIntent({...turn,turnId:'reopened-attempt',streamId:'reopened-stream'}));
  await assert.rejects(stores.streamLedger.appendEvent(marker(turn.streamId)));
  assert.ok(await stores.turns.getTurn('keep-turn'));
 }finally{handle.close();}
});

test('tree Control erasure is atomic across exact members, refuses leaf reuse and preserves a sibling',async()=>{
 const path=join(mkdtempSync(join(tmpdir(),'vict-control-tree-proof-')),'control.sqlite');
 let handle=openDatabase({path,busyTimeoutMs:50});
 const a='owner.tree';
 const binding={actorId:a,ownerReceiptId:'owner-confirmation-new',lineageRevision:'branch-tree-v1:'+'e'.repeat(64),threadIds:['branch-thread','root-thread']};
 let approved=true;
 const install=()=>createSqliteConversationControlErasure({database:handle.db,verifyFence:x=>x.actorId===a,
   verifyTreeFence:x=>approved&&x.actorId===a&&x.ownerReceiptId===binding.ownerReceiptId&&x.lineageRevision===binding.lineageRevision&&
      JSON.stringify(x.threadIds)===JSON.stringify(binding.threadIds)});
 const stores=createSqliteAgentControlStores({database:handle.db});
 let eraser=install();
 try{
  const seed=async(id)=>stores.turns.createTurnIntent({turnId:'turn-'+id,streamId:'stream-'+id,threadId:id,
    actorId:a,agentProfileVersion:'fixture',inputSummary:'content '+id,status:'intent',createdAt:1,updatedAt:1});
  for(const id of [...binding.threadIds,'keep-thread','legacy-thread'])await seed(id);
  const snapshot=()=>handle.db.prepare('SELECT thread_id,input_summary,status FROM vict_agent_turn ORDER BY thread_id').all();
  const root=await stores.turns.getTurn('turn-root-thread');
  assert.ok(root);
  handle.db.prepare("UPDATE vict_agent_turn SET status='completed' WHERE thread_id<>'root-thread'").run();
  const original=snapshot();
  assert.equal(eraser.eraseTree(binding).status,'refused');
  assert.deepEqual(snapshot(),original);
  assert.equal(handle.db.prepare('SELECT count(*) n FROM vict_erased_conversation').get().n,0);
  handle.db.prepare("UPDATE vict_agent_turn SET status='completed' WHERE thread_id='root-thread'").run();
  assert.equal(eraser.eraseTree({...binding,threadIds:['branch-thread']}).status,'refused');
  assert.equal(eraser.eraseTree({...binding,threadIds:[...binding.threadIds,'keep-thread']}).status,'refused');
  assert.equal(eraser.eraseTree({...binding,threadIds:['root-thread','root-thread']}).status,'refused');
  assert.equal(eraser.eraseTree({...binding,lineageRevision:'leaf-only.old'}).status,'refused');
  const legacy={actorId:a,threadId:'legacy-thread',fenceId:'legacy-confirmation'};
  assert.equal(eraser.erase(legacy).status,'erased');
  assert.equal(eraser.eraseTree({...binding,ownerReceiptId:legacy.fenceId}).status,'refused');
  const beforeCommit=snapshot();
  const reader=openDatabase({path,busyTimeoutMs:50});
  reader.db.exec('BEGIN');
  reader.db.prepare('SELECT count(*) n FROM vict_agent_turn').get();
  try{
    assert.equal(eraser.eraseTree(binding).status,'checkpoint-pending');
    assert.deepEqual(snapshot(),beforeCommit.filter(r=>r.thread_id==='keep-thread'));
    assert.equal(eraser.erase({actorId:a,threadId:'root-thread',fenceId:binding.ownerReceiptId}).status,'refused');
    assert.equal(eraser.erase({actorId:a,threadId:'keep-thread',fenceId:binding.ownerReceiptId}).status,'refused');
    await assert.rejects(seed('root-thread'));
  }finally{reader.db.exec('ROLLBACK');reader.close();}
  handle.close();handle=openDatabase({path,busyTimeoutMs:50});eraser=install();
  approved=false;
  assert.equal(eraser.eraseTree(binding).status,'refused');
  approved=true;
  assert.equal(eraser.eraseTree({...binding,threadIds:[...binding.threadIds].reverse()}).status,'erased');
  assert.deepEqual(snapshot(),beforeCommit.filter(r=>r.thread_id==='keep-thread'));
  assert.equal(handle.db.prepare('SELECT count(*) n FROM vict_erased_control_tree_member').get().n,2);
 }finally{handle.close();}
});
