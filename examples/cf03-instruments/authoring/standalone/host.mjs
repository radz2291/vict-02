import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { checked } from '@victframework/scaffolder/composite';
import { createNativeApplicationHost, createComponentRegistry } from '@victframework/application';
import { createSqliteApplicationData } from '@victframework/appdata-sqlite';
import { createVictRenderer } from '@victframework/ui-svelte';
import { APPLICATION_RELEASE_SCHEMA, VICT_AUTHORING_COMPAT_VERSION } from '@victframework/sdk';
import { contracts, nativeOptions } from './bindings.mjs';

export async function boot(root) {
  const { candidate, plan } = checked(root, nativeOptions);
  if (
    candidate.assembly.workflows.length ||
    candidate.assembly.triggers.length ||
    candidate.assembly.agents.length
  )
    throw Error('CALIBRATION_STARTER_REQUIRES_REGISTERED_SPECIALIST');
  const dir = join(root, '.data');
  await mkdir(dir, { recursive: true });
  const data = createSqliteApplicationData({
    path: join(dir, 'calibration.sqlite'),
    resources: candidate.resourceDefinitions,
    contracts,
  });
  const renderer = createVictRenderer();
  const registry = createComponentRegistry('calibration.svelte', '1');
  const host = createNativeApplicationHost({
    appId: plan.applicationId,
    alias: 'calibration.local',
    graphIds: [],
    authorize(context) {
      switch (context) {
        case 'tech':
          return { actor: 'calibration.technician', permissions: ['calibration.update'] };
        case 'viewer':
          return { actor: 'calibration.viewer', permissions: [] };
        default:
          return undefined;
      }
    },
  });
  const identity = { resourceId: 'calibration_log', op: 'get', id: 'optics-bench' };
  const read = { permissions: [], effect: 'read' };
  try {
    const old = await data.query(identity, read);
    if (!old.ok && old.code !== 'DATA_UNKNOWN_IDENTITY') throw Error('CALIBRATION_SEED_READ');
    if (!old.ok || !old.row) {
      const seeded = await data.mutate(
        {
          resourceId: identity.resourceId,
          op: 'create',
          input: { id: identity.id, observation: 'Awaiting reference measurement' },
        },
        { permissions: ['calibration.seed'], effect: 'write' },
      );
      if (!seeded.ok) throw Error('CALIBRATION_SEED_REFUSED');
    }
    await host.publish(
      {
        deploymentRef: 'calibration.local',
        plan,
        renderer,
        componentRegistry: registry,
        dataAdapter: data,
        contracts,
        workflows: [],
        runtime: {
          graphIds: [],
          async readSelection() {
            return { state: 'unknown' };
          },
          async readActivationIdentity() {
            return undefined;
          },
        },
        releaseManifest: {
          schema: APPLICATION_RELEASE_SCHEMA,
          applicationId: plan.applicationId,
          applicationRevision: plan.applicationRevision,
          applicationVersion: plan.applicationVersion,
          renderer: { id: renderer.id, revision: renderer.revision },
          dataAdapter: { id: data.id, revision: data.revision },
          components: registry.identity(),
          victCompatibility: VICT_AUTHORING_COMPAT_VERSION,
          activation: { kind: 'policy', selection: 'latest' },
        },
      },
      null,
    );
    return {
      host,
      close() {
        data.close();
      },
      async record() {
        const result = await data.query(identity, read);
        if (!result.ok || !result.row) throw Error('CALIBRATION_RECORD_UNAVAILABLE');
        return result.row;
      },
    };
  } catch (error) {
    data.close();
    throw error;
  }
}
