import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import * as runtime from '@victframework/runtime';
import { Client } from 'pg';
import { PostgresDatabase as Driver } from './driver.js';
import { PostgresCoordinationStore as Coordination } from './coordination.js';
import { createIndexedHotPathForTests } from './indexed/indexed-hot-path.mjs';

const require = createRequire(import.meta.url);
const installedRuntime = pathToFileURL(require.resolve('@victframework/runtime'));
// This version-pinned private dependency is intentionally absent from the
// public API. Neither snapshot envelopes nor the engine are exported.
const [snapshot, serialization, provenance] = await Promise.all([
  import(new URL('./store-snapshot.js', installedRuntime)),
  import(new URL('./serialization.js', installedRuntime)),
  readFile(new URL('./provenance.json', import.meta.url), 'utf8').then(JSON.parse)
]);

export const installedOracle = { Driver, Coordination, Client, runtime, snapshot, serialization,
  provenance, installedCandidate: true };

export async function createIndexedPostgresStores(options) {
  if (!options || typeof options !== 'object' || 'stageInspection' in options) {
    throw new runtime.HostedCoordinationError('HOSTED_INVALID_INPUT');
  }
  return createIndexedHotPathForTests(installedOracle, options);
}

export async function createIndexedPostgresInspection(options) {
  return createIndexedHotPathForTests(installedOracle, { ...options, stageInspection: true });
}
