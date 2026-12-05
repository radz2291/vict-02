import {
  APPLICATION_DEFINITION_SCHEMA,
  RESOURCE_DEFINITION_SCHEMA,
  defineApplication,
  defineResource,
} from '@victframework/sdk';
import { compileApplication } from '@victframework/application';

export const APP_ID = 'app.review-desk';
export const APPROVE_ACTION = 'act.approve';
export const REVIEW_BOARD = 'v.cuts';
export const INBOX = 'v.inbox';

export const cutResource = defineResource({
  schema: RESOURCE_DEFINITION_SCHEMA,
  id: 'cuts',
  revision: '1',
  identity: { key: 'cutId' },
  fields: [
    { name: 'cutId', type: 'string', required: true, label: 'Cut ID' },
    { name: 'title', type: 'string', required: true, label: 'Cut' },
    { name: 'expectedRevision', type: 'number', required: true, label: 'Revision' },
    { name: 'status', type: 'string', required: true, label: 'Status' },
  ],
  queries: { list: { sort: ['title'], pagination: true } },
  authorization: { effect: 'read' },
});

export const reminderResource = defineResource({
  schema: RESOURCE_DEFINITION_SCHEMA,
  id: 'reminders',
  revision: '1',
  identity: { key: 'id' },
  fields: [
    { name: 'id', type: 'string', required: true, label: 'Reminder ID' },
    { name: 'cutId', type: 'string', required: true, label: 'Cut ID' },
    { name: 'scheduledDay', type: 'string', required: true, label: 'Scheduled day' },
  ],
  queries: { list: { sort: ['scheduledDay'], pagination: true } },
  authorization: { effect: 'read' },
});

export interface DeskActionBinding {
  readonly id: string;
  readonly revision: string;
  readonly input: { id: string; revision: string };
}

export function defineDeskUi(entry: DeskActionBinding) {
  return defineApplication({
    schema: APPLICATION_DEFINITION_SCHEMA,
    id: APP_ID,
    revision: '1',
    name: 'Review Desk',
    routes: [
      {
        id: 'review-board',
        path: '/',
        screenId: 's.review-board',
        nav: { label: 'Review Board', order: 1 },
      },
      { id: 'inbox', path: '/inbox', screenId: 's.inbox', nav: { label: 'Inbox', order: 2 } },
    ],
    screens: [
      {
        id: 's.review-board',
        title: 'Review Board',
        layout: [
          {
            name: 'intro',
            surfaces: [
              {
                role: 'text',
                id: 'copy.intro',
                content: 'Check the current cut before approving the exact revision.',
              },
            ],
          },
          {
            name: 'current-cut',
            surfaces: [{ role: 'view', id: 'board.cuts', viewId: REVIEW_BOARD }],
          },
          {
            name: 'approve',
            surfaces: [
              { role: 'form', id: 'form.approve', formId: 'f.approve' },
              {
                role: 'action',
                id: 'button.approve',
                actionId: APPROVE_ACTION,
                label: 'Approve cut',
              },
            ],
          },
        ],
      },
      {
        id: 's.inbox',
        title: 'Internal inbox',
        layout: [
          { name: 'inbox', surfaces: [{ role: 'view', id: 'inbox.reminders', viewId: INBOX }] },
        ],
      },
    ],
    views: [
      {
        viewId: REVIEW_BOARD,
        resourceId: 'cuts',
        resourceRevision: '1',
        fields: ['title', 'expectedRevision', 'status'],
      },
      {
        viewId: INBOX,
        resourceId: 'reminders',
        resourceRevision: '1',
        fields: ['cutId', 'scheduledDay'],
      },
    ],
    forms: [
      {
        formId: 'f.approve',
        resourceId: 'cuts',
        resourceRevision: '1',
        inputContractId: entry.input.id,
        inputContractRevision: entry.input.revision,
        fields: [
          { name: 'cutId', label: 'Cut ID', required: true, widget: 'text' },
          { name: 'expectedRevision', label: 'Revision', required: true, widget: 'text' },
        ],
        submitActionId: APPROVE_ACTION,
      },
    ],
    actions: [
      {
        kind: 'capability',
        id: APPROVE_ACTION,
        revision: '1',
        capabilityId: entry.id,
        capabilityRevision: entry.revision,
        inputContractId: entry.input.id,
        inputContractRevision: entry.input.revision,
      },
    ],
    resources: [
      { resourceId: 'cuts', revision: '1' },
      { resourceId: 'reminders', revision: '1' },
    ],
    compatibility: { applicationSchema: APPLICATION_DEFINITION_SCHEMA },
  });
}

export function compileDeskPlan(entry: DeskActionBinding) {
  const result = compileApplication({
    application: defineDeskUi(entry),
    resources: [cutResource, reminderResource],
    contracts: [{ id: entry.input.id, revision: entry.input.revision }],
    capabilities: [{ id: entry.id, revision: entry.revision }],
    components: [],
  });
  if (!result.ok)
    throw Error(
      'REVIEW_DESK_DEFINITION_INVALID: ' +
        result.issues.map((issue) => issue.code + ':' + issue.path).join(', '),
    );
  return result.plan;
}
