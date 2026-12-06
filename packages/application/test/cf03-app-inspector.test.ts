import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { APPLICATION_DEFINITION_SCHEMA_V3 } from '@victframework/sdk';
import type { UiDocument } from '@victframework/ui';
import {
  compileApplication,
  parseApplicationDescription,
  projectApplicationDescription,
  projectAppInspector,
  inspectAppAttempt,
  type AppInspectorSourceCapture,
  type AppInspectorInstalledCapture,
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

function sourceCapture(appVersion: string): AppInspectorSourceCapture {
  const files = { 'declarations/send.yaml': 'send:\n  purpose: Compose a message.\n' };
  const file = 'declarations/send.yaml';
  const span = { file, line: 1, column: 1, endLine: 1, endColumn: 5 };
  return {
    state: 'saved',
    evidence: {
      schema: 'vict.composite-source-evidence@1',
      applicationVersion: appVersion,
      files: [{ file, sha256: createHash('sha256').update(files[file]).digest('hex') }],
      entries: [
        {
          key: 'node:chat.shared@1/send',
          span,
          purpose: { text: 'Compose a message.', span: { ...span, line: 2, endLine: 2 } },
        },
      ],
    },
    readFile: () => files[file],
  };
}

describe('CF03 App Map evidence boundaries', () => {
  it('matches purpose only on the exact document occurrence with attested portable source', () => {
    const artifact = projectApplicationDescription(plan(['1', '2']));
    const descriptionJson = JSON.stringify(artifact);
    const source = sourceCapture(artifact.snapshot.appVersion);
    const model = projectAppInspector({ descriptionJson, source });
    const nodes = model.entities.filter((entity) => entity.kind === 'node');
    expect(nodes).toHaveLength(2);
    expect(nodes.map(({ source }) => source.state).sort()).toEqual(['absent', 'matched']);
    expect(nodes.find(({ source }) => source.state === 'matched')?.source).toMatchObject({
      purpose: { text: 'Compose a message.' },
      span: { file: 'declarations/send.yaml', line: 1 },
    });
    expect(JSON.stringify(model)).not.toContain('purpose: Compose');
    expect(model.layers.compiled.state).toBe('available');
    expect(model.layers.installed.state).toBe('inapplicable');

    const boundaries: AppInspectorSourceCapture[] = [
      { ...source, readFile: () => 'changed' },
      { ...source, evidence: { ...source.evidence, applicationVersion: 'wrong-version' } },
      {
        ...source,
        evidence: {
          ...source.evidence,
          entries: [...source.evidence.entries, ...source.evidence.entries],
        },
      },
      {
        ...source,
        evidence: {
          ...source.evidence,
          entries: source.evidence.entries.map((entry) => ({
            ...entry,
            span: { ...entry.span, file: '../private.yaml' },
          })),
        },
        readFile: () => {
          throw Error('unsafe path opened');
        },
      },
    ];
    for (const wrong of boundaries) {
      const rejected = projectAppInspector({ descriptionJson, source: wrong });
      expect(rejected.layers.source.state).toBe('unavailable');
      expect(JSON.stringify(rejected)).not.toContain('Compose a message.');
    }
    expect(() =>
      projectAppInspector({
        descriptionJson: JSON.stringify({ ...artifact, privateRecord: 'secret' }),
      }),
    ).toThrow();
  });
  it('keeps the closed native wire reader, and never treats wire freshness or graph evidence as current or executable', async () => {
    const built = projectApplicationDescription(plan(['1']), [
      {
        graphId: 'follow-up',
        activationVersion: 'activation.1',
        graphVersion: '1',
        entry: 'entry',
        nodes: [{ id: 'entry' }],
        edges: [],
        bindings: [],
      },
    ]);
    const model = projectAppInspector({ descriptionJson: JSON.stringify(built) });
    expect(model.entities.some(({ kind }) => kind === 'workflow')).toBe(true);
    expect(model.entities.some(({ kind }) => kind === 'trigger' || kind === 'agent')).toBe(false);
    expect(
      model.relations.some(
        ({ kind, from }) =>
          kind === 'invokes' && model.entities.find(({ key }) => key === from)?.kind === 'action',
      ),
    ).toBe(false);
    const stamped = {
      ...built,
      snapshot: {
        ...built.snapshot,
        origin: 'installed',
        freshness: 'current',
        releaseVersion: 'release.1',
        deploymentRef: 'test',
        observedAt: '2026-12-06T00:00:00.000Z',
      },
    };
    expect(parseApplicationDescription(JSON.stringify(stamped)).snapshot.freshness).toBe('unknown');
    expect(
      projectAppInspector({ descriptionJson: JSON.stringify(stamped) }).layers.installed.state,
    ).toBe('unavailable');
    for (const freshness of ['unknown', 'stale'] as const) {
      const capture: AppInspectorInstalledCapture = {
        freshness: 'current',
        appVersion: built.snapshot.appVersion,
        releaseVersion: 'release.1',
        generation: 'generation.1',
        observedGeneration: 'generation.1',
        structureDigest: built.structureDigest,
      };
      const checked = projectAppInspector({
        descriptionJson: JSON.stringify({
          ...stamped,
          snapshot: { ...stamped.snapshot, freshness },
        }),
        installed: capture,
      });
      expect(checked.layers.installed.state).toBe(
        freshness === 'unknown' ? 'unavailable' : 'stale',
      );
      const request = { attemptId: 'known', subjectKey: checked.entities[0]!.key };
      expect(await inspectAppAttempt(checked, request)).toEqual({ state: 'denied' });
    }
  });
  it('separates attempt grants and effects, and rejects wrong attempt/instance/subject even on an exact installation', async () => {
    const artifact = projectApplicationDescription(plan(['1']));
    const installed: AppInspectorInstalledCapture = {
      freshness: 'current',
      appVersion: artifact.snapshot.appVersion,
      releaseVersion: 'rel.1',
      generation: 'gen.1',
      observedGeneration: 'gen.1',
      structureDigest: artifact.structureDigest,
    };
    const model = projectAppInspector({
      descriptionJson: JSON.stringify({
        ...artifact,
        snapshot: {
          ...artifact.snapshot,
          origin: 'installed',
          freshness: 'current',
          releaseVersion: installed.releaseVersion,
          deploymentRef: 'test',
          observedAt: '2026-12-06T00:00:00.000Z',
        },
      }),
      installed,
    });
    const action = model.entities.find(({ kind }) => kind === 'action')!;
    const request = { attemptId: 'test.1', subjectKey: action.key };
    const receipt = {
      ...request,
      structureDigest: model.structureDigest,
      generation: installed.generation,
      releaseVersion: installed.releaseVersion,
      actionId: action.localId,
      effect: 'uncertain' as const,
      privateRecord: 'never serialize this',
    };
    expect(model.layers.installed.state).toBe('current');
    const retained = projectAppInspector({
      descriptionJson: JSON.stringify({
        ...artifact,
        snapshot: {
          ...artifact.snapshot,
          origin: 'installed',
          freshness: 'current',
          releaseVersion: installed.releaseVersion,
          deploymentRef: 'test',
          observedAt: '2026-12-06T00:00:00.000Z',
        },
      }),
      // A -> B -> A: same release/version/digest, new active generation.
      installed: { ...installed, generation: 'gen.3' },
    });
    expect(retained.layers.installed.state).toBe('stale');
    expect(retained.freshness).toBe('stale');
    let lookedUp = false;
    const staleRead = await inspectAppAttempt(retained, request, () => {
      lookedUp = true;
      return { state: 'observed', receipt };
    });
    expect(staleRead).toEqual({ state: 'stale' });
    expect(lookedUp).toBe(false);
    expect(await inspectAppAttempt(model, request)).toEqual({ state: 'denied' });
    expect(await inspectAppAttempt(model, request, () => ({ state: 'absent' }))).toEqual({
      state: 'absent',
    });
    for (const wrong of [
      { subjectKey: 'other' },
      { attemptId: 'other' },
      { generation: 'other' },
      { actionId: 'unknown' },
      { structureDigest: 'other' },
      { activationVersion: 'guessed' },
    ]) {
      const rejected = await inspectAppAttempt(model, request, () => ({
        state: 'observed',
        receipt: { ...receipt, ...wrong },
      }));
      expect(rejected).toEqual({ state: 'unavailable' });
    }
    const result = await inspectAppAttempt(model, request, () => ({ state: 'observed', receipt }));
    expect(result).toMatchObject({ state: 'observed', receipt: { effect: 'uncertain' } });
    expect(JSON.stringify(result)).not.toContain('privateRecord');
  });
});
