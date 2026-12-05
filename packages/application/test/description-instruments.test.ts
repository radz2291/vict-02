import { describe, expect, it } from 'vitest';
import { compileProofPlan } from '../../../examples/application-proof/src/lib/application/definition.js';
import {
  projectApplicationDescription,
  readDescriptionBriefing,
  readDescriptionTrace,
} from '@victframework/application';
import type {
  ApplicationDescription,
  DescriptionEntity,
  DescriptionRelation,
} from '@victframework/sdk';
import { descriptionDigest } from '../src/description.js';

const base = projectApplicationDescription(compileProofPlan());
const wire = (a: ApplicationDescription) =>
  JSON.stringify({ ...a, structureDigest: descriptionDigest(a) });
const makeNode = (kind: DescriptionEntity['kind'], localId: string): DescriptionEntity => ({
  key: JSON.stringify([base.appId, kind, 'test', localId]),
  kind,
  localId,
  label: 'SYNTHETIC_PRIVATE_LABEL',
  explanation: 'SYNTHETIC_PRIVATE_EXPLANATION',
  evidence: [
    {
      fragmentKey: base.fragments[0]!.key,
      locator: 'SYNTHETIC_PRIVATE_LOCATOR',
      level: 'compiled',
    },
  ],
});
const [a, b, c, opaque, missing] = [
  makeNode('node', 'a'),
  makeNode('node', 'b'),
  makeNode('action', 'c'),
  makeNode('host-boundary', 'stop'),
  makeNode('unresolved', 'missing'),
] as const;
const relation = (
  from: DescriptionEntity,
  to: DescriptionEntity,
  order: number,
): DescriptionRelation => ({
  key: JSON.stringify(['invokes', from.key, to.key, null, null, null]),
  kind: 'invokes',
  from: from.key,
  to: to.key,
  order,
  explanation: 'SYNTHETIC_PRIVATE_EDGE',
  evidence: from.evidence,
});
const artifact = {
  ...base,
  entities: [a, b, c, opaque, missing],
  issues: [],
  coverage: base.coverage.map((x) => ({ area: x.area, status: 'unavailable' as const })),
  relations: [
    relation(a, b, 2),
    relation(a, c, 1),
    relation(c, a, 1),
    relation(c, opaque, 2),
    relation(opaque, missing, 1),
    relation(b, missing, 1),
  ],
};
describe('passive app instruments', () => {
  it('traces both directions without treating opaque or unresolved as transparent', () => {
    const down = readDescriptionTrace(wire(artifact), a.key, { direction: 'downstream' });
    expect(down.nodes.map((x) => x.localId)).toEqual(['a', 'c', 'b', 'stop', 'missing']);
    expect(down.edges.slice(0, 2).map((x) => x.order)).toEqual([1, 2]);
    expect(down.edges.some((x) => x.from === opaque.key)).toBe(false);
    expect(down.stops.map((x) => x.reason)).toEqual(['host-boundary', 'unresolved']);
    expect(down.truncation).toEqual([]);
    const up = readDescriptionTrace(wire(artifact), opaque.key, { direction: 'upstream' });
    expect(up.nodes.map((x) => x.localId)).toEqual(['stop']);
    const dependency = readDescriptionTrace(wire(artifact), c.key, { direction: 'upstream' });
    expect(dependency.nodes.map((x) => x.localId)).toEqual(['c', 'a']);
    expect(dependency.edges[0]?.from).toBe(a.key);
  });
  it('reports depth, node and edge bounds separately from coverage', () => {
    const depth = readDescriptionTrace(wire(artifact), a.key, {
      direction: 'downstream',
      depth: 0,
    });
    expect(depth.truncation).toEqual([{ key: a.key, reason: 'depth', omittedEdges: 2 }]);
    expect(depth.stops).toEqual([]);
    expect(
      readDescriptionTrace(wire(artifact), a.key, { direction: 'downstream', nodes: 1 })
        .truncation[0]?.reason,
    ).toBe('nodes');
    expect(
      readDescriptionTrace(wire(artifact), a.key, { direction: 'downstream', edges: 0 })
        .truncation[0]?.reason,
    ).toBe('edges');
    expect(() =>
      readDescriptionTrace(wire(artifact), a.key, { direction: 'downstream', nodes: 129 }),
    ).toThrow();
  });
  it('stays deterministic, reports source and suppresses raw strings and locators', () => {
    const reverse = {
      ...artifact,
      entities: [...artifact.entities].reverse(),
      relations: [...artifact.relations].reverse(),
    };
    const trace = (x: ApplicationDescription) =>
      readDescriptionTrace(wire(x), a.key, { direction: 'downstream' });
    expect(JSON.stringify(trace(artifact))).toEqual(JSON.stringify(trace(artifact)));
    const { source: firstSource, ...first } = trace(artifact);
    const { source: nextSource, ...next } = trace(reverse);
    expect(nextSource.structureDigest).not.toBe(firstSource.structureDigest);
    expect(JSON.stringify(first)).toEqual(JSON.stringify(next));
    const brief = readDescriptionBriefing(wire(artifact));
    expect(brief.source).toMatchObject({ origin: 'built', freshness: 'unknown' });
    expect(brief.coverage).toHaveLength(10);
    expect(brief.counts).toMatchObject({ node: 2, 'host-boundary': 1 });
    expect(JSON.stringify([brief, trace(artifact)])).not.toContain('SYNTHETIC_PRIVATE');
  });
  it('bounds the wire output and exposes byte truncation independently of node and edge counts', () => {
    const many = Array.from({ length: 125 }, (_, i) => makeNode('action', 'x'.repeat(184) + i));
    const root = makeNode('node', 'root' + 'x'.repeat(182));
    const broad = {
      ...artifact,
      entities: [root, ...many],
      relations: many.map((n, i) => relation(root, n, i)),
    };
    const result = readDescriptionTrace(wire(broad), root.key, {
      direction: 'downstream',
      nodes: 128,
      edges: 256,
    });
    expect(new TextEncoder().encode(JSON.stringify(result)).length).toBeLessThanOrEqual(
      result.limits.outputBytes,
    );
    expect(result.nodes.length).toBeLessThan(many.length + 1);
    expect(result.omittedByLimit.output).toBeGreaterThan(0);
    expect(result.omittedByLimit.nodes).toBe(0);
    expect(result.omittedByLimit.edges).toBe(0);
  });
  it('does not bless detached freshness or a dangling relation', () => {
    const installed = {
      ...artifact,
      snapshot: {
        ...artifact.snapshot,
        origin: 'installed' as const,
        freshness: 'current' as const,
        releaseVersion: 'hb1_fixture',
        deploymentRef: 'fixture',
        observedAt: '2026-12-05T00:00:00.000Z',
      },
    };
    expect(readDescriptionBriefing(wire(installed)).source.freshness).toBe('unknown');
    expect(() =>
      readDescriptionTrace(wire({ ...artifact, entities: [a, b, c, opaque] }), a.key, {
        direction: 'downstream',
      }),
    ).toThrow();
    expect(() =>
      readDescriptionTrace(wire(artifact), 'does-not-exist', { direction: 'upstream' }),
    ).toThrow();
  });
});
