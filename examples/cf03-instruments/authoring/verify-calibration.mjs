import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, realpathSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'cf03-calibration-proof-'));
const base = 'http://127.0.0.1:5394';
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const programs = [];
let browserSocket;
function launch(bin, args, env, cwd = root) {
  const proc = spawn(bin, args, {
    cwd,
    env,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  for (const stream of [proc.stdout, proc.stderr])
    stream.on('data', (data) => {
      log = (log + data).slice(-7000);
    });
  const program = { proc, log: () => log };
  programs.push(program);
  return program;
}
async function stop({ proc }) {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  const closed = new Promise((done) => proc.once('close', done));
  if (process.platform === 'win32') proc.kill();
  else process.kill(-proc.pid);
  await Promise.race([closed, pause(4000)]);
}
async function listen(url, program) {
  for (let i = 0; i < 144; i++) {
    if (program.proc.exitCode !== null) throw Error(program.log());
    const response = await fetch(url).catch(() => undefined);
    if (response?.ok) return;
    if (response?.status === 500) throw Error(program.log());
    await pause(125);
  }
  throw Error(program.log());
}
const read = async (path) => {
  const response = await fetch(base + path);
  assert.equal(response.status, 200);
  return response.json();
};

try {
  const packageSet = process.argv[2];
  const installedRoot = process.argv[3];
  if (!packageSet || !installedRoot)
    throw Error('Usage: verify-calibration.mjs <exact-pins.json> <installed-node_modules>');
  const dir = join(work, 'product');
  const setup = new URL('./scaffold-calibration.mjs', import.meta.url);
  const { mkdirSync } = await import('node:fs');
  mkdirSync(dir);
  const generated = JSON.parse(
    execFileSync(process.execPath, [fileURLToPath(setup), dir, packageSet], {
      cwd: root,
      encoding: 'utf8',
      timeout: 50000,
    }),
  );
  assert.deepEqual(generated.scaffold.created, [
    'app.yaml',
    'declarations/inspection.yaml',
    'declarations/reference.yaml',
  ]);
  const exact = { ...generated.manifest.dependencies, ...generated.manifest.devDependencies };
  for (const [name, version] of Object.entries(exact)) {
    assert.equal(
      JSON.parse(readFileSync(join(installedRoot, name, 'package.json'), 'utf8')).version,
      version,
      name,
    );
  }
  for (const file of [
    'package.json',
    'host.mjs',
    'browser.mjs',
    'vite.config.mjs',
    'bindings.mjs',
  ]) {
    assert.doesNotMatch(
      readFileSync(join(dir, file), 'utf8'),
      /Shift Desk|shift-desk|\/workspace\//,
    );
  }
  symlinkSync(realpathSync(installedRoot), join(dir, 'node_modules'), 'junction');
  const app = () => launch('npm', ['start'], process.env, dir);
  assert.equal(generated.manifest.scripts.start, 'vite --config vite.config.mjs');
  const first = app();
  await listen(base + '/api/current', first);
  const browser = launch(
    process.env.CF03_CHROMIUM ?? 'chromium',
    [
      '--headless',
      '--no-sandbox',
      '--disable-gpu',
      '--no-first-run',
      '--disable-background-networking',
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=9273',
      '--user-data-dir=' + join(work, 'chromium'),
      'about:blank',
    ],
    process.env,
  );
  await listen('http://127.0.0.1:9273/json/list', browser);
  const tabs = await fetch('http://127.0.0.1:9273/json/list').then((r) => r.json());
  browserSocket = new WebSocket(tabs.find((item) => item.type === 'page').webSocketDebuggerUrl);
  await new Promise((done, fail) => {
    browserSocket.onopen = done;
    browserSocket.onerror = fail;
  });
  let seq = 0;
  const cmd = (method, params) =>
    new Promise((done, fail) => {
      const id = ++seq;
      function receive(event) {
        const msg = JSON.parse(event.data);
        if (msg.id !== id) return;
        browserSocket.removeEventListener('message', receive);
        if (msg.error) fail(Error(JSON.stringify(msg.error)));
        else done(msg.result);
      }
      browserSocket.addEventListener('message', receive);
      browserSocket.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const out = await cmd('Runtime.evaluate', {
      expression,
      returnByValue: true,
      userGesture: true,
    });
    if (out.exceptionDetails)
      throw Error(out.exceptionDetails.exception?.description ?? out.exceptionDetails.text);
    return out.result.value;
  };
  const until = async (predicate) => {
    for (let i = 0; i < 136; i++) {
      if (await evaluate(predicate).catch(() => false)) return;
      await pause(125);
    }
    throw Error(
      'Venue UI did not show ' +
        predicate +
        ' (' +
        (await evaluate('document.body?.innerText')) +
        ')',
    );
  };
  await cmd('Page.navigate', { url: base + '/inspection/optics-bench' });
  await until(
    'document.body?.innerText.includes("Optics bench calibration") && document.querySelector("[data-role=tech]")',
  );
  await evaluate('document.querySelector("[data-role=tech]").click()');
  await until(
    'document.querySelector("#role")?.innerText==="tech" && document.querySelector("input[name=observation]")',
  );
  await evaluate(`(() => {
    window.proofReceipts = [];
    const original = window.fetch.bind(window);
    window.fetch = async (...args) => {
      const result = await original(...args);
      if (args[0] === "/api/actions") window.proofReceipts.push(await result.clone().json());
      return result;
    };
    const input = document.querySelector("input[name=observation]");
    input.focus();
    input.select();
  })()`);
  const status = 'Reference laser measured 0.2 mm east';
  await cmd('Input.insertText', { text: status });
  await evaluate(
    '[...document.querySelectorAll("button")].find(b=>b.innerText.trim()==="Save").click()',
  );
  await until('window.proofReceipts?.length===1');
  const save = await evaluate('window.proofReceipts[0]');
  assert.equal(save.ok, true);
  assert.equal(save.receipt.effect, 'acknowledged');
  await evaluate(
    '[...document.querySelectorAll("a")].find(a=>new URL(a.href).pathname==="/reference").click()',
  );
  await until(
    'location.pathname==="/reference" && document.body?.innerText.includes("Reference procedure")',
  );
  const browserReceipt = { browser: 'PASS', save: save.receipt, afterReload: status };
  const installed = (await read('/api/structure')).artifact;
  assert.equal(installed.snapshot.origin, 'installed');
  assert.equal(installed.appId, 'app.calibration-bench');
  assert.equal(installed.snapshot.releaseVersion, browserReceipt.save.releaseVersion);
  assert.equal(installed.snapshot.appVersion, generated.sourceEvidence.applicationVersion);
  const action = installed.entities.find(
    (entity) => entity.kind === 'action' && entity.localId === 'calibration.record',
  );
  const form = installed.entities.find(
    (entity) => entity.kind === 'form' && entity.localId === 'calibration.form',
  );
  assert.ok(action && form);
  assert.ok(
    installed.relations.some(
      (edge) => edge.kind === 'invokes' && edge.from === form.key && edge.to === action.key,
    ),
  );
  const post = (route, data, cookie) =>
    fetch(base + route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(data),
    });
  const login = async (role) =>
    (await post('/api/session', { role })).headers.get('set-cookie').split(';')[0];
  const request = {
    generation: browserReceipt.save.generation,
    actionId: action.localId,
    recordId: 'optics-bench',
    input: { observation: 'Unauthorized test value' },
  };
  const denied = await post('/api/actions', request, await login('viewer'));
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).code, 'NATIVE_DENIED');
  const invalid = await post(
    '/api/actions',
    { ...request, input: { observation: 42 } },
    await login('tech'),
  );
  assert.equal(invalid.status, 409);
  assert.equal((await invalid.json()).code, 'NATIVE_CONTRACT_REJECTED');
  assert.equal((await read('/api/current')).row.observation, status);
  await stop(first);
  const next = app();
  await listen(base + '/api/current', next);
  const reopened = await read('/api/current');
  assert.notEqual(reopened.generation, browserReceipt.save.generation);
  assert.equal(reopened.releaseVersion, browserReceipt.save.releaseVersion);
  assert.equal(reopened.row.observation, browserReceipt.afterReload);
  console.log(
    JSON.stringify(
      {
        app: installed.appId,
        authored: generated.sourceEvidence.files,
        installed: installed.snapshot,
        browser: browserReceipt,
        viewerDenied: true,
        invalidRefused: true,
        restartRetained: true,
      },
      null,
      2,
    ),
  );
} catch (error) {
  for (const program of programs) console.error(program.log());
  throw error;
} finally {
  browserSocket?.close();
  for (const program of programs.reverse()) await stop(program);
  rmSync(work, { recursive: true, force: true });
}
