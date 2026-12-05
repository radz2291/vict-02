import {
  createInMemoryApplicationData,
  type LocalInstallationAuthorities,
  type ApplicationDataAdapter,
  type ActionResult,
  type FrozenApplicationRelease,
  type ApplicationPlan,
  type LocalMountedApplication,
} from '@victframework/application';
import { createInMemoryStores, createRuntime } from '@victframework/runtime';
import {
  compileProofPlan,
  noteInputContract,
  noteResource,
  proofDefinitionWithSummarizeBinding,
  PROOF_SUMMARIZE_ACTION,
  proofSummarizeCatalog,
} from './definition.js';
import { compileProofRelease, PROOF_SUMMARIZE_CAPABILITY } from './release.js';
import { createProofComponentRegistry, createProofRenderer } from '$lib/host/proof-renderer.js';

/**
 * The proof's in-process application server (local modular monolith).
 *
 * Every non-local action crosses an explicit boundary BELOW the UI:
 * - mutations go through the application-data adapter with an explicit
 *   authorization/effect context;
 * - the capability action starts a REAL Vict run through the public
 *   `@victframework/runtime` APIs (contract-validated, effect-policy enforced);
 * - local actions never leave the renderer boundary and never become
 *   graph nodes.
 *
 * The server holds the authorization profile. The UI cannot grant itself
 * anything: `act.adminDelete` requires 'notes.admin.delete', which this
 * deployment deliberately does NOT carry, so the boundary (not the
 * visibility of any button) denies it.
 */

/** Resolve the actual executable revision from the immutable plan, never latest. */
function resolveSummarize(plan: ApplicationPlan) {
  const action = plan.actions[PROOF_SUMMARIZE_ACTION];
  if (action?.kind !== 'capability' || action.capabilityId !== PROOF_SUMMARIZE_CAPABILITY) {
    throw new Error('PROOF_SUMMARIZE_BINDING_UNAVAILABLE');
  }
  const capability = proofSummarizeCatalog.get(action.capabilityRevision);
  if (!capability) throw new Error('PROOF_SUMMARIZE_BINDING_UNAVAILABLE');
  const { input, output } = capability;
  if (!input || !output || capability.id !== action.capabilityId || capability.revision !== action.capabilityRevision ||
      input.id !== action.inputContractId || output.id !== action.outputContractId ||
      (action.inputContractRevision !== undefined && action.inputContractRevision !== input.revision) ||
      (action.outputContractRevision !== undefined && action.outputContractRevision !== output.revision)) {
    throw new Error('PROOF_SUMMARIZE_BINDING_INCOMPATIBLE');
  }
  return { action, capability, inputContract: input };
}

export interface ProofServerOptions {
  /** Keep the actual data adapter installed across local release changes. */
  readonly dataAdapter?: ApplicationDataAdapter;
}

export interface ProofExecutionHost {
  readonly plan: ApplicationPlan;
  readonly dataAdapter: ApplicationDataAdapter;
  readonly releaseVersion: string;
  readonly activationVersion: string;
  readonly dispatch: (actionId: string, input?: unknown) => Promise<ActionResult>;
  readonly listNotes: () => Promise<readonly Readonly<Record<string, unknown>>[]>;
  readonly runCount: () => Promise<number>;
}

/** The authorization profile of this deployment (server-side only). */
export const serverGrants = ['notes.create'];

export function createProofServer(plan = compileProofPlan(), options: ProofServerOptions = {}) {
  const { action, capability, inputContract } = resolveSummarize(plan);
  const stores = createInMemoryStores();
  const runtime = createRuntime({ stores });
  // A release-private runtime receives only this declaration's exact revision.
  // Preparing a new release never touches the serving runtime or catalog.
  runtime.registerCapability(capability);
  // The adapter receives EXPLICIT contract bindings: it parses mutation
  // input through the declared exact contract itself — the typed boundary
  // is preserved even for direct adapter calls, never only at the server.
  const data = options.dataAdapter ?? createInMemoryApplicationData([noteResource], {
    contracts: [noteInputContract],
  });

  /** The compiled plan (immutable) shared with the generic host. */
  const activeGraphId = 'g.proof.summarize';
  let selectedActivationVersion: string | undefined;
  let activationPending: Promise<string> | undefined;

  const ensureActivation = (): Promise<string> => {
    activationPending ??= (async () => {
      const activation = await runtime.activate({
        id: activeGraphId,
        entry: 'only',
        nodes: [{ id: 'only', capability: action.capabilityId, input: action.inputContractId }],
        edges: [],
      });
      if (!activation.ok) throw new Error('PROOF_SUMMARIZE_ACTIVATION_INVALID');
      selectedActivationVersion = activation.activationVersion;
      return activation.activationVersion;
    })();
    return activationPending;
  };

  /**
   * The ONLY way actions execute below the UI. Errors are mapped to SAFE
   * structured results; raw thrown content never crosses back.
   */
  const dispatch = async (actionId: string, input?: unknown): Promise<ActionResult> => {
    try {
      // NOTE: `act.clear` is `kind: 'local'` — it is handled entirely inside
      // the renderer boundary (APP-011 / MED-04-G) and NEVER reaches this
      // dispatcher. There is deliberately no server-side local handler.
      if (actionId === 'act.create') {
        // Contract boundary first: the declared neutral input contract.
        const parsed = noteInputContract.parse(input);
        if (!parsed.ok) {
          return { ok: false, code: 'CONTRACT_REJECTED', message: 'The submitted note is invalid.' };
        }
        const result = await data.mutate(
          {
            resourceId: 'notes',
            op: 'create',
            input: parsed.value,
            idempotencyKey: `create:${parsed.value.id}`,
          },
          { permissions: serverGrants, effect: 'write' },
        );
        if (!result.ok) {
          return { ok: false, code: result.code, message: result.message };
        }
        return { ok: true, value: result.row };
      }
      if (actionId === 'act.adminDelete') {
        // Requires 'notes.admin.delete' — NOT in serverGrants. The boundary
        // denies this regardless of what the UI renders.
        const result = await data.mutate(
          { resourceId: 'notes', op: 'delete', id: 'nonexistent' },
          { permissions: serverGrants, effect: 'write' },
        );
        if (!result.ok) {
          return { ok: false, code: result.code, message: result.message };
        }
        return { ok: true, value: null };
      }
      if (actionId === action.id) {
        const parsed = inputContract.parse(input);
        if (!parsed.ok) {
          return { ok: false, code: 'CONTRACT_REJECTED', message: 'Summarize needs a valid note.' };
        }
        const activationVersion = await ensureActivation();
        if (runtime.activeGraph()?.activationVersion !== activationVersion) {
          return { ok: false, code: 'RUN_FAILED', message: 'The exact release activation is not selected.' };
        }
        const run = await runtime.run(parsed.value, { mode: 'normal' });
        if (run.activationVersion !== activationVersion) {
          return { ok: false, code: 'RUN_FAILED', message: 'The run did not use the exact release activation.' };
        }
        if (run.status !== 'completed') {
          return { ok: false, code: 'RUN_FAILED', message: `The Vict run ended '${run.status}'.` };
        }
        // The run output already crossed the capability's DECLARED output
        // contract inside the runtime (the kernel validates the node's
        // output contract before the run completes). A hostile or malformed
        // capability output can never reach HTTP or the DOM.
        return { ok: true, value: run.output };
      }
      return { ok: false, code: 'UNKNOWN_ACTION', message: `Unknown action '${actionId}'.` };
    } catch {
      return { ok: false, code: 'INTERNAL', message: 'The action failed safely.' };
    }
  };

  /**
   * The proof's compiled release: identities are taken from the ACTUAL
   * renderer, component registry, adapter, and activation selection —
   * never copied from the manifest (RE-AUDIT MED-04-G-R trust boundary).
   */
  const renderer = createProofRenderer(dispatch);
  const componentRegistry = createProofComponentRegistry();
  let compiledRelease: FrozenApplicationRelease | undefined;
  const release = async (): Promise<FrozenApplicationRelease> => {
    const activationVersion = await ensureActivation();
    if (runtime.activeGraph()?.activationVersion !== activationVersion) {
      throw new Error('PROOF_SUMMARIZE_ACTIVATION_UNSELECTED');
    }
    compiledRelease ??= compileProofRelease({
      plan, renderer, componentRegistry, dataAdapter: data, selectedActivationVersion: activationVersion,
    });
    return compiledRelease;
  };

  // The caller is the private local installer that tracks the active slot.
  // Inspection never calls release() or ensureActivation(): no lifecycle writes.
  async function installDescriptionProbe(
    readDeployment: LocalInstallationAuthorities['readDeployment'],
    scope: string,
  ) {
    const { createInstallationDescriptionCapture } = await import('@victframework/application');
    const { readDescriptionDefault, readDescriptionActivation } = await import('@victframework/runtime');
    return createInstallationDescriptionCapture({
      graphIds: [activeGraphId],
      readDeployment,
      async readBinding() {
        if (!compiledRelease || !selectedActivationVersion) return undefined;
        return { plan, release:compiledRelease, context:{
          renderer, componentRegistry:componentRegistry.identity(), dataAdapter:data,
          selectedActivationVersion,
        }};
      },
      async readSelection(graph, candidateScope) {
        if(candidateScope!==scope) throw Error('INVALID_EVIDENCE');
        return readDescriptionDefault(stores.catalog,graph);
      },
      async readActivationIdentity(version, candidateScope) {
        if(candidateScope!==scope) throw Error('INVALID_EVIDENCE');
        const structure = await readDescriptionActivation(stores.catalog,version);
        return structure && {graphId:structure.graphId,activationVersion:structure.activationVersion,structure};
      },
    });
  }

  /** Private installer composition. The host which binds the release also serves the plan. */
  async function prepareMount(deploymentRef: string) {
    const compiled = await release();
    const { readDescriptionDefault, readDescriptionActivation } = await import('@victframework/runtime');
    return {
      deploymentRef,
      host: plan,
      plan,
      releaseManifest: compiled.manifest,
      bindings: {
        renderer,
        componentRegistry: componentRegistry.identity(),
        dataAdapter: data,
        selectedActivationVersion: selectedActivationVersion!,
      },
      runtime: {
        readSelection: (graphId: string) => readDescriptionDefault(stores.catalog, graphId),
        async readActivationIdentity(version: string) {
          const structure = await readDescriptionActivation(stores.catalog, version);
          return structure && { graphId: structure.graphId, activationVersion: structure.activationVersion, structure };
        },
      },
    };
  }

  const listNotes = async () => {
    const result = await data.query(
      { op: 'list', resourceId: 'notes', sort: [{ field: 'title', direction: 'asc' }] },
      { permissions: serverGrants, effect: 'read' },
    );
    if (!result.ok) {
      return [];
    }
    return (result.rows ?? []).filter((row): row is Record<string, unknown> =>
      typeof row === 'object' && row !== null && !Array.isArray(row),
    );
  };

  const runCount = async (): Promise<number> => (await runtime.listRuns()).length;

  /** Same immutable mount supplies the serving page, action dispatch and capture. */
  async function prepareExecutionMount(deploymentRef: string): Promise<LocalMountedApplication<ProofExecutionHost>> {
    const mount = await prepareMount(deploymentRef);
    return Object.freeze({
      ...mount,
      host: Object.freeze({
        plan, dispatch, listNotes, dataAdapter: data, runCount,
        releaseVersion: (await release()).releaseVersion,
        activationVersion: mount.bindings.selectedActivationVersion,
      }),
    });
  }

  return {
    runtime,
    dispatch,
    listNotes,
    release,
    installDescriptionProbe,
    prepareMount,
    prepareExecutionMount,
    plan,
    dataAdapter: data,
    runCount,
  };
}

export type ProofServer = ReturnType<typeof createProofServer>;

/** Build only; the trusted composition owns publication and serving selection. */
export async function prepareProofBindingMount(
  bindingRevision: unknown,
  deploymentRef: string,
  options: ProofServerOptions = {},
): Promise<LocalMountedApplication<ProofExecutionHost>> {
  const declaration = proofDefinitionWithSummarizeBinding(bindingRevision);
  return createProofServer(compileProofPlan(declaration), options).prepareExecutionMount(deploymentRef);
}

/** Process-wide proof server (one local runtime owner, one data adapter). */
let singleton: ProofServer | undefined;
export function getProofServer(): ProofServer {
  singleton ??= createProofServer();
  return singleton;
}

// The neutral definition module is the sole source of truth for the surface.
export { noteResource };
