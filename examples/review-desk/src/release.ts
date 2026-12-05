import {
  compileApplicationRelease,
  createLocalDescriptionSlot,
  type ApplicationPlan,
  type CompileReleaseContext,
  type FrozenApplicationRelease,
  type LocalMountedApplication,
  type ReleaseIssueCode,
} from '@victframework/application';
import {
  readDescriptionActivation,
  readDescriptionDefault,
  type ActivationCatalog,
} from '@victframework/runtime';
import { APPLICATION_RELEASE_SCHEMA, type ApplicationRelease } from '@victframework/sdk';

type CatalogEvidence = Pick<ActivationCatalog, 'get' | 'getSelection'>;
type ComponentIdentity = NonNullable<CompileReleaseContext['componentRegistry']>;

export interface DeskReleaseInputs<Host> {
  readonly host: Host;
  readonly plan: ApplicationPlan;
  readonly renderer: CompileReleaseContext['renderer'];
  readonly dataAdapter: CompileReleaseContext['dataAdapter'];
  /** The registry actually used by the host, not a manifest copy. */
  readonly componentRegistry?: { identity(): ComponentIdentity };
  readonly catalog: CatalogEvidence;
  readonly graphId: string;
  readonly expectedActivationVersion: string;
  /** Other installed graphs observed through their own trusted catalogs. */
  readonly additionalCatalogs?: Readonly<
    Record<
      string,
      {
        readonly catalog: CatalogEvidence;
        readonly expectedActivationVersion: string;
      }
    >
  >;
  readonly deploymentRef: string;
  readonly victCompatibility?: string;
}

export interface DeskReleaseCandidate<Host> extends LocalMountedApplication<Host> {
  readonly release: FrozenApplicationRelease;
  readonly graphId: string;
  readonly activationVersion: string;
}

type ReleaseFailure =
  | ReleaseIssueCode
  | 'DESK_ACTIVATION_NOT_SELECTED'
  | 'DESK_ACTIVATION_CHANGED'
  | 'DESK_RELEASE_AUTHORITY_UNAVAILABLE'
  | 'DESK_SELECTED_RELEASE_MISMATCH'
  | 'DESK_CANDIDATE_REQUIRED'
  | 'DESK_INSTALLATION_CONFLICT';

type Checked<T> =
  | { readonly ok: true; readonly candidate: T }
  | { readonly ok: false; readonly code: ReleaseFailure };

const fail = (code: ReleaseFailure) => ({ ok: false, code }) as const;

interface ActivationWitness {
  readonly catalog: CatalogEvidence;
  readonly graphId: string;
  readonly activationVersion: string;
  readonly revision: string;
}
const prepared = new WeakMap<object, readonly ActivationWitness[]>();

async function selectedActivation(
  catalog: CatalogEvidence,
  graphId: string,
  expected: string,
): Promise<Checked<{ revision: string }>> {
  const before = await readDescriptionDefault(catalog, graphId);
  if (before.state !== 'selected' || before.activationVersion !== expected) {
    return fail('DESK_ACTIVATION_NOT_SELECTED');
  }
  const facts = await readDescriptionActivation(catalog, expected);
  if (!facts || facts.graphId !== graphId || facts.activationVersion !== expected) {
    return fail('DESK_ACTIVATION_NOT_SELECTED');
  }
  const after = await readDescriptionDefault(catalog, graphId);
  if (
    after.state !== 'selected' ||
    after.activationVersion !== expected ||
    after.revision !== before.revision
  ) {
    return fail('DESK_ACTIVATION_CHANGED');
  }
  return { ok: true, candidate: { revision: before.revision } };
}

function captureBindings<Host>(
  options: DeskReleaseInputs<Host>,
  selectedActivationVersion: string,
): CompileReleaseContext {
  const renderer = Object.freeze({ id: options.renderer.id, revision: options.renderer.revision });
  const dataAdapter = Object.freeze({
    id: options.dataAdapter.id,
    revision: options.dataAdapter.revision,
  });
  const identity = options.componentRegistry?.identity();
  const componentRegistry =
    identity === undefined
      ? undefined
      : Object.freeze({
          registryId: identity.registryId,
          revision: identity.revision,
          components: Object.freeze(
            identity.components.map(({ componentId, revision }) =>
              Object.freeze({ componentId, revision }),
            ),
          ),
        });
  return Object.freeze({
    renderer,
    dataAdapter,
    selectedActivationVersion,
    ...(componentRegistry === undefined ? {} : { componentRegistry }),
  });
}

/**
 * Compile a release for this pre-mounted local runtime. Its selected activation
 * must actually exist at the named graph in the native catalog. This function
 * does not publish, select, run a capability, or write an installation slot.
 */
export async function prepareDeskRelease<Host>(
  options: DeskReleaseInputs<Host>,
): Promise<Checked<DeskReleaseCandidate<Host>>> {
  try {
    const { host, plan, catalog, graphId, expectedActivationVersion, deploymentRef } = options;
    const graphSources = [
      { graphId, catalog, expectedActivationVersion },
      ...Object.entries(options.additionalCatalogs ?? {}).map(([id, source]) => ({
        graphId: id,
        catalog: source.catalog,
        expectedActivationVersion: source.expectedActivationVersion,
      })),
    ];
    const byGraph = new Map<string, ActivationWitness>();
    const byVersion = new Map<string, ActivationWitness>();
    for (const source of graphSources) {
      if (byGraph.has(source.graphId) || byVersion.has(source.expectedActivationVersion)) {
        return fail('DESK_RELEASE_AUTHORITY_UNAVAILABLE');
      }
      const selected = await selectedActivation(
        source.catalog,
        source.graphId,
        source.expectedActivationVersion,
      );
      if (!selected.ok) return selected;
      const witness = Object.freeze({
        graphId: source.graphId,
        catalog: source.catalog,
        activationVersion: source.expectedActivationVersion,
        revision: selected.candidate.revision,
      });
      byGraph.set(witness.graphId, witness);
      byVersion.set(witness.activationVersion, witness);
    }
    const bindings = captureBindings(options, expectedActivationVersion);
    const components = bindings.componentRegistry;
    const release: ApplicationRelease = {
      schema: APPLICATION_RELEASE_SCHEMA,
      applicationId: plan.applicationId,
      applicationRevision: plan.applicationRevision,
      applicationVersion: plan.applicationVersion,
      renderer: bindings.renderer,
      dataAdapter: bindings.dataAdapter,
      ...(components === undefined
        ? {}
        : {
            components: {
              registryId: components.registryId,
              revision: components.revision,
              components: [...components.components],
            },
          }),
      victCompatibility: options.victCompatibility ?? '^0.1.0',
      activation: { kind: 'reference', activationVersion: expectedActivationVersion },
    };
    const result = compileApplicationRelease(release, plan, bindings);
    if (!result.ok) return fail(result.issues[0]?.code ?? 'RELEASE_COMPILATION_FAILED');
    const candidate: DeskReleaseCandidate<Host> = Object.freeze({
      host,
      plan,
      deploymentRef,
      graphId,
      release: result.release,
      releaseManifest: result.release.manifest,
      activationVersion: expectedActivationVersion,
      bindings,
      runtime: Object.freeze({
        async readSelection(graph: string) {
          const witness = byGraph.get(graph);
          return witness === undefined
            ? { state: 'unknown' as const }
            : readDescriptionDefault(witness.catalog, graph);
        },
        async readActivationIdentity(version: string) {
          const witness = byVersion.get(version);
          if (!witness) return undefined;
          const facts = await readDescriptionActivation(witness.catalog, version);
          return facts?.graphId === witness.graphId && facts.activationVersion === version
            ? {
                graphId: facts.graphId,
                activationVersion: facts.activationVersion,
                structure: facts,
              }
            : undefined;
        },
      }),
    });
    prepared.set(candidate, Object.freeze([...byGraph.values()]));
    return { ok: true, candidate };
  } catch {
    return fail('DESK_RELEASE_AUTHORITY_UNAVAILABLE');
  }
}

export interface DeskReleaseSelection {
  readonly applicationId: string;
  readonly releaseVersion: string;
  readonly selectionRevision: number;
}

/**
 * The bootstrap-owned single-process boundary. The trusted caller obtains
 * the control selection and (when not bootstrapping) has independently
 * validated its approved operation receipt. No release-authoring caller
 * receives this installer. This is not an atomic cross-store publisher.
 */
export function createDeskReleaseSlot<Host>(options: {
  readonly appId: string;
  readonly graphIds: readonly string[];
  readSelectedRelease(): Promise<DeskReleaseSelection | undefined>;
}) {
  const slot = createLocalDescriptionSlot<Host>({
    appId: options.appId,
    alias: 'review-desk-local',
    graphIds: options.graphIds,
  });
  let installedSelectionRevision = 0;
  const matches = (
    selected: DeskReleaseSelection | undefined,
    candidate: DeskReleaseCandidate<Host>,
  ): selected is DeskReleaseSelection =>
    selected !== undefined &&
    selected.applicationId === options.appId &&
    selected.releaseVersion === candidate.release.releaseVersion &&
    Number.isSafeInteger(selected.selectionRevision) &&
    selected.selectionRevision > installedSelectionRevision;

  async function install(candidate: DeskReleaseCandidate<Host>, expectedGeneration: string | null) {
    const evidence = prepared.get(candidate);
    if (
      !evidence ||
      evidence.some((entry) => !options.graphIds.includes(entry.graphId)) ||
      candidate.plan.applicationId !== options.appId
    ) {
      return fail('DESK_CANDIDATE_REQUIRED');
    }
    try {
      const selection = await options.readSelectedRelease();
      if (!matches(selection, candidate)) return fail('DESK_SELECTED_RELEASE_MISMATCH');
      const revision = selection.selectionRevision;
      for (const witness of evidence) {
        const activation = await selectedActivation(
          witness.catalog,
          witness.graphId,
          witness.activationVersion,
        );
        if (!activation.ok) return activation;
        if (activation.candidate.revision !== witness.revision)
          return fail('DESK_ACTIVATION_CHANGED');
      }

      // Re-read after the async catalog checks; pin the originally observed
      // control occurrence even if an A→B→A returned to the same version.
      const latest = await options.readSelectedRelease();
      if (!matches(latest, candidate) || latest.selectionRevision !== revision) {
        return fail('DESK_SELECTED_RELEASE_MISMATCH');
      }
      try {
        const receipt = slot.publish(candidate, expectedGeneration);
        installedSelectionRevision = revision;
        return { ok: true, receipt: { ...receipt, selectionRevision: revision } } as const;
      } catch {
        return fail('DESK_INSTALLATION_CONFLICT');
      }
    } catch {
      return fail('DESK_RELEASE_AUTHORITY_UNAVAILABLE');
    }
  }

  return Object.freeze({ install, inspect: slot.inspect, currentHost: slot.currentHost });
}
