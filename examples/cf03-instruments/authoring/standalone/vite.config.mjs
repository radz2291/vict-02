import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));
const output = (res, code, value) => {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
};
async function body(req) {
  if (req.headers['content-type'] !== 'application/json') throw Error('INVALID_REQUEST');
  let bytes = 0,
    data = '';
  for await (const chunk of req) {
    bytes += Buffer.byteLength(chunk);
    if (bytes > 4096) throw Error('INVALID_REQUEST');
    data += chunk.toString();
  }
  return JSON.parse(data);
}
const adapter = {
  name: 'calibration-local-host',
  configureServer(server) {
    let started;
    const sessions = new Map();
    const active = () =>
      (started ??= server.ssrLoadModule('/host.mjs').then(({ boot }) => boot(root)));
    server.httpServer.once(
      'close',
      () => void started?.then(({ close }) => close()).catch(() => {}),
    );
    server.middlewares.use((req, res, next) => {
      const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      if (path === '/' || path === '/inspection') {
        res.writeHead(302, { Location: '/inspection/optics-bench' });
        return res.end();
      }
      if (!path.startsWith('/api/')) return next();
      void (async () => {
        const match = /(?:^|;\s*)calibration_session=([a-f0-9]{48})(?:;|$)/.exec(
          req.headers.cookie ?? '',
        );
        const role = match && sessions.get(match[1]);
        if (path === '/api/session' && req.method === 'POST') {
          const asked = await body(req).catch(() => ({}));
          if (!['tech', 'viewer'].includes(asked?.role)) return output(res, 400, { ok: false });
          const session = randomBytes(24).toString('hex');
          if (sessions.size >= 64) sessions.delete(sessions.keys().next().value);
          sessions.set(session, asked.role);
          res.setHeader(
            'Set-Cookie',
            `calibration_session=${session}; HttpOnly; SameSite=Strict; Path=/`,
          );
          return output(res, 200, { ok: true });
        }
        const app = await active();
        if (req.method === 'GET' && path === '/api/current') {
          const { plan, generation, releaseVersion } = app.host.current();
          return output(res, 200, {
            plan,
            generation,
            releaseVersion,
            role,
            row: await app.record(),
          });
        }
        if (req.method === 'GET' && path === '/api/structure') {
          const result = await app.host.inspect();
          return output(res, result.ok ? 200 : 409, result);
        }
        if (req.method === 'POST' && path === '/api/actions') {
          const request = await body(req).catch(() => undefined);
          if (!request) return output(res, 400, { ok: false, code: 'INVALID_REQUEST' });
          const result = await app.host.dispatch(request, role);
          return output(res, result.ok ? 200 : result.code === 'NATIVE_DENIED' ? 403 : 409, result);
        }
        return output(res, 404, { ok: false });
      })().catch((error) => {
        server.config.logger.error(String(error));
        output(res, 500, { ok: false, code: 'CALIBRATION_STARTER_UNAVAILABLE' });
      });
    });
  },
};
export default defineConfig({
  root,
  plugins: [svelte(), adapter],
  server: { host: '127.0.0.1', port: 5394, strictPort: true },
  optimizeDeps: {
    exclude: [
      '@victframework/ui-svelte',
      '@victframework/application',
      '@victframework/sdk',
      '@victframework/ui',
    ],
  },
  ssr: {
    noExternal: [
      '@victframework/ui-svelte',
      '@shadcn-svelte/primitives',
      'bits-ui',
      'runed',
      'svelte-toolbelt',
    ],
  },
});
