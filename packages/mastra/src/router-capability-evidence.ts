import {getProviderConfig} from '@mastra/core/llm';
import {getMastraZaiCodingPlanReasoning} from './zai-coding-plan-reasoning.js';
import type {MastraProviderSummarySource} from './provider-summary.js';
import type {MastraProviderTransportCapabilities} from './provider-capabilities.js';

/** Only these exact installed router paths have a qualified native tool wire.
 * The owner host still decides whether to install the Thinking source and admit tools. */
export function describeMastraRouterModelCapabilities(
  providerId: string,
  modelId: string,
  installedThinking?: ReturnType<typeof getMastraZaiCodingPlanReasoning>,
): (MastraProviderTransportCapabilities & { readonly thinkingSource?: MastraProviderSummarySource }) | undefined {
  if (modelId !== 'glm-5.3-flash' || (providerId !== 'zai' && providerId !== 'zai-coding-plan')) return;
  const config = getProviderConfig(providerId);
  if (!config?.models.includes(modelId)) return;
  if (providerId === 'zai' && config.url === 'https://api.z.ai/api/paas/v4') {
    return { nativeTools: 'supported', thinking: 'unsupported' };
  }
  const qualified = getMastraZaiCodingPlanReasoning();
  if (providerId !== 'zai-coding-plan' || config.url !== 'https://api.z.ai/api/coding/paas/v4') return;
  return qualified && installedThinking === qualified
    ? { nativeTools: 'supported', thinking: { format: 'reasoning', availability: 'all-turns' }, thinkingSource: qualified.source }
    : { nativeTools: 'supported', thinking: 'unsupported' };
}
