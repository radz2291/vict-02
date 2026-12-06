import type {
  ApplicationDescription,
  DescriptionEntity,
  DescriptionRelation,
} from '@victframework/sdk';
import type { AppInspectorEntity, AppInspectorModel } from './app-inspector.js';
import { parseApplicationDescription } from './description-reader.js';
import { DescriptionError } from './description.js';

export type DescriptionTraceDirection = 'upstream' | 'downstream';
export interface DescriptionTraceOptions {
  readonly direction: DescriptionTraceDirection;
  readonly depth?: number;
  readonly nodes?: number;
  readonly edges?: number;
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const size = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
const invalid = (): never => {
  throw new DescriptionError('INVALID_EVIDENCE');
};
const hardOutputLimit = 128 * 1024;
const outputReserve = 1536;

const source = (a: ApplicationDescription) => ({
  origin: a.snapshot.origin,
  freshness: a.snapshot.freshness,
  appId: a.appId,
  appVersion: a.snapshot.appVersion,
  releaseVersion: a.snapshot.releaseVersion,
  deploymentRef: a.snapshot.deploymentRef,
  observedAt: a.snapshot.observedAt,
  structureDigest: a.structureDigest,
});
const node = (n: DescriptionEntity) => ({ key: n.key, kind: n.kind, localId: n.localId });
const edge = (e: DescriptionRelation) => ({
  key: e.key,
  kind: e.kind,
  from: e.from,
  to: e.to,
  order: e.order,
  outcome: e.outcome,
  sources: [...new Set(e.evidence.map((x) => x.fragmentKey))].sort(compare).slice(0, 4),
  additionalSources: Math.max(0, new Set(e.evidence.map((x) => x.fragmentKey)).size - 4),
});
const bound = (v: number | undefined, d: number, min: number, max: number) => {
  const n = v ?? d;
  if (!Number.isSafeInteger(n) || n < min || n > max) return invalid();
  return n;
};

/** Detached, passive briefing. No input free text or runtime facts are promoted to output. */
export function readDescriptionBriefing(json: string) {
  const a = parseApplicationDescription(json);
  const counts: Record<string, number> = Object.create(null);
  for (const n of a.entities) counts[n.kind] = (counts[n.kind] ?? 0) + 1;
  const entries = a.entities
    .filter((n) =>
      [
        'route',
        'screen',
        'document',
        'action',
        'workflow',
        'agent',
        'trigger',
        'host-boundary',
        'unresolved',
      ].includes(n.kind),
    )
    .sort((x, y) => compare(x.kind, y.kind) || compare(x.key, y.key));
  const entryPoints: ReturnType<typeof node>[] = [];
  const provenance = a.fragments
    .slice()
    .sort((x, y) => compare(x.key, y.key))
    .slice(0, 24)
    .map((f) => ({
      key: f.key,
      sourceKind: f.sourceKind,
      sourceRevision: f.sourceRevision,
      sourceDigest: f.sourceDigest,
    }));
  const result = {
    schema: 'vict.description-briefing@1',
    scope: 'detached-structure-only',
    source: source(a),
    coverage: a.coverage.map((c) => ({
      area: c.area,
      status: c.status,
      reasonCode: c.reasonCode,
      boundaryKey: c.boundaryKey,
    })),
    counts: Object.fromEntries(
      Object.keys(counts)
        .sort(compare)
        .map((k) => [k, counts[k]]),
    ),
    relations: a.relations.length,
    provenance,
    additionalProvenance: a.fragments.length - provenance.length,
    entryPoints,
    additionalEntryPoints: 0,
  } as const;
  let remaining = hardOutputLimit - outputReserve - size(result);
  for (const n of entries.slice(0, 48).map(node)) {
    const bytes = size(n) + 1;
    if (bytes > remaining) break;
    result.entryPoints.push(n);
    remaining -= bytes;
  }
  return { ...result, additionalEntryPoints: entries.length - result.entryPoints.length };
}

/** Read the declared directed graph only; never infer control flow or touch execution. */
export function readDescriptionTrace(
  json: string,
  startKey: string,
  options: DescriptionTraceOptions,
) {
  const a = parseApplicationDescription(json);
  return traceRelationships(a, source(a), startKey, options);
}

function traceRelationships<S>(
  a: Pick<ApplicationDescription, 'entities' | 'relations'>,
  sourceIdentity: S,
  startKey: string,
  options: DescriptionTraceOptions,
) {
  const direction = options?.direction;
  if (direction !== 'upstream' && direction !== 'downstream') return invalid();
  const limits = {
    depth: bound(options.depth, 6, 0, 20),
    nodes: bound(options.nodes, 64, 1, 128),
    edges: bound(options.edges, 96, 0, 256),
    outputBytes: hardOutputLimit,
  };
  const byKey = new Map(a.entities.map((n) => [n.key, n]));
  const start = byKey.get(startKey);
  if (!start) return invalid();
  const adjacency = new Map<string, DescriptionRelation[]>();
  for (const e of a.relations) {
    const index = direction === 'upstream' ? e.to : e.from;
    const list = adjacency.get(index) ?? [];
    list.push(e);
    adjacency.set(index, list);
  }
  const result = {
    schema: 'vict.description-trace@1',
    scope: 'detached-declared-relationships',
    source: sourceIdentity,
    direction,
    start: startKey,
    limits,
    nodes: [node(start)],
    edges: [] as ReturnType<typeof edge>[],
    stops: [] as { key: string; reason: 'host-boundary' | 'unresolved' }[],
    truncation: [] as {
      key: string;
      reason: 'depth' | 'nodes' | 'edges' | 'output';
      omittedEdges: number;
    }[],
    omittedByLimit: { depth: 0, nodes: 0, edges: 0, output: 0 },
    additionalTruncationSites: 0,
    additionalStops: 0,
  };
  let remaining = hardOutputLimit - outputReserve - size(result);
  const seen = new Set([startKey]);
  const queue: [DescriptionEntity, number][] = [[start, 0]];
  const frontier = new Map<string, (typeof result.truncation)[number]>();
  const stop = (item: (typeof result.stops)[number]) => {
    const bytes = size(item) + 1;
    if (bytes > remaining) {
      result.additionalStops++;
      return;
    }
    result.stops.push(item);
    remaining -= bytes;
  };
  const truncated = (
    key: string,
    reason: (typeof result.truncation)[number]['reason'],
    omittedEdges = 1,
  ) => {
    result.omittedByLimit[reason] += omittedEdges;
    const id = JSON.stringify([key, reason]);
    const existing = frontier.get(id);
    if (existing) {
      existing.omittedEdges += omittedEdges;
      return;
    }
    const item = { key, reason, omittedEdges };
    frontier.set(id, item);
    const bytes = size(item) + 24;
    if (bytes > remaining || result.truncation.length >= 128) {
      result.additionalTruncationSites++;
      return;
    }
    result.truncation.push(item);
    remaining -= bytes;
  };
  for (let i = 0; i < queue.length; i++) {
    const [current, depth] = queue[i]!;
    if (current.kind === 'host-boundary' || current.kind === 'unresolved') {
      stop({ key: current.key, reason: current.kind });
      continue;
    }
    const list = (adjacency.get(current.key) ?? []).sort(
      (x, y) =>
        compare(x.from, y.from) ||
        compare(x.kind, y.kind) ||
        (x.order ?? Number.MAX_SAFE_INTEGER) - (y.order ?? Number.MAX_SAFE_INTEGER) ||
        compare(x.key, y.key),
    );
    if (depth === limits.depth) {
      if (list.length) truncated(current.key, 'depth', list.length);
      continue;
    }
    for (const item of list) {
      if (result.edges.length >= limits.edges) {
        truncated(current.key, 'edges');
        continue;
      }
      const other = byKey.get(direction === 'upstream' ? item.from : item.to);
      if (!other) return invalid();
      const fresh = !seen.has(other.key);
      if (fresh && result.nodes.length >= limits.nodes) {
        truncated(current.key, 'nodes');
        continue;
      }
      const details = edge(item),
        otherNode = node(other);
      const bytes = size(details) + 1 + (fresh ? size(otherNode) + 1 : 0);
      if (bytes > remaining) {
        truncated(current.key, 'output');
        continue;
      }
      result.edges.push(details);
      remaining -= bytes;
      if (fresh) {
        seen.add(other.key);
        result.nodes.push(otherNode);
        queue.push([other, depth + 1]);
      }
    }
  }
  if (size(result) > hardOutputLimit) return invalid();
  return result;
}

/** Host-authorized in-process evidence, never an untrusted serialized model. */
export type AppInspectorReadAccess =
  | { readonly state: 'allowed'; readonly model: AppInspectorModel }
  | { readonly state: 'denied' | 'unavailable' };

const inspectionSchema = 'vict.installed-inspection@1' as const;
function installedInspection(access: AppInspectorReadAccess) {
  if (access.state !== 'allowed') return { state: access.state } as const;
  const { model } = access;
  const { installed, assembly } = model.layers;
  if (installed.state !== 'current' || model.freshness !== 'current') {
    const state =
      installed.state === 'stale' || model.freshness === 'stale' ? 'stale' : 'unavailable';
    return { state } as const;
  }
  return {
    state: 'available' as const,
    model,
    source: {
      appId: model.appId,
      appVersion: installed.appVersion,
      origin: 'installed' as const,
      freshness: 'current' as const,
      releaseVersion: installed.releaseVersion,
      generation: installed.generation,
      structureDigest: installed.structureDigest,
      ...(assembly.state === 'matched' ? { assemblyVersion: assembly.assemblyVersion } : {}),
    },
  };
}

function portableCitation(span: {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly endLine: number;
  readonly endColumn: number;
}) {
  return {
    file: span.file,
    line: span.line,
    column: span.column,
    endLine: span.endLine,
    endColumn: span.endColumn,
  };
}

function inspectionEntry(n: AppInspectorEntity) {
  const authored = n.source;
  return {
    ...node(n),
    revision: n.revision,
    source:
      authored.state === 'matched'
        ? {
            state: authored.state,
            revisionState: authored.revisionState,
            span: portableCitation(authored.span),
            ...(authored.purpose
              ? {
                  purpose: {
                    text: authored.purpose.text,
                    span: portableCitation(authored.purpose.span),
                  },
                }
              : {}),
          }
        : { state: authored.state },
    citations: n.evidence
      .slice(0, 4)
      .map(({ fragmentKey, locator, level }) => ({ fragmentKey, locator, level })),
    additionalCitations: Math.max(0, n.evidence.length - 4),
  };
}

const inspectionDomains = [
  ['ui', ['screen', 'document', 'node', 'view', 'form']],
  ['routes', ['route']],
  ['actions', ['action']],
  ['resources', ['resource', 'field']],
  ['contracts', ['contract']],
  ['capabilities', ['capability']],
  ['workflows', ['workflow', 'step']],
  ['agents', ['agent']],
  ['triggers', ['trigger']],
  ['host-boundaries', ['host-boundary', 'unresolved']],
] as const;

/** Bounded briefing for an already authorized current installed capture. */
export function readAppInspectorBriefing(access: AppInspectorReadAccess) {
  const input = installedInspection(access);
  if (input.state !== 'available') return { schema: inspectionSchema, state: input.state };
  const { model, source } = input;
  const byKind = new Map<string, AppInspectorEntity[]>();
  for (const entry of model.entities) {
    const same = byKind.get(entry.kind) ?? [];
    same.push(entry);
    byKind.set(entry.kind, same);
  }
  const domains = inspectionDomains.map(([area, kinds]) => {
    const entries = kinds.flatMap((kind) => byKind.get(kind) ?? []);
    const coverage = model.coverage.find((row) => row.area === area);
    return {
      area,
      count: entries.length,
      entries: [] as ReturnType<typeof inspectionEntry>[],
      additionalEntries: entries.length,
      sample: entries.sort((a, b) => compare(a.key, b.key)),
      coverage: coverage?.status ?? 'unavailable',
      ...(coverage?.reasonCode ? { reason: coverage.reasonCode } : {}),
      ...(model.layers.assembly.state === 'matched' &&
      ['agents', 'triggers', 'contracts', 'capabilities'].includes(area)
        ? { additionalEvidence: 'selected-assembly' as const }
        : {}),
    };
  });
  const result = {
    schema: inspectionSchema,
    state: 'available' as const,
    scope: 'authorized-installed-structure-only',
    source,
    authority: {
      state: 'structure-only',
      dispatch: false,
      receipts: false,
      grants: 'not-inferred',
    },
    domains: domains.map(({ sample: _sample, ...rest }) => rest),
    provenance: model.fragments
      .slice(0, 24)
      .map(({ key, sourceKind, sourceRevision, sourceDigest }) => ({
        key,
        sourceKind,
        sourceRevision,
        sourceDigest,
      })),
    additionalProvenance: Math.max(0, model.fragments.length - 24),
  };
  let remaining = hardOutputLimit - outputReserve - size(result);
  // Rotate across domains rather than spend the entire budget on one big screen.
  for (let i = 0; i < 12; i++) {
    for (const domain of domains) {
      const entity = domain.sample[i];
      if (!entity) continue;
      const entry = inspectionEntry(entity);
      const bytes = size(entry) + 1;
      if (bytes > remaining) continue;
      domain.entries.push(entry);
      remaining -= bytes;
    }
  }
  for (const domain of result.domains) domain.additionalEntries -= domain.entries.length;
  if (size(result) > hardOutputLimit) return invalid();
  return result;
}

/** Reuse the same typed-edge traversal and limits; never touch receipts or execution. */
export function readAppInspectorTrace(
  access: AppInspectorReadAccess,
  startKey: string,
  options: DescriptionTraceOptions,
) {
  const input = installedInspection(access);
  if (input.state !== 'available') return { schema: inspectionSchema, state: input.state };
  const trace = traceRelationships(input.model, input.source, startKey, options);
  const { schema: _detachedSchema, scope: _detachedScope, ...journey } = trace;
  const details: ReturnType<typeof inspectionEntry>[] = [];
  const result = {
    ...journey,
    schema: inspectionSchema,
    state: 'available' as const,
    scope: 'authorized-installed-declared-relationships',
    details,
    additionalDetails: trace.nodes.length,
  };
  let remaining = hardOutputLimit - outputReserve - size(result);
  const byKey = new Map(input.model.entities.map((entity) => [entity.key, entity]));
  for (const reached of trace.nodes) {
    const entity = byKey.get(reached.key);
    if (!entity) return invalid();
    const entry = inspectionEntry(entity);
    const bytes = size(entry) + 1;
    if (bytes > remaining) break;
    details.push(entry);
    remaining -= bytes;
  }
  result.additionalDetails -= details.length;
  if (size(result) > hardOutputLimit) return invalid();
  return result;
}
