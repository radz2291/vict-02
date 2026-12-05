import { createServer } from 'node:http';
import vm, { type SourceTextModule } from 'node:vm';
import { expect, it } from 'vitest';
import {
  compareApplicationDescriptions,
  createMeasuredClosureLoader,
  createMeasuredHostSlot,
  parseApplicationDescription,
  type MeasuredClosureFile,
  type SealedClosure,
} from '@victframework/application';
import { compileProofPlan } from '../../../examples/application-proof/src/lib/application/definition.js';

type Host = { serve(): string };
const domain = 'https://vict-sealed.invalid';
const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });
// This is a trusted local test loader for approved, deliberately closed fixture
// modules. It is not a sandbox for untrusted code or a SvelteKit loader.
async function mountClosedFixture(closure: SealedClosure) {
  const context = vm.createContext(Object.create(null));
  const modules = new Map<string, SourceTextModule>();
  const mod = (name: string) => {
    const old = modules.get(name);
    if (old) return old;
    const identifier = new URL(name, domain + '/').href;
    const result = new vm.SourceTextModule(dec.decode(closure.read(name)), {
      context,
      identifier,
      importModuleDynamically: async () => {
        throw Error('DYNAMIC_IMPORT_NOT_SUPPORTED');
      },
    });
    modules.set(name, result);
    return result;
  };
  const root = mod(closure.entry);
  await root.link((specifier, referencing) => {
    if (!specifier.startsWith('./') && !specifier.startsWith('../'))
      throw Error('EXTERNAL_DEPENDENCY_NOT_SUPPORTED');
    const resolved = new URL(specifier, referencing.identifier);
    if (resolved.origin !== domain || resolved.search || resolved.hash)
      throw Error('EXTERNAL_DEPENDENCY_NOT_SUPPORTED');
    return mod(resolved.pathname.slice(1));
  });
  await root.evaluate();
  const handler = (root.namespace as { serve: (asset: string) => string }).serve;
  if (typeof handler !== 'function') throw Error('MISSING_HANDLER');
  const asset = dec.decode(closure.read('view.txt'));
  return {
    host: Object.freeze({ serve: () => handler(asset) }),
    plan: compileProofPlan(),
    renderer: Object.freeze({ id: 'fixture.renderer', revision: '1' }),
    registry: Object.freeze({ id: 'fixture.registry', revision: '1' }),
  };
}
const fixture = (greeting: string, asset = 'synthetic'): MeasuredClosureFile[] => [
  {
    kind: 'implementation',
    name: 'entry.mjs',
    bytes: enc.encode(
      "import { greet } from './support.mjs'; export const serve = (asset) => greet + ':' + asset;",
    ),
  },
  {
    kind: 'implementation',
    name: 'support.mjs',
    bytes: enc.encode('export const greet = ' + JSON.stringify(greeting) + ';'),
  },
  { kind: 'asset', name: 'view.txt', bytes: enc.encode(asset) },
];
const runtime = {
  async readSelection() {
    return { state: 'unknown' as const };
  },
  async readActivationIdentity() {
    return undefined;
  },
};
const ok = <T extends { ok: boolean }>(x: T) => {
  expect(x.ok).toBe(true);
  return x;
};

it.skipIf(!vm.SourceTextModule)(
  'serves from and inspects the same measured handle, without running the host during inspection',
  async () => {
    let mounts = 0,
      serves = 0;
    const loader = createMeasuredClosureLoader(async (closure) => {
      mounts++;
      const mounted = await mountClosedFixture(closure);
      const host: Host = Object.freeze({
        serve() {
          serves++;
          return mounted.host.serve();
        },
      });
      return { ...mounted, host };
    });
    const input = fixture('A');
    const a = await loader.load('entry.mjs', input);
    // The original byte buffer is not the mounted snapshot.
    input[1]!.bytes.fill(0);
    const b = await loader.load('entry.mjs', fixture('B'));
    const assetEdit = await loader.load('entry.mjs', fixture('A', 'other asset'));
    const slot = createMeasuredHostSlot<Host>({
      appId: compileProofPlan().applicationId,
      alias: 'local',
      graphIds: [],
      resolve: loader.resolve,
    });
    expect(await slot.inspect()).toEqual({ ok: false, code: 'SOURCE_UNAVAILABLE' });
    const first = slot.publish(a, 'deploy-a', runtime, null);
    const server = createServer((_req, res) => res.end(slot.currentHost()?.serve() ?? 'missing'));
    await new Promise<void>((resolve, reject) =>
      server.listen(0, '127.0.0.1', resolve).once('error', reject),
    );
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('listener address missing');
      const url = 'http://127.0.0.1:' + address.port;
      expect(await (await fetch(url)).text()).toBe('A:synthetic');
      const aa = ok(await slot.inspect());
      if (!aa.ok) throw Error(aa.code);
      expect(aa.artifact.snapshot.releaseVersion).toMatch(/^hb1_/u);
      expect(JSON.stringify(aa.artifact)).not.toMatch(/view\.txt|support\.mjs|A:synthetic/u);
      expect(
        aa.artifact.fragments.some(
          (f) =>
            f.sourceKind === 'host' && f.sourceRevision === aa.artifact.snapshot.releaseVersion,
        ),
      ).toBe(true);
      parseApplicationDescription(JSON.stringify(aa.artifact));
      expect(serves).toBe(1);
      expect(mounts).toBe(3);
      const forged = { ...a, host: b.host };
      expect(() => slot.publish(forged, 'deploy-b', runtime, first.generation)).toThrow(
        'INVALID_EVIDENCE',
      );
      const foreignLoader = createMeasuredClosureLoader(mountClosedFixture);
      const foreign = await foreignLoader.load('entry.mjs', fixture('B'));
      expect(() => slot.publish(foreign, 'deploy-foreign', runtime, first.generation)).toThrow(
        'INVALID_EVIDENCE',
      );
      expect(slot.currentHost()).toBe(a.host);
      const second = slot.publish(b, 'deploy-b', runtime, first.generation);
      expect(first.releaseVersion).not.toBe(second.releaseVersion);
      expect(await (await fetch(url)).text()).toBe('B:synthetic');
      const bb = ok(await slot.inspect());
      if (!bb.ok) throw Error(bb.code);
      const comparison = compareApplicationDescriptions(aa.artifact, bb.artifact);
      expect(comparison.provenanceChanged).toBe(true);
      expect(comparison.entities).toEqual({ added: [], removed: [], changed: [] });
      expect(comparison.relations).toEqual({ added: [], removed: [], changed: [] });
      expect(loader.resolve(assetEdit)?.receipt.bindingVersion).not.toBe(first.releaseVersion);
      expect(serves).toBe(2);
      expect(mounts).toBe(3);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  },
);

it.skipIf(!vm.SourceTextModule)(
  'refuses missing dependency or asset and does not mount arbitrary external imports',
  async () => {
    const loader = createMeasuredClosureLoader(mountClosedFixture);
    await expect(
      loader.load(
        'entry.mjs',
        fixture('A').filter((file) => file.name !== 'support.mjs'),
      ),
    ).rejects.toThrow('SOURCE_CONFLICT');
    await expect(
      loader.load(
        'entry.mjs',
        fixture('A').filter((file) => file.name !== 'view.txt'),
      ),
    ).rejects.toThrow('SOURCE_CONFLICT');
    await expect(
      loader.load('entry.mjs', [
        {
          kind: 'implementation',
          name: 'entry.mjs',
          bytes: enc.encode("import 'external-package'; export const serve = () => 'fixture';"),
        },
        { kind: 'asset', name: 'view.txt', bytes: enc.encode('fixture') },
      ]),
    ).rejects.toThrow('SOURCE_CONFLICT');
  },
);
