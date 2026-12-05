import {
  APPLICATION_DESCRIPTION_SCHEMA,
  descriptionAreas,
  type ApplicationDescription,
  type DescriptionEntity,
  type DescriptionRelation,
} from '@victframework/sdk';
import { DescriptionError, descriptionDigest, structuralToken } from './description.js';

const invalid = (): never => {
  throw new DescriptionError('INVALID_EVIDENCE');
};
const record = (v: unknown, allowed: string): Record<string, unknown> => {
  if (
    typeof v !== 'object' ||
    v === null ||
    Array.isArray(v) ||
    Object.keys(v).some((k) => !allowed.split(' ').includes(k))
  )
    return invalid();
  return v as Record<string, unknown>;
};
const array = (v: unknown): unknown[] => (Array.isArray(v) && v.length <= 50000 ? v : invalid());
const string = (v: unknown, max = 2048): string =>
  typeof v === 'string' && v.length > 0 && v.length <= max ? v : invalid();
const one = (v: unknown, options: string): void => {
  if (typeof v !== 'string' || !options.split(' ').includes(v)) invalid();
};
const token = (v: unknown) => structuralToken(string(v, 192));
const code =
  'SOURCE_UNAVAILABLE SOURCE_CONFLICT CAPTURE_CHANGED UNRESOLVED_TARGET AMBIGUOUS_RELATION OPAQUE_BOUNDARY UNSAFE_FIELD INVALID_EVIDENCE';
const kinds =
  'application route screen document node view form action resource field contract capability workflow step agent trigger host-boundary unresolved';
const relations = 'contains opens binds reads writes invokes requires triggers follows';
const choice = 'success error route branch timeout';
function unique(values: readonly string[]) {
  if (new Set(values).size !== values.length) invalid();
}

/** Read JSON, validate the closed wire contract and exact digest. Does not check live freshness. */
export function parseApplicationDescription(json: string): ApplicationDescription {
  if (typeof json !== 'string' || json.length > 16000000) return invalid();
  try {
    const data = record(
      JSON.parse(json),
      'schema appId structureDigest snapshot fragments entities relations coverage issues',
    );
    if (data.schema !== APPLICATION_DESCRIPTION_SCHEMA) return invalid();
    const app = token(data.appId);
    const snapshot = record(
      data.snapshot,
      'origin freshness appVersion releaseVersion deploymentRef observedAt selections',
    );
    one(snapshot.origin, 'built installed');
    one(snapshot.freshness, 'current stale unknown');
    token(snapshot.appVersion);
    const selections = array(snapshot.selections);
    if (snapshot.origin === 'built') {
      if (
        snapshot.freshness !== 'unknown' ||
        snapshot.releaseVersion !== undefined ||
        snapshot.deploymentRef !== undefined ||
        snapshot.observedAt !== undefined ||
        selections.length !== 0
      )
        return invalid();
    } else {
      token(snapshot.releaseVersion);
      token(snapshot.deploymentRef);
      const time = string(snapshot.observedAt, 28);
      if (!Number.isFinite(Date.parse(time)) || new Date(time).toISOString() !== time)
        return invalid();
    }
    const graphKeys = selections.map((entry) => {
      const item = record(entry, 'graphKey scope state selectionRevision activationVersion');
      one(item.scope, 'release-default');
      one(item.state, 'selected none unknown');
      if (
        item.state === 'unknown' &&
        (item.selectionRevision !== undefined || item.activationVersion !== undefined)
      )
        return invalid();
      if (item.state !== 'unknown') token(item.selectionRevision);
      if (item.state === 'selected') token(item.activationVersion);
      else if (item.activationVersion !== undefined) return invalid();
      return string(item.graphKey);
    });
    unique(graphKeys);
    const fragments = array(data.fragments).map((entry) => {
      const item = record(entry, 'key sourceKind sourceRevision sourceDigest');
      one(item.sourceKind, 'compiler activation profile pack host');
      token(item.sourceRevision);
      if (item.sourceDigest !== undefined) token(item.sourceDigest);
      return token(item.key);
    });
    unique(fragments);
    const fragmentSet = new Set(fragments);
    const evidence = (values: unknown) => {
      const list = array(values);
      if (!list.length) return invalid();
      for (const value of list) {
        const e = record(value, 'fragmentKey locator level');
        if (!fragmentSet.has(token(e.fragmentKey))) return invalid();
        string(e.locator);
        one(e.level, 'planned compiled installed');
        if (snapshot.origin === 'built' && e.level === 'installed') return invalid();
      }
    };
    const entities = array(data.entities).map((entry) => {
      const item = record(entry, 'key kind localId revision label explanation evidence');
      const key = string(item.key);
      const keys = array(JSON.parse(key));
      if (
        keys.length !== 4 ||
        keys[0] !== app ||
        keys[1] !== item.kind ||
        keys[3] !== item.localId ||
        JSON.stringify(keys) !== key
      )
        return invalid();
      token(keys[2]);
      one(item.kind, kinds);
      token(item.localId);
      if (item.revision !== undefined) token(item.revision);
      string(item.label);
      string(item.explanation);
      evidence(item.evidence);
      return key;
    });
    unique(entities);
    const entitySet = new Set(entities);
    unique(
      array(data.relations).map((entry) => {
        const item = record(entry, 'key kind from to order outcome explanation evidence');
        const key = string(item.key);
        const keys = array(JSON.parse(key));
        const from = string(item.from),
          to = string(item.to);
        if (
          keys.length !== 6 ||
          keys[0] !== item.kind ||
          keys[1] !== from ||
          keys[2] !== to ||
          !entitySet.has(from) ||
          !entitySet.has(to) ||
          JSON.stringify(keys) !== key
        )
          return invalid();
        one(item.kind, relations);
        string(item.explanation);
        evidence(item.evidence);
        if (
          item.order !== undefined &&
          (!Number.isSafeInteger(item.order) || (item.order as number) < 0)
        )
          return invalid();
        if (item.outcome !== undefined) {
          const outcome = record(item.outcome, 'kind key');
          one(outcome.kind, choice);
          if (outcome.key !== undefined) token(outcome.key);
          if (keys[3] !== outcome.kind || keys[4] !== (outcome.key ?? null)) return invalid();
        } else if (keys[3] !== null || keys[4] !== null) return invalid();
        if (keys[5] !== null) token(keys[5]);
        return key;
      }),
    );
    const areas = array(data.coverage).map((entry) => {
      const item = record(entry, 'area status reasonCode boundaryKey');
      one(item.status, 'declared partial opaque unavailable');
      if (item.reasonCode !== undefined) one(item.reasonCode, code);
      if (item.boundaryKey !== undefined && !entitySet.has(string(item.boundaryKey)))
        return invalid();
      return string(item.area);
    });
    if (
      areas.length !== descriptionAreas.length ||
      descriptionAreas.some((area, i) => areas[i] !== area)
    )
      return invalid();
    for (const entry of array(data.issues)) {
      const item = record(entry, 'code fragmentKey entityKey');
      one(item.code, code);
      if (item.fragmentKey !== undefined && !fragmentSet.has(token(item.fragmentKey)))
        return invalid();
      if (item.entityKey !== undefined && !entitySet.has(string(item.entityKey))) return invalid();
    }
    const typed = data as unknown as ApplicationDescription;
    if (descriptionDigest(typed) !== data.structureDigest) return invalid();
    // A saved wire artifact certifies an observation, not its current alias.
    return typed.snapshot.freshness === 'current'
      ? { ...typed, snapshot: { ...typed.snapshot, freshness: 'unknown' } }
      : typed;
  } catch {
    return invalid();
  }
}

/** Pure reader 1: traverse declared structure, never invoke an action. */
export function readDescriptionJourney(
  artifact: ApplicationDescription,
  startKey: string,
  maxDepth = 8,
) {
  const all = new Map(artifact.entities.map((node) => [node.key, node]));
  if (!all.has(startKey) || !Number.isSafeInteger(maxDepth) || maxDepth < 0 || maxDepth > 20)
    return invalid();
  const bySource = new Map<string, DescriptionRelation[]>();
  for (const edge of artifact.relations) {
    const list = bySource.get(edge.from) ?? [];
    list.push(edge);
    bySource.set(edge.from, list);
  }
  const visited = new Set<string>();
  const nodes: DescriptionEntity[] = [];
  const edges: DescriptionRelation[] = [];
  const queue: [string, number][] = [[startKey, 0]];
  for (let offset = 0; offset < queue.length; offset++) {
    const [key, depth] = queue[offset]!;
    if (visited.has(key)) continue;
    visited.add(key);
    const node = all.get(key);
    if (!node) return invalid();
    nodes.push(node);
    if (depth >= maxDepth || node.kind === 'host-boundary' || node.kind === 'unresolved') continue;
    for (const edge of bySource.get(key) ?? []) {
      edges.push(edge);
      queue.push([edge.to, depth + 1]);
    }
  }
  return {
    nodes,
    edges,
    stops: nodes
      .filter((node) => node.kind === 'host-boundary' || node.kind === 'unresolved')
      .map((node) => node.key),
  };
}

/** Pure reader 2: compare structural facts separately from snapshot provenance. */
export function compareApplicationDescriptions(
  first: ApplicationDescription,
  second: ApplicationDescription,
) {
  if (first.appId !== second.appId) return invalid();
  const diff = <T extends DescriptionEntity | DescriptionRelation>(
    a: readonly T[],
    b: readonly T[],
  ) => {
    const left = new Map(a.map((item) => [item.key, item]));
    const right = new Map(b.map((item) => [item.key, item]));
    const content = (item: T) =>
      JSON.stringify(
        Object.fromEntries(Object.entries(item).filter(([key]) => key !== 'evidence')),
      );
    return {
      added: b.filter((item) => !left.has(item.key)).map((item) => item.key),
      removed: a.filter((item) => !right.has(item.key)).map((item) => item.key),
      changed: b
        .filter((item) => left.has(item.key) && content(left.get(item.key)!) !== content(item))
        .map((item) => item.key),
    };
  };
  const selectedFields = (x: ApplicationDescription['snapshot']['selections'][number]) => [
    x.state,
    'activationVersion' in x ? x.activationVersion : null,
    'selectionRevision' in x ? x.selectionRevision : null,
  ];
  const oldSelections = new Map(first.snapshot.selections.map((item) => [item.graphKey, item]));
  const newSelections = new Map(second.snapshot.selections.map((item) => [item.graphKey, item]));
  const selections = [...new Set([...oldSelections.keys(), ...newSelections.keys()])]
    .sort()
    .flatMap((graphKey) => {
      const before = oldSelections.get(graphKey),
        after = newSelections.get(graphKey);
      if (
        before &&
        after &&
        JSON.stringify(selectedFields(before)) === JSON.stringify(selectedFields(after))
      )
        return [];
      return [{ graphKey, before: before ?? null, after: after ?? null }];
    });
  const sources = JSON.stringify(first.fragments) !== JSON.stringify(second.fragments);
  return {
    entities: diff(first.entities, second.entities),
    relations: diff(first.relations, second.relations),
    selections,
    coverageChanged: JSON.stringify(first.coverage) !== JSON.stringify(second.coverage),
    provenanceChanged:
      sources ||
      first.snapshot.releaseVersion !== second.snapshot.releaseVersion ||
      first.snapshot.deploymentRef !== second.snapshot.deploymentRef,
  };
}
