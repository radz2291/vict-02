import type { PostgresStoreSet } from './adapter.js';
import type { PostgresStoresOptions } from './driver.js';

export type IndexedPostgresStoresOptions = Omit<PostgresStoresOptions, 'migrate'> & {
  readonly writerEpoch: number;
  readonly migrate?: false;
};

/** Open an already provisioned indexed namespace and verify writer admission. */
export function createIndexedPostgresStores(options: IndexedPostgresStoresOptions): Promise<PostgresStoreSet>;
