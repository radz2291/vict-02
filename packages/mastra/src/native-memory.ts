import {
  captureNativeStage,
  openNativeStage,
  captureStageCheckpoint,
  restoreObservation,
  type NativeStageSource,
  type NativeStageCheckpoint,
} from './native-stage.js';
import {
  createNativeRecallDefinition,
  nativeRecallToolBinding,
  type NativeRecallAccessPolicy,
} from './native-recall.js';
import { createHash } from 'node:crypto';
import { canonicalJson } from '@victframework/kernel';
import { Memory } from '@mastra/memory';
import { convertMessages, type MastraDBMessage } from '@mastra/core/agent';
import type { ObservationalMemoryRecord } from '@mastra/core/storage';
import { HostedPostgresMastraStore } from './postgres-storage.js';
import { mastraResourceIdForActor, mastraThreadIdForConversation } from './memory.js';
import type { MastraProductAgentConfig } from './adapter.js';
import { MASTRA_POSTGRES_PINNED_VERSIONS } from './compatibility.js';

/** Separate operation identity; no existing chat activation changes implicitly. */
export const MASTRA_NATIVE_MEMORY_REVISION = 'vict.mastra-native-memory@2';

export interface MastraNativeMemoryConfig {
  readonly id: string;
  readonly revision: string;
  readonly modelProfile: Parameters<MastraProductAgentConfig['modelFactory']>[0];
  /** Native role defaults, or leave generation controls to the supplied provider. */
  /** Fallback history before the first observation. Omitted preserves Mastra's default. */
  readonly lastMessages?: number | false;
  readonly generationPolicy?: 'native-defaults' | 'provider-defaults';
  readonly observation?: { readonly instruction?: string; readonly messageTokens?: number };
  readonly reflection?: { readonly instruction?: string; readonly observationTokens?: number };
  readonly workingMemory: { readonly enabled: boolean; readonly template?: string };
  readonly retrieval: { readonly scope: 'thread' | 'resource'; readonly instructions?: string };
}
export interface MemoryContextTurnRequest {
  readonly actorId: string;
  readonly threadId: string;
  readonly turnId: string;
  readonly activationVersion: string;
  readonly agentProfileVersion: string;
  readonly instructionsRef: { readonly id: string; readonly revision: string };
  readonly memoryPolicyRef: { readonly id: string; readonly revision: string };
}
export interface MemoryWriteRequest {
  readonly kind: 'observe' | 'reflect' | 'reconcile' | 'revise-authority' | 'purge-invalidated';
  readonly actorId: string;
  readonly conversationId: string;
  readonly operationId: string;
  readonly configurationRevision: string;
  readonly sourceRevision: string;
  readonly authorityRevision?: string;
}
export interface MemoryObservationView {
  readonly id: string;
  readonly generation: number;
  readonly observations: string;
  readonly updatedAt: string;
  readonly lastObservedAt: string | null;
  readonly bufferedObservations: unknown;
  readonly observationTokenCount: number;
}
export interface MemoryInspection {
  readonly conversationId: string;
  readonly resourceId: string;
  readonly configurationRevision: string;
  readonly current: MemoryObservationView | null;
  readonly history: readonly MemoryObservationView[];
  readonly workingMemory: string | null;
  readonly authorityRevision?: string;
  readonly workingMemoryOverride?: string | null;
  readonly quarantinedMessageIds?: readonly string[];
}
export interface MemoryMutationResult {
  readonly operationId: string;
  readonly configurationRevision: string;
  readonly sourceRevision: string;
  readonly observed: boolean;
  readonly reflected: boolean;
  readonly snapshot: MemoryInspection;
}
export interface MemoryPurgeResult {
  readonly authorityRevision: string;
  readonly observations: number;
  readonly contexts: number;
  readonly operations: number;
}
export class VictNativeMemoryError extends Error {
  constructor(
    readonly code:
      | 'VICT_MEMORY_AUTHORITY_CHANGED'
      | 'VICT_MEMORY_RETRYABLE'
      | 'VICT_MEMORY_SUPERSEDED'
      | 'VICT_MEMORY_CONFIG_INVALID'
      | 'VICT_MEMORY_SOURCE_CHANGED'
      | 'VICT_MEMORY_OPERATION_CONFLICT'
      | 'VICT_MEMORY_OUTCOME_UNKNOWN'
      | 'VICT_MEMORY_THREAD_UNAVAILABLE'
      | 'VICT_MEMORY_OPERATION_FAILED',
  ) {
    super(code);
    this.name = 'VictNativeMemoryError';
  }
}

function hash(value: unknown): string {
  // Native storage returns Date instances. Hash the persisted JSON projection,
  // including ISO timestamps, rather than passing class instances to the neutral canonicalizer.
  return createHash('sha256')
    .update(canonicalJson(JSON.parse(JSON.stringify(value))))
    .digest('hex');
}
function identifier(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !value.trim() || value.length > 1024)
    throw new VictNativeMemoryError('VICT_MEMORY_CONFIG_INVALID');
}
function closed(value: unknown, keys: readonly string[]): void {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    Reflect.ownKeys(value).some((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
      return typeof key !== 'string' || !keys.includes(key) || !('value' in descriptor);
    })
  )
    throw new VictNativeMemoryError('VICT_MEMORY_CONFIG_INVALID');
}
function captureConfig(value: MastraNativeMemoryConfig): MastraNativeMemoryConfig {
  try {
    closed(value, [
      'id',
      'revision',
      'modelProfile',
      'generationPolicy',
      'lastMessages',
      'observation',
      'reflection',
      'workingMemory',
      'retrieval',
    ]);
    closed(value.modelProfile, [
      'id',
      'revision',
      'routerModel',
      'provider',
      'providerCredentialVar',
    ]);
    closed(value.workingMemory, ['enabled', 'template']);
    closed(value.retrieval, ['scope', 'instructions']);
    if (value.observation) closed(value.observation, ['instruction', 'messageTokens']);
    if (value.reflection) closed(value.reflection, ['instruction', 'observationTokens']);
    const result = JSON.parse(JSON.stringify(value)) as MastraNativeMemoryConfig;
    if (
      result.lastMessages !== undefined &&
      result.lastMessages !== false &&
      (!Number.isInteger(result.lastMessages) || result.lastMessages < 1)
    )
      throw 0;
    identifier(result.id);
    identifier(result.revision);
    for (const field of ['id', 'revision', 'routerModel', 'provider'] as const)
      identifier(result.modelProfile[field]);
    if (result.modelProfile.providerCredentialVar !== undefined)
      identifier(result.modelProfile.providerCredentialVar);
    if (
      typeof result.workingMemory.enabled !== 'boolean' ||
      !['thread', 'resource'].includes(result.retrieval.scope)
    )
      throw 0;
    if (
      result.generationPolicy !== undefined &&
      !['native-defaults', 'provider-defaults'].includes(result.generationPolicy)
    )
      throw 0;
    for (const item of [result.observation?.messageTokens, result.reflection?.observationTokens])
      if (item !== undefined && (!Number.isFinite(item) || item <= 0)) throw 0;
    for (const item of [
      result.observation?.instruction,
      result.reflection?.instruction,
      result.workingMemory.template,
      result.retrieval.instructions,
    ])
      if (item !== undefined && typeof item !== 'string') throw 0;
    return result;
  } catch {
    throw new VictNativeMemoryError('VICT_MEMORY_CONFIG_INVALID');
  }
}
function safeModelFailure(cause?: unknown): Error {
  const error = new Error('VICT_MEMORY_MODEL_FAILED');
  error.name = 'VictMemoryModelError';
  try {
    if (cause && typeof cause === 'object') {
      const source = cause as Record<string, unknown>;
      if (source.name === 'AbortError') error.name = 'AbortError';
      for (const key of ['status', 'statusCode', 'code']) {
        const descriptor = Object.getOwnPropertyDescriptor(source, key);
        const value = descriptor && 'value' in descriptor ? descriptor.value : undefined;
        if (typeof value === 'number' && Number.isSafeInteger(value))
          Object.defineProperty(error, key, { value, enumerable: true });
      }
    }
  } catch {
    /* hostile error metadata is discarded */
  }
  error.stack = `${error.name}: VICT_MEMORY_MODEL_FAILED`;
  return error;
}
function safeModelStream(result: unknown): unknown {
  if (
    !result ||
    typeof result !== 'object' ||
    !('stream' in result) ||
    !(result.stream instanceof ReadableStream)
  )
    return result;
  const reader = result.stream.getReader();
  return {
    ...result,
    stream: new ReadableStream({
      async pull(controller) {
        try {
          const next = await reader.read();
          if (next.done) {
            controller.close();
            reader.releaseLock();
            return;
          }
          controller.enqueue(
            next.value?.type === 'error'
              ? { type: 'error', error: safeModelFailure(next.value.error) }
              : next.value,
          );
        } catch (error) {
          controller.error(safeModelFailure(error));
          reader.releaseLock();
        }
      },
      async cancel() {
        try {
          await reader.cancel();
        } catch {
          /* no raw provider error */
        }
      },
    }),
  };
}
function protectModel(model: object, providerDefaults: boolean): object {
  // Keep the supplied SDK model identity and context/tool/cancellation contract.
  // Only remove native OM's generation knobs when explicitly requested.
  const wrappers = new Map<PropertyKey, unknown>();
  // A separate proxy target permits a frozen SDK model without violating its
  // non-configurable method-property invariants.
  return new Proxy(Object.create(Object.getPrototypeOf(model)) as object, {
    has: (_target, key) => key in model,
    ownKeys: () => Reflect.ownKeys(model),
    getOwnPropertyDescriptor(_target, key) {
      const descriptor = Reflect.getOwnPropertyDescriptor(model, key);
      return descriptor ? { ...descriptor, configurable: true } : undefined;
    },
    get(_target, key) {
      const target = model;
      const value = Reflect.get(target, key, target);
      if ((key === 'doGenerate' || key === 'doStream') && typeof value === 'function') {
        if (!wrappers.has(key))
          wrappers.set(key, async (options: Record<string, unknown>) => {
            const input = { ...options };
            if (providerDefaults)
              for (const setting of [
                'temperature',
                'maxOutputTokens',
                'maxTokens',
                'topP',
                'topK',
                'frequencyPenalty',
                'presencePenalty',
                'stopSequences',
                'seed',
              ])
                delete input[setting];
            try {
              return safeModelStream(await value.call(target, input));
            } catch (error) {
              throw safeModelFailure(error);
            }
          });
        return wrappers.get(key);
      }
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
function view(record: ObservationalMemoryRecord): MemoryObservationView {
  return {
    id: record.id,
    generation: record.generationCount,
    observations: record.activeObservations,
    updatedAt: record.updatedAt.toISOString(),
    lastObservedAt: record.lastObservedAt?.toISOString() ?? null,
    bufferedObservations: JSON.parse(JSON.stringify(record.bufferedObservationChunks ?? [])),
    observationTokenCount: record.observationTokenCount,
  };
}

/**
 * Trusted server adapter for declared memory capabilities. The supplied governor
 * must authorize/execute the callback through VICT and retain its actual receipt.
 * Applications must not expose this object directly to clients or model tools.
 * Native internal agents run only within that governed operation, with one frozen
 * model/configuration and actor/thread/resource fences. No independent agent loop.
 */
export class MastraMemoryService {
  readonly configurationRevision: string;
  readonly #config: MastraNativeMemoryConfig;
  readonly #memory: Memory;
  readonly #nativeOptions: any;
  readonly #contextWithoutRecall: Memory;
  readonly #store: HostedPostgresMastraStore;
  readonly #actorId: string;
  readonly #resourceId: string;
  readonly #governedWrite: <T>(request: MemoryWriteRequest, effect: () => Promise<T>) => Promise<T>;

  constructor(options: {
    readonly store: HostedPostgresMastraStore;
    readonly actorId: string;
    readonly config: MastraNativeMemoryConfig;
    readonly modelFactory: MastraProductAgentConfig['modelFactory'];
    readonly governedWrite: <T>(
      request: MemoryWriteRequest,
      effect: () => Promise<T>,
    ) => Promise<T>;
  }) {
    identifier(options.actorId);
    if (
      !(options.store instanceof HostedPostgresMastraStore) ||
      options.store.memoryProfile === 'history' ||
      typeof options.governedWrite !== 'function' ||
      typeof options.modelFactory !== 'function'
    )
      throw new VictNativeMemoryError('VICT_MEMORY_CONFIG_INVALID');
    this.#config = captureConfig(options.config);
    this.#store = options.store;
    this.#actorId = options.actorId;
    this.#resourceId = mastraResourceIdForActor(options.actorId);
    this.#governedWrite = options.governedWrite;
    this.configurationRevision = hash({
      adapter:
        options.store.memoryProfile === 'native-thread-recoverable'
          ? 'vict.mastra-native-memory@4'
          : MASTRA_NATIVE_MEMORY_REVISION,
      runtimePackages: MASTRA_POSTGRES_PINNED_VERSIONS,
      config: this.#config,
    });
    Object.defineProperty(this, 'configurationRevision', { writable: false, configurable: false });
    const resolvedModel = options.modelFactory(Object.freeze({ ...this.#config.modelProfile }));
    if (!resolvedModel || typeof resolvedModel !== 'object')
      throw new VictNativeMemoryError('VICT_MEMORY_CONFIG_INVALID');
    const model = protectModel(
      resolvedModel,
      this.#config.generationPolicy === 'provider-defaults',
    );
    const nativeOptions = {
      storage: this.#store,
      options: {
        semanticRecall: false,
        ...(this.#config.lastMessages === undefined
          ? {}
          : { lastMessages: this.#config.lastMessages }),
        workingMemory:
          this.#config.workingMemory.template === undefined
            ? {
                enabled: this.#config.workingMemory.enabled,
                scope: 'resource',
                agentManaged: false,
                useStateSignals: false,
              }
            : {
                enabled: this.#config.workingMemory.enabled,
                scope: 'resource',
                agentManaged: false,
                useStateSignals: false,
                template: this.#config.workingMemory.template,
              },
        observationalMemory: {
          scope: 'thread',
          model: model as never,
          observation: {
            ...this.#config.observation,
            bufferTokens: false,
            manageWorkingMemory: this.#config.workingMemory.enabled,
          },
          reflection: this.#config.reflection,
          retrieval: { ...this.#config.retrieval, vector: false },
        },
      },
    };
    this.#nativeOptions = nativeOptions.options;
    this.#memory = new Memory(nativeOptions as never);
    this.#contextWithoutRecall = new Memory({
      ...nativeOptions,
      options: {
        ...nativeOptions.options,
        observationalMemory: { ...nativeOptions.options.observationalMemory, retrieval: false },
      },
    } as never);
    this.#memory.__setLogger(this.#store.safeLogger);
    this.#contextWithoutRecall.__setLogger(this.#store.safeLogger);
  }

  get #recoverable(): boolean {
    return this.#store.memoryProfile === 'native-thread-recoverable';
  }
  async #effectiveMemory<T>(
    conversationId: string,
    retrieval: boolean,
    work: (memory: Memory, source: NativeStageSource) => Promise<T>,
  ): Promise<T> {
    const source = await captureNativeStage(
      this.#store,
      mastraThreadIdForConversation(conversationId),
      this.#resourceId,
    );
    const stage = await openNativeStage(
      source,
      this.#store,
      (storage) =>
        new Memory({
          storage,
          options: {
            ...this.#nativeOptions,
            observationalMemory: {
              ...this.#nativeOptions.observationalMemory,
              retrieval: retrieval ? this.#nativeOptions.observationalMemory.retrieval : false,
            },
          },
        }),
    );
    try {
      const result = await work(stage.memory, source);
      if ((await this.#store.nativeAuthority()).revision !== source.authority.revision)
        throw new VictNativeMemoryError('VICT_MEMORY_AUTHORITY_CHANGED');
      return result;
    } finally {
      await stage.close();
    }
  }
  authority(conversationId: string) {
    return this.#read(conversationId, () => this.#store.nativeSourcePolicy());
  }
  async reviseAuthority(request: {
    conversationId: string;
    operationId: string;
    expectedRevision: string;
    revision: string;
    excludedMessageIds: readonly string[];
    correctedWorkingMemory: string | null;
  }) {
    closed(request, [
      'conversationId',
      'operationId',
      'expectedRevision',
      'revision',
      'excludedMessageIds',
      'correctedWorkingMemory',
    ]);
    for (const value of [
      request.conversationId,
      request.operationId,
      request.expectedRevision,
      request.revision,
    ])
      identifier(value);
    if (
      !this.#recoverable ||
      request.revision === request.expectedRevision ||
      !Array.isArray(request.excludedMessageIds) ||
      (request.correctedWorkingMemory !== null &&
        typeof request.correctedWorkingMemory !== 'string')
    )
      throw new VictNativeMemoryError('VICT_MEMORY_CONFIG_INVALID');
    const sourceIds = request.excludedMessageIds;
    if (
      Object.getPrototypeOf(sourceIds) !== Array.prototype ||
      Reflect.ownKeys(sourceIds).some((key) => {
        const descriptor = Object.getOwnPropertyDescriptor(sourceIds, key)!;
        return (
          typeof key !== 'string' ||
          (key !== 'length' && !/^(0|[1-9][0-9]*)$/.test(key)) ||
          !('value' in descriptor)
        );
      })
    )
      throw new VictNativeMemoryError('VICT_MEMORY_CONFIG_INVALID');
    const captured = {
      conversationId: request.conversationId,
      operationId: request.operationId,
      expectedRevision: request.expectedRevision,
      revision: request.revision,
      excludedMessageIds: [...sourceIds],
      correctedWorkingMemory: request.correctedWorkingMemory,
    };
    if (
      captured.excludedMessageIds.some((id) => typeof id !== 'string' || !id) ||
      new Set(captured.excludedMessageIds).size !== captured.excludedMessageIds.length
    )
      throw new VictNativeMemoryError('VICT_MEMORY_CONFIG_INVALID');
    await this.#read(captured.conversationId, async () => undefined);
    const digest = hash(captured);
    let invoked = false;
    return this.#governedWrite(
      Object.freeze({
        kind: 'revise-authority',
        actorId: this.#actorId,
        conversationId: captured.conversationId,
        operationId: captured.operationId,
        configurationRevision: this.configurationRevision,
        sourceRevision: digest,
        authorityRevision: captured.expectedRevision,
      }),
      async () => {
        if (invoked) throw new VictNativeMemoryError('VICT_MEMORY_OPERATION_CONFLICT');
        invoked = true;
        return this.#store.withNativeAuthority(
          mastraThreadIdForConversation(captured.conversationId),
          this.#resourceId,
          () => this.#store.reviseNativeAuthority({ ...captured, requestDigest: digest }),
        );
      },
    );
  }
  async #ownedThread(conversationId: string): Promise<string> {
    identifier(conversationId);
    const threadId = mastraThreadIdForConversation(conversationId);
    const thread = await this.#memory.getThreadById({ threadId, resourceId: this.#resourceId });
    if (!thread || thread.resourceId !== this.#resourceId)
      throw new VictNativeMemoryError('VICT_MEMORY_THREAD_UNAVAILABLE');
    return threadId;
  }
  async #read<T>(conversationId: string, work: (threadId: string) => Promise<T>): Promise<T> {
    identifier(conversationId);
    return this.#store.readNativeMemory(
      mastraThreadIdForConversation(conversationId),
      this.#resourceId,
      async () => work(await this.#ownedThread(conversationId)),
    );
  }
  async #snapshot(conversationId: string): Promise<MemoryInspection> {
    const threadId = await this.#ownedThread(conversationId);
    if (this.#recoverable) {
      const source = await captureNativeStage(this.#store, threadId, this.#resourceId);
      return {
        conversationId,
        resourceId: this.#resourceId,
        configurationRevision: this.configurationRevision,
        current: source.observations[0] ? view(source.observations[0]) : null,
        history: source.observations.map(view),
        workingMemory: source.resource.workingMemory ?? null,
        authorityRevision: source.authority.revision,
        workingMemoryOverride: source.authority.correctedWorkingMemory,
        quarantinedMessageIds: source.quarantinedMessageIds,
      };
    }
    const domain = (await this.#store.getStore('memory'))!;
    const current = await domain.getObservationalMemory(threadId, this.#resourceId);
    const history = await domain.getObservationalMemoryHistory(threadId, this.#resourceId);
    return {
      conversationId,
      resourceId: this.#resourceId,
      configurationRevision: this.configurationRevision,
      current: current ? view(current) : null,
      history: history.map(view),
      workingMemory: await this.#memory.getWorkingMemory({
        threadId,
        resourceId: this.#resourceId,
      }),
    };
  }
  inspect(conversationId: string): Promise<MemoryInspection> {
    return this.#read(conversationId, () => this.#snapshot(conversationId));
  }
  recall(options: { conversationId: string; page?: number; perPage?: number }) {
    if (
      !Number.isInteger(options.page ?? 0) ||
      (options.page ?? 0) < 0 ||
      !Number.isInteger(options.perPage ?? 50) ||
      (options.perPage ?? 50) < 1 ||
      (options.perPage ?? 50) > 1000
    )
      throw new VictNativeMemoryError('VICT_MEMORY_CONFIG_INVALID');
    return this.#read(options.conversationId, (threadId) =>
      this.#recoverable
        ? this.#effectiveMemory(options.conversationId, false, (memory) =>
            memory.recall({
              threadId,
              resourceId: this.#resourceId,
              page: options.page ?? 0,
              perPage: options.perPage ?? 50,
              orderBy: { field: 'createdAt', direction: 'ASC' },
            }),
          )
        : this.#memory.recall({
            threadId,
            resourceId: this.#resourceId,
            page: options.page ?? 0,
            perPage: options.perPage ?? 50,
            orderBy: { field: 'createdAt', direction: 'ASC' },
          }),
    );
  }
  /** Browse the owner's other threads. Product-level subsets (for example projects) are selected by the caller. */
  listThreads(options: { conversationId: string; page?: number; perPage?: number }) {
    if (
      !Number.isInteger(options.page ?? 0) ||
      (options.page ?? 0) < 0 ||
      !Number.isInteger(options.perPage ?? 50) ||
      (options.perPage ?? 50) < 1 ||
      (options.perPage ?? 50) > 1000
    )
      throw new VictNativeMemoryError('VICT_MEMORY_CONFIG_INVALID');
    return this.#read(options.conversationId, () =>
      this.#memory.listThreads({
        filter: { resourceId: this.#resourceId },
        page: options.page ?? 0,
        perPage: options.perPage ?? 50,
      }),
    );
  }
  context(conversationId: string) {
    return this.#read(conversationId, (threadId) =>
      this.#recoverable
        ? this.#effectiveMemory(conversationId, false, (memory) =>
            memory.getContext({ threadId, resourceId: this.#resourceId }),
          )
        : this.#memory.getContext({ threadId, resourceId: this.#resourceId }),
    );
  }
  createSourceRecallCapability(options: {
    revision: string;
    permissions: readonly string[];
    access: NativeRecallAccessPolicy;
  }) {
    return createNativeRecallDefinition({
      owner: this,
      actorId: this.#actorId,
      configurationRevision: this.configurationRevision,
      scope: this.#config.retrieval.scope,
      nativeMemory: this.#memory,
      logger: this.#store.safeLogger,
      sourcePolicy: this.#recoverable ? () => this.#store.nativeSourcePolicy() : undefined,
      domain: async () => (await this.#store.getStore('memory'))!,
      read: (conversationId, work) => this.#read(conversationId, work),
      revision: options.revision,
      permissions: options.permissions,
      access: options.access,
    });
  }
  /** Bind a chat activation to this exact native policy and infrastructure. */
  bindContext(
    store: HostedPostgresMastraStore,
    binding: { id: string; revision: string },
    recallTool?: unknown,
  ): Readonly<{
    authorizesActor(actorId: string): boolean;
    select(
      request: MemoryContextTurnRequest,
    ): Promise<{ systemMessage: string | undefined; context: readonly unknown[] }>;
  }> {
    if (
      store !== this.#store ||
      !['native-thread-context', 'native-thread-recoverable'].includes(store.memoryProfile) ||
      binding.id !== this.#config.id ||
      binding.revision !== this.configurationRevision
    )
      throw new VictNativeMemoryError('VICT_MEMORY_CONFIG_INVALID');
    const sourceRecall = nativeRecallToolBinding(recallTool, this);
    return Object.freeze({
      authorizesActor: (actorId: string) => actorId === this.#actorId,
      select: async (request: MemoryContextTurnRequest) => {
        identifier(request.turnId);
        for (const value of [
          request.activationVersion,
          request.agentProfileVersion,
          request.instructionsRef?.id,
          request.instructionsRef?.revision,
          request.memoryPolicyRef?.id,
          request.memoryPolicyRef?.revision,
        ])
          identifier(value);
        if (request.actorId !== this.#actorId || !request.threadId.startsWith('vict-conv-'))
          throw new VictNativeMemoryError('VICT_MEMORY_THREAD_UNAVAILABLE');
        const conversationId = request.threadId.slice('vict-conv-'.length);
        await this.#ownedThread(conversationId);
        let authorityRevision: string | undefined;
        const selected = this.#recoverable
          ? await this.#effectiveMemory(conversationId, !!sourceRecall, async (memory, source) => {
              authorityRevision = source.authority.revision;
              return memory.getContext({
                threadId: request.threadId,
                resourceId: this.#resourceId,
              });
            })
          : await (sourceRecall ? this.#memory : this.#contextWithoutRecall).getContext({
              threadId: request.threadId,
              resourceId: this.#resourceId,
            });
        // Reasoning parts remain excluded from public inspection and from the additional context.
        const messages = selected.messages.map((message) => ({
          ...message,
          content: {
            ...message.content,
            parts: message.content.parts.filter((part) => part.type !== 'reasoning'),
          },
        }));
        const context = convertMessages(messages).to('AIV5.Model');
        const continuation = selected.continuationMessage;
        if (continuation) context.push(...convertMessages([continuation]).to('AIV5.Model'));
        const payload = {
          schema: 'vict.mastra-selected-context@1',
          scope: 'memory-additions',
          stage: 'selected-before-call',
          activationVersion: request.activationVersion,
          agentProfileVersion: request.agentProfileVersion,
          instructionsRef: {
            id: request.instructionsRef.id,
            revision: request.instructionsRef.revision,
          },
          memoryPolicyRef: {
            id: request.memoryPolicyRef.id,
            revision: request.memoryPolicyRef.revision,
          },
          retrievalTools: sourceRecall ? 'governed-native' : 'disabled',
          recallAccessPolicy: sourceRecall?.access ?? null,
          configurationRevision: this.configurationRevision,
          ...(authorityRevision === undefined ? {} : { authorityRevision }),
          sourceMessageIds: messages.map((message) => message.id),
          observationId: selected.omRecord?.id ?? null,
          observationGeneration: selected.omRecord?.generationCount ?? null,
          systemMessage: selected.systemMessage ?? null,
          context: JSON.parse(
            JSON.stringify(context, (key, value) =>
              [
                'providerOptions',
                'providerMetadata',
                'experimental_providerMetadata',
                'reasoning',
                'reasoningText',
              ].includes(key)
                ? undefined
                : value,
            ),
          ),
          omittedFields: [
            'reasoning',
            'providerOptions',
            'providerMetadata',
            'activationInstructions',
            'currentInput',
            'toolDefinitions',
            'laterToolSteps',
          ],
        };
        await this.#store.nativeContextRecord({
          operation: 'save',
          turnId: request.turnId,
          digest: hash(payload),
          payload,
          authorityRevision,
        });
        return { systemMessage: selected.systemMessage, context };
      },
    });
  }
  selectedContext(conversationId: string, turnId: string) {
    identifier(turnId);
    return this.#read(conversationId, async () => {
      const record = await this.#store.nativeContextRecord({ operation: 'get', turnId });
      if (
        this.#recoverable &&
        record &&
        (record.payload as any)?.authorityRevision !==
          (await this.#store.nativeAuthority()).revision
      )
        return {
          ...record,
          payload: {
            schema: 'vict.mastra-selected-context@1',
            scope: 'memory-additions',
            stage: 'invalidated-by-authority-revision',
          },
        };
      return record;
    });
  }
  operation(conversationId: string, operationId: string) {
    identifier(operationId);
    return this.#read(conversationId, async (threadId) => {
      const row = this.#recoverable
        ? await this.#store.nativeRecoveryRecord({ operation: 'get', operationId })
        : await this.#store.nativeMemoryJournal({ operation: 'get', operationId });
      if (row && row.thread_id !== threadId)
        throw new VictNativeMemoryError('VICT_MEMORY_OPERATION_CONFLICT');
      if (
        this.#recoverable &&
        row &&
        row.authority_revision !== (await this.#store.nativeAuthority()).revision
      )
        return { ...row, status: 'superseded', checkpoint: null, result: null };
      return row;
    });
  }
  observe(request: {
    conversationId: string;
    operationId: string;
    authorityRevision?: string;
  }): Promise<MemoryMutationResult> {
    return this.#recoverable
      ? this.#recoverableMutate('observe', request)
      : this.#mutate('observe', request);
  }
  reflect(request: {
    conversationId: string;
    operationId: string;
    authorityRevision?: string;
  }): Promise<MemoryMutationResult> {
    return this.#recoverable
      ? this.#recoverableMutate('reflect', request)
      : this.#mutate('reflect', request);
  }
  async #messages(threadId: string): Promise<MastraDBMessage[]> {
    return (await this.#store.getStore('memory'))!
      .listMessages({
        threadId,
        resourceId: this.#resourceId,
        perPage: false,
        orderBy: { field: 'createdAt', direction: 'ASC' },
      })
      .then((result) => result.messages);
  }
  async #sourceRevision(threadId: string, kind: 'observe' | 'reflect'): Promise<string> {
    const domain = (await this.#store.getStore('memory'))!;
    const record = await domain.getObservationalMemory(threadId, this.#resourceId);
    const resource = await domain.getResourceById({ resourceId: this.#resourceId });
    return hash({
      messages: await this.#messages(threadId),
      observations: record
        ? {
            id: record.id,
            generation: record.generationCount,
            observations: record.activeObservations,
          }
        : null,
      workingMemory: resource?.workingMemory ?? null,
      kind,
    });
  }
  async purgeInvalidated(request: {
    conversationId: string;
    operationId: string;
    authorityRevision: string;
  }): Promise<MemoryPurgeResult> {
    closed(request, ['conversationId', 'operationId', 'authorityRevision']);
    for (const value of Object.values(request)) identifier(value);
    if (!this.#recoverable) throw new VictNativeMemoryError('VICT_MEMORY_CONFIG_INVALID');
    const captured = {
      conversationId: request.conversationId,
      operationId: request.operationId,
      authorityRevision: request.authorityRevision,
    };
    await this.#read(captured.conversationId, async () => undefined);
    const digest = hash({
      ...captured,
      kind: 'purge-invalidated',
      configurationRevision: this.configurationRevision,
    });
    let invoked = false;
    return this.#governedWrite(
      {
        kind: 'purge-invalidated',
        actorId: this.#actorId,
        ...captured,
        configurationRevision: this.configurationRevision,
        sourceRevision: digest,
      },
      async () => {
        if (invoked) throw new VictNativeMemoryError('VICT_MEMORY_OPERATION_CONFLICT');
        invoked = true;
        return this.#store.withNativeMemory(
          mastraThreadIdForConversation(captured.conversationId),
          this.#resourceId,
          () =>
            this.#store.nativeAtomic(captured.authorityRevision, async () => {
              const prior = await this.#store.nativeRecoveryRecord({
                operation: 'get',
                operationId: captured.operationId,
              });
              if (prior) {
                if (prior.request_digest !== digest)
                  throw new VictNativeMemoryError('VICT_MEMORY_OPERATION_CONFLICT');
                if (prior.status === 'completed')
                  return prior.result as unknown as MemoryPurgeResult;
                throw new VictNativeMemoryError('VICT_MEMORY_OUTCOME_UNKNOWN');
              }
              await this.#store.nativeRecoveryRecord({
                operation: 'claim',
                operationId: captured.operationId,
                requestDigest: digest,
                sourceDigest: digest,
                authorityRevision: captured.authorityRevision,
                configurationRevision: this.configurationRevision,
                kind: 'purge-invalidated',
              });
              const counts = await this.#store.purgeNativeInvalidated(captured.authorityRevision);
              const result = { authorityRevision: captured.authorityRevision, ...counts };
              await this.#store.nativeRecoveryRecord({
                operation: 'update',
                operationId: captured.operationId,
                status: 'completed',
                result,
              });
              return result;
            }),
        );
      },
    );
  }
  async #publishRecovery(
    conversationId: string,
    row: Record<string, unknown>,
  ): Promise<MemoryMutationResult> {
    const authorityRevision = row.authority_revision as string,
      threadId = mastraThreadIdForConversation(conversationId);
    const checkpoint = row.checkpoint as unknown as NativeStageCheckpoint;
    if (!checkpoint) throw new VictNativeMemoryError('VICT_MEMORY_OUTCOME_UNKNOWN');
    return this.#store.nativeAtomic(authorityRevision, async () => {
      const source = await captureNativeStage(this.#store, threadId, this.#resourceId);
      if (source.digest !== row.source_digest)
        throw new VictNativeMemoryError('VICT_MEMORY_SOURCE_CHANGED');
      const domain = (await this.#store.getStore('memory'))!;
      await domain.clearObservationalMemory(threadId, this.#resourceId);
      for (const observation of [...checkpoint.observations].reverse())
        await domain.insertObservationalMemoryRecord(restoreObservation(observation));
      const resource = await domain.getResourceById({ resourceId: this.#resourceId });
      if (resource)
        await domain.updateResource({
          resourceId: this.#resourceId,
          workingMemory: checkpoint.workingMemory as never,
        });
      else
        await domain.saveResource({
          resource: {
            id: this.#resourceId,
            metadata: {},
            createdAt: new Date(),
            updatedAt: new Date(),
            workingMemory: checkpoint.workingMemory ?? undefined,
          },
        });
      await this.#store.markNativePublication(authorityRevision);
      const output: MemoryMutationResult = {
        operationId: row.operation_id as string,
        configurationRevision: this.configurationRevision,
        sourceRevision: row.source_digest as string,
        observed: checkpoint.observed,
        reflected: checkpoint.reflected,
        snapshot: await this.#snapshot(conversationId),
      };
      await this.#store.nativeRecoveryRecord({
        operation: 'update',
        operationId: output.operationId,
        status: 'completed',
        result: output,
        event: { name: 'published', at: new Date().toISOString() },
      });
      return output;
    });
  }
  async #recoverableMutate(
    kind: 'observe' | 'reflect',
    request: { conversationId: string; operationId: string; authorityRevision?: string },
  ): Promise<MemoryMutationResult> {
    closed(request, ['conversationId', 'operationId', 'authorityRevision']);
    for (const value of [request.conversationId, request.operationId, request.authorityRevision])
      identifier(value);
    const captured = {
      conversationId: request.conversationId,
      operationId: request.operationId,
      authorityRevision: request.authorityRevision!,
    };
    const requestDigest = hash({
      ...captured,
      kind,
      configurationRevision: this.configurationRevision,
    });
    const prepared = await this.#read(captured.conversationId, async (threadId) => {
      const source = await captureNativeStage(this.#store, threadId, this.#resourceId);
      if (source.authority.revision !== captured.authorityRevision)
        throw new VictNativeMemoryError('VICT_MEMORY_AUTHORITY_CHANGED');
      const row = await this.#store.nativeRecoveryRecord({
        operation: 'get',
        operationId: captured.operationId,
      });
      if (row && row.request_digest !== requestDigest)
        throw new VictNativeMemoryError('VICT_MEMORY_OPERATION_CONFLICT');
      if (row?.status === 'completed')
        return { source, result: row.result as unknown as MemoryMutationResult };
      if (row?.status === 'running') throw new VictNativeMemoryError('VICT_MEMORY_OUTCOME_UNKNOWN');
      if (row?.status === 'superseded') throw new VictNativeMemoryError('VICT_MEMORY_SUPERSEDED');
      return { source };
    });
    if (prepared.result) return prepared.result;
    let invoked = false;
    return this.#governedWrite(
      Object.freeze({
        kind,
        actorId: this.#actorId,
        ...captured,
        configurationRevision: this.configurationRevision,
        sourceRevision: prepared.source.digest,
      }),
      async () => {
        if (invoked) throw new VictNativeMemoryError('VICT_MEMORY_OPERATION_CONFLICT');
        invoked = true;
        return this.#store.withNativeMemory(
          mastraThreadIdForConversation(captured.conversationId),
          this.#resourceId,
          async () => {
            const source = await captureNativeStage(
              this.#store,
              mastraThreadIdForConversation(captured.conversationId),
              this.#resourceId,
            );
            if (source.authority.revision !== captured.authorityRevision)
              throw new VictNativeMemoryError('VICT_MEMORY_AUTHORITY_CHANGED');
            if (source.digest !== prepared.source.digest)
              throw new VictNativeMemoryError('VICT_MEMORY_SOURCE_CHANGED');
            let row = await this.#store.nativeRecoveryRecord({
              operation: 'get',
              operationId: captured.operationId,
            });
            if (row) {
              if (row.request_digest !== requestDigest)
                throw new VictNativeMemoryError('VICT_MEMORY_OPERATION_CONFLICT');
              if (row.status === 'completed') return row.result as unknown as MemoryMutationResult;
              if (row.status === 'prepared')
                return this.#publishRecovery(captured.conversationId, row);
              if (row.status !== 'retryable')
                throw new VictNativeMemoryError('VICT_MEMORY_OUTCOME_UNKNOWN');
              if (row.source_digest !== source.digest)
                throw new VictNativeMemoryError('VICT_MEMORY_SOURCE_CHANGED');
              await this.#store.nativeRecoveryRecord({
                operation: 'update',
                operationId: captured.operationId,
                status: 'running',
              });
            } else
              row = await this.#store.nativeRecoveryRecord({
                operation: 'claim',
                operationId: captured.operationId,
                requestDigest,
                sourceDigest: source.digest,
                authorityRevision: captured.authorityRevision,
                configurationRevision: this.configurationRevision,
                kind,
              });
            const event = (name: string) =>
              this.#store
                .nativeRecoveryRecord({
                  operation: 'update',
                  operationId: captured.operationId,
                  event: { name, at: new Date().toISOString() },
                })
                .then(() => undefined);
            let staged: Awaited<ReturnType<typeof openNativeStage>> | undefined;
            let checkpointSaved = false;
            try {
              staged = await openNativeStage(
                source,
                this.#store,
                (storage) =>
                  new Memory({
                    storage,
                    options: {
                      ...this.#nativeOptions,
                      observationalMemory: {
                        ...this.#nativeOptions.observationalMemory,
                        observation: {
                          ...this.#nativeOptions.observationalMemory.observation,
                          manageWorkingMemory:
                            this.#config.workingMemory.enabled &&
                            source.authority.correctedWorkingMemory === null,
                        },
                      },
                    },
                  }),
              );
              const engine = await staged.memory.omEngine;
              if (!engine) throw new VictNativeMemoryError('VICT_MEMORY_CONFIG_INVALID');
              let failed = false;
              await event(`${kind}-started`);
              const threadId = source.thread.id;
              const before = await engine.getRecord(threadId, this.#resourceId);
              const result =
                kind === 'observe'
                  ? await engine.observe({
                      threadId,
                      resourceId: this.#resourceId,
                      hooks: {
                        onObservationStart: () => event('observer-started'),
                        onObservationEnd: (info) => {
                          failed ||= !!info.error;
                          return event(info.error ? 'observer-failed' : 'observer-completed');
                        },
                        onReflectionStart: () => event('reflector-started'),
                        onReflectionEnd: (info) => {
                          failed ||= !!info.error;
                          return event(info.error ? 'reflector-failed' : 'reflector-completed');
                        },
                      },
                    })
                  : await engine.reflect(threadId, this.#resourceId);
              await staged.memory.settled();
              if (kind === 'reflect' && !result.reflected && before?.activeObservations.trim())
                failed = true;
              if (failed) throw new VictNativeMemoryError('VICT_MEMORY_OPERATION_FAILED');
              const checkpoint = await captureStageCheckpoint(
                staged.domain,
                threadId,
                this.#resourceId,
                {
                  observed: 'observed' in result ? result.observed : false,
                  reflected: result.reflected,
                },
              );
              await this.#store.nativeAtomic(captured.authorityRevision, async () => {
                row = await this.#store.nativeRecoveryRecord({
                  operation: 'update',
                  operationId: captured.operationId,
                  status: 'prepared',
                  checkpoint,
                  event: { name: 'prepared', at: new Date().toISOString() },
                });
              });
              checkpointSaved = true;
              return await this.#publishRecovery(captured.conversationId, row!);
            } catch {
              // A lost checkpoint/publication acknowledgment is resolved from durable state;
              // never demote a committed result or repeat an already-prepared model call.
              const durable = await this.#store
                .nativeRecoveryRecord({ operation: 'get', operationId: captured.operationId })
                .catch(() => null);
              if (durable?.status === 'completed')
                return durable.result as unknown as MemoryMutationResult;
              checkpointSaved ||= durable?.status === 'prepared';
              const authority = await this.#store.nativeAuthority().catch(() => null);
              const superseded = authority?.revision !== captured.authorityRevision;
              await this.#store
                .nativeRecoveryRecord({
                  operation: 'update',
                  operationId: captured.operationId,
                  status: superseded ? 'superseded' : checkpointSaved ? 'prepared' : 'retryable',
                  event: {
                    name: superseded
                      ? 'authority-invalidated'
                      : checkpointSaved
                        ? 'publication-pending'
                        : 'stage-failed',
                    at: new Date().toISOString(),
                  },
                })
                .catch(() => undefined);
              throw new VictNativeMemoryError(
                superseded
                  ? 'VICT_MEMORY_AUTHORITY_CHANGED'
                  : checkpointSaved
                    ? 'VICT_MEMORY_OUTCOME_UNKNOWN'
                    : 'VICT_MEMORY_RETRYABLE',
              );
            } finally {
              await staged?.close();
            }
          },
        );
      },
    );
  }
  async reconcile(request: {
    conversationId: string;
    operationId: string;
    authorityRevision: string;
  }): Promise<{
    disposition: 'completed' | 'retryable' | 'superseded';
    result?: MemoryMutationResult;
  }> {
    closed(request, ['conversationId', 'operationId', 'authorityRevision']);
    for (const value of Object.values(request)) identifier(value);
    if (!this.#recoverable) throw new VictNativeMemoryError('VICT_MEMORY_CONFIG_INVALID');
    const captured = {
      conversationId: request.conversationId,
      operationId: request.operationId,
      authorityRevision: request.authorityRevision,
    };
    const row = await this.#read(captured.conversationId, () =>
      this.#store.nativeRecoveryRecord({ operation: 'get', operationId: captured.operationId }),
    );
    if (
      !row ||
      row.configuration_revision !== this.configurationRevision ||
      row.thread_id !== mastraThreadIdForConversation(captured.conversationId) ||
      row.authority_revision !== captured.authorityRevision
    )
      throw new VictNativeMemoryError('VICT_MEMORY_OPERATION_CONFLICT');
    let invoked = false;
    return this.#governedWrite(
      {
        kind: 'reconcile',
        actorId: this.#actorId,
        ...captured,
        configurationRevision: this.configurationRevision,
        sourceRevision: row.source_digest as string,
      },
      async () => {
        if (invoked) throw new VictNativeMemoryError('VICT_MEMORY_OPERATION_CONFLICT');
        invoked = true;
        return this.#store.withNativeMemory(
          mastraThreadIdForConversation(captured.conversationId),
          this.#resourceId,
          async () => {
            const current = await this.#store.nativeRecoveryRecord({
              operation: 'get',
              operationId: captured.operationId,
            });
            if (!current || current.request_digest !== row.request_digest)
              throw new VictNativeMemoryError('VICT_MEMORY_OPERATION_CONFLICT');
            const source = await captureNativeStage(
              this.#store,
              mastraThreadIdForConversation(captured.conversationId),
              this.#resourceId,
            );
            if (
              source.authority.revision !== captured.authorityRevision ||
              current.authority_revision !== captured.authorityRevision ||
              (current.status !== 'completed' && current.source_digest !== source.digest)
            ) {
              await this.#store.nativeRecoveryRecord({
                operation: 'update',
                operationId: captured.operationId,
                status: 'superseded',
              });
              return { disposition: 'superseded' };
            }
            if (current.status === 'completed')
              return {
                disposition: 'completed',
                result: current.result as unknown as MemoryMutationResult,
              };
            if (current.status === 'prepared')
              return {
                disposition: 'completed',
                result: await this.#publishRecovery(captured.conversationId, current),
              };
            if (current.status === 'superseded') return { disposition: 'superseded' };
            await this.#store.nativeRecoveryRecord({
              operation: 'update',
              operationId: captured.operationId,
              status: 'retryable',
              event: { name: 'abandoned-stage-reconciled', at: new Date().toISOString() },
            });
            return { disposition: 'retryable' };
          },
        );
      },
    );
  }
  async #mutate(
    kind: 'observe' | 'reflect',
    request: { conversationId: string; operationId: string },
  ): Promise<MemoryMutationResult> {
    closed(request, ['conversationId', 'operationId']);
    identifier(request.conversationId);
    identifier(request.operationId);
    const requestDigest = hash({
      kind,
      conversationId: request.conversationId,
      configurationRevision: this.configurationRevision,
    });
    const prepared = await this.#read(request.conversationId, async (threadId) => {
      const existing = await this.#store.nativeMemoryJournal({
        operation: 'get',
        operationId: request.operationId,
      });
      if (existing) {
        if (existing.request_digest !== requestDigest || existing.thread_id !== threadId)
          throw new VictNativeMemoryError('VICT_MEMORY_OPERATION_CONFLICT');
        if (existing.status !== 'completed')
          throw new VictNativeMemoryError('VICT_MEMORY_OUTCOME_UNKNOWN');
        return {
          result: existing.result as unknown as MemoryMutationResult,
          sourceRevision: existing.source_digest as string,
        };
      }
      return { sourceRevision: await this.#sourceRevision(threadId, kind) };
    });
    if (prepared.result) return prepared.result;
    const writeRequest: MemoryWriteRequest = Object.freeze({
      kind,
      actorId: this.#actorId,
      conversationId: request.conversationId,
      operationId: request.operationId,
      configurationRevision: this.configurationRevision,
      sourceRevision: prepared.sourceRevision,
    });
    let invoked = false;
    return this.#governedWrite(writeRequest, async () => {
      if (invoked) throw new VictNativeMemoryError('VICT_MEMORY_OPERATION_CONFLICT');
      invoked = true;
      return this.#store.withNativeMemory(
        mastraThreadIdForConversation(request.conversationId),
        this.#resourceId,
        async () => {
          const threadId = await this.#ownedThread(request.conversationId);
          const existing = await this.#store.nativeMemoryJournal({
            operation: 'get',
            operationId: request.operationId,
          });
          if (existing) {
            if (existing.request_digest !== requestDigest)
              throw new VictNativeMemoryError('VICT_MEMORY_OPERATION_CONFLICT');
            if (existing.status === 'completed')
              return existing.result as unknown as MemoryMutationResult;
            throw new VictNativeMemoryError('VICT_MEMORY_OUTCOME_UNKNOWN');
          }
          if ((await this.#sourceRevision(threadId, kind)) !== prepared.sourceRevision)
            throw new VictNativeMemoryError('VICT_MEMORY_SOURCE_CHANGED');
          await this.#store.nativeMemoryJournal({
            operation: 'claim',
            operationId: request.operationId,
            requestDigest,
            sourceDigest: prepared.sourceRevision,
          });
          const event = (name: string) =>
            this.#store
              .nativeMemoryJournal({
                operation: 'event',
                operationId: request.operationId,
                event: { name, at: new Date().toISOString() },
              })
              .then(() => undefined);
          let failed = false;
          try {
            const engine = await this.#memory.omEngine;
            if (!engine) throw new VictNativeMemoryError('VICT_MEMORY_CONFIG_INVALID');
            await event(`${kind}-started`);
            const before = await engine.getRecord(threadId, this.#resourceId);
            const result =
              kind === 'observe'
                ? await engine.observe({
                    threadId,
                    resourceId: this.#resourceId,
                    hooks: {
                      onObservationStart: () => event('observer-started'),
                      onObservationEnd: (info) => {
                        failed ||= !!info.error;
                        return event(info.error ? 'observer-failed' : 'observer-completed');
                      },
                      onReflectionStart: () => event('reflector-started'),
                      onReflectionEnd: (info) => {
                        failed ||= !!info.error;
                        return event(info.error ? 'reflector-failed' : 'reflector-completed');
                      },
                    },
                  })
                : await engine.reflect(threadId, this.#resourceId);
            await this.#memory.settled();
            if (kind === 'reflect' && !result.reflected && before?.activeObservations.trim())
              failed = true;
            if (failed) throw new VictNativeMemoryError('VICT_MEMORY_OPERATION_FAILED');
            const output: MemoryMutationResult = {
              operationId: request.operationId,
              configurationRevision: this.configurationRevision,
              sourceRevision: prepared.sourceRevision,
              observed: 'observed' in result ? result.observed : false,
              reflected: result.reflected,
              snapshot: await this.#snapshot(request.conversationId),
            };
            await event(`${kind}-completed`);
            await this.#store.nativeMemoryJournal({
              operation: 'complete',
              operationId: request.operationId,
              result: output,
            });
            return output;
          } catch {
            await event(`${kind}-failed`).catch(() => undefined);
            await this.#store
              .nativeMemoryJournal({ operation: 'uncertain', operationId: request.operationId })
              .catch(() => undefined);
            throw new VictNativeMemoryError('VICT_MEMORY_OPERATION_FAILED');
          }
        },
      );
    });
  }
}
