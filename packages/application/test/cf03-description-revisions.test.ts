import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { APPLICATION_DEFINITION_SCHEMA_V3 } from '@victframework/sdk';
import type { UiDocument } from '@victframework/ui';
import {
  compileApplication,
  parseApplicationDescription,
  projectApplicationDescription,
} from '@victframework/application';

function document(revision: string, actionId: string): UiDocument {
  return {
    schema: 'vict.ui-document@1',
    id: 'chat.shared',
    revision,
    root: 'send',
    nodes: {
      send: {
        id: 'send',
        kind: 'element',
        tag: 'button',
        interactions: [{ on: 'click', action: 'invokeAction', actionId }],
        children: [],
      },
    },
    componentDefinitions: {},
    styleSources: {},
    tokens: {},
    conditions: {},
    assets: {},
    localState: {},
  };
}

function plan(revisions: readonly string[]) {
  const screens = revisions.map((revision, index) => ({
    id: 'screen.' + (index + 1),
    title: 'Chat ' + (index + 1),
    uiDocument: { documentId: 'chat.shared', revision },
  }));
  const result = compileApplication({
    application: {
      schema: APPLICATION_DEFINITION_SCHEMA_V3,
      id: 'app.description-revisions',
      revision: '1',
      name: 'Chat revision proof',
      routes: screens.map((screen, index) => ({
        id: screen.id,
        path: index === 0 ? '/' : '/chat/' + (index + 1),
        screenId: screen.id,
      })),
      screens,
      actions: [
        { id: 'chat.send', revision: '1', kind: 'local' },
        { id: 'archive.send', revision: '1', kind: 'local' },
      ],
      resources: [],
      views: [],
    },
    resources: [],
    uiDocuments: [
      { document: document('1', 'chat.send') },
      { document: document('2', 'archive.send') },
    ],
  });
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result.plan;
}

describe('CF03 read-only UI document projection', () => {
  it('keeps two mounted revisions and attributes each Send occurrence and action to its own source', () => {
    const compiled = plan(['1', '2', '2']);
    const artifact = projectApplicationDescription(compiled);
    const docs = artifact.entities.filter((entity) => entity.kind === 'document');
    const nodes = artifact.entities.filter((entity) => entity.kind === 'node');
    expect(docs).toHaveLength(2);
    expect(nodes).toHaveLength(2);
    expect(docs.map((item) => item.localId)).toEqual(['chat.shared', 'chat.shared']);
    expect(nodes.map((item) => item.localId)).toEqual(['send', 'send']);

    for (const [revision, actionId, screenIds] of [
      ['1', 'chat.send', ['screen.1']],
      ['2', 'archive.send', ['screen.2', 'screen.3']],
    ] as const) {
      const entry = docs.find((item) => item.revision === revision)!;
      const node = nodes.find((item) =>
        artifact.relations.some(
          (rel) => rel.kind === 'contains' && rel.from === entry.key && rel.to === item.key,
        ),
      )!;
      const expectedSource = artifact.fragments.find(
        (item) => item.key === entry.evidence[0]!.fragmentKey,
      )!;
      expect(expectedSource).toMatchObject({
        sourceKind: 'compiler',
        sourceRevision: revision,
        sourceDigest: compiled.uiDocuments?.['chat.shared@' + revision]?.contentDigest,
      });
      expect(node.evidence).toEqual([
        { level: 'compiled', fragmentKey: expectedSource.key, locator: node.key },
      ]);
      expect(
        artifact.relations
          .filter((rel) => rel.kind === 'contains' && rel.to === entry.key)
          .map((rel) => artifact.entities.find((item) => item.key === rel.from)!.localId),
      ).toEqual(screenIds);
      const invokes = artifact.relations.filter(
        (rel) => rel.kind === 'invokes' && rel.from === node.key,
      );
      expect(invokes).toHaveLength(1);
      expect(artifact.entities.find((item) => item.key === invokes[0]!.to)?.localId).toBe(actionId);
      expect(invokes[0]!.evidence).toEqual([
        { level: 'compiled', fragmentKey: expectedSource.key, locator: node.key },
      ]);
    }
    expect(parseApplicationDescription(JSON.stringify(artifact))).toEqual(artifact);
    expect(artifact.snapshot).toMatchObject({
      origin: 'built',
      freshness: 'unknown',
      selections: [],
    });
    const reversed = Object.fromEntries(Object.entries(compiled.screens).reverse());
    expect(projectApplicationDescription({ ...compiled, screens: reversed })).toEqual(artifact);
  });

  it('preserves the legacy wire bytes when a second catalog revision is not mounted', () => {
    const artifact = projectApplicationDescription(plan(['1']));
    expect(artifact.entities.find((item) => item.kind === 'document')?.key).toBe(
      '["app.description-revisions","document","app","chat.shared"]',
    );
    expect(artifact.entities.find((item) => item.kind === 'node')?.key).toBe(
      '["app.description-revisions","node","chat.shared","send"]',
    );
    expect(createHash('sha256').update(JSON.stringify(artifact)).digest('hex')).toBe(
      '883676e9966533ad4b15eae7d934d5aa4244e70a411e76dcb25f7247705fade1',
    );
  });
});
