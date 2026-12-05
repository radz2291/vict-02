import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, dirname, resolve, sep, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { createSqliteApplicationData } from '@victframework/appdata-sqlite';
import {
  APPLICATION_PLAYBOOK_REQUEST,
  compileApplication,
  compileApplicationPlaybook,
} from '@victframework/application';
import {
  REQUIRED_PLATFORM_PACKAGES,
  SVELTEKIT_SQLITE_HOST_LANE,
  scaffoldVictApp,
  scaffoldVictHost,
} from '@victframework/scaffolder';

const repo = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../..'));
const releaseSet = Object.fromEntries(REQUIRED_PLATFORM_PACKAGES.map((p) => [p, '0.4.0-rc.1']));
const cliPath = join(repo, 'packages/scaffolder/dist/cli.js');
const request = (name: string, mode: 'editorial' | 'register') => ({
  schema: APPLICATION_PLAYBOOK_REQUEST,
  playbookId: 'routed-workspace',
  playbookVersion: '1',
  parameters: {
    name,
    appId: 'app.' + mode,
    revision: '1',
    pages: [
      {
        id: 'home',
        path: '/',
        title: mode === 'editorial' ? 'Field Journal' : 'Inventory Desk',
        regions: [
          {
            name: 'main',
            blocks: [
              { kind: 'text', id: 'intro', content: 'Visible welcome <literal> for ' + mode },
            ],
          },
        ],
      },
      ...(mode === 'editorial'
        ? []
        : [
            {
              id: 'inventory',
              path: '/inventory',
              title: 'Asset Inventory',
              regions: [
                {
                  name: 'main',
                  blocks: [
                    {
                      kind: 'register',
                      id: 'assets',
                      titleLabel: 'Asset name',
                      caption: 'The verified assets',
                    },
                  ],
                },
              ],
            },
          ]),
    ],
  },
});

function proof(input: unknown) {
  const result = compileApplicationPlaybook(input);
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result;
}

function inFixture<T>(run: (dir: string) => T): T {
  const owned = mkdtempSync(join(repo, '.tmp-scaffold-check-'));
  try {
    return run(owned);
  } finally {
    cleanFixture(owned);
  }
}

function cleanFixture(owned: string) {
  // Limit removal to the exact fixture directory created by mkdtemp.
  // Never follow the junctions deliberately created by the refusal test.
  const rel = relative(repo, realpathSync(owned));
  if (!rel.startsWith('.tmp-scaffold-check-') || rel.includes(sep)) {
    throw new Error('Refusing to clean a directory outside the named proof fixture.');
  }
  rmSync(owned, { recursive: true });
}

it('expands portable declaration data independently of any host, with exact compiler identity', () => {
  const a = request('Field Journal', 'editorial');
  const b = request('Inventory Desk', 'register');
  const expandedA = proof(a);
  const expandedB = proof(b);
  expect(expandedA.application.routes).toHaveLength(1);
  expect(expandedA.resources).toHaveLength(0);
  expect(expandedB.application.routes).toHaveLength(2);
  expect(expandedB.application.actions.map(({ kind }) => kind)).toEqual(['query']);
  expect(expandedB.resources.map(({ id }) => id)).toEqual(['r_inventory__assets']);
  for (const [input, expanded] of [
    [a, expandedA],
    [b, expandedB],
  ] as const) {
    const independent = compileApplication(JSON.parse(expanded.declarationJson));
    expect(independent).toMatchObject({
      ok: true,
      plan: {
        applicationVersion: expanded.plan.applicationVersion,
      },
    });
    const reordered = Object.fromEntries(Object.entries(input).reverse());
    expect(proof(reordered).provenance).toEqual(expanded.provenance);
    expect(proof(reordered).declarationJson).toBe(expanded.declarationJson);
    expect(createHash('sha256').update(expanded.declarationJson).digest('hex')).toBe(
      expanded.provenance.declarationDigest,
    );
    expect(expanded.declarationJson).not.toMatch(/svelte|sqlite/i);
    expect(Object.isFrozen(expanded.application.screens[0]?.layout)).toBe(true);
  }
  expect(expandedA.provenance.declarationDigest).not.toBe(expandedB.provenance.declarationDigest);
  const changed = { ...a, parameters: { ...a.parameters, name: 'Changed Name' } };
  expect(proof(changed).provenance.requestDigest).not.toBe(expandedA.provenance.requestDigest);
});

it('keeps register resource IDs distinct across formerly ambiguous hyphen boundaries', () => {
  const valid = request('Desk', 'register');
  const make = (id: string, blockId: string, path: string) => ({
    id,
    path,
    title: id,
    regions: [
      {
        name: 'main',
        blocks: [{ kind: 'register', id: blockId, titleLabel: 'Asset', caption: 'Register' }],
      },
    ],
  });
  const result = proof({
    ...valid,
    parameters: {
      ...valid.parameters,
      pages: [make('a', 'b--c', '/'), make('a--b', 'c', '/assets')],
    },
  });
  expect(result.resources.map(({ id }) => id)).toEqual(['r_a__b_h_hc', 'r_a_h_hb__c']);
  expect(result.application.views?.map(({ resourceId }) => resourceId)).toEqual(
    result.resources.map(({ id }) => id),
  );
});

it('refuses unknown versions, executable fields, invalid data and unresolved compiler checks', () => {
  const valid = request('Desk', 'register');
  const first = valid.parameters.pages[0]!;
  const duplicateRoute = {
    ...valid,
    parameters: { ...valid.parameters, pages: [first, { ...first, id: 'conflict' }] },
  };
  expect(compileApplicationPlaybook(duplicateRoute)).toMatchObject({
    ok: false,
    code: 'COMPILATION_FAILED',
    issues: expect.arrayContaining(['DUPLICATE_ROUTE_PATH']),
  });
  expect(compileApplicationPlaybook({ ...valid, playbookVersion: '2' })).toEqual({
    ok: false,
    code: 'UNSUPPORTED_PLAYBOOK',
  });
  const invalids = [
    { ...valid, renderer: 'ui-svelte' },
    { ...valid, parameters: { ...valid.parameters, appId: 'app./bad' } },
    { ...valid, parameters: { ...valid.parameters, unsafe: () => 'not allowed' } },
    { ...valid, parameters: { ...valid.parameters, pages: [{ ...first, path: '/../../data' }] } },
    { ...valid, parameters: { ...valid.parameters, pages: new Array(2) } },
    { ...valid, parameters: { ...valid.parameters, pages: Array(9).fill(first) } },
  ];
  let access = false;
  invalids.push(
    Object.defineProperty({ ...valid }, 'parameters', {
      enumerable: true,
      get: () => {
        access = true;
        return valid.parameters;
      },
    }),
  );
  for (const invalid of invalids) {
    expect(compileApplicationPlaybook(invalid)).toEqual({ ok: false, code: 'INVALID_REQUEST' });
  }
  expect(access).toBe(false);
});

it('discovers playbooks and host lanes; standalone expansion never creates an app', () => {
  inFixture((owned) => {
    const input = request('Desk', 'register');
    const path = join(owned, 'request.json');
    writeFileSync(path, JSON.stringify(input));
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [cliPath, ...args], {
        cwd: owned,
        encoding: 'utf8',
        timeout: 20_000,
      });
    const catalog = run('catalog');
    expect(catalog.status, catalog.stderr).toBe(0);
    expect(JSON.parse(catalog.stdout)).toMatchObject({
      playbooks: { playbooks: [{ id: 'routed-workspace', version: '1' }] },
      hosts: { lanes: [{ id: SVELTEKIT_SQLITE_HOST_LANE, renderer: '@victframework/ui-svelte' }] },
    });
    const expansion = run('playbook', path);
    expect(expansion.status, expansion.stderr).toBe(0);
    expect(JSON.parse(expansion.stdout)).toMatchObject({
      declarationDigest: proof(input).provenance.declarationDigest,
      declaration: { application: { id: 'app.register' } },
    });
    expect(existsSync(join(owned, 'src'))).toBe(false);
    const releaseFile = join(owned, 'pins.json');
    writeFileSync(releaseFile, JSON.stringify(releaseSet));
    const rejected = run(
      join(owned, 'without-host'),
      'Desk',
      '--release-set',
      releaseFile,
      '--playbook',
      path,
    );
    expect(rejected.status).toBe(2);
    expect(existsSync(join(owned, 'without-host'))).toBe(false);
    const materialized = run(
      join(owned, 'with-host'),
      'Desk',
      '--release-set',
      releaseFile,
      '--host',
      SVELTEKIT_SQLITE_HOST_LANE,
      '--playbook',
      path,
      '--json',
    );
    expect(materialized.status, materialized.stderr).toBe(0);
    expect(JSON.parse(materialized.stdout)).toMatchObject({ status: 'created' });
  });
});

it('requires explicit supported host and platform pins before writing anything', () => {
  inFixture((owned) => {
    const targetDir = join(owned, 'target');
    const baselines = {
      hostLane: SVELTEKIT_SQLITE_HOST_LANE,
      appName: 'Desk',
      targetDir,
      platformDependencies: releaseSet,
      playbook: request('Desk', 'register'),
    };
    expect(scaffoldVictHost({ ...baselines, hostLane: 'react@1' })).toEqual({
      status: 'refused',
      reason: 'UNSUPPORTED_HOST_LANE',
    });
    expect(
      scaffoldVictHost({
        ...baselines,
        platformDependencies: { ...releaseSet, '@victframework/sdk': '^0.4.0' },
      }),
    ).toEqual({ status: 'refused', reason: 'INVALID_PLATFORM_RELEASE_SET' });
    expect(scaffoldVictHost({ ...baselines, playbook: { executable: 'do not run' } })).toEqual({
      status: 'refused',
      reason: 'INVALID_REQUEST',
    });
    expect(scaffoldVictHost({ ...baselines, appName: 'Unbound Name' })).toEqual({
      status: 'refused',
      reason: 'PLAYBOOK_APP_NAME_MISMATCH',
    });
    const builtinConflict = request('Desk', 'editorial');
    builtinConflict.parameters.pages[0]!.path = '/api/act';
    expect(compileApplicationPlaybook(builtinConflict).ok).toBe(true);
    expect(scaffoldVictHost({ ...baselines, playbook: builtinConflict })).toEqual({
      status: 'refused',
      reason: 'HOST_ROUTE_CONFLICT',
    });
    expect(existsSync(targetDir)).toBe(false);
  });
});

it('writes deterministically and refuses edited playbook files and nested junctions', () => {
  inFixture((owned) => {
    const inputs = {
      hostLane: SVELTEKIT_SQLITE_HOST_LANE,
      appName: 'Notes',
      platformDependencies: releaseSet,
      playbook: request('Notes', 'editorial'),
    };
    const first = join(owned, 'first');
    const second = join(owned, 'second');
    const a = scaffoldVictHost({ ...inputs, targetDir: first });
    const b = scaffoldVictHost({ ...inputs, targetDir: second });
    expect(a.status).toBe('created');
    expect(b.status).toBe('created');
    if (a.status !== 'created') throw Error(a.status);
    for (const file of a.files) {
      expect(readFileSync(join(first, file)).equals(readFileSync(join(second, file)))).toBe(true);
    }
    expect(scaffoldVictHost({ ...inputs, targetDir: first }).status).toBe('unchanged');
    const definition = 'src/lib/application/definition.ts';
    writeFileSync(join(first, definition), '// OWNER EDIT');
    expect(scaffoldVictHost({ ...inputs, targetDir: first })).toMatchObject({
      status: 'conflict',
      conflicts: [definition],
    });
    expect(readFileSync(join(first, definition), 'utf8')).toBe('// OWNER EDIT');

    const redirected = join(owned, 'redirected');
    const decoy = join(owned, 'decoy');
    mkdirSync(redirected);
    mkdirSync(decoy);
    symlinkSync(decoy, join(redirected, 'src'), 'junction');
    expect(scaffoldVictHost({ ...inputs, targetDir: redirected }).status).toBe('conflict');
    expect(existsSync(join(decoy, 'app.html'))).toBe(false);
    expect(existsSync(join(redirected, 'package.json'))).toBe(false);
  });
});

const fixtureEnv = (dir: string) => ({
  ...Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
      /^(path|pathext|temp|tmp|tmpdir|systemroot|systemdrive|windir)$/i.test(key),
    ),
  ),
  HOST: '127.0.0.1',
  PORT: '0',
  SHUTDOWN_TIMEOUT: '2',
  VICT_APPDATA_PATH: join(dir, 'appdata.sqlite'),
  VICT_RUNS_PATH: join(dir, 'runs.sqlite'),
});

async function serve(dir: string, inspect: (base: string) => Promise<void>) {
  const env = fixtureEnv(dir);
  for (const command of [
    [join(repo, 'node_modules/@sveltejs/kit/svelte-kit.js'), 'sync'],
    [join(repo, 'node_modules/vite/bin/vite.js'), 'build'],
  ]) {
    const built = spawnSync(process.execPath, command, {
      cwd: dir,
      encoding: 'utf8',
      env,
      timeout: 90_000,
    });
    expect(built.status, built.error?.message ?? built.stderr.slice(-6000)).toBe(0);
  }
  const child = spawn(process.execPath, [join(dir, 'build/index.js')], {
    cwd: dir,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = new Promise<void>((done) => child.once('close', () => done()));
  let diagnostics = '';
  child.stderr.on('data', (chunk: Buffer) => {
    diagnostics = (diagnostics + chunk.toString()).slice(-4000);
  });
  try {
    const base = await new Promise<string>((done, fail) => {
      let line = '';
      const timer = setTimeout(
        () => fail(Error('HTTP readiness timed out. ' + diagnostics)),
        15_000,
      );
      child.stdout.on('data', (chunk: Buffer) => {
        line = (line + chunk.toString()).slice(-4000);
        const url = /Listening on (http:\/\/127\.0\.0\.1:\d+)\b/.exec(line)?.[1];
        if (url !== undefined) {
          clearTimeout(timer);
          done(url);
        }
      });
      child.once('error', (error) => {
        clearTimeout(timer);
        fail(error);
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        fail(Error('Host exited: ' + code + diagnostics));
      });
    });
    await inspect(base);
  } catch (error) {
    throw Error('Generated host failed: ' + diagnostics, { cause: error });
  } finally {
    child.kill();
    await closed;
  }
}

it(
  'runs an unedited scaffold and both independent playbook outputs on real built SSR hosts',
  {
    timeout: 300_000,
  },
  async () => {
    for (const mode of ['scaffold', 'editorial', 'register'] as const) {
      const dir = mkdtempSync(join(repo, '.tmp-scaffold-check-'));
      try {
        const appName = mode === 'scaffold' ? "Owner's Scaffold" : 'Proof ' + mode;
        const input = mode === 'scaffold' ? undefined : request(appName, mode);
        const options = { targetDir: dir, appName, platformDependencies: releaseSet };
        expect(
          (input === undefined
            ? scaffoldVictApp(options)
            : scaffoldVictHost({
                ...options,
                hostLane: SVELTEKIT_SQLITE_HOST_LANE,
                playbook: input,
              })
          ).status,
        ).toBe('created');
        const expanded = input === undefined ? undefined : proof(input);
        if (mode === 'register') {
          const data = createSqliteApplicationData({
            path: fixtureEnv(dir).VICT_APPDATA_PATH,
            resources: expanded!.resources,
            seeds: { r_inventory__assets: [{ id: 'asset-1', title: 'Camera housing 01' }] },
          });
          data.close();
        }
        await serve(dir, async (base) => {
          const page = async (route: string) => {
            const response = await fetch(base + route, { signal: AbortSignal.timeout(5000) });
            const html = await response.text();
            expect(response.status, html.slice(0, 1000)).toBe(200);
            return html;
          };
          const home = await page('/');
          if (mode === 'scaffold') {
            expect(home).toContain('Welcome to your Vict application.');
            expect(await page('/items')).toContain('Items');
          } else {
            expect(home).toContain('Visible welcome &lt;literal');
            expect(home).not.toContain('Welcome to your Vict application.');
            if (mode === 'register') {
              const inventory = await page('/inventory');
              expect(inventory).toContain('The verified assets');
              expect(inventory).toContain('Camera housing 01');
              expect(inventory).toContain('<table');
              const query = await fetch(base + '/api/act', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ actionId: 'q.inventory.assets', input: {} }),
                signal: AbortSignal.timeout(5000),
              });
              expect(query.status).toBe(200);
              expect(await query.json()).toMatchObject({
                ok: true,
                value: { rows: [{ id: 'asset-1', title: 'Camera housing 01' }], total: 1 },
              });
            }
          }
        });
        console.log(
          JSON.stringify({
            fixture: mode,
            build: 'adapter-node',
            http: 'pass',
            pathCount: mode === 'editorial' ? 1 : 2,
            ...(expanded === undefined
              ? {}
              : {
                  ...expanded.provenance,
                  applicationVersion: expanded.plan.applicationVersion,
                }),
            ...(mode === 'register' ? { readQuery: 'synthetic seed row retrieved' } : {}),
          }),
        );
      } finally {
        cleanFixture(dir);
      }
    }
  },
);
