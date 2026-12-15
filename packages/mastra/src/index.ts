/**
 * `@victframework/mastra` — the optional Mastra-backed implementation of the
 * neutral VICT ProductAgent boundary (Stage 06A foundation).
 *
 * Dependency direction (AI-002): this package imports the neutral VICT
 * packages and the pinned Mastra packages. NO neutral VICT package imports
 * this package, and no neutral declaration mentions Mastra. Mastra
 * package names/versions live only inside this package (see
 * `compatibility.ts`).
 *
 * Stage 06A scope: adapter foundation — profile snapshots, the offline
 * deterministic model proof, pure helper tools, dedicated storage,
 * payload-safe tracing, retention/pruning, governed deletion/export, and
 * the version-upgrade harness. The full tool bridge, approvals, the final
 * `vict.agent-stream@1` wire schema, and SSE/HTTP transport are Stage 06B
 * (OPEN-015 stays open).
 */

export type { GovernedSkill, GovernedSkillAdmission, GovernedSkillPolicy, GovernedSkillScope } from './governed-skills.js';

// ---- Adapter compatibility marker + version-upgrade harness (MSTR-002) -----
export {
  MASTRA_ADAPTER_ID,
  MASTRA_ADAPTER_REVISION,
  MASTRA_PINNED_VERSIONS,
  MASTRA_ADAPTER_COMPATIBILITY,
  MASTRA_LICENSE_BOUNDARIES,
  mastraCompatibilityFingerprint,
  verifyMastraAdapterCompatibility,
  MASTRA_POSTGRES_ADAPTER_COMPATIBILITY,
  MASTRA_MANAGED_MEMORY_ADAPTER_COMPATIBILITY,
  MASTRA_SOURCE_RECALL_ADAPTER_COMPATIBILITY,
  MASTRA_RECOVERABLE_MEMORY_ADAPTER_COMPATIBILITY,
  MASTRA_POSTGRES_PINNED_VERSIONS,
  verifyMastraPostgresCompatibility,
} from './compatibility.js';
export type {
  MastraCompatibilityCheck,
  MastraCompatibilityReport,
  MastraPinnedPackageName,
} from './compatibility.js';

// ---- Deterministic offline model fixture (MSTR-010) -------------------------
export {
  createDeterministicOfflineModel,
  OFFLINE_MODEL_ID,
  OFFLINE_MODEL_IDENTITY,
  OFFLINE_MODEL_PROVIDER,
} from './offline-model.js';
export type {
  DeterministicOfflineModel,
  OfflineModelRecord,
  OfflineModelRecordedCallOptions,
  OfflineModelScript,
  OfflineModelStep,
  OfflineModelTextStep,
  OfflineModelToolCallStep,
  OfflineModelToolChainStep,
  OfflineModelThrowStep,
} from './offline-model.js';

// ---- The ProductAgentPort implementation ------------------------------------
export { GUARDRAIL_REJECTED_CODE, MastraProductAgent, VictMastraAdapterError } from './adapter.js';
export type {
  MastraAdapterErrorCode,
  MastraAdapterMetadata,
  MastraProductAgentConfig,
  MastraSharedConversationBinding,
  MastraSharedConversationMessage,
  MastraTracingPolicy,
} from './adapter.js';

// ---- Helper-tool bridge (§6.5) ----------------------------------------------
export {
  bridgeHelperToolToMastra,
  describeHelperToolBinding,
  sanitizeToolName,
} from './helper-tools.js';
export type { HelperToolFailure, HelperToolFailureCode } from './helper-tools.js';

// ---- Governed capability tool bridge (Stage 06B, amendment §7) --------------
export {
  bridgeCapabilityToolToMastra,
  buildCapabilityTools,
  canonicalArgDigest,
  CAPABILITY_TOOL_FAILURE_CODES,
  createCapabilityLiveRunRegistry,
  defaultBridgePolicy,
  isCapabilityToolFailureCode,
  normalizeCapabilityToolResultEvent,
  parseCapabilityReplayEnvelope,
  runWithBridgeTurnScope,
  safeArgumentSummary,
  sanitizeCapabilityToolName,
  validateHostQuietWriteApprovalPolicy,
} from './tool-bridge.js';
export type {
  BridgeCapabilityPolicy,
  BridgeTurnContext,
  CapabilityBridgeDeps,
  CapabilityInvoker,
  CapabilityLiveRunRegistry,
  CapabilityReplayVerdict,
  CapabilityResolver,
  CapabilityToolEventVerdict,
  CapabilityToolFailure,
  CapabilityToolFailureCode,
  HostQuietWriteApprovalEntry,
  HostQuietWriteApprovalPolicy,
  HostQuietWritePolicyFailureCode,
  ValidCapabilityReplay,
} from './tool-bridge.js';

// ---- Shared control-envelope inspection boundary (post-audit remediation) ---
export {
  CONTROL_MARKER_KEYS,
  captureControlRecord,
  capturedHasAnyControlMarker,
  capturedHasField,
  inspectControlField,
  rebuildPlainCapturedObject,
} from './control-envelope.js';
export type {
  CapturedControlField,
  CapturedControlRecord,
  InspectedControlField,
} from './control-envelope.js';

// ---- Model-facing presentation capture (B-1 remediation) ---------------------
export {
  PRESENTATION_BOUNDS,
  VictPresentationError,
  captureCapabilityDescription,
  capturePresentationSchema,
} from './presentation.js';
export type { PresentationCaptureErrorCode } from './presentation.js';

// ---- Recursive delivery-safe snapshot boundary (H-1 remediation) -------------
export { DELIVERY_SNAPSHOT_BOUNDS, captureDeliverySafeSnapshot } from './delivery-snapshot.js';
export type {
  DeliverySnapshotBounds,
  DeliverySnapshotResult,
  DeliveryUnsafeReason,
} from './delivery-snapshot.js';

// ---- Turn executor composition (Stage 06B) -----------------------------------
export { composeMastraTurnExecutor, prepareMastraTurnExecutor } from './turn-executor.js';
export type {
  MastraTurnComposition,
  MastraTurnExecutorDeps,
  PreparedMastraTurnExecutor,
} from './turn-executor.js';

// ---- Dedicated storage (MSTR-003, §8.2 envelope) ----------------------------
export {
  assertPlainStoreFileName,
  createDedicatedMastraStore,
  MAX_RETENTION_AGE_MS,
  resolveProtectedStoreDir,
  restrictStorePathPermissions,
  VictMastraStorageError,
} from './storage.js';
export type { DedicatedMastraStore, DedicatedMastraStoreOptions } from './storage.js';

// ---- Bounded hosted PostgreSQL profile (additive; local profile unchanged) --
export {
  createPostgresMastraStore,
  HostedPostgresMastraStore,
  HostedMastraThreadCoordinator,
  VictMastraPostgresError,
} from './postgres-storage.js';
export type {
  MastraPostgresCoordination,
  PostgresMastraStoreOptions,
  DedicatedPostgresMastraStore,
} from './postgres-storage.js';
export type {
  VictMastraStore,
  MastraThreadCoordination,
  MastraThreadTurnHandle,
} from './storage-types.js';
export { MastraSanitizedLogger } from './safe-logger.js';
export type { MastraSafeLogRecord, MastraSafeLogSink } from './safe-logger.js';

// ---- Memory lifecycle (MSTR-011) ---------------------------------------------
export {
  createGovernedMemoryDeletionPort,
  MastraConversationExportPort,
  MastraMemoryDeletionPort,
  MastraThreadCoordinator,
  MastraThreadFenceError,
  VictMastraCompositionError,
  conversationIdForThreadId,
  executeMemoryPrune,
  fenceCompletedDeletions,
  mastraResourceIdForActor,
  mastraThreadIdForConversation,
} from './memory.js';
export type { MastraMemoryLifecycleOptions, MastraMemoryPruneResult } from './memory.js';

export {
  MastraMemoryService,
  VictNativeMemoryError,
  MASTRA_NATIVE_MEMORY_REVISION,
} from './native-memory.js';
export type {
  MastraNativeMemoryConfig,
  MemoryWriteRequest,
  MemoryContextTurnRequest,
  MemoryInspection,
  MemoryObservationView,
  MemoryMutationResult,
  MemoryPurgeResult,
} from './native-memory.js';

export type {
  InputValidationFeedbackPolicy,
  InputValidationFeedbackResolver,
  SafeInputValidationIssue,
  InputValidationRule,
} from './input-validation-feedback.js';
export { inputValidationFeedback as formatInputValidationFeedback } from './input-validation-feedback.js';

export type { NativeRecallAccessPolicy } from './native-recall.js';

export type { NativeMemoryAuthority, NativeMemorySourceAuthority } from './postgres-storage.js';

export { checkMastraRouterModel, listMastraRouterProviders, MastraRouterBindingError, prepareMastraRouterModelFactory } from './provider-model.js';
export type { MastraRouterConnection, MastraRouterProviderOption } from './provider-model.js';

export { createMastraProviderSummarySource } from './provider-summary.js';
export type {
  MastraProviderSummarySource,
  MastraProviderSummaryBinding,
  MastraProviderSummaryPart,
  MastraReasoningRoute,
} from './provider-summary.js';

export { createMastraChatGPTPlanTextModel, createMastraChatGPTPlanModelAdapter } from './chatgpt-plan-text-model.js';
export type { MastraChatGPTPlanTextModel } from './chatgpt-plan-text-model.js';

export { checkMastraCompatibleModel, CUSTOM_OPENAI_COMPATIBLE_PROVIDER, normalizeMastraCompatibleEndpoint, prepareMastraCompatibleModelFactory } from './custom-provider.js';
export { createMastraConversationBranchPort, VictMastraBranchError } from './conversation-branch.js';
export type { MastraConversationBranchOptions, MastraBranchMessage, MastraBranchRelation } from './conversation-branch.js';

export { readMastraRouterReasoningCatalog, type MastraRouterReasoningCatalog, type MastraRouterReasoningOption } from './router-reasoning-catalog.js';

export { getMastraZaiCodingPlanReasoning } from './zai-coding-plan-reasoning.js';

export { createMastraProviderCapabilityResolver, mastraProviderMeetsRequirements } from './provider-capabilities.js';
export type { MastraProviderCapability, MastraCapabilityStatus, MastraProviderConnectionState, MastraProviderModelIdentity, MastraProviderCapabilityEvidence, MastraProviderTransportCapabilities, MastraProviderCapabilityQuery, MastraProviderCapabilityDecision } from './provider-capabilities.js';
export { describeMastraRouterModelCapabilities } from './router-capability-evidence.js';

export { strictSharedWorkingMemoryEgress } from './shared-working-memory.js';
export type { SharedWorkingMemoryAdmission, SharedWorkingMemoryPolicy, SharedWorkingMemoryScope } from './shared-working-memory.js';

export { governedFileContextRoute, governedPdfFileContextRoute, governedPdfFileContext, snapshotGovernedPdf } from './governed-file-context.js';
export type { GovernedFileContextPermit, GovernedFileContextRead, GovernedFileContextScope } from './governed-file-context.js';
export type { MastraSelectedFilePolicy } from './adapter.js';

export {governedToolSearchTools, type GovernedToolSearchPolicy, type GovernedToolSearchScope, type GovernedToolSearchAdmission, type GovernedToolSearchHelper} from './governed-tool-search.js';
export {governedSkillToolNames} from './governed-skills.js';

export { governedPngFileContext, snapshotGovernedPng } from './governed-png-file.js';

export {
  probeVictReadOnlyMcpFixture,
  type VictReadOnlyMcpFixtureObservation,
  type VictReadOnlyMcpFixtureTransport,
} from './mcp-read-only-fixture.js';
