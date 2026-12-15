import { createHash,randomUUID } from 'node:crypto';
import type { AgentDeletionOutcome, AuthenticatedActorContext, ConversationDeletionCoordinator } from '@victframework/runtime';
import { assertScopeForActor } from './control-plane.js';

export const OWNER_CONVERSATION_DELETE_COMMAND = 'conversation.delete' as const;
export const OWNER_CONVERSATION_DELETE_CONFIRMATION_TTL_MS = 600_000;

export type OwnerConversationDeleteTarget = Readonly<{
  actorId: string;
  workspaceId: string;
  chatId: string;
  conversationId: string;
  archiveRevision: number;
  lineageRevision: string;
  releaseVersion: string;
  tree?:OwnerConversationDeleteTree;
}>;
export type OwnerConversationDeleteGrant = Readonly<{
  receiptId: string;
  target: OwnerConversationDeleteTarget;
  expiresAt: number;
}>;
export type OwnerConversationDeleteFence = Readonly<{
  receiptId: string;
  target: OwnerConversationDeleteTarget;
  state: 'deleting' | 'deleted';
}>;
export type OwnerConversationDeleteState = 'refused' | 'unavailable' | 'deleting' | 'deleted';

export type OwnerConversationDeleteTree = Readonly<{
  nativeRootId:string; nativeResourceId:string; nativeTopologyRevision:string;
  nativeThreadIds:readonly string[]; controlThreadIds:readonly string[];
}>;

export type OwnerConversationDeleteTreeTarget = OwnerConversationDeleteTarget & Readonly<{tree:OwnerConversationDeleteTree}>;
export type OwnerConversationDeleteTreeFence = OwnerConversationDeleteFence & Readonly<{target:OwnerConversationDeleteTreeTarget}>;

export interface OwnerConversationDeleteTreeCoordinator {
  /** Resume the exact verified owner fence under a trusted host-held recovery lease. */
  deleteConversationTree(fence:OwnerConversationDeleteTreeFence):Promise<Readonly<{
    status:'pending'|'completed';
    receiptId:string;
    operationId:string;
    lineageRevision:string;
    completedSteps:readonly ('application-domain'|'control-tree'|'memory-tree'|'cold-database-files')[];
  }>>;
}

type Selection = Readonly<{workspaceId: string; chatId: string; archiveRevision: number}>;
type Confirmation = Selection & Readonly<{confirmation: Readonly<{receiptId: string}>}>;

export interface OwnerConversationDeleteTransaction {
  /** Read only under the authenticated scope; unknown lineage is never safe. */
  readCurrent(actorId: string, workspaceId: string, chatId: string): Readonly<{
    target: OwnerConversationDeleteTarget;
    title: string;
    userCreated: boolean;
    archived: boolean;
    busy: boolean;
    lineage: 'leaf' | 'exclusive-tree' | 'referenced' | 'unknown';
  }> | undefined;
  readGrant(receiptId: string): OwnerConversationDeleteGrant | undefined;
  readFence(receiptId: string): OwnerConversationDeleteFence | undefined;
  /** A chat/thread fence is unique even if the user prepared multiple grants. */
  readTargetFence(target: OwnerConversationDeleteTarget): OwnerConversationDeleteFence | undefined;
  /** Attest that the fence still excludes surviving references and new lineage writers. Unknown is false. */
  hasExclusiveLeafFence(fence: OwnerConversationDeleteFence): boolean;
  /** Full-set durable admission/lineage ownership cannot be inferred from a leaf fence. */
  hasExclusiveTreeFence?(fence:OwnerConversationDeleteTreeFence):boolean;
  putGrant(grant: OwnerConversationDeleteGrant): void;
  revokeGrant(receiptId: string): void;
  /** Remove the active grant and insert the durable fence in the SAME transaction. */
  consumeAndFence(grant: OwnerConversationDeleteGrant): void;
  finish(fence: OwnerConversationDeleteFence): void;
}

/**
 * Trusted owner-domain authority, supplied by the application, not request data.
 * Transactions must serialize archive, admission, restore and lineage writers.
 * The durable fence must deny reads/admission/replay/lineage mutations before
 * callers reach a content store. For multi-host, share the SAME durable authority
 * and implement a single recovery/dispatch lease; this candidate is single-host.
 */
export interface OwnerConversationDeleteAuthority {
  transaction<T>(fn: (tx: OwnerConversationDeleteTransaction) => T): T;
  /** Enumerate persistent deleting fences, not raw selections supplied by a client. */
  listDeleting(): readonly OwnerConversationDeleteFence[];
  /** Scope-specific readiness of the installed domain+control erasure adapter, never a UI flag. */
  canErase(target: OwnerConversationDeleteTarget): boolean;
  canEraseTree?(target:OwnerConversationDeleteTreeTarget):boolean;
}

type Coordinator = Pick<ConversationDeletionCoordinator,'deleteConversation'>;

const token = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:@-]{0,127}$/.test(v);
const revision = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const fields = (value: unknown, expected: readonly string[]): boolean =>
  typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype &&
  Reflect.ownKeys(value).length === expected.length && expected.every(key =>
    Object.hasOwn(Object.getOwnPropertyDescriptor(value,key) ?? {},'value'));
function selection(value: unknown,confirmed = false): value is Selection {
  if (!fields(value, confirmed ? ['workspaceId','chatId','archiveRevision','confirmation'] :
    ['workspaceId','chatId','archiveRevision'])) return false;
  const v=value as Selection;
  return token(v.workspaceId) && token(v.chatId) && revision(v.archiveRevision);
}
const exactMembers=(members:readonly string[])=>Array.isArray(members)&&members.length>0&&members.every(token)&&new Set(members).size===members.length;
const topologyRevision=(value:unknown):value is string=>typeof value==='string'&&/^(0|[1-9][0-9]{0,18})$/.test(value)&&BigInt(value)<9223372036854775807n;

/** Canonical digest binding the confirmed user, archive, release, native tree and Control set. */
export function ownerConversationDeleteTreeStamp(target:Omit<OwnerConversationDeleteTreeTarget,'lineageRevision'>) {
  const tree=target.tree;
  if(!token(tree.nativeRootId)||!token(tree.nativeResourceId)||!topologyRevision(tree.nativeTopologyRevision)||
    !exactMembers(tree.nativeThreadIds)||!tree.nativeThreadIds.includes(tree.nativeRootId)||
    !exactMembers(tree.controlThreadIds)||!tree.controlThreadIds.includes('vict-conv-'+target.conversationId))return;
  return 'branch-tree-v1:'+createHash('sha256').update(JSON.stringify([
    target.actorId,target.workspaceId,target.chatId,target.conversationId,target.archiveRevision,target.releaseVersion,
    tree.nativeRootId,tree.nativeResourceId,tree.nativeTopologyRevision,[...tree.nativeThreadIds].sort(),[...tree.controlThreadIds].sort(),
  ])).digest('hex');
}

function treeTarget(target:OwnerConversationDeleteTarget):target is OwnerConversationDeleteTreeTarget {
  return target.tree!==undefined&&ownerConversationDeleteTreeStamp({...target,tree:target.tree})===target.lineageRevision;
}
function treeFence(fence:OwnerConversationDeleteFence):fence is OwnerConversationDeleteTreeFence {
  return treeTarget(fence.target);
}
function validScope(target:OwnerConversationDeleteTarget) {
  return target.tree===undefined ? !target.lineageRevision.startsWith('branch-tree-v1:') : treeTarget(target);
}
function sameScope(a:OwnerConversationDeleteTarget,b:OwnerConversationDeleteTarget) {
  return validScope(a)&&validScope(b)&&(a.tree===undefined)===(b.tree===undefined);
}
const snapshotTarget=(target:OwnerConversationDeleteTarget):OwnerConversationDeleteTarget=>target.tree
  ? {...target,tree:{...target.tree,nativeThreadIds:[...target.tree.nativeThreadIds].sort(),controlThreadIds:[...target.tree.controlThreadIds].sort()}}
  : {...target};

const matches = (target: OwnerConversationDeleteTarget, actorId: string, input: Selection) =>
  target.actorId === actorId && target.workspaceId === input.workspaceId &&
  target.chatId === input.chatId && target.archiveRevision === input.archiveRevision;
const sameTarget = (a: OwnerConversationDeleteTarget,b: OwnerConversationDeleteTarget) =>
  matches(a,b.actorId,b) && a.conversationId === b.conversationId &&
  a.lineageRevision === b.lineageRevision && a.releaseVersion === b.releaseVersion && sameScope(a,b);
const result = (status: OwnerConversationDeleteState) => Object.freeze({status});

function reportsCompletion(outcome: AgentDeletionOutcome, conversationId: string) {
  return outcome.status === 'completed' && outcome.conversationId === conversationId &&
    outcome.completedSteps.length === 2 && outcome.completedSteps[0] === 'application-domain' &&
    outcome.completedSteps[1] === 'memory-store';
}

/**
 * Separately registered first-class owner command candidate. It never appears in a
 * model capability catalog or generic native resource mutation. It has no default
 * host registration. The owner adapter provides a real domain port combining all
 * app and native-control erasure plus the existing governed Mastra port through
 * the VICT coordinator; missing scope authority is a hard refusal.
 */
export class OwnerConversationDeleteCommand {
  readonly #authority: OwnerConversationDeleteAuthority;
  readonly #coordinator: Coordinator;
  readonly #treeCoordinator:OwnerConversationDeleteTreeCoordinator|undefined;
  readonly #clock: () => number;
  readonly #active = new Set<string>();

  constructor(options: Readonly<{authority: OwnerConversationDeleteAuthority; coordinator: Coordinator; treeCoordinator?:OwnerConversationDeleteTreeCoordinator; clock?: () => number}>) {
    this.#authority=options.authority;
    this.#coordinator=options.coordinator;
    this.#treeCoordinator=options.treeCoordinator;
    this.#clock=options.clock ?? Date.now;
  }

  #eligible(tx: OwnerConversationDeleteTransaction, actorId: string, input: Selection) {
    const current=tx.readCurrent(actorId,input.workspaceId,input.chatId);
    const target=current?.target;
    if (!current || !target || !matches(target,actorId,input) || !token(target.conversationId) ||
        !token(target.lineageRevision) || !token(target.releaseVersion) || current.userCreated !== true || current.archived !== true ||
        current.busy !== false || !validScope(target) || tx.readTargetFence(target)) return;
    if (treeTarget(target)) {
      if (current.lineage!=='exclusive-tree'||!this.#treeCoordinator||!tx.hasExclusiveTreeFence||this.#authority.canEraseTree?.(target)!==true)return;
    }else if(current.lineage!=='leaf'||this.#authority.canErase(target)!==true)return;
    return current;
  }

  prepare(actor: AuthenticatedActorContext,input: unknown) {
    assertScopeForActor(actor,OWNER_CONVERSATION_DELETE_COMMAND);
    if (!selection(input)) return Object.freeze({status:'refused' as const});
    try { return this.#authority.transaction(tx => {
      const current=this.#eligible(tx,actor.actorId,input);
      if (!current) return Object.freeze({status:'refused' as const});
      const receiptId=randomUUID();
      const expiresAt=this.#clock()+OWNER_CONVERSATION_DELETE_CONFIRMATION_TTL_MS;
      tx.putGrant({receiptId,target:snapshotTarget(current.target),expiresAt});
      return Object.freeze({status:'confirmation-required' as const,receiptId,expiresAt,title:current.title});
    }); } catch { return result('unavailable'); }
  }

  cancel(actor: AuthenticatedActorContext,input: unknown) {
    assertScopeForActor(actor,OWNER_CONVERSATION_DELETE_COMMAND);
    if (!selection(input,true)) return result('refused');
    const confirmation=(input as Confirmation).confirmation;
    if (!fields(confirmation,['receiptId']) || !token(confirmation.receiptId)) return result('refused');
    try { return this.#authority.transaction(tx=>{
      const grant=tx.readGrant(confirmation.receiptId);
      if (!grant || !matches(grant.target,actor.actorId,input)) return result('refused');
      tx.revokeGrant(grant.receiptId);
      return Object.freeze({status:'cancelled' as const});
    }); } catch { return result('unavailable'); }
  }

  async confirm(actor: AuthenticatedActorContext,input: unknown) {
    assertScopeForActor(actor,OWNER_CONVERSATION_DELETE_COMMAND);
    if (!selection(input,true)) return result('refused');
    const confirmation=(input as Confirmation).confirmation;
    if (!fields(confirmation,['receiptId']) || !token(confirmation.receiptId)) return result('refused');
    let accepted: OwnerConversationDeleteFence|OwnerConversationDeleteState;
    try { accepted=this.#authority.transaction<OwnerConversationDeleteFence|OwnerConversationDeleteState>(tx => {
      const prior=tx.readFence(confirmation.receiptId);
      // Same-scope replay is a status read only; never re-dispatches.
      if (prior) return validScope(prior.target)&&matches(prior.target,actor.actorId,input) ? prior.state : 'refused';
      const grant=tx.readGrant(confirmation.receiptId);
      if (!grant || !matches(grant.target,actor.actorId,input) || grant.expiresAt <= this.#clock()) return 'refused';
      const current=this.#eligible(tx,actor.actorId,input);
      if (!current || !sameTarget(grant.target,current.target)) return 'refused';
      tx.consumeAndFence(grant);
      const fence=tx.readFence(grant.receiptId);
      if (!fence || fence.state !== 'deleting' || !sameTarget(fence.target,grant.target)) {
        throw new Error('VICT_CONVERSATION_DELETE_FENCE_NOT_DURABLE');
      }
      return fence;
    }); } catch { return result('unavailable'); }
    return typeof accepted === 'string' ? result(accepted) : this.#dispatch(accepted);
  }

  /** Trusted startup hook; not an owner command or HTTP request target. */
  async resumeFenced() {
    for (const fence of this.#authority.listDeleting()) await this.#dispatch(fence);
  }

  async #dispatch(fence: OwnerConversationDeleteFence) {
    if (this.#active.has(fence.receiptId)) return result('deleting');
    this.#active.add(fence.receiptId);
    try {
      const {current,exclusive}=this.#authority.transaction(tx=>{
        const current=tx.readFence(fence.receiptId);
        return {current,exclusive:current?.state==='deleting' && (treeFence(current)?tx.hasExclusiveTreeFence?.(current)===true:validScope(current.target)&&tx.hasExclusiveLeafFence(current)===true)};
      });
      if (!current || !sameTarget(current.target,fence.target)) return result('refused');
      if (current.state === 'deleted') return result('deleted');
      if(!exclusive)return result('deleting');
      if(treeFence(current)){
        if(!this.#treeCoordinator||this.#authority.canEraseTree?.(current.target)!==true)return result('deleting');
        const outcome=await this.#treeCoordinator.deleteConversationTree(current);
        const steps=['application-domain','control-tree','memory-tree','cold-database-files'];
        if(outcome.status!=='completed'||outcome.receiptId!==current.receiptId||
          outcome.operationId!=='vict-tree-'+current.receiptId||outcome.lineageRevision!==current.target.lineageRevision||
          outcome.completedSteps.length!==steps.length||!steps.every((step,i)=>outcome.completedSteps[i]===step))return result('deleting');
      }else{
        if(!validScope(current.target)||this.#authority.canErase(current.target)!==true)return result('deleting');
        const outcome=await this.#coordinator.deleteConversation({
          actorId:current.target.actorId,conversationId:current.target.conversationId,
        });
        if(!reportsCompletion(outcome,current.target.conversationId))return result('deleting');
      }
      const complete=this.#authority.transaction(tx=>{
        const persisted=tx.readFence(current.receiptId);
        if (!persisted || !sameTarget(persisted.target,current.target)) return false;
        tx.finish(persisted);
        const final=tx.readFence(current.receiptId);
        return final?.state==='deleted' && sameTarget(final.target,current.target);
      });
      return result(complete?'deleted':'deleting');
    } catch {
      return result('deleting');
    } finally {
      this.#active.delete(fence.receiptId);
    }
  }
}
