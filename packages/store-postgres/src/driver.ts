import { Pool, type PoolClient } from 'pg';
import {
  HostedCoordinationError,
  VictControlError,
  VictStoreError,
  type TransitionFaultHooks,
  type OrchestrationFaultHooks,
} from '@victframework/runtime';

export interface PostgresStoresOptions {
  /** Trusted server secret. It must never come from request parameters. */
  readonly connectionString: string;
  /** Owned PostgreSQL schema, not the database/application domain schema. */
  readonly schema?: string;
  readonly namespace: string;
  readonly tls?: { readonly ca?: string } | 'disable-loopback-only';
  readonly maxConnections?: number;
  readonly connectionTimeoutMs?: number;
  readonly statementTimeoutMs?: number;
  readonly lockTimeoutMs?: number;
  /** Explicit migration owner only. Runtime requests should leave false. */
  readonly migrate?: boolean;
  readonly maxSnapshotBytes?: number;
  readonly maxStateNodes?: number;
  readonly maxScopes?: number;
  readonly maxEffectReceipts?: number;
  /** Test-only deterministic fault injection; never set in production composition. */
  readonly faults?: TransitionFaultHooks;
  readonly orchestrationFaults?: OrchestrationFaultHooks;
  /** Fixed safe vocabulary only; never a driver Error object or message. */
  readonly onDiagnostic?: (code: 'HOSTED_DATABASE_UNAVAILABLE') => void;
}

export function boundedId(value: unknown): asserts value is string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 256 ||
    /[\u0000-\u001f\u007f]/u.test(value)
  )
    throw new HostedCoordinationError('HOSTED_INVALID_INPUT');
}

export function boundedInteger(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const chosen = value ?? fallback;
  if (!Number.isSafeInteger(chosen) || chosen < min || chosen > max)
    throw new HostedCoordinationError('HOSTED_INVALID_INPUT');
  return chosen;
}

/** Static vocabulary guards preserve semantic failures but never driver content. */
function safeError(error: unknown): Error {
  if (
    error instanceof HostedCoordinationError ||
    error instanceof VictControlError ||
    error instanceof VictStoreError
  )
    return error;
  if (error instanceof Error) {
    const code = [
      'VICT_STORE_SNAPSHOT_INVALID',
      'VICT_AGENT_ACTIVATION_COLLISION',
      'VICT_AGENT_DELETION_INTENT_COLLISION',
      'VICT_AGENT_DELETION_INTENT_MISSING',
      'VICT_AGENT_DELETION_RECEIPT_STEP_INVALID',
      'VICT_AGENT_DELETION_RECEIPT_ORDER',
      'VICT_AGENT_DELETION_STATE_REGRESSION',
      'VICT_AGENT_DELETION_STATE_SKIP',
      'VICT_AGENT_DELETION_RECEIPT_REQUIRED',
      'VICT_AGENT_DELETION_INTENT_INVALID',
      'VICT_CONTROL_FIELD_INVALID',
    ].find((candidate) => error.message === candidate || error.message.startsWith(`${candidate}:`));
    if (code) return new Error(code);
  }
  return new HostedCoordinationError('HOSTED_DATABASE_UNAVAILABLE');
}

export class PostgresDatabase {
  readonly pool: Pool;
  readonly namespace: string;
  readonly schema: string;
  readonly maxSnapshotBytes: number;
  readonly maxStateNodes: number;
  readonly maxScopes: number;
  readonly maxEffectReceipts: number;
  readonly #statementTimeout: number;
  readonly #lockTimeout: number;
  readonly #diagnostic?: PostgresStoresOptions['onDiagnostic'];
  readonly #brokenClients = new WeakSet<PoolClient>();
  #closed = false;
  #closePromise?: Promise<void>;

  constructor(options: PostgresStoresOptions) {
    boundedId(options.namespace);
    this.namespace = options.namespace;
    this.#diagnostic = options.onDiagnostic;
    const schema = options.schema ?? 'vict_hosted';
    if (
      !/^[a-z][a-z0-9_]{0,47}$/u.test(schema) ||
      schema.startsWith('pg_') ||
      ['public', 'information_schema'].includes(schema)
    )
      throw new HostedCoordinationError('HOSTED_INVALID_INPUT');
    this.schema = `"${schema}"`;
    let url: URL;
    try {
      url = new URL(options.connectionString);
    } catch {
      throw new HostedCoordinationError('HOSTED_INVALID_INPUT');
    }
    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !url.hostname ||
      !url.username ||
      url.pathname.length < 2 ||
      url.hash ||
      [...url.searchParams].length !== 0
    )
      throw new HostedCoordinationError('HOSTED_INVALID_INPUT');
    const host = url.hostname.replace(/^\[|\]$/gu, '');
    const local = ['127.0.0.1', 'localhost', '::1'].includes(host);
    if (options.tls === 'disable-loopback-only' && !local)
      throw new HostedCoordinationError('HOSTED_INVALID_INPUT');
    if (
      options.tls !== undefined &&
      options.tls !== 'disable-loopback-only' &&
      (typeof options.tls !== 'object' ||
        options.tls === null ||
        Object.keys(options.tls).some((key) => key !== 'ca') ||
        (options.tls.ca !== undefined && typeof options.tls.ca !== 'string'))
    )
      throw new HostedCoordinationError('HOSTED_INVALID_INPUT');
    this.#statementTimeout = boundedInteger(options.statementTimeoutMs, 10_000, 100, 30_000);
    this.#lockTimeout = boundedInteger(options.lockTimeoutMs, 5_000, 100, this.#statementTimeout);
    this.maxSnapshotBytes = boundedInteger(
      options.maxSnapshotBytes,
      8 * 1024 * 1024,
      1024,
      16 * 1024 * 1024,
    );
    this.maxStateNodes = boundedInteger(options.maxStateNodes, 100_000, 100, 1_000_000);
    this.maxScopes = boundedInteger(options.maxScopes, 10_000, 1, 100_000);
    this.maxEffectReceipts = boundedInteger(options.maxEffectReceipts, 20_000, 1, 100_000);
    let user: string;
    let password: string;
    let database: string;
    try {
      user = decodeURIComponent(url.username);
      password = decodeURIComponent(url.password);
      database = decodeURIComponent(url.pathname.slice(1));
    } catch {
      throw new HostedCoordinationError('HOSTED_INVALID_INPUT');
    }
    this.pool = new Pool({
      host,
      port: url.port ? Number(url.port) : 5432,
      user,
      password,
      database,
      ssl:
        options.tls === 'disable-loopback-only'
          ? false
          : { rejectUnauthorized: true, ...(options.tls?.ca ? { ca: options.tls.ca } : {}) },
      max: boundedInteger(options.maxConnections, 1, 1, 10),
      connectionTimeoutMillis: boundedInteger(options.connectionTimeoutMs, 5_000, 100, 30_000),
      idleTimeoutMillis: 10_000,
      allowExitOnIdle: true,
      application_name: 'vict-hosted-runtime',
    });
    // pg's pool-level listener handles idle clients. A checked-out client can
    // emit its own asynchronous error (for example pg_terminate_backend); keep
    // a fixed-code listener throughout its lifetime, including borrowed Mastra
    // transactions. Recording the break does not turn the operation into success.
    this.pool.on('connect', (client: PoolClient) => {
      client.on('error', () => {
        this.#brokenClients.add(client);
        try {
          options.onDiagnostic?.('HOSTED_DATABASE_UNAVAILABLE');
        } catch {
          /* diagnostic failures never replace the storage failure */
        }
      });
    });
    this.pool.on('error', () => {
      try {
        options.onDiagnostic?.('HOSTED_DATABASE_UNAVAILABLE');
      } catch {
        /* diagnostics cannot fail process */
      }
    });
  }

  async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    if (this.#closed) throw new HostedCoordinationError('HOSTED_CLOSED');
    let client: PoolClient;
    try {
      client = await this.pool.connect();
    } catch {
      try {
        this.#diagnostic?.('HOSTED_DATABASE_UNAVAILABLE');
      } catch {
        /* fixed diagnostic only */
      }
      throw new HostedCoordinationError('HOSTED_DATABASE_UNAVAILABLE');
    }
    let broken = false;
    try {
      if (this.#brokenClients.has(client))
        throw new HostedCoordinationError('HOSTED_DATABASE_UNAVAILABLE');
      await client.query('BEGIN');
      await client.query(
        "SELECT set_config('statement_timeout',$1,true),set_config('lock_timeout',$2,true),set_config('idle_in_transaction_session_timeout',$1,true)",
        [`${this.#statementTimeout}`, `${this.#lockTimeout}`],
      );
      const value = await work(client);
      if (this.#brokenClients.has(client))
        throw new HostedCoordinationError('HOSTED_DATABASE_UNAVAILABLE');
      await client.query('COMMIT');
      return value;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        broken = true;
      }
      // A failed COMMIT may already have committed: callers must re-read durable
      // receipts. Never claim rollback or retry an ambiguous external effect.
      const safe = safeError(error);
      if (safe instanceof HostedCoordinationError && safe.code === 'HOSTED_DATABASE_UNAVAILABLE') {
        try {
          this.#diagnostic?.('HOSTED_DATABASE_UNAVAILABLE');
        } catch {
          /* diagnostic sink has no control authority */
        }
      }
      throw safe;
    } finally {
      client.release(broken || this.#brokenClients.has(client));
    }
  }

  async initialize(migrate: boolean): Promise<void> {
    if (migrate)
      await this.transaction(async (client) => {
        await client.query(`CREATE SCHEMA IF NOT EXISTS ${this.schema}`);
        await client.query(
          `CREATE TABLE IF NOT EXISTS ${this.schema}.metadata (singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), version integer NOT NULL)`,
        );
        await client.query(
          `INSERT INTO ${this.schema}.metadata(singleton,version) VALUES(true,1) ON CONFLICT DO NOTHING`,
        );
        const version = await client.query<{ version: number }>(
          `SELECT version FROM ${this.schema}.metadata WHERE singleton=true`,
        );
        if (version.rows[0]?.version !== 1)
          throw new HostedCoordinationError('HOSTED_SCHEMA_MISMATCH');
        await client.query(
          `CREATE TABLE IF NOT EXISTS ${this.schema}.operational (namespace text PRIMARY KEY, revision bigint NOT NULL DEFAULT 0, snapshot jsonb)`,
        );
        await client.query(
          `CREATE TABLE IF NOT EXISTS ${this.schema}.coordination (namespace text NOT NULL, scope_id text NOT NULL, actor_id text NOT NULL, owner_id text, fence bigint NOT NULL DEFAULT 0, expires_at timestamptz, purpose text NOT NULL CHECK(purpose IN ('work','deletion')), deleted boolean NOT NULL DEFAULT false, PRIMARY KEY(namespace,scope_id))`,
        );
        await client.query(
          `CREATE TABLE IF NOT EXISTS ${this.schema}.effects (namespace text NOT NULL, scope_id text NOT NULL, effect_id text NOT NULL, argument_digest text NOT NULL, status text NOT NULL CHECK(status IN ('uncertain','applied','not-applied')), fence bigint NOT NULL, updated_at timestamptz NOT NULL, PRIMARY KEY(namespace,scope_id,effect_id))`,
        );
      });
    await this.transaction(async (client) => {
      const result = await client.query<{ version: number }>(
        `SELECT version FROM ${this.schema}.metadata WHERE singleton=true`,
      );
      if (result.rows[0]?.version !== 1)
        throw new HostedCoordinationError('HOSTED_SCHEMA_MISMATCH');
      await client.query(
        `INSERT INTO ${this.schema}.operational(namespace) VALUES($1) ON CONFLICT DO NOTHING`,
        [this.namespace],
      );
    });
  }

  async lockNamespace(client: PoolClient): Promise<unknown> {
    const result = await client.query<{ snapshot: unknown }>(
      `SELECT snapshot FROM ${this.schema}.operational WHERE namespace=$1 FOR UPDATE`,
      [this.namespace],
    );
    if (result.rows.length !== 1) throw new HostedCoordinationError('HOSTED_SCHEMA_MISMATCH');
    return result.rows[0]!.snapshot;
  }

  close(): Promise<void> {
    if (!this.#closePromise) {
      this.#closed = true;
      this.#closePromise = this.pool.end().catch(() => {
        throw new HostedCoordinationError('HOSTED_DATABASE_UNAVAILABLE');
      });
    }
    return this.#closePromise;
  }
}
