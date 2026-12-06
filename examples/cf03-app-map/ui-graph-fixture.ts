// Real VICT UI source for a miniature edit workspace. No handler, workflow or run is declared.
import {
  compileUiDocument,
  defaultSemanticElementCatalog,
  type UiDocument,
} from '@victframework/ui';
import { flowAuthoringDescriptors } from '@victframework/ui-flow-svelte/authoring';
import {
  compactStructure,
  filterStructure,
  projectStructure,
  structureNodePresentation,
} from '@victframework/ui-structure-svelte';

const literal = <T extends string | number | boolean>(value: T) => ({
  type: 'literal' as const,
  value,
});
export const uiDocument: UiDocument = {
  schema: 'vict.ui-document@1',
  id: 'edit-plan',
  revision: '1',
  root: 'root',
  nodes: {
    root: { kind: 'element', id: 'root', tag: 'main', children: ['title', 'canvas'] },
    title: { kind: 'element', id: 'title', tag: 'h1', children: ['caption'] },
    caption: { kind: 'text', id: 'caption', content: literal('Edit plan') },
    canvas: {
      kind: 'component',
      id: 'canvas',
      definitionId: 'vict.flow.canvas',
      revision: '1',
      props: { height: literal(380), controls: literal(false) },
      slots: { nodes: { name: 'nodes', children: ['source', 'grade', 'output'] } },
    },
    ...Object.fromEntries(
      ['Source', 'Grade', 'Output'].map((label, index) => [
        label.toLowerCase(),
        {
          kind: 'component',
          id: label.toLowerCase(),
          definitionId: 'vict.flow.node',
          revision: '1',
          props: {
            id: literal(label.toLowerCase()),
            label: literal(label),
            x: literal(320 * index),
            y: literal(32),
          },
        },
      ]),
    ),
  },
  componentDefinitions: {},
  styleSources: {},
  tokens: {},
  conditions: {},
  assets: {},
  localState: {},
};
export const descriptors = flowAuthoringDescriptors;
export const graphCompilation = compileUiDocument(
  uiDocument,
  defaultSemanticElementCatalog(),
  descriptors,
);
export const context = {
  descriptors,
  ...(graphCompilation.ok ? { plan: graphCompilation.plan } : {}),
};
const projected = compactStructure(
  filterStructure(projectStructure(uiDocument, context), { definitions: false, bindings: true }),
  uiDocument,
);
export const uiGraph = {
  nodes: projected.nodes.map((node) => ({
    ...node,
    data: structureNodePresentation(uiDocument, node.data, context),
  })),
  edges: projected.edges,
};
