import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const fixture = join(here, '../../docs/architecture/vhost-003-candidate');
const dist = join(here, 'dist');
const inputs = {};
const digest = (value) => createHash('sha256').update(value).digest('hex');
async function ship(from, names, directory = '') {
  const out = join(dist, directory);
  await mkdir(out, { recursive: true });
  for (const name of names) {
    const value = Buffer.from((await readFile(join(from, name), 'utf8')).replaceAll('\r\n', '\n'));
    inputs[join(directory, name).replaceAll('\\', '/')] = digest(value);
    await writeFile(join(out, name), value);
  }
}
await ship(join(here, 'src'), [
  'candidate.mjs', 'candidate.d.mts', 'operator.mjs', 'operator.d.mts', 'migrate-local.mjs',
]);
await ship(fixture, [
  'indexed-hot-path.mjs', 'indexed-receipts.mjs', 'indexed-control.mjs', 'indexed-runs.mjs',
  'foundation.mjs', 'values.mjs', 'migration-map.mjs', 'operator-migration.mjs', 'migration-cli.mjs',
], 'indexed');
await ship(fixture, [
  'schema.sql', 'receipts-schema.sql', 'control-schema.sql', 'execution-schema.sql',
  'execution-migration-schema.sql',
], 'sql');
for (const name of ['adapter.js', 'adapter.d.ts', 'coordination.js', 'coordination.d.ts',
  'driver.js', 'driver.d.ts', 'index.js', 'index.d.ts']) {
  inputs[name] = digest(await readFile(join(dist, name)));
}
const manifest = {
  kind: 'cf02-stage0-combined-candidate',
  frameworkBase: '6b420a3e9eada6f694cc2550debda7753316b5b3',
  indexedSource: '86e2daa5cbe5b56014d4afac96f948bb00445f80',
  mastraSource: '03f1f1e4bffadbf38c6bf1f756754eee8ec6a41a',
  historicalDispatcherSource: '8f23c02c4b8a91e3315f4b73bf64a4ca6a89fc2c',
  candidateDispatcherSHA256: digest(await readFile(join(here, '../server/src/commands.ts'))),
  candidateLockSHA256: digest(await readFile(join(here, '../../package-lock.json'))),
  distSHA256: inputs,
};
await writeFile(join(dist, 'provenance.json'), JSON.stringify(manifest, null, 2) + '\n');
