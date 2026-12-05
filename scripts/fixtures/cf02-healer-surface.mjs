import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import { readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const digest = (value) => createHash('sha256').update(value).digest('hex');
const importPath = (path) => import(pathToFileURL(path).href);
const WRAPPER = `<script>
  import { ControlScope, DocumentHost } from '@victframework/ui-svelte';
  import { document, descriptors, implementations } from './src/lib/product/definition';
  let { plan, view } = $props();
</script>
<section data-cf02-synthetic-surface="quellight" class="quellight">
  <ControlScope>
    <DocumentHost {plan} extensionDescriptors={descriptors} extensionImplementations={implementations}
      localState={document.localState} {view} dispatch={async () => ({ok:false,code:'FIXTURE_UI_READ_ONLY'})}
      navigate={() => {}} ariaLabel="Quellight conversation" />
  </ControlScope>
</section>`;

/**
 * Same Quellight declaration and installed renderer as the archived source, but
 * a read-only local SSR wrapper, not Quellight's live routes, actions or storage.
 * Requires the hash- and lock-checked extraction provided by withFixtureDatabase.
 */
export async function prepareQuellightHealerSurface({ app }) {
  const root = await realpath(app);
  assert.equal(basename(root), 'app');
  const owner = dirname(root);
  assert(basename(owner).startsWith('CF02-Healer-'), 'WRONG_FIXTURE_SCRATCH_PARENT');
  assert.equal(await readFile(join(owner, 'cf02-healer-owned'), 'utf8'), 'cf02-healer-worker@1\n');
  const { createServer } = await importPath(join(root, 'node_modules/vite/dist/node/index.js'));
  const { svelte } = await importPath(
    join(root, 'node_modules/@sveltejs/vite-plugin-svelte/src/index.js'),
  );
  const rendererEntry = join(
    root,
    'node_modules/@victframework/ui-svelte/src/document/DocumentHost.svelte',
  );
  const declarationEntry = join(root, 'src/lib/product/definition.ts');
  const stamp = randomUUID();
  const wrapperName = `cf02-healer-surface-${stamp}.svelte`;
  const moduleName = `cf02-healer-surface-${stamp}.ts`;
  const wrapper = join(root, wrapperName);
  const adapter = join(root, moduleName);
  const adapterSource = `import { render } from 'svelte/server';
    import Fixture from './${wrapperName}';
    import { compile, document, view } from './src/lib/product/definition';
    export const compiled = compile();
    export const conversationDocument = document;
    export const initialView = view;
    export const renderActual = (plan, view) => render(Fixture,{props:{plan,view}});
  `;
  await writeFile(wrapper, WRAPPER, { flag: 'wx' });
  let modules;
  try {
    await writeFile(adapter, adapterSource, { flag: 'wx' });
    modules = await createServer({
      root,
      cacheDir: join(root, '.svelte-kit', 'cf02-healer-surface-' + stamp),
      configFile: false,
      plugins: [svelte({ configFile: false, prebundleSvelteLibraries: false })],
      server: { middlewareMode: true, hmr: false, ws: false, watch: null },
      appType: 'custom',
      optimizeDeps: { noDiscovery: true, include: [] },
      ssr: {
        noExternal: [
          '@victframework/ui-svelte',
          '@victframework/ui-ai-svelte',
          '@victframework/ui-patterns-svelte',
          '@victframework/ui-media-svelte',
        ],
      },
    });
    const actual = await modules.ssrLoadModule('/' + moduleName);
    assert(actual.compiled.ok, 'ACTUAL_QUELLIGHT_COMPILER_REJECTED');
    const plan = actual.compiled.plan;
    assert.equal(plan.applicationId, 'quellight');
    assert(Object.isFrozen(plan));
    assert.equal(plan.uiDiagnostics?.length ?? 0, 0, 'ACTUAL_QUELLIGHT_RENDER_DIAGNOSTICS');
    const docKey = actual.conversationDocument.id + '@' + actual.conversationDocument.revision;
    assert(plan.documentPlans?.[docKey], 'ACTUAL_QUELLIGHT_DOCUMENT_MISSING');
    // This is the port the wrapper actually consults for every SSR request. No
    // owner records, remote queries or interactive actions are present.
    const dataAdapter = Object.freeze({
      id: 'cf02.quellight.synthetic-view',
      revision: '1',
      read() {
        return { ...actual.initialView };
      },
    });
    const source = Object.freeze({
      declarationSha256: digest(await readFile(declarationEntry)),
      documentHostSha256: digest(await readFile(rendererEntry)),
      lockedDependenciesSha256: digest(await readFile(join(root, 'package-lock.json'))),
      wrapperSha256: digest(WRAPPER),
    });
    const renderer = Object.freeze({
      id: 'svelte.DocumentHost',
      revision: digest(JSON.stringify(source)),
      render(_input, boundPlan) {
        assert(boundPlan === plan, 'WRONG_MOUNTED_APPLICATION_PLAN');
        const docPlan = boundPlan.documentPlans[docKey];
        const { body, head } = actual.renderActual(docPlan, dataAdapter.read());
        assert(
          body.includes('data-cf02-synthetic-surface="quellight"'),
          'QUELLIGHT_DOM_NOT_RENDERED',
        );
        return Object.freeze({ head, body });
      },
    });
    return Object.freeze({
      surface: Object.freeze({ plan, renderer, dataAdapter }),
      source,
      async close() {
        await modules.close();
        await Promise.all([unlink(wrapper), unlink(adapter)]);
      },
    });
  } catch (error) {
    await modules?.close();
    await Promise.allSettled([unlink(wrapper), unlink(adapter)]);
    throw error;
  }
}

/** Serve the exact same privately mounted host that the installed inspector sees. */
export async function startQuellightHealerServing(currentHost) {
  const server = createHttpServer(async (request, response) => {
    response.setHeader('cache-control', 'no-store');
    if (request.method !== 'GET' || request.url !== '/') {
      response.writeHead(404).end();
      return;
    }
    const host = currentHost();
    if (!host) {
      response.writeHead(503).end();
      return;
    }
    try {
      const rendered = await host.render(undefined);
      if (currentHost() !== host) {
        response.writeHead(409).end();
        return;
      }
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
        'x-fixture-application-version': host.plan.applicationVersion,
        'x-fixture-release-version': host.release.releaseVersion,
        'x-fixture-activation-version': host.activationVersion,
      });
      response.end(
        '<!doctype html><html><head><title>Quellight, isolated CF02 proof</title>' +
          rendered.head +
          '</head><body>' +
          rendered.body +
          '</body></html>',
      );
    } catch {
      response.writeHead(503).end();
    }
  });
  await new Promise((yes, no) => {
    server.once('error', no);
    server.listen(0, '127.0.0.1', yes);
  });
  const address = server.address();
  assert(address && typeof address === 'object' && address.address === '127.0.0.1');
  return Object.freeze({
    async read() {
      const response = await fetch('http://127.0.0.1:' + address.port, {
        signal: AbortSignal.timeout(20_000),
      });
      assert.equal(response.status, 200, 'QUELLIGHT_SSR_FAILED');
      const page = await response.text();
      assert(
        page.includes('aria-label="Quellight conversation"'),
        'QUELLIGHT_DOCUMENT_HOST_DOM_ABSENT',
      );
      return Object.freeze({
        applicationVersion: response.headers.get('x-fixture-application-version'),
        releaseVersion: response.headers.get('x-fixture-release-version'),
        activationVersion: response.headers.get('x-fixture-activation-version'),
        markupSha256: digest(page),
      });
    },
    close: () => new Promise((yes, no) => server.close((error) => (error ? no(error) : yes()))),
  });
}
