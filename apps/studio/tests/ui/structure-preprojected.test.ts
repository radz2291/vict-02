// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import {
  PreprojectedStructureExplorer,
  projectStructure,
  structureId,
} from '@victframework/ui-structure-svelte';
import { newScreen } from '../../src/lib/designer/application.js';

let mounted: ReturnType<typeof mount> | undefined;
afterEach(async () => {
  if (mounted) await unmount(mounted);
  mounted = undefined;
  document.body.innerHTML = '';
});

async function settle() {
  flushSync();
  await tick();
  await tick();
}

function key(target: HTMLElement, value: string) {
  target.focus();
  target.dispatchEvent(
    new KeyboardEvent('keydown', { key: value, code: value, bubbles: true, cancelable: true }),
  );
}

it('mounts the Designer cards and selects a source occurrence and its named wire by keyboard without editing', async () => {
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
  const serialized = JSON.stringify(graph);
  const onSelectionChange = vi.fn();
  mounted = mount(PreprojectedStructureExplorer, {
    target: document.body,
    props: { graph, graphId: source.id, revision: source.revision, onSelectionChange },
  });
  await settle();

  const rootId = structureId(source.id, 'node', 'screen');
  const parent = document.querySelector<HTMLElement>(`.svelte-flow__node[data-id="${rootId}"]`)!;
  expect(parent.querySelector('.structured-source-node')).not.toBeNull();
  const socket = parent.querySelector<HTMLButtonElement>(
    '[data-port="out-contains"] .port-control',
  )!;
  expect(socket).not.toBeNull();
  expect(document.querySelector('.edit-handle')).toBeNull();

  key(parent, 'Enter');
  await settle();
  const rootOccurrence = graph.nodes.find(({ id }) => id === rootId)?.data.occurrence;
  expect(onSelectionChange).toHaveBeenLastCalledWith({
    kind: 'node',
    id: rootId,
    occurrence: rootOccurrence,
  });
  expect(parent.querySelector('.structured-source-node')?.classList.contains('traced')).toBe(true);

  key(socket, ' ');
  await settle();
  expect(onSelectionChange).toHaveBeenLastCalledWith({ kind: 'edge', id: graph.edges[0]?.id });
  expect(socket.getAttribute('aria-pressed')).toBe('true');
  key(socket, 'Escape');
  await settle();
  expect(onSelectionChange).toHaveBeenLastCalledWith(undefined);
  expect(socket.getAttribute('aria-pressed')).toBe('false');
  expect(JSON.stringify(graph)).toBe(serialized);
});
