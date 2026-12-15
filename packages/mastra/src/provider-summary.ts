import { AsyncLocalStorage } from 'node:async_hooks';
import type { AgentReasoningScope } from '@victframework/contracts';
import type { AgentReasoningLivePublisher } from '@victframework/runtime';
import {
  createMastraTransientReasoningProjection,
  type MastraPublicReasoningPart,
  type MastraReasoningDisplayPolicy,
  type MastraReasoningRoute,
} from './public-reasoning.js';

export type { MastraReasoningRoute } from './public-reasoning.js';

export type MastraProviderSummaryPart =
  | { readonly phase: 'start'; readonly nativeId: string }
  | Extract<MastraPublicReasoningPart, { readonly phase: 'delta' | 'end' }>;

export interface MastraProviderSummarySource {
  /** Capture inside the installed provider's request, before message assembly. */
  forCurrentTurn(): ((nativeEvent: unknown) => void) | undefined;
}

interface Scope {
  readonly source: MastraProviderSummarySource;
  readonly accept: (nativeEvent: unknown) => void;
  readonly isOpen: () => boolean;
}

const active = new AsyncLocalStorage<Scope>();
const sources = new WeakMap<MastraProviderSummarySource, MastraReasoningDisplayPolicy>();

/**
 * Trusted installed adapters only. The decoder must verify exact provider
 * event provenance and map only provider-approved, opted-in summaries.
 * Never also emit the summary text as a generic SDK/Mastra message part:
 * those parts can reach native storage and tracing. No default route.
 */
export function createMastraProviderSummarySource(options: {
  readonly route: MastraReasoningRoute;
  readonly displayEvidenceId: string;
  readonly decode: (nativeEvent: unknown) => MastraProviderSummaryPart | undefined;
}): MastraProviderSummarySource {
  const source: MastraProviderSummarySource = Object.freeze({
    forCurrentTurn() {
      const turn = active.getStore();
      return turn?.source === source && turn.isOpen() ? turn.accept : undefined;
    },
  });
  const { decode } = options;
  sources.set(source, {
    route: Object.freeze({ ...options.route }),
    displayEvidenceId: options.displayEvidenceId,
    allowedDisplayKinds: ['summary'],
    decode(nativeEvent) {
      const part = decode(nativeEvent);
      if (!part || typeof part !== 'object') return;
      const phase = Object.getOwnPropertyDescriptor(part, 'phase');
      if (phase?.value === 'start') {
        const id = Object.getOwnPropertyDescriptor(part, 'nativeId');
        if (!phase.enumerable || !id?.enumerable || !Object.hasOwn(id, 'value') ||
            Reflect.ownKeys(part).length !== 2) return;
        return { phase: 'start', nativeId: id.value, displayKind: 'summary' };
      }
      return part as MastraPublicReasoningPart;
    },
  });
  return source;
}

export interface MastraProviderSummaryBinding {
  readonly source: MastraProviderSummarySource;
  /** Resolved independently from trusted installed request configuration. */
  readonly route: MastraReasoningRoute;
  /** Authorize the selected thread's workspace from the host's admitted state. */
  readonly resolveWorkspaceId: (turn: Omit<AgentReasoningScope, 'workspaceId'>) => string | undefined;
  readonly hub: { register(scope: AgentReasoningScope): AgentReasoningLivePublisher | undefined };
}

/** @internal: only the admitted executor can open a per-turn producer. */
export function openMastraProviderSummary(options: {
  readonly binding: MastraProviderSummaryBinding;
  readonly scope: Omit<AgentReasoningScope, 'workspaceId'>;
  readonly providerId: string;
  readonly modelId: string;
  readonly adapterRevision: string;
  readonly signal: AbortSignal;
}) {
  const { binding, signal } = options;
  if (signal.aborted || binding.route.provider !== options.providerId ||
      binding.route.model !== options.modelId ||
      binding.route.adapterRevision !== options.adapterRevision) return;
  const policy = sources.get(binding.source);
  if (!policy) return;
  const resolvedTurn = Object.freeze({ ...options.scope });
  const workspaceId = binding.resolveWorkspaceId(resolvedTurn);
  if (!workspaceId) return;
  const scope = { ...resolvedTurn, workspaceId };
  const source = binding.source;
  let publisher: AgentReasoningLivePublisher | undefined;
  const projection = createMastraTransientReasoningProjection({
    scope, admittedRoute: binding.route, policies: [policy],
    onLiveEvent: event => { publisher?.publish(event); },
  });
  if (!projection) return;
  publisher = binding.hub.register(scope);
  if (!publisher) return;
  let closed = false;
  const isOpen = () => !closed && !signal.aborted;
  const finish = (status: 'completed' | 'failed' | 'cancelled') => {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort', cancel);
    try { projection.settle(status); }
    finally {
      try { publisher?.finish(status === 'failed' ? 'interrupted' : status); }
      finally { publisher = undefined; }
    }
  };
  const cancel = () => { try { finish('cancelled'); } catch { /* Transient only. */ } };
  signal.addEventListener('abort', cancel, { once: true });
  if (signal.aborted) cancel();
  return {
    run<T>(operation: () => T): T {
      return active.run({ source, isOpen, accept(nativeEvent) {
        if (isOpen()) projection.acceptNativeChunk(nativeEvent);
      } }, operation);
    },
    finish,
  };
}

/** @internal: used by installed route-specific normalized stream adapters only. */
export function createInternalMastraNativeReasoningSource(options: { readonly route: MastraReasoningRoute; readonly displayEvidenceId: string }) {
    const verified = new WeakMap<object, MastraPublicReasoningPart>();
    const source: MastraProviderSummarySource = Object.freeze({
        forCurrentTurn() {
            const turn = active.getStore();
            return turn?.source === source && turn.isOpen() ? turn.accept : undefined;
        },
    });
    sources.set(source, {
        route: Object.freeze({ ...options.route }),
        displayEvidenceId: options.displayEvidenceId,
        allowedDisplayKinds: ['reasoning'],
        decode(event) { return typeof event === 'object' && event !== null ? verified.get(event) : undefined; },
    });
    return {
        source,
        accept(emit: (nativeEvent: unknown) => void, part: MastraPublicReasoningPart) {
            const event = Object.freeze({});
            verified.set(event, part);
            try {
                emit(event);
            }
            finally {
                verified.delete(event);
            }
        },
    };
}
