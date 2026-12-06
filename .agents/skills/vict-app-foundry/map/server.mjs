import http from 'node:http';
import path from 'node:path';
import { readFile, realpath, stat } from 'node:fs/promises';
import { projectInstalled, hash } from './projection.mjs';
import { nativeEndpoint, readNative, assessNative } from './native-source.mjs';

const MAX = 16 * 1024 * 1024;
const blank = {
  added: [],
  changed: [],
  restamped: [],
  removed: [],
  edgesAdded: [],
  edgesRemoved: [],
};
export function diffMaps(before, after) {
  if (!before || before.app.id !== after.app.id) return blank;
  const a = new Map(before.nodes.map((n) => [n.id, n])),
    b = new Map(after.nodes.map((n) => [n.id, n]));
  const ea = new Set(before.edges.map((n) => n.id)),
    eb = new Set(after.edges.map((n) => n.id));
  const keys = [...b.keys()];
  const stable = (n) =>
    JSON.stringify({
      ...n.raw,
      evidence: n.raw.evidence.map(({ fragmentKey, locator, level }) => ({
        fragmentKey,
        locator,
        level,
      })),
    });
  return {
    added: keys.filter((k) => !a.has(k)),
    changed: keys.filter((k) => a.has(k) && stable(a.get(k)) !== stable(b.get(k))),
    restamped: keys.filter(
      (k) =>
        a.has(k) &&
        stable(a.get(k)) === stable(b.get(k)) &&
        JSON.stringify(a.get(k).raw.evidence) !== JSON.stringify(b.get(k).raw.evidence),
    ),
    removed: [...a.values()].filter((n) => !b.has(n.id)).map((n) => ({ id: n.id, label: n.label })),
    edgesAdded: [...eb].filter((k) => !ea.has(k)),
    edgesRemoved: [...ea].filter((k) => !eb.has(k)),
  };
}
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
};

export async function launch({
  source,
  nativeUrl,
  port = 0,
  viewer,
  poll = nativeUrl ? 4000 : 800,
  now = Date.now,
}) {
  if (Boolean(source) === Boolean(nativeUrl))
    throw new Error('Choose one safe historical description file or native URL.');
  const endpoint = nativeUrl ? nativeEndpoint(nativeUrl) : null;
  if (!viewer) throw new Error('Pass a compatible App Map viewer build explicitly.');
  const web = await realpath(viewer),
    file = source ? path.resolve(source) : null;
  const original = await readFile(path.join(web, 'index.html'), 'utf8');
  if (!original.includes('<div id="app"></div>'))
    throw new Error('Bundled Designer HTML shell has changed.');
  const html = original
    .replace(
      '</head>',
      '<style>.proof-note{padding:6px 12px;background:#ecedf5;color:#363457;font:12px system-ui}body{display:flex;flex-direction:column}#app{flex:1;min-height:0}.app-map{height:100%!important}.sync-state{display:none!important}</style></head>',
    )
    .replace(
      '<div id="app"></div>',
      '<div class="proof-note">' +
        (endpoint
          ? 'Installed description source. Check observation freshness.'
          : 'Historical snapshot file, not a live deployment.') +
        ' Open Whole app for workflows; open What this map covers for gaps.</div><div id="app"></div>',
    );
  let state = {
    map: null,
    revision: null,
    status: 'loading',
    sourceState: endpoint ? 'unknown' : 'historical',
    error: null,
    changes: blank,
    updatedAt: null,
  };
  const clients = new Set();
  let running = false,
    close = false;
  const broadcast = () => {
    for (const res of clients) res.write('event: refresh\ndata: {}\n\n');
  };
  async function refresh() {
    if (running || close) return;
    running = true;
    try {
      let bytes;
      if (endpoint) bytes = await readNative(endpoint, MAX);
      else {
        const info = await stat(file);
        if (!info.isFile() || info.size > MAX) throw new Error('Invalid evidence file.');
        bytes = await readFile(file);
      }
      if (bytes.length > MAX) throw new Error('Evidence exceeds limit.');
      const revision = hash(bytes);
      const description = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
      const sourceState = endpoint ? assessNative(description.snapshot, now()) : 'historical';
      const status = sourceState === 'stale' ? 'stale' : 'ready';
      const error =
        endpoint && sourceState !== 'observed-current'
          ? 'The native source did not establish a fresh current installed pointer.'
          : null;
      if (
        state.status === status &&
        state.revision === revision &&
        state.sourceState === sourceState &&
        state.error === error
      )
        return;
      const map = projectInstalled(description, {
        filename: endpoint ? nativeUrl : path.basename(file),
        native: Boolean(endpoint),
        sourceState,
      });
      const changes = state.revision === revision ? state.changes : diffMaps(state.map, map);
      state = {
        map,
        revision,
        sourceState,
        status,
        error,
        changes,
        updatedAt: new Date(now()).toISOString(),
      };
      broadcast();
    } catch {
      const status = state.map ? 'stale' : 'error';
      const error =
        (endpoint
          ? 'Native description could not be reached or validated.'
          : 'Evidence file could not be read or validated.') +
        (state.map ? ' Showing the last valid graph.' : ' No graph shown.');
      if (state.status !== status || state.error !== error) {
        state = {
          ...state,
          status,
          sourceState: state.map ? 'stale' : endpoint ? 'unknown' : 'historical',
          error,
        };
        broadcast();
      }
    } finally {
      running = false;
    }
  }
  await refresh();
  const json = (res, code, data) => {
    res.writeHead(code, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(data));
  };
  const server = http.createServer(async (req, res) => {
    try {
      const p = server.address().port;
      if (!['127.0.0.1:' + p, 'localhost:' + p].includes(req.headers.host))
        return json(res, 403, { error: 'Loopback only.' });
      if (
        req.headers.origin &&
        !['http://127.0.0.1:' + p, 'http://localhost:' + p].includes(req.headers.origin)
      )
        return json(res, 403, { error: 'Cross-origin access is not enabled.' });
      if (req.method !== 'GET') return json(res, 405, { error: 'Read-only viewer.' });
      const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
      if (pathname === '/foundry-source-state.js') {
        res.writeHead(200, {
          'Content-Type': mime['.js'],
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        return res.end(sourceLabelScript);
      }
      if (pathname === '/api/health')
        return json(res, 200, { ok: true, mode: 'installed-evidence' });
      if (pathname === '/api/snapshot') return json(res, 200, { ...state, mode: 'app' });
      if (pathname === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
        res.write(': connected\n\n');
        clients.add(res);
        res.on('close', () => clients.delete(res));
        return;
      }
      const headers = {
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      };
      if (pathname === '/') {
        res.writeHead(200, { ...headers, 'Content-Type': mime['.html'] });
        return res.end(html);
      }
      if (!/^\/assets\/[A-Za-z0-9_./-]+$/.test(pathname))
        return json(res, 404, { error: 'Asset not found.' });
      const target = await realpath(path.join(web, pathname.slice(1)));
      const rel = path.relative(web, target);
      if (!rel.startsWith('assets' + path.sep))
        return json(res, 404, { error: 'Asset not found.' });
      const type = mime[path.extname(target)];
      if (!type) return json(res, 404, { error: 'Asset not found.' });
      const data = await readFile(target);
      res.writeHead(200, { ...headers, 'Content-Type': type });
      res.end(data);
    } catch {
      json(res, 404, { error: 'Unsupported viewer request.' });
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const watcher = setInterval(refresh, poll);
  const heartbeat = setInterval(() => {
    for (const res of clients) res.write(': keepalive\n\n');
  }, 15000);
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    refresh,
    close: async () => {
      close = true;
      clearInterval(watcher);
      clearInterval(heartbeat);
      for (const r of clients) r.end();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

const sourceLabelScript =
  '(' +
  (() => {
    // This serialized function runs in the viewer page, not on the Node server.
    const info = globalThis.document.getElementById('proof-note');
    const labels = {
      historical: 'Historical snapshot file, not a live deployment.',
      'observed-current': 'Observed current installed pointer. Not runtime verification.',
      stale: 'Stale installed evidence.',
      unknown: 'Current installed pointer not established.',
    };
    const update = async () => {
      try {
        const p = await fetch('/api/snapshot').then((r) => r.json());
        const date = p.map?.provenance?.snapshot?.observedAt;
        info.textContent =
          'Installed evidence · ' +
          (labels[p.sourceState] ?? labels.unknown) +
          (date ? ' Observed ' + date + '.' : '') +
          ' Open Whole app for workflows; open What this map covers for gaps.';
      } catch {
        info.textContent =
          'Installed evidence · Viewer connection interrupted. Current state unknown.';
      }
    };
    const events = new globalThis.EventSource('/api/events');
    events.addEventListener('refresh', update);
    events.onopen = update;
    events.onerror = () => {
      info.textContent =
        'Installed evidence · Viewer connection interrupted. Current state unknown.';
    };
    void update();
  }).toString() +
  ')();';
