import { randomUUID } from 'node:crypto';
import { getProviderConfig, type ModelRouterLanguageModel } from '@mastra/core/llm';
import { MASTRA_ADAPTER_REVISION } from './compatibility.js';
import { createInternalMastraNativeReasoningSource } from './provider-summary.js';
import type { MastraPublicReasoningPart } from './public-reasoning.js';

const provider = 'zai-coding-plan';
const modelId = 'glm-5.3-flash';
const endpoint = 'https://api.z.ai/api/coding/paas/v4';
const route = Object.freeze({
  provider, model: modelId, endpoint, adapterRevision: MASTRA_ADAPTER_REVISION,
  configurationRevision: 'zai-coding-plan-glm53flash-native-v2@2',
});
const live = createInternalMastraNativeReasoningSource({
  route, displayEvidenceId: 'zai-glm53flash-owner-opt-in@2',
});
const binding = Object.freeze({ route, source: live.source });

/** Only this installed Coding Plan route has been qualified for native public reasoning. */
export function getMastraZaiCodingPlanReasoning() {
  const settings = getProviderConfig(provider);
  return settings?.url === endpoint && settings.models.includes(modelId) ? binding : undefined;
}

/**
 * Internal: called only by the supported factory after credential and exact router pin
 * validation. Consume normalized SDK parts, never transport/provider raw payloads.
 * Display is opt-in per admitted app turn. The SDK keeps tool continuation.
 */
export function wrapMastraZaiCodingPlanReasoning(model: ModelRouterLanguageModel) {
  if (model.provider !== provider || model.modelId !== modelId ||
      model.specificationVersion !== 'v2' || !getMastraZaiCodingPlanReasoning()) return model;
  const doStream = model.doStream.bind(model);
  Object.defineProperties(model, {
    doStream: {value: async (options: Parameters<typeof doStream>[0]) => {
      const emit = live.source.forCurrentTurn();
      const preserveNativeStream = !!options.tools?.length;
      if (preserveNativeStream && !emit) return doStream(options);
      const result = await doStream(preserveNativeStream ? options : {...options,includeRawChunks:false});
      // The SDK may reuse the same reasoning ID on each tool continuation.
      const streamId = emit && randomUUID();
      const segments = new Map<string, string>();
      const stream = result.stream.pipeThrough(new TransformStream<Awaited<ReturnType<typeof doStream>>['stream'] extends ReadableStream<infer P> ? P : never>({
        transform(part, controller) {
          if (part.type === 'reasoning-start' || part.type === 'reasoning-delta' || part.type === 'reasoning-end') {
            if (emit) {
              let nativeId = segments.get(part.id);
              if (part.type === 'reasoning-start' && !nativeId) {
                nativeId = `${streamId}:${segments.size + 1}`;
                segments.set(part.id,nativeId);
              }
              if (nativeId) {
                let approved: MastraPublicReasoningPart;
                if (part.type === 'reasoning-start') approved = {phase:'start',nativeId,displayKind:'reasoning'};
                else if (part.type === 'reasoning-delta') approved = {phase:'delta',nativeId,text:part.delta};
                else approved = {phase:'end',nativeId};
                live.accept(emit,approved);
              }
            }
            if (!preserveNativeStream) return;
          }
          if (preserveNativeStream) {
            controller.enqueue(part);
            return;
          }
          if (part.type === 'raw') return;
          const {providerMetadata: _private, ...safe} = part as typeof part & {providerMetadata?:unknown};
          controller.enqueue(safe as typeof part);
        },
      }));
      if (preserveNativeStream) return {...result,stream};
      const { response, ...rest } = result;
      return {...rest,stream,...(response?{response:{headers:response.headers}}:{})};
    }},
  });
  return model;
}
