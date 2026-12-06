import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REQUIRED_PLATFORM_PACKAGES } from '@victframework/scaffolder';
import { compileApplicationPlaybook } from '@victframework/application';
import { checked } from '@victframework/scaffolder/composite';
import { createSqliteApplicationData } from '@victframework/appdata-sqlite';
import { playbookRequest, routedBriefs } from './proof-requests.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const work = mkdtempSync(join(root, '.tmp-cf03-authoring-'));
const executable = process.execPath;
const cliFile = join(root, 'packages/scaffolder/dist/cli.js');
const vite = join(root, 'node_modules/vite/bin/vite.js');
const kit = join(root, 'node_modules/@sveltejs/kit/svelte-kit.js');
const node = (args, cwd = root) =>
  execFileSync(executable, args, {
    cwd,
    encoding: 'utf8',
    timeout: 120000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
const cli = (...args) => JSON.parse(node([cliFile, ...args]));
const pins = join(work, 'pins.json');
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const programs = [];
let transport;

function launch(command, args, options) {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options });
  let log = '';
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk) => {
      log = (log + chunk).slice(-6000);
    });
  programs.push(child);
  return { child, log: () => log };
}
async function get(url, program) {
  for (let i = 0; i < 160; i++) {
    if (program.child.exitCode !== null) throw Error(program.log());
    const response = await fetch(url).catch(() => undefined);
    if (response?.ok) return response;
    await pause(150);
  }
  throw Error('Timed out waiting for ' + url + ' ' + program.log());
}
function writeJson(file, payload) {
  writeFileSync(file, JSON.stringify(payload));
}

try {
  writeJson(
    pins,
    Object.fromEntries(
      [...REQUIRED_PLATFORM_PACKAGES, '@victframework/scaffolder'].map((name) => [
        name,
        '0.4.0-rc.1',
      ]),
    ),
  );
  const chromium = launch(process.env.CF03_CHROMIUM ?? 'chromium', [
    '--headless',
    '--no-sandbox',
    '--disable-gpu',
    '--no-first-run',
    '--disable-background-networking',
    '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=9385',
    '--user-data-dir=' + join(work, 'chromium'),
    'about:blank',
  ]);
  const tabs = await (await get('http://127.0.0.1:9385/json/list', chromium)).json();
  transport = new WebSocket(tabs.find((e) => e.type === 'page').webSocketDebuggerUrl);
  await new Promise((done, fail) => {
    transport.onopen = done;
    transport.onerror = fail;
  });
  let seq = 0;
  function cdp(method, params) {
    return new Promise((done, fail) => {
      const id = ++seq;
      function receive(event) {
        const payload = JSON.parse(event.data);
        if (payload.id !== id) return;
        transport.removeEventListener('message', receive);
        if (payload.error) fail(Error(JSON.stringify(payload.error)));
        else done(payload.result);
      }
      transport.addEventListener('message', receive);
      transport.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const response = await cdp('Runtime.evaluate', {
      expression,
      returnByValue: true,
      userGesture: true,
    });
    return response.result.value;
  }
  async function until(predicate) {
    for (let i = 0; i < 120; i++) {
      const result = await evaluate(predicate).catch(() => undefined);
      if (result) return result;
      await pause(125);
    }
    throw Error(
      'Browser did not show expected UI: ' + (await evaluate('document.body?.innerText')),
    );
  }

  const results = [];
  for (const [i, brief] of routedBriefs.entries()) {
    const dir = join(work, brief.key);
    const requestFile = join(work, brief.key + '.json');
    const input = playbookRequest(brief);
    writeJson(requestFile, input);
    const expansion = cli('playbook', requestFile);
    const result = cli(
      dir,
      brief.name,
      '--release-set',
      pins,
      '--host',
      'sveltekit-sqlite@1',
      '--playbook',
      requestFile,
      '--declaration',
      'yaml',
      '--json',
    );
    assert.equal(result.status, 'created', JSON.stringify(result));
    assert.ok(result.files.includes('declarations/' + brief.route + '.yaml'));
    assert.equal(existsSync(join(dir, 'node_modules')), false);
    symlinkSync(resolve(root, 'node_modules'), join(dir, 'node_modules'), 'junction');
    const compiled = checked(dir, {});
    const playbook = compileApplicationPlaybook(input);
    assert.ok(playbook.ok);
    assert.equal(playbook.provenance.declarationDigest, expansion.declarationDigest);
    assert.deepEqual(compiled.candidate.declaration.actions, playbook.application.actions);
    assert.deepEqual(compiled.candidate.resourceDefinitions, playbook.resources);
    assert.ok(compiled.candidate.resourceDefinitions.every((resource) => !resource.mutations));
    const db = join(dir, 'desk.sqlite');
    const resource = compiled.candidate.resourceDefinitions[0];
    const data = createSqliteApplicationData({
      path: db,
      resources: [resource],
      seeds: { [resource.id]: [{ id: 'seed-row', title: brief.row }] },
    });
    data.close();
    node([kit, 'sync'], dir);
    const port = 5380 + i;
    const base = 'http://127.0.0.1:' + port;
    const program = launch(
      executable,
      [vite, '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
      {
        cwd: dir,
        env: { ...process.env, VICT_APPDATA_PATH: db, VICT_RUNS_PATH: join(dir, 'runs.sqlite') },
      },
    );
    await get(base, program);
    await cdp('Page.navigate', { url: base });
    await until('document.body?.innerText.includes(' + JSON.stringify(brief.name) + ')');
    const target = JSON.stringify('/' + brief.route);
    assert.equal(
      await evaluate(
        '[...document.querySelectorAll("a")].find(a=>new URL(a.href).pathname===' +
          target +
          ')?.href',
      ),
      base + '/' + brief.route,
    );
    await evaluate(
      '[...document.querySelectorAll("a")].find(a=>new URL(a.href).pathname===' +
        target +
        ').click()',
    );
    await until(
      'location.pathname===' +
        target +
        ' && document.querySelector("table")?.innerText.includes(' +
        JSON.stringify(brief.row) +
        ')',
    );
    const endpoint = base + '/api/act';
    const dispatch = (actionId, input) =>
      fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ actionId, input }),
      }).then((r) => r.json());
    const action = compiled.candidate.declaration.actions[0];
    const read = await dispatch(action.id, {});
    assert.equal(read.ok, true, JSON.stringify(read));
    assert.deepEqual(read.value.rows, [{ id: 'seed-row', title: brief.row }]);
    const denied = await dispatch('q.' + brief.route + '.grant', { permissions: ['admin'] });
    assert.equal(denied.ok, false, JSON.stringify(denied));
    results.push({
      app: brief.key,
      requested: expansion.requestDigest,
      declaration: expansion.declarationDigest,
      yaml: compiled.sourceEvidence.files,
      plan: compiled.plan.applicationVersion,
      route: '/' + brief.route,
      browserRow: brief.row,
      action: action.id,
      unboundWrite: denied.code,
    });
  }
  const invalid = join(work, 'invalid.json');
  const invalidTarget = join(work, 'invalid-output');
  const malformed = playbookRequest(routedBriefs[0]);
  malformed.parameters.pages[1].regions[0].blocks[0].grants = ['admin'];
  writeJson(invalid, malformed);
  assert.throws(() =>
    cli(
      invalidTarget,
      routedBriefs[0].name,
      '--release-set',
      pins,
      '--host',
      'sveltekit-sqlite@1',
      '--playbook',
      invalid,
      '--declaration',
      'yaml',
      '--json',
    ),
  );
  assert.equal(existsSync(invalidTarget), false);
  console.log(JSON.stringify({ results, malformedWritesNothing: true }, null, 2));
} finally {
  transport?.close();
  for (const program of programs.reverse()) {
    if (program.exitCode === null && program.signalCode === null) {
      program.kill();
      await Promise.race([new Promise((done) => program.once('close', done)), pause(2500)]);
    }
  }
  rmSync(work, { recursive: true, force: true });
}
