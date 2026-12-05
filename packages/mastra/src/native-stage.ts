import { createHash } from 'node:crypto';
import { MemoryLibSQL } from '@mastra/libsql';
import { MastraCompositeStore } from '@mastra/core/storage';
import { NativeScratchSqlite } from './native-scratch-sqlite.js';
import { Memory } from '@mastra/memory';
import type {
  MemoryStorage,
  ObservationalMemoryRecord,
  StorageResourceType,
} from '@mastra/core/storage';
import type { MastraDBMessage, StorageThreadType } from '@mastra/core/memory';
import type { HostedPostgresMastraStore, NativeMemoryAuthority } from './postgres-storage.js';
import { canonicalJson } from '@victframework/kernel';

export interface NativeStageSource {
  thread: StorageThreadType;
  messages: MastraDBMessage[];
  observations: ObservationalMemoryRecord[];
  resource: StorageResourceType;
  authority: NativeMemoryAuthority;
  quarantinedMessageIds: readonly string[];
  digest: string;
}
export interface NativeStageCheckpoint {
  observations: ObservationalMemoryRecord[];
  workingMemory: string | null;
  observed: boolean;
  reflected: boolean;
}
export function nativeDataHash(value: unknown): string {
  return createHash('sha256')
    .update(canonicalJson(JSON.parse(JSON.stringify(value))))
    .digest('hex');
}
export async function captureNativeStage(
  store: HostedPostgresMastraStore,
  threadId: string,
  resourceId: string,
): Promise<NativeStageSource> {
  const authority = await store.nativeAuthority();
  const domain = (await store.getStore('memory'))!;
  const thread = await domain.getThreadById({ threadId, resourceId });
  if (!thread || thread.resourceId !== resourceId)
    throw new Error('VICT_MEMORY_THREAD_UNAVAILABLE');
  const sourcePolicy = await store.nativeSourcePolicy();
  const excluded = new Set([
    ...sourcePolicy.excludedMessageIds,
    ...sourcePolicy.quarantinedMessageIds,
  ]);
  const messages = (
    await domain.listMessages({
      threadId,
      resourceId,
      perPage: false,
      orderBy: { field: 'createdAt', direction: 'ASC' },
    })
  ).messages
    .filter((message) => !excluded.has(message.id))
    .map((message) => ({
      ...message,
      content: JSON.parse(
        JSON.stringify(
          {
            ...message.content,
            parts: message.content.parts.filter((part) => part.type !== 'reasoning'),
          },
          (key, value) =>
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
      ) as MastraDBMessage['content'],
    }));
  const current =
    authority.threadRevisions[threadId] === authority.revision
      ? await domain.getObservationalMemory(threadId, resourceId)
      : null;
  const observations = current
    ? await domain.getObservationalMemoryHistory(threadId, resourceId, current.generationCount + 2)
    : [];
  const storedResource = await domain.getResourceById({ resourceId });
  const workingMemory =
    authority.correctedWorkingMemory !== null
      ? authority.correctedWorkingMemory
      : authority.workingMemoryRevision === authority.revision
        ? (storedResource?.workingMemory ?? null)
        : null;
  const resource = {
    id: resourceId,
    workingMemory: workingMemory ?? undefined,
    metadata: {},
    createdAt: storedResource?.createdAt ?? new Date(),
    updatedAt: storedResource?.updatedAt ?? new Date(),
  };
  const afterPolicy = await store.nativeSourcePolicy();
  if (
    afterPolicy.revision !== authority.revision ||
    JSON.stringify(afterPolicy.quarantinedMessageIds) !==
      JSON.stringify(sourcePolicy.quarantinedMessageIds)
  )
    throw new Error('VICT_MEMORY_AUTHORITY_CHANGED');
  const input = {
    thread: { ...thread, title: thread.id, metadata: {} },
    messages,
    observations,
    resource,
    authority,
    quarantinedMessageIds: sourcePolicy.quarantinedMessageIds,
  };
  // Dates generated for an absent resource are not source evidence.
  return {
    ...input,
    digest: nativeDataHash({
      threadId,
      messages,
      observations,
      workingMemory,
      authorityRevision: authority.revision,
    }),
  };
}
/** Only public native storage APIs; the temporary database never becomes the shared authority. */
export async function openNativeStage(
  source: NativeStageSource,
  hosted: HostedPostgresMastraStore,
  makeMemory: (storage: MastraCompositeStore) => Memory,
): Promise<{ memory: Memory; domain: MemoryStorage; close: () => Promise<void> }> {
  const client = new NativeScratchSqlite();
  const domain = new MemoryLibSQL({ client });
  domain.__setLogger(hosted.safeLogger);
  const storage = new MastraCompositeStore({
    id: 'vict-native-stage',
    domains: { memory: domain },
    disableInit: true,
  });
  const close = async () => {
    try {
      client.close();
    } catch {
      throw new Error('VICT_MEMORY_STAGE_CLOSE_FAILED');
    }
  };
  storage.__setLogger(hosted.safeLogger);
  try {
    await domain.init();
    await domain.saveThread({ thread: source.thread });
    await domain.saveResource({ resource: source.resource });
    if (source.messages.length) await domain.saveMessages({ messages: source.messages });
    for (const record of [...source.observations].reverse())
      await domain.insertObservationalMemoryRecord(record);
    const memory = makeMemory(storage);
    memory.__setLogger(hosted.safeLogger);
    return { memory, domain, close };
  } catch {
    await close().catch(() => undefined);
    throw new Error('VICT_MEMORY_STAGE_FAILED');
  }
}
export async function captureStageCheckpoint(
  domain: MemoryStorage,
  threadId: string,
  resourceId: string,
  result: { observed: boolean; reflected: boolean },
): Promise<NativeStageCheckpoint> {
  const current = await domain.getObservationalMemory(threadId, resourceId);
  return {
    ...result,
    observations: current
      ? await domain.getObservationalMemoryHistory(
          threadId,
          resourceId,
          current.generationCount + 2,
        )
      : [],
    workingMemory: (await domain.getResourceById({ resourceId }))?.workingMemory ?? null,
  };
}
/** Native storage records have known top-level dates after the durable JSON checkpoint. */
export function restoreObservation(record: ObservationalMemoryRecord): ObservationalMemoryRecord {
  const copy = { ...record } as unknown as Record<string, unknown>;
  for (const key of ['createdAt', 'updatedAt', 'lastObservedAt', 'lastBufferedAtTime'])
    if (typeof copy[key] === 'string') copy[key] = new Date(copy[key] as string);
  return copy as unknown as ObservationalMemoryRecord;
}
