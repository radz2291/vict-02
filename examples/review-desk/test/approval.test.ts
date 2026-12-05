import { describe, expect, it } from 'vitest';
import {
  defineDeskApprovalGraph,
  openDeskApproval,
  parseDeskApprovalInput,
} from '../src/approval.js';
import { openReviewDesk } from '../src/storage.js';

const exact = { actorId: 'owner', cutId: 'cut-current', expectedRevision: 2 };

describe('Review Desk: native approval graph', () => {
  it('normalizes the form using the trusted actor and rejects body actor claims', () => {
    expect(
      parseDeskApprovalInput('reviewer', { cutId: 'cut-current', expectedRevision: '2' }),
    ).toEqual({ ok: true, value: { ...exact, actorId: 'reviewer' } });
    expect(parseDeskApprovalInput('reviewer', { ...exact, expectedRevision: '2' }).ok).toBe(false);
    for (const expectedRevision of [' 2', '2.0', '02', '9007199254740992', 0, null]) {
      expect(parseDeskApprovalInput('owner', { cutId: 'cut-current', expectedRevision }).ok).toBe(
        false,
      );
    }
  });

  it('writes exactly one approval plus audit; refuses reviewer, stale, replaced, and completed cuts', async () => {
    const storage = openReviewDesk(':memory:');
    try {
      storage.seed();
      const approval = await openDeskApproval({ storage, revision: 'A' });
      for (const [input, outcome] of [
        [{ ...exact, actorId: 'reviewer' }, 'denied'],
        [{ ...exact, expectedRevision: 1 }, 'stale'],
        [{ ...exact, cutId: 'cut-replaced', expectedRevision: 1 }, 'stale'],
      ] as const) {
        expect(await approval.dispatchInput(input)).toMatchObject({
          outcome,
          activationVersion: approval.activationVersion,
        });
        expect(storage.audit()).toEqual([]);
        expect(storage.board()[0]).toMatchObject({ status: 'in_review', revision: 2 });
      }
      expect(await approval.dispatchInput(exact)).toMatchObject({
        outcome: 'approved',
        message: 'Cut approved.',
        cutId: exact.cutId,
        activationVersion: approval.activationVersion,
      });
      expect(await approval.dispatchInput(exact)).toMatchObject({ outcome: 'stale' });
      expect(await approval.dispatchInput({ ...exact, expectedRevision: 3 })).toMatchObject({
        outcome: 'not_in_review',
      });
      expect(storage.board()[0]).toMatchObject({ status: 'approved', revision: 3 });
      expect(storage.audit()).toEqual([
        { cutId: exact.cutId, actorId: exact.actorId, expectedRevision: 2, approvedRevision: 3 },
      ]);
    } finally {
      storage.close();
    }
  });

  it('refuses a stale approval even if the pure decision observed an eligible cut', async () => {
    const storage = openReviewDesk(':memory:');
    try {
      storage.seed();
      let competingWrite: string | undefined;
      const approval = await openDeskApproval({
        revision: 'A',
        storage: {
          readApproval(input) {
            const observed = storage.readApproval(input);
            competingWrite = storage.commitApproval(input).outcome;
            return observed;
          },
          commitApproval(input) {
            return storage.commitApproval(input);
          },
        },
      });
      expect(await approval.dispatchInput(exact)).toMatchObject({ outcome: 'stale' });
      expect(competingWrite).toBe('approved');
      expect(storage.audit()).toHaveLength(1);
    } finally {
      storage.close();
    }
  });

  it('does not persist a cut approval when the paired audit write path fails', async () => {
    const storage = openReviewDesk(':memory:', {
      beforeApprovalAudit() {
        throw new Error('injected audit failure');
      },
    });
    try {
      storage.seed();
      const approval = await openDeskApproval({ storage, revision: 'A' });
      await expect(approval.dispatchInput(exact)).rejects.toThrow('DESK_APPROVAL_RUN_FAILED');
      expect(storage.board()[0]).toMatchObject({ status: 'in_review', revision: 2 });
      expect(storage.audit()).toEqual([]);
    } finally {
      storage.close();
    }
  });

  it('changes only the declared terminal binding, executing its distinct fixed receipt', async () => {
    const a = defineDeskApprovalGraph('A');
    const b = defineDeskApprovalGraph('B');
    expect(a).toEqual({
      ...b,
      nodes: b.nodes.map((node) =>
        node.id === 'receipt' ? { ...node, capability: 'review-desk.approval.receipt.v1' } : node,
      ),
    });
    const storage = openReviewDesk(':memory:');
    try {
      storage.seed();
      const approvalA = await openDeskApproval({ storage, revision: 'A' });
      const approvalB = await openDeskApproval({ storage, revision: 'B' });
      expect(approvalB.activationVersion).not.toBe(approvalA.activationVersion);
      expect(await approvalA.catalog.get(approvalA.activationVersion)).toBeDefined();
      expect(await approvalB.dispatchInput(exact)).toMatchObject({
        outcome: 'approved',
        message: 'Cut approved and recorded in the review log.',
        activationVersion: approvalB.activationVersion,
      });
      expect(await approvalA.dispatchInput(exact)).toMatchObject({
        outcome: 'stale',
        activationVersion: approvalA.activationVersion,
      });
      expect(storage.audit()).toHaveLength(1);
    } finally {
      storage.close();
    }
  });
});
