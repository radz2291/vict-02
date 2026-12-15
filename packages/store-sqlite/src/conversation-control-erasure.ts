import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { inTransaction } from './driver.js';
import { readSchemaVersion } from './migrations.js';

export type SqliteConversationControlFence = Readonly<{actorId:string;threadId:string;fenceId:string}>;
export type SqliteConversationControlTreeFence = Readonly<{
  actorId:string; ownerReceiptId:string; lineageRevision:string; threadIds:readonly string[];
}>;
export type SqliteConversationControlErasureStatus = 'refused'|'erased'|'checkpoint-pending'|'unavailable';

/**
 * Opt-in for an isolated local conversation control DB only. The host must
 * retire remote agent commands, externally fence all writers/readers, and
 * verify the exact durable owner fence (including lineage) at each attempt.
 * It remains responsible for app metadata, Mastra memory, and read fencing.
 * This adapter does not assert disk sanitization or deletion of external copies.
 */
export function createSqliteConversationControlErasure(options: Readonly<{
  database:DatabaseSync;
  verifyFence:(scope:SqliteConversationControlFence)=>boolean;
  verifyTreeFence?:(scope:SqliteConversationControlTreeFence)=>boolean;
}>) {
  const {database:db,verifyFence}=options;
  if(readSchemaVersion(db)!==12)throw new Error('VICT_CONTROL_ERASURE_SCHEMA_UNSUPPORTED');
  db.exec('PRAGMA foreign_keys=ON;');
  // Require a known exact schema rather than silently interpreting new status
  // values or new persistence tables. Installation is explicit; regular store
  // opens do not install or expose destructive operations.
  inTransaction(db,()=>db.exec(`
    CREATE TABLE IF NOT EXISTS vict_erased_conversation (
      thread_id TEXT PRIMARY KEY,
      actor_id TEXT NOT NULL,
      fence_id TEXT NOT NULL UNIQUE
    ) STRICT;
    CREATE TABLE IF NOT EXISTS vict_erased_conversation_ref (
      kind TEXT NOT NULL CHECK (kind IN ('stream','agent-turn','approval')),
      ref_id TEXT NOT NULL,
      thread_id TEXT NOT NULL REFERENCES vict_erased_conversation(thread_id),
      PRIMARY KEY(kind,ref_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS vict_erased_control_tree (
      owner_receipt_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL,
      lineage_revision TEXT NOT NULL, members TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS vict_erased_control_tree_member (
      thread_id TEXT PRIMARY KEY REFERENCES vict_erased_conversation(thread_id),
      owner_receipt_id TEXT NOT NULL REFERENCES vict_erased_control_tree(owner_receipt_id)
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS vict_erased_turn_no_insert BEFORE INSERT ON vict_agent_turn
      WHEN EXISTS (SELECT 1 FROM vict_erased_conversation WHERE thread_id=NEW.thread_id)
      OR EXISTS (SELECT 1 FROM vict_erased_conversation_ref WHERE kind='agent-turn' AND ref_id=NEW.turn_id)
      BEGIN SELECT RAISE(ABORT,'VICT_CONTROL_ERASED_CONVERSATION'); END;
    CREATE TRIGGER IF NOT EXISTS vict_erased_stream_no_insert BEFORE INSERT ON vict_agent_stream
      WHEN EXISTS (SELECT 1 FROM vict_erased_conversation_ref WHERE kind='stream' AND ref_id=NEW.stream_id)
      BEGIN SELECT RAISE(ABORT,'VICT_CONTROL_ERASED_CONVERSATION'); END;
    CREATE TRIGGER IF NOT EXISTS vict_erased_event_no_insert BEFORE INSERT ON vict_agent_stream_event
      WHEN EXISTS (SELECT 1 FROM vict_erased_conversation_ref WHERE kind='stream' AND ref_id=NEW.stream_id)
      BEGIN SELECT RAISE(ABORT,'VICT_CONTROL_ERASED_CONVERSATION'); END;
    CREATE TRIGGER IF NOT EXISTS vict_erased_slot_no_insert BEFORE INSERT ON vict_agent_turn_tool_slot
      WHEN EXISTS (SELECT 1 FROM vict_erased_conversation_ref WHERE kind='agent-turn' AND ref_id=NEW.turn_id)
      BEGIN SELECT RAISE(ABORT,'VICT_CONTROL_ERASED_CONVERSATION'); END;
    CREATE TRIGGER IF NOT EXISTS vict_erased_audit_no_insert BEFORE INSERT ON vict_audit_event
      WHEN EXISTS (SELECT 1 FROM vict_erased_conversation_ref WHERE kind=NEW.subject_type AND ref_id=NEW.subject_id)
      BEGIN SELECT RAISE(ABORT,'VICT_CONTROL_ERASED_CONVERSATION'); END;
  `));
  const valid=(value:unknown):value is string=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/.test(value);
  const result=(status:SqliteConversationControlErasureStatus)=>Object.freeze({status});
  function containsRemoteCommands(){
    return !!db.prepare("SELECT 1 FROM vict_command_idempotency WHERE command GLOB 'agent.*' LIMIT 1").get();
  }
  function transact(check:()=>boolean){
    try {
      const mode=db.prepare('PRAGMA journal_mode').get()?.journal_mode;
      if(mode!=='wal'&&mode!=='memory')return result('unavailable');
      db.exec('PRAGMA secure_delete=ON;');
      if(db.prepare('PRAGMA secure_delete').get()?.secure_delete!==1)return result('unavailable');
      if(!inTransaction(db,check))return result('refused');
      if(mode==='wal'){
        const checkpoint=db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
        if(checkpoint?.busy!==0||checkpoint.log!==0||checkpoint.checkpointed!==0)return result('checkpoint-pending');
      }
      return result('erased');
    }catch{return result('unavailable');}
  }
  function canEraseOne(binding:SqliteConversationControlFence){
    const previous=db.prepare('SELECT actor_id,fence_id FROM vict_erased_conversation WHERE thread_id=?').get(binding.threadId);
    if(previous)return previous.actor_id===binding.actorId&&previous.fence_id===binding.fenceId;
    if(db.prepare("SELECT 1 FROM vict_agent_turn WHERE thread_id=? AND (actor_id<>? OR status NOT IN ('completed','failed','cancelled')) LIMIT 1").get(binding.threadId,binding.actorId))return false;
    if(db.prepare(`SELECT 1 FROM vict_agent_tool_invocation i JOIN vict_agent_turn t ON t.turn_id=i.turn_id
      WHERE t.thread_id=? AND (i.actor_id<>? OR i.status NOT IN ('completed','failed','declined','cancelled')) LIMIT 1`).get(binding.threadId,binding.actorId))return false;
    if(db.prepare(`SELECT 1 FROM vict_agent_approval a JOIN vict_agent_turn t ON t.turn_id=a.turn_id
      WHERE t.thread_id=? AND (a.actor_id<>? OR a.status='pending') LIMIT 1`).get(binding.threadId,binding.actorId))return false;
    if(db.prepare(`SELECT 1 FROM vict_agent_turn target JOIN vict_agent_turn other ON target.stream_id=other.stream_id
      WHERE target.thread_id=? AND other.thread_id<>target.thread_id LIMIT 1`).get(binding.threadId))return false;
    return true;
  }
  function eraseOne(binding:SqliteConversationControlFence){
    if(db.prepare('SELECT 1 FROM vict_erased_conversation WHERE thread_id=?').get(binding.threadId))return;
    db.prepare('INSERT INTO vict_erased_conversation VALUES (?,?,?)').run(binding.threadId,binding.actorId,binding.fenceId);
    db.prepare("INSERT INTO vict_erased_conversation_ref SELECT 'agent-turn',turn_id,thread_id FROM vict_agent_turn WHERE thread_id=?").run(binding.threadId);
    db.prepare("INSERT INTO vict_erased_conversation_ref SELECT DISTINCT 'stream',stream_id,thread_id FROM vict_agent_turn WHERE thread_id=?").run(binding.threadId);
    db.prepare(`INSERT INTO vict_erased_conversation_ref SELECT 'approval',a.approval_id,t.thread_id FROM vict_agent_approval a
      JOIN vict_agent_turn t ON a.turn_id=t.turn_id WHERE t.thread_id=?`).run(binding.threadId);
    db.prepare(`DELETE FROM vict_audit_event WHERE EXISTS (SELECT 1 FROM vict_erased_conversation_ref x
      WHERE x.thread_id=? AND x.kind=subject_type AND x.ref_id=subject_id)`).run(binding.threadId);
    const turnIds='SELECT turn_id FROM vict_agent_turn WHERE thread_id=?';
    for(const table of ['vict_agent_approval','vict_agent_tool_invocation','vict_agent_turn_cancel','vict_agent_turn_tool_slot'] as const){
      db.prepare(`DELETE FROM ${table} WHERE turn_id IN (${turnIds})`).run(binding.threadId);
    }
    db.prepare('DELETE FROM vict_agent_turn WHERE thread_id=?').run(binding.threadId);
    const streamIds="SELECT ref_id FROM vict_erased_conversation_ref WHERE kind='stream' AND thread_id=?";
    db.prepare(`DELETE FROM vict_agent_stream_event WHERE stream_id IN (${streamIds})`).run(binding.threadId);
    db.prepare(`DELETE FROM vict_agent_stream WHERE stream_id IN (${streamIds})`).run(binding.threadId);
  }
  return Object.freeze({
    erase(scope:SqliteConversationControlFence){
      if(!scope||!valid(scope.actorId)||!valid(scope.threadId)||!valid(scope.fenceId))return result('refused');
      const binding=Object.freeze({actorId:scope.actorId,threadId:scope.threadId,fenceId:scope.fenceId});
      return transact(()=>{
        if(verifyFence(binding)!==true||containsRemoteCommands())return false;
        if(db.prepare('SELECT 1 FROM vict_erased_control_tree_member WHERE thread_id=? OR owner_receipt_id=?')
          .get(binding.threadId,binding.fenceId))return false;
        if(!canEraseOne(binding))return false;
        eraseOne(binding);
        return true;
      });
    },
    eraseTree(scope:SqliteConversationControlTreeFence){
      if(!scope||!valid(scope.actorId)||!valid(scope.ownerReceiptId)||!/^branch-tree-v1:[a-f0-9]{64}$/.test(scope.lineageRevision)||
        !Array.isArray(scope.threadIds)||scope.threadIds.length===0||!scope.threadIds.every(valid)||new Set(scope.threadIds).size!==scope.threadIds.length||
        typeof options.verifyTreeFence!=='function')return result('refused');
      const threadIds=Object.freeze([...scope.threadIds].sort());
      const binding=Object.freeze({actorId:scope.actorId,ownerReceiptId:scope.ownerReceiptId,lineageRevision:scope.lineageRevision,threadIds});
      const members=threadIds.map(threadId=>Object.freeze({actorId:binding.actorId,threadId,
        fenceId:'tree-member:'+createHash('sha256').update(JSON.stringify([binding.ownerReceiptId,threadId])).digest('hex'),
      }));
      return transact(()=>{
        if(options.verifyTreeFence?.(binding)!==true||containsRemoteCommands())return false;
        const stored=db.prepare('SELECT actor_id,lineage_revision,members FROM vict_erased_control_tree WHERE owner_receipt_id=?').get(binding.ownerReceiptId);
        if(stored){
          if(stored.actor_id!==binding.actorId||stored.lineage_revision!==binding.lineageRevision||stored.members!==JSON.stringify(threadIds))return false;
          const reserved=db.prepare(`SELECT m.thread_id,e.fence_id,e.actor_id FROM vict_erased_control_tree_member m
              JOIN vict_erased_conversation e ON e.thread_id=m.thread_id WHERE m.owner_receipt_id=? ORDER BY m.thread_id`).all(binding.ownerReceiptId);
          return reserved.length===members.length&&members.every((member,i)=>reserved[i]?.thread_id===member.threadId&&
            reserved[i]?.fence_id===member.fenceId&&reserved[i]?.actor_id===member.actorId);
        }
        // An already-used leaf receipt or partial/overlapping erasure cannot be adopted as a tree.
        if(db.prepare('SELECT 1 FROM vict_erased_conversation WHERE fence_id=?').get(binding.ownerReceiptId))return false;
        // Verify every native Control handle before writing the first tombstone or deleting any row.
        if(members.some(member=>db.prepare('SELECT 1 FROM vict_erased_conversation WHERE thread_id=? OR fence_id=?').get(member.threadId,member.fenceId)||!canEraseOne(member)))return false;
        db.prepare('INSERT INTO vict_erased_control_tree VALUES (?,?,?,?)').run(binding.ownerReceiptId,binding.actorId,binding.lineageRevision,JSON.stringify(threadIds));
        for(const member of members){
          eraseOne(member);
          db.prepare('INSERT INTO vict_erased_control_tree_member VALUES (?,?)').run(member.threadId,binding.ownerReceiptId);
        }
        return true;
      });
    },
  });
}
