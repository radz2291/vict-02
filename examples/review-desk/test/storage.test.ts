import assert from 'node:assert/strict';
import { mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { openReviewDesk } from '../src/storage.js';

function isolatedDb(run: (path: string) => void) {
  const root = mkdtempSync(join(tmpdir(), 'vict-review-desk-'));
  const path = join(root, 'fixture.sqlite');
  try {
    run(path);
  } finally {
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        unlinkSync(path + suffix);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    rmdirSync(root);
  }
}

test('approval rechecks actor and current revision; approval and audit survive a restart', () => {
  isolatedDb((path) => {
    const original = openReviewDesk(path);
    try {
      original.seed();
      const request = { actorId: 'owner', cutId: 'cut-current', expectedRevision: 2 };
      assert.deepEqual(original.readApproval(request), {
        owner: true,
        current: true,
        revision: 2,
        status: 'in_review',
      });
      assert.equal(original.commitApproval({ ...request, actorId: 'reviewer' }).outcome, 'denied');
      assert.equal(
        original.commitApproval({ ...request, cutId: 'cut-replaced', expectedRevision: 1 }).outcome,
        'stale',
      );
      assert.equal(original.commitApproval({ ...request, expectedRevision: 1 }).outcome, 'stale');
      assert.equal(original.board()[0]?.status, 'in_review');
      assert.equal(original.audit().length, 0);
      assert.deepEqual(original.commitApproval(request), {
        outcome: 'approved',
        cutId: 'cut-current',
      });
      assert.equal(original.commitApproval(request).outcome, 'stale');
      assert.equal(
        original.commitApproval({ ...request, expectedRevision: 3 }).outcome,
        'not_in_review',
      );
    } finally {
      original.close();
    }
    const reopened = openReviewDesk(path);
    try {
      reopened.seed(); // Idempotent bootstrap must not revert persisted changes.
      assert.equal(reopened.board()[0]?.status, 'approved');
      assert.equal(reopened.board()[0]?.revision, 3);
      assert.deepEqual(reopened.audit(), [
        { cutId: 'cut-current', actorId: 'owner', expectedRevision: 2, approvedRevision: 3 },
      ]);
    } finally {
      reopened.close();
    }
  });
});

test('a failure between the approval write and audit insertion rolls back both', () => {
  isolatedDb((path) => {
    const failing = openReviewDesk(path, {
      beforeApprovalAudit() {
        throw new Error('TEST_PAUSE_BEFORE_AUDIT');
      },
    });
    try {
      failing.seed();
      assert.throws(
        () =>
          failing.commitApproval({
            actorId: 'owner',
            cutId: 'cut-current',
            expectedRevision: 2,
          }),
        /TEST_PAUSE_BEFORE_AUDIT/,
      );
    } finally {
      failing.close();
    }
    const resumed = openReviewDesk(path);
    try {
      assert.equal(resumed.board()[0]?.status, 'in_review');
      assert.equal(resumed.board()[0]?.revision, 2);
      assert.deepEqual(resumed.audit(), []);
      assert.equal(
        resumed.commitApproval({ actorId: 'owner', cutId: 'cut-current', expectedRevision: 2 })
          .outcome,
        'approved',
      );
      assert.equal(resumed.audit().length, 1);
    } finally {
      resumed.close();
    }
  });
});

test('a synthetic current revision edit leaves the prior approval read stale, with no audit', () => {
  isolatedDb((path) => {
    const store = openReviewDesk(path);
    try {
      store.seed();
      const prior = { actorId: 'owner', cutId: 'cut-current', expectedRevision: 2 };
      assert.equal(store.readApproval(prior).revision, 2);
      assert.deepEqual(store.advanceRevision(prior.cutId, 2), { advanced: true });
      assert.deepEqual(store.advanceRevision(prior.cutId, 2), { advanced: false });
      assert.deepEqual(store.advanceRevision('cut-replaced', 1), { advanced: false });
      assert.equal(store.commitApproval(prior).outcome, 'stale');
      assert.deepEqual(store.audit(), []);
      assert.equal(store.board()[0]?.revision, 3);
      assert.equal(store.commitApproval({ ...prior, expectedRevision: 3 }).outcome, 'approved');
      assert.equal(store.audit().length, 1);
    } finally {
      store.close();
    }
  });
});

test('reminders use exact nominal time, guard against selection changes and do not duplicate after restart', () => {
  isolatedDb((path) => {
    const request = {
      cutId: 'cut-current',
      scheduledDay: '2026-12-01',
      scheduledAt: Date.UTC(2026, 11, 1, 1),
    };
    const first = openReviewDesk(path);
    try {
      first.seed();
      assert.deepEqual(first.listDueCuts(Date.UTC(2026, 11, 1)), []);
      assert.deepEqual(first.listDueCuts(request.scheduledAt), [{ cutId: 'cut-current' }]);
      assert.deepEqual(first.putReminder({ ...request, cutId: 'cut-replaced' }), {
        created: false,
      });
      assert.deepEqual(first.putReminder(request), { created: true });
      // Model lost acknowledgement by closing after commit, without relying on any in-memory receipt.
    } finally {
      first.close();
    }
    const reopened = openReviewDesk(path);
    try {
      assert.deepEqual(reopened.putReminder(request), { created: false });
      assert.deepEqual(reopened.inbox(), [request]);
      const tomorrow = {
        ...request,
        scheduledDay: '2026-12-02',
        scheduledAt: Date.UTC(2026, 11, 2, 1),
      };
      assert.deepEqual(reopened.listDueCuts(tomorrow.scheduledAt), [{ cutId: 'cut-current' }]);
      assert.equal(
        reopened.commitApproval({ actorId: 'owner', cutId: 'cut-current', expectedRevision: 2 })
          .outcome,
        'approved',
      );
      assert.deepEqual(reopened.putReminder(tomorrow), { created: false });
      assert.deepEqual(reopened.inbox(), [request]);
    } finally {
      reopened.close();
    }
  });
});
