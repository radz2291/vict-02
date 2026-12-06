<script lang="ts">
  import StructureView from './StructureView.svelte';
  import { changeSelection, primaryItem, type WorkspaceItem, type WorkspaceSelection } from './workspace-selection.js';
  import type { SelectionOperation } from '@victframework/ui-editor';
  import type { PreprojectedStructureProps } from './preprojected-structure.js';

  let { graph, graphId, revision, selectedItem, focusRequest, onSelectionChange, active }: PreprojectedStructureProps = $props();
  let local = $state<WorkspaceSelection>({documentId:'',items:[]});
  const current = $derived.by<WorkspaceSelection>(() => {
    const previous = local.documentId === graphId ? local : undefined;
    const primary = previous && primaryItem(previous);
    const items = selectedItem === undefined
      ? (previous?.items ?? [])
      : selectedItem
        ? (previous && primary?.kind === selectedItem.kind && primary.id === selectedItem.id
          ? previous.items
          : [selectedItem])
        : [];
    return {
      documentId: graphId,
      primary: previous?.primary,
      items: items.filter((item) => item.kind === 'node'
        ? graph.nodes.some((node) => node.id === item.id)
        : graph.edges.some((edge) => edge.id === item.id)),
    };
  });

  function select(items: readonly WorkspaceItem[], operation: SelectionOperation) {
    const next = changeSelection(current, items, operation);
    local = next;
    onSelectionChange?.(primaryItem(next));
  }
</script>

<StructureView preprojected={{graph,id:graphId,focusRequest}} {revision} {active} selection={current} onSelectionIntent={select}/>
