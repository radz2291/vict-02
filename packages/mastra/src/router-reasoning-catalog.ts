import { getModelReasoningOptions } from '@mastra/core/llm';

export type MastraRouterReasoningOption =
  | Readonly<{ type: 'effort'; values: readonly string[] }>
  | Readonly<{ type: 'budget_tokens'; min?: number; max?: number }>
  | Readonly<{ type: 'toggle' }>;

export type MastraRouterReasoningCatalog =
  | Readonly<{ state: 'unknown' }>
  | Readonly<{ state: 'known'; options: readonly MastraRouterReasoningOption[] }>;

const unknown: MastraRouterReasoningCatalog = Object.freeze({ state: 'unknown' });

/** Read the exact provider/model's catalog controls. This is not a grant to show
 * model output, an effort-selection write, or a provider/account capability probe.
 * Unknown and a known model with no published controls are different outcomes. */
export function readMastraRouterReasoningCatalog(
  routerModelId: string,
): MastraRouterReasoningCatalog {
  if (
    typeof routerModelId !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]*\/[^\s/]+(?:\/[^\s/]+)*$/u.test(routerModelId)
  ) return unknown;

  const options = getModelReasoningOptions(routerModelId);
  if (options === undefined) return unknown;
  const copied: MastraRouterReasoningOption[] = [];
  for (const option of options) {
    switch (option.type) {
      case 'effort':
        copied.push(Object.freeze({ type: 'effort', values: Object.freeze([...option.values]) }));
        break;
      case 'budget_tokens':
        copied.push(Object.freeze({
          type: 'budget_tokens',
          ...(option.min === undefined ? {} : { min: option.min }),
          ...(option.max === undefined ? {} : { max: option.max }),
        }));
        break;
      case 'toggle':
        copied.push(Object.freeze({ type: 'toggle' }));
        break;
      default:
        // Older adapters must not invent controls for an unknown future option.
        return unknown;
    }
  }
  return Object.freeze({ state: 'known', options: Object.freeze(copied) });
}
