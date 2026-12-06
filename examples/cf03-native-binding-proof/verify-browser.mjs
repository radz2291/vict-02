import assert from 'node:assert/strict';
const tab = await fetch('http://127.0.0.1:9272/json/list')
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
await c('Page.navigate', { url: 'http://127.0.0.1:5272/desk/dispatch' });
await until(
  "document.querySelector('[data-role=editor]') && document.querySelector('#current-role')?.innerText.includes('No role')",
);
await val("document.querySelector('[data-role=editor]').click()");
await until("document.querySelector('#current-role')?.textContent==='editor'");

const message = 'Stage 02 browser proof';
const status = 'Desk status confirmed in browser';
const snapshot = () =>
  val(
    "fetch('/api/desk').then(r=>r.json()).then(({generation,releaseVersion,role,messages,desk})=>({generation,releaseVersion,role,messages,desk}))",
  );
async function fill(selector, text) {
  await val(
    '(el=>{el.focus(); el.select()})(document.querySelector(' + JSON.stringify(selector) + '))',
  );
  await c('Input.insertText', { text });
}
async function click(label) {
  await val(
    "[...document.querySelectorAll('button')].find(b=>b.innerText.trim()===" +
      JSON.stringify(label) +
      ').click()',
  );
}
async function watch() {
  await val(
    "(()=>{window.cf03ActionResults=[]; const orig=window.fetch.bind(window); window.fetch=async(...a)=>{const r=await orig(...a); if(a[0]==='/api/actions')window.cf03ActionResults.push({http:r.status, ...(await r.clone().json())}); return r;};})()",
  );
}
await watch();
const before = await snapshot();
assert.equal(before.messages.length, 0);
assert.equal(before.role, 'editor');
await fill('input[name=message]', message);
await until("[...document.querySelectorAll('button')].some(b=>b.innerText==='Send'&&!b.disabled)");
await click('Send');
await until('window.cf03ActionResults.length===1');
const send = await val('window.cf03ActionResults[0]');
assert.equal(send.ok, true);
assert.equal(send.receipt.generation, before.generation);
assert.equal(send.receipt.releaseVersion, before.releaseVersion);
assert.equal(send.receipt.effect, 'uncertain');
await until('document.body.innerText.includes(' + JSON.stringify(message) + ')');
const receipt = await val(
  "fetch('/api/receipts/" +
    send.receipt.runId +
    "').then(async r=>({http:r.status,value:await r.json()}))",
);
assert.equal(receipt.http, 200);
await fill('input[name=status]', status);
await click('Save');
await until('window.cf03ActionResults.length===2');
const saved = await val('window.cf03ActionResults[1]');
assert.equal(saved.ok, true);
assert.equal(saved.receipt.generation, before.generation);
assert.equal(saved.receipt.releaseVersion, before.releaseVersion);
assert.equal(saved.receipt.effect, 'acknowledged');
await until(
  "fetch('/api/desk').then(r=>r.json()).then(x=>x.desk.status===" + JSON.stringify(status) + ')',
);
await c('Page.reload');
await until(
  "document.querySelector('#current-role')?.textContent==='editor' && document.querySelector('input[name=status]')?.value===" +
    JSON.stringify(status) +
    ' && document.body.innerText.includes(' +
    JSON.stringify(message) +
    ')',
);
await val("document.querySelector('[data-role=viewer]').click()");
await until("document.querySelector('#current-role')?.textContent==='viewer'");
await watch();
await fill('input[name=message]', 'Must not be written');
await until("[...document.querySelectorAll('button')].some(b=>b.innerText==='Send'&&!b.disabled)");
await click('Send');
await until('window.cf03ActionResults.length===1');
const denied = await val('window.cf03ActionResults[0]');
assert.equal(denied.http, 403);
assert.equal(denied.code, 'NATIVE_DENIED');
assert.equal(await val("fetch('/api/receipts/" + send.receipt.runId + "').then(r=>r.status)"), 403);
const after = await snapshot();
assert.equal(after.messages.length, 1);
assert.equal(after.desk.status, status);
console.log(
  JSON.stringify(
    {
      browser: 'PASS',
      workflow: send.receipt,
      direct: saved.receipt,
      editorReceiptStatus: receipt.http,
      viewerReceiptStatus: 403,
      viewerDenied: denied.code,
      afterReload: { messages: after.messages.length, status: after.desk.status },
    },
    null,
    2,
  ),
);
w.close();
