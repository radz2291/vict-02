#!/usr/bin/env node
/** Private, offline CF02 application-consumer qualification. Never publishes. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkPathAllowlist, checkPackedManifest, checkText, COMMENTED_EXTENSIONS, stripComments,
} from './lib/tarball-scan-rules.mjs';

const repo = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const packageOrder = [
  'contracts', 'ui', 'sdk', 'kernel', 'runtime', 'control', 'application',
  'store-sqlite', 'server', 'cli', 'scaffolder',
];
const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) {
  const flag = process.argv[i];
  const value = process.argv[i + 1];
  assert(['--source-sha', '--output-dir', '--npm-cli'].includes(flag) && value && !args.has(flag), 'Invalid arguments.');
  args.set(flag, value);
}
const sha = args.get('--source-sha');
const outputArg = args.get('--output-dir');
assert(/^[a-f0-9]{40}$/.test(sha ?? '') && outputArg && isAbsolute(outputArg),
  'Usage: node scripts/verify-cf02-dev-consumer.mjs --source-sha <full HEAD> --output-dir <new absolute path> [--npm-cli <local npm-cli.js>]');
const versions = process.versions.node.split('.').map(Number);
assert(versions[0] === 22 && versions[1] >= 13, 'Use Node 22.13 or newer Node 22.');
const executableDir = dirname(process.execPath);
const npmCli = [
  args.get('--npm-cli'), process.env.npm_execpath,
  join(executableDir, 'node_modules/npm/bin/npm-cli.js'),
  resolve(executableDir, '../../npm/bin/npm-cli.js'),
  '/usr/share/nodejs/npm/bin/npm-cli.js',
].find((path) => path && /npm-cli\.js$/i.test(path) && existsSync(path));
assert(npmCli, 'A local npm-cli.js is required (pass --npm-cli).');
const tsc = join(repo, 'node_modules/typescript/lib/tsc.js');
assert(existsSync(tsc), 'Restore the repository-locked build dependencies before running this verifier.');
const env = { ...process.env, npm_config_offline: 'true', npm_config_audit: 'false', npm_config_fund: 'false' };
delete env.NODE_PATH;
delete env.NODE_OPTIONS;

function run(command, argv, cwd = repo) {
  const result = spawnSync(command, argv, { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 180_000 });
  if (result.error || result.status !== 0) {
    throw new Error('Qualification command failed: ' + argv.slice(0, 3).join(' ') + '\n' +
      (result.stderr ?? '').slice(-4000) + (result.stdout ?? '').slice(-4000), { cause: result.error });
  }
  return result.stdout.trim();
}
const node = (args, cwd) => run(process.execPath, args, cwd);
const npm = (args, cwd) => node([npmCli, ...args], cwd);
const hash = (path, alg = 'sha256', encoding = 'hex') => createHash(alg).update(readFileSync(path)).digest(encoding);
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const writeJson = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + '\n');

const verifierFiles = [
  'scripts/verify-cf02-dev-consumer.mjs',
  'scripts/fixtures/cf02-dev-consumer-fixture.mjs',
  'scripts/lib/tarball-scan-rules.mjs',
];
function verifySource() {
  const tracked = run('git', ['ls-files', '--', ...verifierFiles]).split(String.fromCharCode(10)).map(line => line.trim()).filter(Boolean);
  assert(tracked.length === verifierFiles.length, 'Commit the verifier, fixture and scan rules before final qualification.');
  assert.equal(run('git', ['diff', '--name-only', 'HEAD', '--', ...verifierFiles]), '',
    'Qualification source differs from the requested commit.');
  assert.equal(run('git', ['rev-parse', 'HEAD']), sha, 'The source must be the requested exact Git commit.');
  assert.equal(run('git', ['diff', '--name-only', 'HEAD', '--', 'packages', 'package.json', 'package-lock.json', 'tsconfig.base.json']), '',
    'Package or build sources differ from the requested commit.');
  assert.equal(run('git', ['ls-files', '--others', '--exclude-standard', '--', 'packages']), '',
    'Unexpected untracked workspace source.');
}

function within(parent, path) {
  const descendant = relative(parent, path);
  return descendant === '' || (!isAbsolute(descendant) && descendant !== '..' && !descendant.startsWith('../') && !descendant.startsWith('..\\'));
}

verifySource();
const output = resolve(outputArg);
assert(!existsSync(output), 'Output must be a new directory; the verifier does not overwrite or delete previous results.');
assert(!within(repo, resolve(realpathSync(dirname(output)), relative(dirname(output), output))), 'Output must live outside the source checkout.');
mkdirSync(output);
const vendor = join(output, 'vendor');
mkdirSync(vendor);

const dependencyNames = new Set(packageOrder.map((item) => '@victframework/' + item));
const deps = {};
const artifacts = [];
const packLists = new Map();
let version;
for (const name of packageOrder) {
  const packageDir = join(repo, 'packages', name);
  const manifest = json(join(packageDir, 'package.json'));
  assert.equal(manifest.name, '@victframework/' + name);
  version ??= manifest.version;
  assert.equal(manifest.version, version, 'Mixed framework versions.');
  for (const [dep, pin] of Object.entries(manifest.dependencies ?? {})) {
    assert(dependencyNames.has(dep) && pin === version, 'Unexpected runtime dependency: ' + dep);
  }
  node([tsc, '-p', join(packageDir, 'tsconfig.json')]);
  const [packed] = JSON.parse(npm(['pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', vendor], packageDir));
  assert.equal(packed.filename, 'victframework-' + name + '-' + version + '.tgz', 'Unexpected tarball name.');
  const archive = join(vendor, packed.filename);
  const integrity = 'sha512-' + hash(archive, 'sha512', 'base64');
  assert.equal(packed.integrity, integrity);
  packLists.set(manifest.name, { manifest, files: packed.files });
  artifacts.push({ package: manifest.name, version, filename: packed.filename, bytes: statSync(archive).size, sha256: hash(archive), integrity });
  deps[manifest.name] = 'file:vendor/' + packed.filename;
}
verifySource();
writeJson(join(output, 'package.json'), { name: 'cf02-private-dev-consumer', version: '0.0.0', private: true, type: 'module', dependencies: deps });
npm(['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel', 'warn'], output);

const lock = json(join(output, 'package-lock.json'));
assert.deepEqual(lock.packages[''].dependencies, deps);
assert.equal(Object.keys(lock.packages).length, artifacts.length + 1, 'Unexpected installed dependency or nested framework copy.');
for (const artifact of artifacts) {
  const key = 'node_modules/' + artifact.package;
  const entry = lock.packages[key];
  assert.equal(entry?.version, artifact.version);
  assert.equal(entry?.integrity, artifact.integrity);
  assert.equal(entry?.resolved, 'file:vendor/' + artifact.filename);
  assert(!entry.link);
  const installed = realpathSync(join(output, key));
  assert(within(output, installed) && !within(repo, installed), 'Module resolved into the source checkout.');
  const { manifest, files } = packLists.get(artifact.package);
  const findings = [];
  checkPathAllowlist(files.map((entry) => 'package/' + entry.path), manifest.files, findings, artifact.filename);
  checkPackedManifest(json(join(installed, 'package.json')), manifest, findings, artifact.filename);
  for (const entry of files) {
    const path = realpathSync(join(installed, entry.path));
    assert(within(installed, path), 'Packed file escaped the package root.');
    const source = readFileSync(path, 'utf8');
    checkText(COMMENTED_EXTENSIONS.has(extname(entry.path).toLowerCase()) ? stripComments(source) : source,
      findings, artifact.filename, entry.path);
  }
  assert.equal(findings.length, 0, findings.join(String.fromCharCode(10)));
  artifact.fileCount = files.length;
}

const fixture = 'cf02-dev-consumer-fixture.mjs';
copyFileSync(join(repo, 'scripts', 'fixtures', fixture), join(output, fixture));
const proof = JSON.parse(node([join(output, fixture)], output));
assert(proof.ok && proof.runVersionPinned && proof.reopenPreservedRun && proof.incompatibleReleaseRefused);
const cli = join(output, 'node_modules/@victframework/cli/bin/vict.mjs');
const briefing = JSON.parse(node([cli, 'briefing', 'installed-description.json', '--json'], output));
const trace = JSON.parse(node([cli, 'trace', 'installed-description.json', proof.workflowKey, 'downstream', '--json'], output));
assert(briefing.ok && trace.ok && trace.data.edges.length > 0);
assert.equal(briefing.data.source.origin, 'installed');
assert.equal(briefing.data.source.freshness, 'unknown', 'An offline file must not claim installed freshness.');
assert.equal(briefing.data.source.releaseVersion, proof.releaseVersion);
assert.equal(trace.data.source.releaseVersion, proof.releaseVersion);
const scaffold = join(output, 'node_modules/@victframework/scaffolder/dist/cli.js');
const catalog = JSON.parse(node([scaffold, 'catalog'], output));
assert(catalog.playbooks.playbooks.some(({ id }) => id === 'routed-workspace'));
verifySource();
writeJson(join(output, 'qualification.json'), {
  schema: 'vict.cf02.private-dev-consumer@1', sourceCommit: sha, npm: npm(['--version'], output),
  node: process.version, rootLockSha256: hash(join(repo, 'package-lock.json')), lockSha256: hash(join(output, 'package-lock.json')),
  packageVersion: version, packageCount: artifacts.length, artifacts,
  npmPublication: false, registryResolution: false, productionQualification: false,
  packageContentsChecked: true,
  verifierSha256: hash(join(repo, verifierFiles[0])),
  fixture, fixtureSha256: hash(join(output, fixture)), proof, offlineBriefing: { ok: briefing.ok, freshness: briefing.data.source.freshness },
  offlineTrace: { ok: trace.ok, edges: trace.data.edges.length }, scaffolderCatalog: true,
});
console.log(JSON.stringify({ ok: true, sourceCommit: sha, packageCount: artifacts.length,
  vendorBytes: artifacts.reduce((sum, artifact) => sum + artifact.bytes, 0), evidence: join(output, 'qualification.json') }));
