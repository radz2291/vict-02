import { DatabaseSync } from 'node:sqlite';

export const REVIEW_DESK_ZONE = 'Asia/Kuala_Lumpur' as const;
export type ReviewCutStatus = 'draft' | 'in_review' | 'approved' | 'superseded';

export interface ReviewCut {
  readonly id: string;
  readonly title: string;
  readonly revision: number;
  readonly status: ReviewCutStatus;
  readonly dueAt: number;
}
export interface ReviewDeskFixture {
  readonly projectId: string;
  readonly currentCutId: string;
  readonly memberships: readonly {
    readonly actorId: string;
    readonly role: 'owner' | 'reviewer';
  }[];
  readonly cuts: readonly ReviewCut[];
}
export const REVIEW_DESK_FIXTURE: ReviewDeskFixture = Object.freeze({
  projectId: 'desk',
  currentCutId: 'cut-current',
  memberships: Object.freeze([
    Object.freeze({ actorId: 'owner', role: 'owner' }),
    Object.freeze({ actorId: 'reviewer', role: 'reviewer' }),
  ]),
  cuts: Object.freeze([
    Object.freeze({
      id: 'cut-current',
      title: 'Review Desk: Current Cut',
      revision: 2,
      status: 'in_review',
      dueAt: Date.UTC(2026, 11, 1),
    }),
    Object.freeze({
      id: 'cut-replaced',
      title: 'Review Desk: Replaced Cut',
      revision: 1,
      status: 'in_review',
      dueAt: Date.UTC(2026, 10, 29),
    }),
  ]),
});

export interface ReviewApprovalInput {
  readonly actorId: string;
  readonly cutId: string;
  readonly expectedRevision: number;
}
export interface ReviewApprovalState {
  readonly owner: boolean;
  readonly current: boolean;
  readonly revision: number | null;
  readonly status: ReviewCutStatus | null;
}
export type ReviewApprovalOutcome = 'approved' | 'denied' | 'stale' | 'not_in_review';
export interface ReviewApprovalResult {
  readonly outcome: ReviewApprovalOutcome;
  readonly cutId: string;
}
export interface ReviewReminderInput {
  readonly cutId: string;
  readonly scheduledDay: string;
  readonly scheduledAt: number;
}
export interface ReviewApprovalAudit {
  readonly cutId: string;
  readonly actorId: string;
  readonly expectedRevision: number;
  readonly approvedRevision: number;
}
export interface ReviewDeskStore {
  readonly id: 'review-desk.sqlite';
  readonly revision: '1';
  close(): void;
  seed(fixtures?: ReviewDeskFixture): void;
  readApproval(input: ReviewApprovalInput): ReviewApprovalState;
  commitApproval(input: ReviewApprovalInput): ReviewApprovalResult;
  /** Local fixture edit to exercise a pre-existing stale form; never a public action. */
  advanceRevision(cutId: string, expectedRevision: number): { readonly advanced: boolean };
  board(): readonly ReviewCut[];
  listDueCuts(scheduledAt: number): readonly { readonly cutId: string }[];
  putReminder(input: ReviewReminderInput): { readonly created: boolean };
  inbox(): readonly ReviewReminderInput[];
  audit(): readonly ReviewApprovalAudit[];
}

const schema = `
CREATE TABLE IF NOT EXISTS review_project (
  id TEXT PRIMARY KEY,
  current_cut_id TEXT NOT NULL,
  FOREIGN KEY (id, current_cut_id) REFERENCES review_cut(project_id, id)
    DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE TABLE IF NOT EXISTS review_cut (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES review_project(id),
  title TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  status TEXT NOT NULL CHECK (status IN ('draft', 'in_review', 'approved', 'superseded')),
  due_at INTEGER NOT NULL CHECK (due_at >= 0),
  UNIQUE (project_id, id)
) STRICT;
CREATE TABLE IF NOT EXISTS review_membership (
  project_id TEXT NOT NULL REFERENCES review_project(id),
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'reviewer')),
  PRIMARY KEY (project_id, actor_id)
) STRICT;
CREATE TABLE IF NOT EXISTS review_approval_audit (
  cut_id TEXT NOT NULL REFERENCES review_cut(id),
  actor_id TEXT NOT NULL,
  expected_revision INTEGER NOT NULL,
  approved_revision INTEGER NOT NULL CHECK (approved_revision = expected_revision + 1),
  PRIMARY KEY (cut_id, approved_revision)
) STRICT;
CREATE TABLE IF NOT EXISTS review_reminder (
  cut_id TEXT NOT NULL REFERENCES review_cut(id),
  scheduled_day TEXT NOT NULL,
  scheduled_at INTEGER NOT NULL,
  PRIMARY KEY (cut_id, scheduled_day)
) STRICT;
`;

function isToken(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
}
function isEpoch(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;
}
function isRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}
const cutStates: readonly ReviewCutStatus[] = ['draft', 'in_review', 'approved', 'superseded'];

function validateApproval(input: ReviewApprovalInput): void {
  if (!isToken(input?.actorId) || !isToken(input?.cutId) || !isRevision(input?.expectedRevision)) {
    throw new Error('REVIEW_APPROVAL_INPUT_INVALID');
  }
}
function validateSeed(input: ReviewDeskFixture): void {
  if (
    !isToken(input?.projectId) ||
    !isToken(input?.currentCutId) ||
    !Array.isArray(input?.cuts) ||
    !Array.isArray(input?.memberships) ||
    !input.cuts.some((cut) => cut.id === input.currentCutId) ||
    !input.memberships.some((entry) => entry.role === 'owner') ||
    input.cuts.some(
      (cut) =>
        !isToken(cut?.id) ||
        typeof cut?.title !== 'string' ||
        cut.title.length < 1 ||
        cut.title.length > 256 ||
        !isRevision(cut.revision) ||
        cut.revision === Number.MAX_SAFE_INTEGER ||
        !cutStates.includes(cut.status) ||
        !isEpoch(cut.dueAt),
    ) ||
    input.memberships.some(
      (entry) => !isToken(entry?.actorId) || (entry.role !== 'owner' && entry.role !== 'reviewer'),
    )
  ) {
    throw new Error('REVIEW_FIXTURE_INVALID');
  }
}

/**
 * SQLite specialist port. The VICT graph owns the application-level sequence;
 * this transaction independently enforces authorization and optimistic state
 * invariants at the only write boundary. Never compose approval and audit as
 * separate framework mutations.
 */
export function openReviewDesk(
  path: string,
  options: {
    /** Local failure-injection seam only; never supplied by an action or job. */
    readonly beforeApprovalAudit?: () => void;
  } = {},
): ReviewDeskStore {
  const db = new DatabaseSync(path);
  try {
    db.exec(
      'PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;',
    );
    db.exec(schema);
  } catch (error) {
    db.close();
    throw error;
  }
  let closed = false;
  const beforeApprovalAudit = options.beforeApprovalAudit;

  function immediate<T>(body: () => T): T {
    db.exec('BEGIN IMMEDIATE;');
    try {
      const result = body();
      db.exec('COMMIT;');
      return result;
    } catch (error) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        /* preserve the original failure */
      }
      throw error;
    }
  }

  const approval = db.prepare(`
    SELECT cut.revision, cut.status,
      project.current_cut_id = cut.id AS current,
      COALESCE(membership.role = 'owner', 0) AS owner
    FROM review_cut cut
    JOIN review_project project ON project.id = cut.project_id
    LEFT JOIN review_membership membership ON membership.project_id = project.id
      AND membership.actor_id = ?
    WHERE cut.id = ?
  `);
  function readApproval(input: ReviewApprovalInput): ReviewApprovalState {
    validateApproval(input);
    const row = approval.get(input.actorId, input.cutId) as
      { revision: number; status: ReviewCutStatus; owner: number; current: number } | undefined;
    return Object.freeze({
      owner: row?.owner === 1,
      current: row?.current === 1,
      revision: row?.revision ?? null,
      status: row?.status ?? null,
    });
  }

  const conditionalApprove = db.prepare(`
    UPDATE review_cut
    SET status = 'approved', revision = revision + 1
    WHERE id = ? AND revision = ? AND status = 'in_review'
      AND EXISTS (
        SELECT 1 FROM review_project project
        JOIN review_membership membership ON membership.project_id = project.id
        WHERE project.id = review_cut.project_id AND project.current_cut_id = review_cut.id
          AND membership.actor_id = ? AND membership.role = 'owner'
      )
  `);
  const appendApprovalAudit = db.prepare(`
    INSERT INTO review_approval_audit (cut_id, actor_id, expected_revision, approved_revision)
    VALUES (?, ?, ?, ?)
  `);

  const insertReminder = db.prepare(`
    INSERT INTO review_reminder (cut_id, scheduled_day, scheduled_at)
    SELECT cut.id, ?, ? FROM review_cut cut
    JOIN review_project project ON project.id = cut.project_id AND project.current_cut_id = cut.id
    WHERE cut.id = ? AND cut.status = 'in_review' AND cut.due_at < ?
    ON CONFLICT (cut_id, scheduled_day) DO NOTHING
  `);

  return Object.freeze({
    id: 'review-desk.sqlite',
    revision: '1',
    close() {
      if (!closed) {
        closed = true;
        db.close();
      }
    },
    seed(fixtures = REVIEW_DESK_FIXTURE) {
      validateSeed(fixtures);
      immediate(() => {
        if (
          db
            .prepare('SELECT 1 AS existing FROM review_project WHERE id = ?')
            .get(fixtures.projectId)
        ) {
          return; // Never replace an existing project's user/evidence state on restart.
        }
        db.prepare('INSERT INTO review_project (id, current_cut_id) VALUES (?, ?)').run(
          fixtures.projectId,
          fixtures.currentCutId,
        );
        const cut = db.prepare(`
          INSERT INTO review_cut (id, project_id, title, revision, status, due_at)
          VALUES (?, ?, ?, ?, ?, ?)
        `);
        for (const entry of fixtures.cuts) {
          cut.run(
            entry.id,
            fixtures.projectId,
            entry.title,
            entry.revision,
            entry.status,
            entry.dueAt,
          );
        }
        const membership = db.prepare(`
          INSERT INTO review_membership (project_id, actor_id, role) VALUES (?, ?, ?)
        `);
        for (const entry of fixtures.memberships) {
          membership.run(fixtures.projectId, entry.actorId, entry.role);
        }
      });
    },
    readApproval,
    commitApproval(input: ReviewApprovalInput): ReviewApprovalResult {
      validateApproval(input);
      const { actorId, cutId, expectedRevision } = input;
      return immediate(() => {
        const observed = readApproval({ actorId, cutId, expectedRevision });
        if (!observed.owner) return { outcome: 'denied', cutId };
        if (!observed.current || observed.revision !== expectedRevision)
          return { outcome: 'stale', cutId };
        if (observed.status !== 'in_review') return { outcome: 'not_in_review', cutId };
        if (conditionalApprove.run(cutId, expectedRevision, actorId).changes !== 1) {
          throw new Error('REVIEW_APPROVAL_CAS_FAILED');
        }
        beforeApprovalAudit?.();
        appendApprovalAudit.run(cutId, actorId, expectedRevision, expectedRevision + 1);
        return { outcome: 'approved', cutId };
      });
    },
    advanceRevision(cutId: string, expectedRevision: number) {
      if (
        !isToken(cutId) ||
        !isRevision(expectedRevision) ||
        expectedRevision === Number.MAX_SAFE_INTEGER
      ) {
        throw new Error('REVIEW_FIXTURE_EDIT_INVALID');
      }
      return immediate(() => ({
        advanced:
          db
            .prepare(
              `
          UPDATE review_cut SET revision = revision + 1
          WHERE id = ? AND revision = ? AND status = 'in_review'
            AND EXISTS (
              SELECT 1 FROM review_project p
              WHERE p.id = review_cut.project_id AND p.current_cut_id = review_cut.id
            )
        `,
            )
            .run(cutId, expectedRevision).changes === 1,
      }));
    },
    board() {
      return db
        .prepare(
          `
        SELECT cut.id, cut.title, cut.revision, cut.status, cut.due_at AS dueAt
        FROM review_cut cut
        JOIN review_project project ON project.id = cut.project_id AND project.current_cut_id = cut.id
        ORDER BY cut.id
      `,
        )
        .all()
        .map((row) => ({ ...row })) as unknown as readonly ReviewCut[];
    },
    listDueCuts(scheduledAt: number) {
      if (!isEpoch(scheduledAt)) throw new Error('REVIEW_SCHEDULED_TIME_INVALID');
      return db
        .prepare(
          `
        SELECT cut.id AS cutId FROM review_cut cut
        JOIN review_project project ON project.id = cut.project_id AND project.current_cut_id = cut.id
        WHERE cut.status = 'in_review' AND cut.due_at < ? ORDER BY cut.id
      `,
        )
        .all(scheduledAt)
        .map((row) => ({ ...row })) as unknown as readonly { readonly cutId: string }[];
    },
    putReminder(input: ReviewReminderInput) {
      const { cutId, scheduledDay, scheduledAt } = input;
      if (
        !isToken(cutId) ||
        typeof scheduledDay !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(scheduledDay) ||
        !isEpoch(scheduledAt)
      ) {
        throw new Error('REVIEW_REMINDER_INPUT_INVALID');
      }
      return immediate(() => ({
        created: insertReminder.run(scheduledDay, scheduledAt, cutId, scheduledAt).changes === 1,
      }));
    },
    inbox() {
      return db
        .prepare(
          `
        SELECT cut_id AS cutId, scheduled_day AS scheduledDay, scheduled_at AS scheduledAt
        FROM review_reminder ORDER BY scheduled_day, cut_id
      `,
        )
        .all()
        .map((row) => ({ ...row })) as unknown as readonly ReviewReminderInput[];
    },
    audit() {
      return db
        .prepare(
          `
        SELECT cut_id AS cutId, actor_id AS actorId, expected_revision AS expectedRevision,
          approved_revision AS approvedRevision
        FROM review_approval_audit ORDER BY cut_id, approved_revision
      `,
        )
        .all()
        .map((row) => ({ ...row })) as unknown as readonly ReviewApprovalAudit[];
    },
  });
}
