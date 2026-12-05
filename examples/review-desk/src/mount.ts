import {
  DESK_APPROVAL_ENTRY_CAPABILITY,
  DESK_APPROVAL_ENTRY_REVISION,
  DESK_APPROVAL_INPUT_CONTRACT,
  openDeskApproval,
  parseDeskApprovalInput,
} from './approval.js';
import { compileDeskPlan } from './definition.js';
import type { MountedReviewBoard } from './local-ui.js';
import type { ReviewDeskStore } from './storage.js';

/** Bind a compiled UI action to the actual graph entry, not a parallel rule. */
export async function mountReviewBoard(storage: ReviewDeskStore, revision: 'A' | 'B') {
  const approval = await openDeskApproval({ storage, revision });
  const entry = approval.graph.nodes.find((node) => node.id === approval.graph.entry);
  if (!entry || !('capability' in entry) || entry.capability !== DESK_APPROVAL_ENTRY_CAPABILITY) {
    throw Error('UNBOUND_APPROVAL_GRAPH_ENTRY');
  }
  const plan = compileDeskPlan({
    id: entry.capability,
    revision: DESK_APPROVAL_ENTRY_REVISION,
    input: DESK_APPROVAL_INPUT_CONTRACT,
  });
  const host: MountedReviewBoard = Object.freeze({
    plan,
    activationVersion: approval.activationVersion,
    rows(resourceId: string) {
      if (resourceId === 'cuts')
        return storage.board().map((cut) => ({
          cutId: cut.id,
          title: cut.title,
          expectedRevision: cut.revision,
          status: cut.status,
        }));
      if (resourceId === 'reminders')
        return storage.inbox().map((reminder) => ({
          ...reminder,
          id: reminder.cutId + ':' + reminder.scheduledDay,
        }));
      return [];
    },
    async execute(
      actionId: string,
      trustedActorId: string,
      fields: Readonly<Record<string, unknown>>,
    ) {
      const action = Object.hasOwn(plan.actions, actionId) ? plan.actions[actionId] : undefined;
      if (
        !action ||
        action.kind !== 'capability' ||
        action.capabilityId !== entry.capability ||
        action.capabilityRevision !== DESK_APPROVAL_ENTRY_REVISION ||
        action.inputContractId !== DESK_APPROVAL_INPUT_CONTRACT.id
      ) {
        return { outcome: 'invalid', message: 'This action does not have an installed workflow.' };
      }
      const input = parseDeskApprovalInput(trustedActorId, fields);
      if (!input.ok)
        return { outcome: 'invalid', message: 'A valid cut and its revision are required.' };
      return await approval.dispatchInput(input.value);
    },
  });
  return { host, approval };
}
