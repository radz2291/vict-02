import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { join, resolve } from 'node:path';
import { createServer as createViteServer } from 'vite';
import { sveltekit } from '@sveltejs/kit/vite';
import { compileApplicationRelease, createLocalDescriptionSlot } from '@victframework/application';
import {
  AgentStreamHub, createInMemoryAgentControlStores, createInMemoryStores, changeSetOperationIdentity,
} from '@victframework/runtime';
import { ControlPlaneService } from '@victframework/control';
import {
  createLocalTestAuthenticator, createServerAuthenticator, createVictHttpServer, listenVictHttpServer,
  VictCommandService,
} from '@victframework/server';
import { CLI_COMMANDS, VictHttpClient } from '@victframework/cli';
import { prepareProofBindingMount } from '$lib/application/server';

type Mount = Awaited<ReturnType<typeof prepareProofBindingMount>>;
type Host = Mount['host'];
const appId = 'app.proof';
const graphId = 'g.proof.summarize';
const lookup = Symbol.for('vict.cf02.stage3.test.request-host');
export const stage3Input = Object.freeze({ id: 'n9', title: 'hello' });

async function startServing(activeHost: () => Host | undefined, previewHost: () => Host | undefined) {
  const appRoot = process.cwd();
  const cacheRoot = await realpath(join(appRoot, 'node_modules'));
  const outDir = await mkdtemp(join(cacheRoot, '.cf02-stage3-'));
  const cleanup: Array<() => Promise<void>> = [async () => {
    const target = await realpath(outDir);
    if (target !== outDir || !target.startsWith(join(cacheRoot, '.cf02-stage3-'))) {
      throw Error('Unexpected fixture cache location.');
    }
    await rm(target, { recursive: true, force: true });
  }];
  let closed = false;
  let held: { admit: (host: Host) => void; resume: Promise<void>; release: () => void; used: boolean } | undefined;
  async function close() {
    if (closed) return;
    closed = true;
    held?.release();
    try {
      for (const stop of cleanup.reverse()) await stop();
    } finally {
      if (Reflect.get(globalThis, lookup) === readHost) Reflect.deleteProperty(globalThis, lookup);
    }
  }

  const requestHost = new AsyncLocalStorage<Host | undefined>();
  const readHost = () => requestHost.getStore();
  if (Reflect.has(globalThis, lookup)) {
    await close();
    throw Error('A Stage 3 fixture host is already running in this process.');
  }
  Object.defineProperty(globalThis, lookup, { value: readHost, configurable: true });
  try {
    const local = (subpath: string) => resolve(appRoot, '../../packages', subpath);
    const vite = await createViteServer({
      root: appRoot,
      configFile: false,
      cacheDir: join(outDir, 'vite-cache'),
      plugins: await sveltekit({ outDir, files: { hooks: { server: 'test/cf02-stage3-hook.mjs' } } }),
      resolve: {
        alias: [
          { find: '@victframework/application/renderer', replacement: local('application/dist/renderer.js') },
          { find: '@victframework/application', replacement: local('application/dist/index.js') },
          { find: '@victframework/runtime', replacement: local('runtime/dist/index.js') },
          { find: '@victframework/sdk', replacement: local('sdk/dist/index.js') },
        ],
      },
      optimizeDeps: { noDiscovery: true, include: [] },
      server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    });
    cleanup.push(() => vite.close());
    const listen = async (current: () => Host | undefined, isActive: boolean) => {
      const server = createHttpServer((req, res) => {
        const admittedHost = current();
        const dispatch = () => requestHost.run(admittedHost, () => vite.middlewares(req, res));
        const gate = held;
        if (isActive && gate && !gate.used && admittedHost && req.method === 'POST' && req.url === '/api/act') {
          gate.used = true;
          gate.admit(admittedHost);
          void gate.resume.then(() => { if (!res.destroyed) dispatch(); });
        } else dispatch();
      });
      cleanup.push(async () => {
        if (!server.listening) return;
        await new Promise<void>((done) => {
          server.close(() => done());
          server.closeAllConnections();
        });
      });
      await new Promise<void>((done, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', done);
      });
      const bound = server.address();
      if (typeof bound !== 'object' || bound?.address !== '127.0.0.1') throw Error('NOT_LOOPBACK');
      return 'http://127.0.0.1:' + bound.port;
    };
    const activeUrl = await listen(activeHost, true);
    const previewUrl = await listen(previewHost, false);
    return {
      activeUrl, previewUrl, close,
      holdNextActiveAction() {
        if (held) throw Error('ACTIVE_ACTION_HOLD_EXISTS');
        let admit!: (host: Pick<Host, 'releaseVersion' | 'activationVersion'>) => void;
        let resume!: () => void;
        const admitted = new Promise<Pick<Host, 'releaseVersion' | 'activationVersion'>>((done) => { admit = done; });
        const proceed = new Promise<void>((done) => { resume = done; });
        const release = () => {
          if (held?.release === release) held = undefined;
          resume();
        };
        held = {
          admit: (host) => admit({ releaseVersion: host.releaseVersion, activationVersion: host.activationVersion }),
          resume: proceed, release, used: false,
        };
        return { admitted, release };
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}

export async function readStage3Action(url: string, input: unknown = stage3Input) {
  const response = await fetch(url + '/api/act', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ actionId: 'act.summarize', input }),
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw Error('ACTION_HTTP_' + response.status);
  const result = (await response.json()) as { ok: boolean; value?: { summary?: string }; code?: string };
  return {
    result,
    releaseVersion: response.headers.get('x-fixture-release-version'),
    activationVersion: response.headers.get('x-fixture-activation-version'),
  };
}

export async function startStage3Governance() {
  const stores = createInMemoryAgentControlStores();
  const slot = createLocalDescriptionSlot<Host>({ appId, alias: 'cf02-stage3', graphIds: [graphId] });
  const initial = await prepareProofBindingMount('1', 'cf02-baseline-' + randomUUID());
  let mounted = initial;
  let activeGeneration: string | null = null;
  let candidate: Mount | undefined;
  let selectionRevision = 1;
  let previewObservation:
    | { releaseVersion: string; activationVersion: string; checkedBefore: number; checkedAfter: number; summary: string }
    | undefined;
  const checkedSimulation = new Map<string, { runId: string; operationDigest: string; releaseVersion: string }>();
  const simulatedRelease = new Map<string, string>();
  const author = 'stage3-author';
  const reviewer = 'stage3-reviewer';
  const installer = 'stage3-installer';
  await stores.actors.upsert({ actorId: author, roles: ['developer'], status: 'active', createdAt: 1 });
  await stores.actors.upsert({ actorId: reviewer, roles: ['approver'], status: 'active', createdAt: 1 });
  await stores.actors.upsert({ actorId: installer, roles: ['administrator'], status: 'active', createdAt: 1 });
  const auth = createServerAuthenticator({
    directory: stores.actors,
    authenticator: createLocalTestAuthenticator({ author, reviewer, installer }),
  });
  const urls = await startServing(slot.currentHost, () => candidate?.host);
  const ids = () => 'cf02-s3-' + randomUUID();
  const controlPlane = new ControlPlaneService({
    stores, catalog: createInMemoryStores().catalog,
    ids: { changesetId: ids, changesetApprovalId: ids, controlRunId: ids, auditId: ids },
    simulator: {
      simulatorId: 'cf02-stage3-loopback',
      async simulate({ record, operationIdentities }) {
        const material = candidate;
        const op = record.operations[0];
        let valid = false;
        if (
          material && record.operations.length === 1 &&
          op?.kind === 'select-release' && op.applicationId === appId &&
          op.releaseVersion === material.host.releaseVersion &&
          record.base.expectedVersion === mounted.host.releaseVersion &&
          record.base.expectedSelectionRevision === selectionRevision
        ) {
          const checkedBefore = await material.host.runCount();
          const observed = await readStage3Action(urls.previewUrl);
          const checkedAfter = await material.host.runCount();
          const summary = observed.result.value?.summary;
          if (summary === 'HELLO' && observed.result.ok &&
              observed.releaseVersion === material.host.releaseVersion &&
              observed.activationVersion === material.host.activationVersion &&
              checkedAfter === checkedBefore + 1 && material === candidate) {
            valid = true;
            simulatedRelease.set(record.changesetId, material.host.releaseVersion);
            previewObservation = {
              releaseVersion: material.host.releaseVersion, activationVersion: material.host.activationVersion,
              checkedBefore, checkedAfter, summary,
            };
          }
        }
        return {
          outcome: valid ? 'passed' : 'blocked',
          operations: operationIdentities.map((operationDigest, operationIndex) => ({
            operationIndex, operationDigest, outcome: valid ? 'applied' : 'blocked',
            ...(valid ? {} : { code: 'VICT_CONTROL_OPERATION_INVALID' }),
          })),
        };
      },
    },
  });
  const http = createVictHttpServer({
    stores, auth,
    commandService: new VictCommandService({ stores, controlPlane, clock: Date.now }),
    hub: new AgentStreamHub({ ledger: stores.streamLedger, clock: Date.now }),
  });
  async function close() {
    try { await http.close(); } finally { await urls.close(); }
  }
  try {
    const endpoint = 'http://127.0.0.1:' + await listenVictHttpServer(http);
    async function govern<T>(name: string, payload: Record<string, unknown>, token = 'author', key: string = ids()) {
      const spec = CLI_COMMANDS[name]!;
      return await new VictHttpClient({ endpoint, token }).request(spec.method, spec.path, {
        payload, idempotencyKey: key,
      }) as T;
    }
    async function publish(mount: Mount) {
      const compiled = compileApplicationRelease(mount.releaseManifest, mount.plan, mount.bindings);
      const { renderer, componentRegistry, dataAdapter, selectedActivationVersion } = mount.bindings;
      if (!compiled.ok || !componentRegistry || !selectedActivationVersion ||
          compiled.release.releaseVersion !== mount.host.releaseVersion ||
          selectedActivationVersion !== mount.host.activationVersion) throw Error('INVALID_BOUND_CANDIDATE');
      const releaseVersion = compiled.release.releaseVersion;
      await govern('release publish', {
        releaseVersion, applicationId: appId, applicationVersion: mount.plan.applicationVersion,
        rendererIdentity: renderer.id + '@' + renderer.revision,
        componentRegistryIdentity: componentRegistry.registryId + '@' + componentRegistry.revision,
        dataAdapterIdentity: dataAdapter.id + '@' + dataAdapter.revision,
        activationBinding: selectedActivationVersion,
      }, 'installer');
    }

    await publish(initial);
    const bootstrap = await controlPlane.selectRelease(await auth.resolve('installer'), {
      applicationId: appId, releaseVersion: initial.host.releaseVersion,
    });
    const originalReceipt = slot.publish(initial, null);
    activeGeneration = originalReceipt.generation;
    selectionRevision = bootstrap.selectionRevision;

    return {
      activeUrl: urls.activeUrl,
      previewUrl: urls.previewUrl,
      holdNextActiveAction: urls.holdNextActiveAction,
      initial,
      stores,
      close,
      async prepareCandidate(bindingRevision: unknown) {
        const next = await prepareProofBindingMount(bindingRevision, 'cf02-candidate-' + randomUUID(), {
          dataAdapter: mounted.host.dataAdapter,
        });
        if (next.host.releaseVersion === mounted.host.releaseVersion ||
            next.host.activationVersion === mounted.host.activationVersion) throw Error('UNCHANGED_BINDING');
        await publish(next);
        candidate = next;
        return next;
      },
      async propose(options: { targetRelease?: string } = {}) {
        const target = options.targetRelease ?? candidate?.host.releaseVersion;
        if (!target) throw Error('NO_CANDIDATE');
        const changesetId = ids();
        await govern('changeset propose', {
          changesetId, base: {
            kind: 'release', subjectId: appId, expectedVersion: mounted.host.releaseVersion,
            expectedSelectionRevision: selectionRevision,
          },
          operations: [{ kind: 'select-release', applicationId: appId, releaseVersion: target }],
          rationale: 'Validate the exact readable Summarize binding in the isolated Stage 3 fixture.',
          riskClass: 'medium', requiredApproverCount: 1, expiresAt: Date.now() + 300_000,
        });
        return changesetId;
      },
      async check(changesetId: string, kind: 'validation' | 'simulation') {
        const { run } = await govern<{ run: { runId: string; outcome: string } }>('changeset check', { changesetId, kind });
        if (run.outcome === 'passed') {
          await govern('changeset evidence', { changesetId, kind, runId: run.runId });
          if (kind === 'simulation') {
            const record = await stores.control.getChangeSet(changesetId);
            const operation = record?.operations[0];
            const releaseVersion = simulatedRelease.get(changesetId);
            if (!record || !releaseVersion || operation?.kind !== 'select-release' || releaseVersion !== operation.releaseVersion) {
              throw Error('EXACT_SIMULATION_EVIDENCE_REQUIRED');
            }
            checkedSimulation.set(changesetId, {
              runId: run.runId, operationDigest: changeSetOperationIdentity({
                changesetId, contentHash: record.contentHash, operationIndex: 0, operation,
              }), releaseVersion,
            });
          }
        }
        return run;
      },
      approve(changesetId: string, options: { asAuthor?: boolean; decision?: 'approved' | 'declined' } = {}) {
        return govern('changeset decide', {
          changesetId, decision: options.decision ?? 'approved',
        }, options.asAuthor ? 'author' : 'reviewer');
      },
      async commit(changesetId: string, key: string = ids()) {
        const result = await govern('changeset commit', { changesetId }, 'installer', key);
        const committed = await stores.control.getChangeSet(changesetId);
        const evidence = checkedSimulation.get(changesetId);
        const currentCandidate = candidate;
        const head = (await stores.control.listReleaseSelections(appId)).at(-1);
        const receipt = (await stores.control.listOperationReceipts(changesetId))[0];
        if (committed?.status !== 'committed' || !evidence || !currentCandidate ||
            committed.simulation?.runId !== evidence.runId ||
            receipt?.state !== 'applied' || receipt.operationDigest !== evidence.operationDigest ||
            head?.operationId !== evidence.operationDigest || head.releaseVersion !== evidence.releaseVersion ||
            currentCandidate.host.releaseVersion !== evidence.releaseVersion) throw Error('WRONG_SELECTED_RELEASE');
        if (head.selectionRevision === selectionRevision && mounted === currentCandidate) return result;
        if (head.selectionRevision !== selectionRevision + 1) throw Error('WRONG_SELECTED_OCCURRENCE');
        activeGeneration = slot.publish(currentCandidate, activeGeneration).generation;
        selectionRevision = head.selectionRevision;
        mounted = currentCandidate;
        return result;
      },
      async state() {
        return {
          releaseVersion: mounted.host.releaseVersion, activationVersion: mounted.host.activationVersion,
          planVersion: mounted.plan.applicationVersion, activeGeneration, selectionRevision,
          previewObservation, inspect: await slot.inspect(),
          selectionCount: (await stores.control.listReleaseSelections(appId)).length,
        };
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
