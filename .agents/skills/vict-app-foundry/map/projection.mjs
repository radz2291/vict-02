import { createHash } from 'node:crypto';
export const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const need = (ok, message) => {
  if (!ok) throw new Error(message);
};
const str = (v) => typeof v === 'string' && v.length > 0;
const tuple = (key, length) => {
  let result;
  try {
    result = JSON.parse(key);
  } catch {
    throw new Error('Invalid scoped evidence key.');
  }
  need(Array.isArray(result) && result.length === length, 'Invalid scoped evidence key.');
  return result;
};
const mapKey = (kind, key) => encodeURIComponent(JSON.stringify([kind, key]));

export function projectInstalled(
  data,
  { filename = 'Installed evidence', native = false, sourceState = 'historical' } = {},
) {
  need(
    data?.schema === 'vict.application-description@1' && str(data.appId),
    'Expected vict.application-description@1.',
  );
  for (const k of ['entities', 'relations', 'fragments', 'coverage', 'issues'])
    need(Array.isArray(data[k]), 'Missing description collection: ' + k);
  need(
    data.snapshot?.origin === 'installed' &&
      str(data.snapshot?.observedAt) &&
      str(data.structureDigest),
    'Expected source-stamped installed evidence.',
  );
  const fragments = new Map();
  for (const f of data.fragments) {
    need(
      str(f.key) &&
        str(f.sourceKind) &&
        str(f.sourceRevision) &&
        str(f.sourceDigest) &&
        !fragments.has(f.key),
      'Invalid/duplicate source fragment.',
    );
    fragments.set(f.key, f);
  }
  const evidence = (values) => {
    need(Array.isArray(values) && values.length, 'Missing evidence.');
    return values.map((v) => {
      need(
        fragments.has(v.fragmentKey) && str(v.locator) && str(v.level),
        'Unresolved evidence fragment.',
      );
      return {
        fragmentKey: v.fragmentKey,
        locator: v.locator,
        level: v.level,
        ...fragments.get(v.fragmentKey),
      };
    });
  };
  const nodesByKey = new Map();
  for (const e of data.entities) {
    const [appId, entityKind, scope, localId] = tuple(e.key, 4);
    need(
      appId === data.appId &&
        entityKind === e.kind &&
        localId === e.localId &&
        str(localId) &&
        str(scope) &&
        str(e.label) &&
        str(e.explanation) &&
        !nodesByKey.has(e.key),
      'Invalid/duplicate entity.',
    );
    const sources = evidence(e.evidence);
    const n = {
      id: mapKey('entity', e.key),
      kind: e.kind === 'node' ? 'ui' : e.kind,
      sourceId: localId,
      label: e.label,
      summary: e.explanation,
      status: 'installed',
      source: {
        file: filename,
        path: sources[0].locator,
        revision: e.revision ?? sources[0].sourceRevision,
      },
      raw: {
        key: e.key,
        kind: e.kind,
        localId,
        scope,
        label: e.label,
        explanation: e.explanation,
        revision: e.revision,
        evidence: sources,
      },
      facts: [
        { label: 'Evidence level', value: sources.map((s) => s.level).join(', ') },
        { label: 'Source fragment', value: sources.map((s) => s.fragmentKey).join(', ') },
      ],
      incomplete: ['host-boundary', 'contract', 'capability'].includes(e.kind),
    };
    if (e.kind === 'node') {
      n.uiKind = 'node';
      n.uiKindLabel = 'Declared UI surface';
    }
    nodesByKey.set(e.key, n);
  }
  const relations = new Set(),
    children = new Map();
  const edges = data.relations.map((r) => {
    const [kind, from, to] = tuple(r.key, 6);
    need(
      kind === r.kind &&
        from === r.from &&
        to === r.to &&
        str(kind) &&
        nodesByKey.has(from) &&
        nodesByKey.has(to) &&
        !relations.has(r.key),
      'Invalid, duplicate, or unresolved relation.',
    );
    relations.add(r.key);
    const sources = evidence(r.evidence);
    if (kind === 'contains') children.set(from, [...(children.get(from) ?? []), to]);
    return {
      id: mapKey('relation', r.key),
      source: nodesByKey.get(from).id,
      target: nodesByKey.get(to).id,
      label: kind + (r.outcome?.kind ? ' � ' + r.outcome.kind : ''),
      kind: kind === 'contains' ? 'containment' : kind === 'binds' ? 'binding' : 'relationship',
      key: r.key,
      relationKind: kind,
      explanation: r.explanation,
      sourcePath: sources[0].locator,
      evidence: sources,
      outcome: r.outcome,
      order: r.order,
    };
  });
  // UI lens membership is derived from existing containment, never a new relation.
  const nodes = [...nodesByKey.values()];
  for (const [key, screen] of nodesByKey) {
    if (screen.kind !== 'screen') continue;
    const visited = new Set([key]),
      queue = [key];
    while (queue.length) {
      for (const child of children.get(queue.shift()) ?? []) {
        if (visited.has(child)) continue;
        visited.add(child);
        const node = nodesByKey.get(child);
        if (node.kind === 'ui') node.screenId = screen.sourceId;
        if (node.kind === 'ui' || node.kind === 'document') queue.push(child);
      }
    }
  }
  const issues = data.coverage.map(
    (c) => c.area + ': ' + c.status + (c.reasonCode ? ' (' + c.reasonCode + ')' : ''),
  );
  issues.push(
    ...data.issues.map((i) => String(i.code) + (i.entityKey ? ' at ' + i.entityKey : '')),
  );
  const title = nodes.find((n) => n.kind === 'application')?.label ?? data.appId;
  return {
    schema: 'vict.app-map@1',
    app: {
      id: data.appId,
      name: title.replace(/^app /, '').replace(/\b\w/g, (c) => c.toUpperCase()),
      revision: data.snapshot.releaseVersion ?? data.structureDigest,
      applicationSchema: data.schema,
      example: false,
      proposed: false,
    },
    nodes,
    edges,
    issues,
    provenance: {
      filename,
      structureDigest: data.structureDigest,
      fragments: data.fragments,
      snapshot: data.snapshot,
      coverage: data.coverage,
    },
    verification: {
      description:
        'Installed description observed ' +
        data.snapshot.observedAt +
        ' (' +
        String(data.snapshot.deploymentRef ?? 'unlabelled deployment') +
        '). ' +
        (native
          ? 'Native loopback installed description (' + sourceState + '). Not runtime verification.'
          : 'Historical file, not live deployment or runtime verification.'),
    },
    documents: [],
    viewData: {},
    viewFields: {},
    actionInputs: {},
    routeIds: [],
    previewUrl: null,
  };
}
