/** Optional canonical UI-source explorer. No execution or persistence authority. */
export { default as StructureExplorer } from './StructureView.svelte';
export { default as PreprojectedStructureExplorer } from './PreprojectedStructureExplorer.svelte';
export type { PreprojectedStructureProps } from './preprojected-structure.js';
export { default as StructureSourceNode } from './StructuredSourceNode.svelte';
export { default as StructureRelationEdge } from './StructureEdge.svelte';
export * from './structure.js';
export * from './structure-semantics.js';
export * from './structure-behavior.js';
export * from './structure-connections.js';
export * from './structure-trace.js';
export * from './structure-edge-geometry.js';
export * from './structure-placement.js';
export * from './workspace-selection.js';
export * from './contracts.js';
export * from './presentation.js';
