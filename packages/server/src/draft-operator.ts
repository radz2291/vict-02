import type { ServerActorContext } from './auth.js';

export interface DraftOperatorPreview {
  readonly proposalHandle: string;
  readonly draftRevision: number;
  readonly fromIndex: number;
  readonly toIndex: number;
  readonly candidateApplicationVersion: string;
}

export interface DraftOperatorBindingPreview {
  readonly kind: 'binding';
  readonly proposalHandle: string;
  readonly draftRevision: number;
  readonly fromBindingRevision: string;
  readonly toBindingRevision: string;
  readonly candidateApplicationVersion: string;
  readonly candidateReleaseVersion: string;
}

export type DraftOperatorCheckPreview = DraftOperatorPreview | DraftOperatorBindingPreview;

export interface DraftOperatorApplied {
  readonly status: 'applied';
  readonly draftRevision: number;
  readonly editDigest: string;
}

const ERROR_STATUS = {
  VICT_DRAFT_DENIED: 403,
  VICT_DRAFT_INVALID: 400,
  VICT_DRAFT_STALE: 409,
  VICT_DRAFT_UNAVAILABLE: 503,
  VICT_DRAFT_NOT_FOUND: 404,
  VICT_DRAFT_CANCELLED: 409,
} as const;
export type DraftOperatorErrorCode = keyof typeof ERROR_STATUS;

export type DraftOperatorOutcome<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly code: DraftOperatorErrorCode };

export type DraftOperatorProposeRequest = {
  readonly structuralKey: string;
  readonly position: number;
};

export type DraftOperatorBindRequest = {
  readonly structuralKey: string;
  readonly bindingRevision: string;
};

/**
 * Explicit, bounded draft capability. The host owns app authorization,
 * exact target authority, and journal/replay. Authenticated actor context is
 * server-derived; a request never supplies a turn or operation identity.
 * Applying to a draft does not approve, publish or select a release.
 */
export interface DraftOperatorPort {
  propose(
    actor: ServerActorContext,
    request: DraftOperatorProposeRequest,
  ): Promise<DraftOperatorOutcome<DraftOperatorPreview>>;
  bind?(
    actor: ServerActorContext,
    request: DraftOperatorBindRequest,
  ): Promise<DraftOperatorOutcome<DraftOperatorBindingPreview>>;
  check(
    actor: ServerActorContext,
    proposalHandle: string,
  ): Promise<DraftOperatorOutcome<DraftOperatorCheckPreview>>;
  apply(
    actor: ServerActorContext,
    proposalHandle: string,
    signal: AbortSignal,
  ): Promise<DraftOperatorOutcome<DraftOperatorApplied>>;
}

type DraftVerb = keyof DraftOperatorPort;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/;
const DIGEST = /^[a-f0-9]{64}$/;

function isId(value: unknown): value is string {
  return typeof value === 'string' && ID.test(value);
}

function isIndex(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 65535;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function response(code: DraftOperatorErrorCode) {
  return { status: ERROR_STATUS[code], body: { ok: false, code } as const };
}

function project(
  verb: DraftVerb,
  outcome: DraftOperatorOutcome<DraftOperatorCheckPreview | DraftOperatorApplied>,
  expectedHandle?: string,
  expectedBindingRevision?: string,
) {
  if (outcome.ok === false) {
    return Object.hasOwn(ERROR_STATUS, outcome.code)
      ? response(outcome.code)
      : response('VICT_DRAFT_UNAVAILABLE');
  }
  const value = record(outcome.data);
  const draftRevision = value?.draftRevision;
  if (
    typeof draftRevision !== 'number' ||
    !Number.isSafeInteger(draftRevision) ||
    draftRevision < 0
  ) {
    return response('VICT_DRAFT_UNAVAILABLE');
  }
  if (verb === 'apply') {
    const editDigest = value?.editDigest;
    if (value?.status !== 'applied' || typeof editDigest !== 'string' || !DIGEST.test(editDigest)) {
      return response('VICT_DRAFT_UNAVAILABLE');
    }
    return {
      status: 200,
      body: { ok: true, data: { status: 'applied', draftRevision, editDigest } },
    };
  }
  const { proposalHandle, kind, candidateApplicationVersion } = value ?? {};
  if (
    !isId(proposalHandle) ||
    (expectedHandle !== undefined && proposalHandle !== expectedHandle) ||
    !isId(candidateApplicationVersion)
  ) {
    return response('VICT_DRAFT_UNAVAILABLE');
  }
  if (kind === 'binding' && verb !== 'propose') {
    const { fromBindingRevision, toBindingRevision, candidateReleaseVersion } = value ?? {};
    if (
      !isId(fromBindingRevision) ||
      !isId(toBindingRevision) ||
      fromBindingRevision === toBindingRevision ||
      (expectedBindingRevision !== undefined && toBindingRevision !== expectedBindingRevision) ||
      !isId(candidateReleaseVersion)
    )
      return response('VICT_DRAFT_UNAVAILABLE');
    return {
      status: 200,
      body: {
        ok: true,
        data: {
          kind,
          proposalHandle,
          draftRevision,
          fromBindingRevision,
          toBindingRevision,
          candidateApplicationVersion,
          candidateReleaseVersion,
        },
      },
    };
  }
  if (kind !== undefined || verb === 'bind') return response('VICT_DRAFT_UNAVAILABLE');

  const { fromIndex, toIndex } = value ?? {};
  if (!isIndex(fromIndex) || !isIndex(toIndex)) {
    return response('VICT_DRAFT_UNAVAILABLE');
  }
  return {
    status: 200,
    body: {
      ok: true,
      data: { proposalHandle, draftRevision, fromIndex, toIndex, candidateApplicationVersion },
    },
  };
}

/** Internal dispatcher only for the opt-in HTTP route; no command registry mutation. */
export async function dispatchDraftOperator(
  port: DraftOperatorPort,
  verb: DraftVerb,
  actor: ServerActorContext,
  envelope: Record<string, unknown>,
  signal: AbortSignal,
) {
  if (!actor.scopes.includes(verb === 'apply' ? 'changeset.revise' : 'changeset.propose')) {
    return response('VICT_DRAFT_DENIED');
  }
  if (Object.keys(envelope).some((key) => key !== 'payload' && key !== 'schema')) {
    return response('VICT_DRAFT_INVALID');
  }
  const payload = record(envelope.payload);
  if (payload === undefined) return response('VICT_DRAFT_INVALID');
  try {
    if (verb === 'propose') {
      const { structuralKey, position } = payload;
      if (
        Object.keys(payload).length !== 2 ||
        typeof structuralKey !== 'string' ||
        structuralKey.trim() === '' ||
        structuralKey.length > 2048 ||
        !isIndex(position)
      ) {
        return response('VICT_DRAFT_INVALID');
      }
      return project(verb, await port.propose(actor, { structuralKey, position }));
    }
    if (verb === 'bind') {
      const { structuralKey, bindingRevision } = payload;
      if (
        Object.keys(payload).length !== 2 ||
        typeof structuralKey !== 'string' ||
        structuralKey.trim() === '' ||
        structuralKey.length > 2048 ||
        !isId(bindingRevision)
      ) {
        return response('VICT_DRAFT_INVALID');
      }
      if (port.bind === undefined) return response('VICT_DRAFT_NOT_FOUND');
      return project(
        verb,
        await port.bind(actor, { structuralKey, bindingRevision }),
        undefined,
        bindingRevision,
      );
    }
    const proposalHandle = payload.proposalHandle;
    if (Object.keys(payload).length !== 1 || !isId(proposalHandle)) {
      return response('VICT_DRAFT_INVALID');
    }
    return project(
      verb,
      await (verb === 'check'
        ? port.check(actor, proposalHandle)
        : port.apply(actor, proposalHandle, signal)),
      proposalHandle,
    );
  } catch {
    return response('VICT_DRAFT_UNAVAILABLE');
  }
}
