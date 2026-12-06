import type { AppInspectorModel } from '@victframework/application';
import type {
  StructureGraph,
  RelationRole,
  WorkspaceItem,
} from '@victframework/ui-structure-svelte';
import type { SourceIconKey } from '@victframework/ui-editor';

const icons: Record<string, SourceIconKey> = {
  application: 'composition',
  route: 'route',
  screen: 'container',
  document: 'asset',
  node: 'component',
  view: 'list',
  form: 'input',
  action: 'action',
  resource: 'state',
  field: 'input',
  contract: 'reference',
  workflow: 'composition',
  step: 'action',
  agent: 'component',
  trigger: 'conditional',
  'host-boundary': 'portal',
};
const roles: Record<string, RelationRole> = {
  contains: 'contains',
  opens: 'navigates',
  binds: 'uses',
  reads: 'value',
  writes: 'updates',
  invokes: 'invokes',
  requires: 'uses',
  triggers: 'invokes',
  follows: 'uses',
};
// Native keys are JSON tuples; Flow interpolates IDs in quoted selectors.
export const canvasKey = (nativeKey: string) => encodeURIComponent(nativeKey);
export const toCanvasItem = (item: WorkspaceItem): WorkspaceItem => ({
  ...item,
  id: canvasKey(item.id),
});
export const fromCanvasItem = (item: WorkspaceItem): WorkspaceItem => ({
  ...item,
  id: decodeURIComponent(item.id),
});

export function applicationGraph(model: AppInspectorModel): StructureGraph {
  return {
    nodes: model.entities.map((item) => ({
      id: canvasKey(item.key),
      type: 'source',
      position: { x: 0, y: 0 },
      data: { label: item.label, kind: item.kind, iconKey: icons[item.kind] ?? 'reference' },
    })),
    edges: model.relations.map((item) => ({
      id: canvasKey(item.key),
      source: canvasKey(item.from),
      target: canvasKey(item.to),
      type: 'routed',
      label: item.kind,
      data: {
        kind: item.kind === 'contains' ? 'containment' : 'binding',
        path: item.key,
        ...(roles[item.kind] ? { role: roles[item.kind] } : {}),
        description: item.explanation,
        portLabel: item.kind,
      },
    })),
  };
}

export function graphItem(graph: StructureGraph, id: string): WorkspaceItem {
  const occurrence = graph.nodes.find((node) => node.id === id)?.data.occurrence;
  return { kind: 'node', id, ...(occurrence ? { occurrence } : {}) };
}
