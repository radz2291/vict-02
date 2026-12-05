import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { readDescriptionBriefing, readDescriptionTrace } from '@victframework/application';
import type { VictCliIo } from './cli.js';

const MAX_BYTES = 16_000_000;
function readSnapshot(path: string) {
  if (/^(?:\\\\|\/\/)/u.test(path) || /^(?:[a-z]+:)?\/\//iu.test(path)) throw Error('not local');
  if (!lstatSync(path).isFile()) throw Error('not a regular file');
  const handle = openSync(
    path,
    constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const info = fstatSync(handle);
    if (!info.isFile() || info.size > MAX_BYTES) throw Error('not a bounded file');
    const bytes = Buffer.alloc(info.size + 1);
    let count = 0;
    while (count < bytes.length) {
      const n = readSync(handle, bytes, count, bytes.length - count, null);
      if (!n) break;
      count += n;
    }
    if (count !== info.size) throw Error('file changed');
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, count));
  } finally {
    closeSync(handle);
  }
}

export function runDescriptionCommand(
  command: 'briefing' | 'trace',
  args: readonly string[],
  flags: Readonly<Record<string, string>>,
  file: string | undefined,
  io: VictCliIo,
  jsonOut: boolean,
) {
  const [path, start, direction] = args;
  const allowed = command === 'trace' ? ['depth', 'nodes', 'edges'] : [];
  const bad = (msg: string) => {
    if (jsonOut) io.stdout(JSON.stringify({ ok: false, command, error: msg }));
    else io.stderr('vict: ' + msg);
    return 1;
  };
  if (
    !path ||
    file !== undefined ||
    Object.keys(flags).some((k) => !allowed.includes(k)) ||
    (command === 'briefing'
      ? args.length !== 1
      : args.length !== 3 || !start || (direction !== 'upstream' && direction !== 'downstream'))
  )
    return bad('INVALID_DESCRIPTION_ARGUMENTS');
  const integer = (key: string) => {
    const value = flags[key];
    if (value === undefined) return undefined;
    if (!/^(?:0|[1-9][0-9]{0,2})$/u.test(value)) throw Error('invalid limit');
    return Number(value);
  };
  try {
    const input = readSnapshot(path);
    const data =
      command === 'briefing'
        ? readDescriptionBriefing(input)
        : readDescriptionTrace(input, start!, {
            direction: direction as 'upstream' | 'downstream',
            depth: integer('depth'),
            nodes: integer('nodes'),
            edges: integer('edges'),
          });
    if (jsonOut) io.stdout(JSON.stringify({ ok: true, command, data }));
    else if ('entryPoints' in data) {
      io.stdout(
        data.source.appId +
          ' ' +
          data.source.origin +
          ' (' +
          data.source.freshness +
          ') ' +
          data.source.appVersion,
      );
      for (const v of data.coverage)
        io.stdout(v.area + ': ' + v.status + (v.reasonCode ? ' [' + v.reasonCode + ']' : ''));
      for (const n of data.entryPoints) io.stdout(n.kind + ' ' + n.localId + ' ' + n.key);
      if (data.additionalEntryPoints) io.stdout('More entries: ' + data.additionalEntryPoints);
    } else {
      io.stdout(
        data.source.appId +
          ' ' +
          data.direction +
          ' declared relationships (' +
          data.source.freshness +
          ')',
      );
      for (const n of data.nodes) io.stdout(n.kind + ' ' + n.localId + ' ' + n.key);
      for (const e of data.edges)
        io.stdout(
          e.from +
            ' ' +
            e.kind +
            ' ' +
            e.to +
            (e.order === undefined ? '' : ' [order ' + e.order + ']'),
        );
      for (const stop of data.stops) io.stdout('Coverage stop: ' + stop.reason + ' ' + stop.key);
      for (const [reason, count] of Object.entries(data.omittedByLimit))
        if (count) io.stdout('Omitted by ' + reason + ': ' + count);
      for (const t of data.truncation)
        io.stdout('Limit: ' + t.reason + ' ' + t.key + ' (' + t.omittedEdges + ' omitted links)');
      if (data.additionalTruncationSites || data.additionalStops)
        io.stdout(
          'Additional omitted frontiers: ' +
            (data.additionalTruncationSites + data.additionalStops),
        );
    }
    return 0;
  } catch {
    // Never echo untrusted snapshot input, path, flags or underlying exceptions.
    if (jsonOut)
      io.stdout(
        JSON.stringify({ ok: false, command, error: 'DESCRIPTION_UNAVAILABLE_OR_INVALID' }),
      );
    else io.stderr('vict: cannot read or validate this description or trace.');
    return 4;
  }
}
