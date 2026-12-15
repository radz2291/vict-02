import {
  APPLICATION_DESCRIPTION_SCHEMA,
  descriptionAreas,
  type ApplicationDescription,
  type DescriptionActivationFacts,
  type DescriptionArea,
  type DescriptionCoverage,
  type DescriptionEntity,
  type DescriptionFragment,
  type DescriptionIssue,
  type DescriptionKind,
  type DescriptionOutcome,
  type DescriptionRelation,
  type RelationKind,
} from '@victframework/sdk';
import type { UiRenderInstruction } from '@victframework/ui';
import type { ApplicationPlan } from './compile.js';
import type { NativeHostDescriptionEvidence } from './native-binding.js';
import { sha256 as sha256Pure } from './sha256.js';

type Evidence = DescriptionEntity['evidence'][number];
export type DescriptionSafeError =
  'SOURCE_CONFLICT' | 'INVALID_EVIDENCE' | 'UNSAFE_FIELD' | 'AMBIGUOUS_RELATION';
export class DescriptionError extends Error {
  constructor(readonly code: DescriptionSafeError) {
    super(code);
  }
}
const compare = (a: string, b: string): number => (a === b ? 0 : a < b ? -1 : 1);
const inOrder = <T extends { key: string }>(items: Iterable<T>): T[] =>
  [...items].sort((a, b) => compare(a.key, b.key));
export function structuralToken(value: string): string {
  if (
    typeof value !== 'string' ||
    value.length > 192 ||
    !/^[A-Za-z0-9_:@.-]+$/u.test(value) ||
    value === '.' ||
    value === '..'
  ) {
    throw new DescriptionError('UNSAFE_FIELD');
  }
  return value;
}
export function structuralKey(
  app: string,
  kind: DescriptionKind,
  scope: string,
  localId: string,
): string {
  return JSON.stringify([
    structuralToken(app),
    kind,
    structuralToken(scope),
    structuralToken(localId),
  ]);
}
function stable(value: unknown): string {
  if (value === undefined) throw new DescriptionError('INVALID_EVIDENCE');
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  const obj = value as Record<string, unknown>;
  return (
    '{' +
    Object.keys(obj)
      .sort(compare)
      .map((key) => JSON.stringify(key) + ':' + stable(obj[key]))
      .join(',') +
    '}'
  );
}
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
export function descriptionDigest(
  summary: Pick<
    ApplicationDescription,
    'schema' | 'appId' | 'fragments' | 'entities' | 'relations' | 'coverage' | 'issues'
  >,
): string {
  const neutralEvidence = <T extends DescriptionEntity | DescriptionRelation>(x: T) => ({
    ...x,
    evidence: x.evidence.map(({ fragmentKey, locator }) => ({ fragmentKey, locator })),
  });
  return (
    'sha256:' +
    sha256Pure(
      stable({
        schema: summary.schema,
        appId: summary.appId,
        fragments: summary.fragments,
        entities: summary.entities.map(neutralEvidence),
        relations: summary.relations.map(neutralEvidence),
        coverage: summary.coverage,
        issues: summary.issues,
      }),
    )
  );
}
const actionMeanings = {
  local: 'An action dispatched to app-owned code. Its continuation is not declared here.',
  navigation: 'An action that opens a declared route.',
  query: 'An action that reads a declared resource.',
  mutation: 'An action that calls a declared resource mutation. This is not a runtime grant.',
  capability: 'An action that invokes a declared capability.',
} as const;

class Facts {
  readonly fragments = new Map<string, DescriptionFragment>();
  readonly entities = new Map<string, DescriptionEntity>();
  readonly relations = new Map<string, DescriptionRelation>();
  readonly issues = new Map<string, DescriptionIssue>();
  readonly coverage = new Map<DescriptionArea, DescriptionCoverage>();
  constructor(readonly app: string) {}
  fragment(
    sourceKind: DescriptionFragment['sourceKind'],
    id: string,
    revision: string,
    digest?: string,
  ): string {
    const key = sourceKind + ':' + structuralToken(id);
    const sourceDigest = digest === undefined ? {} : { sourceDigest: structuralToken(digest) };
    const fact = { key, sourceKind, sourceRevision: structuralToken(revision), ...sourceDigest };
    const old = this.fragments.get(key);
    if (old && stable(old) !== stable(fact)) throw new DescriptionError('SOURCE_CONFLICT');
    this.fragments.set(key, fact);
    return key;
  }
  entity(
    kind: DescriptionKind,
    scope: string,
    id: string,
    fragmentKey: string,
    revision?: string,
    explanation = 'A declared ' + kind + ' reference.',
  ) {
    const key = structuralKey(this.app, kind, scope, id);
    const evidence: Evidence = { fragmentKey, locator: key, level: 'compiled' };
    const label = id.replace(/[._:-]+/gu, ' ');
    const fact: DescriptionEntity = {
      key,
      kind,
      localId: id,
      label,
      explanation,
      ...(revision === undefined ? {} : { revision: structuralToken(revision) }),
      evidence: [evidence],
    };
    const old = this.entities.get(key);
    if (old) {
      const { evidence: a, ...oldFact } = old;
      const { evidence: b, ...newFact } = fact;
      if (stable(oldFact) !== stable(newFact)) throw new DescriptionError('SOURCE_CONFLICT');
      this.entities.set(key, {
        ...oldFact,
        evidence: inOrder(
          new Map(
            [...a, ...b].map((value) => [value.fragmentKey, { key: value.fragmentKey, value }]),
          ).values(),
        ).map((x) => x.value),
      });
    } else this.entities.set(key, fact);
    return key;
  }
  issue(code: DescriptionIssue['code'], fragmentKey?: string, entityKey?: string) {
    const issue = {
      code,
      ...(fragmentKey ? { fragmentKey } : {}),
      ...(entityKey ? { entityKey } : {}),
    };
    this.issues.set(stable(issue), issue);
  }
  relation(
    kind: RelationKind,
    from: string,
    target: string,
    fragmentKey: string,
    order?: number,
    outcome?: DescriptionOutcome,
    discriminator?: string,
  ) {
    if (order !== undefined && (!Number.isSafeInteger(order) || order < 0))
      throw new DescriptionError('INVALID_EVIDENCE');
    let to = target;
    if (!this.entities.has(target)) {
      const [, targetKind, scope, id] = JSON.parse(target) as [
        string,
        DescriptionKind,
        string,
        string,
      ];
      to = this.entity('unresolved', scope, structuralToken(targetKind + ':' + id), fragmentKey);
      this.issue('UNRESOLVED_TARGET', fragmentKey, to);
    }
    const safeOutcome = outcome && {
      kind: outcome.kind,
      ...(outcome.key === undefined ? {} : { key: structuralToken(outcome.key) }),
    };
    const key = JSON.stringify([
      kind,
      from,
      to,
      safeOutcome?.kind ?? null,
      safeOutcome?.key ?? null,
      discriminator === undefined ? null : structuralToken(discriminator),
    ]);
    const fact: DescriptionRelation = {
      key,
      kind,
      from,
      to,
      explanation: 'Declared relation: ' + kind + '.',
      ...(order === undefined ? {} : { order }),
      ...(safeOutcome ? { outcome: safeOutcome } : {}),
      evidence: [{ fragmentKey, locator: from, level: 'compiled' }],
    };
    const old = this.relations.get(key);
    if (old && stable(old) !== stable(fact)) throw new DescriptionError('AMBIGUOUS_RELATION');
    this.relations.set(key, fact);
  }
  finish(appVersion: string): ApplicationDescription {
    const structure = {
      schema: APPLICATION_DESCRIPTION_SCHEMA,
      appId: this.app,
      fragments: inOrder(this.fragments.values()),
      entities: inOrder(this.entities.values()),
      relations: inOrder(this.relations.values()),
      coverage: descriptionAreas.map(
        (area) =>
          this.coverage.get(area) ?? {
            area,
            status: 'unavailable' as const,
            reasonCode: 'SOURCE_UNAVAILABLE' as const,
          },
      ),
      issues: [...this.issues.values()].sort((a, b) => compare(stable(a), stable(b))),
    };
    return freeze({
      ...structure,
      structureDigest: descriptionDigest(structure),
      snapshot: {
        origin: 'built',
        freshness: 'unknown',
        appVersion: structuralToken(appVersion),
        selections: [],
      },
    });
  }
}

export function projectApplicationDescription(
  plan: ApplicationPlan,
  activations: readonly DescriptionActivationFacts[] = [],
): ApplicationDescription {
  return projectNativeApplicationDescription(plan, activations);
}

/** Internal: installed native evidence must be resolved through the selected handle. */
export function projectNativeApplicationDescription(
  plan: ApplicationPlan,
  activations: readonly DescriptionActivationFacts[],
  native?: NativeHostDescriptionEvidence,
): ApplicationDescription {
  const facts = new Facts(structuralToken(plan.applicationId));
  const root = 'app';
  const nativeTargets = new Map(native?.targets.map((target) => [target.actionId, target]));
  const nativeFragment = native
    ? facts.fragment('host', 'native-binding', '1', native.digest)
    : undefined;
  const ownerCommandFragment = native?.targets.some((target) => target.kind === 'owner-command')
    ? facts.fragment('host', 'native-owner-command', '1', native.digest)
    : undefined;
  const e = (kind: DescriptionKind, id: string, scope = root) =>
    structuralKey(facts.app, kind, scope, id);
  const src = facts.fragment(
    'compiler',
    plan.applicationId,
    plan.applicationRevision,
    plan.applicationVersion,
  );
  const application = facts.entity(
    'application',
    root,
    plan.applicationId,
    src,
    plan.applicationRevision,
  );
  const boundary = facts.entity(
    'host-boundary',
    root,
    'action-host',
    src,
    undefined,
    'Application code may continue after this boundary. The framework does not attest its implementation or execution.',
  );
  const contract = (id: string, owner: string, revision?: string) => {
    const key = e('contract', id, owner);
    if (!facts.entities.has(key))
      facts.entity(
        'contract',
        owner,
        id,
        src,
        revision,
        'The contract reference is declared. Its parser and validation rules are not exposed.',
      );
    return key;
  };
  facts.coverage.set('host-boundaries', {
    area: 'host-boundaries',
    status: 'opaque',
    reasonCode: 'OPAQUE_BOUNDARY',
    boundaryKey: boundary,
  });
  facts.issue('OPAQUE_BOUNDARY', src, boundary);
  for (const { route } of plan.routes) facts.entity('route', root, route.id, src);
  for (const screen of Object.values(plan.screens)) facts.entity('screen', root, screen.id, src);
  for (const resource of Object.values(plan.resources)) {
    facts.entity('resource', root, resource.id, src, resource.revision);
    for (const field of resource.fields)
      facts.entity(
        'field',
        resource.id,
        field.name,
        src,
        undefined,
        'Declared ' +
          (field.required === true ? 'required' : 'optional') +
          ' resource field of type ' +
          structuralToken(field.type) +
          '.',
      );
  }
  for (const action of Object.values(plan.actions))
    facts.entity(
      'action',
      root,
      action.id,
      src,
      action.revision,
      nativeTargets.get(action.id)?.kind === 'owner-command'
        ? 'Irreversible owner command requiring a confirmed Control receipt.'
        : actionMeanings[action.kind],
    );
  for (const view of Object.values(plan.views)) facts.entity('view', root, view.viewId, src);
  for (const form of Object.values(plan.forms)) facts.entity('form', root, form.formId, src);
  plan.routes.forEach(({ route }, index) => {
    const key = e('route', route.id);
    facts.relation('contains', application, key, src, index);
    if (route.screenId) facts.relation('opens', key, e('screen', route.screenId), src);
    if (route.redirect) facts.relation('opens', key, e('route', route.redirect), src);
  });
  for (const resource of Object.values(plan.resources)) {
    const key = e('resource', resource.id);
    facts.relation('contains', application, key, src);
    for (const field of resource.fields)
      facts.relation('contains', key, e('field', field.name, resource.id), src);
    for (const id of [resource.inputContract, resource.outputContract])
      if (id) facts.relation('requires', key, contract(id, 'resource:' + resource.id), src);
  }
  for (const action of Object.values(plan.actions)) {
    const key = e('action', action.id);
    facts.relation('contains', application, key, src);
    if (action.kind === 'navigation') facts.relation('opens', key, e('route', action.routeId), src);
    else if (action.kind === 'query' || action.kind === 'mutation') {
      const effect =
        action.kind === 'query'
          ? 'read'
          : plan.resources[action.resourceId]?.mutations?.find((item) => item.op === action.op)
              ?.effect;
      if (effect !== undefined) {
        facts.relation(
          effect === 'read' ? 'reads' : 'writes',
          key,
          e('resource', action.resourceId),
          nativeTargets.get(action.id)?.kind === 'owner-command' && ownerCommandFragment
            ? ownerCommandFragment
            : nativeTargets.get(action.id)?.kind === 'mutation' && nativeFragment
              ? nativeFragment
              : src,
        );
      } else {
        facts.relation('binds', key, e('resource', action.resourceId), src);
        facts.issue('SOURCE_UNAVAILABLE', src, key);
        facts.coverage.set('actions', {
          area: 'actions',
          status: 'partial',
          reasonCode: 'SOURCE_UNAVAILABLE',
        });
      }
      if (!['mutation', 'owner-command'].includes(nativeTargets.get(action.id)?.kind ?? ''))
        facts.relation('binds', key, boundary, src);
    } else if (action.kind === 'local') facts.relation('binds', key, boundary, src);
    else if (action.kind === 'capability') {
      const ref = facts.entity(
        'capability',
        'action:' + action.id,
        action.capabilityId,
        src,
        action.capabilityRevision,
      );
      facts.relation('invokes', key, ref, src);
    }
    if ('inputContractId' in action && action.inputContractId)
      facts.relation(
        'requires',
        key,
        contract(
          action.inputContractId,
          'action:' + action.id,
          'inputContractRevision' in action ? action.inputContractRevision : undefined,
        ),
        src,
        undefined,
        undefined,
        'input',
      );
    if ('outputContractId' in action && action.outputContractId)
      facts.relation(
        'requires',
        key,
        contract(action.outputContractId, 'action:' + action.id, action.outputContractRevision),
        src,
        undefined,
        undefined,
        'output',
      );
  }
  for (const view of Object.values(plan.views)) {
    const key = e('view', view.viewId);
    facts.relation('reads', key, e('resource', view.resourceId), src);
    view.fields?.forEach((id, i) =>
      facts.relation('reads', key, e('field', id, view.resourceId), src, i),
    );
  }
  for (const form of Object.values(plan.forms)) {
    const key = e('form', form.formId);
    facts.relation('binds', key, e('resource', form.resourceId), src);
    facts.relation('invokes', key, e('action', form.submitActionId), src);
    facts.relation(
      'requires',
      key,
      contract(form.inputContractId, 'form:' + form.formId, form.inputContractRevision),
      src,
    );
  }
  const screens = Object.values(plan.screens).map((screen) => ({
    screen,
    doc:
      'uiDocument' in screen
        ? (screen.uiDocument as { documentId?: string; revision?: string })
        : undefined,
  }));
  const revisionsByDocument = new Map<string, Set<string>>();
  for (const { doc } of screens) {
    if (!doc?.documentId || !doc.revision) continue;
    const revisions = revisionsByDocument.get(doc.documentId) ?? new Set<string>();
    revisions.add(doc.revision);
    revisionsByDocument.set(doc.documentId, revisions);
  }
  const isMulti = (doc: (typeof screens)[number]['doc']) =>
    doc?.documentId !== undefined && (revisionsByDocument.get(doc.documentId)?.size ?? 0) > 1;
  const legacy = screens.filter(({ doc }) => !isMulti(doc));
  const multiple = screens
    .filter(({ doc }) => isMulti(doc))
    .sort((a, b) => compare(a.screen.id, b.screen.id));
  const occupiedScopes = new Set([
    root,
    ...revisionsByDocument.keys(),
    ...screens.map(({ screen }) => screen.id),
  ]);
  const allocated = new Map<string, string>();
  function qualifiedScope(parts: readonly string[]): string {
    const identity = JSON.stringify(parts);
    const known = allocated.get(identity);
    if (known !== undefined) return known;
    const stem = 'occurrence:' + sha256Pure(identity);
    let scope = stem;
    // Authored IDs may look like generated tokens. Keep a separate scope even
    // when one does, without rewriting previously valid single-revision keys.
    for (
      let i = 1;
      occupiedScopes.has(scope) || facts.fragments.has('compiler:document:' + scope);
      i++
    ) {
      scope = stem + ':' + i;
    }
    occupiedScopes.add(scope);
    allocated.set(identity, scope);
    return scope;
  }

  for (const { screen, doc } of [...legacy, ...multiple]) {
    const screenKey = e('screen', screen.id);
    if (doc?.documentId && doc.revision) {
      const { documentId, revision } = doc;
      const qualified = isMulti(doc);
      const documentScope = qualified ? qualifiedScope(['document', documentId, revision]) : root;
      const attachment = documentId + '@' + revision;
      const fragment = facts.fragment(
        'compiler',
        'document:' + (qualified ? documentScope : documentId),
        revision,
        plan.uiDocuments?.[attachment]?.contentDigest,
      );
      const documentKey = facts.entity('document', documentScope, documentId, fragment, revision);
      facts.relation('contains', screenKey, documentKey, src);
      const render = plan.documentPlans?.[attachment];
      const walk = (node: UiRenderInstruction, parent: string, order: number, edge?: string) => {
        const scope = qualified
          ? qualifiedScope(['node', documentId, revision, node.occurrenceKey])
          : documentId;
        const nodeKey = facts.entity(
          'node',
          scope,
          node.nodeId,
          fragment,
          undefined,
          'Declared UI ' + node.kind + '.',
        );
        facts.relation('contains', parent, nodeKey, fragment, order, undefined, edge);
        if (node.kind === 'extension') {
          for (const [name, binding] of Object.entries(node.outputBindings ?? {})) {
            if ('invokeAction' in binding)
              facts.relation(
                'invokes',
                nodeKey,
                e('action', binding.invokeAction.actionId),
                fragment,
                undefined,
                undefined,
                name,
              );
          }
        }
        if (node.kind === 'element') {
          for (const binding of node.interactions) {
            if (binding.action === 'invokeAction' && binding.actionId)
              facts.relation(
                'invokes',
                nodeKey,
                e('action', binding.actionId),
                fragment,
                undefined,
                undefined,
                binding.on,
              );
            if (binding.action === 'navigate' && binding.routeId)
              facts.relation(
                'opens',
                nodeKey,
                e('route', binding.routeId),
                fragment,
                undefined,
                undefined,
                binding.on,
              );
          }
          node.children.forEach((sub, i) => walk(sub, nodeKey, i));
        } else if (node.kind === 'conditional') {
          node.branches.forEach((branch, priority) => {
            const branchId = branch.when === undefined ? 'otherwise' : 'when:' + branch.when;
            const branchScope = qualified
              ? qualifiedScope(['branch', documentId, revision, node.occurrenceKey])
              : scope + ':' + node.nodeId;
            if (!qualified) occupiedScopes.add(branchScope);
            const branchKey = facts.entity(
              'node',
              branchScope,
              branchId,
              fragment,
              undefined,
              'Declared conditional branch in evaluation order.',
            );
            facts.relation('contains', nodeKey, branchKey, fragment, priority, {
              kind: 'branch',
              key: branchId,
            });
            branch.children.forEach((sub, i) => walk(sub, branchKey, i));
          });
        } else if (node.kind === 'repeat') walk(node.template, nodeKey, 0, 'repeat');
        else if (node.kind === 'slot')
          node.fallback.forEach((sub, i) => walk(sub, nodeKey, i, 'fallback'));
        else if (node.kind === 'extension' || node.kind === 'component') {
          for (const [name, children] of Object.entries(node.slots ?? {}))
            children.forEach((sub, i) => walk(sub, nodeKey, i, name));
          // Definition internals are not app-authored occurrences. Do not flatten them.
        }
      };
      render?.structure.forEach((node, i) => walk(node, documentKey, i));
    }
    for (const [regionOrder, region] of (screen.layout ?? []).entries()) {
      const key = facts.entity(
        'node',
        screen.id,
        'region:' + region.name,
        src,
        undefined,
        'Declared screen region.',
      );
      facts.relation('contains', screenKey, key, src, regionOrder);
      region.surfaces.forEach((surface, i) => {
        const node = facts.entity(
          'node',
          screen.id,
          surface.id,
          src,
          undefined,
          'Declared screen surface.',
        );
        facts.relation('contains', key, node, src, i);
        if ('viewId' in surface && typeof surface.viewId === 'string')
          facts.relation('binds', node, e('view', surface.viewId), src);
        if ('formId' in surface && typeof surface.formId === 'string')
          facts.relation('binds', node, e('form', surface.formId), src);
        if ('actionId' in surface && typeof surface.actionId === 'string')
          facts.relation('invokes', node, e('action', surface.actionId), src);
      });
    }
  }
  for (const area of ['routes', 'actions', 'resources'] as const)
    if (!facts.coverage.has(area)) facts.coverage.set(area, { area, status: 'declared' });
  for (const area of ['ui', 'contracts', 'capabilities'] as const)
    facts.coverage.set(area, { area, status: 'partial', reasonCode: 'SOURCE_UNAVAILABLE' });
  for (const activation of activations) {
    const fragment = facts.fragment(
      'activation',
      activation.graphId,
      activation.activationVersion,
      activation.graphVersion,
    );
    const flow = facts.entity(
      'workflow',
      root,
      activation.graphId,
      fragment,
      activation.activationVersion,
    );
    facts.relation('contains', application, flow, fragment);
    if (nativeFragment)
      for (const target of nativeTargets.values()) {
        if (
          target.kind === 'workflow' &&
          target.graphId === activation.graphId &&
          target.activationVersion === activation.activationVersion
        ) {
          facts.relation('invokes', e('action', target.actionId), flow, nativeFragment);
        }
      }
    for (const node of activation.nodes)
      facts.entity('step', activation.graphId, node.id, fragment);
    for (const binding of activation.bindings) {
      facts.entity(
        'capability',
        'graph:' + activation.graphId,
        binding.id,
        fragment,
        binding.revision,
      );
    }
    facts.relation('opens', flow, e('step', activation.entry, activation.graphId), fragment);
    for (const node of activation.nodes) {
      const step = e('step', node.id, activation.graphId);
      facts.relation('contains', flow, step, fragment);
      if (node.capability) {
        facts.relation(
          'invokes',
          step,
          e('capability', node.capability, 'graph:' + activation.graphId),
          fragment,
        );
      }
    }
    for (const edge of activation.edges)
      facts.relation(
        'follows',
        e('step', edge.from, activation.graphId),
        e('step', edge.to, activation.graphId),
        fragment,
        undefined,
        edge.outcome,
      );
  }
  if (activations.length)
    facts.coverage.set('workflows', {
      area: 'workflows',
      status: 'partial',
      reasonCode: 'SOURCE_UNAVAILABLE',
    });
  return facts.finish(plan.applicationVersion);
}
