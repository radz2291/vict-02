import { capabilityInvokeDerivesFrom } from '@victframework/runtime';
import { Memory } from '@mastra/memory';
import { MastraCompositeStore } from '@mastra/core/storage';
import type { IMastraLogger } from '@mastra/core/logger';
import type { MemoryStorage } from '@mastra/core/storage';
import type { MastraDBMessage } from '@mastra/core/agent';
import type { CapabilityDefinition } from '@victframework/sdk';
import { defineContract } from '@victframework/contracts';
import { captureControlRecord } from './control-envelope.js';
import { currentMemoryReadTurnScope } from './tool-bridge.js';

/** Host-owned authorization policy, separate from model input and product grouping. */
export interface NativeRecallAccessPolicy {
  readonly id: string;
  readonly revision: string;
  allows(input: {
    readonly actorId: string;
    readonly sourceConversationId: string;
    readonly targetConversationId: string;
  }): boolean | Promise<boolean>;
}
interface RecallBinding {
  owner: object;
  invoke: Function;
  revision: string;
  access: { id: string; revision: string };
}
const declarations = new WeakMap<Function, RecallBinding>();
const tools = new WeakMap<object, RecallBinding>();
export function markNativeRecallBridge(tool: object, definition: CapabilityDefinition): void {
  const binding = definition.input && declarations.get(definition.input.parse);
  if (
    binding &&
    capabilityInvokeDerivesFrom(definition.invoke, binding.invoke) &&
    definition.id === 'recall' &&
    definition.revision === binding.revision &&
    definition.effect === 'read'
  )
    tools.set(tool, binding);
}
export function nativeRecallToolBinding(
  tool: unknown,
  owner?: object,
): Readonly<RecallBinding> | undefined {
  if (!tool || typeof tool !== 'object') return undefined;
  const binding = tools.get(tool);
  return binding && (owner === undefined || binding.owner === owner) ? binding : undefined;
}
function unavailable(): Error {
  return new Error('VICT_MEMORY_SOURCE_UNAVAILABLE');
}
function identifier(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !value.trim()) throw unavailable();
}
function safePart(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(safePart);
  const record = value as Record<string, unknown>;
  if (record.type === 'reasoning') return { type: 'text', text: '[Private reasoning omitted]' };
  return Object.fromEntries(
    Object.entries(record)
      .filter(
        ([key]) =>
          ![
            'reasoning',
            'reasoningText',
            'providerMetadata',
            'providerOptions',
            'experimental_providerMetadata',
          ].includes(key),
      )
      .map(([key, item]) => [key, safePart(item)]),
  );
}
function safeMessage(message: MastraDBMessage): MastraDBMessage {
  return { ...message, content: safePart(message.content) as MastraDBMessage['content'] };
}
/** Internal public-SDK composition. The consuming app receives only the VICT definition. */
export function createNativeRecallDefinition(options: {
  owner: object;
  actorId: string;
  configurationRevision: string;
  scope: 'thread' | 'resource';
  nativeMemory: Memory;
  logger: IMastraLogger;
  sourcePolicy?: () => Promise<{
    revision: string;
    excludedMessageIds: readonly string[];
    quarantinedMessageIds?: readonly string[];
  }>;
  domain: () => Promise<MemoryStorage>;
  read: <T>(conversationId: string, work: () => Promise<T>) => Promise<T>;
  revision: string;
  permissions: readonly string[];
  access: NativeRecallAccessPolicy;
}): CapabilityDefinition<Record<string, unknown>, unknown> {
  identifier(options.revision);
  identifier(options.access.id);
  identifier(options.access.revision);
  if (
    typeof options.access.allows !== 'function' ||
    !Array.isArray(options.permissions) ||
    options.permissions.some((p) => typeof p !== 'string' || !p)
  )
    throw unavailable();
  const access = {
    id: options.access.id,
    revision: options.access.revision,
    allows: options.access.allows,
  };
  const native = options.nativeMemory.listTools().recall;
  if (!native || typeof native.execute !== 'function') throw unavailable();
  const schema = JSON.parse(
    JSON.stringify(
      (native.inputSchema as any)['~standard'].jsonSchema.input({ target: 'draft-07' }),
    ),
  ) as {
    properties: Record<
      string,
      { type?: string; enum?: unknown[]; minimum?: number; maximum?: number; minLength?: number }
    >;
    additionalProperties?: boolean;
  };
  schema.additionalProperties = false;
  if (schema.properties.partType?.enum)
    schema.properties.partType.enum = schema.properties.partType.enum.filter(
      (v) => v !== 'reasoning',
    );
  function parse(value: unknown) {
    const record = captureControlRecord(value);
    if (record.kind !== 'captured' || record.prototype === 'exotic' || record.hasSymbolKeys)
      return undefined;
    const input: Record<string, unknown> = {};
    for (const [key, field] of record.fields) {
      const spec = schema.properties[key];
      if (!spec || field.kind !== 'data' || !field.enumerable) return undefined;
      const item = field.value;
      if (
        spec.type === 'string' &&
        (typeof item !== 'string' || item.length < (spec.minLength ?? 0))
      )
        return undefined;
      if (
        spec.type === 'integer' &&
        (!Number.isInteger(item) ||
          typeof item !== 'number' ||
          (spec.minimum !== undefined && item < spec.minimum) ||
          (spec.maximum !== undefined && item > spec.maximum))
      )
        return undefined;
      if (spec.enum && !spec.enum.includes(item)) return undefined;
      input[key] = item;
    }
    return input;
  }
  const definition: CapabilityDefinition<Record<string, unknown>, unknown> = {
    id: 'recall',
    revision: options.revision,
    effect: 'read',
    permissions: Object.freeze([...options.permissions]),
    description: native.description,
    input: defineContract({
      id: 'vict.memory.recall.input',
      revision: options.revision,
      descriptiveJsonSchema: schema,
      parse(value) {
        const input = parse(value);
        return input
          ? { ok: true, value: input }
          : {
              ok: false,
              issues: [
                {
                  code: 'VICT_MEMORY_RECALL_INPUT',
                  path: '(root)',
                  message: 'Invalid source recall input.',
                },
              ],
            };
      },
    }),
    output: defineContract({
      id: 'vict.memory.recall.output',
      revision: options.revision,
      descriptiveJsonSchema: { type: 'object' },
      parse(value) {
        return value && typeof value === 'object'
          ? { ok: true, value }
          : {
              ok: false,
              issues: [
                {
                  code: 'VICT_MEMORY_RECALL_OUTPUT',
                  path: '(root)',
                  message: 'Invalid source recall result.',
                },
              ],
            };
      },
    }),
    invoke: async (input) => {
      const turn = currentMemoryReadTurnScope();
      if (
        !turn ||
        turn.actorId !== options.actorId ||
        !turn.threadId.startsWith('vict-conv-') ||
        turn.abortSignal?.aborted
      )
        throw unavailable();
      const captured = parse(input);
      if (!captured) throw unavailable();
      const sourceConversationId = turn.threadId.slice('vict-conv-'.length);
      return options.read(sourceConversationId, async () => {
        const domain = await options.domain();
        const sourcePolicy = await options.sourcePolicy?.();
        const excluded = new Set([
          ...(sourcePolicy?.excludedMessageIds ?? []),
          ...(sourcePolicy?.quarantinedMessageIds ?? []),
        ]);
        const safeThread = (thread: any) =>
          sourcePolicy ? { ...thread, title: thread.id, metadata: {} } : thread;
        const resourceId = `vict-actor-${options.actorId}`;
        const allowed = new Map<string, boolean>();
        const check = async (threadId: string) => {
          if (allowed.has(threadId)) return allowed.get(threadId)!;
          if (
            typeof threadId !== 'string' ||
            !threadId.startsWith('vict-conv-') ||
            (options.scope === 'thread' && threadId !== turn.threadId)
          )
            return false;
          const thread = await domain.getThreadById({ threadId });
          const accepted = Boolean(
            thread &&
            thread.resourceId === resourceId &&
            (await access.allows({
              actorId: options.actorId,
              sourceConversationId,
              targetConversationId: threadId.slice('vict-conv-'.length),
            })) === true,
          );
          allowed.set(threadId, accepted);
          return accepted;
        };
        if (!(await check(turn.threadId))) throw unavailable();
        const readMethods: Record<string, Function> = {
          getThreadById: async (args: { threadId: string }) =>
            (await check(args.threadId))
              ? domain.getThreadById(args).then((thread) => (thread ? safeThread(thread) : null))
              : null,
          listThreads: async (args: any) => {
            const all = await domain.listThreads({
              ...args,
              page: 0,
              perPage: false,
              filter: { resourceId },
            });
            const accepted = [];
            for (const thread of all.threads)
              if (await check(thread.id)) accepted.push(safeThread(thread));
            const page = args.page ?? 0,
              perPage = args.perPage ?? 20;
            const start = perPage === false ? 0 : page * perPage;
            return {
              ...all,
              threads: perPage === false ? accepted : accepted.slice(start, start + perPage),
              total: accepted.length,
              page,
              perPage,
              hasMore: perPage !== false && start + perPage < accepted.length,
            };
          },
          listMessages: async (args: any) => {
            if (!(await check(args.threadId))) throw unavailable();
            const result = await domain.listMessages({
              ...args,
              resourceId,
              ...(sourcePolicy ? { page: 0, perPage: false } : {}),
            });
            if (
              result.messages.some(
                (m) => m.threadId !== args.threadId || m.resourceId !== resourceId,
              )
            )
              throw unavailable();
            const eligible = result.messages.filter((message) => !excluded.has(message.id));
            if (!sourcePolicy) return { ...result, messages: eligible.map(safeMessage) };
            const page = args.page ?? 0,
              perPage = args.perPage ?? 40,
              start = perPage === false ? 0 : page * perPage;
            return {
              ...result,
              messages: (perPage === false ? eligible : eligible.slice(start, start + perPage)).map(
                safeMessage,
              ),
              total: eligible.length,
              page,
              perPage,
              hasMore: perPage !== false && start + perPage < eligible.length,
            };
          },
          listMessagesById: async (args: any) => {
            const result = await domain.listMessagesById(args);
            const messages = [];
            for (const message of result.messages)
              if (
                !excluded.has(message.id) &&
                message.resourceId === resourceId &&
                message.threadId &&
                (await check(message.threadId))
              )
                messages.push(safeMessage(message));
            return { ...result, messages };
          },
        };
        const view = new Proxy(domain, {
          get(target, key) {
            if (typeof key === 'string' && readMethods[key]) return readMethods[key];
            const value = Reflect.get(target, key, target);
            return typeof value === 'function'
              ? () => {
                  throw unavailable();
                }
              : value;
          },
        });
        const storage = new MastraCompositeStore({
          id: 'vict-source-read',
          domains: { memory: view },
          disableInit: true,
        });
        const memory = new Memory({
          storage,
          options: {
            semanticRecall: false,
            lastMessages: false,
            workingMemory: { enabled: false },
          },
        });
        memory.__setLogger(options.logger);
        try {
          const result = await native.execute!(captured, {
            memory,
            agent: { threadId: turn.threadId, resourceId },
            abortSignal: turn.abortSignal,
          } as never);
          if (sourcePolicy) {
            const afterPolicy = await options.sourcePolicy!();
            if (
              afterPolicy.revision !== sourcePolicy.revision ||
              JSON.stringify(afterPolicy.quarantinedMessageIds ?? []) !==
                JSON.stringify(sourcePolicy.quarantinedMessageIds ?? [])
            )
              throw unavailable();
          }
          // Pinned native output uses absent optional fields as undefined.
          // Its JSON projection is the model-facing result, never the raw SDK object.
          return JSON.parse(JSON.stringify(result));
        } catch {
          throw unavailable();
        }
      });
    },
  };
  declarations.set(definition.input!.parse, {
    invoke: definition.invoke,
    owner: options.owner,
    revision: options.revision,
    access: { id: access.id, revision: access.revision },
  });
  return Object.freeze(definition);
}
