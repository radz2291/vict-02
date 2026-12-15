import { describe, expect, it, vi } from 'vitest';
import {
  APPLICATION_DEFINITION_SCHEMA_V2,
  APPLICATION_RELEASE_SCHEMA,
  defineContract,
  neutralJsonContract,
} from '@victframework/sdk';
import {
  compileApplication,
  createInMemoryApplicationData,
  createNativeApplicationHost,
  type NativeAgentActionRegistration,
  type NativeApplicationMount,
} from '../src/index.js';

const appId = 'agent.room';
const verbs = ['send', 'stop'] as const;
type RequestContext = { readonly permissions: readonly string[]; readonly session: string };
const payload = defineContract({
  id: 'agent.payload',
  revision: '1',
  expected: 'a text message or empty stop payload',
  parse(value) {
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      const fields = Object.keys(value);
      if (
        fields.length === 0 ||
        (fields.length === 1 &&
          fields[0] === 'text' &&
          'text' in value &&
          typeof value.text === 'string' &&
          value.text.trim())
      )
        return { ok: true, value };
    }
    return {
      ok: false,
      issues: [
        { code: 'invalid_type', path: '(root)', message: 'Expected message or empty object.' },
      ],
    };
  },
});
const ref = ({ id, revision }: { id: string; revision: string }) => ({ id, revision });
const refs = [payload, neutralJsonContract].map(ref);

function setup() {
  const result = compileApplication({
    application: {
      schema: APPLICATION_DEFINITION_SCHEMA_V2,
      id: appId,
      revision: '1',
      routes: [{ id: 'home', path: '/', screenId: 'room' }],
      screens: [{ id: 'room', title: 'Room', layout: [] }],
      resources: [],
      actions: verbs.map((verb) => ({
        kind: 'capability' as const,
        id: verb,
        revision: '1',
        capabilityId: appId + '.' + verb,
        capabilityRevision: '1',
        inputContractId: payload.id,
        inputContractRevision: payload.revision,
        outputContractId: neutralJsonContract.id,
        outputContractRevision: neutralJsonContract.revision,
      })),
    },
    resources: [],
    contracts: refs,
    capabilities: verbs.map((verb) => ({ id: appId + '.' + verb, revision: '1' })),
  });
  if (!result.ok) throw Error(JSON.stringify(result.issues));
  const renderer = {
    id: 'test.renderer',
    revision: '1',
    supportedSurfaceRoles: [],
    render(): never {
      throw new Error('Not involved in action binding');
    },
  };
  const dataAdapter = createInMemoryApplicationData([]);
  const workflowProbe = vi.fn((): never => {
    throw Error('Graph-free dispatch queried a workflow');
  });
  const registration = {
    actionId: 'send',
    capabilityId: appId + '.send',
    capabilityRevision: '1',
    input: ref(payload),
    output: ref(neutralJsonContract),
  };
  const start = vi.fn<
    Extract<NativeAgentActionRegistration<RequestContext>, { operation: 'send' }>['start']
  >(async (_input, _authority, request) => ({
    turnId: request.session + '-turn',
    value: { admitted: true },
  }));
  const cancel = vi.fn<
    Extract<NativeAgentActionRegistration<RequestContext>, { operation: 'stop' }>['cancel']
  >(async (_input, _authority, request) => ({
    turnId: request.session + '-turn',
    value: { cancellationRecorded: true },
  }));
  const mount = {
    deploymentRef: 'graph-free',
    plan: result.plan,
    renderer,
    dataAdapter,
    releaseManifest: {
      schema: APPLICATION_RELEASE_SCHEMA,
      applicationId: appId,
      applicationRevision: '1',
      applicationVersion: result.plan.applicationVersion,
      renderer: ref(renderer),
      dataAdapter: ref(dataAdapter),
      victCompatibility: '^0.1.0',
      activation: { kind: 'policy', selection: 'latest' },
    },
    contracts: [payload, neutralJsonContract],
    workflows: [],
    agentActions: [
      { ...registration, operation: 'send', start },
      {
        ...registration,
        actionId: 'stop',
        capabilityId: appId + '.stop',
        operation: 'stop',
        cancel,
      },
    ],
    runtime: { readSelection: workflowProbe, readActivationIdentity: workflowProbe },
  } satisfies NativeApplicationMount;
  const host = createNativeApplicationHost<RequestContext>({
    appId,
    alias: 'agent-native',
    graphIds: [],
    authorize: (request) => ({ actor: 'owner', permissions: request.permissions }),
  });
  return { host, mount, start, cancel, workflowProbe };
}

describe('graph-free native agent actions', () => {
  it('dispatches declared Send and Stop with release, verified actor, and private request scope', async () => {
    const { host, mount, start, cancel, workflowProbe } = setup();
    const { generation, releaseVersion } = await host.publish(mount, null);
    const send = { generation, actionId: 'send', input: { text: 'hello' } };
    const stop = { generation, actionId: 'stop', input: {} };
    const sendContext = { permissions: ['agent.turn.start'], session: 'room-one' };
    const stopContext = { permissions: ['agent.turn.cancel'], session: 'room-two' };
    expect(await host.dispatch(send, sendContext)).toMatchObject({
      ok: true,
      value: { admitted: true },
      receipt: {
        generation,
        releaseVersion,
        actionId: 'send',
        effect: 'acknowledged',
        agentTurnOperation: 'send',
        agentTurnId: 'room-one-turn',
      },
    });
    expect(await host.dispatch(stop, stopContext)).toMatchObject({
      ok: true,
      value: { cancellationRecorded: true },
      receipt: {
        generation,
        releaseVersion,
        actionId: 'stop',
        effect: 'acknowledged',
        agentTurnOperation: 'stop',
        agentTurnId: 'room-two-turn',
      },
    });
    expect(start).toHaveBeenCalledExactlyOnceWith(
      send.input,
      { actorId: 'owner', permissions: sendContext.permissions, releaseVersion },
      sendContext,
    );
    expect(cancel).toHaveBeenCalledExactlyOnceWith(
      stop.input,
      { actorId: 'owner', permissions: stopContext.permissions, releaseVersion },
      stopContext,
    );
    expect(workflowProbe).not.toHaveBeenCalled();
  });

  it('fails closed for stale generation, wrong grant, bad input and mount drift', async () => {
    const { host, mount, start } = setup();
    await expect(host.publish({ ...mount, agentActions: [] }, null)).rejects.toThrow(
      'SOURCE_CONFLICT',
    );
    await expect(
      host.publish(
        {
          ...mount,
          agentActions: mount.agentActions.map((action) => ({
            ...action,
            capabilityRevision: 'other',
          })),
        },
        null,
      ),
    ).rejects.toThrow('SOURCE_CONFLICT');
    const { generation } = await host.publish(mount, null);
    const ctx = { permissions: ['agent.turn.start'], session: 'room-one' };
    const valid = { generation, actionId: 'send', input: { text: 'hello' } };
    expect(await host.dispatch({ ...valid, generation: 'old' }, ctx)).toMatchObject({
      code: 'NATIVE_STALE_GENERATION',
    });
    expect(
      await host.dispatch(valid, { ...ctx, permissions: ['agent.turn.cancel'] }),
    ).toMatchObject({ code: 'NATIVE_DENIED' });
    expect(
      await host.dispatch({ ...valid, input: { text: 'hello', actorId: 'other' } }, ctx),
    ).toMatchObject({ code: 'NATIVE_CONTRACT_REJECTED' });
    expect(await host.dispatch({ ...valid, recordId: 'not-a-mutation' }, ctx)).toMatchObject({
      code: 'NATIVE_INVALID_REQUEST',
    });
    expect(start).not.toHaveBeenCalled();
  });
});
