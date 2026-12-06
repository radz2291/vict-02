import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig, type Plugin } from 'vite';
import type { NativeActionRequest } from '@victframework/application';
import type { BrowserRole, startShiftDesk } from './host.js';

const root = resolve(fileURLToPath(new URL('./', import.meta.url)));
function json(res: ServerResponse, status: number, payload: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(payload));
}
async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (req.headers['content-type'] !== 'application/json') throw Error('SHIFT_INVALID_BODY');
  let source = '';
  for await (const chunk of req) {
    source += String(chunk);
    if (source.length > 4096) throw Error('SHIFT_INVALID_BODY');
  }
  const parsed: unknown = JSON.parse(source);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw Error('SHIFT_INVALID_BODY');
  return parsed as Record<string, unknown>;
}
function shift(): Plugin {
  return {
    name: 'cf03-shift-local-transport',
    configureServer(server) {
      let fixture: Promise<Awaited<ReturnType<typeof startShiftDesk>>> | undefined;
      let timer: ReturnType<typeof setInterval> | undefined;
      let tickBusy = false;
      const sessions = new Map<string, BrowserRole>();
      function role(req: IncomingMessage) {
        const match = /(?:^|;\s*)cf03_shift=([a-f0-9]{48})(?:;|$)/.exec(req.headers.cookie ?? '');
        return match ? sessions.get(match[1]!) : undefined;
      }
      const proofSecret = process.env.CF03_SHIFT_FIXTURE_KEY;
      if (proofSecret !== undefined && proofSecret.length < 20)
        throw Error('Shift Desk fixture key is too short.');
      const token = (req: IncomingMessage) =>
        req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
      function getFixture() {
        return (fixture ??= (async () => {
          const dataDir = process.env.CF03_SHIFT_DATA_DIR
            ? resolve(process.env.CF03_SHIFT_DATA_DIR)
            : await mkdtemp(join(tmpdir(), 'cf03-shift-'));
          await mkdir(dataDir, { recursive: true });
          const { createVictRenderer } = await server.ssrLoadModule('@victframework/ui-svelte');
          const { startShiftDesk } = await server.ssrLoadModule('/host.ts');
          const started: Awaited<ReturnType<typeof startShiftDesk>> = await startShiftDesk({
            sourceRoot: process.env.CF03_SHIFT_SOURCE_ROOT
              ? resolve(process.env.CF03_SHIFT_SOURCE_ROOT)
              : root,
            dataDir,
            renderer: createVictRenderer(),
            ...(proofSecret === undefined ? {} : { fixtureKey: proofSecret }),
          });
          // Optional actual local UTC source, independent of the browser.
          if (process.env.CF03_SHIFT_AUTOTICK === '1' && !proofSecret) {
            timer = setInterval(() => {
              if (tickBusy) return;
              tickBusy = true;
              void started
                .tickInternal()
                .catch(() => undefined)
                .finally(() => {
                  tickBusy = false;
                });
            }, 1000);
            timer.unref();
          }
          return started;
        })());
      }
      server.httpServer?.once('close', () => {
        if (timer) clearInterval(timer);
        void fixture?.then((x) => x.close()).catch(() => undefined);
      });
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        if ((url.pathname === '/' || url.pathname === '/desk') && req.method === 'GET') {
          // Point the fixture's singleton entry at the declared record route.
          // Stock FormSurface supplies that route's id on mutation dispatch.
          res.writeHead(302, { Location: '/desk/current' }).end();
          return;
        }
        if (!url.pathname.startsWith('/api/')) {
          next();
          return;
        }
        void (async () => {
          const session = role(req);
          if (url.pathname === '/api/fixture/session' && req.method === 'POST') {
            const chosen = url.searchParams.get('role');
            if (chosen !== 'editor' && chosen !== 'viewer') {
              json(res, 400, { ok: false, code: 'SHIFT_UNKNOWN_FIXTURE_ROLE' });
              return;
            }
            // Local demonstration only; this choice cannot resolve clock authority.
            const cookie = randomBytes(24).toString('hex');
            if (sessions.size >= 128) sessions.delete(sessions.keys().next().value!);
            sessions.set(cookie, chosen);
            res.setHeader('Set-Cookie', `cf03_shift=${cookie}; HttpOnly; SameSite=Strict; Path=/`);
            json(res, 200, { ok: true, role: chosen });
            return;
          }
          const app = await getFixture();
          if (url.pathname === '/api/desk' && req.method === 'GET') {
            const active = app.host.current();
            if (!active) {
              json(res, 503, { ok: false, code: 'SHIFT_NOT_SELECTED' });
              return;
            }
            const view = await app.view();
            if (app.host.current()?.generation !== active.generation) {
              json(res, 409, { ok: false, code: 'SHIFT_SELECTION_CHANGED' });
              return;
            }
            json(res, 200, {
              plan: active.plan,
              generation: active.generation,
              releaseVersion: active.releaseVersion,
              assembly: active.assembly,
              role: session ?? null,
              ...view,
            });
            return;
          }
          if (url.pathname === '/api/actions' && req.method === 'POST') {
            let parsed: Record<string, unknown>;
            try {
              parsed = await body(req);
            } catch {
              json(res, 400, { ok: false, code: 'SHIFT_INVALID_BODY' });
              return;
            }
            // The normal app dispatch is not a per-action fixture switch.
            const result = await app.host.dispatch(
              parsed as unknown as NativeActionRequest,
              session,
            );
            json(res, result.ok ? 200 : result.code === 'NATIVE_DENIED' ? 403 : 409, result);
            return;
          }
          if (url.pathname === '/api/structure' && req.method === 'GET') {
            const result = await app.host.inspect();
            json(res, result.ok ? 200 : 409, result);
            return;
          }
          if (url.pathname === '/api/internal/tick' && req.method === 'POST') {
            let parsed: Record<string, unknown>;
            try {
              parsed = await body(req);
            } catch {
              json(res, 400, { ok: false, code: 'SHIFT_INVALID_BODY' });
              return;
            }
            const result = await app.tick(
              parsed as unknown as Parameters<typeof app.tick>[0],
              token(req),
            );
            json(
              res,
              result.ok ? 200 : result.code === 'NATIVE_SCHEDULE_DENIED' ? 403 : 409,
              result,
            );
            return;
          }
          if (url.pathname === '/api/internal/proof' && req.method === 'POST') {
            if (!app.owned(token(req))) {
              json(res, 403, { ok: false, code: 'SHIFT_CONTROL_DENIED' });
              return;
            }
            let parsed: Record<string, unknown>;
            try {
              parsed = await body(req);
            } catch {
              json(res, 400, { ok: false, code: 'SHIFT_INVALID_BODY' });
              return;
            }
            const result = await app.proofControl(token(req), parsed);
            json(res, result.ok ? 200 : 409, result);
            return;
          }
          json(res, 404, { ok: false, code: 'SHIFT_ROUTE_UNKNOWN' });
        })().catch((error) => {
          server.config.logger.error(String(error));
          if (!res.headersSent) json(res, 500, { ok: false, code: 'SHIFT_LOCAL_FIXTURE_FAILED' });
          else res.end();
        });
      });
      // Mount the isolated composition even when AUTOTICK has no browser caller.
      if (process.env.CF03_SHIFT_AUTOTICK === '1' && !proofSecret) {
        server.httpServer?.once('listening', () => {
          void getFixture().catch((error) => server.config.logger.error(String(error)));
        });
      }
    },
  };
}

export default defineConfig({
  root,
  plugins: [svelte(), shift()],
  server: { host: '127.0.0.1', port: 5273, strictPort: true },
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
