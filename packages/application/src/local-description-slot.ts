import type { ApplicationRelease } from '@victframework/sdk';
import type { ApplicationPlan } from './compile.js';
import type { NativeHostEvidenceHandle } from './native-binding.js';
import { DescriptionError, projectApplicationDescription, structuralToken } from './description.js';
import {
  createInstallationDescriptionCapture,
  type DeploymentObservation,
  type LocalInstallationAuthorities,
} from './installation-description.js';
import {
  compileApplicationRelease,
  type CompileReleaseContext,
  type FrozenApplicationRelease,
} from './release.js';

export interface LocalMountedApplication<Host> {
  readonly deploymentRef: string;
  /** Must be the same mounted object selected by the application's serving entry point. */
  readonly host: Host;
  readonly plan: ApplicationPlan;
  readonly releaseManifest: ApplicationRelease;
  /** Obtained from the mounted objects, never from the manifest being validated. */
  readonly bindings: CompileReleaseContext;
  readonly nativeEvidence?: NativeHostEvidenceHandle;
  readonly runtime: Pick<LocalInstallationAuthorities, 'readSelection' | 'readActivationIdentity'>;
}

/**
 * Single-process bootstrap-owned active slot. Serving and inspection share the same
 * active pointer. Do not use this as authority for an external or multi-process alias.
 * Give the inspection function to readers, not the installer handle.
 */
export function createLocalDescriptionSlot<Host>(options: {
  readonly appId: string;
  readonly alias: string;
  readonly graphIds: readonly string[];
}) {
  const appId = structuralToken(options.appId);
  const alias = structuralToken(options.alias);
  const lifetime = globalThis.crypto.randomUUID();
  let sequence = 0n;
  let active:
    | Readonly<{
        host: Host;
        plan: ApplicationPlan;
        context: CompileReleaseContext;
        release: FrozenApplicationRelease;
        observation: DeploymentObservation;
        selection: Readonly<{ generation: string; releaseVersion: string }>;
        nativeEvidence?: NativeHostEvidenceHandle;
        runtime: LocalMountedApplication<Host>['runtime'];
      }>
    | undefined;
  function publish(mounted: LocalMountedApplication<Host>, expectedGeneration: string | null) {
    if (
      (active?.observation.generation ?? null) !== expectedGeneration ||
      mounted.plan.applicationId !== appId
    ) {
      throw new DescriptionError('SOURCE_CONFLICT');
    }
    const deploymentRef = structuralToken(mounted.deploymentRef);
    const { renderer, dataAdapter, componentRegistry, selectedActivationVersion,
      selectedActivationReferences, selectedCompositionVersion } = mounted.bindings;
    const context: CompileReleaseContext = Object.freeze({
      renderer: Object.freeze({ id: renderer.id, revision: renderer.revision }),
      dataAdapter: Object.freeze({ id: dataAdapter.id, revision: dataAdapter.revision }),
      ...(componentRegistry
        ? {
            componentRegistry: Object.freeze({
              registryId: componentRegistry.registryId,
              revision: componentRegistry.revision,
              components: Object.freeze(
                componentRegistry.components.map((c) =>
                  Object.freeze({ componentId: c.componentId, revision: c.revision }),
                ),
              ),
            }),
          }
        : {}),
      ...(selectedActivationVersion === undefined ? {} : { selectedActivationVersion }),
      ...(selectedActivationReferences === undefined ? {} : {
        selectedActivationReferences: Object.freeze(selectedActivationReferences.map((ref) =>
          Object.freeze({ graphId: ref.graphId, activationVersion: ref.activationVersion }))),
      }),
      ...(selectedCompositionVersion === undefined ? {} : { selectedCompositionVersion }),
    });
    const { plan, host, runtime, nativeEvidence } = mounted;
    const bound = compileApplicationRelease(mounted.releaseManifest, plan, context);
    if (!bound.ok) throw new DescriptionError('SOURCE_CONFLICT');
    const projected = projectApplicationDescription(plan);
    if ((active?.observation.generation ?? null) !== expectedGeneration)
      throw new DescriptionError('SOURCE_CONFLICT');
    const generation = lifetime + ':' + String(++sequence);
    const observation = Object.freeze({
      deploymentRef,
      alias,
      generation,
      appId,
      appVersion: plan.applicationVersion,
      releaseVersion: bound.release.releaseVersion,
      structureDigest: projected.structureDigest,
      storeScope: generation,
      ...(nativeEvidence ? { nativeBinding: true as const } : {}),
    });
    const selection = Object.freeze({ generation, releaseVersion: bound.release.releaseVersion });
    active = Object.freeze({
      host,
      plan,
      release: bound.release,
      context,
      observation,
      runtime,
      selection,
      ...(nativeEvidence ? { nativeEvidence } : {}),
    });
    return selection;
  }
  const inspect = createInstallationDescriptionCapture({
    graphIds: options.graphIds,
    async readDeployment() {
      return active?.observation;
    },
    async readBinding() {
      return active;
    },
    async readSelection(graph, scope, signal) {
      const bound = active;
      if (bound?.observation.storeScope !== scope) return { state: 'unknown' };
      return bound.runtime.readSelection(graph, scope, signal);
    },
    async readActivationIdentity(version, scope, signal) {
      const bound = active;
      if (bound?.observation.storeScope !== scope) return undefined;
      return bound.runtime.readActivationIdentity(version, scope, signal);
    },
  });
  return Object.freeze({
    publish,
    /** Called by the normal local serving bootstrap; no inspection endpoint is registered. */
    currentHost: () => active?.host,
    currentSelection: () => active?.selection,
    inspect: () => inspect(appId),
  });
}
