import { defineContract } from '@victframework/sdk';
import { SHIFT_READ_DESK_INPUT, SHIFT_READ_DESK_OUTPUT } from './agent.js';

function exactObject(value: unknown, keys: readonly string[]): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype)
    return undefined;
  const record = value as Record<string, unknown>;
  return Object.keys(record).length === keys.length &&
    keys.every((key) => Object.hasOwn(record, key))
    ? record
    : undefined;
}

function schemaContract<T>(
  id: string,
  names: readonly string[],
  parse: (data: Record<string, unknown>) => T | undefined,
) {
  return defineContract<T>({
    id,
    revision: '1',
    expected: names.join(', '),
    descriptiveJsonSchema: {
      type: 'object',
      required: [...names],
      additionalProperties: false,
      properties: Object.fromEntries(names.map((name) => [name, { type: 'string' }])),
    },
    parse(input) {
      const record = exactObject(input, names);
      const checked = record === undefined ? undefined : parse(record);
      return checked === undefined
        ? {
            ok: false,
            issues: [
              {
                code: 'invalid_type',
                path: '(root)',
                message: 'Invalid Shift Desk fixture input.',
              },
            ],
          }
        : { ok: true, value: checked };
    },
  });
}
function trimmed(value: unknown, max = 70) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max
    ? value.trim()
    : undefined;
}
function token(value: unknown, max = 192) {
  return typeof value === 'string' && value.length <= max && /^[a-zA-Z0-9.:@_-]+$/.test(value)
    ? value
    : undefined;
}
function iso(value: unknown): string | undefined {
  return typeof value === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
    ? value
    : undefined;
}

export const recordId = 'current';
export const deskInput = schemaContract('shift.desk-input', ['status'], ({ status }) => {
  const text = trimmed(status);
  return text ? { status: text } : undefined;
});
export const deskRow = schemaContract('shift.desk-row', ['id', 'status'], ({ id, status }) => {
  const text = trimmed(status);
  return id === recordId && text ? { id: recordId, status: text } : undefined;
});
export const occurrenceInput = schemaContract(
  'shift.occurrence-input',
  ['occurrenceKey', 'scheduledAt', 'scheduleId', 'scheduleRevision'],
  (record) => {
    const occurrenceKey = token(record.occurrenceKey, 512),
      scheduledAt = iso(record.scheduledAt),
      scheduleId = token(record.scheduleId),
      scheduleRevision = token(record.scheduleRevision);
    return occurrenceKey && scheduledAt && scheduleId && scheduleRevision
      ? { occurrenceKey, scheduledAt, scheduleId, scheduleRevision }
      : undefined;
  },
);
export const reminderRow = schemaContract(
  'shift.reminder-row',
  ['id', 'scheduledAt', 'status'],
  (record) => {
    const id = token(record.id),
      scheduledAt = iso(record.scheduledAt),
      status = trimmed(record.status);
    return id && scheduledAt && status ? { id, scheduledAt, status } : undefined;
  },
);
export const contracts = [
  deskInput,
  deskRow,
  occurrenceInput,
  reminderRow,
  SHIFT_READ_DESK_INPUT,
  SHIFT_READ_DESK_OUTPUT,
];
export const nativeOptions = {
  contracts: contracts.map(({ id, revision }) => ({ id, revision })),
  capabilities: [
    { id: 'shift.follow-up', revision: '1' },
    { id: 'shift.read-desk', revision: '1' },
  ],
};
