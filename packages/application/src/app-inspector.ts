import type {
  ApplicationDescription,
  DescriptionEntity,
  DescriptionRelation,
} from '@victframework/sdk';
import { parseApplicationDescription } from './description-reader.js';
import { structuralKey, structuralToken } from './description.js';
import type { NativeSelectedApplicationAssembly } from './native-application-assembly.js';
import type { NativeActionReceipt } from './native-binding.js';
import { sha256 } from './sha256.js';

export interface AppInspectorSourceSpan {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly endLine: number;
  readonly endColumn: number;
}
export interface AppInspectorSourceCapture {
  readonly state: 'draft' | 'saved';
  readonly evidence: {
    readonly schema: 'vict.composite-source-evidence@1';
    readonly applicationVersion: string;
    readonly files: readonly { readonly file: string; readonly sha256: string }[];
    readonly entries: readonly {
      readonly key: string;
      readonly span: AppInspectorSourceSpan;
      readonly purpose?: { readonly text: string; readonly span: AppInspectorSourceSpan };
    }[];
  };
  /** Trusted synchronous project-local reader. Never return source content to the viewer. */
  readonly readFile: (portablePath: string) => string | undefined;
}
export interface AppInspectorInstalledCapture {
  /** Native host observation, not a copied marker from the serialized description. */
  readonly freshness: ApplicationDescription['snapshot']['freshness'];
  /** Generation captured with this particular description, distinct from the live alias. */
  readonly observedGeneration: string;
  readonly appVersion: string;
  readonly generation: string;
  readonly releaseVersion: string;
  readonly structureDigest: string;
  readonly assembly?: NativeSelectedApplicationAssembly;
}
type MissingState = 'unavailable' | 'stale' | 'absent' | 'inapplicable';
type Missing = { readonly state: MissingState };
type Source =
  | Missing
  | {
      readonly state: 'matched';
      readonly revisionState: 'draft' | 'saved';
      readonly span: AppInspectorSourceSpan;
      readonly purpose?: { readonly text: string; readonly span: AppInspectorSourceSpan };
    };
export type AppInspectorEntity = DescriptionEntity & {
  readonly source: Source;
  readonly assemblyFact?:
    | {
        readonly kind: 'schedule';
        readonly intervalSeconds: number;
        readonly phaseSeconds?: number;
        readonly windowSeconds: number;
      }
    | { readonly kind: 'agent-profile'; readonly profileVersion: string };
};
export interface AppInspectorModel {
  readonly appId: string;
  readonly appVersion: string;
  readonly structureDigest: string;
  readonly origin: ApplicationDescription['snapshot']['origin'];
  readonly freshness: ApplicationDescription['snapshot']['freshness'];
  readonly entities: readonly AppInspectorEntity[];
  readonly relations: readonly DescriptionRelation[];
  readonly coverage: ApplicationDescription['coverage'];
  readonly issues: ApplicationDescription['issues'];
  readonly fragments: ApplicationDescription['fragments'];
  readonly layers: {
    readonly source:
      Missing | { readonly state: 'matched'; readonly revisionState: 'draft' | 'saved' };
    readonly draft: Missing | { readonly state: 'available'; readonly appVersion: string };
    readonly saved: Missing | { readonly state: 'available'; readonly appVersion: string };
    readonly compiled:
      | Missing
      | {
          readonly state: 'available';
          readonly appVersion: string;
          readonly structureDigest: string;
        };
    readonly installed:
      | Missing
      | {
          readonly state: 'current';
          readonly appVersion: string;
          readonly releaseVersion: string;
          readonly generation: string;
          readonly structureDigest: string;
        };
    readonly assembly: Missing | { readonly state: 'matched'; readonly assemblyVersion: string };
  };
}
const miss = (state: MissingState): Missing => ({ state });
const one = <T>(xs: readonly T[]): T | undefined => (xs.length === 1 ? xs[0] : undefined);
const tokenOK = (value: string): boolean => {
  try {
    structuralToken(value);
    return true;
  } catch {
    return false;
  }
};
function portable(file: string): boolean {
  return (
    typeof file === 'string' &&
    file.length <= 512 &&
    file.endsWith('.yaml') &&
    !/[\\:\p{Cc}\p{Cf}\p{Surrogate}]/u.test(file) &&
    file.split('/').every((part) => part && part !== '.' && part !== '..')
  );
}
function verifiedSpan(
  span: AppInspectorSourceSpan,
  content: string,
): AppInspectorSourceSpan | undefined {
  const { file, line, column, endLine, endColumn } = span;
  const lines = content.split(/\r?\n/u);
  const values = [line, column, endLine, endColumn];
  if (
    !values.every((n) => Number.isSafeInteger(n) && n > 0) ||
    line > endLine ||
    endLine > lines.length ||
    (line === endLine && column > endColumn) ||
    column > lines[line - 1]!.length + 1 ||
    endColumn > lines[endLine - 1]!.length + 1
  )
    return undefined;
  return { file, line, column, endLine, endColumn };
}
function createSourceLookup(
  description: ApplicationDescription,
  capture?: AppInspectorSourceCapture,
) {
  const { appVersion } = description.snapshot;
  const entities = new Map(description.entities.map((entity) => [entity.key, entity]));
  const fragments = new Map(description.fragments.map((fragment) => [fragment.key, fragment]));
  const parents = new Map<string, string[]>();
  for (const relation of description.relations) {
    if (relation.kind !== 'contains') continue;
    const list = parents.get(relation.to) ?? [];
    list.push(relation.from);
    parents.set(relation.to, list);
  }
  const compilerFragment = (entity: DescriptionEntity) =>
    one(
      entity.evidence
        .map(({ fragmentKey }) => fragments.get(fragmentKey))
        .filter((value) => value?.sourceKind === 'compiler'),
    );
  // Document identity comes from the actual contains chain, never a label or a
  // substring. Ambiguous/cyclic occurrences fail closed.
  function documentFor(entity: DescriptionEntity): DescriptionEntity | undefined {
    const visited = new Set<string>();
    let cursor: DescriptionEntity | undefined = entity;
    while (cursor?.kind === 'node' && !visited.has(cursor.key)) {
      visited.add(cursor.key);
      const key: string | undefined = one(parents.get(cursor.key) ?? []);
      cursor = key ? entities.get(key) : undefined;
    }
    if (cursor?.kind !== 'document') return undefined;
    const fragment = compilerFragment(cursor);
    return fragment?.key === compilerFragment(entity)?.key &&
      fragment?.sourceDigest &&
      cursor.revision === fragment.sourceRevision
      ? cursor
      : undefined;
  }
  const contentByFile = new Map<string, string | undefined>();
  const sidecar = capture?.evidence;
  const active =
    !!sidecar &&
    sidecar.schema === 'vict.composite-source-evidence@1' &&
    sidecar.applicationVersion === appVersion;
  const fileEntries = new Map<string, typeof nonNullFiles>();
  const entryGroups = new Map<string, typeof nonNullEntries>();
  const nonNullFiles = sidecar?.files ?? [];
  const nonNullEntries = sidecar?.entries ?? [];
  if (active) {
    for (const file of nonNullFiles)
      fileEntries.set(file.file, [...(fileEntries.get(file.file) ?? []), file]);
    for (const entry of nonNullEntries)
      entryGroups.set(entry.key, [...(entryGroups.get(entry.key) ?? []), entry]);
  }
  function contentFor(file: string) {
    if (!capture || !portable(file)) return undefined;
    if (contentByFile.has(file)) return contentByFile.get(file);
    const stamp = one(fileEntries.get(file) ?? []);
    let verified: string | undefined;
    try {
      if (stamp && /^[a-f0-9]{64}$/u.test(stamp.sha256)) {
        const bytes = capture.readFile(file);
        if (
          typeof bytes === 'string' &&
          bytes.length <= 512 * 1024 &&
          sha256(bytes) === stamp.sha256
        )
          verified = bytes;
      }
    } catch {
      /* Source access failure is not evidence. */
    }
    contentByFile.set(file, verified);
    return verified;
  }
  return (entity: DescriptionEntity, assemblyReference = false): Source => {
    if (
      !assemblyReference &&
      !['node', 'document', 'action', 'route', 'screen', 'resource', 'form', 'view'].includes(
        entity.kind,
      )
    )
      return miss('inapplicable');
    if (!capture || !sidecar || !active) return miss('unavailable');
    if (description.snapshot.freshness === 'stale') return miss('stale');
    let key: string;
    if (assemblyReference && entity.revision) {
      key = entity.kind + ':' + entity.localId + '@' + entity.revision;
    } else if (entity.kind === 'node' || entity.kind === 'document') {
      const doc = documentFor(entity);
      if (!doc?.revision) return miss('unavailable');
      const stamp = encodeURIComponent(doc.localId) + '@' + encodeURIComponent(doc.revision);
      // Match the source authoring node scoped to this exact rendered occurrence.
      // Branch placeholders and compiled-only render nodes are not authoring nodes.
      if (
        entity.kind === 'node' &&
        description.relations.some(
          (r) => r.kind === 'contains' && r.to === entity.key && r.outcome?.kind === 'branch',
        )
      )
        return miss('inapplicable');
      key =
        entity.kind === 'node'
          ? 'node:' + stamp + '/' + encodeURIComponent(entity.localId)
          : 'document:' + stamp;
    } else {
      const fragment = compilerFragment(entity);
      if (fragment?.sourceDigest !== appVersion) return miss('unavailable');
      key =
        entity.kind +
        ':' +
        entity.localId +
        (entity.kind === 'resource' && entity.revision ? '@' + entity.revision : '');
    }
    const group = entryGroups.get(key);
    const entry = one(group ?? []);
    if (!entry) return miss(group ? 'unavailable' : 'absent');
    const content = contentFor(entry.span.file);
    const span = content === undefined ? undefined : verifiedSpan(entry.span, content);
    if (!span || content === undefined) return miss('unavailable');
    if (!entry.purpose) return { state: 'matched', revisionState: capture.state, span };
    const declared = entry.purpose;
    if (
      declared.span.file !== span.file ||
      !declared.text.trim() ||
      declared.text.length > 240 ||
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Surrogate}]/u.test(declared.text)
    )
      return miss('unavailable');
    const purposeSpan = verifiedSpan(declared.span, content);
    if (!purposeSpan) return miss('unavailable');
    return {
      state: 'matched',
      revisionState: capture.state,
      span,
      purpose: { text: declared.text, span: purposeSpan },
    };
  };
}

export function projectAppInspector(options: {
  readonly descriptionJson: string;
  readonly compiledJson?: string;
  readonly installed?: AppInspectorInstalledCapture;
  readonly source?: AppInspectorSourceCapture;
}): AppInspectorModel {
  const description = parseApplicationDescription(options.descriptionJson);
  const { appId, structureDigest, snapshot, coverage, issues, fragments } = description;
  const { appVersion, origin } = snapshot;
  const compiled =
    options.compiledJson === undefined
      ? origin === 'built'
        ? description
        : undefined
      : parseApplicationDescription(options.compiledJson);
  const candidate = options.installed;
  const observedCurrent =
    origin === 'installed' && JSON.parse(options.descriptionJson).snapshot.freshness === 'current';
  const observedAuthority =
    candidate?.freshness === 'current' &&
    tokenOK(candidate.generation) &&
    tokenOK(candidate.observedGeneration);
  const mismatch =
    observedCurrent &&
    observedAuthority &&
    (candidate.generation !== candidate.observedGeneration ||
      candidate.appVersion !== appVersion ||
      candidate.releaseVersion !== snapshot.releaseVersion ||
      candidate.structureDigest !== structureDigest);
  const installed = observedCurrent && observedAuthority && !mismatch ? candidate : undefined;
  const freshness = installed ? 'current' : mismatch ? 'stale' : snapshot.freshness;
  const sourceLookup = createSourceLookup(
    { ...description, snapshot: { ...snapshot, freshness } },
    options.source,
  );
  const entities = description.entities.map((entity): AppInspectorEntity => ({
    ...entity,
    source: sourceLookup(entity),
  }));
  const relations = [...description.relations];
  const selected: AppInspectorModel['layers']['installed'] = installed
    ? {
        state: 'current',
        generation: installed.generation,
        releaseVersion: installed.releaseVersion,
        appVersion,
        structureDigest,
      }
    : miss(origin === 'built' ? 'inapplicable' : freshness === 'stale' ? 'stale' : 'unavailable');
  const sourceLayer = (state: 'draft' | 'saved') =>
    options.source?.state === state
      ? ({ state: 'available', appVersion: options.source.evidence.applicationVersion } as const)
      : miss('unavailable');
  const fragmentsWithAssembly = [...fragments];
  const assemblyLayer = appendAssembly(
    description,
    installed?.assembly,
    entities,
    relations,
    fragmentsWithAssembly,
    sourceLookup,
  );
  const matched = entities.some((entity) => entity.source.state === 'matched');
  return {
    appId,
    appVersion,
    structureDigest,
    origin,
    freshness,
    entities,
    relations,
    coverage,
    issues,
    fragments: fragmentsWithAssembly,
    layers: {
      source:
        matched && options.source
          ? { state: 'matched', revisionState: options.source.state }
          : miss(freshness === 'stale' ? 'stale' : 'unavailable'),
      draft: sourceLayer('draft'),
      saved: sourceLayer('saved'),
      compiled:
        compiled?.snapshot.origin === 'built' && compiled.appId === appId
          ? {
              state: 'available',
              appVersion: compiled.snapshot.appVersion,
              structureDigest: compiled.structureDigest,
            }
          : miss('unavailable'),
      installed: selected,
      assembly: assemblyLayer,
    },
  };
}

function appendAssembly(
  description: ApplicationDescription,
  assembly: NativeSelectedApplicationAssembly | undefined,
  entities: AppInspectorEntity[],
  relations: DescriptionRelation[],
  fragments: ApplicationDescription['fragments'][number][],
  sourceLookup: ReturnType<typeof createSourceLookup>,
): AppInspectorModel['layers']['assembly'] {
  if (!assembly)
    return miss(
      description.snapshot.origin === 'built'
        ? 'inapplicable'
        : description.snapshot.freshness === 'stale'
          ? 'stale'
          : 'unavailable',
    );
  const { appId, snapshot } = description;
  const appKey = structuralKey(appId, 'application', 'app', appId);
  const byKey = new Map(entities.map((entity) => [entity.key, entity]));
  if (
    assembly.appId !== appId ||
    assembly.applicationVersion !== snapshot.appVersion ||
    !tokenOK(assembly.assemblyVersion) ||
    !byKey.has(appKey)
  )
    return miss('unavailable');

  const selectedFlow = (graphId: string, activationVersion: string): string | undefined => {
    const key = structuralKey(appId, 'workflow', 'app', graphId);
    const flow = byKey.get(key);
    return flow?.revision === activationVersion &&
      flow.evidence.some((item) => item.level === 'installed') &&
      snapshot.selections.some((stamp) => stamp.graphKey === key &&
        stamp.state === 'selected' && stamp.activationVersion === activationVersion) ? key : undefined;
  };
  const matchesAgentActivation = (
    profiles: readonly {id: string; revision: string; profileVersion: string}[],
    bindings: readonly {id: string; revision: string; profileVersion: string; activationVersion: string}[],
  ) => bindings.length === profiles.length && profiles.every((profile, index) => {
    const binding = bindings[index];
    return binding && binding.id === profile.id && binding.revision === profile.revision &&
      binding.profileVersion === profile.profileVersion && tokenOK(binding.activationVersion);
  });
  const workflowBindings: {flowKey: string; agent: {id: string; revision: string; profileVersion: string}}[] = [];
  if (assembly.schema === 'vict.native-application-assembly@1') {
    const flowKey = selectedFlow(assembly.activation.graphId, assembly.activation.activationVersion);
    if (!flowKey) return miss('unavailable');
    if (assembly.workflowAgent) workflowBindings.push({ flowKey, agent: assembly.workflowAgent });
  } else if (assembly.schema === 'vict.native-composed-application-assembly@1') {
    if (!matchesAgentActivation(assembly.agentProfiles, assembly.agentActivations) ||
        !/^sha256:[a-f0-9]{64}$/u.test(assembly.contributionSetDigest)) return miss('unavailable');
    const distinctGraphs = new Set<string>(), distinctActions = new Set<string>();
    for (const {graphId, actionId, activationVersion, agent} of assembly.workflows) {
      const flowKey = selectedFlow(graphId, activationVersion);
      if (!flowKey || distinctGraphs.has(graphId) || distinctActions.has(actionId)) return miss('unavailable');
      distinctGraphs.add(graphId); distinctActions.add(actionId);
      const actionKey = structuralKey(appId, 'action', 'app', actionId);
      if (!relations.some(({kind, from, to}) => kind === 'invokes' && from === actionKey && to === flowKey))
        return miss('unavailable');
      if (agent) {
        const matched = assembly.agentActivations.some(({id, revision, profileVersion, activationVersion}) =>
          id === agent.id && revision === agent.revision && profileVersion === agent.profileVersion &&
          activationVersion === agent.activationVersion);
        if (!matched) return miss('unavailable');
        workflowBindings.push({ flowKey, agent });
      }
    }
    if (snapshot.selections.filter(({state}) => state === 'selected').length !== distinctGraphs.size ||
        assembly.schedules.some(({actionId}) => !distinctActions.has(actionId))) return miss('unavailable');
  } else if (
    assembly.schema !== 'vict.native-agent-application-assembly@1' ||
    snapshot.selections.length !== 0 || assembly.schedules.length !== 0 ||
    !assembly.agentProfiles.length || !matchesAgentActivation(assembly.agentProfiles, assembly.agentActivations)
  ) return miss('unavailable');

  // Contribute selected structure only; never serialize executable activations,
  // producer authority, or runtime payloads.
  const addedEntities: AppInspectorEntity[] = [];
  const addedRelations: DescriptionRelation[] = [];
  const fragmentKey = 'installed-assembly:' + assembly.assemblyVersion;
  if (fragments.some((fragment) => fragment.key === fragmentKey)) return miss('unavailable');
  const provenance = (locator: string) => [{ fragmentKey, locator, level: 'installed' as const }];
  const entity = (
    kind: 'agent' | 'trigger' | 'capability' | 'contract',
    localId: string,
    revision: string,
    explanation: string,
    assemblyFact?: AppInspectorEntity['assemblyFact'],
  ) => {
    const scope =
      kind === 'capability' || kind === 'contract'
        ? 'selected-assembly:' + sha256(revision)
        : 'selected-assembly';
    const key = structuralKey(appId, kind, scope, localId);
    if (!tokenOK(revision) || byKey.has(key)) throw new Error('Invalid assembly reference');
    const item = {
      key,
      kind,
      localId,
      label: localId,
      revision,
      explanation,
      evidence: provenance(kind + ':' + localId + '@' + revision),
      ...(assemblyFact ? { assemblyFact } : {}),
    };
    const withSource = { ...item, source: sourceLookup(item, true) };
    byKey.set(key, withSource);
    addedEntities.push(withSource);
    return key;
  };
  function link(kind: DescriptionRelation['kind'], from: string, to: string, explanation: string) {
    if (!byKey.has(from) || !byKey.has(to)) throw new Error('Invalid assembly relation');
    const key = JSON.stringify([kind, from, to, null, null, 'selected-assembly']);
    addedRelations.push({
      key,
      kind,
      from,
      to,
      explanation,
      evidence: provenance('assembly:' + kind),
    });
  }
  try {
    const profiles = new Map<string, { key: string; profileVersion: string }>();
    for (const profile of assembly.agentProfiles) {
      if (!tokenOK(profile.profileVersion)) throw new Error('Invalid profile stamp');
      const key = entity(
        'agent',
        profile.id,
        profile.revision,
        'Agent profile declared in the selected assembly. This does not establish a run.',
        { kind: 'agent-profile', profileVersion: profile.profileVersion },
      );
      profiles.set(JSON.stringify([profile.id, profile.revision]), {
        key,
        profileVersion: profile.profileVersion,
      });
      link('contains', appKey, key, 'Selected assembly declares this agent profile.');
    }
    for (const {flowKey, agent} of workflowBindings) {
      const profile = profiles.get(JSON.stringify([agent.id, agent.revision]));
      if (!profile || profile.profileVersion !== agent.profileVersion)
        throw new Error('Invalid workflow agent profile');
      link('binds', flowKey, profile.key, 'Selected workflow binds this exact declared agent profile.');
    }
    for (const schedule of assembly.schedules) {
      const actionKey = structuralKey(appId, 'action', 'app', schedule.actionId);
      if (
        schedule.kind !== 'utc-interval' ||
        !byKey.has(actionKey) ||
        !Number.isSafeInteger(schedule.intervalSeconds) ||
        schedule.intervalSeconds < 1 ||
        (schedule.phaseSeconds !== undefined && (!Number.isSafeInteger(schedule.phaseSeconds) ||
          schedule.phaseSeconds <= 0 || schedule.phaseSeconds >= schedule.intervalSeconds)) ||
        !Number.isSafeInteger(schedule.windowSeconds) ||
        schedule.windowSeconds < 1
      )
        throw new Error('Invalid schedule');
      const key = entity(
        'trigger',
        schedule.id,
        schedule.revision,
        'This schedule is declared in the selected assembly; occurrence and execution are not observed here.',
        {
          kind: 'schedule',
          intervalSeconds: schedule.intervalSeconds,
          ...(schedule.phaseSeconds !== undefined ? { phaseSeconds: schedule.phaseSeconds } : {}),
          windowSeconds: schedule.windowSeconds,
        },
      );
      link('contains', appKey, key, 'Selected assembly declares this schedule.');
      link('triggers', key, actionKey, 'Schedule names this exact declared action.');
    }
    for (const [kind, refs] of [
      ['contract', assembly.contractRefs],
      ['capability', assembly.capabilityRefs],
    ] as const) {
      for (const ref of refs) {
        // A registry reference alone proves neither use by a runtime step nor authority.
        const key = entity(
          kind,
          ref.id,
          ref.revision,
          'Exact registry reference in the selected assembly.',
        );
        link('requires', appKey, key, 'Selected assembly declares this registry reference.');
      }
    }
  } catch {
    return miss('unavailable');
  }
  fragments.push({
    key: fragmentKey,
    sourceKind: 'host',
    sourceRevision: assembly.assemblyVersion,
  });
  entities.push(...addedEntities);
  relations.push(...addedRelations);
  return { state: 'matched', assemblyVersion: assembly.assemblyVersion };
}

export interface AppInspectorAttemptRequest {
  readonly attemptId: string;
  readonly subjectKey: string;
}
export interface AppInspectorScopedReceipt extends NativeActionReceipt {
  readonly attemptId: string;
  readonly subjectKey: string;
  readonly structureDigest: string;
}
export type AppInspectorAttemptLookupResult =
  | { readonly state: 'denied' | 'absent' | 'unavailable' }
  | { readonly state: 'observed'; readonly receipt: AppInspectorScopedReceipt };
/**
 * Trusted separately authorized per-attempt receipt read. The callback owns
 * caller authorization and attempt-to-subject binding (including occurrence
 * identity for a schedule). Structure access never grants this permission.
 */
export async function inspectAppAttempt(
  model: AppInspectorModel,
  request: AppInspectorAttemptRequest,
  lookup?: (
    request: AppInspectorAttemptRequest,
  ) => AppInspectorAttemptLookupResult | Promise<AppInspectorAttemptLookupResult>,
): Promise<AppInspectorAttemptLookupResult | Missing> {
  if (!lookup) return { state: 'denied' };
  const installed = model.layers.installed;
  if (installed.state !== 'current')
    return miss(installed.state === 'stale' ? 'stale' : 'unavailable');
  if (!tokenOK(request.attemptId)) return miss('unavailable');
  const subject = model.entities.find((entity) => entity.key === request.subjectKey);
  if (!subject || (subject.kind !== 'trigger' && subject.kind !== 'action'))
    return miss('inapplicable');
  const key =
    subject.kind === 'action'
      ? subject.key
      : one(model.relations.filter((r) => r.kind === 'triggers' && r.from === subject.key))?.to;
  const action = model.entities.find((entity) => entity.key === key && entity.kind === 'action');
  if (!action) return miss('unavailable');
  let result: AppInspectorAttemptLookupResult;
  try {
    result = await lookup({ attemptId: request.attemptId, subjectKey: request.subjectKey });
  } catch {
    return miss('unavailable');
  }
  if (result.state !== 'observed') return { state: result.state };
  const receipt = result.receipt;
  if (
    receipt.attemptId !== request.attemptId ||
    receipt.subjectKey !== request.subjectKey ||
    receipt.generation !== installed.generation ||
    receipt.releaseVersion !== installed.releaseVersion ||
    receipt.structureDigest !== model.structureDigest ||
    receipt.actionId !== action.localId ||
    (receipt.effect !== 'acknowledged' && receipt.effect !== 'uncertain')
  )
    return miss('unavailable');
  if (receipt.activationVersion !== undefined) {
    const exact = model.relations
      .filter((r) => r.kind === 'invokes' && r.from === action.key)
      .some((r) =>
        model.entities.some(
          (e) =>
            e.key === r.to && e.kind === 'workflow' && e.revision === receipt.activationVersion,
        ),
      );
    if (!exact) return miss('unavailable');
  }
  if (receipt.runId !== undefined && (!receipt.activationVersion || !tokenOK(receipt.runId)))
    return miss('unavailable');
  if (
    receipt.runStatus !== undefined &&
    (!receipt.runId || !['completed', 'not-completed'].includes(receipt.runStatus))
  )
    return miss('unavailable');
  return {
    state: 'observed',
    receipt: {
      attemptId: request.attemptId,
      subjectKey: request.subjectKey,
      generation: installed.generation,
      releaseVersion: installed.releaseVersion,
      structureDigest: model.structureDigest,
      actionId: action.localId,
      effect: receipt.effect,
      ...(receipt.activationVersion ? { activationVersion: receipt.activationVersion } : {}),
      ...(receipt.runId ? { runId: receipt.runId } : {}),
      ...(receipt.runStatus ? { runStatus: receipt.runStatus } : {}),
    },
  };
}
