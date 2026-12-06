import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { LineCounter, parseDocument, stringify, visit, isNode } from 'yaml';
import {
  compileApplication,
  validateNativeScheduleDeclaration,
  type NativeScheduleDeclaration,
} from '@victframework/application';
import type {
  AgentProfileAuthoring,
  ApplicationGraphDefinition,
  FormBinding,
  ResourceDefinition,
  ViewBinding,
} from '@victframework/sdk';
const id = /^[a-z][a-z0-9.-]*$/;
type Item = Record<string, unknown>;
type ExactRef = { readonly id: string; readonly revision: string };
export type CompositeWorkflow = ExactRef & {
  readonly actionId: string;
  readonly graph: ApplicationGraphDefinition;
  readonly agent?: ExactRef;
};
export type CompositeAssembly = {
  readonly workflows: readonly CompositeWorkflow[];
  readonly agents: readonly AgentProfileAuthoring[];
  readonly contractRefs: readonly ExactRef[];
  readonly capabilityRefs: readonly ExactRef[];
  readonly triggers: readonly CompositeTrigger[];
};
export type CompositeTrigger = NativeScheduleDeclaration;
type Source = { file: string; line: number; column: number };
type SourceSpan = Source & { endLine: number; endColumn: number };
type Purpose = { text: string; span: SourceSpan };
type EvidenceEntry = { key: string; span: SourceSpan; purpose?: Purpose };
type SourceEvidence = {
  schema: 'vict.composite-source-evidence@1';
  applicationVersion: string;
  files: { file: string; sha256: string }[];
  entries: EvidenceEntry[];
};
const SOURCE_MAX_BYTES = 512 * 1024;
const PURPOSE_MAX_LENGTH = 240;
const hasUnpairedSurrogate = (text: string) => /\p{Surrogate}/u.test(text);

function canonicalSourcePath(file: string) {
  const parts = file.split(/[\\/]/);
  if (
    !file.endsWith('.yaml') ||
    path.posix.isAbsolute(file) ||
    path.win32.isAbsolute(file) ||
    /[:\p{Cc}]/u.test(file) ||
    parts.some((part) => part === '' || part === '..')
  )
    throw new Error('Expected a portable project-relative .yaml file.');
  return parts.filter((part) => part !== '.').join('/');
}
function error(s: Source, message: string): never {
  throw new Error(`${s.file}:${s.line}:${s.column} ${message}`);
}
function map(obj: unknown): obj is Item {
  return !!obj && typeof obj === 'object' && !Array.isArray(obj);
}
function keys(obj: unknown, wanted: string[], s: Source): asserts obj is Item {
  if (!map(obj) || Object.keys(obj).some((k) => !wanted.includes(k)))
    error(s, 'Unexpected or invalid declaration fields.');
}
function exactToken(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= 192 && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/.test(value)
  );
}
function exactRef(value: unknown, where: Source): ExactRef {
  keys(value, ['id', 'revision'], where);
  if (!exactToken(value.id) || !exactToken(value.revision))
    error(where, 'Expected an exact declaration id and revision.');
  return { id: value.id, revision: value.revision };
}
function listOrEmpty(value: unknown, where: Source): readonly unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) error(where, 'Expected a list.');
  return value;
}
// Capture new data-only declarations without changing the older public
// declaration arrays. The subsequent native preparation still validates all
// profile/graph semantics against its actual registries.
function freezeCompositeData<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  const pending: object[] = [value];
  const seen = new Set<object>();
  while (pending.length) {
    const record = pending.pop()!;
    if (seen.has(record)) continue;
    seen.add(record);
    for (const child of Object.values(record))
      if (child !== null && typeof child === 'object') pending.push(child);
    Object.freeze(record);
  }
  return value;
}
function rootFile(root: string, authoredFile: string) {
  const file = canonicalSourcePath(authoredFile);
  let full: string;
  let rel: string;
  let legacyLiteral: boolean;
  try {
    const base = fs.realpathSync(root);
    // On POSIX a literal backslash name is possible, but not portable. If an
    // existing literal filename collides with its normalized spelling, do not
    // silently read or overwrite a different file than an older caller meant.
    legacyLiteral =
      path.sep === '/' &&
      authoredFile.includes('\\') &&
      fs.existsSync(path.resolve(base, authoredFile));
    full = fs.realpathSync(path.join(base, file));
    rel = path.relative(base, full);
  } catch {
    throw new Error('Declaration source file is unavailable.');
  }
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel))
    throw new Error('Module resolves outside the declaration root.');
  if (legacyLiteral) throw new Error('Declaration source uses an ambiguous literal path.');
  return { file, full };
}
function read({ file, full }: ReturnType<typeof rootFile>, override?: Map<string, string>) {
  let bytes: Buffer;
  try {
    const stat = fs.statSync(full);
    if (!stat.isFile() || stat.size > SOURCE_MAX_BYTES)
      throw new Error('Expected a YAML file of at most 512 KiB.');
    const pending = override?.get(file);
    bytes = pending === undefined ? fs.readFileSync(full) : Buffer.from(pending, 'utf8');
  } catch {
    throw new Error('Expected a readable YAML file of at most 512 KiB.');
  }
  if (bytes.length > SOURCE_MAX_BYTES) throw new Error('Expected a YAML file of at most 512 KiB.');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error('Expected valid UTF-8 YAML.');
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, {
    lineCounter,
    uniqueKeys: true,
    schema: 'core',
  });
  for (const d of [...doc.errors, ...doc.warnings]) {
    const at = lineCounter.linePos(d.pos?.[0] ?? 0);
    error({ file, line: at.line, column: at.col } as Source, d.message.split('\n')[0] ?? d.message);
  }
  function span(segments: (string | number)[]): SourceSpan {
    const node = doc.getIn(segments, true);
    const range = (isNode(node) ? node.range : undefined) ?? doc.contents?.range;
    const a = lineCounter.linePos(range?.[0] ?? 0);
    const b = lineCounter.linePos(range?.[1] ?? 0);
    return { file, line: a.line, column: a.col, endLine: b.line, endColumn: b.col };
  }
  function at(segments: (string | number)[]): Source {
    const { line, column } = span(segments);
    return { file, line, column };
  }
  // No tags, aliases or merge semantics in the pilot.
  visit(doc, {
    Alias(_k, node) {
      const a = lineCounter.linePos(node.range?.[0] ?? 0);
      error({ file, line: a.line, column: a.col }, 'Aliases are not supported.');
    },
    Node(_k, node) {
      if ('tag' in node && node.tag) {
        const a = lineCounter.linePos(node.range?.[0] ?? 0);
        error({ file, line: a.line, column: a.col }, 'Explicit tags are not supported.');
      }
    },
  });
  return { doc, value: doc.toJS({ maxAliasCount: 0 }) as unknown, at, span, file, full, sha256 };
}
export function compose(root: string, override?: Map<string, string>) {
  const canonicalOverrides = new Map<string, string>();
  for (const [name, bytes] of override ?? []) {
    const file = canonicalSourcePath(name);
    if (canonicalOverrides.has(file)) throw new Error('Duplicate declaration source override.');
    canonicalOverrides.set(file, bytes);
  }
  const top = read(rootFile(root, 'app.yaml'), canonicalOverrides),
    manifest = top.value;
  keys(manifest, ['format', 'app', 'modules'], top.at([]));
  keys(manifest.app, ['id', 'name', 'revision', 'composition'], top.at(['app']));
  if (
    manifest.format !== 'vict-composite@1' ||
    typeof manifest.app.id !== 'string' ||
    !id.test(manifest.app.id) ||
    typeof manifest.app.name !== 'string' ||
    typeof manifest.app.revision !== 'string' ||
    !Array.isArray(manifest.modules) ||
    !manifest.modules.length ||
    manifest.modules.length > 24
  )
    error(top.at([]), 'Invalid composite manifest.');
  const seen = new Set<string>(),
    modules = new Map<string, { file: string; loaded: ReturnType<typeof read> }>();
  const sources: Record<string, Source> = Object.create(null);
  const entries = new Map<string, EvidenceEntry>();
  const legacyKeys = new Map<string, Source | null>();
  function alias(key: string, location: Source) {
    legacyKeys.set(key, legacyKeys.has(key) ? null : location);
  }
  const files = [{ file: 'app.yaml', sha256: top.sha256 }];
  function record(key: string, span: SourceSpan, publish = true) {
    const { file, line, column } = span;
    if (entries.has(key)) error(span, 'Duplicate source identity ' + key + '.');
    entries.set(key, { key, span });
    if (publish) sources[key] = { file, line, column };
  }
  record('application:' + manifest.app.id, top.span(['app']), false);
  const routes: Item[] = [],
    screens: Item[] = [],
    actions: Item[] = [],
    uiDocuments: Item[] = [];
  const fieldTypes: Item = Object.create(null);
  const resourceDefinitions: ResourceDefinition[] = [];
  const views: ViewBinding[] = [];
  const forms: FormBinding[] = [];
  const workflows: CompositeWorkflow[] = [];
  const agents: AgentProfileAuthoring[] = [];
  const contractRefs: ExactRef[] = [];
  const capabilityRefs: ExactRef[] = [];
  const triggers: CompositeTrigger[] = [];
  const identities = new Map<string, SourceSpan>();
  manifest.modules.forEach((authoredFile: unknown, i: number) => {
    if (typeof authoredFile !== 'string')
      error(top.at(['modules', i]), 'Expected a project-relative .yaml file.');
    let resolved: ReturnType<typeof rootFile>;
    try {
      resolved = rootFile(root, authoredFile);
    } catch (e) {
      return error(top.at(['modules', i]), (e as Error).message);
    }
    if (seen.has(resolved.full)) error(top.at(['modules', i]), 'Duplicate module import.');
    seen.add(resolved.full);
    const m = read(resolved, canonicalOverrides),
      { file } = m,
      d = m.value;
    keys(
      d,
      [
        'id',
        'routes',
        'screens',
        'documents',
        'actions',
        'viewFields',
        'purposes',
        'resources',
        'views',
        'forms',
        'workflows',
        'agents',
        'contractRefs',
        'capabilityRefs',
        'triggers',
      ],
      m.at([]),
    );
    if (typeof d.id !== 'string' || !id.test(d.id) || modules.has(d.id))
      error(m.at(['id']), 'Invalid or duplicate module ID.');
    modules.set(d.id, { file, loaded: m });
    files.push({ file, sha256: m.sha256 });
    const scoped = new Set<string>();
    function source(key: string, span: SourceSpan) {
      record(key, span);
      scoped.add(key);
    }
    for (const [name, kind, arr] of [
      ['routes', 'route', routes],
      ['screens', 'screen', screens],
      ['actions', 'action', actions],
      ['documents', 'document', uiDocuments],
    ] as const) {
      const entries = d[name] === undefined ? [] : d[name];
      if (!Array.isArray(entries)) error(m.at([name]), 'Expected a list.');
      entries.forEach((x: unknown, j: number) => {
        if (!map(x) || typeof x.id !== 'string' || !id.test(x.id.split('@')[0] ?? ''))
          error(m.at([name, j]), 'Invalid declaration identity.');
        if (name === 'documents') {
          if (typeof x.revision !== 'string' || !x.revision || hasUnpairedSurrogate(x.revision))
            error(m.at([name, j, 'revision']), 'Expected an explicit document revision.');
          if (hasUnpairedSurrogate(x.id))
            error(m.at([name, j, 'id']), 'Invalid document identity.');
          const versioned = encodeURIComponent(x.id) + '@' + encodeURIComponent(x.revision);
          source(kind + ':' + versioned, m.span([name, j]));
          alias(kind + ':' + x.id + '@' + x.revision, m.at([name, j]));
          if (!map(x.nodes)) error(m.at([name, j, 'nodes']), 'Expected document nodes.');
          for (const key of Object.keys(x.nodes)) {
            if (hasUnpairedSurrogate(key))
              error(m.at([name, j, 'nodes', key]), 'Invalid node identity.');
            const legacy = 'node:' + x.id + '/' + key;
            source(
              'node:' + versioned + '/' + encodeURIComponent(key),
              m.span([name, j, 'nodes', key]),
            );
            alias(legacy, m.at([name, j, 'nodes', key]));
          }
        } else {
          source(kind + ':' + x.id, m.span([name, j]));
        }
        arr.push(x);
      });
    }
    const moduleFields = d;
    function addDomain(
      name: string,
      kind: string,
      keyField: string,
      accept: (item: Item, where: SourceSpan) => void,
      versioned = true,
    ) {
      const declared = moduleFields[name];
      if (declared === undefined) return;
      if (!Array.isArray(declared)) error(m.at([name]), 'Expected a list.');
      if (declared.length > 64) error(m.at([name]), 'Too many declarations in one module.');
      declared.forEach((item: unknown, index: number) => {
        const where = m.span([name, index]);
        if (!map(item) || !exactToken(item[keyField]) || (versioned && !exactToken(item.revision)))
          error(where, 'Expected an explicit declaration identity.');
        const key = kind + ':' + item[keyField];
        if (identities.has(key)) error(where, 'Duplicate ' + kind + ' declaration.');
        identities.set(key, where);
        source(versioned ? key + '@' + item.revision : key, where);
        accept(item, where);
      });
    }
    addDomain('resources', 'resource', 'id', (x) =>
      resourceDefinitions.push(x as unknown as ResourceDefinition),
    );
    addDomain('views', 'view', 'viewId', (x) => views.push(x as unknown as ViewBinding), false);
    addDomain('forms', 'form', 'formId', (x) => forms.push(x as unknown as FormBinding), false);
    addDomain('contractRefs', 'contract', 'id', (x, where) =>
      contractRefs.push(exactRef(x, where)),
    );
    addDomain('capabilityRefs', 'capability', 'id', (x, where) =>
      capabilityRefs.push(exactRef(x, where)),
    );
    addDomain('workflows', 'workflow', 'id', (x, where) => {
      keys(x, ['id', 'revision', 'actionId', 'graph', 'agent'], where);
      if (x.agent !== undefined) exactRef(x.agent, where);
      if (!exactToken(x.actionId) || !map(x.graph) || x.graph.id !== x.id)
        error(where, 'Expected a workflow graph with the declared id and exact action.');
      workflows.push(x as unknown as CompositeWorkflow);
    });
    addDomain('agents', 'agent', 'id', (x, where) => {
      if (x.schema !== 'vict.agent-profile@1')
        error(where, 'Expected a native vict.agent-profile@1 declaration.');
      agents.push(x as unknown as AgentProfileAuthoring);
    });
    addDomain('triggers', 'trigger', 'id', (x, where) => {
      try {
        triggers.push(validateNativeScheduleDeclaration(x));
      } catch {
        error(where, 'Invalid native UTC schedule declaration.');
      }
    });
    if (d.viewFields !== undefined && !map(d.viewFields))
      error(m.at(['viewFields']), 'Expected view field types.');
    for (const [key, value] of Object.entries(d.viewFields ?? {})) {
      if (Object.hasOwn(fieldTypes, key))
        error(m.at(['viewFields', key]), 'Duplicate view field ' + key + '.');
      fieldTypes[key] = value;
    }
    if (d.purposes !== undefined && !map(d.purposes))
      error(m.at(['purposes']), 'Expected purposes keyed by a same-module source identity.');
    for (const [key, value] of Object.entries(d.purposes ?? {})) {
      const where = m.span(['purposes', key]);
      if (!scoped.has(key)) error(where, 'Purposes must name a same-module source identity.');
      if (
        typeof value !== 'string' ||
        value.length > PURPOSE_MAX_LENGTH ||
        value.trim().length === 0 ||
        hasUnpairedSurrogate(value) ||
        /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)
      )
        error(where, 'Expected authored purpose of 1–240 printable characters on one line.');
      const entry = entries.get(key)!;
      entry.purpose = { text: value, span: where };
    }
  });
  for (const [key, location] of legacyKeys)
    if (location && !Object.hasOwn(sources, key)) sources[key] = location;
  for (const { loaded: m } of modules.values()) {
    const documents =
      map(m.value) && Array.isArray(m.value.documents) ? (m.value.documents as unknown[]) : [];
    for (const [i, doc] of documents.entries()) {
      if (!map(doc) || !map(doc.nodes)) continue;
      for (const [key, node] of Object.entries(doc.nodes)) {
        if (!map(node) || !map(node.outputs)) continue;
        for (const [event, binding] of Object.entries(node.outputs)) {
          if (!map(binding) || !map(binding.invokeAction)) continue;
          const actionId = binding.invokeAction.actionId;
          if (
            actionId !== undefined &&
            (typeof actionId !== 'string' || !sources['action:' + actionId])
          )
            error(
              m.at(['documents', i, 'nodes', key, 'outputs', event, 'invokeAction', 'actionId']),
              'Unresolved action ' + String(actionId) + '.',
            );
        }
      }
    }
  }
  if (workflows.length > 1)
    error(
      identities.get('workflow:' + workflows[1]!.id)!,
      'Only one native workflow per release is supported.',
    );
  if (agents.length > 1)
    error(
      identities.get('agent:' + agents[1]!.id)!,
      'Only one agent profile per release is supported.',
    );
  if (triggers.length > 1)
    error(
      identities.get('trigger:' + triggers[1]!.id)!,
      'Only one schedule per release is supported.',
    );
  const declaredRef = (refs: readonly ExactRef[], value: unknown, revision?: unknown) =>
    refs.some((ref) => ref.id === value && (revision === undefined || ref.revision === revision));
  const workflow = workflows[0];
  if (workflow) {
    const where = identities.get('workflow:' + workflow.id)!;
    const action = actions.find((entry) => entry.id === workflow.actionId);
    if (!action || action.kind !== 'capability')
      error(where, 'Expected a declared capability action for the workflow.');
    if (workflow.agent && !declaredRef(agents, workflow.agent.id, workflow.agent.revision))
      error(where, 'Workflow agent must resolve to the exact declared profile.');
    const graph = workflow.graph;
    // The kernel owns graph semantics. This envelope verifies just the links
    // between a feature module, its action and the authored exact registries.
    keys(graph, ['id', 'entry', 'nodes', 'edges'], where);
    if (
      typeof graph.entry !== 'string' ||
      !Array.isArray(graph.nodes) ||
      !Array.isArray(graph.edges)
    )
      error(where, 'Expected a native workflow graph.');
    const entry = graph.nodes.find((node: unknown) => map(node) && node.id === graph.entry);
    if (
      !map(entry) ||
      entry.capability !== action.capabilityId ||
      !declaredRef(capabilityRefs, action.capabilityId, action.capabilityRevision) ||
      !declaredRef(contractRefs, action.inputContractId, action.inputContractRevision) ||
      (action.outputContractId !== undefined &&
        !declaredRef(contractRefs, action.outputContractId, action.outputContractRevision))
    )
      error(
        where,
        'Expected workflow entry and contracts to match the declared action and exact references.',
      );
    for (const node of graph.nodes) {
      if (!map(node)) error(where, 'Expected a declared native workflow node.');
      if (
        (node.capability !== undefined && !declaredRef(capabilityRefs, node.capability)) ||
        (node.input !== undefined && !declaredRef(contractRefs, node.input)) ||
        (node.output !== undefined && !declaredRef(contractRefs, node.output))
      )
        error(where, 'Workflow node references must be declared exactly.');
    }
  }
  for (const profile of agents) {
    const where = identities.get('agent:' + profile.id)!;
    for (const tool of listOrEmpty((profile as unknown as Item).capabilities, where)) {
      const ref = exactRef(tool, where);
      if (!declaredRef(capabilityRefs, ref.id, ref.revision))
        error(where, 'Agent tools must have a declared exact capability reference.');
    }
    if (profile.structuredOutput !== undefined) {
      keys(profile.structuredOutput, ['contract'], where);
      const ref = exactRef(profile.structuredOutput.contract, where);
      if (!declaredRef(contractRefs, ref.id, ref.revision))
        error(where, 'Agent output must have a declared exact contract reference.');
    }
  }
  const trigger = triggers[0];
  if (trigger && (!workflow || trigger.actionId !== workflow.actionId))
    error(
      identities.get('trigger:' + trigger.id)!,
      'Expected the exact declared workflow action for the schedule.',
    );
  const assembly: CompositeAssembly = freezeCompositeData({
    workflows,
    agents,
    contractRefs,
    capabilityRefs,
    triggers,
  });
  freezeCompositeData(resourceDefinitions);

  return {
    declaration: {
      schema: 'vict.application@3',
      ...manifest.app,
      id: manifest.app.id,
      name: manifest.app.name,
      revision: manifest.app.revision,
      compatibility: { applicationSchema: 'vict.application@3' },
      routes,
      screens,
      actions,
      resources: resourceDefinitions.map(({ id, revision }) => ({ resourceId: id, revision })),
      views,
      forms,
      components: [],
    },
    uiDocuments: uiDocuments.map((document) => ({ document })),
    uiViewFields: fieldTypes,
    sources,
    modules,
    resourceDefinitions,
    assembly,
    evidence: { files, entries: [...entries.values()] },
  };
}
/**
 * Reduced local authoring evidence. Does not imply native graph/profile
 * compilation, scheduler installation, authorization, or execution.
 */
export function compositeDeclarationReferences(candidate: ReturnType<typeof compose>) {
  const identity = ({ id, revision }: ExactRef) => ({ id, revision });
  const { assembly, declaration } = candidate;
  const refs = {
    resources: candidate.resourceDefinitions.map(identity),
    views: declaration.views.map(({ viewId }) => viewId),
    forms: declaration.forms.map(({ formId }) => formId),
    workflows: assembly.workflows.map(({ id, revision, actionId, agent }) => ({
      id,
      revision,
      actionId,
      ...(agent ? { agent: identity(agent) } : {}),
    })),
    agents: assembly.agents.map(identity),
    contracts: assembly.contractRefs.map(identity),
    capabilities: assembly.capabilityRefs.map(identity),
    triggers: assembly.triggers.map(({ id, revision, actionId, producer }) => ({
      id,
      revision,
      actionId,
      producer: identity(producer),
    })),
  };
  return Object.values(refs).some((entries) => entries.length) ? refs : undefined;
}
export function checked(root: string, native: Item, override?: Map<string, string>) {
  const candidate = compose(root, override);
  const { declaration, uiDocuments, uiViewFields } = candidate;
  const externalResources = native.resources === undefined ? [] : native.resources;
  if (!Array.isArray(externalResources)) throw new Error('Expected a native resource catalogue.');
  for (const resource of candidate.resourceDefinitions) {
    if (externalResources.some((entry: unknown) => map(entry) && entry.id === resource.id))
      error(
        candidate.sources['resource:' + resource.id + '@' + resource.revision]!,
        'Native resource catalogue conflicts with the module declaration.',
      );
  }
  for (const [name, refs] of [
    ['contracts', candidate.assembly.contractRefs],
    ['capabilities', candidate.assembly.capabilityRefs],
  ] as const) {
    const entries = native[name];
    for (const ref of refs) {
      if (
        !Array.isArray(entries) ||
        entries.filter((x: unknown) => map(x) && x.id === ref.id && x.revision === ref.revision)
          .length !== 1
      )
        error(
          candidate.sources[
            (name === 'contracts' ? 'contract:' : 'capability:') + ref.id + '@' + ref.revision
          ]!,
          'Expected one matching exact native registry entry.',
        );
    }
  }
  const compiled = compileApplication({
    ...native,
    resources: [...externalResources, ...candidate.resourceDefinitions],
    application: declaration,
    uiDocuments,
    uiViewFields,
  } as unknown as Parameters<typeof compileApplication>[0]);
  if (!compiled.ok)
    throw new Error('VICT compiler refused the candidate: ' + JSON.stringify(compiled));
  for (const p of Object.values(compiled.plan.documentPlans ?? {}))
    if ((p.diagnostics ?? []).some((d) => d.severity === 'error'))
      throw new Error('VICT UI diagnostics: ' + JSON.stringify(p.diagnostics));
  const sourceEvidence: SourceEvidence = {
    schema: 'vict.composite-source-evidence@1',
    applicationVersion: compiled.plan.applicationVersion,
    ...candidate.evidence,
  };
  return { candidate, plan: compiled.plan, sourceEvidence };
}
export function scaffold(root: string, preset: Item, native: Item) {
  if (
    !map(preset) ||
    !Array.isArray(preset.fragments) ||
    !map(preset.app) ||
    !Array.isArray(preset.app.modules)
  )
    throw Error('Expected app and fragments.');
  const writes = [['app.yaml', preset.app], ...preset.fragments] as [string, Item][];
  if (
    writes.length > 25 ||
    writes.some(
      (entry) =>
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        typeof entry[0] !== 'string' ||
        !map(entry[1]),
    )
  )
    throw Error('Invalid scaffold fragments.');
  const names = writes.map(([file]) => file);
  if (
    new Set(names).size !== writes.length ||
    preset.app.modules.length !== writes.length - 1 ||
    !preset.app.modules.every(
      (file: unknown) => typeof file === 'string' && file !== 'app.yaml' && names.includes(file),
    )
  )
    throw Error('Manifest and scaffold fragments must match.');
  const dir = path.join(root, 'declarations');
  if (
    fs.existsSync(dir) &&
    (fs.lstatSync(dir).isSymbolicLink() ||
      path.relative(fs.realpathSync(root), fs.realpathSync(dir)) !== 'declarations')
  )
    throw Error('Declaration directory must be local, not a link.');
  for (const [file] of writes) {
    if (
      (file !== 'app.yaml' && !/^declarations\/[a-z][a-z0-9-]*\.yaml$/.test(file)) ||
      fs.existsSync(path.join(root, file))
    )
      throw Error('Scaffold refused existing or unexpected path: ' + file);
  }
  // Validate the complete staged preset before creating project source files.
  const temp = fs.mkdtempSync(path.join(root, '.authoring-check-'));
  try {
    for (const [file, value] of writes) {
      const dest = path.join(temp, file);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, stringify(value), 'utf8');
    }
    checked(temp, native);
    for (const [file] of writes) {
      const dest = path.join(root, file);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(temp, file), dest, fs.constants.COPYFILE_EXCL);
    }
    return {
      created: writes.map(([p]) => p),
      validation: 'native VICT compile passed before write',
    };
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
export function wire(root: string, opts: Item, native: Item) {
  if (
    !map(opts) ||
    typeof opts.module !== 'string' ||
    typeof opts.document !== 'string' ||
    (opts.documentRevision !== undefined &&
      (typeof opts.documentRevision !== 'string' || !opts.documentRevision)) ||
    typeof opts.node !== 'string' ||
    typeof opts.action !== 'string'
  )
    throw Error('Expected module, document, node and action IDs.');
  const staged = compose(root),
    module = staged.modules.get(opts.module);
  if (!module) throw Error('Unknown screen module.');
  const { file, loaded: m } = module;
  const documents =
    map(m.value) && Array.isArray(m.value.documents) ? (m.value.documents as unknown[]) : [];
  const matches = documents.flatMap((d, i) =>
    map(d) &&
    d.id === opts.document &&
    (opts.documentRevision === undefined || d.revision === opts.documentRevision)
      ? [i]
      : [],
  );
  if (matches.length === 0) error(m.at(['documents']), 'Unknown document or documentRevision.');
  if (matches.length > 1)
    error(m.at(['documents', matches[0]!]), 'Ambiguous document; provide documentRevision.');
  const i = matches[0]!;
  const key = ['documents', i, 'nodes', opts.node];
  if (m.doc.getIn([...key, 'definitionId']) !== 'vict.catalog.button')
    throw Error('A stock VICT button is required.');
  const dest = [...key, 'outputs', 'press', 'invokeAction'];
  if (m.doc.getIn(dest, true) && !opts.replace)
    throw Error('Already wired; explicit replacement is required.');
  m.doc.setIn(dest, { actionId: opts.action, input: opts.input });
  if (opts.label !== undefined)
    m.doc.setIn([...key, 'props', 'label'], { type: 'literal', value: opts.label });
  const next = m.doc.toString();
  checked(root, native, new Map([[file, next]]));
  const pending = fs.mkdtempSync(path.join(path.dirname(m.full), '.authoring-wire-'));
  const fileToInstall = path.join(pending, 'module.yaml');
  try {
    fs.writeFileSync(fileToInstall, next, { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(fileToInstall, m.full);
  } finally {
    if (fs.existsSync(fileToInstall)) fs.unlinkSync(fileToInstall);
    fs.rmdirSync(pending);
  }
  return {
    file,
    document: opts.document,
    ...(opts.documentRevision !== undefined ? { documentRevision: opts.documentRevision } : {}),
    node: opts.node,
    action: opts.action,
    validation: 'native VICT compile passed before write',
  };
}

// Stage the entire candidate. Install the new module first; the old manifest stays
// usable if the process stops before committing the new manifest.
export function addModule(root: string, request: Item, native: Item) {
  root = fs.realpathSync(root);
  if (
    !map(request) ||
    Object.keys(request).some((k) => !['file', 'fragment'].includes(k)) ||
    typeof request.file !== 'string' ||
    !/^declarations\/[a-z][a-z0-9-]*\.yaml$/.test(request.file) ||
    !map(request.fragment)
  ) {
    throw Error('Expected {file: declarations/<feature>.yaml, fragment: <module>}.');
  }
  const file = request.file as string;
  const appSource = rootFile(root, 'app.yaml');
  const directory = appSource.full;
  if (directory !== path.join(root, 'app.yaml')) throw Error('Manifest must not be a link.');
  const declarations = path.join(root, 'declarations');
  if (
    fs.existsSync(declarations) &&
    (fs.lstatSync(declarations).isSymbolicLink() || fs.realpathSync(declarations) !== declarations)
  )
    throw Error('Declaration directory must not be a link.');
  const manifest = read(appSource);
  const previous = fs.readFileSync(directory);
  const installed = compose(root);
  const destination = path.join(root, file);
  if (fs.existsSync(destination)) throw Error('Refusing to replace existing source: ' + file);
  if (installed.modules.size >= 24) throw Error('No remaining module slots.');
  const tracked = [...installed.modules.values()].map(
    ({ file, loaded }) => [file, fs.readFileSync(loaded.full)] as const,
  );

  const stage = fs.mkdtempSync(path.join(root, '.authoring-module-'));
  const stageRel = path.relative(root, fs.realpathSync(stage));
  if (!/^\.authoring-module-[^/\\]+$/.test(stageRel)) throw Error('Unsafe staging directory.');
  const stagedManifest = path.join(stage, 'app.yaml');
  try {
    manifest.doc.setIn(['modules', tracked.length], file);
    for (const [name, bytes] of [
      ...tracked,
      [file, Buffer.from(stringify(request.fragment))],
    ] as const) {
      const target = path.resolve(stage, name);
      const rel = path.relative(stage, target);
      if (rel.startsWith('..') || path.isAbsolute(rel)) throw Error('Invalid staged module path.');
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, bytes, { flag: 'wx' });
    }
    fs.writeFileSync(stagedManifest, manifest.doc.toString(), { flag: 'wx' });
    checked(stage, native);
    if (
      !previous.equals(fs.readFileSync(directory)) ||
      tracked.some(([name, bytes]) => !bytes.equals(fs.readFileSync(rootFile(root, name).full)))
    ) {
      throw Error('Existing source changed during validation; retry with current source.');
    }
    fs.mkdirSync(declarations, { recursive: true });
    fs.copyFileSync(path.join(stage, file), destination, fs.constants.COPYFILE_EXCL);
    try {
      fs.renameSync(stagedManifest, directory);
    } catch (error) {
      fs.unlinkSync(destination);
      throw error;
    }
    return {
      created: file,
      updated: 'app.yaml',
      preserved: tracked.map(([name]) => name),
      validation: 'native VICT compile passed before write',
    };
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}
