import type { ApplicationDescription } from '@victframework/sdk';
import type { ApplicationPlan } from './compile.js';
import {
  DescriptionError,
  descriptionDigest,
  projectApplicationDescription,
  structuralToken,
} from './description.js';
import { sha256 } from './sha256.js';

export interface MeasuredClosureFile {
  readonly name: string;
  readonly kind: 'implementation' | 'asset';
  readonly bytes: Uint8Array;
}
export interface SealedClosure {
  readonly entry: string;
  /** The trusted adapter must resolve every dependency and asset through this view. */
  read(name: string): Uint8Array;
}
export interface ActualMountedHost<Host extends object> {
  readonly host: Host;
  readonly plan: ApplicationPlan;
  readonly renderer: { readonly id: string; readonly revision: string };
  readonly registry: { readonly id: string; readonly revision: string };
}
export interface HostBindingReceipt {
  readonly schema: 'vict.host-binding-receipt@1';
  readonly bindingVersion: string;
  readonly appId: string;
  readonly appVersion: string;
  readonly structureDigest: string;
  readonly rendererIdentity: readonly [string, string];
  readonly registryIdentity: readonly [string, string];
  readonly implementationDigest: string;
  readonly assetClosureDigest: string;
}
declare const handleAuthority: unique symbol;
export type MeasuredHostHandle<Host extends object> = {
  readonly host: Host;
  readonly [handleAuthority]: true;
};
interface ReadonlyMeasuredBinding<Host extends object> {
  readonly host: Host;
  readonly plan: ApplicationPlan;
  readonly receipt: HostBindingReceipt;
}
const issued = new WeakMap<object, ReadonlyMeasuredBinding<object>>();
const measuredReceipts = new WeakSet<object>();
const safeName = (input: string) => {
  if (
    typeof input !== 'string' ||
    !input ||
    input.length > 300 ||
    input
      .split('/')
      .some((part) => !/^[A-Za-z0-9_.-]+$/u.test(part) || part === '.' || part === '..')
  ) {
    throw new DescriptionError('UNSAFE_FIELD');
  }
  return input;
};
const hashBytes = async (bytes: Uint8Array): Promise<string> => {
  const copy = new Uint8Array(bytes);
  const hash = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
};
/**
 * Trusted bootstrap API: only pass a loader adapter that executes from the sealed
 * closure and cannot resolve anything externally. A digest-named folder or an
 * arbitrary callback is not an immutability guarantee.
 * This function does not grant an untrusted adapter that guarantee.
 */
export function createMeasuredClosureLoader<Host extends object>(
  trustedMount: (closure: SealedClosure) => Promise<ActualMountedHost<Host>>,
) {
  const own = new WeakSet<object>();
  return Object.freeze({
    async load(
      entry: string,
      input: readonly MeasuredClosureFile[],
    ): Promise<MeasuredHostHandle<Host>> {
      const name = safeName(entry);
      if (input.length < 1 || input.length > 10000) throw new DescriptionError('INVALID_EVIDENCE');
      const snapshots = new Map<string, { kind: MeasuredClosureFile['kind']; bytes: Uint8Array }>();
      let size = 0;
      for (const file of input) {
        const path = safeName(file.name);
        if (
          snapshots.has(path) ||
          (file.kind !== 'asset' && file.kind !== 'implementation') ||
          !(file.bytes instanceof Uint8Array)
        )
          throw new DescriptionError('INVALID_EVIDENCE');
        size += file.bytes.byteLength;
        if (size > 100_000_000) throw new DescriptionError('INVALID_EVIDENCE');
        snapshots.set(path, { kind: file.kind, bytes: new Uint8Array(file.bytes) });
      }
      if (snapshots.get(name)?.kind !== 'implementation')
        throw new DescriptionError('SOURCE_CONFLICT');
      const executable: string[][] = [],
        assets: string[][] = [];
      for (const path of [...snapshots.keys()].sort()) {
        const file = snapshots.get(path)!;
        (file.kind === 'implementation' ? executable : assets).push([
          path,
          await hashBytes(file.bytes),
        ]);
      }
      const closure = Object.freeze({
        entry: name,
        read(path: string) {
          const data = snapshots.get(safeName(path));
          if (!data) throw new DescriptionError('SOURCE_CONFLICT');
          return new Uint8Array(data.bytes);
        },
      });
      let mounted: ActualMountedHost<Host>;
      try {
        mounted = await trustedMount(closure);
      } catch {
        throw new DescriptionError('SOURCE_CONFLICT');
      }
      const { host, plan, renderer, registry } = mounted;
      if (!host || typeof host !== 'object' || !Object.isFrozen(plan))
        throw new DescriptionError('INVALID_EVIDENCE');
      const rendererIdentity = Object.freeze([
        structuralToken(renderer.id),
        structuralToken(renderer.revision),
      ] as const);
      const registryIdentity = Object.freeze([
        structuralToken(registry.id),
        structuralToken(registry.revision),
      ] as const);
      const compiler = projectApplicationDescription(plan);
      const implementationDigest = sha256(JSON.stringify([name, executable]));
      const assetClosureDigest = sha256(JSON.stringify(assets));
      const schema = 'vict.host-binding-receipt@1' as const;
      const bindingVersion =
        'hb1_' +
        sha256(
          JSON.stringify([
            schema,
            compiler.appId,
            compiler.snapshot.appVersion,
            compiler.structureDigest,
            rendererIdentity,
            registryIdentity,
            implementationDigest,
            assetClosureDigest,
          ]),
        );
      const receipt = Object.freeze({
        schema,
        bindingVersion,
        appId: compiler.appId,
        appVersion: compiler.snapshot.appVersion,
        structureDigest: compiler.structureDigest,
        rendererIdentity,
        registryIdentity,
        implementationDigest,
        assetClosureDigest,
      });
      const handle = Object.freeze({ host }) as MeasuredHostHandle<Host>;
      issued.set(handle, Object.freeze({ host, plan, receipt }));
      own.add(handle);
      measuredReceipts.add(receipt);
      return handle;
    },
    resolve(handle: MeasuredHostHandle<Host>): ReadonlyMeasuredBinding<Host> | undefined {
      if (!own.has(handle)) return undefined;
      return issued.get(handle) as ReadonlyMeasuredBinding<Host> | undefined;
    },
  });
}
export function readMeasuredHostBinding<Host extends object>(handle: MeasuredHostHandle<Host>) {
  return issued.get(handle) as ReadonlyMeasuredBinding<Host> | undefined;
}
export function isMeasuredHostReceipt(receipt: HostBindingReceipt): boolean {
  return measuredReceipts.has(receipt);
}
export function addHostBindingProvenance(
  projected: ApplicationDescription,
  receipt: HostBindingReceipt,
): ApplicationDescription {
  if (!isMeasuredHostReceipt(receipt)) throw new DescriptionError('INVALID_EVIDENCE');
  const fragments = Object.freeze(
    [
      ...projected.fragments,
      {
        key: 'host:' + receipt.bindingVersion,
        sourceKind: 'host' as const,
        sourceRevision: receipt.bindingVersion,
        sourceDigest: 'sha256:' + receipt.bindingVersion.slice(4),
      },
    ].sort((a, b) => (a.key === b.key ? 0 : a.key < b.key ? -1 : 1)),
  );
  const structure = { ...projected, fragments };
  return { ...structure, structureDigest: descriptionDigest(structure) };
}
