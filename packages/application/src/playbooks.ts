import { APPLICATION_DEFINITION_SCHEMA_V2, RESOURCE_DEFINITION_SCHEMA } from '@victframework/sdk';
import type { ApplicationDefinition, ResourceDefinition, Surface } from '@victframework/sdk';
import {
  compileApplication,
  stableJson,
  type ApplicationIssueCode,
  type ApplicationPlan,
} from './compile.js';
import { sha256 } from './sha256.js';

export const APPLICATION_PLAYBOOK_REQUEST = 'vict.application.playbook-request@1';
export const APPLICATION_PLAYBOOK_CATALOG = Object.freeze({
  schema: 'vict.application.playbook-catalog@1',
  playbooks: Object.freeze([
    Object.freeze({
      id: 'routed-workspace',
      version: '1',
      title: 'Routed workspace',
      requestSchema: APPLICATION_PLAYBOOK_REQUEST,
      parameters: 'appId, revision, name, pages[]',
      page: 'id, path, title, regions[]',
      region: 'name, blocks[]',
      blocks: Object.freeze(['text: kind, id, content', 'register: kind, id, titleLabel, caption']),
      authority: 'declaration-only',
    }),
  ]),
});

export type PlaybookResult =
  | {
      readonly ok: true;
      readonly application: ApplicationDefinition;
      readonly resources: readonly ResourceDefinition[];
      readonly plan: ApplicationPlan;
      readonly declarationJson: string;
      readonly provenance: {
        readonly playbookId: 'routed-workspace';
        readonly playbookVersion: '1';
        readonly requestDigest: string;
        readonly declarationDigest: string;
      };
    }
  | {
      readonly ok: false;
      readonly code: 'INVALID_REQUEST' | 'UNSUPPORTED_PLAYBOOK' | 'COMPILATION_FAILED';
      readonly issues?: readonly ApplicationIssueCode[];
    };

type Plain = Record<string, unknown>;
const INVALID = Object.freeze({ ok: false, code: 'INVALID_REQUEST' } as const);
const IDENTIFIER = /^[a-z][a-z0-9-]{0,31}$/;
const ROUTE = /^(?:\/|\/[a-z][a-z0-9-]{0,31}(?:\/[a-z][a-z0-9-]{0,31}){0,2})$/;

function record(value: unknown): Plain | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  const copy: Plain = Object.create(null) as Plain;
  for (const key of Reflect.ownKeys(value)) {
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== 'string' || field?.enumerable !== true || !('value' in field)) {
      return undefined;
    }
    copy[key] = field.value;
  }
  return copy;
}

function only(source: Plain, keys: readonly string[]): boolean {
  return (
    Object.keys(source).length === keys.length && keys.every((key) => Object.hasOwn(source, key))
  );
}

function sequence(value: unknown, max: number): unknown[] | undefined {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) return undefined;
  const size: unknown = Object.getOwnPropertyDescriptor(value, 'length')?.value;
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || size > max) {
    return undefined;
  }
  if (Reflect.ownKeys(value).length !== size + 1) return undefined;
  const copied: unknown[] = [];
  for (let i = 0; i < size; i += 1) {
    const field = Object.getOwnPropertyDescriptor(value, String(i));
    if (field?.enumerable !== true || !('value' in field)) return undefined;
    copied.push(field.value);
  }
  return copied;
}

function plainText(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= limit &&
    !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(value)
  );
}

function matches(value: unknown, regex: RegExp): value is string {
  return typeof value === 'string' && regex.test(value) && value.trim() === value;
}

function freezeData<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value)) freezeData(item);
    Object.freeze(value);
  }
  return value;
}

/**
 * Expand a bounded, versioned JSON request into ordinary VICT declarations.
 * No browser, renderer, installation, executable input or writer participates.
 * Positions are the explicitly ordered pages, regions and blocks supplied by the builder.
 */
export function compileApplicationPlaybook(input: unknown): PlaybookResult {
  try {
    return expand(input);
  } catch {
    return INVALID;
  }
}

function expand(input: unknown): PlaybookResult {
  const request = record(input);
  if (
    request === undefined ||
    !only(request, ['schema', 'playbookId', 'playbookVersion', 'parameters']) ||
    request.schema !== APPLICATION_PLAYBOOK_REQUEST ||
    typeof request.playbookId !== 'string' ||
    typeof request.playbookVersion !== 'string'
  ) {
    return INVALID;
  }
  if (request.playbookId !== 'routed-workspace' || request.playbookVersion !== '1') {
    return { ok: false, code: 'UNSUPPORTED_PLAYBOOK' };
  }
  const params = record(request.parameters);
  if (params === undefined || !only(params, ['appId', 'revision', 'name', 'pages'])) return INVALID;
  const { appId, revision, name } = params;
  if (
    !matches(appId, /^app\.[a-z][a-z0-9-]{0,31}$/) ||
    !matches(revision, /^[1-9][0-9]{0,8}$/) ||
    !plainText(name, 80)
  )
    return INVALID;
  const pages = sequence(params.pages, 8);
  if (pages === undefined) return INVALID;

  const routes: ApplicationDefinition['routes'][number][] = [];
  const screens: ApplicationDefinition['screens'][number][] = [];
  const views: NonNullable<ApplicationDefinition['views']>[number][] = [];
  const actions: ApplicationDefinition['actions'][number][] = [];
  const resources: ResourceDefinition[] = [];
  // Never serialize or hash the caller's objects: only the normalized data.
  const normalizedPages: unknown[] = [];
  for (const value of pages) {
    const page = record(value);
    if (page === undefined || !only(page, ['id', 'path', 'title', 'regions'])) return INVALID;
    const { id, path, title } = page;
    if (!matches(id, IDENTIFIER) || !matches(path, ROUTE) || !plainText(title, 80)) return INVALID;
    const regions = sequence(page.regions, 6);
    if (regions === undefined) return INVALID;

    const screenId = 's.' + id;
    const layout: { name: string; surfaces: Surface[] }[] = [];
    const normalizedRegions: unknown[] = [];
    routes.push({ id, path, screenId, nav: { label: title, order: routes.length + 1 } });
    screens.push({ id: screenId, title, layout });
    normalizedPages.push({ id, path, title, regions: normalizedRegions });
    for (const rawRegion of regions) {
      const region = record(rawRegion);
      if (
        region === undefined ||
        !only(region, ['name', 'blocks']) ||
        !matches(region.name, IDENTIFIER)
      )
        return INVALID;
      const blocks = sequence(region.blocks, 12);
      if (blocks === undefined) return INVALID;
      const surfaces: Surface[] = [];
      const normalizedBlocks: unknown[] = [];
      layout.push({ name: region.name, surfaces });
      normalizedRegions.push({ name: region.name, blocks: normalizedBlocks });
      for (const rawBlock of blocks) {
        const block = record(rawBlock);
        if (block === undefined || !matches(block.id, IDENTIFIER)) return INVALID;
        const blockId = block.id;
        const key = id + '.' + blockId;
        if (
          block.kind === 'text' &&
          only(block, ['kind', 'id', 'content']) &&
          plainText(block.content, 2000)
        ) {
          surfaces.push({ role: 'text', id: 'p.' + key, content: block.content });
          normalizedBlocks.push({ kind: 'text', id: blockId, content: block.content });
        } else if (
          block.kind === 'register' &&
          only(block, ['kind', 'id', 'titleLabel', 'caption']) &&
          plainText(block.titleLabel, 80) &&
          plainText(block.caption, 200)
        ) {
          // SQL-safe subset of the portable resource identifier vocabulary.
          // Escape each hyphen as _h (underscores are not legal in input atoms).
          // No escaped atom can contain __, so the separator is unambiguous.
          const resourceId = 'r_' + id.replaceAll('-', '_h') + '__' + blockId.replaceAll('-', '_h');
          const viewId = 'v.' + key;
          const actionId = 'q.' + key;
          resources.push({
            schema: RESOURCE_DEFINITION_SCHEMA,
            id: resourceId,
            revision: '1',
            identity: { key: 'id' },
            fields: [
              { name: 'id', type: 'string', required: true },
              { name: 'title', type: 'string', required: true, label: block.titleLabel },
            ],
            queries: { list: { sort: ['title'], pagination: true } },
            authorization: { effect: 'read' },
          });
          views.push({ viewId, resourceId, resourceRevision: '1', fields: ['title'] });
          actions.push({
            kind: 'query',
            id: actionId,
            revision: '1',
            resourceId,
            resourceRevision: '1',
          });
          surfaces.push(
            { role: 'text', id: 'help.' + key, content: block.caption },
            { role: 'table', id: 'p.' + key, viewId, queryActionId: actionId },
          );
          normalizedBlocks.push({
            kind: 'register',
            id: blockId,
            titleLabel: block.titleLabel,
            caption: block.caption,
          });
        } else return INVALID;
      }
    }
  }
  const application: ApplicationDefinition = {
    schema: APPLICATION_DEFINITION_SCHEMA_V2,
    id: appId,
    revision,
    name,
    routes,
    screens,
    views,
    actions,
    resources: resources.map(({ id: resourceId, revision: version }) => ({
      resourceId,
      revision: version,
    })),
    compatibility: { applicationSchema: APPLICATION_DEFINITION_SCHEMA_V2 },
  };
  const result = compileApplication({ application, resources });
  if (!result.ok) {
    return {
      ok: false,
      code: 'COMPILATION_FAILED',
      issues: [...new Set(result.issues.map(({ code }) => code))].sort(),
    };
  }
  const declarationJson = stableJson({ application, resources });
  const provenance = freezeData({
    playbookId: 'routed-workspace' as const,
    playbookVersion: '1' as const,
    requestDigest: sha256(
      stableJson({
        schema: APPLICATION_PLAYBOOK_REQUEST,
        playbookId: 'routed-workspace',
        playbookVersion: '1',
        parameters: { appId, revision, name, pages: normalizedPages },
      }),
    ),
    declarationDigest: sha256(declarationJson),
  });
  return Object.freeze({
    ok: true,
    application: freezeData(application),
    resources: freezeData(resources),
    plan: result.plan,
    declarationJson,
    provenance,
  });
}
