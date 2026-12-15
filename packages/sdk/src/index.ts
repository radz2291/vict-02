/**
 * `@victframework/sdk` — the stable authoring ABI for Vict.
 *
 * Stage 04 corrected the dependency direction: the SDK is a lightweight
 * authoring layer BELOW the kernel and runtime, so capability-pack and
 * application authors can install and import `@victframework/sdk` without
 * installing the runtime:
 *
 *   @victframework/contracts -> @victframework/sdk -> @victframework/kernel -> @victframework/runtime
 *
 * This base surface is schema-library neutral and framework neutral:
 * - NO runtime composition APIs are exported here. Import `createRuntime`
 *   and friends explicitly from `@victframework/runtime`.
 * - No Zod, Svelte, or runtime implementation type appears in these
 *   declarations. Optional Zod convenience lives in `@victframework/sdk/zod`.
 * - Official factories return immutable (deep-frozen) definitions.
 */

// ---- Neutral executable contracts and structured results -----------------
export {
  defineContract,
  validateContractIdentity,
  neutralJsonContract,
} from '@victframework/contracts';
export type {
  Contract,
  ContractDefinition,
  ContractIssue,
  ContractResult,
  VictError,
} from '@victframework/contracts';
export { ContractDefinitionError } from '@victframework/contracts';
export type { ContractDefinitionErrorCode } from '@victframework/contracts';
export { victError, errorSignalContract } from '@victframework/contracts';
export {
  describeReceived,
  formatPath,
  safeIssueMessage,
  sanitizeContractIssues,
  toSafeIssue,
  MAX_OBSERVABLE_ISSUES,
  SAFE_ISSUE_CODES,
  UNTRUSTED_ISSUE_CODE,
} from '@victframework/contracts';
export type {
  ObservableContractIssue,
  RawSchemaIssue,
  SafeIssueOptions,
} from '@victframework/contracts';

// ---- Capability authoring vocabulary (moved from kernel/runtime) ----------
export type {
  CapabilityConfigReader,
  CapabilityContext,
  CapabilityDefinition,
  CapabilitySecretReader,
  DoubleInvoke,
  EffectClass,
  ExecutionMode,
} from './capability.js';

// ---- Graph authoring vocabulary (moved from kernel) ------------------------
export type {
  ApplicationGraphDefinition,
  BranchEdgeDefinition,
  CapabilityNodeDefinition,
  CapabilityNodeFields,
  DecisionNodeDefinition,
  DecisionResult,
  ErrorEdgeDefinition,
  ForkNodeDefinition,
  GraphEdgeDefinition,
  GraphEdgeKind,
  GraphNodeDefinition,
  JoinNodeDefinition,
  RetryPolicy,
  RouteEdgeDefinition,
  SignalWaitDefinition,
  SuccessEdgeDefinition,
  TimeoutEdgeDefinition,
  TimerWaitDefinition,
  WaitNodeDefinition,
} from './graph.js';
export { MAX_BRANCH_COUNT, MAX_DELAY_MS_LIMIT, RETRY_MAX_ATTEMPTS_LIMIT } from './graph.js';

// ---- Capability packs --------------------------------------------------------
export {
  CAPABILITY_PACK_SCHEMA,
  VICT_AUTHORING_COMPAT_VERSION,
  defineCapabilityPack,
  satisfiesCompatibilityRange,
  validateCapabilityPack,
} from './pack.js';
export type {
  CapabilityPack,
  CapabilityPackBindings,
  CapabilityPackManifest,
  PackAmbiguityPolicy,
  PackCapabilityBinding,
  PackCapabilityDeclaration,
  PackConfigurationDescriptor,
  PackContractDeclaration,
  PackDocumentation,
  PackDoubleDeclaration,
  PackEvaluation,
  PackIssue,
  PackIssueCode,
  PackPermissionDeclaration,
  PackProvenance,
  PackSecretDescriptor,
  PackValidationOptions,
  PackValidationResult,
} from './pack.js';

// ---- Application / Resource / Release definitions ---------------------------
export {
  APPLICATION_DEFINITION_SCHEMA,
  APPLICATION_DEFINITION_SCHEMA_V2,
  APPLICATION_RELEASE_SCHEMA,
  FORM_FIELD_WIDGETS,
  RESOURCE_DEFINITION_SCHEMA,
  RESOURCE_PRESENTATION_WIDGETS,
  THEME_TOKEN_NAMES,
} from './application.js';
export type {
  ActionDefinition,
  ApplicationCompatibility,
  ApplicationDefinition,
  ApplicationRelease,
  BreadcrumbItem,
  ChartKind,
  ComponentReference,
  ComponentSource,
  DisabledCondition,
  FormBinding,
  FormField,
  ReleaseActivation,
  ReleaseGraphActivationReference,
  ReleaseDataAdapter,
  ReleaseComponentRegistry,
  ReleaseProvenance,
  ReleaseRenderer,
  ResourceDefinition,
  ResourceField,
  ResourceFieldType,
  ResourceMutation,
  ResourcePresentationHint,
  ResourceQuerySupport,
  ResourceRelationship,
  ScreenDefinition,
  ScreenRegion,
  ScreenStates,
  StatusTone,
  StatusToneMapping,
  Surface,
  SurfaceCondition,
  SurfaceRole,
  TabDefinition,
  TableColumn,
  ThemeDeclaration,
  ThemeTokenAssignment,
  ViewBinding,
} from './application.js';

// ---- Product-agent authoring vocabulary (Stage 06A) -------------------------
export { AGENT_PROFILE_SCHEMA, defineAgentProfile } from './agent.js';
export type {
  AgentAdapterCompatibilityAuthoring,
  AgentGenerationOptions,
  AgentModelProfileAuthoring,
  AgentProfileAuthoring,
  AgentReference,
  AgentTurnPolicy,
  BoundedAgentTurnPolicy,
  CancellationOnlyAgentTurnPolicy,
  BoundAgentReference,
} from './agent.js';

// ---- Authoring factories (immutable by construction) ------------------------
export {
  defineApplication,
  defineApplicationRelease,
  defineCapability,
  defineGraph,
  defineResource,
  VictAuthoringError,
  frozenCapture,
} from './authoring.js';
export type { AuthoringErrorCode } from './authoring.js';

// ---- Application @3 — canonical UI attachment (U1) --------------------------
export {
  APPLICATION_DEFINITION_SCHEMA_V3,
  APPLICATION_IDENTITY_SCHEMA_V3,
} from './application-v3.js';
export type {
  ApplicationDefinitionV3,
  ScreenDefinitionV3,
  UiDocumentCatalogEntry,
  UiDocumentPin,
  UiDocumentScreenReference,
} from './application-v3.js';
export * from './description.js';
