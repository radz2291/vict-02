import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { APPLICATION_RELEASE_SCHEMA, defineContract } from '@victframework/sdk';
import { checked } from '../../scaffolder/src/composite.js';
import {
  createInMemoryApplicationData,
  createNativeApplicationHost,
  projectAppInspector,
  readAppInspectorTrace,
  type NativeApplicationMount,
  type NativeOwnerCommandRegistration,
} from '../src/index.js';

const appId = 'owner.command-proof',
  actionId = 'owner.proof.confirmed',
  resourceId = 'owner.proof.record';
const permission = 'owner.command.confirmed',
  op = 'confirm-dry-run';
const payload = defineContract({
  id: 'owner.proof.input',
  revision: '1',
  expected: 'scope tag',
  parse(value) {
    if (
      value &&
      typeof value === 'object' &&
      Object.keys(value).length === 1 &&
      'scopeTag' in value &&
      typeof value.scopeTag === 'string'
    )
      return { ok: true, value: { scopeTag: value.scopeTag } };
    return {
      ok: false,
      issues: [{ code: 'invalid_type', path: '(root)', message: 'Invalid scope tag.' }],
    };
  },
});
const output = defineContract({
  id: 'owner.proof.output',
  revision: '1',
  expected: 'exact harmless acknowledgement',
  parse(value) {
    return value &&
      typeof value === 'object' &&
      Object.keys(value).length === 1 &&
      'validated' in value &&
      value.validated === true
      ? { ok: true, value: { validated: true } }
      : {
          ok: false,
          issues: [{ code: 'invalid_type', path: '(root)', message: 'Invalid acknowledgement.' }],
        };
  },
});
const ref = ({ id, revision }: { id: string; revision: string }) => ({ id, revision });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'vict-owner-command-test-'));
  const sourceName = 'declarations/owner-command.yaml';
  mkdirSync(join(root, 'declarations'));
  writeFileSync(
    join(root, 'app.yaml'),
    [
      'format: vict-composite@1',
      'app:',
      '  id: ' + appId,
      '  name: Harmless owner authority proof',
      '  revision: "1"',
      '  composition: {}',
      'modules:',
      '  - ' + sourceName,
      '',
    ].join('\n'),
  );
  writeFileSync(
    join(root, sourceName),
    [
      'id: owner-command',
      'resources:',
      '  - schema: vict.resource@1',
      '    id: ' + resourceId,
      '    revision: "1"',
      '    identity: { key: id }',
      '    fields:',
      '      - { name: id, type: string }',
      '    mutations:',
      '      - { op: ' +
        op +
        ', effect: irreversible, inputContractId: ' +
        payload.id +
        ', outputContractId: ' +
        output.id +
        ', permissions: [' +
        permission +
        '] }',
      'actions:',
      '  - { id: ' +
        actionId +
        ', revision: "1", kind: mutation, resourceId: ' +
        resourceId +
        ', resourceRevision: "1", op: ' +
        op +
        ', inputContractId: ' +
        payload.id +
        ', inputContractRevision: "1", outputContractId: ' +
        output.id +
        ', outputContractRevision: "1" }',
      'contractRefs:',
      '  - { id: ' + payload.id + ', revision: "1" }',
      '  - { id: ' + output.id + ', revision: "1" }',
      '',
    ].join('\n'),
  );
  const { plan, sourceEvidence } = checked(root, { contracts: [ref(payload), ref(output)] });
  const renderer = {
    id: 'dry-run-renderer',
    revision: '1',
    supportedSurfaceRoles: [],
    render() {
      throw Error('not used');
    },
  };
  const mutate = vi.fn(async () => {
    throw Error('ordinary data adapter must never run');
  });
  const dataAdapter = { ...createInMemoryApplicationData([]), mutate };
  const never = vi.fn(async () => {
    throw Error('workflow not invoked');
  });
  const mount: NativeApplicationMount = {
    deploymentRef: 'owner-proof',
    plan,
    renderer,
    dataAdapter,
    releaseManifest: {
      schema: APPLICATION_RELEASE_SCHEMA,
      applicationId: appId,
      applicationRevision: '1',
      applicationVersion: plan.applicationVersion,
      renderer: ref(renderer),
      dataAdapter: ref(dataAdapter),
      victCompatibility: '^0.1.0',
      activation: { kind: 'policy', selection: 'latest' },
    },
    contracts: [payload, output],
    workflows: [],
    runtime: { readSelection: never, readActivationIdentity: never },
  };
  const calls = vi.fn();
  const executeConfirmed: NativeOwnerCommandRegistration['executeConfirmed'] = async (
    input,
    scope,
  ) => {
    if (
      scope.actorId !== 'exact-owner' ||
      scope.recordId !== 'fixture-record' ||
      scope.confirmationId !== 'confirmed-dry-run' ||
      scope.applicationId !== appId ||
      scope.actionId !== actionId ||
      scope.resourceId !== resourceId ||
      scope.operation !== op ||
      (input as { scopeTag: string }).scopeTag !== 'exact' ||
      !scope.permissions.includes(permission)
    )
      return { state: 'denied' };
    calls();
    return {
      state: 'acknowledged',
      confirmationId: scope.confirmationId,
      value: { validated: true },
    };
  };
  const registration = {
    action: { id: actionId, revision: '1' },
    resource: { id: resourceId, revision: '1' },
    operation: op,
    permission,
    input: ref(payload),
    output: ref(output),
    executeConfirmed,
  };
  const create = (enable: boolean) =>
    createNativeApplicationHost<string>({
      appId,
      alias: 'owner-proof',
      graphIds: [],
      authorize: () => ({ actor: 'ordinary', permissions: [permission] }),
      ...(enable
        ? {
            authorizeOwnerCommand: (principal: string) =>
              principal === 'owner'
                ? { actor: 'exact-owner', permissions: [permission] }
                : principal === 'owner-no-permission'
                  ? { actor: 'exact-owner', permissions: [] }
                  : undefined,
          }
        : {}),
    });
  return { root, sourceName, sourceEvidence, mount, registration, mutate, calls, create };
}

describe('native declared confirmed owner command', () => {
  it('fails closed in ordinary mounts and refuses incompatible registration', async () => {
    const f = fixture();
    try {
      await expect(f.create(false).publish(f.mount, null)).rejects.toThrow();
      await expect(
        f.create(false).publish({ ...f.mount, ownerCommands: [f.registration] }, null),
      ).rejects.toThrow();
      for (const registration of [
        { ...f.registration, permission: 'ordinary.write' },
        { ...f.registration, operation: 'ordinary' },
        { ...f.registration, resource: { ...f.registration.resource, revision: '2' } },
        { ...f.registration, action: { ...f.registration.action, revision: '2' } },
        { ...f.registration, output: { ...f.registration.output, revision: '2' } },
      ])
        await expect(
          f.create(true).publish({ ...f.mount, ownerCommands: [registration] }, null),
        ).rejects.toThrow();
      expect(f.mutate).not.toHaveBeenCalled();
      expect(f.calls).not.toHaveBeenCalled();
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  it('proves same-release YAML source, owner-only control acknowledgement and effect denial', async () => {
    const f = fixture();
    try {
      const host = f.create(true);
      const mounted = { ...f.mount, ownerCommands: [f.registration] };
      const active = await host.publish(mounted, null);
      const request = {
        generation: active.generation,
        releaseVersion: active.releaseVersion,
        actionId,
        recordId: 'fixture-record',
        confirmationId: 'confirmed-dry-run',
        input: { scopeTag: 'exact' },
      };
      await expect(
        host.dispatch(
          {
            generation: active.generation,
            actionId,
            input: request.input,
            recordId: request.recordId,
          },
          'owner',
        ),
      ).resolves.toMatchObject({ ok: false, code: 'NATIVE_UNKNOWN_ACTION' });
      for (const [changed, principal, code] of [
        [{ recordId: 'foreign' }, 'owner', 'NATIVE_OWNER_CONFIRMATION_DENIED'],
        [{ confirmationId: 'forged' }, 'owner', 'NATIVE_OWNER_CONFIRMATION_DENIED'],
        [{ input: { scopeTag: 'different' } }, 'owner', 'NATIVE_OWNER_CONFIRMATION_DENIED'],
        [{ input: { massDelete: true } }, 'owner', 'NATIVE_CONTRACT_REJECTED'],
        [{ releaseVersion: 'stale-release' }, 'owner', 'NATIVE_STALE_GENERATION'],
        [{ generation: 'stale-generation' }, 'owner', 'NATIVE_STALE_GENERATION'],
        [{}, 'ordinary', 'NATIVE_DENIED'],
        [{}, 'owner-no-permission', 'NATIVE_DENIED'],
      ] as const) {
        const denied = await host.dispatchOwnerCommand({ ...request, ...changed }, principal);
        expect(denied).toMatchObject({ ok: false, code });
        expect(denied.receipt).toBeUndefined();
      }
      const getter = vi.fn(() => {
        throw Error('must not be run');
      });
      const nestedAccessor = Object.defineProperty({}, 'scopeTag', {
        get: getter,
        enumerable: true,
      });
      await expect(
        host.dispatchOwnerCommand({ ...request, input: nestedAccessor }, 'owner'),
      ).resolves.toMatchObject({ ok: false, code: 'NATIVE_INVALID_REQUEST' });
      expect(getter).not.toHaveBeenCalled();
      expect(f.calls).not.toHaveBeenCalled();
      expect(f.mutate).not.toHaveBeenCalled();
      const result = await host.dispatchOwnerCommand(request, 'owner');
      expect(result).toMatchObject({
        ok: true,
        value: { validated: true },
        receipt: {
          generation: active.generation,
          releaseVersion: active.releaseVersion,
          actionId,
          effect: 'acknowledged',
          ownerConfirmationId: 'confirmed-dry-run',
        },
      });
      expect(f.calls).toHaveBeenCalledTimes(1);
      const installed = await host.inspect();
      if (!installed.ok) throw Error(installed.code);
      const model = projectAppInspector({
        descriptionJson: JSON.stringify(installed.artifact),
        installed: {
          freshness: 'current',
          observedGeneration: host.current()!.generation,
          generation: active.generation,
          releaseVersion: active.releaseVersion,
          appVersion: f.mount.plan.applicationVersion,
          structureDigest: installed.artifact.structureDigest,
        },
        source: {
          state: 'saved',
          evidence: f.sourceEvidence,
          readFile(file) {
            return readFileSync(join(f.root, file), 'utf8');
          },
        },
      });
      const action = model.entities.find(
        (item) => item.kind === 'action' && item.localId === actionId,
      )!;
      expect(action.source).toMatchObject({ state: 'matched', span: { file: f.sourceName } });
      const trace = readAppInspectorTrace({ state: 'allowed', model }, action.key, {
        direction: 'downstream',
        depth: 2,
      });
      expect(trace).toMatchObject({
        state: 'available',
        source: { releaseVersion: active.releaseVersion, generation: active.generation },
      });
      if (trace.state !== 'available') throw Error('trace unavailable');
      const target = trace.nodes.find(
        (item) => item.kind === 'resource' && item.localId === resourceId,
      );
      expect(
        trace.edges.some(
          (edge) =>
            edge.kind === 'writes' &&
            edge.from === action.key &&
            edge.to === target?.key &&
            edge.sources.some((source) => source.includes('native-owner-command')),
        ),
      ).toBe(true);
      expect(JSON.stringify(installed.artifact)).toContain('confirmed Control receipt');
      expect(JSON.stringify(trace)).not.toMatch(/fixture-record|confirmed-dry-run/);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });
  it('rejects a release change while owner authentication waits and never retries uncertain outcomes', async () => {
    const f = fixture();
    try {
      let allow!: () => void;
      const paused = new Promise<void>((resolve) => {
        allow = resolve;
      });
      const host = createNativeApplicationHost<string>({
        appId,
        alias: 'owner-proof',
        graphIds: [],
        authorize: () => undefined,
        async authorizeOwnerCommand(principal) {
          if (principal === 'held') await paused;
          return { actor: 'exact-owner', permissions: [permission] };
        },
      });
      const invoked = vi.fn(async () => ({ state: 'uncertain' as const }));
      const mounted = {
        ...f.mount,
        ownerCommands: [{ ...f.registration, executeConfirmed: invoked }],
      };
      const selected = await host.publish(mounted, null);
      const request = {
        generation: selected.generation,
        releaseVersion: selected.releaseVersion,
        actionId,
        recordId: 'fixture-record',
        confirmationId: 'confirmed-dry-run',
        input: { scopeTag: 'exact' },
      };
      const inFlight = host.dispatchOwnerCommand(request, 'held');
      const newer = await host.publish(mounted, selected.generation);
      allow();
      await expect(inFlight).resolves.toMatchObject({ ok: false, code: 'NATIVE_STALE_GENERATION' });
      expect(invoked).not.toHaveBeenCalled();
      await expect(
        host.dispatchOwnerCommand({ ...request, generation: newer.generation }, 'owner'),
      ).resolves.toMatchObject({
        ok: false,
        code: 'NATIVE_EFFECT_UNCERTAIN',
        receipt: { effect: 'uncertain', generation: newer.generation },
      });
      expect(invoked).toHaveBeenCalledTimes(1);
      expect(f.mutate).not.toHaveBeenCalled();
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });
});
