import { compileApplication } from '@victframework/application';
import {
  APPLICATION_DEFINITION_SCHEMA_V3,
  defineContract,
  defineGraph,
  defineResource,
} from '@victframework/sdk';

export const appId = 'app.cf03-relay-desk';
export const graphId = 'relay.send-workflow';
export const sendAction = 'relay.send';
export const updateAction = 'relay.edit-desk';
export const capabilityId = 'relay.save-message';
export const recordId = 'dispatch';
export const sendPermission = 'relay.message.send';
export const editPermission = 'relay.desk.edit';
export const receiptPermission = 'relay.run.read';

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
    ? (value as Record<string, unknown>)
    : undefined;
}
function contract<T>(
  id: string,
  expected: string,
  parse: (data: Record<string, unknown>) => T | undefined,
) {
  return defineContract<T>({
    id,
    revision: '1',
    expected,
    parse(value) {
      const data = object(value);
      const result = data === undefined ? undefined : parse(data);
      return result === undefined
        ? {
            ok: false,
            issues: [{ code: 'invalid_type', path: '(root)', message: 'Invalid fixture input.' }],
          }
        : { ok: true, value: result };
    },
  });
}
const bounded = (value: unknown, max = 120) =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const keys = (data: Record<string, unknown>, expected: readonly string[]) =>
  Object.keys(data).length === expected.length && expected.every((key) => Object.hasOwn(data, key));

export const messageInput = contract(
  'relay.message.input',
  'a message with renderer metadata',
  (data) =>
    keys(data, ['text', 'author', 'participant']) &&
    bounded(data.text) &&
    data.author === 'You' &&
    data.participant === 'user'
      ? { text: (data.text as string).trim(), author: 'You' as const, participant: 'user' as const }
      : undefined,
);
export const storedMessage = contract('relay.message.row', 'a stored relay message', (data) =>
  keys(data, ['id', 'text', 'author', 'participant']) &&
  bounded(data.id, 512) &&
  bounded(data.text) &&
  data.author === 'Dispatcher' &&
  data.participant === 'user'
    ? {
        id: data.id as string,
        text: data.text as string,
        author: 'Dispatcher' as const,
        participant: 'user' as const,
      }
    : undefined,
);
export const deskInput = contract('relay.desk.input', 'one desk status', (data) =>
  keys(data, ['status']) && bounded(data.status, 70)
    ? { status: (data.status as string).trim() }
    : undefined,
);
export const deskRow = contract('relay.desk.row', 'one stored desk record', (data) =>
  keys(data, ['id', 'status']) && data.id === recordId && bounded(data.status, 70)
    ? { id: recordId, status: data.status as string }
    : undefined,
);

export const resources = [
  defineResource({
    schema: 'vict.resource@1',
    id: 'relay_messages',
    revision: '1',
    identity: { key: 'id' },
    fields: [
      { name: 'id', type: 'string', required: true },
      { name: 'text', type: 'string', required: true },
      { name: 'author', type: 'string', required: true },
      { name: 'participant', type: 'string', required: true },
    ],
    queries: { list: { sort: ['id'] } },
    mutations: [
      {
        op: 'create',
        effect: 'write',
        idempotency: 'keyed',
        inputContractId: storedMessage.id,
        outputContractId: storedMessage.id,
        permissions: [sendPermission],
      },
    ],
  }),
  defineResource({
    schema: 'vict.resource@1',
    id: 'relay_desk',
    revision: '1',
    identity: { key: 'id' },
    fields: [
      { name: 'id', type: 'string', required: true },
      { name: 'status', type: 'string', required: true },
    ],
    queries: { detail: {} },
    mutations: [
      { op: 'create', effect: 'write', inputContractId: deskRow.id, permissions: ['relay.seed'] },
      {
        op: 'update',
        effect: 'write',
        inputContractId: deskInput.id,
        outputContractId: deskRow.id,
        permissions: [editPermission],
      },
    ],
  }),
];
export const contracts = [messageInput, storedMessage, deskInput, deskRow];
export const graph = defineGraph({
  id: graphId,
  entry: 'save',
  nodes: [
    {
      id: 'save',
      capability: capabilityId,
      retry: {
        maxAttempts: 2,
        retryOn: ['VICT_RUNTIME_CAPABILITY_THREW'],
        backoff: { kind: 'fixed', delayMs: 1000 },
      },
    },
  ],
  edges: [],
});

export function planFor(revision = '1') {
  const built = compileApplication({
    application: {
      schema: APPLICATION_DEFINITION_SCHEMA_V3,
      id: appId,
      name: 'Relay Desk',
      revision,
      compatibility: { applicationSchema: APPLICATION_DEFINITION_SCHEMA_V3 },
      routes: [{ id: 'desk', path: '/desk/:id', screenId: 'relay.screen' }],
      screens: [
        {
          id: 'relay.screen',
          title: 'Dispatch workspace',
          layout: [
            {
              name: 'main',
              surfaces: [
                {
                  role: 'conversation',
                  id: 'relay.feed',
                  viewId: 'relay.message-view',
                  messageField: 'text',
                  authorField: 'author',
                  participantField: 'participant',
                  sendActionId: sendAction,
                  inputLabel: 'Message',
                  inputPlaceholder: 'Write a dispatch update',
                },
                { role: 'text', id: 'relay.edit-heading', content: 'Edit desk status' },
                { role: 'form', id: 'relay.desk-form', formId: 'relay.form' },
              ],
            },
          ],
        },
      ],
      views: [
        {
          viewId: 'relay.message-view',
          resourceId: 'relay_messages',
          resourceRevision: '1',
          fields: ['id', 'text', 'author', 'participant'],
        },
        {
          viewId: 'relay.desk-view',
          resourceId: 'relay_desk',
          resourceRevision: '1',
          fields: ['id', 'status'],
        },
      ],
      forms: [
        {
          formId: 'relay.form',
          resourceId: 'relay_desk',
          resourceRevision: '1',
          inputContractId: deskInput.id,
          inputContractRevision: '1',
          fields: [{ name: 'status', label: 'Desk status', required: true, widget: 'text' }],
          submitActionId: updateAction,
        },
      ],
      actions: [
        {
          kind: 'capability',
          id: sendAction,
          revision: '1',
          capabilityId,
          capabilityRevision: '1',
          inputContractId: messageInput.id,
          inputContractRevision: '1',
          outputContractId: storedMessage.id,
          outputContractRevision: '1',
        },
        {
          kind: 'mutation',
          id: updateAction,
          revision: '1',
          resourceId: 'relay_desk',
          resourceRevision: '1',
          op: 'update',
          inputContractId: deskInput.id,
          inputContractRevision: '1',
          outputContractId: deskRow.id,
          outputContractRevision: '1',
        },
      ],
      resources: [
        { resourceId: 'relay_messages', revision: '1' },
        { resourceId: 'relay_desk', revision: '1' },
      ],
      components: [],
    },
    resources,
    contracts: contracts.map(({ id, revision }) => ({ id, revision })),
    capabilities: [{ id: capabilityId, revision: '1' }],
  });
  if (!built.ok) throw Error('RELAY_DEFINITION_INVALID ' + JSON.stringify(built.issues));
  return built.plan;
}
