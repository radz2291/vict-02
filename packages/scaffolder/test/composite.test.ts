import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { compose, scaffold, wire } from '../src/composite.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const manifest = (modules: string[]) => ({
  format: 'vict-composite@1',
  app: { id: 'app.dispatch', name: 'Dispatch Desk', revision: '1', composition: {} },
  modules,
});
const screenFile = 'declarations/desk.yaml';
const actionsFile = 'declarations/dispatch.yaml';
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'vict-composite-test-'));
  roots.push(root);
  mkdirSync(join(root, 'declarations'));
  writeFileSync(join(root, 'app.yaml'), stringify(manifest([screenFile, actionsFile])));
  writeFileSync(
    join(root, screenFile),
    stringify({
      id: 'desk',
      documents: [
        {
          id: 'desk.main',
          revision: '1',
          nodes: { dispatch: { definitionId: 'vict.catalog.button' } },
        },
      ],
    }),
  );
  writeFileSync(
    join(root, actionsFile),
    stringify({
      id: 'dispatch',
      actions: [{ id: 'dispatch.assign' }],
    }),
  );
  return root;
}

it('composes feature modules and records distinct source locations', () => {
  const root = fixture();
  const result = compose(root);
  expect([...result.modules.keys()]).toEqual(['desk', 'dispatch']);
  expect(result.declaration.actions).toEqual([{ id: 'dispatch.assign' }]);
  expect(result.sources['node:desk.main/dispatch']).toEqual(
    expect.objectContaining({ file: screenFile }),
  );
  expect(result.sources['action:dispatch.assign']).toEqual(
    expect.objectContaining({ file: actionsFile }),
  );
});

it('refuses an unresolved cross-module wire without changing source', () => {
  const root = fixture();
  const before = readFileSync(join(root, screenFile));
  expect(() =>
    wire(
      root,
      {
        module: 'desk',
        document: 'desk.main',
        node: 'dispatch',
        action: 'dispatch.missing',
        input: {},
      },
      {},
    ),
  ).toThrow(/desk\.yaml:\d+:\d+ Unresolved action dispatch\.missing/);
  expect(readFileSync(join(root, screenFile))).toEqual(before);
  expect(readdirSync(join(root, 'declarations')).sort()).toEqual(['desk.yaml', 'dispatch.yaml']);
});

it('refuses duplicate and non-local module imports', () => {
  const root = fixture();
  for (const [paths, reason] of [
    [[screenFile, screenFile], /Duplicate module import/],
    [['../outside.yaml'], /project-relative/],
  ] as const) {
    writeFileSync(join(root, 'app.yaml'), stringify(manifest([...paths])));
    expect(() => compose(root)).toThrow(reason);
  }
});

it('stages invalid scaffolds without leaving partial declarations', () => {
  const root = mkdtempSync(join(tmpdir(), 'vict-composite-test-'));
  roots.push(root);
  expect(() =>
    scaffold(
      root,
      {
        app: manifest([screenFile]),
        fragments: [[screenFile, { id: 'desk', unexpected: true }]],
      },
      {},
    ),
  ).toThrow(/Unexpected or invalid declaration fields/);
  expect(readdirSync(root)).toEqual([]);
});

it('reports invalid module shapes at their YAML source location', () => {
  const root = fixture();
  for (const [actions, reason] of [
    [null, /dispatch\.yaml:\d+:\d+ Expected a list/],
    [[null], /dispatch\.yaml:\d+:\d+ Invalid declaration identity/],
  ] as const) {
    writeFileSync(join(root, actionsFile), stringify({ id: 'dispatch', actions }));
    expect(() => compose(root)).toThrow(reason);
  }
});

it('records revision-specific locations without pointing the old node key at either revision', () => {
  const root = fixture();
  writeFileSync(
    join(root, actionsFile),
    stringify({
      id: 'dispatch',
      actions: [{ id: 'dispatch.assign' }],
      documents: [
        {
          id: 'desk.main',
          revision: 'next/preview@2',
          nodes: { dispatch: { definitionId: 'vict.catalog.button' } },
        },
      ],
      purposes: { 'node:desk.main@next%2Fpreview%402/dispatch': 'Open the preview.' },
    }),
  );
  const result = compose(root);
  expect(result.sources['node:desk.main/dispatch']).toBeUndefined();
  expect(result.sources['node:desk.main@1/dispatch']?.file).toBe(screenFile);
  expect(result.sources['node:desk.main@next%2Fpreview%402/dispatch']?.file).toBe(actionsFile);
  expect(
    result.evidence.entries.find(({ key }) => key === 'node:desk.main@next%2Fpreview%402/dispatch'),
  ).toMatchObject({
    span: { file: actionsFile, line: expect.any(Number), endLine: expect.any(Number) },
    purpose: { text: 'Open the preview.', span: { file: actionsFile } },
  });
  expect(result.declaration).not.toHaveProperty('purposes');
});

it('requires an explicit matching revision before writing ambiguous wires', () => {
  const root = fixture();
  const doc = {
    id: 'desk.main',
    revision: '1',
    nodes: { dispatch: { definitionId: 'vict.catalog.button' } },
  };
  const firstRevision = stringify({
    id: 'desk',
    documents: [doc, { ...structuredClone(doc), revision: '2' }],
  });
  writeFileSync(join(root, screenFile), firstRevision);
  const request = {
    module: 'desk',
    document: 'desk.main',
    node: 'dispatch',
    action: 'dispatch.missing',
    input: {},
  };
  expect(() => wire(root, request, {})).toThrow(/desk\.yaml:\d+:\d+ Ambiguous document/);
  expect(() => wire(root, { ...request, documentRevision: '3' }, {})).toThrow(
    /desk\.yaml:\d+:\d+ Unknown document or documentRevision/,
  );
  expect(readFileSync(join(root, screenFile), 'utf8')).toBe(firstRevision);
});

it('refuses non-local module references without echoing machine paths', () => {
  const root = fixture();
  const external = ['C:\\PrivateOwner\\settings.yaml', 'C:PrivateOwner.yaml', '/PrivateOwner.yaml'];
  for (const file of external) {
    writeFileSync(join(root, 'app.yaml'), stringify(manifest([file])));
    expect(() => compose(root)).toThrow(
      /^app\.yaml:\d+:\d+ Expected a portable project-relative .yaml file\.$/,
    );
  }
});

it('bounds editorial purpose and rejects ambiguous or foreign ownership', () => {
  const root = fixture();
  const doc = {
    id: 'desk.main',
    revision: '1',
    nodes: { dispatch: { definitionId: 'vict.catalog.button' } },
  };
  for (const [key, value, reason] of [
    ['node:desk.main/dispatch', 'Legacy key', /same-module source identity/],
    ['action:dispatch.assign', 'Foreign module', /same-module source identity/],
    ['node:desk.main@1/dispatch', 'x'.repeat(241), /1–240 printable characters/],
    ['node:desk.main@1/dispatch', 'First\nSecond', /1–240 printable characters/],
  ] as const) {
    writeFileSync(
      join(root, screenFile),
      stringify({ id: 'desk', documents: [doc], purposes: { [key]: value } }),
    );
    expect(() => compose(root)).toThrow(reason);
  }
});
