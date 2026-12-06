import {
  createComponentRegistry,
  createNativeApplicationHost,
  type ApplicationRenderer,
  type NativeApplicationMount,
} from '@victframework/application';
import { APPLICATION_RELEASE_SCHEMA } from '@victframework/sdk';
import {
  appId,
  contracts,
  editPermission,
  graphId,
  planFor,
  receiptPermission,
  sendAction,
  sendPermission,
} from './definition.js';
import { openRelay } from './durable.js';

const knownSessions = {
  editor: Object.freeze({
    actor: 'relay.editor',
    permissions: [sendPermission, editPermission, receiptPermission],
  }),
  viewer: Object.freeze({ actor: 'relay.viewer', permissions: [] }),
} as const;
export type LocalRole = keyof typeof knownSessions;

export async function startRelayHost(
  dir: string,
  renderer: ApplicationRenderer,
  options?: Parameters<typeof openRelay>[1],
) {
  const proof = await openRelay(dir, options);
  const registry = createComponentRegistry('relay.svelte', '1');
  const host = createNativeApplicationHost<LocalRole | undefined>({
    appId,
    alias: 'relay.local',
    graphIds: [graphId],
    authorize: (role) => (role !== undefined ? knownSessions[role] : undefined),
  });
  try {
    const plan = planFor();
    const rendererIdentity = { id: renderer.id, revision: renderer.revision };
    const adapterIdentity = { id: proof.dataAdapter.id, revision: proof.dataAdapter.revision };
    const registration: NativeApplicationMount = {
      deploymentRef: 'relay.initial',
      plan,
      releaseManifest: {
        schema: APPLICATION_RELEASE_SCHEMA,
        applicationId: plan.applicationId,
        applicationRevision: plan.applicationRevision,
        applicationVersion: plan.applicationVersion,
        renderer: rendererIdentity,
        dataAdapter: adapterIdentity,
        components: registry.identity(),
        victCompatibility: '^0.1.0',
        activation: { kind: 'reference' as const, activationVersion: proof.activationVersion },
      },
      renderer,
      componentRegistry: registry,
      dataAdapter: proof.dataAdapter,
      contracts,
      workflows: [
        {
          actionId: sendAction,
          graphId,
          activationVersion: proof.activationVersion,
          runtime: proof.runtime,
          catalog: proof.stores.catalog,
        },
      ],
      runtime: proof.runtimeEvidence,
    };
    await host.publish(registration, null);
    return {
      host,
      proof,
      registration,
      async receipt(role: LocalRole | undefined, runId: string) {
        if (
          role === undefined ||
          !knownSessions[role].permissions.some((grant) => grant === receiptPermission)
        ) {
          return { denied: true } as const;
        }
        const run = await proof.runtime.getRun(runId);
        if (!run || run.graphId !== graphId || run.activationVersion !== proof.activationVersion) {
          return { missing: true } as const;
        }
        // Safe, separately authorized projection of the actual run. Runtime
        // completion is not by itself an assertion about a domain effect.
        return {
          runId: run.runId,
          graphId: run.graphId,
          activationVersion: run.activationVersion,
          status: run.status,
        };
      },
    };
  } catch (error) {
    await proof.close();
    throw error;
  }
}
