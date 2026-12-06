import {
  cpSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { addModule, checked, compose, scaffold, wire } from '../src/composite.js';
import { nativeOptions } from './fixtures/cf03-stage-01/adapter.mjs';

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

it('uses one canonical portable source key for dot segments, Windows separators and overrides', () => {
  const root = fixture();
  const before = readFileSync(join(root, screenFile), 'utf8');
  writeFileSync(
    join(root, 'app.yaml'),
    stringify(manifest(['.\\declarations\\.\\desk.yaml', './' + actionsFile])),
  );
  const result = compose(root, new Map([['./' + screenFile, '# shifted in memory\n' + before]]));
  expect(result.modules.get('desk')?.file).toBe(screenFile);
  expect(result.evidence.files.map(({ file }) => file)).toEqual([
    'app.yaml',
    screenFile,
    actionsFile,
  ]);
  const normal = compose(root);
  expect(result.sources['document:desk.main@1']?.line).toBe(
    (normal.sources['document:desk.main@1']?.line ?? 0) + 1,
  );
  expect(normal.evidence.files[1]?.sha256).not.toBe(result.evidence.files[1]?.sha256);
  expect(readFileSync(join(root, screenFile), 'utf8')).toBe(before);
  expect(() =>
    compose(
      root,
      new Map([
        [screenFile, before],
        ['.\\declarations\\desk.yaml', before],
      ]),
    ),
  ).toThrow('Duplicate declaration source override.');
});

it('refuses equivalent module imports and unsafe spellings before any authoring write', () => {
  const root = fixture();
  const before = readFileSync(join(root, screenFile));
  const existing = readdirSync(join(root, 'declarations'));
  const request = { file: 'declarations/new.yaml', fragment: { id: 'new' } };
  for (const [files, reason] of [
    [[screenFile, './declarations/desk.yaml'], /Duplicate module import/],
    [[screenFile, 'declarations\\desk.yaml'], /Duplicate module import/],
    [['declarations\\..\\declarations\\desk.yaml'], /portable project-relative/],
    [['\\declarations\\desk.yaml'], /portable project-relative/],
    [['C:declarations\\desk.yaml'], /portable project-relative/],
    [['declarations//desk.yaml'], /portable project-relative/],
  ] as const) {
    const contents = stringify(manifest([...files]));
    writeFileSync(join(root, 'app.yaml'), contents);
    expect(() => addModule(root, request, {})).toThrow(reason);
    expect(readFileSync(join(root, 'app.yaml'), 'utf8')).toBe(contents);
    expect(readFileSync(join(root, screenFile))).toEqual(before);
    expect(readdirSync(join(root, 'declarations'))).toEqual(existing);
  }
});

it.skipIf(process.platform === 'win32')(
  'rejects out-of-root links, duplicate aliases and POSIX literal-backslash collisions',
  () => {
    const root = fixture();
    const external = fixture();
    symlinkSync(join(external, screenFile), join(root, 'declarations/linked.yaml'));
    symlinkSync(join(root, screenFile), join(root, 'declarations/alias.yaml'));
    for (const [files, reason] of [
      [['declarations/linked.yaml'], /outside the declaration root/],
      [['declarations/alias.yaml', screenFile], /Duplicate module import/],
    ] as const) {
      writeFileSync(join(root, 'app.yaml'), stringify(manifest([...files])));
      expect(() => compose(root)).toThrow(reason);
    }
    const apparent = 'declarations\\desk.yaml';
    writeFileSync(join(root, apparent), '# literal nonportable filename\n');
    writeFileSync(join(root, 'app.yaml'), stringify(manifest([apparent])));
    expect(() => compose(root)).toThrow(/ambiguous literal/);
  },
);

function typedFixture() {
  const root = mkdtempSync(join(tmpdir(), 'vict-composite-path-test-'));
  roots.push(root);
  cpSync(fileURLToPath(new URL('./fixtures/cf03-stage-01/', import.meta.url)), root, {
    recursive: true,
  });
  return root;
}

it('compiles, wires and adds a module without rewriting legal legacy path spelling', () => {
  const root = typedFixture();
  const manifestFile = join(root, 'app.yaml');
  const initial = parse(readFileSync(manifestFile, 'utf8'));
  const existingSpellings = ['./declarations/./inbox.yaml', 'declarations\\outbox.yaml'];
  writeFileSync(manifestFile, stringify({ ...initial, modules: existingSpellings }));
  const outbox = join(root, 'declarations/outbox.yaml');
  const outboxBefore = readFileSync(outbox);
  const before = checked(root, nativeOptions);
  expect(
    wire(
      root,
      {
        module: 'inbox',
        document: 'chat.shared',
        documentRevision: '1',
        node: 'send',
        action: 'chat.send',
        input: {},
        label: 'Send now',
        replace: true,
      },
      nativeOptions,
    ).file,
  ).toBe('declarations/inbox.yaml');
  const wired = checked(root, nativeOptions);
  expect(wired.plan.applicationVersion).not.toBe(before.plan.applicationVersion);
  expect(readFileSync(outbox)).toEqual(outboxBefore);
  expect(parse(readFileSync(manifestFile, 'utf8')).modules).toEqual(existingSpellings);
  const created = 'declarations/archive.yaml';
  expect(
    addModule(root, { file: created, fragment: { id: 'archive' } }, nativeOptions),
  ).toMatchObject({
    created,
    preserved: ['declarations/inbox.yaml', 'declarations/outbox.yaml'],
  });
  expect(parse(readFileSync(manifestFile, 'utf8')).modules).toEqual([
    ...existingSpellings,
    created,
  ]);
  expect(checked(root, nativeOptions).sourceEvidence.files.map(({ file }) => file)).toEqual([
    'app.yaml',
    'declarations/inbox.yaml',
    'declarations/outbox.yaml',
    created,
  ]);
});

it.skipIf(process.platform === 'win32')(
  'preserves baseline compile and wire behavior for an in-root alias',
  () => {
    const root = typedFixture();
    const manifestFile = join(root, 'app.yaml');
    const initial = parse(readFileSync(manifestFile, 'utf8'));
    const before = checked(root, nativeOptions);
    const alias = 'declarations/inbox-link.yaml';
    const actual = join(root, 'declarations/inbox.yaml');
    symlinkSync('inbox.yaml', join(root, alias));
    writeFileSync(
      manifestFile,
      stringify({ ...initial, modules: ['./' + alias, 'declarations/outbox.yaml'] }),
    );
    const linked = checked(root, nativeOptions);
    expect(linked.plan.applicationVersion).toBe(before.plan.applicationVersion);
    expect(linked.sourceEvidence.files).toContainEqual({
      file: alias,
      sha256: before.sourceEvidence.files.find(({ file }) => file === 'declarations/inbox.yaml')
        ?.sha256,
    });
    expect(linked.candidate.sources['node:chat.shared@1/send']?.file).toBe(alias);
    expect(JSON.stringify(linked.sourceEvidence)).not.toContain(root);
    expect(
      wire(
        root,
        {
          module: 'inbox',
          document: 'chat.shared',
          documentRevision: '1',
          node: 'send',
          action: 'chat.send',
          input: {},
          label: 'Send using alias',
          replace: true,
        },
        nativeOptions,
      ).file,
    ).toBe(alias);
    expect(lstatSync(join(root, alias)).isSymbolicLink()).toBe(true);
    expect(readFileSync(actual, 'utf8')).toContain('Send using alias');
    expect(checked(root, nativeOptions).plan.applicationVersion).not.toBe(
      before.plan.applicationVersion,
    );
    expect(parse(readFileSync(manifestFile, 'utf8')).modules[0]).toBe('./' + alias);
  },
);

it.skipIf(process.platform === 'win32')(
  'keeps add-module write boundaries at the manifest and declaration directory',
  () => {
    const request = { file: 'declarations/new.yaml', fragment: { id: 'new' } };
    const linkedManifest = fixture();
    renameSync(join(linkedManifest, 'app.yaml'), join(linkedManifest, 'actual.yaml'));
    symlinkSync('actual.yaml', join(linkedManifest, 'app.yaml'));
    expect(() => addModule(linkedManifest, request, {})).toThrow('Manifest must not be a link.');

    const linkedDeclarations = fixture();
    renameSync(join(linkedDeclarations, 'declarations'), join(linkedDeclarations, 'moved'));
    symlinkSync('moved', join(linkedDeclarations, 'declarations'), 'dir');
    expect(() => addModule(linkedDeclarations, request, {})).toThrow(
      'Declaration directory must not be a link.',
    );
    expect(readdirSync(join(linkedDeclarations, 'moved')).sort()).toEqual([
      'desk.yaml',
      'dispatch.yaml',
    ]);
  },
);
