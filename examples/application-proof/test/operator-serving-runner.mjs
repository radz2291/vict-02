import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sveltekit } from '@sveltejs/kit/vite';
import { createServer } from 'vite';

if (typeof process.send !== 'function') throw Error('An isolated test parent is required.');
const appRoot = fileURLToPath(new URL('../', import.meta.url));
const local = (path) => fileURLToPath(new URL('../../../packages/' + path, import.meta.url));
// This generated SvelteKit scaffold lives in a runner-owned cache directory.
const cacheRoot = await realpath(join(appRoot, 'node_modules'));
const outDir = await mkdtemp(join(cacheRoot, '.cf02-operator-serving-'));
let server;
let httpServer;
async function shutdown() {
  try {
    if (httpServer?.listening) {
      await new Promise((resolve) => {
        httpServer.close(resolve);
        httpServer.closeAllConnections();
      });
    }
    await server?.close();
  } finally {
    const resolved = await realpath(outDir);
    if (resolved !== outDir || !resolved.startsWith(join(cacheRoot, '.cf02-operator-serving-'))) {
      throw Error('Unexpected fixture cache location.');
    }
    await rm(resolved, { recursive: true, force: true });
  }
}
process.once('disconnect', () => void shutdown().then(() => process.exit(0), () => process.exit(1)));
try {
  server = await createServer({
    root: appRoot,
    configFile: false,
    cacheDir: join(outDir, 'vite-cache'),
    plugins: await sveltekit({
      outDir,
      files: { hooks: { server: 'test/operator-serving-hook.mjs' } },
    }),
    resolve: {
      alias: [
        { find: '@victframework/application/renderer', replacement: local('application/dist/renderer.js') },
        { find: '@victframework/application', replacement: local('application/dist/index.js') },
        { find: '@victframework/runtime', replacement: local('runtime/dist/index.js') },
        { find: '@victframework/sdk', replacement: local('sdk/dist/index.js') },
      ],
    },
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, watch: null },
  });
  httpServer = createHttpServer(server.middlewares);
  await new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(0, '127.0.0.1', resolve);
  });
  const address = httpServer.address();
  if (typeof address !== 'object' || address === null || address.address !== '127.0.0.1') {
    throw Error('The proof server did not bind to loopback.');
  }
  process.send({ type: 'operator-serving-ready', port: address.port });
} catch (error) {
  console.error(error);
  await shutdown();
  process.exit(1);
}
