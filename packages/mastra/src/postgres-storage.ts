import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { MastraCompositeStore } from '@mastra/core/storage';
import { MemoryPG, ObservabilityPG } from '@mastra/pg';
import type { DbClient, TxClient, QueryValues } from '@mastra/pg';
import type { Pool, PoolClient, QueryResult } from 'pg';
import type { HostedCoordinationStore, HostedLease } from '@victframework/runtime';
import type { MastraThreadCoordination, MastraThreadTurnHandle } from './storage-types.js';
import { MastraSanitizedLogger } from './safe-logger.js';

/**
 * Trusted hosting port, not app/user authority. A conforming store must use
 * a single database transaction and connection for the thread fence, every
 * check on any additional lease, and the Mastra SQL. Do not replace this
 * contract with a check-before-write or a pool-level query.
 */
export interface MastraPostgresCoordination extends Pick<
  HostedCoordinationStore,
  'acquire' | 'renew' | 'release' | 'tombstone'
> {
  readonly pool: Pool;
  readonly schemaName: string;
  readonly namespace: string;
  /** Binds the lease to async descendants; this alone provides no write fence. */
  runWithLease<T>(lease: HostedLease, work: () => Promise<T>): Promise<T>;
  /** Must revalidate on the supplied transaction connection. */
  assertInTransaction(client: PoolClient, lease: HostedLease): Promise<void>;
  /** Must fence before/after work and roll back on work or fence failure. */
  withFence<T>(lease: HostedLease, work: (client: PoolClient) => Promise<T>): Promise<T>;
}

export class VictMastraPostgresError extends Error {
  constructor(
    readonly code:
      | 'VICT_MASTRA_POSTGRES_AUTHORITY_CHANGED'
      | 'VICT_MASTRA_POSTGRES_CONFIG_INVALID'
      | 'VICT_MASTRA_POSTGRES_UNAVAILABLE'
      | 'VICT_MASTRA_POSTGRES_SCHEMA_MISMATCH'
      | 'VICT_MASTRA_POSTGRES_CLOSED'
      | 'VICT_AGENT_THREAD_FENCED'
      | 'VICT_AGENT_THREAD_BUSY'
      | 'VICT_AGENT_THREAD_ACTOR_MISMATCH'
      | 'VICT_MASTRA_POSTGRES_SCOPE_REQUIRED',
  ) {
    super(code);
    this.name = 'VictMastraPostgresError';
  }
}

export interface NativeMemoryAuthority {
  readonly revision: string;
  readonly excludedMessageIds: readonly string[];
  readonly correctedWorkingMemory: string | null;
  readonly workingMemoryRevision: string | null;
  readonly threadRevisions: Readonly<Record<string, string>>;
}

export interface NativeMemorySourceAuthority extends NativeMemoryAuthority {
  readonly quarantinedMessageIds: readonly string[];
}

interface MemoryScope {
  readonly lease?: HostedLease;
  readonly threadId: string;
  readonly resourceId: string;
  readonly resourceLease?: HostedLease;
  readonly readOnly?: boolean;
  readonly authorityOnly?: boolean;
  /** Pinned by managed context; deferred native saves retain this exact turn scope. */
  contextAuthorityRevision?: string;
}

/** Uses only anonymous parameterized SQL; never persistent connection state. */
class SafeTransaction implements TxClient {
  #live = true;
  constructor(
    readonly client: PoolClient,
    readonly logger: MastraSanitizedLogger,
  ) {}
  async query(query: string, values?: QueryValues): Promise<QueryResult> {
    if (!this.#live) throw new VictMastraPostgresError('VICT_AGENT_THREAD_FENCED');
    try {
      return await this.client.query(query, values);
    } catch {
      this.logger.error('database-query-failed');
      throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_UNAVAILABLE');
    }
  }
  async none(query: string, values?: QueryValues): Promise<null> {
    await this.query(query, values);
    return null;
  }
  async any<T = unknown>(query: string, values?: QueryValues): Promise<T[]> {
    return (await this.query(query, values)).rows as T[];
  }
  async manyOrNone<T = unknown>(query: string, values?: QueryValues): Promise<T[]> {
    return this.any<T>(query, values);
  }
  async oneOrNone<T = unknown>(query: string, values?: QueryValues): Promise<T | null> {
    const rows = await this.any<T>(query, values);
    if (rows.length > 1) throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_UNAVAILABLE');
    return rows[0] ?? null;
  }
  async one<T = unknown>(query: string, values?: QueryValues): Promise<T> {
    const row = await this.oneOrNone<T>(query, values);
    if (row === null) throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_UNAVAILABLE');
    return row;
  }
  async many<T = unknown>(query: string, values?: QueryValues): Promise<T[]> {
    const rows = await this.any<T>(query, values);
    if (rows.length === 0) throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_UNAVAILABLE');
    return rows;
  }
  async batch<T>(promises: Promise<T>[]): Promise<T[]> {
    return Promise.all(promises);
  }
  close(): void {
    this.#live = false;
  }
}

/** Actual Mastra SQL executes on the same client/transaction as the durable fence. */
class FencedMastraDbClient implements DbClient {
  readonly #active = new AsyncLocalStorage<SafeTransaction>();
  readonly #pending = new Set<Promise<unknown>>();
  #closed = false;
  #closePromise?: Promise<void>;
  constructor(
    readonly coordination: MastraPostgresCoordination,
    readonly scope: AsyncLocalStorage<MemoryScope>,
    readonly logger: MastraSanitizedLogger,
    readonly domain: 'memory' | 'observability',
  ) {}
  get $pool(): Pool {
    return this.coordination.pool;
  }
  async connect(): Promise<PoolClient> {
    // The pinned domains use tx/query. Exposing an unguarded client would allow
    // a future upstream domain change to escape the persistence fence.
    throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_SCOPE_REQUIRED');
  }
  async #track<T>(operation: Promise<T>): Promise<T> {
    this.#pending.add(operation);
    try {
      return await operation;
    } finally {
      this.#pending.delete(operation);
    }
  }
  async #unfenced<T>(operation: (tx: SafeTransaction) => Promise<T>): Promise<T> {
    const client = await this.$pool.connect();
    const tx = new SafeTransaction(client, this.logger);
    let destroyClient = false;
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout = '10000ms'");
      await client.query("SET LOCAL lock_timeout = '5000ms'");
      await client.query("SET LOCAL idle_in_transaction_session_timeout = '10000ms'");
      const result = await this.#active.run(tx, () => operation(tx));
      tx.close();
      await client.query('COMMIT');
      return result;
    } catch {
      try {
        await client.query('ROLLBACK');
      } catch {
        /* no raw driver logging */
        destroyClient = true;
      }
      this.logger.error('database-operation-failed');
      throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_UNAVAILABLE');
    } finally {
      tx.close();
      client.release(destroyClient);
    }
  }
  /** Factory-only initialization; caller never receives the client instance. */
  async initialize<T>(operation: (client: PoolClient) => Promise<T>): Promise<T> {
    return this.#unfenced((tx) => operation(tx.client));
  }
  async #execute<T>(operation: (tx: SafeTransaction) => Promise<T>): Promise<T> {
    if (this.#closed) throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_CLOSED');
    const active = this.#active.getStore();
    if (active) return operation(active);
    // Traces are safe operational metadata, a distinct retention domain. They
    // never carry conversation messages or recreate memory after deletion.
    if (this.domain === 'observability') return this.#track(this.#unfenced(operation));
    const scope = this.scope.getStore();
    if (scope?.readOnly) return this.#track(this.#unfenced(operation));
    if (!scope) throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_SCOPE_REQUIRED');
    return this.#track(
      this.coordination
        .withFence(scope.lease!, async (client) => {
          // SET LOCAL-equivalent settings are transaction-scoped and cleared by
          // COMMIT/ROLLBACK, including under transaction pooling.
          if (scope.resourceLease)
            await this.coordination.assertInTransaction(client, scope.resourceLease);
          await client.query(
            "SELECT set_config('vict_mastra.thread_id', $1, true), set_config('vict_mastra.resource_id', $2, true), set_config('vict_mastra.native_write', $3, true), set_config('vict_mastra.authority_only', $4, true), set_config('vict_mastra.context_authority', $5, true)",
            [
              scope.threadId,
              scope.resourceId,
              scope.resourceLease ? 'yes' : 'no',
              scope.authorityOnly ? 'yes' : 'no',
              scope.contextAuthorityRevision ?? '',
            ],
          );
          const tx = new SafeTransaction(client, this.logger);
          try {
            const result = await this.#active.run(tx, () => operation(tx));
            if (scope.resourceLease)
              await this.coordination.assertInTransaction(client, scope.resourceLease);
            return result;
          } finally {
            tx.close();
          }
        })
        .catch((error) => {
          if (error instanceof VictMastraPostgresError) throw error;
          this.logger.error('fenced-database-operation-failed');
          throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_UNAVAILABLE');
        }),
    );
  }
  async query(query: string, values?: QueryValues): Promise<QueryResult> {
    return this.#execute((tx) => tx.query(query, values));
  }
  async none(query: string, values?: QueryValues): Promise<null> {
    return this.#execute((tx) => tx.none(query, values));
  }
  async any<T = unknown>(query: string, values?: QueryValues): Promise<T[]> {
    return this.#execute((tx) => tx.any<T>(query, values));
  }
  async manyOrNone<T = unknown>(query: string, values?: QueryValues): Promise<T[]> {
    return this.any<T>(query, values);
  }
  async one<T = unknown>(query: string, values?: QueryValues): Promise<T> {
    return this.#execute((tx) => tx.one<T>(query, values));
  }
  async oneOrNone<T = unknown>(query: string, values?: QueryValues): Promise<T | null> {
    return this.#execute((tx) => tx.oneOrNone<T>(query, values));
  }
  async many<T = unknown>(query: string, values?: QueryValues): Promise<T[]> {
    return this.#execute((tx) => tx.many<T>(query, values));
  }
  async tx<T>(operation: (tx: TxClient) => Promise<T>): Promise<T> {
    return this.#execute(operation);
  }
  close(): Promise<void> {
    if (this.#closePromise) return this.#closePromise;
    this.#closed = true;
    this.#closePromise = (async () => {
      const settled = await Promise.allSettled([...this.#pending]);
      if (settled.some((result) => result.status === 'rejected'))
        throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_UNAVAILABLE');
    })();
    return this.#closePromise;
  }
}

export class HostedMastraThreadCoordinator implements MastraThreadCoordination {
  readonly #active = new Set<HostedLease>();
  readonly #pendingLifecycle = new Set<Promise<unknown>>();
  readonly #releases = new WeakMap<HostedLease, Promise<void>>();
  #releaseFailed = false;
  #closed = false;
  #closePromise?: Promise<void>;
  constructor(
    readonly coordination: MastraPostgresCoordination,
    readonly schemaName: string,
    readonly leaseMs: number,
    readonly scope: AsyncLocalStorage<MemoryScope>,
  ) {
    if (
      !/^[a-z][a-z0-9_]{0,47}$/.test(schemaName) ||
      !Number.isInteger(leaseMs) ||
      leaseMs < 100 ||
      leaseMs > 300_000
    )
      throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_CONFIG_INVALID');
  }
  #scopeId(threadId: string): string {
    return `mastra:${createHash('sha256')
      .update(JSON.stringify([this.schemaName, threadId]))
      .digest('hex')}`;
  }
  #assertOpen(): void {
    if (this.#closed) throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_CLOSED');
  }
  #lifecycle<T>(operation: () => Promise<T>): Promise<T> {
    if (this.#closed)
      return Promise.reject(new VictMastraPostgresError('VICT_MASTRA_POSTGRES_CLOSED'));
    // Register before yielding to another task. Close drains the actor lookup,
    // lease acquisition, post-acquisition admission check and any raced release.
    const pending = operation();
    this.#pendingLifecycle.add(pending);
    void pending.then(
      () => {
        this.#pendingLifecycle.delete(pending);
      },
      () => {
        this.#pendingLifecycle.delete(pending);
      },
    );
    return pending;
  }
  #release(lease: HostedLease): Promise<void> {
    const existing = this.#releases.get(lease);
    if (existing) return existing;
    const release = this.coordination.release(lease);
    this.#releases.set(lease, release);
    void release.then(
      () => {
        this.#active.delete(lease);
      },
      () => {
        this.#releaseFailed = true;
        this.#active.delete(lease);
      },
    );
    return release;
  }
  async #assertActor(threadId: string, resourceId: string): Promise<void> {
    if (this.#closed) throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_CLOSED');
    if (
      typeof threadId !== 'string' ||
      !threadId ||
      threadId.length > 1024 ||
      typeof resourceId !== 'string' ||
      !resourceId ||
      resourceId.length > 1024
    )
      throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_CONFIG_INVALID');
    try {
      const found = await this.coordination.pool.query(
        `SELECT "resourceId" FROM "${this.schemaName}".mastra_threads WHERE id=$1`,
        [threadId],
      );
      if (found.rows[0] && found.rows[0].resourceId !== resourceId)
        throw new VictMastraPostgresError('VICT_AGENT_THREAD_ACTOR_MISMATCH');
    } catch (error) {
      if (error instanceof VictMastraPostgresError) throw error;
      throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_UNAVAILABLE');
    }
  }
  beginTurn(threadId: string, resourceId: string): Promise<MastraThreadTurnHandle> {
    return this.#lifecycle(async () => {
      await this.#assertActor(threadId, resourceId);
      this.#assertOpen();
      const claim = await this.coordination.acquire({
        scopeId: this.#scopeId(threadId),
        actorId: resourceId,
        ownerId: randomUUID(),
        leaseMs: this.leaseMs,
      });
      if (claim.status !== 'acquired') {
        this.#assertOpen();
        throw new VictMastraPostgresError(
          claim.status === 'deleted' ? 'VICT_AGENT_THREAD_FENCED' : 'VICT_AGENT_THREAD_BUSY',
        );
      }
      const lease = claim.lease;
      this.#active.add(lease);
      if (this.#closed) {
        await this.#release(lease);
        this.#assertOpen();
      }
      let released = false;
      return {
        run: async <T>(operation: () => Promise<T>): Promise<T> => {
          if (released || this.#closed)
            throw new VictMastraPostgresError('VICT_AGENT_THREAD_FENCED');
          return this.coordination.runWithLease(lease, () =>
            this.scope.run({ lease, threadId, resourceId }, operation),
          );
        },
        release: () => {
          released = true;
          return this.#release(lease);
        },
      };
    });
  }
  withDeletion<T>(threadId: string, resourceId: string, operation: () => Promise<T>): Promise<T> {
    return this.#lifecycle(async () => {
      await this.#assertActor(threadId, resourceId);
      this.#assertOpen();
      const lease = await this.coordination.tombstone({
        scopeId: this.#scopeId(threadId),
        actorId: resourceId,
        ownerId: randomUUID(),
        leaseMs: this.leaseMs,
      });
      this.#active.add(lease);
      try {
        // The claim can finish after close starts. Its sticky deletion intent
        // is retained, but the callback is never admitted and ownership is freed.
        this.#assertOpen();
        return await this.coordination.runWithLease(lease, () =>
          this.scope.run({ lease, threadId, resourceId }, operation),
        );
      } finally {
        await this.#release(lease);
      }
    });
  }
  async fence(threadId: string, resourceId?: string): Promise<void> {
    if (!resourceId) throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_SCOPE_REQUIRED');
    await this.withDeletion(threadId, resourceId, async () => undefined);
  }
  close(): Promise<void> {
    if (this.#closePromise) return this.#closePromise;
    this.#closed = true;
    this.#closePromise = (async () => {
      // Existing ownership is invalidated immediately. Pending acquisitions
      // remain tracked until their closed-admission check has released any
      // raced claim; pending deletion callbacks finish their cleanup as well.
      await Promise.allSettled([
        ...this.#pendingLifecycle,
        ...[...this.#active].map((lease) => this.#release(lease)),
      ]);
      this.#active.clear();
      if (this.#releaseFailed)
        throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_UNAVAILABLE');
    })();
    return this.#closePromise;
  }
}

export interface PostgresMastraStoreOptions {
  /** Owns verified TLS, trusted credentials, bounded pool, and transactional leases. */
  readonly coordination: MastraPostgresCoordination;
  /** Dedicated schema; never public, application domain, or operational tables. */
  readonly schemaName: string;
  /** Apply only in an explicit migration command; bounded requests use verify. */
  readonly migration: 'apply' | 'verify';
  readonly leaseMs?: number;
  readonly logger?: MastraSanitizedLogger;
  /** Explicit separate profile/schema. Existing history schemas are never silently upgraded. */
  readonly memoryProfile?:
    'history' | 'native-thread' | 'native-thread-context' | 'native-thread-recoverable';
}

const SCHEMA_VERSION = 'vict.mastra-postgres@1';

/** Actual pinned PostgreSQL domains under Mastra's common storage base. */
export class HostedPostgresMastraStore extends MastraCompositeStore {
  readonly coordinator: HostedMastraThreadCoordinator;
  readonly safeLogger: MastraSanitizedLogger;
  readonly schemaName: string;
  readonly memoryProfile:
    'history' | 'native-thread' | 'native-thread-context' | 'native-thread-recoverable';
  readonly #scope: AsyncLocalStorage<MemoryScope>;
  readonly #memoryDb: FencedMastraDbClient;
  readonly #observabilityDb: FencedMastraDbClient;
  #ready = false;
  #closed = false;
  #closePromise?: Promise<void>;
  private constructor(options: PostgresMastraStoreOptions) {
    super({
      id: `vict-pg-${options.schemaName}`,
      name: 'VICTPostgresMastraStore',
      disableInit: true,
    });
    this.schemaName = options.schemaName;
    this.memoryProfile = options.memoryProfile ?? 'history';
    this.safeLogger = options.logger ?? new MastraSanitizedLogger();
    const scope = new AsyncLocalStorage<MemoryScope>();
    this.#scope = scope;
    this.coordinator = new HostedMastraThreadCoordinator(
      options.coordination,
      options.schemaName,
      options.leaseMs ?? 60_000,
      scope,
    );
    this.#memoryDb = new FencedMastraDbClient(
      options.coordination,
      scope,
      this.safeLogger,
      'memory',
    );
    this.#observabilityDb = new FencedMastraDbClient(
      options.coordination,
      scope,
      this.safeLogger,
      'observability',
    );
    const memory = new MemoryPG({
      client: this.#memoryDb,
      schemaName: options.schemaName,
      skipDefaultIndexes: true,
    });
    const observability = new ObservabilityPG({
      client: this.#observabilityDb,
      schemaName: options.schemaName,
      skipDefaultIndexes: true,
    });
    memory.__setLogger(this.safeLogger);
    observability.__setLogger(this.safeLogger);
    this.stores = { memory, observability };
    this.__setLogger(this.safeLogger);
  }
  static async create(options: PostgresMastraStoreOptions): Promise<HostedPostgresMastraStore> {
    if (
      !options ||
      !options.coordination ||
      !/^[a-z][a-z0-9_]{0,47}$/.test(options.schemaName) ||
      options.schemaName === options.coordination.schemaName ||
      ['public', 'information_schema'].includes(options.schemaName) ||
      options.schemaName.startsWith('pg_') ||
      !['apply', 'verify'].includes(options.migration) ||
      !['history', 'native-thread', 'native-thread-context', 'native-thread-recoverable'].includes(
        options.memoryProfile ?? 'history',
      ) ||
      !Number.isInteger(options.leaseMs ?? 60_000) ||
      (options.leaseMs ?? 60_000) < 100 ||
      (options.leaseMs ?? 60_000) > 300_000
    )
      throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_CONFIG_INVALID');
    const store = new HostedPostgresMastraStore(options);
    try {
      await store.#verifyExistingBinding();
      if (options.migration === 'apply') await store.#migrate();
      await store.#verifyExistingBinding();
      await store.#verify();
      store.#ready = true;
      return store;
    } catch (error) {
      store.safeLogger.error('postgres-composition-failed');
      await store.close().catch(() => undefined);
      if (error instanceof VictMastraPostgresError) throw error;
      throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_UNAVAILABLE');
    }
  }
  override async init(): Promise<void> {
    if (!this.#ready) throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_SCHEMA_MISMATCH');
    if (this.#closed) throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_CLOSED');
  }
  async #migrate(): Promise<void> {
    const schema = `"${this.schemaName}"`;
    await this.#memoryDb.initialize(async (client) => {
      await client.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
      await this.stores!.memory!.init();
      await client.query(
        `CREATE INDEX IF NOT EXISTS vict_thread_resource_created ON ${schema}.mastra_threads ("resourceId", "createdAt", id)`,
      );
      await client.query(
        `CREATE INDEX IF NOT EXISTS vict_message_thread_created ON ${schema}.mastra_messages (thread_id, "createdAt", id)`,
      );
      // Database triggers enforce actual row ownership for every mutator,
      // including future upstream mutation methods. No SQL regex decides it.
      await client.query(`CREATE OR REPLACE FUNCTION ${schema}.vict_memory_scope_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $body$
      DECLARE row_data jsonb; thread_scope text; resource_scope text; generated_authority text;
      BEGIN
        IF current_setting('vict_mastra.authority_only', true) = 'yes' THEN RAISE EXCEPTION 'VICT_MASTRA_AUTHORITY_ONLY'; END IF;
        row_data := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
        thread_scope := current_setting('vict_mastra.thread_id', true);
        resource_scope := current_setting('vict_mastra.resource_id', true);
        IF thread_scope IS NULL OR thread_scope = '' OR resource_scope IS NULL OR resource_scope = '' THEN RAISE EXCEPTION 'VICT_MASTRA_SCOPE_REQUIRED'; END IF;
        IF TG_TABLE_NAME = 'mastra_threads' AND (row_data->>'id' IS DISTINCT FROM thread_scope OR row_data->>'resourceId' IS DISTINCT FROM resource_scope) THEN RAISE EXCEPTION 'VICT_MASTRA_SCOPE_MISMATCH'; END IF;
        IF TG_TABLE_NAME = 'mastra_messages' AND (row_data->>'thread_id' IS DISTINCT FROM thread_scope OR (row_data->>'resourceId' IS NOT NULL AND row_data->>'resourceId' IS DISTINCT FROM resource_scope)) THEN RAISE EXCEPTION 'VICT_MASTRA_SCOPE_MISMATCH'; END IF;
        IF TG_TABLE_NAME = 'mastra_resources' AND row_data->>'id' IS DISTINCT FROM resource_scope THEN RAISE EXCEPTION 'VICT_MASTRA_SCOPE_MISMATCH'; END IF;
        IF TG_TABLE_NAME = 'mastra_observational_memory' THEN
          ${this.memoryProfile !== 'history' ? `IF current_setting('vict_mastra.native_write', true) IS DISTINCT FROM 'yes' OR row_data->>'resourceId' IS DISTINCT FROM resource_scope OR (row_data->>'threadId' IS DISTINCT FROM thread_scope AND NOT (TG_OP='DELETE' AND current_setting('vict_mastra.resource_purge',true) IS NOT DISTINCT FROM 'yes')) THEN RAISE EXCEPTION 'VICT_MASTRA_SCOPE_MISMATCH'; END IF;` : `RAISE EXCEPTION 'VICT_MASTRA_PROFILE_UNSUPPORTED';`}
        END IF;
        ${this.memoryProfile !== 'history' ? `IF TG_TABLE_NAME = 'mastra_resources' AND current_setting('vict_mastra.native_write', true) IS DISTINCT FROM 'yes' THEN RAISE EXCEPTION 'VICT_MASTRA_NATIVE_WRITE_REQUIRED'; END IF;` : ''}
        IF TG_OP = 'UPDATE' THEN
          IF TG_TABLE_NAME = 'mastra_threads' AND (to_jsonb(OLD)->>'id' IS DISTINCT FROM thread_scope OR to_jsonb(OLD)->>'resourceId' IS DISTINCT FROM resource_scope) THEN RAISE EXCEPTION 'VICT_MASTRA_SCOPE_MISMATCH'; END IF;
          IF TG_TABLE_NAME = 'mastra_messages' AND to_jsonb(OLD)->>'thread_id' IS DISTINCT FROM thread_scope THEN RAISE EXCEPTION 'VICT_MASTRA_SCOPE_MISMATCH'; END IF;
          IF TG_TABLE_NAME = 'mastra_resources' AND to_jsonb(OLD)->>'id' IS DISTINCT FROM resource_scope THEN RAISE EXCEPTION 'VICT_MASTRA_SCOPE_MISMATCH'; END IF;
          IF TG_TABLE_NAME = 'mastra_observational_memory' AND (to_jsonb(OLD)->>'threadId' IS DISTINCT FROM thread_scope OR to_jsonb(OLD)->>'resourceId' IS DISTINCT FROM resource_scope) THEN RAISE EXCEPTION 'VICT_MASTRA_SCOPE_MISMATCH'; END IF;
        END IF;
        ${
          this.memoryProfile === 'native-thread-recoverable'
            ? `
        IF TG_TABLE_NAME='mastra_messages' AND TG_OP='DELETE' THEN
          DELETE FROM ${schema}.vict_memory_message_provenance WHERE resource_id=resource_scope AND message_id=row_data->>'id';
        END IF;
        IF TG_TABLE_NAME='mastra_messages' AND TG_OP IN ('INSERT','UPDATE') AND row_data->>'role' IS DISTINCT FROM 'user' THEN
          generated_authority := NULLIF(current_setting('vict_mastra.context_authority',true),'');
          IF generated_authority IS NULL THEN
            SELECT state->>'revision' INTO generated_authority FROM ${schema}.vict_memory_authorities WHERE resource_id=resource_scope;
            generated_authority := COALESCE(generated_authority,'0');
          END IF;
          INSERT INTO ${schema}.vict_memory_message_provenance(resource_id,message_id,thread_id,authority_revision)
            VALUES(resource_scope,row_data->>'id',thread_scope,generated_authority)
            ON CONFLICT(resource_id,message_id) DO NOTHING;
        END IF;`
            : ''
        }
        IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
      END $body$`);
      for (const table of [
        'mastra_threads',
        'mastra_messages',
        'mastra_resources',
        'mastra_observational_memory',
      ]) {
        await client.query(
          `DROP TRIGGER IF EXISTS vict_memory_scope_guard ON ${schema}."${table}"`,
        );
        await client.query(
          `CREATE TRIGGER vict_memory_scope_guard BEFORE INSERT OR UPDATE OR DELETE ON ${schema}."${table}" FOR EACH ROW EXECUTE FUNCTION ${schema}.vict_memory_scope_guard()`,
        );
      }
      await client.query(
        `CREATE TABLE IF NOT EXISTS ${schema}.vict_mastra_schema (singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), version text NOT NULL, operational_schema text NOT NULL, operational_namespace text NOT NULL)`,
      );
      await client.query(
        `INSERT INTO ${schema}.vict_mastra_schema(singleton,version,operational_schema,operational_namespace) VALUES (true,$1,$2,$3) ON CONFLICT (singleton) DO NOTHING`,
        [
          this.#schemaVersion,
          this.coordinator.coordination.schemaName,
          this.coordinator.coordination.namespace,
        ],
      );
      if (this.memoryProfile !== 'history') {
        await client.query(`CREATE TABLE IF NOT EXISTS ${schema}.vict_memory_operations (
          resource_id text NOT NULL, operation_id text NOT NULL, thread_id text NOT NULL,
          request_digest text NOT NULL, source_digest text NOT NULL, status text NOT NULL,
          events jsonb NOT NULL DEFAULT '[]', result jsonb, PRIMARY KEY(resource_id,operation_id))`);
      }
      if (['native-thread-context', 'native-thread-recoverable'].includes(this.memoryProfile)) {
        await client.query(`CREATE TABLE IF NOT EXISTS ${schema}.vict_memory_contexts (
          resource_id text NOT NULL, turn_id text NOT NULL, thread_id text NOT NULL,
          digest text NOT NULL, payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY(resource_id,turn_id))`);
      }
      if (this.memoryProfile === 'native-thread-recoverable') {
        await client.query(`CREATE TABLE IF NOT EXISTS ${schema}.vict_memory_message_provenance (
          resource_id text NOT NULL, message_id text NOT NULL, thread_id text NOT NULL,
          authority_revision text NOT NULL, PRIMARY KEY(resource_id,message_id))`);
        await client.query(
          `CREATE INDEX IF NOT EXISTS vict_memory_provenance_thread ON ${schema}.vict_memory_message_provenance(resource_id,thread_id)`,
        );
        await client.query(`CREATE TABLE IF NOT EXISTS ${schema}.vict_memory_authorities (
          resource_id text PRIMARY KEY, state jsonb NOT NULL)`);
        await client.query(`CREATE TABLE IF NOT EXISTS ${schema}.vict_memory_authority_events (
          resource_id text NOT NULL, operation_id text NOT NULL, request_digest text NOT NULL,
          result jsonb NOT NULL, PRIMARY KEY(resource_id,operation_id))`);
        await client.query(`CREATE TABLE IF NOT EXISTS ${schema}.vict_memory_recovery (
          resource_id text NOT NULL, operation_id text NOT NULL, thread_id text NOT NULL,
          request_digest text NOT NULL, source_digest text NOT NULL, authority_revision text NOT NULL,
          configuration_revision text NOT NULL, kind text NOT NULL, status text NOT NULL,
          checkpoint jsonb, result jsonb, events jsonb NOT NULL DEFAULT '[]',
          PRIMARY KEY(resource_id,operation_id))`);
      }
    });
    await this.#observabilityDb.initialize(async (client) => {
      await this.stores!.observability!.init();
      // Upstream recreates the timestamp function during domain initialization.
      // Pin its built-ins after both domains finish, without changing trigger semantics.
      await client.query(
        `ALTER FUNCTION ${schema}.trigger_set_timestamps() SET search_path = pg_catalog`,
      );
      await client.query(
        `CREATE INDEX IF NOT EXISTS vict_span_created ON ${schema}.mastra_ai_spans ("startedAtZ")`,
      );
    });
  }
  async #verifyExistingBinding(): Promise<void> {
    const pool = this.coordinator.coordination.pool;
    const exists = await pool.query('SELECT 1 FROM pg_namespace WHERE nspname=$1', [
      this.schemaName,
    ]);
    if (!exists.rowCount) return;
    const marker = await pool.query(
      `SELECT version, operational_schema, operational_namespace FROM "${this.schemaName}".vict_mastra_schema WHERE singleton=true`,
    );
    const row = marker.rows[0];
    if (
      row?.version !== this.#schemaVersion ||
      row.operational_schema !== this.coordinator.coordination.schemaName ||
      row.operational_namespace !== this.coordinator.coordination.namespace
    )
      throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_SCHEMA_MISMATCH');
  }
  async #verify(): Promise<void> {
    const schema = `"${this.schemaName}"`;
    const version = await this.coordinator.coordination.pool.query(
      `SELECT version FROM ${schema}.vict_mastra_schema WHERE singleton=true`,
    );
    const triggers = await this.coordinator.coordination.pool.query(
      `SELECT count(*)::int AS count FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND t.tgname='vict_memory_scope_guard' AND t.tgenabled='O'`,
      [this.schemaName],
    );
    const observations = await this.coordinator.coordination.pool.query(
      'SELECT to_regclass($1) AS relation',
      [`${schema}.mastra_ai_spans`],
    );
    if (
      version.rows[0]?.version !== this.#schemaVersion ||
      triggers.rows[0]?.count !== 4 ||
      !observations.rows[0]?.relation
    )
      throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_SCHEMA_MISMATCH');
    if (['native-thread-context', 'native-thread-recoverable'].includes(this.memoryProfile)) {
      const contexts = await this.coordinator.coordination.pool.query(
        'SELECT to_regclass($1) AS relation',
        [`${schema}.vict_memory_contexts`],
      );
      if (!contexts.rows[0]?.relation)
        throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_SCHEMA_MISMATCH');
    }
    if (this.memoryProfile === 'native-thread-recoverable') {
      for (const name of [
        'vict_memory_authorities',
        'vict_memory_authority_events',
        'vict_memory_recovery',
        'vict_memory_message_provenance',
      ]) {
        const found = await this.coordinator.coordination.pool.query(
          'SELECT to_regclass($1) AS relation',
          [`${schema}.${name}`],
        );
        if (!found.rows[0]?.relation)
          throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_SCHEMA_MISMATCH');
      }
    }
    if (this.memoryProfile !== 'history') {
      const journal = await this.coordinator.coordination.pool.query(
        'SELECT to_regclass($1) AS relation',
        [`${schema}.vict_memory_operations`],
      );
      if (!journal.rows[0]?.relation)
        throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_SCHEMA_MISMATCH');
    }
  }
  /** Select/record the exact context supplied by the adapter, under its existing turn fence. */
  async nativeContextRecord(command: {
    operation: 'get' | 'save';
    turnId: string;
    digest?: string;
    payload?: unknown;
    authorityRevision?: string;
  }): Promise<Record<string, unknown> | null> {
    const scope = this.#scope.getStore();
    if (
      !scope ||
      !['native-thread-context', 'native-thread-recoverable'].includes(this.memoryProfile) ||
      (command.operation === 'save' && (!scope.lease || scope.readOnly))
    )
      throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_SCOPE_REQUIRED');
    const table = `"${this.schemaName}".vict_memory_contexts`;
    if (command.operation === 'save') {
      await this.#memoryDb.tx(async () => {
        if (this.memoryProfile === 'native-thread-recoverable')
          await this.assertNativeAuthority(command.authorityRevision!);
        await this.#memoryDb.query(
          `INSERT INTO ${table}(resource_id,turn_id,thread_id,digest,payload) VALUES($1,$2,$3,$4,$5::jsonb) ON CONFLICT(resource_id,turn_id) DO NOTHING`,
          [
            scope.resourceId,
            command.turnId,
            scope.threadId,
            command.digest,
            JSON.stringify(command.payload),
          ],
        );
      });
    }
    const row = await this.#memoryDb.oneOrNone<Record<string, unknown>>(
      `SELECT * FROM ${table} WHERE resource_id=$1 AND turn_id=$2 AND thread_id=$3`,
      [scope.resourceId, command.turnId, scope.threadId],
    );
    if (command.operation === 'save' && (!row || row.digest !== command.digest))
      throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_CONFIG_INVALID');
    if (command.operation === 'save' && this.memoryProfile === 'native-thread-recoverable')
      scope.contextAuthorityRevision = command.authorityRevision;
    return row;
  }
  get #schemaVersion(): string {
    return this.memoryProfile === 'native-thread-recoverable'
      ? 'vict.mastra-postgres-native-memory@4'
      : this.memoryProfile === 'native-thread-context'
        ? 'vict.mastra-postgres-native-memory@2'
        : this.memoryProfile === 'native-thread'
          ? 'vict.mastra-postgres-native-memory@1'
          : SCHEMA_VERSION;
  }
  /** Recoverable profile only: SQL publication is short and contains no provider calls. */
  async nativeAtomic<T>(authorityRevision: string, work: () => Promise<T>): Promise<T> {
    const scope = this.#scope.getStore();
    if (this.memoryProfile !== 'native-thread-recoverable' || !scope?.resourceLease)
      throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_SCOPE_REQUIRED');
    return this.#memoryDb.tx(async () => {
      await this.assertNativeAuthority(authorityRevision);
      return work();
    });
  }
  async nativeAuthority(): Promise<NativeMemoryAuthority> {
    const scope = this.#scope.getStore();
    if (this.memoryProfile !== 'native-thread-recoverable' || !scope)
      throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_SCOPE_REQUIRED');
    const row = await this.#memoryDb.oneOrNone<{ state: NativeMemoryAuthority }>(
      `SELECT state FROM "${this.schemaName}".vict_memory_authorities WHERE resource_id=$1`,
      [scope.resourceId],
    );
    return (
      row?.state ?? {
        revision: '0',
        excludedMessageIds: [],
        correctedWorkingMemory: null,
        workingMemoryRevision: null,
        threadRevisions: {},
      }
    );
  }
  /** Derived output from an older authority stays in the transcript but is never a memory source. */
  async nativeSourcePolicy(): Promise<NativeMemorySourceAuthority> {
    const state = await this.nativeAuthority();
    const scope = this.#scope.getStore()!;
    const rows = await this.#memoryDb.any<{ message_id: string }>(
      `SELECT message_id FROM "${this.schemaName}".vict_memory_message_provenance
        WHERE resource_id=$1 AND authority_revision<>$2 ORDER BY message_id`,
      [scope.resourceId, state.revision],
    );
    if ((await this.nativeAuthority()).revision !== state.revision)
      throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_AUTHORITY_CHANGED');
    return { ...state, quarantinedMessageIds: rows.map((row) => row.message_id) };
  }
  async assertNativeAuthority(revision: string): Promise<NativeMemoryAuthority> {
    const scope = this.#scope.getStore();
    if (!scope || scope.readOnly || this.memoryProfile !== 'native-thread-recoverable')
      throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_SCOPE_REQUIRED');
    const state = {
      revision: '0',
      excludedMessageIds: [],
      correctedWorkingMemory: null,
      workingMemoryRevision: null,
      threadRevisions: {},
    };
    const table = `"${this.schemaName}".vict_memory_authorities`;
    await this.#memoryDb.query(
      `INSERT INTO ${table}(resource_id,state) VALUES($1,$2::jsonb) ON CONFLICT DO NOTHING`,
      [scope.resourceId, JSON.stringify(state)],
    );
    const row = await this.#memoryDb.one<{ state: NativeMemoryAuthority }>(
      `SELECT state FROM ${table} WHERE resource_id=$1 FOR UPDATE`,
      [scope.resourceId],
    );
    if (row.state.revision !== revision)
      throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_AUTHORITY_CHANGED');
    return row.state;
  }
  /** A distinct brief authority fence can revoke a provider attempt that holds a native work lease. */
  async withNativeAuthority<T>(
    threadId: string,
    resourceId: string,
    work: () => Promise<T>,
  ): Promise<T> {
    if (this.memoryProfile !== 'native-thread-recoverable')
      throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_CONFIG_INVALID');
    const claim = await this.coordinator.coordination.acquire({
      scopeId: `mastra-authority:${this.schemaName}:${createHash('sha256').update(resourceId).digest('hex')}`,
      actorId: resourceId,
      ownerId: randomUUID(),
      leaseMs: this.coordinator.leaseMs,
    });
    if (claim.status !== 'acquired') throw new VictMastraPostgresError('VICT_AGENT_THREAD_BUSY');
    try {
      return await this.#scope.run(
        { threadId, resourceId, lease: claim.lease, authorityOnly: true },
        work,
      );
    } finally {
      await this.coordinator.coordination.release(claim.lease);
    }
  }
  async reviseNativeAuthority(command: {
    operationId: string;
    requestDigest: string;
    expectedRevision: string;
    revision: string;
    excludedMessageIds: readonly string[];
    correctedWorkingMemory: string | null;
  }): Promise<NativeMemoryAuthority> {
    const scope = this.#scope.getStore();
    if (!scope?.authorityOnly)
      throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_SCOPE_REQUIRED');
    return this.#memoryDb.tx(async () => {
      const events = `"${this.schemaName}".vict_memory_authority_events`;
      const existing = await this.#memoryDb.oneOrNone<{
        request_digest: string;
        result: NativeMemoryAuthority;
      }>(`SELECT request_digest,result FROM ${events} WHERE resource_id=$1 AND operation_id=$2`, [
        scope.resourceId,
        command.operationId,
      ]);
      if (existing) {
        if (existing.result.revision !== (await this.nativeAuthority()).revision)
          throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_AUTHORITY_CHANGED');
        if (existing.request_digest !== command.requestDigest)
          throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_CONFIG_INVALID');
        return existing.result;
      }
      if (
        command.revision === '0' ||
        (await this.#memoryDb.oneOrNone(
          `SELECT operation_id FROM ${events} WHERE resource_id=$1 AND result->>'revision'=$2 LIMIT 1`,
          [scope.resourceId, command.revision],
        ))
      )
        throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_CONFIG_INVALID');
      await this.assertNativeAuthority(command.expectedRevision);
      const state: NativeMemoryAuthority = {
        revision: command.revision,
        excludedMessageIds: [...command.excludedMessageIds],
        correctedWorkingMemory: command.correctedWorkingMemory,
        workingMemoryRevision: null,
        threadRevisions: {},
      };
      await this.#memoryDb.query(
        `UPDATE "${this.schemaName}".vict_memory_authorities SET state=$2::jsonb WHERE resource_id=$1`,
        [scope.resourceId, JSON.stringify(state)],
      );
      await this.#memoryDb.query(
        `INSERT INTO ${events}(resource_id,operation_id,request_digest,result) VALUES($1,$2,$3,$4::jsonb)`,
        [scope.resourceId, command.operationId, command.requestDigest, JSON.stringify(state)],
      );
      return state;
    });
  }
  async markNativePublication(authorityRevision: string): Promise<void> {
    const scope = this.#scope.getStore();
    if (!scope?.resourceLease)
      throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_SCOPE_REQUIRED');
    const state = await this.assertNativeAuthority(authorityRevision);
    await this.#memoryDb.query(
      `UPDATE "${this.schemaName}".vict_memory_authorities SET state=$2::jsonb WHERE resource_id=$1`,
      [
        scope.resourceId,
        JSON.stringify({
          ...state,
          workingMemoryRevision: authorityRevision,
          threadRevisions: { ...state.threadRevisions, [scope.threadId]: authorityRevision },
        }),
      ],
    );
  }
  async purgeNativeInvalidated(
    authorityRevision: string,
  ): Promise<{ observations: number; contexts: number; operations: number }> {
    const scope = this.#scope.getStore();
    if (!scope?.resourceLease)
      throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_SCOPE_REQUIRED');
    return this.nativeAtomic(authorityRevision, async () => {
      const state = await this.assertNativeAuthority(authorityRevision),
        schema = `"${this.schemaName}"`;
      await this.#memoryDb.query("SELECT set_config('vict_mastra.resource_purge','yes',true)");
      const observations = await this.#memoryDb.query(
        `DELETE FROM ${schema}.mastra_observational_memory
        WHERE "resourceId"=$1 AND COALESCE($2::jsonb->>"threadId",'')<>$3`,
        [scope.resourceId, JSON.stringify(state.threadRevisions), authorityRevision],
      );
      await this.#memoryDb.query("SELECT set_config('vict_mastra.resource_purge','no',true)");
      const contexts = await this.#memoryDb.query(
        `UPDATE ${schema}.vict_memory_contexts SET payload=$3::jsonb
        WHERE resource_id=$1 AND COALESCE(payload->>'authorityRevision','')<>$2 AND payload->>'stage'<>'invalidated-by-authority-revision'`,
        [
          scope.resourceId,
          authorityRevision,
          JSON.stringify({
            schema: 'vict.mastra-selected-context@1',
            scope: 'memory-additions',
            stage: 'invalidated-by-authority-revision',
          }),
        ],
      );
      const operations = await this.#memoryDb.query(
        `UPDATE ${schema}.vict_memory_recovery SET checkpoint=NULL,result=NULL,status='superseded'
        WHERE resource_id=$1 AND authority_revision<>$2 AND (checkpoint IS NOT NULL OR result IS NOT NULL)`,
        [scope.resourceId, authorityRevision],
      );
      await this.#memoryDb.query(
        `UPDATE ${schema}.vict_memory_authority_events
        SET result=jsonb_set(result,'{correctedWorkingMemory}','null'::jsonb)
        WHERE resource_id=$1 AND result->>'revision'<>$2`,
        [scope.resourceId, authorityRevision],
      );
      const domain = (await this.getStore('memory'))!,
        resource = await domain.getResourceById({ resourceId: scope.resourceId });
      if (resource && state.workingMemoryRevision !== authorityRevision)
        await domain.updateResource({
          resourceId: scope.resourceId,
          workingMemory: state.correctedWorkingMemory as never,
        });
      await this.#memoryDb.query(
        `UPDATE ${schema}.vict_memory_authorities SET state=$2::jsonb WHERE resource_id=$1`,
        [scope.resourceId, JSON.stringify({ ...state, workingMemoryRevision: authorityRevision })],
      );
      return {
        observations: observations.rowCount ?? 0,
        contexts: contexts.rowCount ?? 0,
        operations: operations.rowCount ?? 0,
      };
    });
  }
  async nativeRecoveryRecord(command: {
    operation: 'get' | 'claim' | 'update';
    operationId: string;
    requestDigest?: string;
    sourceDigest?: string;
    authorityRevision?: string;
    configurationRevision?: string;
    kind?: string;
    status?: string;
    checkpoint?: unknown;
    result?: unknown;
    event?: unknown;
  }): Promise<Record<string, unknown> | null> {
    const scope = this.#scope.getStore();
    if (
      !scope ||
      this.memoryProfile !== 'native-thread-recoverable' ||
      (command.operation !== 'get' && !scope.resourceLease)
    )
      throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_SCOPE_REQUIRED');
    const table = `"${this.schemaName}".vict_memory_recovery`;
    if (command.operation === 'claim')
      await this.#memoryDb.query(
        `INSERT INTO ${table}(resource_id,operation_id,thread_id,request_digest,source_digest,authority_revision,configuration_revision,kind,status)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'running')`,
        [
          scope.resourceId,
          command.operationId,
          scope.threadId,
          command.requestDigest,
          command.sourceDigest,
          command.authorityRevision,
          command.configurationRevision,
          command.kind,
        ],
      );
    if (command.operation === 'update')
      await this.#memoryDb.query(
        `UPDATE ${table} SET status=COALESCE($4::text,status),checkpoint=COALESCE($5::jsonb,checkpoint),result=COALESCE($6::jsonb,result),events=events || $7::jsonb
       WHERE resource_id=$1 AND operation_id=$2 AND thread_id=$3 AND status<>'completed'
       AND NOT (status='prepared' AND $4::text IS NOT NULL AND $4::text IN ('running','retryable'))`,
        [
          scope.resourceId,
          command.operationId,
          scope.threadId,
          command.status ?? null,
          command.checkpoint === undefined ? null : JSON.stringify(command.checkpoint),
          command.result === undefined ? null : JSON.stringify(command.result),
          JSON.stringify(command.event ? [command.event] : []),
        ],
      );
    return this.#memoryDb.oneOrNone<Record<string, unknown>>(
      `SELECT * FROM ${table} WHERE resource_id=$1 AND operation_id=$2`,
      [scope.resourceId, command.operationId],
    );
  }
  /** Native memory work holds a resource generation in addition to the thread generation. */
  async withNativeMemory<T>(
    threadId: string,
    resourceId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    if (this.memoryProfile === 'history' || this.#closed)
      throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_CONFIG_INVALID');
    const claim = await this.coordinator.coordination.acquire({
      scopeId: `mastra-resource:${this.schemaName}:${createHash('sha256').update(resourceId).digest('hex')}`,
      actorId: resourceId,
      ownerId: randomUUID(),
      leaseMs: this.coordinator.leaseMs,
    });
    if (claim.status !== 'acquired') throw new VictMastraPostgresError('VICT_AGENT_THREAD_BUSY');
    let handle: MastraThreadTurnHandle | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let renewal: Promise<void> | undefined;
    let renewalFailed = false;
    try {
      handle = await this.coordinator.beginTurn(threadId, resourceId);
      return await handle.run(async () => {
        const scope = this.#scope.getStore()!;
        const renew = () => {
          if (stopped) return;
          renewal = Promise.all([
            this.coordinator.coordination.renew(claim.lease, this.coordinator.leaseMs),
            this.coordinator.coordination.renew(scope.lease!, this.coordinator.leaseMs),
          ])
            .then(() => undefined)
            .catch(() => {
              renewalFailed = true;
            });
          void renewal.then(() => {
            if (!stopped && !renewalFailed)
              timer = setTimeout(renew, Math.max(25, Math.floor(this.coordinator.leaseMs / 3)));
          });
        };
        timer = setTimeout(renew, Math.max(25, Math.floor(this.coordinator.leaseMs / 3)));
        const result = await this.#scope.run({ ...scope, resourceLease: claim.lease }, operation);
        if (renewalFailed) throw new VictMastraPostgresError('VICT_AGENT_THREAD_FENCED');
        return result;
      });
    } finally {
      stopped = true;
      if (timer) clearTimeout(timer);
      await renewal;
      try {
        await handle?.release();
      } finally {
        await this.coordinator.coordination.release(claim.lease);
      }
    }
  }
  /** Actor-authorized SQL snapshot. No write scope is installed, so all native table mutations fail their guard. */
  async readNativeMemory<T>(
    threadId: string,
    resourceId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    if (this.memoryProfile === 'history' || this.#closed)
      throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_CONFIG_INVALID');
    let found: QueryResult;
    try {
      found = await this.coordinator.coordination.pool.query(
        `SELECT "resourceId" FROM "${this.schemaName}".mastra_threads WHERE id=$1`,
        [threadId],
      );
    } catch {
      throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_UNAVAILABLE');
    }
    if (!found.rows[0] || found.rows[0].resourceId !== resourceId)
      throw new VictMastraPostgresError('VICT_AGENT_THREAD_ACTOR_MISMATCH');
    return this.#scope.run({ threadId, resourceId, readOnly: true }, operation);
  }
  /** Internal execution journal. Values are actor-scoped; payload reads belong behind owner auth. */
  async nativeMemoryJournal(command: {
    operation: 'get' | 'claim' | 'event' | 'complete' | 'uncertain';
    operationId: string;
    requestDigest?: string;
    sourceDigest?: string;
    event?: unknown;
    result?: unknown;
  }): Promise<Record<string, unknown> | null> {
    const scope = this.#scope.getStore();
    if (
      !scope ||
      this.memoryProfile === 'history' ||
      (command.operation !== 'get' && !scope.resourceLease)
    )
      throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_SCOPE_REQUIRED');
    const table = `"${this.schemaName}".vict_memory_operations`;
    if (command.operation === 'claim') {
      await this.#memoryDb.query(
        `INSERT INTO ${table}(resource_id,operation_id,thread_id,request_digest,source_digest,status) VALUES($1,$2,$3,$4,$5,'running')`,
        [
          scope.resourceId,
          command.operationId,
          scope.threadId,
          command.requestDigest,
          command.sourceDigest,
        ],
      );
    } else if (command.operation === 'event') {
      await this.#memoryDb.query(
        `UPDATE ${table} SET events=events || $4::jsonb WHERE resource_id=$1 AND operation_id=$2 AND thread_id=$3`,
        [scope.resourceId, command.operationId, scope.threadId, JSON.stringify([command.event])],
      );
    } else if (command.operation === 'complete') {
      await this.#memoryDb.query(
        `UPDATE ${table} SET status='completed',result=$4::jsonb WHERE resource_id=$1 AND operation_id=$2 AND thread_id=$3 AND status='running'`,
        [scope.resourceId, command.operationId, scope.threadId, JSON.stringify(command.result)],
      );
    } else if (command.operation === 'uncertain') {
      await this.#memoryDb.query(
        `UPDATE ${table} SET status='outcome_unknown' WHERE resource_id=$1 AND operation_id=$2 AND thread_id=$3 AND status='running'`,
        [scope.resourceId, command.operationId, scope.threadId],
      );
    }
    return this.#memoryDb.oneOrNone<Record<string, unknown>>(
      `SELECT * FROM ${table} WHERE resource_id=$1 AND operation_id=$2`,
      [scope.resourceId, command.operationId],
    );
  }
  /** Resource serialization plus sticky thread tombstone for complete native thread deletion. */
  async deleteNativeThread(
    threadId: string,
    resourceId: string,
  ): Promise<{ readonly deleted: boolean }> {
    if (this.memoryProfile === 'history')
      throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_CONFIG_INVALID');
    const claim = await this.coordinator.coordination.acquire({
      scopeId: `mastra-resource:${this.schemaName}:${createHash('sha256').update(resourceId).digest('hex')}`,
      actorId: resourceId,
      ownerId: randomUUID(),
      leaseMs: this.coordinator.leaseMs,
    });
    if (claim.status !== 'acquired') throw new VictMastraPostgresError('VICT_AGENT_THREAD_BUSY');
    try {
      return await this.coordinator.withDeletion(threadId, resourceId, async () => {
        const scope = this.#scope.getStore()!;
        return this.#scope.run({ ...scope, resourceLease: claim.lease }, () =>
          this.deleteScopedThread(threadId, resourceId),
        );
      });
    } finally {
      await this.coordinator.coordination.release(claim.lease);
    }
  }
  /** Called inside withDeletion; one atomic transaction removes the whole thread. */
  async deleteScopedThread(
    threadId: string,
    resourceId: string,
  ): Promise<{ readonly deleted: boolean }> {
    const schema = `"${this.schemaName}"`;
    return this.#memoryDb.tx(async (tx) => {
      if (this.memoryProfile !== 'history') {
        await tx.query(
          `DELETE FROM ${schema}.mastra_observational_memory WHERE "threadId"=$1 AND "resourceId"=$2`,
          [threadId, resourceId],
        );
        await tx.query(
          `DELETE FROM ${schema}.vict_memory_operations WHERE thread_id=$1 AND resource_id=$2`,
          [threadId, resourceId],
        );
        if (this.memoryProfile === 'native-thread-recoverable')
          await tx.query(
            `DELETE FROM ${schema}.vict_memory_recovery WHERE thread_id=$1 AND resource_id=$2`,
            [threadId, resourceId],
          );
      }
      if (['native-thread-context', 'native-thread-recoverable'].includes(this.memoryProfile))
        await tx.query(
          `DELETE FROM ${schema}.vict_memory_contexts WHERE thread_id=$1 AND resource_id=$2`,
          [threadId, resourceId],
        );
      if (this.memoryProfile === 'native-thread-recoverable')
        await tx.query(
          `DELETE FROM ${schema}.vict_memory_message_provenance WHERE thread_id=$1 AND resource_id=$2`,
          [threadId, resourceId],
        );
      const messages = await tx.query(`DELETE FROM ${schema}.mastra_messages WHERE thread_id=$1`, [
        threadId,
      ]);
      const threads = await tx.query(
        `DELETE FROM ${schema}.mastra_threads WHERE id=$1 AND "resourceId"=$2`,
        [threadId, resourceId],
      );
      return { deleted: (messages.rowCount ?? 0) + (threads.rowCount ?? 0) > 0 };
    });
  }
  /** Scope retention to one authenticated actor; caller drives bounded catch-up. */
  async pruneActor(options: {
    readonly actorId: string;
    readonly messagesBefore?: Date;
    readonly threadsBefore?: Date;
    readonly limit?: number;
  }): Promise<{
    readonly threads: number;
    readonly messages: number;
    readonly skippedBusy: number;
  }> {
    // Native source pruning requires derived-memory invalidation. Fail closed
    // until that separate retention contract is supplied; never retain stale OM silently.
    if (this.memoryProfile !== 'history')
      throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_CONFIG_INVALID');
    const resourceId = `vict-actor-${options.actorId}`;
    const limit = options.limit ?? 50;
    if (
      !options.actorId ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      [options.messagesBefore, options.threadsBefore].some(
        (date) => date !== undefined && !Number.isFinite(date.getTime()),
      )
    )
      throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_CONFIG_INVALID');
    const schema = `"${this.schemaName}"`;
    const found = await this.coordinator.coordination.pool.query(
      `SELECT t.id, t."createdAt" FROM ${schema}.mastra_threads t WHERE t."resourceId"=$1 AND (t."createdAt" < $3::timestamp OR EXISTS(SELECT 1 FROM ${schema}.mastra_messages m WHERE m.thread_id=t.id AND m."createdAt" < $4::timestamp)) ORDER BY t."createdAt", t.id LIMIT $2`,
      [resourceId, limit, options.threadsBefore ?? null, options.messagesBefore ?? null],
    );
    let threads = 0,
      messages = 0,
      skippedBusy = 0;
    for (const row of found.rows) {
      const removeThread =
        options.threadsBefore !== undefined &&
        new Date(row.createdAt).getTime() < options.threadsBefore.getTime();
      const remove = async () => {
        await this.#memoryDb.tx(async (tx) => {
          const deleted = await tx.query(
            `DELETE FROM ${schema}.mastra_messages WHERE thread_id=$1 AND ($2::boolean OR "createdAt" < $3::timestamp)`,
            [row.id, removeThread, options.messagesBefore ?? null],
          );
          messages += deleted.rowCount ?? 0;
          if (removeThread) {
            const deletedThread = await tx.query(
              `DELETE FROM ${schema}.mastra_threads WHERE id=$1 AND "resourceId"=$2`,
              [row.id, resourceId],
            );
            threads += deletedThread.rowCount ?? 0;
          }
        });
      };
      if (removeThread) await this.coordinator.withDeletion(row.id, resourceId, remove);
      else {
        let handle: MastraThreadTurnHandle;
        try {
          handle = await this.coordinator.beginTurn(row.id, resourceId);
        } catch (error) {
          if (error instanceof VictMastraPostgresError && error.code === 'VICT_AGENT_THREAD_BUSY') {
            skippedBusy += 1;
            continue;
          }
          throw error;
        }
        try {
          await handle.run(remove);
        } finally {
          await handle.release();
        }
      }
    }
    return { threads, messages, skippedBusy };
  }
  /** Invalidates live leases and drains SQL. The shared operational pool stays owned by its factory. */
  override close(): Promise<void> {
    if (this.#closePromise) return this.#closePromise;
    this.#closed = true;
    this.#closePromise = (async () => {
      const settled = await Promise.allSettled([
        this.coordinator.close(),
        this.#memoryDb.close(),
        this.#observabilityDb.close(),
      ]);
      if (settled.some((result) => result.status === 'rejected'))
        throw new VictMastraPostgresError('VICT_MASTRA_POSTGRES_UNAVAILABLE');
    })();
    return this.#closePromise;
  }
}

export interface DedicatedPostgresMastraStore {
  readonly store: HostedPostgresMastraStore;
  readonly coordinator: HostedMastraThreadCoordinator;
  close(): Promise<void>;
}

export async function createPostgresMastraStore(
  options: PostgresMastraStoreOptions,
): Promise<DedicatedPostgresMastraStore> {
  const store = await HostedPostgresMastraStore.create(options);
  return { store, coordinator: store.coordinator, close: () => store.close() };
}
