// Maintenance through the existing unbranched retention/deletion ports may
// remove a referenced ancestor. Until a governed lifecycle exists, fail
// closed for a branch-enabled store in the single-process LibSQL envelope.
const protectedStores = new WeakSet<object>();
interface GuardedTurnStamp {
  readonly turnId: string;
  readonly participantId: string;
  readonly activationVersion: string;
  readonly agentProfileVersion: string;
}
export interface GuardedConversationLifecycle {
  initializeEmptyQualificationStore(): Promise<void>;
  revision(): Promise<bigint>;
  stampTurn(input: {
    readonly threadId: string;
    readonly resourceId: string;
    readonly stamp: GuardedTurnStamp;
    readonly rows: readonly { readonly messageId: string; readonly role: 'user' | 'assistant' }[];
  }): Promise<void>;
}
const guardedStores = new WeakMap<object, GuardedConversationLifecycle>();
export function protectGuardedBranchStore(store: object, lifecycle: GuardedConversationLifecycle): void {
  protectBranchStore(store);
  guardedStores.set(store, lifecycle);
}
export const isGuardedBranchStore = (store: object): boolean => guardedStores.has(store);
export const guardedBranchLifecycle = (store: object): GuardedConversationLifecycle | undefined =>
  guardedStores.get(store);
export const guardedBranchMemoryOptions = (
  store: object,
): Readonly<{ dedicatedConversationTree?: true }> =>
  isGuardedBranchStore(store)
    ? Object.freeze({ dedicatedConversationTree: true })
    : Object.freeze({});
export const protectBranchStore = (store: object): void => {
  protectedStores.add(store);
};
export const isBranchStore = (store: object): boolean => protectedStores.has(store);
export function assertUnbranchedMaintenance(store: object): void {
  if (protectedStores.has(store)) throw new Error('VICT_MASTRA_BRANCH_MAINTENANCE_UNAVAILABLE');
}
export function assertBranchStoreAgentMode(store: object, shared: boolean): void {
  if (!shared && protectedStores.has(store))
    throw new Error('VICT_MASTRA_BRANCH_REQUIRES_SHARED_TRANSCRIPT');
}
