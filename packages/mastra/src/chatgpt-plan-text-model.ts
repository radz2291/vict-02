import { ModelRouterLanguageModel, ModelsDevGateway } from '@mastra/core/llm';
import type { MastraProviderSummaryPart, MastraProviderSummarySource } from './provider-summary.js';

import type { MastraProviderTransportCapabilities } from './provider-capabilities.js';

type Call = Parameters<ModelRouterLanguageModel['doStream']>[0];
type NativeStream = Awaited<ReturnType<ModelRouterLanguageModel['doStream']>>;
type Part = NativeStream['stream'] extends ReadableStream<infer P> ? P : never;
export interface MastraChatGPTPlanTextModel {
  readonly specificationVersion: 'v2';
  readonly provider: 'openai-chatgpt-plan';
  readonly modelId: string;
  readonly supportedUrls: Record<string, RegExp[]>;
  doStream(call: Call): Promise<Pick<NativeStream, 'stream'>>;
  doGenerate(): Promise<never>;
}
const failed = () => new Error('VICT_MASTRA_CHATGPT_PLAN_REPLY_FAILED');

const chatGPTPlanResponsesBase = 'https://api.openai.com/v1';

function requireChatGPTPlanDestination(): void {
  const override = process.env.OPENAI_BASE_URL;
  if (override && override !== chatGPTPlanResponsesBase && override !== chatGPTPlanResponsesBase + '/') {
    throw failed();
  }
}

// Mastra resolves the target lazily, after async auth. Use its native gateway
// and Responses decoder, pinning only this route rather than global settings.
class ChatGPTPlanResponsesGateway extends ModelsDevGateway {
  override buildUrl(routerId: string): string {
    if (!routerId.startsWith('openai/')) throw failed();
    requireChatGPTPlanDestination();
    return chatGPTPlanResponsesBase;
  }
}

export interface MastraChatGPTPlanSummaryDiagnostic {
  readonly request: 'not-reached' | 'not-configured' | 'unsupported-model' | 'source-not-ready' | 'requested';
  readonly terminal: 'completed' | 'failed' | 'cancelled';
  readonly identityConfirmed: boolean;
  readonly rawEvents: number;
  readonly summaryEvents: number;
  readonly summaryEventsBeforeIdentity: number;
  readonly summaryTextDoneEvents: number;
  readonly matchedDeltas: number;
  readonly filter?: 'event-shape' | 'sequence' | 'segment' | 'typed-mismatch';
}
type SummaryCounts = Pick<MastraChatGPTPlanSummaryDiagnostic,
  'rawEvents' | 'summaryEvents' | 'summaryEventsBeforeIdentity' | 'summaryTextDoneEvents' | 'matchedDeltas' | 'filter'>;
type MutableCounts = { -readonly [Field in keyof SummaryCounts]: SummaryCounts[Field] };

const candidateSummaryModel = 'gpt-6.2-sol';
const toolNamespace = Object.freeze({ name: 'vict', description: 'Functions already admitted by VICT for this turn.' });
type AssistantPart = Extract<Call['prompt'][number], { role: 'assistant' }>['content'][number];
type EncryptedReasoning = Extract<AssistantPart, { type: 'reasoning' }>;
type ToolCallPart = Extract<Part, { type: 'tool-call' }>;
type IssuedCall = { part: ToolCallPart; wireInput: string; itemId: string; reasoning: EncryptedReasoning[] };

function prepareTools(call: Call, enabled: boolean) {
  const schemas = new Map<string, unknown>();
  const tools = call.tools?.map(tool => {
    if (!enabled || tool.type !== 'function' || !/^[a-zA-Z0-9_-]{1,64}$/.test(tool.name) ||
        schemas.has(tool.name)) throw failed();
    schemas.set(tool.name, tool.inputSchema);
    return { type: 'function' as const, name: tool.name, description: tool.description,
      inputSchema: tool.inputSchema, providerOptions: { openai: { namespace: toolNamespace } } };
  });
  return { schemas, tools };
}

function planPrompt(call: Call, enabled: boolean, issued: ReadonlyMap<string, IssuedCall>): Call['prompt'] {
  const latest = call.prompt.map(message => message.role).lastIndexOf('user');
  if (latest < 0) throw failed();
  const prompt: Call['prompt'] = [];
  const calls = new Set<string>();
  const results = new Set<string>();
  for (const [index, message] of call.prompt.entries()) {
    if (message.role === 'system') {
      prompt.push({ role: 'system', content: message.content });
    } else if (message.role === 'user') {
      const content = message.content.map(part => {
        if (part.type !== 'text') throw failed();
        return { type: 'text' as const, text: part.text };
      });
      prompt.push({ role: 'user', content });
    } else if (message.role === 'assistant') {
      const content: AssistantPart[] = [];
      for (const part of message.content) {
        if (part.type === 'reasoning') continue;
        if (part.type === 'text') {
          content.push({ type: 'text', text: part.text });
        } else if (enabled && part.type === 'tool-call') {
          if (index < latest) continue;
          const saved = issued.get(part.toolCallId);
          if (!saved || saved.part.toolName !== part.toolName || calls.has(part.toolCallId)) throw failed();
          calls.add(part.toolCallId);
          content.push(...saved.reasoning, {
            type: 'tool-call', toolCallId: saved.part.toolCallId, toolName: saved.part.toolName,
            input: JSON.parse(saved.wireInput),
            providerOptions: { openai: { itemId: saved.itemId, namespace: toolNamespace.name } },
          });
        } else if (enabled && index < latest && part.type === 'tool-result') {
          continue;
        } else throw failed();
      }
      if (content.length) prompt.push({ role: 'assistant', content });
    } else if (message.role === 'tool' && enabled) {
      if (index < latest) continue;
      const content = message.content.map(part => {
        const saved = issued.get(part.toolCallId);
        if (!saved || !calls.has(part.toolCallId) || saved.part.toolName !== part.toolName ||
            results.has(part.toolCallId)) throw failed();
        results.add(part.toolCallId);
        return { type: 'tool-result' as const, toolCallId: part.toolCallId, toolName: part.toolName, output: part.output };
      });
      prompt.push({ role: 'tool', content });
    } else throw failed();
  }
  if (calls.size !== issued.size || results.size !== issued.size) throw failed();
  return prompt;
}
const summaryType = {
  added: 'response.reasoning_summary_part.added',
  delta: 'response.reasoning_summary_text.delta',
  done: 'response.reasoning_summary_part.done',
} as const;

function jsonObject(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype)
    return;
  const fields = Object.getOwnPropertyDescriptors(value);
  if (Object.getOwnPropertySymbols(value).length ||
      Object.values(fields).some(field => !Object.hasOwn(field, 'value'))) return;
  return value as Record<string, unknown>;
}

// Mastra's pinned OpenAI schema compatibility pass marks originally optional
// properties as required on the wire and records them in x-optional. Decode
// that wire representation only for the admitted tool, before VICT validates.
function restoreOptionalInput(value: unknown, schema: unknown): unknown {
  const node = jsonObject(schema);
  if (!node) return value;
  if (node.type === 'array' && Array.isArray(value))
    return value.map(item => restoreOptionalInput(item, node.items));
  const fields = node.type === 'object' ? jsonObject(node.properties) : undefined;
  const record = jsonObject(value);
  if (!fields || !record) return value;
  const optional = Array.isArray(node['x-optional']) ? node['x-optional'] : [];
  const required = Array.isArray(node.required) ? node.required : [];
  return Object.fromEntries(Object.entries(record).flatMap(([name, input]) => {
    if (!Object.hasOwn(fields, name)) return [[name, input]];
    const field = jsonObject(fields[name]);
    // Only the exact nullable projection is reversible. Unknown, unmarked
    // and originally required fields still reach the unchanged VICT parser.
    const branches = field?.anyOf;
    const nullable = Array.isArray(branches) && branches.length === 2 &&
      branches.some(branch => {
        const item = jsonObject(branch);
        return item?.type === 'null' && Object.keys(item).length === 1;
      });
    if (nullable && optional.includes(name) && required.includes(name)) {
      if (input === null) return [];
      const original = branches.find(branch => jsonObject(branch)?.type !== 'null');
      return [[name, restoreOptionalInput(input, original)]];
    }
    return [[name, restoreOptionalInput(input, field)]];
  }));
}

function decodeToolInput(input: string, schema: unknown): string {
  let value: unknown;
  try { value = JSON.parse(input); } catch { return input; }
  return JSON.stringify(restoreOptionalInput(value, schema));
}

function readSummaryEvent(value: unknown) {
  const event = jsonObject(value);
  if (!event || !Object.values(summaryType).includes(event.type as typeof summaryType[keyof typeof summaryType]))
    return;
  const { type, item_id, output_index, summary_index, sequence_number } = event;
  const isIndex = (index: unknown): index is number =>
    typeof index === 'number' && Number.isSafeInteger(index) && index >= 0;
  if (typeof item_id !== 'string' || !/^rs_[A-Za-z0-9_-]{1,96}$/.test(item_id) ||
      !isIndex(output_index) || !isIndex(summary_index) || !isIndex(sequence_number)) return;
  const field = type === summaryType.delta ? 'delta' : 'part';
  const fields = new Set(['type', 'item_id', 'output_index', 'summary_index', 'sequence_number', field]);
  // Live Responses text deltas can carry opaque transport padding. Check
  // its shape, then discard it; it is not part of the display contract.
  if (type === summaryType.delta && Object.hasOwn(event, 'obfuscation')) {
    if (typeof event.obfuscation !== 'string') return;
    fields.add('obfuscation');
  }
  if (Object.keys(event).length !== fields.size || Object.keys(event).some(key => !fields.has(key)))
    return;
  const result = { id: item_id + ':' + summary_index, output: output_index, sequence: sequence_number };
  if (type === summaryType.delta) {
    if (typeof event.delta === 'string' && event.delta !== '')
      return { ...result, phase: 'delta' as const, text: event.delta };
    return;
  }
  const part = jsonObject(event.part);
  if (!part || Object.keys(part).length !== 2 || part.type !== 'summary_text' ||
      typeof part.text !== 'string') return;
  if (type === summaryType.added) return { ...result, phase: 'added' as const };
  return { ...result, phase: 'done' as const };
}

/** Pair explicit provider provenance with the installed decoder's typed delta.
 * No summary text is returned to Mastra's message assembler. */
function createSummaryCapture(accept: (part: MastraProviderSummaryPart) => void, counts?: MutableCounts) {
  const segments = new Map<string, { output: number; started: boolean; finished: boolean }>();
  let pending: Extract<NonNullable<ReturnType<typeof readSummaryEvent>>, { phase: 'delta' }> | undefined;
  let sequence = -1;
  let available = true;
  const refuse = (reason: NonNullable<SummaryCounts['filter']>) => {
    available = false;
    if (counts) counts.filter = reason;
  };
  return (part: Part) => {
    if (!available) return;
    if (part.type === 'raw') {
      // A typed delta must immediately follow its raw provenance. Raw is
      // provided before the upstream decoder verifies its schema.
      if (pending) { refuse('typed-mismatch'); return; }
      const candidate = jsonObject(part.rawValue);
      if (!candidate || !Object.values(summaryType).includes(candidate.type as typeof summaryType[keyof typeof summaryType])) return;
      const event = readSummaryEvent(candidate);
      if (!event) { refuse('event-shape'); return; }
      if (event.sequence <= sequence) { refuse('sequence'); return; }
      sequence = event.sequence;
      const segment = segments.get(event.id);
      if (event.phase === 'added') {
        if (segment) { refuse('segment'); return; }
        segments.set(event.id, { output: event.output, started: false, finished: false });
        return;
      }
      if (!segment || segment.finished || segment.output !== event.output) {
        refuse('segment');
        return;
      }
      if (event.phase === 'delta') pending = event;
      else {
        segment.finished = true;
        if (segment.started) accept({ phase: 'end', nativeId: event.id });
      }
      return;
    }
    if (!pending) return;
    const matched = pending;
    pending = undefined;
    if (part.type !== 'reasoning-delta' || part.id !== matched.id || part.delta !== matched.text) {
      refuse('typed-mismatch');
      return;
    }
    const segment = segments.get(matched.id)!;
    if (!segment.started) {
      segment.started = true;
      accept({ phase: 'start', nativeId: matched.id });
    }
    accept({ phase: 'delta', nativeId: matched.id, text: matched.text });
    if (counts) counts.matchedDeltas++;
  };
}

type PlanModelOptions = {
  readonly modelId: string;
  readonly resolveAccessToken: (signal?: AbortSignal) => Promise<string>;
  readonly summarySource?: MastraProviderSummarySource;
  readonly allowNamespacedTools?: boolean;
  readonly onSummaryDiagnostic?: (diagnostic: MastraChatGPTPlanSummaryDiagnostic) => void;
};

function planFeatures(options: Pick<PlanModelOptions, 'modelId' | 'allowNamespacedTools' | 'summarySource'>) {
  const qualified = options.modelId === candidateSummaryModel;
  return {
    tools: qualified && options.allowNamespacedTools === true,
    summarySource: qualified ? options.summarySource : undefined,
  };
}

/** One installed adapter configuration backs both model preparation and capability evidence. */
export function createMastraChatGPTPlanModelAdapter(options: {
  readonly allowNamespacedTools?: boolean;
  readonly summary?: Readonly<{ modelId: string; source: MastraProviderSummarySource }>;
} = {}) {
  const { allowNamespacedTools, summary } = options;
  const summaryModel = summary?.modelId;
  const summarySource = summary?.source;
  const configure = (modelId: string) => ({
    modelId, allowNamespacedTools, summarySource: modelId === summaryModel ? summarySource : undefined,
  });
  return Object.freeze({
    describeModel(modelId: string): MastraProviderTransportCapabilities & { readonly thinkingSource?: MastraProviderSummarySource } {
      const installed = planFeatures(configure(modelId));
      return {
        nativeTools: installed.tools ? 'supported' : 'unsupported',
        thinking: installed.summarySource ? { format: 'summary', availability: 'all-turns' } : 'unsupported',
        ...(installed.summarySource ? { thinkingSource: installed.summarySource } : {}),
      };
    },
    prepare(input: Pick<PlanModelOptions, 'modelId' | 'resolveAccessToken' | 'onSummaryDiagnostic'>) {
      return createMastraChatGPTPlanTextModel({ ...input, ...configure(input.modelId) });
    },
  });
}

/** Text-only by default. A route-qualified summary may leave via the private
 * transient source only. Keep the exact approved endpoint and decoder in
 * Mastra's installed OpenAI provider. Never forward private model parts into
 * Mastra agent memory or trace data. This does not sign in, refresh, or bill. */
export function createMastraChatGPTPlanTextModel(options: PlanModelOptions): MastraChatGPTPlanTextModel {
  const { modelId, resolveAccessToken, onSummaryDiagnostic } = options;
  const { tools: allowTools, summarySource } = planFeatures(options);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(modelId)) throw failed();
  // Opaque provider continuation is held only by this turn's instance.
  const issued = new Map<string, IssuedCall>();
  let final = false;
  return Object.freeze({
    specificationVersion: 'v2' as const,
    provider: 'openai-chatgpt-plan',
    modelId,
    supportedUrls: {},
    async doGenerate(): Promise<never> { throw failed(); },
    async doStream(call: Call) {
      const counts: MutableCounts | undefined = onSummaryDiagnostic ? {
        rawEvents: 0, summaryEvents: 0, summaryEventsBeforeIdentity: 0, summaryTextDoneEvents: 0, matchedDeltas: 0,
      } : undefined;
      let request: MastraChatGPTPlanSummaryDiagnostic['request'] = 'not-reached';
      let identityConfirmed = false;
      let reported = false;
      const report = (terminal: MastraChatGPTPlanSummaryDiagnostic['terminal']) => {
        if (reported || !counts) return;
        reported = true;
        try { onSummaryDiagnostic?.(Object.freeze({ request, terminal, identityConfirmed, ...counts })); }
        catch { /* Diagnostics cannot change the provider result. */ }
      };
      const stoppedOrFailed = () => report(call.abortSignal?.aborted ? 'cancelled' : 'failed');
      try {
        if (final || (call.toolChoice && !['auto', 'none'].includes(call.toolChoice.type)) ||
            (call.responseFormat && call.responseFormat.type !== 'text')) throw failed();
        const { schemas, tools } = prepareTools(call, allowTools);
        const prompt = planPrompt(call, allowTools, issued);
        call.abortSignal?.throwIfAborted();
        requireChatGPTPlanDestination();
        const token = await resolveAccessToken(call.abortSignal);
        if (!/^[A-Za-z0-9._~+\/=-]+$/.test(token)) throw failed();
        call.abortSignal?.throwIfAborted();
        const model = new ModelRouterLanguageModel(
          { providerId: 'openai', modelId, apiKey: token }, [new ChatGPTPlanResponsesGateway()],
        );
        const acceptSummary = summarySource?.forCurrentTurn();
        const captureSummary = acceptSummary ? createSummaryCapture(acceptSummary, counts) : undefined;
        request = captureSummary ? 'requested' : modelId !== candidateSummaryModel ? 'unsupported-model' :
          summarySource ? 'source-not-ready' : 'not-configured';
        const result = await model.doStream({
          prompt,
          ...(tools?.length ? { tools, toolChoice: call.toolChoice } : {}),
          abortSignal: call.abortSignal,
          ...(captureSummary ? { includeRawChunks: true } : {}),
          providerOptions: { openai: { store: false, ...(captureSummary ? { reasoningSummary: 'auto' } : {}) } },
        });
        const stepCalls: IssuedCall[] = [];
        const reasoning = new Map<string, EncryptedReasoning>();
        let foundText = false;
        let completed = false;
        const stream = result.stream.pipeThrough(new TransformStream<Part, Part>({
          transform(part, out) {
            if (call.abortSignal?.aborted) throw failed();
            if (counts && part.type === 'raw') {
              counts.rawEvents++;
              const nativeType = jsonObject(part.rawValue)?.type;
              if (nativeType === 'response.reasoning_summary_text.done') counts.summaryTextDoneEvents++;
              if (Object.values(summaryType).some(type => type === nativeType)) {
                counts.summaryEvents++;
                if (!identityConfirmed) counts.summaryEventsBeforeIdentity++;
              }
            }
            if (identityConfirmed) captureSummary?.(part);
            switch (part.type) {
              case 'stream-start':
                out.enqueue({ type: 'stream-start', warnings: [] });
                return;
              case 'response-metadata':
                if (part.modelId !== modelId) throw failed();
                identityConfirmed = true;
                out.enqueue({ type: 'response-metadata', modelId });
                return;
              case 'text-start':
              case 'text-end':
                if (!identityConfirmed) throw failed();
                out.enqueue({ type: part.type, id: part.id });
                return;
              case 'text-delta':
                if (!identityConfirmed) throw failed();
                foundText ||= part.delta.length > 0;
                out.enqueue({ type: 'text-delta', id: part.id, delta: part.delta });
                return;
              case 'reasoning-end': {
                if (identityConfirmed && schemas.size) {
                  const state = part.providerMetadata?.openai;
                  const { itemId, reasoningEncryptedContent } = state ?? {};
                  if (typeof itemId === 'string' && typeof reasoningEncryptedContent === 'string' &&
                      reasoningEncryptedContent !== '') {
                    reasoning.set(itemId, { type: 'reasoning', text: '',
                      providerOptions: { openai: { itemId, reasoningEncryptedContent } } });
                  }
                }
                return;
              }
              case 'tool-call': {
                const state = part.providerMetadata?.openai;
                if (!identityConfirmed || call.toolChoice?.type === 'none' || part.providerExecuted ||
                    !schemas.has(part.toolName) || state?.namespace !== toolNamespace.name ||
                    typeof state.itemId !== 'string' || !part.toolCallId || issued.has(part.toolCallId) ||
                    stepCalls.some(saved => saved.part.toolCallId === part.toolCallId)) throw failed();
                // Use the original wire arguments only for same-turn continuation.
                const input = decodeToolInput(part.input, schemas.get(part.toolName));
                stepCalls.push({ itemId: state.itemId, wireInput: part.input, reasoning: [...reasoning.values()],
                  part: { type: 'tool-call', toolCallId: part.toolCallId, toolName: part.toolName, input } });
                reasoning.clear();
                return;
              }
              case 'finish': {
                const reason: unknown = part.finishReason;
                const normalizedReason = typeof reason === 'object' && reason !== null &&
                  'unified' in reason ? reason.unified : reason;
                // Preserve the native terminal reason; the adapter owns the
                // distinction between complete, output-limited and stopped.
                if (!identityConfirmed) throw failed();
                if (stepCalls.length) {
                  if (normalizedReason !== 'tool-calls' || reasoning.size) throw failed();
                  for (const saved of stepCalls) {
                    issued.set(saved.part.toolCallId, saved);
                    out.enqueue(saved.part);
                  }
                } else {
                  if (!foundText || (normalizedReason !== 'stop' && normalizedReason !== 'length')) throw failed();
                  if (allowTools) {
                    issued.clear();
                    final = true;
                  }
                }
                completed = true;
                out.enqueue({ type: 'finish', finishReason: part.finishReason, usage: part.usage });
                return;
              }
              case 'error':
              case 'tool-result':
                throw failed();
              // Raw events, generic reasoning and tool input deltas stay private.
              default:
                return;
            }
          },
          flush() { if (!completed) throw failed(); },
        }));
        // Do not send upstream exception objects or abort reasons to Mastra.
        const reader = stream.getReader();
        return {
          stream: new ReadableStream<Part>({
            async pull(out) {
              try {
                const next = await reader.read();
                if (next.done) { reader.releaseLock(); report('completed'); out.close(); }
                else out.enqueue(next.value);
              } catch {
                reader.releaseLock();
                stoppedOrFailed();
                out.error(failed());
              }
            },
            async cancel() {
              try { await reader.cancel(); } catch { /* Display already stopped. */ }
              finally { reader.releaseLock(); report('cancelled'); }
            },
          }),
        };
      } catch {
        stoppedOrFailed();
        throw failed();
      }
    },
  });
}
