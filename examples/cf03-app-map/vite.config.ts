import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig, type Plugin } from 'vite';
import type { openFixture } from './fixture.js';

const root = resolve(fileURLToPath(new URL('./', import.meta.url)));
function map(): Plugin {
  return {
    name: 'cf03-app-map-isolated-inspection',
    configureServer(server) {
      const port = server.config.server.port ?? 5274;
      if (server.config.server.host !== '127.0.0.1' || !server.config.server.strictPort)
        throw Error('App Map fixture requires an exact local loopback origin.');
      const proofPort = process.env.CF03_MAP_PROOF_PORT;
      const proofKey = process.env.CF03_MAP_PROOF_KEY;
      const receiptKey = process.env.CF03_MAP_RECEIPT_KEY;
      if (
        [proofPort, proofKey, receiptKey].some(Boolean) &&
        (!proofPort ||
          !/^\d{4,5}$/.test(proofPort) ||
          Number(proofPort) > 65535 ||
          Number(proofPort) === port ||
          !proofKey ||
          !/^[a-f0-9]{48}$/.test(proofKey) ||
          !receiptKey ||
          !/^[a-f0-9]{48}$/.test(receiptKey) ||
          proofKey === receiptKey)
      ) {
        throw Error(
          'The optional trusted fixture needs its own loopback port and two distinct random 48-hex keys.',
        );
      }
      let instance: Promise<Awaited<ReturnType<typeof openFixture>>> | undefined;
      let directory: string | undefined;
      function get() {
        return (instance ??= (async () => {
          const { openFixture } = (await server.ssrLoadModule(
            '/fixture.ts',
          )) as typeof import('./fixture.js');
          directory = await mkdtemp(join(tmpdir(), 'vict-app-map-'));
          const shiftData = join(directory, 'data');
          await mkdir(shiftData);
          return openFixture(
            resolve(root, '../cf03-shift-desk'),
            shiftData,
            proofPort && proofKey && receiptKey
              ? { port: Number(proofPort), secret: proofKey, receiptKey }
              : undefined,
          );
        })());
      }
      server.httpServer?.once('listening', () => {
        if (proofPort) void get().catch((e) => server.config.logger.error(String(e)));
      });
      server.httpServer?.once('close', () => {
        void (async () => {
          try {
            await (await instance)?.close();
          } finally {
            if (directory) await rm(directory, { recursive: true, force: true });
          }
        })().catch(() => undefined);
      });
      server.middlewares.use((req, res, next) => {
        // Serve an exact host only, including Vite modules; never accept forwarding hints.
        if (req.socket.remoteAddress !== '127.0.0.1' || req.headers.host !== '127.0.0.1:' + port) {
          res.writeHead(403).end();
          return;
        }
        const url = new URL(req.url ?? '/', 'http://127.0.0.1:' + port);
        let path: string;
        try {
          path = decodeURIComponent(url.pathname);
        } catch {
          res.writeHead(400).end();
          return;
        }
        if (
          /(?:^|\/)(?:fixture\.ts|vite\.config\.ts|verify-browser\.[^/]+)(?:$|\/)|\.ya?ml$|(?:^|\/)cf03-shift-desk(?:\/|$)/u.test(
            path,
          )
        ) {
          res.writeHead(403).end();
          return;
        }
        if (!url.pathname.startsWith('/api/')) {
          next();
          return;
        }
        void (async () => {
          const { loopback, reply } = (await server.ssrLoadModule(
            '/fixture.ts',
          )) as typeof import('./fixture.js');
          if (!loopback(req, port)) {
            reply(res, 403, { state: 'denied' });
            return;
          }
          if (req.method !== 'GET') {
            reply(res, 405, { state: 'denied' });
            return;
          }
          if (url.pathname === '/api/map/structure' && !url.search) {
            reply(res, 200, await (await get()).structural());
            return;
          }
          if (url.pathname === '/api/map/source' || url.pathname === '/api/map/compare') {
            const q = url.searchParams;
            const subject = q.get('subject');
            const generation = q.get('generation');
            const digest = q.get('digest');
            const openingSource = url.pathname.endsWith('/source');
            if (
              !generation ||
              !/^[a-f0-9-]{36}:[0-9]+$/u.test(generation) ||
              !digest ||
              !/^sha256:[a-f0-9]{64}$/u.test(digest) ||
              [...q].length !== (openingSource ? 3 : 2) ||
              (openingSource && (!subject || subject.length > 900))
            ) {
              reply(res, 400, { state: 'unavailable' });
              return;
            }
            const app = await get();
            const result = openingSource
              ? await app.source(subject!, generation, digest)
              : await app.compare(generation, digest);
            reply(res, result.state === 'available' ? 200 : 409, result);
            return;
          }
          if (url.pathname === '/api/map/attempt') {
            const q = url.searchParams,
              attempt = q.get('attempt'),
              subject = q.get('subject');
            if (
              !attempt ||
              !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,99}$/.test(attempt) ||
              !subject ||
              subject.length > 900 ||
              [...q].length !== 2
            ) {
              reply(res, 400, { state: 'unavailable' });
              return;
            }
            const result = await (await get()).attempt(req, attempt, subject);
            reply(res, result.state === 'denied' ? 403 : 200, result);
            return;
          }
          reply(res, 404, { state: 'unavailable' });
        })().catch(() => {
          if (!res.headersSent) res.writeHead(503, { 'Cache-Control': 'no-store' }).end();
          else res.end();
        });
      });
    },
  };
}

export default defineConfig({
  root,
  plugins: [svelte(), map()],
  server: {
    host: '127.0.0.1',
    port: 5274,
    strictPort: true,
    fs: {
      allow: [resolve(root, '../..')],
      deny: [
        '.env',
        '.env.*',
        '*.yaml',
        '*.yml',
        '**/.git/**',
        '**/fixture.ts',
        '**/cf03-shift-desk/{host,agent,contracts}.ts',
      ],
    },
  },
  optimizeDeps: {
    exclude: [
      '@victframework/ui-structure-svelte',
      '@victframework/ui-flow-svelte',
      '@victframework/ui-editor',
      '@victframework/ui-svelte',
      '@victframework/application',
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
