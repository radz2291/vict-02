import type { LibSQLStore } from '@mastra/libsql';
import type { HostedPostgresMastraStore } from './postgres-storage.js';

/** The two qualified storage profiles; PostgreSQL is never represented as LibSQL. */
export type VictMastraStore = LibSQLStore | HostedPostgresMastraStore;

export interface MastraThreadTurnHandle {
  /** Propagates the persistence fence through asynchronous and deferred work. */
  run<T>(operation: () => Promise<T>): Promise<T>;
  release(): void | Promise<void>;
}

/** Local and hosted coordination share lifecycle semantics, not implementation. */
export interface MastraThreadCoordination {
  beginTurn(
    threadId: string,
    resourceId: string,
  ): MastraThreadTurnHandle | Promise<MastraThreadTurnHandle>;
  fence(threadId: string, resourceId?: string): Promise<void>;
  /** Hosted deletion holds a durable tombstone lease through the actual SQL. */
  withDeletion?<T>(threadId: string, resourceId: string, operation: () => Promise<T>): Promise<T>;
}
