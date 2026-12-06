import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
const realNpm = process.env.CF03_REAL_NPM;
const input = process.argv.slice(2);
let command = input;
if (input[0] === 'install') {
  assert.equal(basename(process.cwd()), 'consumer');
  assert.match(basename(dirname(process.cwd())), /^vict-release-consumer-[A-Za-z0-9]{6}$/);
  assert.ok(!input.includes('--registry'));
  const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
  const lock = read(process.env.CF03_CANDIDATE_LOCK);
  const root = read('package.json');
  assert.equal(root.name, 'vict-release-consumer');
  const local = {};
  for (const [name, spec] of Object.entries(root.dependencies)) {
    assert.match(name, /^@victframework\/[a-z-]+$/);
    assert.ok(spec.startsWith('file:'));
    const file = realpathSync(resolve(spec.slice(5)));
    assert.equal(dirname(file), dirname(process.cwd()));
    const manifest = JSON.parse(
      execFileSync('tar', ['-xOzf', file, 'package/package.json'], { encoding: 'utf8' }),
    );
    assert.equal(manifest.name, name);
    assert.ok(typeof manifest.version === 'string');
    for (const dep of Object.keys({
      ...manifest.dependencies,
      ...manifest.optionalDependencies,
      ...manifest.peerDependencies,
    }))
      if (dep.startsWith('@victframework/'))
        assert.ok(Object.hasOwn(root.dependencies, dep), name + ' -> ' + dep);
    const metadata = Object.fromEntries(
      [
        'version',
        'dependencies',
        'optionalDependencies',
        'peerDependencies',
        'peerDependenciesMeta',
        'bin',
        'engines',
      ]
        .filter((k) => manifest[k] !== undefined)
        .map((k) => [k, manifest[k]]),
    );
    local['node_modules/' + name] = {
      ...metadata,
      resolved: 'file:' + file,
      integrity: 'sha512-' + createHash('sha512').update(readFileSync(file)).digest('base64'),
    };
  }
  assert.equal(Object.keys(local).length, 14);
  if (input.includes('--save-dev')) {
    root.devDependencies = Object.fromEntries(
      input
        .filter((t) => !t.startsWith('-') && t !== 'install')
        .map((spec) => {
          const at = spec.lastIndexOf('@');
          assert.ok(at > 0);
          const name = spec.slice(0, at),
            ver = spec.slice(at + 1);
          assert.equal(
            lock.packages['node_modules/' + name]?.version,
            ver,
            name + ' exact dev pin',
          );
          return [name, ver];
        }),
    );
    assert.equal(Object.keys(root.devDependencies).length, 3);
    writeFileSync('package.json', JSON.stringify(root, null, 2) + '\n');
  }
  const external = Object.fromEntries(
    Object.entries(lock.packages).filter(
      ([k, x]) =>
        k.startsWith('node_modules/') &&
        !x.link &&
        !k.split('/').includes('@victframework') &&
        typeof x.integrity === 'string',
    ),
  );
  writeFileSync(
    'package-lock.json',
    JSON.stringify({
      name: root.name,
      lockfileVersion: 3,
      requires: true,
      packages: {
        '': {
          name: root.name,
          version: root.version,
          dependencies: root.dependencies,
          ...(root.devDependencies ? { devDependencies: root.devDependencies } : {}),
        },
        ...external,
        ...local,
      },
    }),
  );
  console.log(
    'Offline install from exact candidate lock + verified tarball SHA-512; metadata resolver not used.',
  );
  command = ['ci', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'];
}
const result = spawnSync(realNpm, command, { stdio: 'inherit' });
assert.ifError(result.error);
process.exitCode = result.status ?? 1;
