import type { Pool, PoolClient } from 'pg';
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  HostedCoordinationError,
  type HostedCoordinationStore,
  type HostedLease,
  type HostedLeaseRequest,
  type HostedLeaseClaim,
  type HostedEffectReceipt,
  type HostedEffectBegin,
} from '@victframework/runtime';
import { boundedId, boundedInteger, PostgresDatabase } from './driver.js';

interface LeaseRow {
  actor_id: string;
  owner_id: string | null;
  fence: string;
  expires_ms: string | null;
  purpose: 'work' | 'deletion';
  deleted: boolean;
}

function integer(text: string | null): number {
  const value = Number(text);
  if (text === null || !Number.isSafeInteger(value) || value < 0)
    throw new HostedCoordinationError('HOSTED_SCHEMA_MISMATCH');
  return value;
}

function validateRequest(request: HostedLeaseRequest): void {
  boundedId(request.scopeId);
  boundedId(request.actorId);
  boundedId(request.ownerId);
  boundedInteger(request.leaseMs, request.leaseMs, 10, 300_000);
}

function validateLease(lease: HostedLease): void {
  boundedId(lease.scopeId);
  boundedId(lease.actorId);
  boundedId(lease.ownerId);
  if (
    !Number.isSafeInteger(lease.fence) ||
    lease.fence < 1 ||
    !Number.isSafeInteger(lease.expiresAt) ||
    (lease.purpose !== 'work' && lease.purpose !== 'deletion')
  )
    throw new HostedCoordinationError('HOSTED_INVALID_INPUT');
}

function captureLease(lease: HostedLease): HostedLease {
  try {
    const captured = Object.freeze({
      scopeId: lease.scopeId,
      actorId: lease.actorId,
      ownerId: lease.ownerId,
      fence: lease.fence,
      expiresAt: lease.expiresAt,
      purpose: lease.purpose,
    });
    validateLease(captured);
    return captured;
  } catch {
    throw new HostedCoordinationError('HOSTED_INVALID_INPUT');
  }
}

function captureRequest(request: HostedLeaseRequest): HostedLeaseRequest {
  try {
    const captured = Object.freeze({
      scopeId: request.scopeId,
      actorId: request.actorId,
      ownerId: request.ownerId,
      leaseMs: request.leaseMs,
    });
    validateRequest(captured);
    return captured;
  } catch {
    throw new HostedCoordinationError('HOSTED_INVALID_INPUT');
  }
}

function receipt(row: {
  effect_id: string;
  argument_digest: string;
  status: HostedEffectReceipt['status'];
  fence: string;
  updated_ms: string;
}): HostedEffectReceipt {
  return Object.freeze({
    effectId: row.effect_id,
    argumentDigest: row.argument_digest,
    status: row.status,
    fence: integer(row.fence),
    updatedAt: integer(row.updated_ms),
  });
}

/** PostgreSQL extension: actual writes execute through the SAME fenced transaction client. */
export class PostgresCoordinationStore implements HostedCoordinationStore {
  /** Trusted infrastructure only. Direct queries bypass fencing; never expose to application requests. */
  readonly pool: Pool;
  readonly schemaName: string;
  readonly namespace: string;
  readonly #db: PostgresDatabase;
  readonly #leaseScope = new AsyncLocalStorage<HostedLease>();
  constructor(database: PostgresDatabase) {
    this.#db = database;
    this.pool = database.pool;
    this.schemaName = database.schema.slice(1, -1);
    this.namespace = database.namespace;
  }

  /** Bind asynchronous descendants to a captured generation. Binding alone grants no writes. */
  runWithLease<T>(lease: HostedLease, work: () => Promise<T>): Promise<T> {
    return this.#leaseScope.run(captureLease(lease), work);
  }

  currentLease(): HostedLease | undefined {
    return this.#leaseScope.getStore();
  }

  async #read(client: PoolClient, scopeId: string): Promise<LeaseRow | undefined> {
    const result = await client.query<LeaseRow>(
      `SELECT actor_id,owner_id,fence,purpose,deleted,(extract(epoch FROM expires_at)*1000)::bigint AS expires_ms FROM ${this.#db.schema}.coordination WHERE namespace=$1 AND scope_id=$2 FOR UPDATE`,
      [this.#db.namespace, scopeId],
    );
    return result.rows[0];
  }

  async #now(client: PoolClient): Promise<number> {
    const result = await client.query<{ now_ms: string }>(
      'SELECT (extract(epoch FROM clock_timestamp())*1000)::bigint AS now_ms',
    );
    return integer(result.rows[0]!.now_ms);
  }

  async #claim(
    client: PoolClient,
    request: HostedLeaseRequest,
    deleting: boolean,
  ): Promise<HostedLeaseClaim> {
    await this.#db.lockNamespace(client);
    let row = await this.#read(client, request.scopeId);
    if (row && row.actor_id !== request.actorId)
      throw new HostedCoordinationError('HOSTED_ACTOR_MISMATCH');
    const now = await this.#now(client);
    if (row) {
      if (!deleting && row.deleted) return { status: 'deleted' };
      if (
        row.owner_id !== null &&
        integer(row.expires_ms) > now &&
        (!deleting || row.purpose === 'deletion')
      )
        return { status: 'busy' };
    } else {
      const count = await client.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM ${this.#db.schema}.coordination WHERE namespace=$1`,
        [this.#db.namespace],
      );
      if (integer(count.rows[0]!.count) >= this.#db.maxScopes)
        throw new HostedCoordinationError('HOSTED_STATE_LIMIT');
      await client.query(
        `INSERT INTO ${this.#db.schema}.coordination(namespace,scope_id,actor_id,purpose) VALUES($1,$2,$3,$4)`,
        [this.#db.namespace, request.scopeId, request.actorId, deleting ? 'deletion' : 'work'],
      );
      row = await this.#read(client, request.scopeId);
    }
    const fence = integer(row!.fence) + 1;
    if (!Number.isSafeInteger(fence)) throw new HostedCoordinationError('HOSTED_STATE_LIMIT');
    const expiresAt = now + request.leaseMs;
    const purpose = deleting ? 'deletion' : 'work';
    await client.query(
      `UPDATE ${this.#db.schema}.coordination SET owner_id=$3,fence=$4,expires_at=to_timestamp($5::double precision/1000),purpose=$6,deleted=(deleted OR $7) WHERE namespace=$1 AND scope_id=$2`,
      [this.#db.namespace, request.scopeId, request.ownerId, fence, expiresAt, purpose, deleting],
    );
    return {
      status: 'acquired',
      lease: Object.freeze({
        scopeId: request.scopeId,
        actorId: request.actorId,
        ownerId: request.ownerId,
        fence,
        expiresAt,
        purpose,
      }),
    };
  }

  async acquire(request: HostedLeaseRequest): Promise<HostedLeaseClaim> {
    request = captureRequest(request);
    return this.#db.transaction((client) => this.#claim(client, request, false));
  }

  async tombstone(request: HostedLeaseRequest): Promise<HostedLease> {
    request = captureRequest(request);
    return this.#db.transaction(async (client) => {
      const result = await this.#claim(client, request, true);
      if (result.status !== 'acquired') throw new HostedCoordinationError('HOSTED_SCOPE_BUSY');
      return result.lease;
    });
  }

  async assertInTransaction(client: PoolClient, lease: HostedLease): Promise<void> {
    lease = captureLease(lease);
    const row = await this.#read(client, lease.scopeId);
    if (
      !row ||
      row.actor_id !== lease.actorId ||
      row.owner_id !== lease.ownerId ||
      integer(row.fence) !== lease.fence ||
      row.purpose !== lease.purpose ||
      (row.deleted && lease.purpose !== 'deletion') ||
      integer(row.expires_ms) <= (await this.#now(client))
    )
      throw new HostedCoordinationError('HOSTED_FENCED');
  }

  /**
   * Work must issue SQL using this client, never pool.query or another connection.
   * No provider calls or other unbounded I/O inside this transaction. A thrown
   * callback, expiry, tombstone, or stale generation rolls back all its SQL.
   */
  async withFence<T>(lease: HostedLease, work: (client: PoolClient) => Promise<T>): Promise<T> {
    lease = captureLease(lease);
    return this.#db.transaction(async (client) => {
      await this.#db.lockNamespace(client);
      await this.assertInTransaction(client, lease);
      const value = await work(client);
      await this.assertInTransaction(client, lease);
      return value;
    });
  }

  async renew(lease: HostedLease, leaseMs: number): Promise<HostedLease> {
    lease = captureLease(lease);
    boundedInteger(leaseMs, leaseMs, 10, 300_000);
    return this.withFence(lease, async (client) => {
      const expiresAt = (await this.#now(client)) + leaseMs;
      await client.query(
        `UPDATE ${this.#db.schema}.coordination SET expires_at=to_timestamp($3::double precision/1000) WHERE namespace=$1 AND scope_id=$2`,
        [this.#db.namespace, lease.scopeId, expiresAt],
      );
      return Object.freeze({ ...lease, expiresAt });
    });
  }

  async release(lease: HostedLease): Promise<void> {
    lease = captureLease(lease);
    await this.#db.transaction(async (client) => {
      await this.#db.lockNamespace(client);
      const row = await this.#read(client, lease.scopeId);
      if (
        !row ||
        row.actor_id !== lease.actorId ||
        row.owner_id !== lease.ownerId ||
        integer(row.fence) !== lease.fence ||
        row.purpose !== lease.purpose
      )
        return;
      if (!Number.isSafeInteger(lease.fence + 1))
        throw new HostedCoordinationError('HOSTED_STATE_LIMIT');
      await client.query(
        `UPDATE ${this.#db.schema}.coordination SET owner_id=NULL,fence=fence+1,expires_at=NULL WHERE namespace=$1 AND scope_id=$2`,
        [this.#db.namespace, lease.scopeId],
      );
    });
  }

  async #effect(
    client: PoolClient,
    scopeId: string,
    effectId: string,
  ): Promise<HostedEffectReceipt | undefined> {
    const result = await client.query(
      `SELECT effect_id,argument_digest,status,fence,(extract(epoch FROM updated_at)*1000)::bigint AS updated_ms FROM ${this.#db.schema}.effects WHERE namespace=$1 AND scope_id=$2 AND effect_id=$3`,
      [this.#db.namespace, scopeId, effectId],
    );
    return result.rows[0] ? receipt(result.rows[0]) : undefined;
  }

  async beginEffect(
    lease: HostedLease,
    effectId: string,
    argumentDigest: string,
  ): Promise<HostedEffectBegin> {
    lease = captureLease(lease);
    boundedId(effectId);
    boundedId(argumentDigest);
    if (lease.purpose !== 'work') throw new HostedCoordinationError('HOSTED_FENCED');
    return this.withFence(lease, async (client) => {
      const existing = await this.#effect(client, lease.scopeId, effectId);
      if (existing) {
        if (existing.argumentDigest !== argumentDigest)
          throw new HostedCoordinationError('HOSTED_EFFECT_CONFLICT');
        return {
          status: existing.status === 'uncertain' ? 'uncertain' : 'replay',
          receipt: existing,
        };
      }
      const count = await client.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM ${this.#db.schema}.effects WHERE namespace=$1`,
        [this.#db.namespace],
      );
      if (integer(count.rows[0]!.count) >= this.#db.maxEffectReceipts)
        throw new HostedCoordinationError('HOSTED_STATE_LIMIT');
      await client.query(
        `INSERT INTO ${this.#db.schema}.effects(namespace,scope_id,effect_id,argument_digest,status,fence,updated_at) VALUES($1,$2,$3,$4,'uncertain',$5,clock_timestamp())`,
        [this.#db.namespace, lease.scopeId, effectId, argumentDigest, lease.fence],
      );
      return { status: 'started', receipt: (await this.#effect(client, lease.scopeId, effectId))! };
    });
  }

  /** Caller must have observed/reconciled the effect; settlement never invokes it. */
  async settleEffect(
    lease: HostedLease,
    effectId: string,
    argumentDigest: string,
    status: 'applied' | 'not-applied',
  ): Promise<HostedEffectReceipt> {
    lease = captureLease(lease);
    boundedId(effectId);
    boundedId(argumentDigest);
    if (lease.purpose !== 'work' || !['applied', 'not-applied'].includes(status))
      throw new HostedCoordinationError('HOSTED_INVALID_INPUT');
    return this.withFence(lease, async (client) => {
      const existing = await this.#effect(client, lease.scopeId, effectId);
      if (
        !existing ||
        existing.argumentDigest !== argumentDigest ||
        (existing.status !== 'uncertain' && existing.status !== status)
      )
        throw new HostedCoordinationError('HOSTED_EFFECT_CONFLICT');
      if (existing.status === status) return existing;
      await client.query(
        `UPDATE ${this.#db.schema}.effects SET status=$4,fence=$5,updated_at=clock_timestamp() WHERE namespace=$1 AND scope_id=$2 AND effect_id=$3`,
        [this.#db.namespace, lease.scopeId, effectId, status, lease.fence],
      );
      return (await this.#effect(client, lease.scopeId, effectId))!;
    });
  }

  async getEffect(
    scopeId: string,
    actorId: string,
    effectId: string,
  ): Promise<HostedEffectReceipt | undefined> {
    boundedId(scopeId);
    boundedId(actorId);
    boundedId(effectId);
    return this.#db.transaction(async (client) => {
      await this.#db.lockNamespace(client);
      const row = await this.#read(client, scopeId);
      if (!row) return undefined;
      if (row.actor_id !== actorId) throw new HostedCoordinationError('HOSTED_ACTOR_MISMATCH');
      return this.#effect(client, scopeId, effectId);
    });
  }
}
