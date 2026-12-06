import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { ControlPlaneService } from '@victframework/control';
import { createLocalTestAuthenticator, createServerAuthenticator } from '@victframework/server';
import {
  changeSetOperationIdentity,
  createInMemoryAgentControlStores,
  createInMemoryStores,
} from '@victframework/runtime';
import { startSummarizeBrowser } from '../../application-proof/test/cf02-stage3-browser.mjs';
import { APP_ID } from '../src/definition.js';
import { defineDeskApprovalGraph } from '../src/approval.js';
import { deskRenderer, listenReviewDesk, type MountedReviewBoard } from '../src/local-ui.js';
import { mountReviewBoard } from '../src/mount.js';
import { openReviewDesk, REVIEW_DESK_FIXTURE, type ReviewDeskStore } from '../src/storage.js';
import { openDeskReminders, reminderGraph, schedule } from '../src/reminders.js';
import {
  createDeskReleaseSlot,
  prepareDeskRelease,
  type DeskReleaseCandidate,
} from '../src/release.js';

const evidence = process.env.CF02_STAGE4_EVIDENCE;
const executable = process.env.CF02_BROWSER_EXECUTABLE;
const proofClock = Date.UTC(2026, 11, 2, 5); // 13:00 in Kuala Lumpur; catch-up on boot.

function seedCut(store: ReviewDeskStore, id: string) {
  store.seed({
    projectId: id + '-project',
    currentCutId: id,
    memberships: REVIEW_DESK_FIXTURE.memberships,
    cuts: [
      {
        id,
        title: id === 'cut-next' ? 'Next cut' : 'Preview cut',
        revision: 2,
        status: 'in_review',
        dueAt: proofClock + 86_400_000,
      },
    ],
  });
}

async function submit(url: string, cutId: string, revision: number) {
  const response = await fetch(url + '/', {
    method: 'POST',
    body: new URLSearchParams({
      _form: 'f.approve',
      cutId,
      expectedRevision: String(revision),
    }),
    signal: AbortSignal.timeout(10000),
  });
  return {
    status: response.status,
    activation: response.headers.get('x-review-desk-activation'),
    html: await response.text(),
  };
}
function deferred() {
  let resolve!: () => void;
  const wait = new Promise<void>((done) => {
    resolve = done;
  });
  return { wait, resolve };
}

it.skipIf(!executable)(
  'CF02 S4: Review Desk uses installed VICT for the real button, daily inbox and declaration-only upgrade',
  async () => {
    if (!executable) throw Error('Set CF02_BROWSER_EXECUTABLE for this browser proof.');
    const temp = await realpath(tmpdir());
    const dir = await mkdtemp(join(temp, 'vict-review-desk-'));
    const storage = openReviewDesk(join(dir, 'review.sqlite'));
    const previewStorage = openReviewDesk(join(dir, 'preview.sqlite'));
    storage.seed();
    seedCut(storage, 'cut-next');
    seedCut(storage, 'cut-inflight');
    seedCut(previewStorage, 'cut-preview');
    const close: Array<() => void | Promise<void>> = [
      () => storage.close(),
      () => previewStorage.close(),
    ];
    const events: object[] = [];
    const gate = deferred();
    const admitted = deferred();
    let held: Promise<Awaited<ReturnType<typeof submit>>> | undefined;
    try {
      const worker = await openDeskReminders({
        storage,
        runDatabasePath: join(dir, 'work.sqlite'),
        clock: () => proofClock,
      });
      close.push(() => worker.close());
      const a = await mountReviewBoard(storage, 'A');
      const b = await mountReviewBoard(storage, 'B');
      const shadow = await mountReviewBoard(previewStorage, 'B');
      const oldGraph = defineDeskApprovalGraph('A');
      expect(b.approval.graph).toEqual({
        ...oldGraph,
        nodes: oldGraph.nodes.map((node) =>
          node.id === 'receipt' ? { ...node, capability: 'review-desk.approval.receipt.v2' } : node,
        ),
      });
      expect(a.host.plan.applicationVersion).toBe(b.host.plan.applicationVersion);
      expect(a.approval.activationVersion).not.toBe(b.approval.activationVersion);

      const stores = createInMemoryAgentControlStores();
      const actors = {
        author: 'review-desk-author',
        reviewer: 'review-desk-release-reviewer',
        installer: 'review-desk-installer',
      };
      await stores.actors.upsert({
        actorId: actors.author,
        roles: ['developer'],
        status: 'active',
        createdAt: 1,
      });
      await stores.actors.upsert({
        actorId: actors.reviewer,
        roles: ['approver'],
        status: 'active',
        createdAt: 1,
      });
      await stores.actors.upsert({
        actorId: actors.installer,
        roles: ['administrator'],
        status: 'active',
        createdAt: 1,
      });
      const auth = createServerAuthenticator({
        directory: stores.actors,
        authenticator: createLocalTestAuthenticator(actors),
      });
      const author = await auth.resolve('author'),
        reviewer = await auth.resolve('reviewer'),
        installer = await auth.resolve('installer');
      const slot = createDeskReleaseSlot<MountedReviewBoard>({
        appId: APP_ID,
        graphIds: [a.approval.graphId, reminderGraph.id],
        readSelectedRelease: async () =>
          (await stores.control.listReleaseSelections(APP_ID)).at(-1),
      });
      const heldA: MountedReviewBoard = Object.freeze({
        ...a.host,
        async execute(actionId: string, actor: string, fields: Readonly<Record<string, unknown>>) {
          if (fields.cutId === 'cut-inflight') {
            admitted.resolve();
            await gate.wait;
          }
          return a.host.execute(actionId, actor, fields);
        },
      });
      const servingA = await listenReviewDesk(slot.currentHost, 'owner');
      close.push(() => servingA.close());
      const servingReviewer = await listenReviewDesk(slot.currentHost, 'reviewer');
      close.push(() => servingReviewer.close());
      const servingPreview = await listenReviewDesk(() => shadow.host, 'owner');
      close.push(() => servingPreview.close());

      async function prepare(
        mounted: typeof a,
        store: ReviewDeskStore,
        deploymentRef: string,
        compatibility?: string,
        host = mounted.host,
      ) {
        return prepareDeskRelease({
          plan: mounted.host.plan,
          host,
          renderer: deskRenderer,
          dataAdapter: store,
          catalog: mounted.approval.catalog,
          componentRegistry: deskRenderer.components,
          graphId: mounted.approval.graphId,
          expectedActivationVersion: mounted.approval.activationVersion,
          deploymentRef,
          victCompatibility: compatibility,
          additionalCatalogs: {
            [reminderGraph.id]: {
              catalog: worker.catalog,
              expectedActivationVersion: worker.activationVersion,
            },
          },
        });
      }
      const first = await prepare(a, storage, 'review-desk-A', undefined, heldA);
      const second = await prepare(b, storage, 'review-desk-B');
      const shadowRelease = await prepare(shadow, previewStorage, 'review-desk-B-preview');
      expect(first.ok && second.ok && shadowRelease.ok).toBe(true);
      if (!first.ok || !second.ok || !shadowRelease.ok)
        throw Error(
          JSON.stringify({ first: first.ok, second: second.ok, shadow: shadowRelease.ok }),
        );
      const activeA = first.candidate;
      const candidate = second.candidate;
      expect(shadowRelease.candidate.release.releaseVersion).toBe(candidate.release.releaseVersion);

      let simulationObservation: { activation: string | null; releaseVersion: string } | undefined;
      const ids = () => 'review-desk-' + randomUUID();
      const control = new ControlPlaneService({
        stores,
        catalog: createInMemoryStores().catalog,
        ids: { changesetId: ids, changesetApprovalId: ids, controlRunId: ids, auditId: ids },
        simulator: {
          simulatorId: 'review-desk.chromium-proof',
          async simulate({ record, operationIdentities }) {
            const target = record.operations[0];
            let ok = false;
            if (
              record.operations.length === 1 &&
              target?.kind === 'select-release' &&
              target.releaseVersion === candidate.release.releaseVersion
            ) {
              const response = await submit(servingPreview.url, 'cut-preview', 2);
              ok =
                response.status === 200 &&
                response.activation === candidate.activationVersion &&
                response.html.includes('Cut approved and recorded in the review log.') &&
                previewStorage.audit().length === 1;
              if (ok)
                simulationObservation = {
                  activation: response.activation,
                  releaseVersion: target.releaseVersion,
                };
            }
            return {
              outcome: ok ? 'passed' : 'blocked',
              operations: operationIdentities.map((operationDigest, operationIndex) => ({
                operationIndex,
                operationDigest,
                outcome: ok ? 'applied' : 'blocked',
                ...(ok ? {} : { code: 'VICT_CONTROL_OPERATION_INVALID' }),
              })),
            };
          },
        },
      });
      async function publish(item: DeskReleaseCandidate<MountedReviewBoard>) {
        const { renderer, dataAdapter, componentRegistry } = item.bindings;
        if (!componentRegistry) throw Error('Missing renderer component identity');
        await control.publishRelease(installer, {
          releaseVersion: item.release.releaseVersion,
          applicationId: APP_ID,
          applicationVersion: item.plan.applicationVersion,
          rendererIdentity: renderer.id + '@' + renderer.revision,
          dataAdapterIdentity: dataAdapter.id + '@' + dataAdapter.revision,
          componentRegistryIdentity:
            componentRegistry.registryId + '@' + componentRegistry.revision,
          activationBinding: item.activationVersion,
        });
      }
      await publish(activeA);
      await control.selectRelease(installer, {
        applicationId: APP_ID,
        releaseVersion: activeA.release.releaseVersion,
      });
      const installed = await slot.install(activeA, null);
      expect(installed.ok).toBe(true);
      if (!installed.ok) throw Error(installed.code);
      const before = await slot.inspect();
      expect(before.ok).toBe(true);
      if (!before.ok) throw Error(before.code);
      expect(before.artifact.schema).toBe('vict.application-description@1');
      expect(before.artifact.snapshot).toMatchObject({
        origin: 'installed',
        releaseVersion: activeA.release.releaseVersion,
      });
      expect(before.artifact.snapshot.selections).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ activationVersion: activeA.activationVersion }),
          expect.objectContaining({ activationVersion: worker.activationVersion }),
        ]),
      );

      const browser = await startSummarizeBrowser(executable);
      close.push(() => browser.close());
      async function approveInBrowser(cutId: string, expected: string, screenshot?: string) {
        await browser.click('form[data-record-id="' + cutId + '"] button');
        const deadline = Date.now() + 12000;
        while (Date.now() < deadline) {
          const outcome = await browser
            .readDom('document.querySelector("[data-outcome]")?.dataset.outcome')
            .catch(() => undefined);
          if (outcome === expected) {
            const message = await browser.readDom(
              'document.querySelector("[data-outcome]").textContent',
            );
            events.push({ cutId, outcome, message });
            if (evidence && screenshot)
              await browser.screenshot(join(evidence, screenshot + '.png'));
            return message;
          }
          await pause(30);
        }
        throw Error('No browser outcome ' + expected);
      }

      const boardBeforeDenial = storage.board();
      await browser.navigate(servingReviewer.url + '/');
      expect(await approveInBrowser('cut-current', 'denied', 'reviewer-denied')).toMatch(
        /Only the project owner/,
      );
      expect(storage.audit()).toHaveLength(0);
      expect(storage.board()).toEqual(boardBeforeDenial);
      await browser.navigate(servingA.url + '/');
      expect(
        await browser.readDom(
          'document.querySelector(\'form[data-record-id="cut-current"] input[name="expectedRevision"]\').value',
        ),
      ).toBe('2');
      expect(storage.advanceRevision('cut-current', 2)).toEqual({ advanced: true });
      const boardBeforeStale = storage.board();
      expect(await approveInBrowser('cut-current', 'stale', 'owner-stale')).toMatch(
        /cut has changed/,
      );
      expect(storage.audit()).toHaveLength(0);
      expect(storage.board()).toEqual(boardBeforeStale);

      const boot = new Promise<void>((done, fail) => {
        const wait = setInterval(() => {
          if (storage.inbox().length) {
            clearInterval(wait);
            clearTimeout(timer);
            done();
          }
        }, 25);
        const timer = setTimeout(() => {
          clearInterval(wait);
          fail(Error('No inbox after scheduler start'));
        }, 8000);
        worker.start({
          pollMs: 60000,
          onError(error) {
            clearTimeout(timer);
            clearInterval(wait);
            fail(error);
          },
        });
      });
      await boot;
      expect(storage.inbox()).toEqual([
        { cutId: 'cut-current', scheduledDay: '2026-12-02', scheduledAt: Date.UTC(2026, 11, 2, 1) },
      ]);
      await browser.navigate(servingA.url + '/inbox');
      expect(await browser.readDom('document.querySelector("tbody").textContent')).toMatch(
        /cut-current.*2026-12-02/,
      );
      if (evidence) await browser.screenshot(join(evidence, 'internal-inbox.png'));

      const incompatible = await prepare(b, storage, 'review-desk-incompatible', '^99.0.0');
      expect(incompatible).toMatchObject({ ok: false, code: 'RELEASE_COMPATIBILITY_UNMET' });
      expect(slot.currentHost()).toBe(heldA);
      await publish(candidate);
      const change = await control.propose(author, {
        changesetId: 'review-desk-' + randomUUID(),
        base: {
          kind: 'release',
          subjectId: APP_ID,
          expectedVersion: activeA.release.releaseVersion,
          expectedSelectionRevision: 1,
        },
        operations: [
          {
            kind: 'select-release',
            applicationId: APP_ID,
            releaseVersion: candidate.release.releaseVersion,
          },
        ],
        rationale: 'Activate the exact verified declaration-only receipt edit.',
        riskClass: 'medium',
        requiredApproverCount: 1,
        expiresAt: Date.now() + 120000,
      });
      const validation = await control.executeChangeSetCheck(author, {
        changesetId: change.changesetId,
        kind: 'validation',
      });
      expect(validation.outcome).toBe('passed');
      await control.attachValidationEvidence(author, {
        changesetId: change.changesetId,
        runId: validation.runId,
      });
      const simulation = await control.executeChangeSetCheck(author, {
        changesetId: change.changesetId,
        kind: 'simulation',
      });
      expect(simulation.outcome).toBe('passed');
      await control.attachSimulationEvidence(author, {
        changesetId: change.changesetId,
        runId: simulation.runId,
      });
      expect(simulationObservation).toEqual({
        activation: candidate.activationVersion,
        releaseVersion: candidate.release.releaseVersion,
      });
      await expect(
        control.commit(installer, { changesetId: change.changesetId }),
      ).rejects.toBeTruthy();
      await browser.navigate(servingA.url + '/');
      expect(await approveInBrowser('cut-current', 'approved', 'owner-approved-before')).toBe(
        'Cut approved.',
      );
      expect(storage.audit()).toEqual([
        { cutId: 'cut-current', actorId: 'owner', expectedRevision: 3, approvedRevision: 4 },
      ]);
      held = submit(servingA.url, 'cut-inflight', 2);
      void held.catch(() => {});
      await Promise.race([
        admitted.wait,
        pause(5000).then(() => {
          throw Error('Request was not admitted');
        }),
      ]);
      await control.decide(reviewer, { changesetId: change.changesetId, decision: 'approved' });
      const committed = await control.commit(installer, { changesetId: change.changesetId });
      const selected = (await stores.control.listReleaseSelections(APP_ID)).at(-1);
      const digest = changeSetOperationIdentity({
        changesetId: change.changesetId,
        contentHash: change.contentHash,
        operationIndex: 0,
        operation: change.operations[0]!,
      });
      expect(committed.record.status).toBe('committed');
      expect((await stores.control.listOperationReceipts(change.changesetId))[0]).toMatchObject({
        state: 'applied',
        operationDigest: digest,
      });
      expect(selected).toMatchObject({
        releaseVersion: candidate.release.releaseVersion,
        selectionRevision: 2,
        operationId: digest,
      });
      const adopted = await slot.install(candidate, installed.receipt.generation);
      expect(adopted.ok).toBe(true);
      if (!adopted.ok) throw Error(adopted.code);
      await browser.navigate(servingA.url + '/');
      expect(await approveInBrowser('cut-next', 'approved', 'owner-approved-after')).toBe(
        'Cut approved and recorded in the review log.',
      );
      expect(storage.board()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'cut-current', status: 'approved', revision: 4 }),
        ]),
      );
      gate.resolve();
      const old = await held;
      expect(old.activation).toBe(activeA.activationVersion);
      expect(old.html).toContain('Cut approved.');
      expect(storage.audit()).toHaveLength(3);
      const after = await slot.inspect();
      expect(after.ok).toBe(true);
      if (!after.ok) throw Error(after.code);
      expect(after.artifact.snapshot).toMatchObject({
        origin: 'installed',
        releaseVersion: candidate.release.releaseVersion,
      });
      expect(after.artifact.snapshot.deploymentRef).not.toBe(
        before.artifact.snapshot.deploymentRef,
      );
      expect(after.artifact.snapshot.selections).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ activationVersion: candidate.activationVersion }),
          expect.objectContaining({ activationVersion: worker.activationVersion }),
        ]),
      );
      expect(after.artifact.coverage).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ area: 'triggers', status: 'unavailable' }),
        ]),
      );

      if (evidence)
        await Promise.all([
          writeFile(join(evidence, 'installed-A.json'), JSON.stringify(before.artifact, null, 2)),
          writeFile(join(evidence, 'installed-B.json'), JSON.stringify(after.artifact, null, 2)),
          writeFile(
            join(evidence, 'stage4-browser-proof.json'),
            JSON.stringify(
              {
                events,
                schedule,
                reminders: storage.inbox(),
                audit: storage.audit(),
                incompatible,
                simulationObservation,
                selection: {
                  before: installed.receipt,
                  after: adopted.receipt,
                  admittedOriginalActivation: old.activation,
                },
              },
              null,
              2,
            ),
          ),
        ]);
    } finally {
      gate.resolve();
      await held?.catch(() => {});
      for (const stop of [...close].reverse()) await stop();
      const target = await realpath(dir);
      if (
        dirname(target).toLowerCase() !== temp.toLowerCase() ||
        !/^vict-review-desk-[a-z0-9]{6}$/i.test(basename(target))
      ) {
        throw Error('UNSAFE_TEMP_PATH');
      }
      await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
  150000,
);
