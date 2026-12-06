import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const root = resolve(process.argv[2]);
const target = resolve(process.argv[3]);
const { build } = await import(pathToFileURL(resolve(root, 'node_modules/vite/dist/node/index.js')).href);
await build({
  configFile: resolve(root, 'examples/cf03-app-map/vite.config.ts'),
  build: { outDir: target, emptyOutDir: true, sourcemap: false, manifest: true },
});
