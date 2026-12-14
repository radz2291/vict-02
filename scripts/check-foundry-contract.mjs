/** Check the repo-owned skill against exact built tools. No app or release credentials. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { parse } from 'yaml';
import { REQUIRED_PLATFORM_PACKAGES } from '@victframework/scaffolder';
import {
  playbookRequest,
  routedBriefs,
} from '../examples/cf03-instruments/authoring/proof-requests.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const skill = join(root, '.agents/skills/vict-app-foundry');
const output = join(skill, 'references/tool-contract.json');
const creator = createRequire(import.meta.url);
const cli = join(root, 'packages/cli/bin/vict.mjs');
const scaffold = join(root, 'packages/scaffolder/dist/cli.js');
const fixture = join(root, 'packages/scaffolder/test/fixtures/cf03-stage-01');
const adapter = join(fixture, 'adapter.mjs');
const safeEnv = { ...process.env };
for (const key of Object.keys(safeEnv)) {
  if (/TOKEN|SECRET|CREDENTIAL|PASSWORD|API_KEY/i.test(key) || key === 'VICT_ENDPOINT')
    delete safeEnv[key];
}
const args = process.argv.slice(2);
assert.ok(
  args.length === 0 || (args.length === 1 && ['--write', '--prove-stale'].includes(args[0])),
  'Usage: node scripts/check-foundry-contract.mjs [--write|--prove-stale]',
);

function call(file, arguments_, status = 0) {
  const result = spawnSync(process.execPath, [file, ...arguments_], {
    cwd: root,
    env: safeEnv,
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 2 * 1024 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(result.status, status, `${file} ${arguments_.join(' ')}: ${result.stderr}`);
  return result.stdout || result.stderr;
}

function json(file, arguments_) {
  return JSON.parse(call(file, arguments_));
}

const check = json(scaffold, ['composite', 'check', fixture, adapter, '--source-evidence']);
assert.equal(check.sourceEvidence?.schema, 'vict.composite-source-evidence@1');
const bindings = json(scaffold, ['composite', 'catalog', fixture, adapter]);
assert.ok(bindings.components.length > 0);
const discover = json(scaffold, ['composite', 'discover', root, root, 'button', adapter]);
assert.ok(
  discover.matches.some(
    (entry) => bindings.components.includes(entry.id) && entry.status === 'selected-by-adapter',
  ),
  'The documented discovery and active adapter catalog must agree on the test control',
);

const application = await import('@victframework/application');
const composite = await import('@victframework/scaffolder/composite');
const required = {
  '@victframework/application': [
    application,
    [
      'projectApplicationDescription',
      'readDescriptionBriefing',
      'readDescriptionTrace',
      'projectAppInspector',
      'readAppInspectorBriefing',
      'readAppInspectorTrace',
    ],
  ],
  '@victframework/scaffolder/composite': [composite, ['checked', 'scaffold', 'wire', 'addModule']],
};
for (const [specifier, [namespace, names]] of Object.entries(required))
  for (const name of names)
    assert.equal(typeof namespace[name], 'function', `Missing public export: ${specifier} ${name}`);

const { nativeOptions } = await import(
  new URL('../packages/scaffolder/test/fixtures/cf03-stage-01/adapter.mjs', import.meta.url)
);
const { plan } = composite.checked(fixture, nativeOptions);
const description = application.projectApplicationDescription(plan);
const scratch = mkdtempSync(join(tmpdir(), 'vict-foundry-contract-'));
try {
  const pins = join(scratch, 'release-set.json');
  const pinPackages = [...REQUIRED_PLATFORM_PACKAGES, '@victframework/scaffolder'];
  writeFileSync(
    pins,
    JSON.stringify(
      Object.fromEntries(
        pinPackages.map((specifier) => {
          const matches = readdirSync(join(root, 'packages')).flatMap((folder) => {
            let manifest;
            try {
              manifest = JSON.parse(
                readFileSync(join(root, 'packages', folder, 'package.json'), 'utf8'),
              );
            } catch (error) {
              if (error.code === 'ENOENT') return [];
              throw error;
            }
            return manifest.name === specifier ? [manifest.version] : [];
          });
          assert.equal(matches.length, 1, specifier);
          return [specifier, matches[0]];
        }),
      ),
    ),
  );
  const request = join(scratch, 'brief.json');
  const brief = routedBriefs[0];
  writeFileSync(request, JSON.stringify(playbookRequest(brief)));
  const expanded = json(scaffold, ['playbook', request]);
  assert.ok(
    expanded.declaration.application.routes.some((entry) => entry.path === '/' + brief.route),
  );
  const stagedApp = join(scratch, 'native-app');
  const built = json(scaffold, [
    stagedApp,
    brief.name,
    '--release-set',
    pins,
    '--host',
    'sveltekit-sqlite@1',
    '--playbook',
    request,
    '--json',
  ]);
  assert.equal(built.status, 'created');
  const manifest = parse(readFileSync(join(stagedApp, 'app.yaml'), 'utf8'));
  assert.ok(manifest.modules.length >= 2, 'Qualified new apps must default to modular YAML');
  const generated = composite.checked(stagedApp, {});
  assert.ok(
    generated.candidate.declaration.routes.some((entry) => entry.path === '/' + brief.route),
  );
  const snapshot = join(scratch, 'structural.json');
  writeFileSync(snapshot, JSON.stringify(description));
  assert.ok(json(cli, ['briefing', snapshot, '--json']));
  const entity = description.entities.find((entry) => entry.kind === 'action');
  assert.ok(entity);
  for (const direction of ['upstream', 'downstream'])
    assert.ok(
      json(cli, [
        'trace',
        snapshot,
        entity.key,
        direction,
        '--json',
        '--depth',
        '2',
        '--nodes',
        '10',
        '--edges',
        '10',
      ]),
    );

  const nativeCatalog = json(scaffold, ['catalog']);
  const vocabulary = json(cli, ['vocabulary', '--json']);
  assert.ok(Object.keys(nativeCatalog.playbooks).length > 0);
  assert.ok(Object.keys(nativeCatalog.hosts).length > 0);
  assert.ok(vocabulary.closedValues.actionKinds.length > 0);
  const help = call(cli, [], 1);
  const expectedGovernance = [
    'release selected',
    'release selections',
    'release select',
    'release publish',
    'activation select',
    'draft propose',
    'draft bind',
    'draft check',
    'draft apply',
    'changeset propose',
    'changeset check',
    'changeset evidence',
    'changeset decide',
    'changeset commit',
    'changeset get',
  ];
  const declaredCommands = new Set(
    [...help.matchAll(/^  ([a-z]+ [a-z]+) {2,}/gm)].map(([, command]) => command),
  );
  for (const command of expectedGovernance) assert.ok(declaredCommands.has(command), command);
  const scaffoldUsage = call(scaffold, [], 2);
  for (const flag of ['--release-set', '--host', '--playbook', '--declaration'])
    assert.ok(scaffoldUsage.includes(flag), flag);
  const uiExports = {};
  for (const specifier of [
    '@victframework/ui-svelte/authoring',
    '@victframework/ui-flow-svelte/authoring',
    '@victframework/ui-structure-svelte',
  ]) {
    assert.ok(creator.resolve(specifier), specifier);
    uiExports[specifier] = true;
  }
  const facts = {
    schema: 'vict.foundry-tool-contract@1',
    generatedFrom:
      'Built workspace binaries and public package exports. Catalogs confer no authority.',
    catalog: nativeCatalog,
    governedCommands: expectedGovernance,
    vocabularyDigest: createHash('sha256').update(JSON.stringify(vocabulary)).digest('hex'),
    requiredExports: Object.fromEntries(
      Object.entries(required).map(([specifier, [, names]]) => [specifier, names]),
    ),
    uiExports,
  };
  const encoded = JSON.stringify(facts, null, 2) + '\n';
  if (args.includes('--write')) writeFileSync(output, encoded);
  function checkCatalog(file) {
    assert.equal(
      readFileSync(file, 'utf8'),
      encoded,
      'Stale Foundry tool contract. Review native tool changes, then regenerate with --write.',
    );
  }
  checkCatalog(output);
  if (args.includes('--prove-stale')) {
    const stale = join(scratch, 'stale-tool-contract.json');
    const staleFacts = structuredClone(facts);
    staleFacts.catalog = { ...staleFacts.catalog, hosts: {} };
    writeFileSync(stale, JSON.stringify(staleFacts, null, 2) + '\n');
    assert.throws(() => checkCatalog(stale), /Stale Foundry tool contract/);
    // A false authoring flag cannot silently emit an apparently good receipt.
    assert.match(
      call(scaffold, ['composite', 'check', fixture, adapter, '--retired-flag'], 1),
      /Usage: vict-scaffold composite/,
    );
    console.log('Stale catalog and unsupported command flag refused.');
  }
  console.log(
    'Foundry tool contract: real CLI smoke, active catalog, source evidence, exports and freshness passed.',
  );
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
