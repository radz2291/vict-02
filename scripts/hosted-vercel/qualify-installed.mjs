import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, copyFileSync, lstatSync, existsSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const runId = new Date().toISOString().replace(/[:.]/g, '-');
const runRoot = join(root, '.hosted-local', 'qualification', runId);
const artifacts = join(runRoot, 'artifacts');
mkdirSync(artifacts, { recursive: true });
const npmCli = process.env.npm_execpath || join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
if (!existsSync(npmCli)) throw new Error('Use npm run verify:hosted or set npm_execpath to the installed npm CLI.');
function command(exe, args, cwd, log) {
  const result = spawnSync(exe, args, { cwd, env: process.env, encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
  if (log) writeFileSync(join(runRoot, log), (result.stdout ?? '') + (result.stderr ?? ''));
  if (result.status !== 0) throw new Error(`Qualification command failed (${log ?? args[0]}); see ${runRoot}.`);
  return result.stdout.trim();
}
function npm(args, cwd, log) { return command(process.execPath, [npmCli, ...args], cwd, log); }
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const packages = ['contracts', 'ui', 'sdk', 'kernel', 'runtime', 'store-sqlite', 'control', 'store-postgres', 'mastra', 'hosted'];
const sourceCommit = command('git', ['rev-parse', 'HEAD'], root);
const sourceStatus = command('git', ['status', '--porcelain'], root);
if (sourceStatus) throw new Error('Commit the isolated candidate before qualification; the source tree must be clean.');
const npmVersion = npm(['--version'], root);
if (!process.argv.includes('--pack-only') && Number(npmVersion.split('.')[0]) < 11) throw new Error('Installed qualification requires npm 11+; npm 10 crashes resolving the test-tool optional peers. The qualified version is 11.21.2.');
if (!process.argv.includes('--skip-build')) npm(['run', 'build:hosted'], root, 'build.log');
const packed = [];
for (const name of packages) {
  const data = JSON.parse(npm(['pack', '--workspace', `@victframework/${name}`, '--json', '--pack-destination', artifacts], root, `pack-${name}.json`));
  const item = data[0];
  const file = join(artifacts, item.filename);
  packed.push({ name: item.name, version: item.version, file, sha256: hash(file), integrity: item.integrity });
}
const report = { schema: 'vict.hosted-qualification@1', sourceCommit, sourceStatus, node: process.version, npm: npmVersion, rootLockSha256: hash(join(root, 'package-lock.json')), artifacts: packed, consumers: [], claims: { realPostgres: false, installedConsumers: false, hostedDeployment: false, modelCharges: false } };
writeFileSync(join(runRoot, 'manifest.json'), JSON.stringify(report, null, 2) + '\n');
if (process.argv.includes('--pack-only')) { console.log(JSON.stringify({ runRoot, manifest: join(runRoot, 'manifest.json') })); process.exit(0); }
if (!process.env.VICT_TEST_DATABASE_URL) throw new Error('VICT_TEST_DATABASE_URL is required: a fake database does not qualify the package.');
process.env.VICT_TEST_POSTGRES_URL ??= process.env.VICT_TEST_DATABASE_URL;
process.env.VICT_TEST_POSTGRES_CA_FILE ??= process.env.VICT_TEST_CA_FILE;
for (const consumer of ['nonchat', 'conversation']) {
  const dir = join(runRoot, consumer);
  mkdirSync(dir);
  const needed = consumer === 'nonchat' ? packed.filter(p => !['mastra', 'store-sqlite', 'control'].some(n => p.name === `@victframework/${n}`)) : packed;
  const dependencies = Object.fromEntries(needed.map(p => [p.name, `file:${p.file.replaceAll('\\', '/')}`]));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: `vict-hosted-${consumer}-installed-proof`, private: true, type: 'module', dependencies, devDependencies: { vitest: '4.1.11', vite: '6.4.3' } }, null, 2) + '\n');
  const fixtureRoot = join(root, 'scripts/hosted-vercel/fixtures');
  for (const file of ['vitest.config.mjs', `${consumer}.test.mjs`, ...(consumer === 'nonchat' ? ['worker.mjs'] : ['backup.test.mjs', 'lifecycle-process.test.mjs', 'memory-worker.mjs', 'quiet-write.test.ts', 'quiet-write.config.mjs'])]) copyFileSync(join(fixtureRoot, file), join(dir, file));
  npm(['install', '--ignore-scripts', '--no-audit', '--no-fund', '--workspaces=false'], dir, `${consumer}-install.log`);
  for (const item of needed) {
    if (lstatSync(join(dir, 'node_modules', item.name)).isSymbolicLink()) throw new Error('Installed-consumer proof must not use workspace symlinks.');
  }
  if (consumer === 'nonchat' && existsSync(join(dir, 'node_modules/@mastra'))) throw new Error('Generic consumer unexpectedly imports Mastra.');
  if (consumer === 'conversation') {
    command(process.execPath, ['--test', 'conversation.test.mjs', 'backup.test.mjs', 'lifecycle-process.test.mjs'], dir, `${consumer}-tests.log`);
    command(process.execPath, [join(dir, 'node_modules/vitest/vitest.mjs'), 'run', '--config', 'quiet-write.config.mjs'], dir, 'quiet-write-tests.log');
  }
  else {
    command(process.execPath, [join(dir, 'node_modules/vitest/vitest.mjs'), 'run', '--config', 'vitest.config.mjs'], dir, `${consumer}-tests.log`);
    mkdirSync(join(dir, 'record-example/dist'), { recursive: true });
    mkdirSync(join(dir, 'record-example/test'), { recursive: true });
    npm(['run', 'build', '-w', 'hosted-workflow'], root, 'record-example-build.log');
    copyFileSync(join(root, 'examples/hosted-workflow/dist/index.js'), join(dir, 'record-example/dist/index.js'));
    copyFileSync(join(root, 'examples/hosted-workflow/test/installed-consumer.mjs'), join(dir, 'record-example/test/installed-consumer.mjs'));
    copyFileSync(join(root, 'examples/hosted-workflow/test/settlement-faults.mjs'), join(dir, 'record-example/test/settlement-faults.mjs'));
    command(process.execPath, ['record-example/test/installed-consumer.mjs'], dir, 'record-example-tests.log');
    command(process.execPath, ['record-example/test/settlement-faults.mjs'], dir, 'record-example-settlement-faults.log');
  }
  npm(['ls', '--all', '--json'], dir, `${consumer}-dependencies.json`);
  report.consumers.push({ name: consumer, path: dir, packageLockSha256: hash(join(dir, 'package-lock.json')), testLog: `${consumer}-tests.log`, status: 'passed', workspaceSymlinks: false });
  writeFileSync(join(runRoot, 'manifest.json'), JSON.stringify(report, null, 2) + '\n');
}
report.claims.realPostgres = true;
report.claims.installedConsumers = true;
writeFileSync(join(runRoot, 'manifest.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ runRoot, manifest: join(runRoot, 'manifest.json'), status: 'passed' }, null, 2));
