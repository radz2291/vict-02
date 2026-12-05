/** Stage 1 structural evidence. This contract conveys no execution authority. */
export const APPLICATION_DESCRIPTION_SCHEMA = 'vict.application-description@1' as const;
export const descriptionAreas = [
  'ui',
  'routes',
  'actions',
  'resources',
  'contracts',
  'capabilities',
  'workflows',
  'agents',
  'triggers',
  'host-boundaries',
] as const;
export type DescriptionArea = (typeof descriptionAreas)[number];
export type DescriptionCode =
  | 'SOURCE_UNAVAILABLE'
  | 'SOURCE_CONFLICT'
  | 'CAPTURE_CHANGED'
  | 'UNRESOLVED_TARGET'
  | 'AMBIGUOUS_RELATION'
  | 'OPAQUE_BOUNDARY'
  | 'UNSAFE_FIELD'
  | 'INVALID_EVIDENCE';
export type EvidenceLevel = 'planned' | 'compiled' | 'installed';
export type DescriptionKind =
  | 'application'
  | 'route'
  | 'screen'
  | 'document'
  | 'node'
  | 'view'
  | 'form'
  | 'action'
  | 'resource'
  | 'field'
  | 'contract'
  | 'capability'
  | 'workflow'
  | 'step'
  | 'agent'
  | 'trigger'
  | 'host-boundary'
  | 'unresolved';
export type RelationKind =
  | 'contains'
  | 'opens'
  | 'binds'
  | 'reads'
  | 'writes'
  | 'invokes'
  | 'requires'
  | 'triggers'
  | 'follows';
export interface DescriptionEvidence {
  readonly fragmentKey: string;
  readonly locator: string;
  readonly level: EvidenceLevel;
}
export interface DescriptionFragment {
  readonly key: string;
  readonly sourceKind: 'compiler' | 'activation' | 'profile' | 'pack' | 'host';
  readonly sourceRevision: string;
  readonly sourceDigest?: string;
}
export interface DescriptionEntity {
  readonly key: string;
  readonly kind: DescriptionKind;
  readonly localId: string;
  readonly revision?: string;
  readonly label: string;
  readonly explanation: string;
  readonly evidence: readonly DescriptionEvidence[];
}
export interface DescriptionOutcome {
  readonly kind: 'success' | 'error' | 'route' | 'branch' | 'timeout';
  readonly key?: string;
}
export interface DescriptionRelation {
  readonly key: string;
  readonly kind: RelationKind;
  readonly from: string;
  readonly to: string;
  readonly order?: number;
  readonly outcome?: DescriptionOutcome;
  readonly explanation: string;
  readonly evidence: readonly DescriptionEvidence[];
}
export interface DescriptionCoverage {
  readonly area: DescriptionArea;
  readonly status: 'declared' | 'partial' | 'opaque' | 'unavailable';
  readonly reasonCode?: DescriptionCode;
  readonly boundaryKey?: string;
}
export interface DescriptionIssue {
  readonly code: DescriptionCode;
  readonly fragmentKey?: string;
  readonly entityKey?: string;
}
export type SelectionStamp = {
  readonly graphKey: string;
  readonly scope: 'release-default';
} & (
  | {
      readonly state: 'selected';
      readonly activationVersion: string;
      readonly selectionRevision: string;
    }
  | { readonly state: 'none'; readonly selectionRevision: string }
  | { readonly state: 'unknown' }
);
export type DescriptionSnapshot = {
  readonly origin: 'built' | 'installed';
  readonly freshness: 'current' | 'stale' | 'unknown';
  readonly appVersion: string;
  readonly releaseVersion?: string;
  readonly deploymentRef?: string;
  readonly observedAt?: string;
  readonly selections: readonly SelectionStamp[];
};
export interface ApplicationDescription {
  readonly schema: typeof APPLICATION_DESCRIPTION_SCHEMA;
  readonly appId: string;
  readonly structureDigest: string;
  readonly snapshot: DescriptionSnapshot;
  readonly fragments: readonly DescriptionFragment[];
  readonly entities: readonly DescriptionEntity[];
  readonly relations: readonly DescriptionRelation[];
  readonly coverage: readonly DescriptionCoverage[];
  readonly issues: readonly DescriptionIssue[];
}
/** Passive allowlist output from an exact activation catalog read. */
export interface DescriptionActivationFacts {
  readonly graphId: string;
  readonly activationVersion: string;
  readonly graphVersion: string;
  readonly entry: string;
  readonly nodes: readonly { readonly id: string; readonly capability?: string }[];
  readonly edges: readonly {
    readonly from: string;
    readonly to: string;
    readonly outcome: DescriptionOutcome;
  }[];
  readonly bindings: readonly { readonly id: string; readonly revision: string }[];
}
