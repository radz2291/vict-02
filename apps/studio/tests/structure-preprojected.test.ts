import { expect, it } from 'vitest';
import { newScreen } from '../src/lib/designer/application.js';
import {
  projectStructure,
  type StructureGraph,
} from '@victframework/ui-structure-svelte/projection';
import {
  structureConnectionEdges,
  structurePorts,
} from '@victframework/ui-structure-svelte/connections';
import { connectionGroup, selectionHighlight } from '@victframework/ui-structure-svelte/trace';
import { filterPreprojectedStructure } from '../../../packages/ui-structure-svelte/src/preprojected-structure.js';

it('uses the actual Designer projection without changing its occurrence identities or stock handles', () => {
  const source = {
    ...newScreen('Source', 'shared-fixture'),
    nodes: {
      screen: {
        id: 'screen',
        kind: 'element' as const,
        tag: 'main' as const,
        children: ['answer'],
      },
      answer: { id: 'answer', kind: 'element' as const, tag: 'section' as const, children: [] },
    },
  };
  const graph = projectStructure(source);
  const before = JSON.stringify(graph);
  const view = filterPreprojectedStructure(graph, '', new Set());
  expect(view.nodes.map(({ id, data }) => [id, data.occurrence])).toEqual(
    graph.nodes.map(({ id, data }) => [id, data.occurrence]),
  );
  expect(structureConnectionEdges(view)).toEqual(structureConnectionEdges(graph));
  const root = view.nodes.find(({ data }) => data.sourceId === 'screen')!;
  const child = view.nodes.find(({ data }) => data.sourceId === 'answer')!;
  expect(structurePorts(view, root.id)).toMatchObject([{ id: 'out-contains', label: 'Contains' }]);
  expect(structurePorts(view, child.id)).toMatchObject([{ id: 'in-contains', label: 'Contains' }]);
  expect(
    filterPreprojectedStructure(graph, 'answer', new Set([root.id])).nodes.map(({ id }) => id),
  ).toEqual(expect.arrayContaining([root.id, child.id]));
  expect(
    filterPreprojectedStructure(graph, '', new Set([root.id])).nodes.map(({ id }) => id),
  ).not.toContain(child.id);
  expect(JSON.stringify(graph)).toBe(before);
});

it('keeps two declared application relationship names distinct across handles, wire grouping and trace', () => {
  const graph: StructureGraph = {
    nodes: ['workflow', 'resource', 'isolated'].map((id) => ({
      id,
      position: { x: 0, y: 0 },
      data: { kind: 'workflow', label: id },
    })),
    edges: ['Read booking', 'Reserve booking'].map((portLabel, index) => ({
      id: `edge-${index}`,
      source: 'workflow',
      target: 'resource',
      data: { kind: 'binding', path: 'source.evidence', portLabel },
    })),
  };
  const view = filterPreprojectedStructure(graph, '', new Set());
  const edges = structureConnectionEdges(view);
  expect(view.nodes.map(({ id }) => id)).toContain('isolated');
  expect(edges.map(({ sourceHandle }) => sourceHandle)).toEqual([
    'out-label-Read%20booking',
    'out-label-Reserve%20booking',
  ]);
  expect(edges.map(({ targetHandle }) => targetHandle)).toEqual([
    'in-label-Read%20booking',
    'in-label-Reserve%20booking',
  ]);
  expect(connectionGroup(edges, 'edge-1').map(({ id }) => id)).toEqual(['edge-1']);
  expect(selectionHighlight(edges, [{ kind: 'edge', id: 'edge-1' }])?.edges).toEqual(
    new Set(['edge-1']),
  );
});
