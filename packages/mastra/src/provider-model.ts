import { Agent } from '@mastra/core/agent';
import { Mastra } from '@mastra/core/mastra';
import { getProviderConfig, ModelRouterLanguageModel, PROVIDER_REGISTRY } from '@mastra/core/llm';
import { protectCredentialPort, type AgentCredentialPort } from '@victframework/runtime';
import type { MastraProductAgentConfig } from './adapter.js';
import { wrapMastraZaiCodingPlanReasoning } from './zai-coding-plan-reasoning.js';

type ModelFactory = MastraProductAgentConfig['modelFactory'];
type ModelPin = Parameters<ModelFactory>[0];

const isProviderId = (value: string) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(value);

export interface MastraRouterProviderOption {
  readonly providerId: string;
  readonly label: string;
  readonly modelIds: readonly string[];
}

/**
 * Discover the named providers eligible for the protected API-key router.
 * These are candidates, not a claim that an account or model has been tested.
 * Authentication, gateway URLs and provider internals are host-only.
 */
export function listMastraRouterProviders(): readonly MastraRouterProviderOption[] {
  return Object.freeze(Object.keys(PROVIDER_REGISTRY).sort().flatMap((providerId) => {
    if (!isProviderId(providerId)) return [];
    const config = getProviderConfig(providerId);
    const credentialNames = [config?.apiKeyEnvVar].flat();
    if (!config || !credentialNames.some((name) => typeof name === 'string' && name.trim())) return [];
    const modelIds = Object.freeze([...new Set(config.models)].filter((id) => id.trim()).sort());
    return modelIds.length
      ? [Object.freeze({ providerId, label: config.name || providerId, modelIds })]
      : [];
  }));
}

/** Host-owned exact provider selection, read from trusted enabled connection state. */
export interface MastraRouterConnection {
  readonly providerId: string;
  readonly credentialReference: string;
  readonly enabled: boolean;
  readonly allowedModels: readonly string[];
}

export class MastraRouterBindingError extends Error {
  readonly code: 'VICT_MASTRA_ROUTE_DENIED' | 'VICT_MASTRA_ROUTE_CREDENTIAL_UNAVAILABLE';

  constructor(code: MastraRouterBindingError['code']) {
    super(code);
    this.name = 'MastraRouterBindingError';
    this.code = code;
  }
}

/**
 * Resolve one credential through the existing protected port, without
 * changing process-wide credentials. Only the installed Mastra provider
 * registry determines the destination. This narrow lane does not accept
 * user-provided URLs, headers, model aliases, or gateway overrides.
 *
 * Call from trusted admission for each accepted binding, not while
 * rendering or replaying. The returned factory cannot bind another pin.
 */
export async function prepareMastraRouterModelFactory(options: {
  readonly connection: MastraRouterConnection;
  readonly pin: ModelPin;
  readonly credentials: AgentCredentialPort;
}): Promise<ModelFactory> {
  const { providerId, credentialReference, enabled, allowedModels } = options.connection;
  const pin = { ...options.pin };
  const denied = () => new MastraRouterBindingError('VICT_MASTRA_ROUTE_DENIED');
  const prefix = providerId + '/';
  if (
    enabled !== true ||
    !isProviderId(providerId) ||
    providerId !== pin.provider ||
    credentialReference !== pin.providerCredentialVar ||
    !pin.routerModel.startsWith(prefix)
  ) {
    throw denied();
  }
  const modelId = pin.routerModel.slice(prefix.length);
  if (
    !allowedModels.includes(modelId) ||
    !getProviderConfig(providerId)?.models.includes(modelId)
  ) {
    throw denied();
  }
  let model: ModelRouterLanguageModel;
  try {
    const apiKey = await protectCredentialPort(options.credentials).get(credentialReference);
    if (!apiKey || !apiKey.trim()) throw new Error('Missing credential.');
    model = new ModelRouterLanguageModel({ providerId, modelId, apiKey });
  } catch {
    throw new MastraRouterBindingError('VICT_MASTRA_ROUTE_CREDENTIAL_UNAVAILABLE');
  }
  if (model.provider !== providerId || model.modelId !== modelId) throw denied();
  return (candidate) => {
    if (
      candidate.id !== pin.id ||
      candidate.revision !== pin.revision ||
      candidate.routerModel !== pin.routerModel ||
      candidate.provider !== providerId ||
      candidate.providerCredentialVar !== credentialReference
    ) {
      throw denied();
    }
    return wrapMastraZaiCodingPlanReasoning(model);
  };
}

/** Verify one owner-selected API route with a short, tool-free request. */
export async function checkMastraRouterModel(
  options: Parameters<typeof prepareMastraRouterModelFactory>[0],
): Promise<'passed' | 'invalid-credential' | 'unsupported' | 'unavailable'> {
  return checkMastraConnection(() => prepareMastraRouterModelFactory(options), options.pin);
}

export async function checkMastraConnection(
  prepare: () => Promise<ModelFactory>, pin: ModelPin,
): Promise<'passed' | 'invalid-credential' | 'unsupported' | 'unavailable'> {
  try {
    const bind = await prepare();
    const agent = new Agent({
      id: 'vict-provider-check',
      name: 'Provider connection check',
      instructions: 'Reply with OK.',
      model: bind(pin) as ModelRouterLanguageModel,
    });
    void new Mastra({ agents: { 'vict-provider-check': agent }, logger: false });
    const response = await agent.generate('Reply with OK.', {
      maxSteps: 1,
      modelSettings: { maxRetries: 0 },
      abortSignal: AbortSignal.timeout(15000),
    });
    return response.text.trim() ? 'passed' : 'unavailable';
  } catch (error) {
    if (error instanceof MastraRouterBindingError) {
      return error.code === 'VICT_MASTRA_ROUTE_DENIED' ? 'unsupported' : 'invalid-credential';
    }
    const status = typeof error === 'object' && error !== null && 'statusCode' in error
      ? error.statusCode : undefined;
    if (status === 401 || status === 403) return 'invalid-credential';
    if (status === 404) return 'unsupported';
    return 'unavailable';
  }
}
