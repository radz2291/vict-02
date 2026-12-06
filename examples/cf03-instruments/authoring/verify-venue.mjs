import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'cf03-venue-proof-'));
const base = 'http://127.0.0.1:5283';
const key = randomBytes(32).toString('hex');
const fixture = 'examples/cf03-shift-desk';
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const programs = [];
let browserSocket;
function launch(bin, args, env) {
  const proc = spawn(bin, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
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
  proc.kill();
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
  const generated = JSON.parse(
    execFileSync(
      process.execPath,
      ['examples/cf03-instruments/authoring/scaffold-venue.mjs', work],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: 50000,
      },
    ),
  );
  assert.deepEqual(generated.generated.created, [
    'app.yaml',
    'declarations/room-reset.yaml',
    'declarations/crew-handover.yaml',
  ]);
  assert.equal(generated.proof.app, 'app.venue-reset');
  const adapter = join(root, fixture, 'contracts.ts');
  // Compare the exact public compiler artifact to the server's mounted selection.
  const reviewed = JSON.parse(
    execFileSync(
      process.execPath,
      [
        '--import',
        'tsx',
        'packages/scaffolder/dist/cli.js',
        'composite',
        'check',
        work,
        adapter,
        '--source-evidence',
      ],
      { cwd: root, encoding: 'utf8', timeout: 50000 },
    ),
  );
  const env = {
    ...process.env,
    ...generated.config.environment,
    CF03_SHIFT_FIXTURE_KEY: key,
    CF03_SHIFT_AUTOTICK: '0',
  };
  const app = () =>
    launch(
      process.execPath,
      ['node_modules/vite/bin/vite.js', '--config', fixture + '/vite.config.ts', '--port', '5283'],
      env,
    );
  const first = app();
  await listen(base + '/api/desk', first);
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
  await cmd('Page.navigate', { url: base + '/desk/current' });
  await until(
    'document.body?.innerText.includes("Venue reset workspace") && document.querySelector("[data-role=editor]")',
  );
  await evaluate('document.querySelector("[data-role=editor]").click()');
  await until(
    'document.querySelector("#current-role")?.innerText==="editor" && document.querySelector("input[name=status]")',
  );
  await evaluate(`(() => {
    window.proofReceipts = [];
    const original = window.fetch.bind(window);
    window.fetch = async (...args) => {
      const result = await original(...args);
      if (args[0] === "/api/actions") window.proofReceipts.push(await result.clone().json());
      return result;
    };
    const input = document.querySelector("input[name=status]");
    input.focus();
    input.select();
  })()`);
  const status = 'Main auditorium reset for the closing crew';
  await cmd('Input.insertText', { text: status });
  await evaluate(
    '[...document.querySelectorAll("button")].find(b=>b.innerText.trim()==="Save").click()',
  );
  await until('window.proofReceipts?.length===1');
  const save = await evaluate('window.proofReceipts[0]');
  assert.equal(save.ok, true);
  assert.equal(save.receipt.effect, 'acknowledged');
  await evaluate(
    '[...document.querySelectorAll("a")].find(a=>new URL(a.href).pathname==="/reminders").click()',
  );
  await until(
    'location.pathname==="/reminders" && document.body?.innerText.includes("Scheduled follow-ups for the next crew")',
  );
  const browserReceipt = { browser: 'PASS', save: save.receipt, afterReload: status };
  const installed = (await read('/api/structure')).artifact;
  assert.equal(installed.snapshot.origin, 'installed');
  assert.equal(installed.appId, generated.proof.app);
  assert.equal(installed.snapshot.releaseVersion, browserReceipt.save.releaseVersion);
  assert.equal(installed.snapshot.appVersion, reviewed.sourceEvidence.applicationVersion);
  assert.ok(
    installed.entities.some(
      (e) => e.kind === 'action' && e.localId === 'shift.edit-desk',
    ),
    JSON.stringify(installed.entities.map((e) => e.kind)),
  );
  await stop(first);
  const next = app();
  await listen(base + '/api/desk', next);
  const reopened = await read('/api/desk');
  assert.notEqual(reopened.generation, browserReceipt.save.generation);
  assert.equal(reopened.releaseVersion, browserReceipt.save.releaseVersion);
  assert.equal(reopened.desk.status, browserReceipt.afterReload);
  console.log(
    JSON.stringify(
      {
        app: installed.appId,
        authored: reviewed.sourceEvidence.files,
        installed: installed.snapshot,
        browser: browserReceipt,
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
