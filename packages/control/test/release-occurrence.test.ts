import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  authenticatedActorContext,
  createInMemoryAgentControlStores,
  createInMemoryStores,
  validateChangeSetContent,
  type AgentControlStores,
} from '@victframework/runtime';
import { createSqliteAgentControlStores } from '@victframework/store-sqlite';
import { ControlPlaneService } from '../src/index.js';

const app = 'app.occurrence';
const author = authenticatedActorContext(
  { actorId: 'guard-author', status: 'active', roles: ['administrator'], createdAt: 0 },
  'guard-author',
);
const reviewer = authenticatedActorContext(
  { actorId: 'guard-reviewer', status: 'active', roles: ['approver'], createdAt: 0 },
  'guard-reviewer',
);
let i = 0;
function service(stores: AgentControlStores) {
  const id = () => 'occurrence-id-' + ++i;
  return new ControlPlaneService({
    stores,
    catalog: createInMemoryStores().catalog,
    clock: () => ++i,
    ids: { changesetId: id, changesetApprovalId: id, controlRunId: id, auditId: id },
  });
}
const base = { kind: 'release' as const, subjectId: app, expectedVersion: 'rel-a' };
const release = (id: string) => ({
  releaseVersion: 'rel-' + id,
  applicationId: app,
  applicationVersion: 'app-' + id,
  rendererIdentity: 'renderer@1',
  componentRegistryIdentity: 'registry@1',
  dataAdapterIdentity: 'adapter@1',
  activationBinding: 'act-1',
});
const operation = { kind: 'select-release', applicationId: app, releaseVersion: 'rel-b' } as const;
const proposal = (id: string, revision: number | 'none' = 1) => ({
  changesetId: id,
  base: { ...base, expectedSelectionRevision: revision },
  operations: [operation],
  rationale: 'Synthetic release reorder',
  riskClass: 'low' as const,
  requiredApproverCount: 1,
  expiresAt: 100_000,
});
const fixtures: { close: () => void; dir?: string }[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0).reverse()) {
    f.close();
    if (f.dir) rmSync(f.dir, { recursive: true, force: true });
  }
});
async function start(stores: AgentControlStores) {
  const s = service(stores);
  for (const id of ['a', 'b', 'c']) await s.publishRelease(author, release(id));
  await s.selectRelease(author, { applicationId: app, releaseVersion: 'rel-a' });
  return s;
}
async function approve(s: ControlPlaneService, changesetId: string) {
  const run = await s.executeChangeSetCheck(author, { changesetId, kind: 'validation' });
  expect(run.outcome).toBe('passed');
  expect(run.observedBase?.expectedSelectionRevision).toBe(1);
  await s.attachValidationEvidence(author, { changesetId, runId: run.runId });
  await s.decide(reviewer, { changesetId, decision: 'approved' });
}
describe('proposal-bound release selection occurrence', () => {
  it('keeps legacy identity and binds guarded revision in the content hash', () => {
    const common = { ...proposal('x'), authorActorId: author.actorId, createdAt: 1 };
    const plain = validateChangeSetContent({ ...common, base });
    expect(plain.base).toEqual(base);
    expect(plain.contentHash).toBe(
      'v1_0ce97ba62f964c8d6dd1c35d6f7132e8a83caa03ad49907bc41579bf60c33a68',
    );
    expect(validateChangeSetContent(common).contentHash).not.toBe(plain.contentHash);
    expect(
      validateChangeSetContent({
        ...common,
        base: { ...common.base, expectedSelectionRevision: 2 },
      }).contentHash,
    ).not.toBe(validateChangeSetContent(common).contentHash);
  });
  it('blocks wrong version, revision, absent selection and unsupported stores', async () => {
    const stores = createInMemoryAgentControlStores();
    const s = await start(stores);
    await expect(
      s.propose(author, {
        ...proposal('wrong-version'),
        base: { ...proposal('wrong-version').base, expectedVersion: 'rel-c' },
      }),
    ).rejects.toMatchObject({ code: 'VICT_CONTROL_BASE_STALE' });
    await expect(s.propose(author, proposal('wrong-rev', 2))).rejects.toMatchObject({
      code: 'VICT_CONTROL_BASE_STALE',
    });
    await expect(
      s.propose(author, {
        ...proposal('wrong-absence', 'none'),
        base: { ...base, expectedVersion: 'none', expectedSelectionRevision: 'none' },
      }),
    ).rejects.toMatchObject({ code: 'VICT_CONTROL_BASE_STALE' });
    Object.defineProperty(stores.control, 'releaseOccurrenceGuard', { value: undefined });
    await expect(s.propose(author, proposal('no-support'))).rejects.toMatchObject({
      code: 'VICT_CONTROL_OPERATION_INVALID',
    });
    expect(await stores.control.listReleaseSelections(app)).toHaveLength(1);
  });
  it('rejects guarded publication before any release is created', async () => {
    const stores = createInMemoryAgentControlStores();
    const s = await start(stores);
    await expect(
      s.propose(author, {
        ...proposal('no-orphan'),
        operations: [{ kind: 'publish-and-select-release', release: release('orphan') }],
      }),
    ).rejects.toMatchObject({ code: 'VICT_CONTROL_OPERATION_INVALID' });
    expect(await stores.control.getRelease('rel-orphan')).toBeUndefined();
  });
  it('rejects A/B/A after testing and approval without a new selection', async () => {
    const stores = createInMemoryAgentControlStores();
    const s = await start(stores);
    await s.propose(author, proposal('aba'));
    await approve(s, 'aba');
    for (const v of ['rel-c', 'rel-a'])
      await s.selectRelease(author, { applicationId: app, releaseVersion: v });
    await expect(s.commit(author, { changesetId: 'aba' })).rejects.toMatchObject({
      code: 'VICT_CONTROL_BASE_STALE',
    });
    expect((await stores.control.listReleaseSelections(app)).map((x) => x.releaseVersion)).toEqual([
      'rel-a',
      'rel-c',
      'rel-a',
    ]);
  });
  it('enforces the original occurrence even after validation and the final status check', async () => {
    const stores = createInMemoryAgentControlStores();
    const s = await start(stores);
    await s.propose(author, proposal('late'));
    await approve(s, 'late');
    const select = stores.control.selectRelease.bind(stores.control);
    const spy = vi.spyOn(stores.control, 'selectRelease').mockImplementation(async (cmd) => {
      if (cmd.expectedSelectionRevision !== undefined) {
        await select({
          applicationId: app,
          releaseVersion: 'rel-c',
          actorId: author.actorId,
          at: 500,
          reason: 'select',
        });
        await select({
          applicationId: app,
          releaseVersion: 'rel-a',
          actorId: author.actorId,
          at: 501,
          reason: 'select',
        });
      }
      return select(cmd);
    });
    await expect(s.commit(author, { changesetId: 'late' })).rejects.toMatchObject({
      code: 'VICT_CONTROL_BASE_STALE',
    });
    spy.mockRestore();
    const [receipt] = await stores.control.listOperationReceipts('late');
    expect(receipt).toMatchObject({ state: 'prepared' });
    expect(JSON.parse(receipt!.guardJson!)).toEqual({
      expectedBaseVersion: 'rel-a',
      expectedSelectionRevision: 1,
    });
    await expect(service(stores).commit(author, { changesetId: 'late' })).rejects.toMatchObject({
      code: 'VICT_CONTROL_BASE_STALE',
    });
    expect((await stores.control.listReleaseSelections(app)).map((x) => x.releaseVersion)).toEqual([
      'rel-a',
      'rel-c',
      'rel-a',
    ]);
  });
  it('persists base and evidence through SQLite reopen and never applies twice', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vict-occurrence-'));
    const path = join(dir, 'test.sqlite');
    let stores = createSqliteAgentControlStores({ path });
    fixtures.push({ close: () => stores.close(), dir });
    const s = await start(stores);
    await s.propose(author, proposal('durable'));
    await approve(s, 'durable');
    stores.close();
    stores = createSqliteAgentControlStores({ path });
    const reopened = service(stores);
    const record = await reopened.get(author, 'durable');
    expect(record?.validation?.base.expectedSelectionRevision).toBe(1);
    expect(
      (await reopened.commit(author, { changesetId: 'durable' })).record.base
        .expectedSelectionRevision,
    ).toBe(1);
    const [receipt] = await stores.control.listOperationReceipts('durable');
    expect(JSON.parse(receipt!.guardJson!)).toEqual({
      expectedBaseVersion: 'rel-a',
      expectedSelectionRevision: 1,
    });
    await reopened.commit(author, { changesetId: 'durable' });
    expect((await stores.control.listReleaseSelections(app)).map((x) => x.releaseVersion)).toEqual([
      'rel-a',
      'rel-b',
    ]);
  });
});
