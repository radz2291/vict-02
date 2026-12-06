import { structureMatches, type StructureGraph } from './structure.js';
import type { WorkspaceItem } from './workspace-selection.js';

export type PreprojectedStructureProps = {
  /** An already validated source projection. It is never edited by this view. */
  graph: StructureGraph;
  graphId: string;
  revision: string;
  /** Use null for a controlled empty selection; omit for local selection. */
  selectedItem?: WorkspaceItem | null;
  /** A new request object frames its item without changing graph selection. */
  focusRequest?: { item: WorkspaceItem };
  onSelectionChange?: (item: WorkspaceItem | undefined) => void;
  active?: boolean;
};

/** Presentation-only filtering: no UI document or inferred relationship required. */
export function filterPreprojectedStructure(
  graph: StructureGraph,
  search: string,
  collapsed: ReadonlySet<string>,
): StructureGraph {
  const children = new Map<string, string[]>();
  const parents = new Map<string, string[]>();
  for (const edge of graph.edges) {
    if (edge.data?.kind !== 'containment') continue;
    children.set(edge.source, [...(children.get(edge.source) ?? []), edge.target]);
    parents.set(edge.target, [...(parents.get(edge.target) ?? []), edge.source]);
  }
  const walk = (starts: string[], next: Map<string, string[]>) => {
    const seen = new Set(starts);
    const pending = [...starts];
    while (pending.length) {
      for (const id of next.get(pending.pop()!) ?? []) {
        if (seen.has(id)) continue;
        seen.add(id);
        pending.push(id);
      }
    }
    return seen;
  };
  const query = search.trim();
  const visible = query
    ? walk(
        graph.nodes.filter((node) => structureMatches(node, query)).map((node) => node.id),
        parents,
      )
    : new Set(graph.nodes.map((node) => node.id));
  if (!query) {
    for (const id of collapsed) {
      for (const descendant of walk([id], children)) {
        if (descendant !== id) visible.delete(descendant);
      }
    }
  }
  return {
    nodes: graph.nodes
      .filter((node) => visible.has(node.id))
      .map((node) => ({
        ...node,
        data: {
          ...node.data,
          childCount: children.get(node.id)?.length,
          collapsedCount:
            !query && collapsed.has(node.id) ? walk([node.id], children).size - 1 : undefined,
        },
      })),
    edges: graph.edges.filter((edge) => visible.has(edge.source) && visible.has(edge.target)),
  };
}
