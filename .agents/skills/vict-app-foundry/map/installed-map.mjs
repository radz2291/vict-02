import { parseArgs } from 'node:util';
import { launch } from './server.mjs';
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { native: { type: 'string' }, port: { type: 'string' }, viewer: { type: 'string' } },
});
if (positionals.length + (values.native ? 1 : 0) !== 1)
  throw new Error(
    'Usage: node map/installed-map.mjs <safe-installed-description.json> OR --native http://127.0.0.1:PORT/__governed/description [--port PORT] --viewer DESIGNER_DIST_WEB',
  );
const port = Number(values.port ?? 0);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid port.');
const viewer = await launch({
  source: positionals[0],
  nativeUrl: values.native,
  port,
  viewer: values.viewer,
});
console.log(viewer.url);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void viewer.close());
