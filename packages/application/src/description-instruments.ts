import type {
  ApplicationDescription,
  DescriptionEntity,
  DescriptionRelation,
} from '@victframework/sdk';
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
    source: source(a),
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
