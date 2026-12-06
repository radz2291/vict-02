import assert from 'node:assert/strict';
const tab = await fetch('http://127.0.0.1:9273/json/list')
  .then((r) => r.json())
  .then((x) => x.find((e) => e.type === 'page'));
const w = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  w.onopen = res;
  w.onerror = rej;
});
let seq = 0;
function c(method, params = {}) {
  return new Promise((res, rej) => {
    const id = ++seq;
    const listener = (e) => {
      const m = JSON.parse(e.data);
      if (m.id !== id) return;
      w.removeEventListener('message', listener);
      if (m.error) rej(m.error);
      else res(m.result);
    };
    w.addEventListener('message', listener);
    w.send(JSON.stringify({ id, method, params }));
  });
}
async function val(expression) {
  const r = await c('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  });
  if (r.exceptionDetails) throw Error(r.exceptionDetails.text);
  return r.result.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(expression) {
  for (let i = 0; i < 120; i++) {
    const result = await val(expression).catch(() => false);
    if (result) return result;
    await sleep(125);
  }
  throw Error(
    'Browser wait: ' + expression + ' ' + JSON.stringify(await val('document.body?.innerText')),
  );
}
await c('Page.navigate', { url: 'http://127.0.0.1:5283/desk/current' });
await until(
  "document.querySelector('[data-role=editor]') && document.querySelector('#current-role')?.innerText.includes('No role')",
);
await val("document.querySelector('[data-role=editor]').click()");
await until("document.querySelector('#current-role')?.textContent==='editor'");

const status = 'Shift Desk browser qualification';
const snapshot = () =>
  val(
    "fetch('/api/desk').then(r=>r.json()).then(({generation,releaseVersion,role,reminders,desk,assembly})=>({generation,releaseVersion,role,reminders,desk,assembly}))",
  );
async function fill(text) {
  await val(
    "(()=>{const f=document.querySelector('input[name=status]'); f.focus(); f.select()})()",
  );
  await c('Input.insertText', { text });
}
async function save() {
  await val(
    "[...document.querySelectorAll('button')].find(b=>b.innerText.trim()==='Save').click()",
  );
}
async function watch() {
  await val(
    "(()=>{window.cf03ActionResults=[]; const orig=window.fetch.bind(window); window.fetch=async(...a)=>{const r=await orig(...a); if(a[0]==='/api/actions')window.cf03ActionResults.push({http:r.status,request:a[1]?.body, ...(await r.clone().json())}); return r;};})()",
  );
}
await watch();
const before = await snapshot();
assert.equal(before.role, 'editor');
await fill(status);
await save();
await until('window.cf03ActionResults.length===1');
const saved = await val('window.cf03ActionResults[0]');
assert.equal(saved.ok, true, JSON.stringify(saved));
assert.equal(saved.receipt.generation, before.generation);
assert.equal(saved.receipt.releaseVersion, before.releaseVersion);
assert.equal(saved.receipt.effect, 'acknowledged');
await until(
  "fetch('/api/desk').then(r=>r.json()).then(x=>x.desk.status===" + JSON.stringify(status) + ')',
);
await val(
  "[...document.querySelectorAll('a')].find(a=>new URL(a.href).pathname==='/reminders').click()",
);
await until(
  "window.location.pathname==='/reminders' && document.querySelector('[data-role=editor]') && document.body.innerText.includes('Follow-ups')",
);
await val(
  "[...document.querySelectorAll('a')].find(a=>new URL(a.href).pathname==='/desk').click()",
);
await until(
  "window.location.pathname==='/desk/current' && document.querySelector('input[name=status]')?.value===" +
    JSON.stringify(status),
);
await c('Page.reload');
await until(
  "document.querySelector('#current-role')?.textContent==='editor' && document.querySelector('input[name=status]')?.value===" +
    JSON.stringify(status),
);
await until("document.querySelector('[data-role=viewer]')");
await val("document.querySelector('[data-role=viewer]').click()");
await until("document.querySelector('#current-role')?.textContent==='viewer'");
await watch();
await fill('Unauthorized browser edit');
await save();
await until('window.cf03ActionResults.length===1');
const denied = await val('window.cf03ActionResults[0]');
assert.equal(denied.http, 403);
assert.equal(denied.code, 'NATIVE_DENIED');
const after = await snapshot();
assert.equal(after.desk.status, status);
assert.equal(after.generation, before.generation);
console.log(
  JSON.stringify(
    {
      browser: 'PASS',
      ordinaryRoutes: ['/desk/current', '/reminders'],
      save: saved.receipt,
      viewerDenied: denied.code,
      afterReload: after.desk.status,
      assemblyVersion: before.assembly?.assemblyVersion,
    },
    null,
    2,
  ),
);
w.close();
