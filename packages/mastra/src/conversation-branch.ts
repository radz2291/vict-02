import { createHash, randomUUID } from 'node:crypto';
import { Mastra } from '@mastra/core';
import { LibSQLStore } from '@mastra/libsql';
import { Memory } from '@mastra/memory';
import type { AgentTurnRecord } from '@victframework/runtime';
import {
  extractText, MastraThreadCoordinator, mastraResourceIdForActor, mastraThreadIdForConversation,
  conversationIdForThreadId, readSharedConversationIdentity,
} from './memory.js';
import { guardedBranchMemoryOptions, isBranchStore, isGuardedBranchStore } from './branch-store-protection.js';

export interface MastraConversationBranchOptions {
  readonly store: LibSQLStore;
  readonly threadCoordinator: MastraThreadCoordinator;
  /** Provided by the authenticated, workspace-authorizing host, never by a request body. */
  readonly actorId: string;
  authorizeConversation(conversationId: string): boolean | Promise<boolean>;
  /** Use the VICT control store's authenticated turn read, not adapter memory. */
  readTurn(turnId: string): Promise<AgentTurnRecord | undefined>;
}

export interface MastraBranchMessage {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly text: string;
  readonly sourceConversationId: string;
  readonly turnId: string;
  readonly participantId: string;
  readonly activationVersion: string;
  readonly agentProfileVersion: string;
}

export interface MastraBranchRelation {
  readonly conversationId: string;
  readonly parentConversationId: string;
  readonly cutoffMessageId: string;
  /** Absent on legacy inclusive branches. */
  readonly includeBranchPoint?: false;
}

export class VictMastraBranchError extends Error {
  constructor(readonly code: 'BRANCH_UNAVAILABLE' | 'BRANCH_BUSY' | 'BRANCH_REPLAY_CONFLICT' | 'BRANCH_NATIVE_DEPTH_LIMIT') {
    super(code);
    this.name = 'VictMastraBranchError';
  }
}

// Native @mastra/memory 1.43.0 walks depth starting at zero and rejects >100.
// Do not create a child that the pinned native SDK would be unable to read.
const nativeMaxParentLinks = 100;
const safeId = (value: string): boolean => typeof value === 'string' && value.length > 0 && !/[\u0000-\u001F\u007F]/u.test(value);
const forbidden = () => new VictMastraBranchError('BRANCH_UNAVAILABLE');

const memoryOptions = {
  lastMessages: false,
  workingMemory: { enabled: false },
  semanticRecall: false,
  observationalMemory: false,
} as const;

/** One trusted single-process, one-actor, local store composition. No model or
 * provider is loaded. Neither the browser nor the model gets a Memory handle. */
export function createMastraConversationBranchPort(options: MastraConversationBranchOptions) {
  const {store,threadCoordinator,actorId} = options;
  if (!(store instanceof LibSQLStore) || !(threadCoordinator instanceof MastraThreadCoordinator) || !safeId(actorId) || !isBranchStore(store)) throw forbidden();
  const resourceId = mastraResourceIdForActor(actorId);
  const guarded = isGuardedBranchStore(store), guardedOptions = guardedBranchMemoryOptions(store);
  const memory = new Memory({ storage:store, options:memoryOptions, ...guardedOptions });
  if (guarded && !(memory as Memory & { supportsGuardedConversationTreeWriter?:boolean }).supportsGuardedConversationTreeWriter)
    throw forbidden();
  if (!memory.supportsExclusiveResumableThreadBranching) throw forbidden();
  const authorize = async (conversationId: string) => {
    if (!safeId(conversationId) || !(await options.authorizeConversation(conversationId))) throw forbidden();
    return mastraThreadIdForConversation(conversationId);
  };
  async function ownedThread(threadId: string) {
    const thread = await memory.getThreadById({threadId,resourceId});
    if (thread?.id !== threadId || thread.resourceId !== resourceId) throw forbidden();
    return thread;
  }
  async function authorizedLineage(conversationId: string) {
    const threadId = await authorize(conversationId);
    await ownedThread(threadId);
    const {history} = await memory.getBranchHistory({threadId});
    if (history.at(-1)?.thread.id !== threadId) throw forbidden();
    for (const {thread} of history) {
      const ancestor = conversationIdForThreadId(thread.id);
      if (!ancestor || thread.resourceId !== resourceId || await authorize(ancestor) !== thread.id) throw forbidden();
    }
    return {threadId,history};
  }
  async function messagesFor(conversationId: string): Promise<readonly MastraBranchMessage[]> {
    const {threadId,history} = await authorizedLineage(conversationId);
    const allowed = new Set(history.map(({thread}) => thread.id));
    const {messages} = await memory.recall({threadId,resourceId,perPage:false,hideSignals:true});
    const receipts = new Map<string, AgentTurnRecord | undefined>();
    const visible: MastraBranchMessage[] = [];
    for (const message of messages) {
      if (message.resourceId !== resourceId || !message.threadId || !allowed.has(message.threadId)) throw forbidden();
      if (message.role !== 'user' && message.role !== 'assistant') continue;
      // Never surface raw tools, hidden payloads, or provider reasoning. VICT
      // stamps public rows only once, and interrupted/failed receipts don't qualify.
      const text = extractText(message.content);
      const tags = readSharedConversationIdentity(message.content.metadata?.victSharedConversation).sharedConversation;
      if (!text || !tags || !safeId(message.id)) continue;
      if (!receipts.has(tags.turnId)) receipts.set(tags.turnId,await options.readTurn(tags.turnId));
      const receipt = receipts.get(tags.turnId);
      if (!receipt || receipt.turnId !== tags.turnId || receipt.actorId !== actorId ||
          receipt.threadId !== message.threadId || receipt.status !== 'completed' ||
          receipt.agentProfileVersion !== tags.agentProfileVersion ||
          receipt.admission?.activationVersion !== tags.activationVersion) continue;
      const sourceConversationId = conversationIdForThreadId(message.threadId);
      if (!sourceConversationId) throw forbidden();
      visible.push(Object.freeze({id:message.id,role:message.role,text,sourceConversationId,...tags}));
    }
    return Object.freeze(visible);
  }
  function relation(childId:string, parentId:string, cutoffMessageId:string, includeBranchPoint?:false): MastraBranchRelation {
    const conversationId = conversationIdForThreadId(childId);
    const parentConversationId = conversationIdForThreadId(parentId);
    if (!conversationId || !parentConversationId || !safeId(cutoffMessageId)) throw forbidden();
    return Object.freeze({conversationId,parentConversationId,cutoffMessageId,
      ...(includeBranchPoint === false ? {includeBranchPoint:false as const} : {})});
  }
  async function parent(conversationId: string) {
    const {threadId,history} = await authorizedLineage(conversationId);
    const node = history.at(-1)?.branch;
    if (!node) return null;
    const direct = await memory.getParentThread({threadId});
    if (direct?.id !== node.parentThreadId || direct.resourceId !== resourceId) throw forbidden();
    return relation(threadId,direct.id,node.branchPointMessageId,node.includeBranchPoint);
  }
  async function listChildren(conversationId: string) {
    const {threadId} = await authorizedLineage(conversationId);
    const {branches} = await memory.listBranches({threadId,perPage:false});
    const visible: MastraBranchRelation[] = [];
    for (const {thread,branch} of branches) {
      const child = conversationIdForThreadId(thread.id);
      if (child && thread.resourceId === resourceId && branch.parentThreadId === threadId &&
          await options.authorizeConversation(child)) {
        await authorizedLineage(child);
        visible.push(relation(thread.id,threadId,branch.branchPointMessageId,branch.includeBranchPoint));
      }
    }
    return Object.freeze(visible);
  }
    async function branch(input: { conversationId: string; cutoffMessageId: string; requestId: string; includeBranchPoint?: false; editInheritedUser?: true }) {
        if (!safeId(input.cutoffMessageId) || !safeId(input.requestId) ||
            (input.includeBranchPoint !== undefined && input.includeBranchPoint !== false) ||
            (input.editInheritedUser !== undefined && (input.editInheritedUser !== true || input.includeBranchPoint !== false || !guarded)))
            throw forbidden();
        const { threadId, history } = await authorizedLineage(input.conversationId);
        // Destination is part of the idempotent request envelope. Reusing a key
        // with a different cutoff is refused; never dispatch or generate here.
        const child = mastraThreadIdForConversation('branch-' + createHash('sha256')
            .update(JSON.stringify(['vict.mastra.branch@1', actorId, threadId, input.requestId])).digest('hex'));
        return threadCoordinator.runWhileQuiescent([...history.map(({ thread }) => thread.id), child], resourceId, async () => {
            const visible = await messagesFor(input.conversationId);
            const anchor = visible.find(({ id }) => id === input.cutoffMessageId);
            if (!anchor || (input.editInheritedUser && anchor.role !== 'user'))
                throw forbidden();
            const directParent = input.editInheritedUser ? mastraThreadIdForConversation(anchor.sourceConversationId) : threadId;
            // Ancestor prefix through an inherited public row is shared by both
            // versions of the path. Keep one native physical source of truth,
            // preserve the exact selected path in the deterministic request id,
            // and validate both source and path under the same coordinator scope.
            const index = history.findIndex(({ thread }) => thread.id === directParent);
            if (index < 0)
                throw forbidden();
            if (index >= nativeMaxParentLinks)
                throw new VictMastraBranchError('BRANCH_NATIVE_DEPTH_LIMIT');
            const existing = await memory.getThreadById({ threadId: child, resourceId });
            if (existing) {
                const prior = (await memory.getBranchHistory({ threadId: child })).history.at(-1)?.branch;
                if (prior?.parentThreadId !== directParent || prior.branchPointMessageId !== input.cutoffMessageId || prior.includeBranchPoint !== input.includeBranchPoint)
                    throw new VictMastraBranchError('BRANCH_REPLAY_CONFLICT');
                if (!guarded)
                    return relation(child, directParent, input.cutoffMessageId, input.includeBranchPoint);
            }
            const branchMemory = new Memory({ storage: store, options: memoryOptions, ...guardedOptions });
            // Public Mastra ID generator keeps the same physical thread ID that will
            // be used by VICT admission, Stop, receipts, and the dedicated store.
            new Mastra({ storage: store, memory: { conversation: branchMemory },
                idGenerator: (context) => context?.idType === 'thread' && context.resourceId === resourceId ? child : randomUUID(),
            });
            const result = await branchMemory.branchThread({ threadId: directParent, branchPointMessageId: input.cutoffMessageId,
                includeBranchPoint: input.includeBranchPoint, idempotentThreadId: child });
            if (result.thread.id !== child || result.thread.resourceId !== resourceId ||
                result.branch.parentThreadId !== directParent || result.branch.branchPointMessageId !== input.cutoffMessageId ||
                result.branch.includeBranchPoint !== input.includeBranchPoint)
                throw forbidden();
            return relation(child, directParent, input.cutoffMessageId, input.includeBranchPoint);
        }).catch((error: unknown) => {
            if (error instanceof VictMastraBranchError)
                throw error;
            if (error instanceof Error && error.message === 'VICT_MASTRA_BRANCH_BUSY')
                throw new VictMastraBranchError('BRANCH_BUSY');
            throw forbidden();
        });
    }
  const clean = async <T>(operation:()=>Promise<T>):Promise<T> => {
    try { return await operation(); }
    catch (error:unknown) { if (error instanceof VictMastraBranchError) throw error; throw forbidden(); }
  };
  return Object.freeze({
    read: (conversationId:string) => clean(async ()=>{
      const threadId=await authorize(conversationId);
      // An owned app session may legitimately be empty before its first turn.
      // Don't mistake a thread belonging to another resource for that case.
      const physical=await memory.getThreadById({threadId});
      if (!physical) return Object.freeze([]) as readonly MastraBranchMessage[];
      if (physical.resourceId!==resourceId) throw forbidden();
      return messagesFor(conversationId);
    }),
    parent: (conversationId:string) => clean(()=>parent(conversationId)),
    listChildren: (conversationId:string) => clean(()=>listChildren(conversationId)),
    branch: (input:Parameters<typeof branch>[0]) => clean(()=>branch(input)),
  });
}
