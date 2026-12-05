import { createHash } from 'node:crypto';

/** Private operational state, never an event, export, or user-facing record. */
export interface RuntimeStoreSnapshot {
  readonly schema: 'vict.runtime-store-snapshot@1';
  readonly kind: string;
  readonly payload: string;
  readonly sha256: string;
}

type Collection = Map<string, unknown> | unknown[];
type State = Record<string, Collection>;

function invalid(): never {
  throw new Error(
    'VICT_STORE_SNAPSHOT_INVALID: the operational snapshot is malformed or incompatible.',
  );
}

// A tagged tree avoids collisions with application values that happen to contain
// "$map"/"type" fields. Map keys, undefined, and insertion order survive restart.
function encode(value: unknown, ancestors = new Set<object>(), depth = 0): unknown {
  if (depth > 128) invalid();
  if (value === undefined) return ['undefined'];
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return ['value', value];
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) invalid();
    return ['value', value];
  }
  if (typeof value !== 'object' || ancestors.has(value)) invalid();
  ancestors.add(value);
  let encoded: unknown;
  if (value instanceof Map) {
    encoded = [
      'map',
      [...value].map(([key, item]) => {
        if (typeof key !== 'string') invalid();
        return [key, encode(item, ancestors, depth + 1)];
      }),
    ];
  } else if (Array.isArray(value)) {
    encoded = ['array', value.map((item) => encode(item, ancestors, depth + 1))];
  } else {
    if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
      invalid();
    encoded = [
      'object',
      Object.entries(value).map(([key, item]) => [key, encode(item, ancestors, depth + 1)]),
    ];
  }
  ancestors.delete(value);
  return encoded;
}

function decode(node: unknown, depth = 0): unknown {
  if (depth > 128 || !Array.isArray(node)) invalid();
  const [tag, value] = node;
  if (tag === 'undefined' && node.length === 1) return undefined;
  if (
    tag === 'value' &&
    node.length === 2 &&
    (value === null ||
      typeof value === 'string' ||
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value)))
  )
    return value;
  if (node.length !== 2 || !Array.isArray(value)) invalid();
  if (tag === 'array') return value.map((item) => decode(item, depth + 1));
  if (tag !== 'map' && tag !== 'object') invalid();
  const seen = new Set<string>();
  const pairs: [string, unknown][] = value.map((pair) => {
    if (
      !Array.isArray(pair) ||
      pair.length !== 2 ||
      typeof pair[0] !== 'string' ||
      seen.has(pair[0])
    )
      invalid();
    seen.add(pair[0]);
    return [pair[0], decode(pair[1], depth + 1)];
  });
  return tag === 'map' ? new Map(pairs) : Object.fromEntries(pairs);
}

export function captureRuntimeStoreSnapshot(kind: string, state: State): RuntimeStoreSnapshot {
  const payload = JSON.stringify(encode(state));
  return Object.freeze({
    schema: 'vict.runtime-store-snapshot@1',
    kind,
    payload,
    sha256: createHash('sha256').update(kind).update('\0').update(payload).digest('hex'),
  });
}

/** Restore only into already declared collection slots; schema/kind/digest fail closed. */
export function restoreRuntimeStoreSnapshot(
  snapshot: RuntimeStoreSnapshot | undefined,
  kind: string,
  targets: State,
): void {
  if (snapshot === undefined) return;
  if (snapshot === null || typeof snapshot !== 'object') invalid();
  if (
    snapshot.schema !== 'vict.runtime-store-snapshot@1' ||
    snapshot.kind !== kind ||
    typeof snapshot.payload !== 'string' ||
    snapshot.payload.length > 32 * 1024 * 1024 ||
    snapshot.sha256 !==
      createHash('sha256').update(kind).update('\0').update(snapshot.payload).digest('hex')
  )
    invalid();
  let state: unknown;
  try {
    state = decode(JSON.parse(snapshot.payload));
  } catch {
    invalid();
  }
  if (!state || typeof state !== 'object' || Array.isArray(state) || state instanceof Map)
    invalid();
  const record = state as Record<string, unknown>;
  if (Object.keys(record).sort().join('\0') !== Object.keys(targets).sort().join('\0')) invalid();
  for (const [key, target] of Object.entries(targets)) {
    const source = record[key];
    if (target instanceof Map) {
      if (!(source instanceof Map)) invalid();
      target.clear();
      for (const [id, item] of source) target.set(id, item);
    } else {
      if (!Array.isArray(source)) invalid();
      target.length = 0;
      for (const item of source) target.push(item);
    }
  }
}
