import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import {
  compileApplication,
  parseApplicationDescription,
  projectApplicationDescription,
} from '@victframework/application';
import type { ApplicationDefinitionV3 } from '@victframework/sdk';
import type { UiDocument } from '@victframework/ui';
import { checked } from '../src/composite.js';
import { nativeOptions } from './fixtures/cf03-stage-01/adapter.mjs';

const inbox = 'declarations/inbox.yaml';
const outbox = 'declarations/outbox.yaml';
const marker = 'SYNTHETIC_PRIVATE_COMMENT_NOT_AN_EXPORTED_PURPOSE';
const fixtureDir = fileURLToPath(new URL('./fixtures/cf03-stage-01/', import.meta.url));
const copies: string[] = [];
afterEach(() => {
  for (const folder of copies.splice(0)) rmSync(folder, { recursive: true, force: true });
});
function tempFixture() {
  const folder = mkdtempSync(join(tmpdir(), 'vict-cf03-stage-01-'));
  copies.push(folder);
  cpSync(fixtureDir, folder, { recursive: true });
  return folder;
}

it('keeps both revisions scoped and follows the actual modular Send target without inventing a run', () => {
  const { plan, sourceEvidence } = checked(fixtureDir, nativeOptions);
  const description = projectApplicationDescription(plan);
  const parsed = parseApplicationDescription(JSON.stringify(description));
  expect(parsed).toEqual(description);
  expect(description.snapshot).toMatchObject({ origin: 'built', freshness: 'unknown' });
  expect(description.coverage.find(({ area }) => area === 'host-boundaries')?.status).toBe(
    'opaque',
  );
  const nodes = description.entities.filter((entity) => entity.kind === 'node');
  expect(nodes).toHaveLength(2);
  expect(new Set(nodes.map(({ key }) => key)).size).toBe(2);
  const target = (key: string) =>
    description.entities.find((entity) => entity.key === key) ??
    (() => {
      throw Error('Missing relationship endpoint');
    })();
  for (const [screenId, actionId, revision, sourceFile] of [
    ['screen.inbox', 'chat.send', '1', inbox],
    ['screen.outbox', 'chat.review', '2', outbox],
  ] as const) {
    const screen = description.entities.find((entity) => entity.localId === screenId);
    const document = description.relations.find(
      ({ from, kind, to }) =>
        kind === 'contains' && from === screen?.key && target(to).kind === 'document',
    );
    const button = description.relations.find(
      ({ from, kind, to }) =>
        kind === 'contains' && from === document?.to && target(to).kind === 'node',
    );
    expect(document?.to && target(document.to).revision).toBe(revision);
    const nativeOccurrences = Object.values(
      plan.documentPlans?.['chat.shared@' + revision]?.sourceMap ?? {},
    );
    expect(nativeOccurrences).toHaveLength(1);
    expect(nativeOccurrences[0]).toMatchObject({ sourceNodeId: 'send', componentInstancePath: [] });
    expect(
      sourceEvidence.entries.find(({ key }) => key === 'node:chat.shared@' + revision + '/send')
        ?.span.file,
    ).toBe(sourceFile);
    expect(sourceEvidence.files.find(({ file }) => file === sourceFile)?.sha256).toBe(
      createHash('sha256')
        .update(readFileSync(join(fixtureDir, sourceFile)))
        .digest('hex'),
    );
    const invocation = description.relations.filter(
      ({ from, kind }) => kind === 'invokes' && from === button?.to,
    );
    expect(invocation.map(({ to }) => target(to).localId)).toEqual([actionId]);
  }
  const send = description.entities.find(({ localId }) => localId === 'chat.send');
  const sendTargets = description.relations.filter(({ from }) => from === send?.key);
  expect(sendTargets.map(({ kind, to }) => [kind, target(to).localId])).toEqual(
    expect.arrayContaining([
      ['invokes', 'chat.save-message'],
      ['requires', 'chat.send-input'],
    ]),
  );
  expect(sourceEvidence).toMatchObject({
    schema: 'vict.composite-source-evidence@1',
    applicationVersion: plan.applicationVersion,
    entries: expect.arrayContaining([
      expect.objectContaining({
        key: 'node:chat.shared@1/send',
        span: expect.objectContaining({ file: inbox, line: 17, column: 9 }),
      }),
      expect.objectContaining({
        key: 'node:chat.shared@2/send',
        span: expect.objectContaining({ file: outbox, line: 17, column: 9 }),
      }),
    ]),
  });
});

it('gives editorial text and consumed UI text different identity rules', () => {
  const root = tempFixture();
  const original = checked(root, nativeOptions);
  const file = join(root, inbox);
  const before = readFileSync(file, 'utf8');
  writeFileSync(
    file,
    '# ' +
      marker +
      '\n' +
      before.replace(
        'Submit a message through the declared Send action.',
        'Send the current draft.',
      ),
  );
  const edited = checked(root, nativeOptions);
  expect(edited.plan.applicationVersion).toBe(original.plan.applicationVersion);
  expect(edited.sourceEvidence.files).not.toEqual(original.sourceEvidence.files);
  const key = 'node:chat.shared@1/send';
  const originalEntry = original.sourceEvidence.entries.find((entry) => entry.key === key);
  const editedEntry = edited.sourceEvidence.entries.find((entry) => entry.key === key);
  expect(editedEntry?.span.line).toBe((originalEntry?.span.line ?? 0) + 1);
  expect(editedEntry?.purpose?.text).toBe('Send the current draft.');
  expect(JSON.stringify(edited.sourceEvidence)).not.toContain(root);
  expect(JSON.stringify(edited.sourceEvidence)).not.toContain(marker);
  expect(JSON.stringify(projectApplicationDescription(edited.plan))).not.toContain(
    'Send the current draft.',
  );
  writeFileSync(file, before.replace('value: Send }', 'value: Send now }'));
  expect(checked(root, nativeOptions).plan.applicationVersion).not.toBe(
    original.plan.applicationVersion,
  );
});

function nativeDocument(revision: string, action: string, label: string): UiDocument {
  return {
    schema: 'vict.ui-document@1',
    id: 'chat.shared',
    revision,
    root: 'send',
    nodes: {
      send: {
        kind: 'component',
        id: 'send',
        definitionId: 'vict.catalog.button',
        revision: '1',
        props: { label: { type: 'literal', value: label } },
        outputs: { press: { invokeAction: { actionId: action, input: {} } } },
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

it('normalizes a supported TypeScript and readable YAML app to the same canonical meaning', () => {
  const application: ApplicationDefinitionV3 = {
    schema: 'vict.application@3',
    id: 'app.cf03-chat',
    name: 'CF03 Chat',
    revision: '1',
    composition: {},
    compatibility: { applicationSchema: 'vict.application@3' },
    routes: [
      { id: 'inbox', path: '/', screenId: 'screen.inbox' },
      { id: 'outbox', path: '/outbox', screenId: 'screen.outbox' },
    ],
    screens: [
      {
        id: 'screen.inbox',
        title: 'Inbox',
        uiDocument: { documentId: 'chat.shared', revision: '1' },
      },
      {
        id: 'screen.outbox',
        title: 'Outbox',
        uiDocument: { documentId: 'chat.shared', revision: '2' },
      },
    ],
    actions: [
      { kind: 'local', id: 'chat.review', revision: '1' },
      {
        kind: 'capability',
        id: 'chat.send',
        revision: '1',
        capabilityId: 'chat.save-message',
        capabilityRevision: '1',
        inputContractId: 'chat.send-input',
        inputContractRevision: '1',
      },
    ],
    resources: [],
    views: [],
    forms: [],
    components: [],
  };
  const native = compileApplication({
    application,
    resources: [],
    ...nativeOptions,
    uiDocuments: [
      { document: nativeDocument('1', 'chat.send', 'Send') },
      { document: nativeDocument('2', 'chat.review', 'Review') },
    ],
    uiViewFields: {},
  });
  if (!native.ok) throw Error(JSON.stringify(native.issues));
  const authored = checked(fixtureDir, nativeOptions);
  expect(authored.plan.applicationVersion).toBe(native.plan.applicationVersion);
  expect(projectApplicationDescription(authored.plan)).toEqual(
    projectApplicationDescription(native.plan),
  );
});
