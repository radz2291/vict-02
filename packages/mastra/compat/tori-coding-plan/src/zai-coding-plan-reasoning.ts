import { getProviderConfig, type ModelRouterLanguageModel } from '@mastra/core/llm';
import { MASTRA_ADAPTER_REVISION } from './compatibility.js';
import { createInternalMastraNativeReasoningSource } from './provider-summary.js';
import type { MastraPublicReasoningPart } from './public-reasoning.js';

const provider = 'zai-coding-plan';
const modelId = 'glm-5.3-flash';
const endpoint = 'https://api.z.ai/api/coding/paas/v4';
const route = Object.freeze({
  provider, model: modelId, endpoint, adapterRevision: MASTRA_ADAPTER_REVISION,
  configurationRevision: 'zai-coding-plan-glm53flash-native-v2-chat-only@1',
});
const live = createInternalMastraNativeReasoningSource({
  route, displayEvidenceId: 'zai-deep-thinking-code-example@1',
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
 * Preserved-thinking tool trajectories require independent retention qualification.
 */
export function wrapMastraZaiCodingPlanReasoning(model: ModelRouterLanguageModel) {
  if (model.provider !== provider || model.modelId !== modelId ||
      model.specificationVersion !== 'v2' || !getMastraZaiCodingPlanReasoning()) return model;
  const doStream = model.doStream.bind(model);
  Object.defineProperties(model, {
    doStream: {value: async (options: Parameters<typeof doStream>[0]) => {
      const emit = live.source.forCurrentTurn();
      if (options.tools?.length) {
        if (emit) throw Error('VICT_MASTRA_NATIVE_REASONING_REQUIRES_CHAT_ONLY');
        return doStream(options);
      }
      const result = await doStream({...options,includeRawChunks:false});
      const stream = result.stream.pipeThrough(new TransformStream<Awaited<ReturnType<typeof doStream>>['stream'] extends ReadableStream<infer P> ? P : never>({
        transform(part, controller) {
          let approved: MastraPublicReasoningPart | undefined;
          if (part.type === 'reasoning-start') approved = {phase:'start',nativeId:part.id,displayKind:'reasoning'};
          else if (part.type === 'reasoning-delta') approved = {phase:'delta',nativeId:part.id,text:part.delta};
          else if (part.type === 'reasoning-end') approved = {phase:'end',nativeId:part.id};
          if (approved) {
            if (emit) live.accept(emit,approved);
            return;
          }
          if (part.type === 'raw') return;
          const {providerMetadata: _private, ...safe} = part as typeof part & {providerMetadata?:unknown};
          controller.enqueue(safe as typeof part);
        },
      }));
      const { response, ...rest } = result;
      return {...rest,stream,...(response?{response:{headers:response.headers}}:{})};
    }},
  });
  return model;
}
