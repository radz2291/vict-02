/** A durable ownership generation. The database clock, never a worker clock, owns expiry. */
export interface HostedLease {
  readonly scopeId: string;
  readonly actorId: string;
  readonly ownerId: string;
  readonly fence: number;
  readonly expiresAt: number;
  readonly purpose: 'work' | 'deletion';
}

export interface HostedLeaseRequest {
  readonly scopeId: string;
  readonly actorId: string;
  readonly ownerId: string;
  readonly leaseMs: number;
}

export type HostedLeaseClaim =
  | { readonly status: 'acquired'; readonly lease: HostedLease }
  | { readonly status: 'busy' }
  | { readonly status: 'deleted' };

export interface HostedEffectReceipt {
  readonly effectId: string;
  readonly argumentDigest: string;
  /** Intent is persisted before invocation. Unsettled intent is always uncertain on recovery. */
  readonly status: 'uncertain' | 'applied' | 'not-applied';
  readonly fence: number;
  readonly updatedAt: number;
}

export type HostedEffectBegin =
  | { readonly status: 'started'; readonly receipt: HostedEffectReceipt }
  | { readonly status: 'replay'; readonly receipt: HostedEffectReceipt }
  | { readonly status: 'uncertain'; readonly receipt: HostedEffectReceipt };

/**
 * Coordination alone is not an external-effect exactly-once primitive. A storage
 * adapter must couple fence checks to each write in the SAME database transaction.
 * No check-before-write use of this port grants a write guarantee.
 */
export interface HostedCoordinationStore {
  acquire(request: HostedLeaseRequest): Promise<HostedLeaseClaim>;
  renew(lease: HostedLease, leaseMs: number): Promise<HostedLease>;
  /** Idempotent; invalidates this generation and never releases a successor. */
  release(lease: HostedLease): Promise<void>;
  /** Sticky tombstone: future work claims fail, expired deletion claims may resume. */
  tombstone(request: HostedLeaseRequest): Promise<HostedLease>;
  beginEffect(
    lease: HostedLease,
    effectId: string,
    argumentDigest: string,
  ): Promise<HostedEffectBegin>;
  settleEffect(
    lease: HostedLease,
    effectId: string,
    argumentDigest: string,
    status: 'applied' | 'not-applied',
  ): Promise<HostedEffectReceipt>;
  getEffect(
    scopeId: string,
    actorId: string,
    effectId: string,
  ): Promise<HostedEffectReceipt | undefined>;
}

export type HostedCoordinationErrorCode =
  | 'HOSTED_INVALID_INPUT'
  | 'HOSTED_FENCED'
  | 'HOSTED_ACTOR_MISMATCH'
  | 'HOSTED_SCOPE_BUSY'
  | 'HOSTED_EFFECT_CONFLICT'
  | 'HOSTED_DATABASE_UNAVAILABLE'
  | 'HOSTED_STATE_LIMIT'
  | 'HOSTED_SCHEMA_MISMATCH'
  | 'HOSTED_CLOSED';

/** No raw SQL, arguments, credentials, driver messages, or original causes. */
export class HostedCoordinationError extends Error {
  readonly code: HostedCoordinationErrorCode;
  constructor(code: HostedCoordinationErrorCode) {
    super(code);
    this.name = 'HostedCoordinationError';
    this.code = code;
  }
}
