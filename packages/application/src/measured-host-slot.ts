import { DescriptionError, structuralToken } from './description.js';
import {
  createInstallationDescriptionCapture,
  type DeploymentObservation,
  type LocalInstallationAuthorities,
} from './installation-description.js';
import { readMeasuredHostBinding, type MeasuredHostHandle } from './measured-host-description.js';

/** Private single-process install controller. Use the same currentHost pointer to serve. */
export function createMeasuredHostSlot<Host extends object>(options: {
  readonly appId: string;
  readonly alias: string;
  readonly graphIds: readonly string[];
  readonly resolve: (
    handle: MeasuredHostHandle<Host>,
  ) => ReturnType<typeof readMeasuredHostBinding<Host>>;
}) {
  const appId = structuralToken(options.appId),
    alias = structuralToken(options.alias);
  const lifetime = globalThis.crypto.randomUUID();
  let sequence = 0n;
  type Runtime = Pick<LocalInstallationAuthorities, 'readSelection' | 'readActivationIdentity'>;
  let active:
    | Readonly<{
        handle: MeasuredHostHandle<Host>;
        observation: DeploymentObservation;
        runtime: Runtime;
      }>
    | undefined;
  function publish(
    handle: MeasuredHostHandle<Host>,
    deploymentRef: string,
    runtime: Runtime,
    expectedGeneration: string | null,
  ) {
    if ((active?.observation.generation ?? null) !== expectedGeneration)
      throw new DescriptionError('SOURCE_CONFLICT');
    const bound = options.resolve(handle);
    if (bound !== readMeasuredHostBinding(handle)) throw new DescriptionError('INVALID_EVIDENCE');
    if (!bound || bound.host !== handle.host || bound.receipt.appId !== appId)
      throw new DescriptionError('INVALID_EVIDENCE');
    const deployment = structuralToken(deploymentRef);
    const generation = lifetime + ':' + String(++sequence);
    const observation = Object.freeze({
      deploymentRef: deployment,
      alias,
      generation,
      appId,
      appVersion: bound.receipt.appVersion,
      releaseVersion: bound.receipt.bindingVersion,
      structureDigest: bound.receipt.structureDigest,
      storeScope: generation,
    });
    active = Object.freeze({ handle, observation, runtime });
    return Object.freeze({ generation, releaseVersion: observation.releaseVersion });
  }
  const inspect = createInstallationDescriptionCapture({
    graphIds: options.graphIds,
    async readDeployment() {
      return active?.observation;
    },
    async readBinding() {
      return undefined;
    },
    async readHostBinding() {
      return active?.handle;
    },
    async readSelection(graph, scope, signal) {
      const entry = active;
      if (entry?.observation.storeScope !== scope) return { state: 'unknown' };
      return entry.runtime.readSelection(graph, scope, signal);
    },
    async readActivationIdentity(version, scope, signal) {
      const entry = active;
      if (entry?.observation.storeScope !== scope) return undefined;
      return entry.runtime.readActivationIdentity(version, scope, signal);
    },
  });
  return Object.freeze({
    publish,
    currentHost: () => active?.handle.host,
    inspect: () => inspect(appId),
  });
}
