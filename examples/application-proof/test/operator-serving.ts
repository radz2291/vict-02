import { fork } from 'node:child_process';
import { existsSync } from 'node:fs';
import { get } from 'node:http';
import { setTimeout, clearTimeout } from 'node:timers';
import { join, resolve } from 'node:path';
import type { ApplicationPlan } from '@victframework/application';

/** Start the real proof SSR server, without a build, on an ephemeral loopback port. */
export async function startOperatorServing(readInstalledPlan: () => ApplicationPlan | undefined) {
  const appRoot = [process.cwd(), resolve('examples/application-proof')].find((dir) =>
    existsSync(join(dir, 'test', 'operator-serving-runner.mjs')),
  );
  if (!appRoot) throw Error('Run serving proof from the repository or proof application root.');
  const child = fork(join(appRoot, 'test', 'operator-serving-runner.mjs'), [], {
    cwd: appRoot,
    execArgv: [],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let diagnostics = '';
  for (const stream of [child.stderr, child.stdout]) {
    stream?.on('data', (chunk: Buffer) => {
      diagnostics = (diagnostics + chunk.toString()).slice(-4000);
    });
  }
  child.on('message', (message: { type?: string; id?: string }) => {
    if (message?.type !== 'read-operator-plan' || typeof message.id !== 'string' || !child.connected) return;
    let plan: Record<string, unknown> | undefined;
    try { plan = readInstalledPlan()?.toJSON(); } catch { /* absent closes the serving surface */ }
    child.send({ type: 'operator-plan', id: message.id, plan }, () => {});
  });
  const closed = new Promise<void>((resolve) => {
    child.once('exit', () => resolve());
    child.once('error', () => resolve());
  });
  async function close() {
    if (child.connected) child.disconnect();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([closed, new Promise((resolve) => {
        timer = setTimeout(() => { child.kill(); resolve(undefined); }, 5000);
      })]);
    } finally {
      clearTimeout(timer);
    }
  }
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(Error('SSR service startup timed out. ' + diagnostics));
    }, 20000);
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('exit', () => {
      clearTimeout(timer);
      reject(Error('SSR service stopped during startup. ' + diagnostics));
    });
    child.on('message', (message: { type?: string; port?: number }) => {
      if (message?.type === 'operator-serving-ready' && typeof message.port === 'number') {
        clearTimeout(timer);
        resolve(message.port);
      }
    });
  }).catch(async (error: unknown) => { await close(); throw error; });
  const url = 'http://127.0.0.1:' + port;

  return {
    close,
    async read() {
      const { body, headers, status } = await new Promise<{
        body: string;
        headers: import('node:http').IncomingHttpHeaders;
        status: number | undefined;
      }>((resolve, reject) => {
        const request = get(url, { agent: false, headers: { accept: 'text/html' } }, (response) => {
          let body = '';
          response.setEncoding('utf8');
          response.on('data', (chunk: string) => { body += chunk; });
          response.once('end', () => resolve({ body, headers: response.headers, status: response.statusCode }));
          response.once('error', reject);
        });
        request.once('error', reject);
        request.setTimeout(15000, () => request.destroy(new Error('The loopback SSR response timed out.')));
      });
      if (status !== 200) throw Error('SSR read failed: ' + status + '. ' + diagnostics);
      const main = /<section\b[^>]*\bdata-region="main"[^>]*>([\s\S]*?)<\/section>/.exec(body)?.[1];
      const applicationVersion = headers['x-fixture-application-version'];
      if (!main || typeof applicationVersion !== 'string' || !headers['content-type']?.startsWith('text/html')) {
        throw Error('The real proof SSR response omitted its mount or main-region markup: ' +
          JSON.stringify({ hasMain: Boolean(main), hasVersion: Boolean(applicationVersion) }) +
          '. ' + diagnostics);
      }
      return {
        applicationVersion,
        surfaceIds: [...main.matchAll(/data-surface="([^"]+)"/g)].map((entry) => entry[1]!),
      };
    },
  };
}
