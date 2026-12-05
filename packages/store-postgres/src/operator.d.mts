import type { Client } from 'pg';
import type { PostgresStoreSet } from './adapter.js';
import type { IndexedPostgresStoresOptions } from './candidate.mjs';

export interface SourceIdentity {
  cluster: string;
  database: string;
  epoch: string;
  marker: string;
  serverVersion: string;
  sourceId: string;
}
export type Capture = Readonly<Record<string, unknown>>;
export type TableSummary = Record<string, { count: number; sha256: string }>;
export interface PreparedImport {
  readonly manifest: Readonly<{ namespace: string; source: SourceIdentity; tables: TableSummary } & Record<string, unknown>>;
  readonly manifestText: string;
  readonly manifestDigest: string;
}
export function indexedSchemaStatements(schema?: string): Promise<string[]>;
export function createIndexedPostgresInspection(options: IndexedPostgresStoresOptions): Promise<PostgresStoreSet>;
export function captureLegacy(client: Client, identity: SourceIdentity, namespace: string): Promise<Capture>;
export function prepareImport(capture: Capture, identity: SourceIdentity, namespace: string): Promise<PreparedImport>;
export function stageImport(client: Client, prepared: PreparedImport, approvedDigest: string): Promise<{
  status: 'staged' | 'verified-existing'; tables: TableSummary;
}>;
export function verifyStaged(client: Client, prepared: PreparedImport): Promise<TableSummary>;
export function captureRecovery(client: Client, namespace: string): Promise<{
  admission?: { epoch: string; active: number }; tables: TableSummary; importDigest?: string;
}>;
export function rehearseSyntheticWriter(client: Client, prepared: PreparedImport): Promise<string>;
