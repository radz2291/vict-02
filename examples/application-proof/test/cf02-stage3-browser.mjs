import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const timeout = 20_000;
const button = 'button[data-surface="sa.summarize"]';

async function eventually(fn, reason) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const value = await fn();
    if (value !== undefined && value !== false && value !== null) return value;
    await pause(75);
  }
  assert.fail(reason);
}

class BrowserProtocol {
  constructor(socket) {
    this.socket = socket;
    this.pending = new Map();
    this.events = [];
    this.id = 0;
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data);
      if (!message.id) {
        if (this.events.length >= 2000) this.events.shift();
        this.events.push(message);
        return;
      }
      const call = this.pending.get(message.id);
      if (!call) return;
      this.pending.delete(message.id);
      clearTimeout(call.timer);
      if (message.error) call.reject(new Error(message.error.message));
      else call.resolve(message.result);
    });
    socket.addEventListener('close', () => {
      for (const call of this.pending.values()) {
        clearTimeout(call.timer);
        call.reject(new Error('Proof browser stopped.'));
      }
      this.pending.clear();
    });
  }

  async send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Proof browser timed out: ' + method));
      }, timeout);
      this.pending.set(id, { timer, resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async visible(expression) {
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true });
    if (result.exceptionDetails) throw new Error('Could not inspect the proof page.');
    return result.result.value;
  }

  async click(selector) {
    const point = await this.visible('(() => { const node = document.querySelector(' +
      JSON.stringify(selector) +
      '); if (!node) return null; node.scrollIntoView({block:"center"}); ' +
      'const r = node.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()');
    assert.ok(point, 'Expected button or input was not present: ' + selector);
    await this.send('Input.dispatchMouseEvent', { type:'mousePressed', ...point, button:'left', clickCount:1 });
    await this.send('Input.dispatchMouseEvent', { type:'mouseReleased', ...point, button:'left', clickCount:1 });
  }
}

export async function startSummarizeBrowser(executable) {
  assert.ok(executable, 'Set CF02_BROWSER_EXECUTABLE to an installed Chromium test executable.');
  const base = await realpath(tmpdir());
  const scratch = await mkdtemp(join(base, 'vict-cf02-browser-'));
  const child = spawn(executable, [
    '--headless', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    '--user-data-dir=' + scratch, '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-component-update', '--disable-sync',
    '--disable-extensions', '--no-proxy-server', '--window-size=1050,760', 'about:blank',
  ], { windowsHide:true, stdio:['ignore','ignore','pipe'] });
  let socket;
  async function close() {
    if (socket?.readyState === 1) {
      // Closing the browser, rather than killing the parent process, lets its
      // children release the temporary test profile before it is removed.
      socket.send(JSON.stringify({id:999_999, method:'Browser.close'}));
    }
    if (child.exitCode === null && child.signalCode === null && child.pid) {
      await Promise.race([once(child,'exit').catch(()=>{}), pause(2000)]);
    }
    socket?.close();
    if (child.exitCode === null && child.signalCode === null && child.pid) {
      child.kill();
      await Promise.race([once(child,'exit').catch(()=>{}), pause(2000)]);
    }
    const target = await realpath(scratch);
    assert.equal(dirname(target).toLowerCase(), base.toLowerCase());
    assert.match(basename(target), /^vict-cf02-browser-[a-z0-9]{6}$/i);
    await rm(target, { recursive:true, force:true, maxRetries:8, retryDelay:150 });
  }

  try {
    const address = await new Promise((resolve, reject) => {
      let stderr = '';
      const timer = setTimeout(() => reject(new Error('Test browser did not expose its loopback port.')), timeout);
      child.once('error', (error) => { clearTimeout(timer); reject(error); });
      child.once('exit', () => { clearTimeout(timer); reject(new Error('Test browser exited before startup.')); });
      child.stderr.on('data', (chunk) => {
        stderr = (stderr + chunk.toString()).slice(-4000);
        const match = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
        if (match) {
          clearTimeout(timer);
          resolve('http://127.0.0.1:' + match[1]);
        }
      });
    });
    const pages = await (await fetch(address + '/json/list', {signal:AbortSignal.timeout(timeout)})).json();
    const target = pages.find((page) => page.type === 'page');
    assert.ok(target, 'No proof browser tab.');
    const endpoint = new URL(target.webSocketDebuggerUrl);
    assert.equal(endpoint.hostname, '127.0.0.1');
    socket = new WebSocket(endpoint);
    await once(socket, 'open', {signal:AbortSignal.timeout(timeout)});
    const browser = new BrowserProtocol(socket);
    await browser.send('Page.enable');
    await browser.send('Network.enable');

    return {
      close,
      async navigate(url) {
        const address = new URL(url);
        assert.equal(address.protocol, 'http:');
        assert.equal(address.hostname, '127.0.0.1');
        const previous = await browser.visible('performance.timeOrigin');
        const nav = await browser.send('Page.navigate', {url:address.href});
        assert.equal(nav.errorText, undefined);
        await eventually(() => browser.visible('performance.timeOrigin !== ' + JSON.stringify(previous) +
          ' && location.href === ' + JSON.stringify(address.href) + ' && document.readyState === "complete"'),
          'Proof page did not become ready.');
      },
      readDom: (expression) => browser.visible(expression),
      click: (selector) => browser.click(selector),
      async screenshot(file) {
        const {data} = await browser.send('Page.captureScreenshot', {format:'png'});
        await writeFile(file, Buffer.from(data,'base64'));
      },
      async summarize({url, input, expected, screenshot}) {
        const address = new URL(url);
        assert.equal(address.protocol, 'http:');
        assert.equal(address.hostname, '127.0.0.1');
        assert.equal(address.pathname, '/');
        assert.equal(address.search, '');
        assert.equal(address.hash, '');
        const priorEpoch = await browser.visible('performance.timeOrigin');
        browser.events.length = 0;
        const navigation = await browser.send('Page.navigate', {url:address.href});
        assert.equal(navigation.errorText, undefined);
        await eventually(async () => {
          if (!browser.events.some(e=>e.method==='Page.loadEventFired')) return false;
          return browser.visible(
            'performance.timeOrigin !== ' + JSON.stringify(priorEpoch) +
            ' && location.href === ' + JSON.stringify(address.href) +
            ' && document.readyState === "complete" && !!document.querySelector(' +
            JSON.stringify('[data-vict-interactive="ready"] ' + button) + ')',
          );
        }, 'Normal Summarize page did not become interactive.');
        const ui = await browser.visible('(() => { const el = document.querySelector(' +
          JSON.stringify(button) + '); return {label:el.textContent.trim(), actionKind:el.dataset.actionKind,' +
          'inputs:[...document.querySelectorAll("form input")].map(x=>x.name)}; })()');
        assert.equal(ui.label, 'Summarize (VICT capability)');
        assert.equal(ui.actionKind, 'capability');
        assert.deepEqual(ui.inputs, ['id','title']);
        for (const field of ui.inputs) {
          await browser.click('form input[name="' + field + '"]');
          await browser.send('Input.insertText', {text:input[field]});
        }
        await browser.click(button); // Native input event, never calls dispatch/POST in the harness.
        const request = await eventually(() => browser.events.find((entry) =>
          entry.method === 'Network.requestWillBeSent' &&
          entry.params.request.method === 'POST' &&
          entry.params.request.url === new URL('/api/act',address).href),
          'Click did not issue the normal action request.');
        const requestId = request.params.requestId;
        const posted = request.params.request.postData ??
          (await browser.send('Network.getRequestPostData', {requestId})).postData;
        assert.deepEqual(JSON.parse(posted), {actionId:'act.summarize',input});
        const response = await eventually(() => browser.events.find((entry) =>
          entry.method === 'Network.responseReceived' && entry.params.requestId === requestId),
          'Action response was not observed.');
        assert.equal(response.params.response.status, 200);
        const output = await eventually(() => browser.visible('document.querySelector(' +
          JSON.stringify('[data-testid="result-state"][data-last-action="act.summarize"] [data-result-field="summary"]') +
          ')?.textContent.trim()'), 'Normal UI did not show the Summarize result.');
        assert.equal(output, expected);
        const calls = browser.events.filter(entry => entry.method === 'Network.requestWillBeSent' &&
          entry.params.request.method === 'POST' && entry.params.request.url === new URL('/api/act',address).href);
        assert.equal(calls.length, 1);
        if (screenshot) {
          const {data} = await browser.send('Page.captureScreenshot', {format:'png'});
          await writeFile(screenshot, Buffer.from(data,'base64'));
        }
        return {ui,posted:JSON.parse(posted),output,headers:response.params.response.headers};
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
