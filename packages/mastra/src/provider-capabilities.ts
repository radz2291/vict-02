/** Capability facts describe an installed transport. Connection authorization is separate. */
export type MastraProviderCapability = 'chat' | 'nativeTools' | 'thinking';
export type MastraCapabilityStatus = 'supported' | 'unsupported' | 'unverified';
export type MastraProviderConnectionState = 'enabled' | 'disabled' | 'missing';

export interface MastraProviderModelIdentity {
  readonly routeId: string;
  readonly providerId: string;
  readonly modelId: string;
}

export interface MastraProviderCapabilityEvidence extends MastraProviderModelIdentity {
  readonly nativeTools?: Exclude<MastraCapabilityStatus, 'unverified'>;
  readonly thinking?: Readonly<{
    format: 'summary' | 'reasoning';
    availability: 'all-turns' | 'tool-free';
  }> | 'unsupported';
}

export type MastraProviderTransportCapabilities = Pick<MastraProviderCapabilityEvidence, 'nativeTools' | 'thinking'>;

export interface MastraProviderCapabilityQuery extends MastraProviderModelIdentity {
  /** The trusted host recognized this model on its installed adapter. */
  readonly chatRegistered: boolean;
  readonly connection: MastraProviderConnectionState;
  /** An alternate endpoint never inherits facts qualified on the registered endpoint. */
  readonly customEndpoint?: boolean;
}

export interface MastraProviderCapabilityDecision {
  readonly connection: MastraProviderConnectionState;
  readonly chat: MastraCapabilityStatus;
  readonly nativeTools: MastraCapabilityStatus;
  readonly thinking: MastraCapabilityStatus;
  readonly thinkingDisplay?: Exclude<MastraProviderCapabilityEvidence['thinking'], 'unsupported' | undefined>;
}

const identityKey = ({ routeId, providerId, modelId }: MastraProviderModelIdentity) =>
  JSON.stringify([routeId, providerId, modelId]);

/** An explicit qualification records exact route, provider and model together. */
export function createMastraProviderCapabilityResolver(evidence: readonly MastraProviderCapabilityEvidence[]) {
  const known = new Map<string, MastraProviderCapabilityEvidence>();
  for (const record of evidence) {
    const key = identityKey(record);
    if (known.has(key)) throw Error('VICT_MASTRA_DUPLICATE_PROVIDER_CAPABILITY_EVIDENCE');
    known.set(key, Object.freeze({
      ...record,
      ...(record.thinking && record.thinking !== 'unsupported' ? { thinking: Object.freeze({ ...record.thinking }) } : {}),
    }));
  }
  return (query: MastraProviderCapabilityQuery): MastraProviderCapabilityDecision => {
    const record = query.chatRegistered && !query.customEndpoint ? known.get(identityKey(query)) : undefined;
    const thinking = record?.thinking;
    return {
      connection: query.connection,
      chat: query.chatRegistered ? 'supported' : 'unverified',
      nativeTools: record?.nativeTools ?? 'unverified',
      thinking: thinking === 'unsupported' ? 'unsupported' : thinking ? 'supported' : 'unverified',
      ...(thinking && thinking !== 'unsupported' ? { thinkingDisplay: thinking } : {}),
    };
  };
}

export function mastraProviderMeetsRequirements(
  decision: MastraProviderCapabilityDecision,
  requirements: readonly MastraProviderCapability[],
) {
  return decision.connection === 'enabled' && requirements.every(capability => decision[capability] === 'supported');
}
