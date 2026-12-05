import type { DescriptionActivationFacts, DescriptionOutcome } from '@victframework/sdk';
import type { ActivationCatalog, ActivationManifest } from './store-types.js';

const bad = (): never => {
  throw new Error('INVALID_EVIDENCE');
};
const id = (value: unknown): string =>
  typeof value === 'string' &&
  /^[A-Za-z0-9_:@.-]{1,192}$/u.test(value) &&
  value !== '.' &&
  value !== '..'
    ? value
    : bad();
const obj = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : bad();
const array = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : bad());
async function readActivation(
  catalog: Pick<ActivationCatalog, 'get'>,
  activationVersion: string,
): Promise<DescriptionActivationFacts | undefined> {
  const saved = await catalog.get(activationVersion);
  if (!saved) return undefined;
  const parsed = JSON.parse(saved.canonicalManifest) as ActivationManifest;
  if (
    parsed.activationVersion !== activationVersion ||
    saved.activationVersion !== activationVersion ||
    parsed.graphId !== saved.graphId ||
    parsed.graphVersion !== saved.graphVersion
  )
    return bad();
  const graph = obj(parsed.graph);
  if (graph.id !== saved.graphId) return bad();
  return {
    graphId: id(saved.graphId),
    activationVersion: id(saved.activationVersion),
    graphVersion: id(saved.graphVersion),
    entry: id(graph.entry),
    nodes: array(graph.nodes).map((input) => {
      const node = obj(input);
      return {
        id: id(node.id),
        ...(typeof node.capability === 'string' ? { capability: id(node.capability) } : {}),
      };
    }),
    edges: array(graph.edges).map((input) => {
      const edge = obj(input);
      const kind = edge.kind ?? 'success';
      if (
        kind !== 'success' &&
        kind !== 'error' &&
        kind !== 'route' &&
        kind !== 'branch' &&
        kind !== 'timeout'
      )
        return bad();
      const outcome: DescriptionOutcome = {
        kind,
        ...(edge.key === null || edge.key === undefined ? {} : { key: id(edge.key) }),
      };
      return { from: id(edge.from), to: id(edge.to), outcome };
    }),
    bindings: parsed.bindings.map((binding) => ({
      id: id(binding.capability),
      revision: id(binding.revision),
    })),
  };
}

async function readDefault(
  catalog: Pick<ActivationCatalog, 'getSelection'>,
  graphId: string,
): Promise<
  { state: 'unknown' } | { state: 'selected'; activationVersion: string; revision: string }
> {
  const selected = await catalog.getSelection(graphId);
  // Existing catalog cannot stamp absence; lack of a row is not verified none.
  if (!selected) return { state: 'unknown' };
  if (
    selected.graphId !== graphId ||
    !Number.isSafeInteger(selected.selectionRevision) ||
    selected.selectionRevision < 1
  )
    return bad();
  return {
    state: 'selected',
    activationVersion: id(selected.activationVersion),
    revision: String(selected.selectionRevision),
  };
}

/** Keep storage diagnostics and JSON parser snippets out of the public adapter. */
export async function readDescriptionActivation(
  catalog: Pick<ActivationCatalog, 'get'>,
  activationVersion: string,
): Promise<DescriptionActivationFacts | undefined> {
  try {
    return await readActivation(catalog, activationVersion);
  } catch {
    return bad();
  }
}
export async function readDescriptionDefault(
  catalog: Pick<ActivationCatalog, 'getSelection'>,
  graphId: string,
): ReturnType<typeof readDefault> {
  try {
    return await readDefault(catalog, graphId);
  } catch {
    return bad();
  }
}
