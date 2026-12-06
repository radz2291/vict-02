import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig, type Plugin } from 'vite';
import type { NativeActionRequest } from '@victframework/application';
import type { LocalRole, startRelayHost } from './host.js';

const here = fileURLToPath(new URL('./', import.meta.url));
const toJson = (res: ServerResponse, status: number, value: unknown) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
};
async function body(req: IncomingMessage) {
  if (req.headers['content-type'] !== 'application/json') throw Error('RELAY_INVALID_BODY');
  let raw = '';
  for await (const chunk of req) {
    raw += String(chunk);
    if (raw.length > 2048) throw Error('RELAY_INVALID_BODY');
  }
  return JSON.parse(raw) as NativeActionRequest;
}

function relay(): Plugin {
  return {
    name: 'cf03-relay-local-transport',
    configureServer(server) {
      let fixture: Promise<Awaited<ReturnType<typeof startRelayHost>>> | undefined;
      const sessions = new Map<string, LocalRole>();
      function localRole(req: IncomingMessage) {
        const match = /(?:^|;\s*)cf03_relay=([a-f0-9]{48})(?:;|$)/.exec(req.headers.cookie ?? '');
        return match ? sessions.get(match[1]!) : undefined;
      }
      function getFixture() {
        return (fixture ??= (async () => {
          const dir = process.env.CF03_RELAY_DATA_DIR
            ? resolve(process.env.CF03_RELAY_DATA_DIR)
            : await mkdtemp(join(tmpdir(), 'cf03-relay-desk-'));
          await mkdir(dir, { recursive: true });
          const { createVictRenderer } = await server.ssrLoadModule('@victframework/ui-svelte');
          const { startRelayHost } = await server.ssrLoadModule('/host.ts');
          return startRelayHost(dir, createVictRenderer());
        })());
      }
      server.httpServer?.once('close', () => {
        void fixture?.then((value) => value.proof.close()).catch(() => undefined);
      });
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        if (url.pathname === '/' && req.method === 'GET') {
          res.writeHead(302, { Location: '/desk/dispatch' }).end();
          return;
        }
        if (!url.pathname.startsWith('/api/')) {
          next();
          return;
        }
        void (async () => {
          const role = localRole(req);
          if (req.method === 'POST' && url.pathname === '/api/fixture/session') {
            const selected = url.searchParams.get('role');
            if (selected !== 'editor' && selected !== 'viewer') {
              toJson(res, 400, { error: 'Choose a known synthetic fixture role.' });
              return;
            }
            // This is a localhost demonstration, not authentication for an app.
            // The browser chooses a fixture account; dispatch only reads the
            // resulting opaque server-side session, never caller-supplied grants.
            const token = randomBytes(24).toString('hex');
            if (sessions.size >= 128) sessions.delete(sessions.keys().next().value!);
            sessions.set(token, selected);
            res.setHeader('Set-Cookie', `cf03_relay=${token}; HttpOnly; SameSite=Strict; Path=/`);
            toJson(res, 200, { role: selected });
            return;
          }

          const app = await getFixture();
          if (req.method === 'GET' && url.pathname === '/api/desk') {
            const mounted = app.host.current();
            if (!mounted) {
              toJson(res, 503, { error: 'No selected application.' });
              return;
            }
            const view = await app.proof.view();
            // Fixture uses an in-process slot; the bootstrap result must not
            // combine old plan metadata with rows read after a later mutation.
            if (app.host.current()?.generation !== mounted.generation) {
              toJson(res, 409, { error: 'Selection changed. Reload.' });
              return;
            }
            toJson(res, 200, {
              plan: mounted.plan,
              generation: mounted.generation,
              releaseVersion: mounted.releaseVersion,
              role: role ?? null,
              ...view,
            });
            return;
          }
          if (req.method === 'POST' && url.pathname === '/api/actions') {
            let request: NativeActionRequest;
            try {
              request = await body(req);
            } catch {
              toJson(res, 400, { ok: false, code: 'INVALID_BODY' });
              return;
            }
            // No action switch, target table, permission claim or dispatcher here.
            const result = await app.host.dispatch(request, role);
            toJson(res, result.ok ? 200 : result.code === 'NATIVE_DENIED' ? 403 : 409, result);
            return;
          }
          if (req.method === 'GET' && url.pathname === '/api/structure') {
            const result = await app.host.inspect();
            toJson(res, result.ok ? 200 : 409, result);
            return;
          }
          const receipt = /^\/api\/receipts\/([A-Za-z0-9_:@.-]{1,192})$/.exec(url.pathname);
          if (req.method === 'GET' && receipt) {
            const result = await app.receipt(role, receipt[1]!);
            toJson(res, 'denied' in result ? 403 : 'missing' in result ? 404 : 200, result);
            return;
          }
          toJson(res, 404, { error: 'Not found.' });
        })().catch((error) => {
          server.config.logger.error(String(error));
          if (!res.headersSent)
            toJson(res, 500, { error: 'The local fixture did not start or respond safely.' });
          else res.end();
        });
      });
    },
  };
}

export default defineConfig({
  root: here,
  plugins: [svelte(), relay()],
  server: { host: '127.0.0.1', port: 5272, strictPort: true },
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
