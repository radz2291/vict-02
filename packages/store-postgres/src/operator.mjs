import { readFile } from 'node:fs/promises';
import { createIndexedPostgresInspection, installedOracle } from './candidate.mjs';
import * as migration from './indexed/operator-migration.mjs';

export { createIndexedPostgresInspection };
export const { captureLegacy, stageImport, verifyStaged, captureRecovery } = migration;

/** Restricted disposable rehearsal described in the package README. */
export const rehearseSyntheticWriter = migration.rehearseWriter;

export function prepareImport(capture, expectedIdentity, namespace) {
  return migration.prepareImport(installedOracle, capture, expectedIdentity, namespace);
}

export async function indexedSchemaStatements(schema = 'vhost003_indexed') {
  if (typeof schema !== 'string' || !/^[a-z][a-z0-9_]{0,47}$/u.test(schema) ||
      schema.startsWith('pg_') || ['public', 'information_schema'].includes(schema)) {
    throw new TypeError('Invalid indexed operational schema');
  }
  const files = ['schema.sql', 'receipts-schema.sql', 'control-schema.sql', 'execution-schema.sql',
    'execution-migration-schema.sql'];
  return Promise.all(files.map(async (file) => {
    const sql = await readFile(new URL('./sql/' + file, import.meta.url), 'utf8');
    return sql.replace(/\bvhost003_indexed\b/gu, '"' + schema + '"');
  }));
}
