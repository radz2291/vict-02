import {
  addHostBindingProvenance,
  readMeasuredHostBinding,
  type MeasuredHostHandle,
} from './measured-host-description.js';
import type {
  ApplicationDescription,
  DescriptionActivationFacts,
  SelectionStamp,
} from '@victframework/sdk';
import type { ApplicationPlan } from './compile.js';
import { readNativeHostEvidence, type NativeHostEvidenceHandle } from './native-binding.js';
import {
  computeReleaseVersion,
  compileApplicationRelease,
  type CompileReleaseContext,
  type FrozenApplicationRelease,
} from './release.js';
import {
  DescriptionError,
  projectApplicationDescription,
  projectNativeApplicationDescription,
  structuralKey,
  structuralToken,
} from './description.js';

/** A local host authority reports its active slot, not a draft or an inferred release. */
export interface DeploymentObservation {
  readonly deploymentRef: string;
  readonly alias: string;
  readonly generation: string;
  readonly appId: string;
  readonly appVersion: string;
  readonly releaseVersion: string;
  readonly structureDigest: string;
  /** Internal store scope. Compared only, never exported. */
  readonly storeScope: string;
  /** Internal distinction used to fail closed on an interrupted native capture. */
  readonly nativeBinding?: true;
}
export type RuntimeSelectionEvidence =
  | { readonly state: 'selected'; readonly activationVersion: string; readonly revision: string }
  | { readonly state: 'none'; readonly revision: string }
  | { readonly state: 'unknown' };
export interface LocalInstallationAuthorities {
  /** Must issue non-reused generations, or return unavailable. Read the active alias. */
  readDeployment(signal: AbortSignal): Promise<DeploymentObservation | undefined>;
  /** Capture the actual bound plan and the release/bindings it runs, not redeclared metadata. */
  readBinding(signal: AbortSignal): Promise<
    | {
        readonly plan: ApplicationPlan;
        readonly release: FrozenApplicationRelease;
        readonly context: CompileReleaseContext;
        readonly nativeEvidence?: NativeHostEvidenceHandle;
      }
    | undefined
  >;
  /** Host-owned variation: only a loader-issued exact mounted handle is accepted. */
  readHostBinding?(signal: AbortSignal): Promise<MeasuredHostHandle<object> | undefined>;
  /** Authoritative release default only. A graph without an absence stamp is unknown. */
  readSelection(
    graphId: string,
    storeScope: string,
    signal: AbortSignal,
  ): Promise<RuntimeSelectionEvidence>;
  /** An exact stored manifest read, without receiving the manifest body or any execution rights. */
  readActivationIdentity(
    activationVersion: string,
    storeScope: string,
    signal: AbortSignal,
  ): Promise<
    | {
        readonly graphId: string;
        readonly activationVersion: string;
        readonly structure?: DescriptionActivationFacts;
      }
    | undefined
  >;
  /** Bootstrap-owned declared release-default graph inventory. No run enumeration is allowed. */
  readonly graphIds: readonly string[];
}
export type CaptureDescriptionResult =
  | { readonly ok: true; readonly artifact: ApplicationDescription }
  | {
      readonly ok: false;
      readonly code:
        | 'SOURCE_UNAVAILABLE'
        | 'SOURCE_CONFLICT'
        | 'CAPTURE_CHANGED'
        | 'INVALID_EVIDENCE'
        | 'UNSAFE_FIELD';
    };

function sameDeployment(a: DeploymentObservation, b: DeploymentObservation): boolean {
  return (
    a.deploymentRef === b.deploymentRef &&
    a.alias === b.alias &&
    a.generation === b.generation &&
    a.appId === b.appId &&
    a.appVersion === b.appVersion &&
    a.releaseVersion === b.releaseVersion &&
    a.structureDigest === b.structureDigest &&
    a.storeScope === b.storeScope &&
    a.nativeBinding === b.nativeBinding
  );
}
function sameSelection(a: RuntimeSelectionEvidence, b: RuntimeSelectionEvidence): boolean {
  if (a.state === 'selected' && b.state === 'selected')
    return a.revision === b.revision && a.activationVersion === b.activationVersion;
  if (a.state === 'none' && b.state === 'none') return a.revision === b.revision;
  return a.state === 'unknown' && b.state === 'unknown';
}
function snapshotDeployment(value: DeploymentObservation): DeploymentObservation {
  return {
    deploymentRef: structuralToken(value.deploymentRef),
    alias: structuralToken(value.alias),
    generation: structuralToken(value.generation),
    appId: structuralToken(value.appId),
    appVersion: structuralToken(value.appVersion),
    releaseVersion: structuralToken(value.releaseVersion),
    structureDigest: structuralToken(value.structureDigest),
    storeScope: value.storeScope,
    ...(value.nativeBinding === true ? { nativeBinding: true } : {}),
  };
}
function copySelection(value: RuntimeSelectionEvidence): RuntimeSelectionEvidence {
  switch (value.state) {
    case 'none':
      return { state: 'none', revision: structuralToken(value.revision) };
    case 'selected':
      return {
        state: 'selected',
        revision: structuralToken(value.revision),
        activationVersion: structuralToken(value.activationVersion),
      };
    default:
      return { state: 'unknown' };
  }
}
export function createInstallationDescriptionCapture(
  authorities: LocalInstallationAuthorities,
  waitMs = 1500,
) {
  const list = [...new Set(authorities.graphIds.map(structuralToken))].sort();
  if (!Number.isSafeInteger(waitMs) || waitMs < 1 || waitMs > 10000 || list.length > 128) {
    throw new DescriptionError('INVALID_EVIDENCE');
  }
  return async function captureInstallation(
    expectedAppId: string,
  ): Promise<CaptureDescriptionResult> {
    const abort = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const changed = { ok: false, code: 'CAPTURE_CHANGED' } as const;
    const unknown = { ok: false, code: 'SOURCE_UNAVAILABLE' } as const;
    const conflict = { ok: false, code: 'SOURCE_CONFLICT' } as const;
    async function read(): Promise<CaptureDescriptionResult> {
      const expected = structuralToken(expectedAppId);
      const before = await authorities.readDeployment(abort.signal);
      if (!before) return unknown;
      const first = snapshotDeployment(before);
      if (first.appId !== expected || typeof first.storeScope !== 'string' || !first.storeScope)
        return conflict;
      const selections = new Map<string, RuntimeSelectionEvidence>();
      for (const graph of list)
        selections.set(
          graph,
          copySelection(await authorities.readSelection(graph, first.storeScope, abort.signal)),
        );
      const binding = await authorities.readBinding(abort.signal);
      const handle = await authorities.readHostBinding?.(abort.signal);
      if (first.nativeBinding) {
        const immediate = await authorities.readDeployment(abort.signal);
        if (!immediate || !sameDeployment(first, snapshotDeployment(immediate))) return changed;
      }
      if (binding && handle) return conflict;
      const measured = handle ? readMeasuredHostBinding(handle) : undefined;
      if (handle && !measured) return conflict;
      const plan = binding?.plan ?? measured?.plan;
      if (!plan) return unknown;
      if (plan.applicationId !== expected || plan.applicationVersion !== first.appVersion)
        return conflict;
      if (binding) {
        if (
          binding.release.releaseVersion !== first.releaseVersion ||
          computeReleaseVersion(binding.release.manifest) !== first.releaseVersion
        )
          return conflict;
        const validated = compileApplicationRelease(
          binding.release.manifest,
          plan,
          binding.context,
        );
        if (!validated.ok || validated.release.releaseVersion !== first.releaseVersion)
          return conflict;
      } else if (
        !measured ||
        measured.receipt.bindingVersion !== first.releaseVersion ||
        measured.receipt.appId !== expected ||
        measured.receipt.appVersion !== first.appVersion ||
        measured.receipt.structureDigest !== first.structureDigest
      )
        return conflict;
      const native = binding?.nativeEvidence
        ? readNativeHostEvidence(binding.nativeEvidence, plan)
        : undefined;
      if (Boolean(first.nativeBinding) !== Boolean(native)) return conflict;
      const compilerFacts = projectApplicationDescription(plan);
      if (compilerFacts.structureDigest !== first.structureDigest) return conflict;
      const stamps: SelectionStamp[] = [];
      const exactGraphs: DescriptionActivationFacts[] = [];
      for (const [graph, selection] of selections) {
        const graphKey = structuralKey(expected, 'workflow', 'app', graph);
        const scope = 'release-default' as const;
        if (selection.state === 'selected') {
          const exact = await authorities.readActivationIdentity(
            selection.activationVersion,
            first.storeScope,
            abort.signal,
          );
          if (first.nativeBinding) {
            const immediate = await authorities.readDeployment(abort.signal);
            if (!immediate || !sameDeployment(first, snapshotDeployment(immediate))) return changed;
          }
          if (
            !exact ||
            exact.graphId !== graph ||
            exact.activationVersion !== selection.activationVersion
          )
            return conflict;
          if (exact.structure) {
            if (
              exact.structure.graphId !== graph ||
              exact.structure.activationVersion !== selection.activationVersion
            )
              return conflict;
            exactGraphs.push(exact.structure);
          }
          stamps.push({
            graphKey,
            scope,
            state: 'selected',
            activationVersion: selection.activationVersion,
            selectionRevision: selection.revision,
          });
        } else if (selection.state === 'none') {
          stamps.push({ graphKey, scope, state: 'none', selectionRevision: selection.revision });
        } else {
          stamps.push({ graphKey, scope, state: 'unknown' });
        }
      }
      const activation = binding?.release.manifest.activation;
      if (
        activation?.kind === 'reference' &&
        !stamps.some(
          (stamp) =>
            stamp.state === 'selected' && stamp.activationVersion === activation.activationVersion,
        )
      )
        return unknown;
      if (
        native?.targets.some(
          (target) =>
            target.kind === 'workflow' &&
            !exactGraphs.some(
              (graph) =>
                graph.graphId === target.graphId &&
                graph.activationVersion === target.activationVersion,
            ),
        )
      )
        return unknown;
      let projected =
        exactGraphs.length || native
          ? projectNativeApplicationDescription(plan, exactGraphs, native)
          : compilerFacts;
      if (measured) projected = addHostBindingProvenance(projected, measured.receipt);
      for (const [graph, selection] of selections) {
        if (
          !sameSelection(
            selection,
            copySelection(await authorities.readSelection(graph, first.storeScope, abort.signal)),
          )
        )
          return changed;
      }
      const after = await authorities.readDeployment(abort.signal);
      if (!after || !sameDeployment(first, snapshotDeployment(after))) return changed;
      if (abort.signal.aborted) return unknown;
      const installed = <
        T extends
          ApplicationDescription['entities'][number] | ApplicationDescription['relations'][number],
      >(
        item: T,
      ) => ({
        ...item,
        evidence: item.evidence.map((value) => ({ ...value, level: 'installed' as const })),
      });
      return {
        ok: true,
        artifact: {
          ...projected,
          entities: projected.entities.map(installed),
          relations: projected.relations.map(installed),
          snapshot: {
            origin: 'installed',
            freshness: 'current',
            appVersion: first.appVersion,
            releaseVersion: first.releaseVersion,
            deploymentRef: first.deploymentRef,
            observedAt: new Date().toISOString(),
            selections: stamps,
          },
        },
      };
    }
    try {
      return await Promise.race([
        read(),
        new Promise<CaptureDescriptionResult>((resolve) => {
          timeout = setTimeout(() => {
            abort.abort();
            resolve(unknown);
          }, waitMs);
        }),
      ]);
    } catch (error) {
      if (error instanceof DescriptionError && error.code !== 'AMBIGUOUS_RELATION')
        return { ok: false, code: error.code };
      return { ok: false, code: 'INVALID_EVIDENCE' };
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
      abort.abort();
    }
  };
}
