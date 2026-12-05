export { createPostgresStores } from './adapter.js';
export type { PostgresOperationalPorts, PostgresStoreSet } from './adapter.js';
export type { PostgresStoresOptions } from './driver.js';
export { PostgresCoordinationStore } from './coordination.js';

export type { IndexedPostgresStoresOptions } from './candidate.mjs';

/** The existing non-indexed store stays independent of the opt-in adapter. */
export async function createIndexedPostgresStores(
  options: import('./candidate.mjs').IndexedPostgresStoresOptions,
) {
  const adapter = await import('./candidate.mjs');
  return adapter.createIndexedPostgresStores(options);
}
