// @vitest-environment node
import { expect, it } from 'vitest';
import { readStage3Action, startStage3Governance } from './cf02-stage3-governance';

it('governs an exact binding change with running preview evidence and pins admitted requests', async () => {
  const f = await startStage3Governance();
  try {
    const original = await f.state();
    expect(original.selectionCount).toBe(1);
    const baseline = await readStage3Action(f.activeUrl);
    expect(baseline).toMatchObject({ result: { ok: true, value: { summary: 'hello (5 chars)' } } });
    expect(baseline.releaseVersion).toBe(original.releaseVersion);

    await expect(f.prepareCandidate('missing')).rejects.toThrow('PROOF_SUMMARIZE_BINDING_UNAVAILABLE');
    expect(await readStage3Action(f.activeUrl)).toEqual(baseline);
    expect((await f.state()).selectionCount).toBe(1);

    const next = await f.prepareCandidate('2');
    const preview = await readStage3Action(f.previewUrl);
    expect(preview).toMatchObject({
      result: { ok: true, value: { summary: 'HELLO' } },
      releaseVersion: next.host.releaseVersion,
      activationVersion: next.host.activationVersion,
    });
    expect(await readStage3Action(f.activeUrl)).toEqual(baseline);

    const wrong = await f.propose({ targetRelease: original.releaseVersion });
    expect((await f.check(wrong, 'simulation')).outcome).toBe('blocked');
    const id = await f.propose();
    expect((await f.check(id, 'validation')).outcome).toBe('passed');
    expect((await f.check(id, 'simulation')).outcome).toBe('passed');
    await expect(f.approve(id, { asAuthor: true })).rejects.toMatchObject({ code: 'VICT_ACTOR_SCOPE_DENIED' });
    await expect(f.commit(id, 'stage3-unapproved')).rejects.toMatchObject({ code: 'VICT_CONTROL_CHANGESET_NOT_APPROVED' });
    expect(await readStage3Action(f.activeUrl)).toEqual(baseline);
    await f.approve(id);

    const held = f.holdNextActiveAction();
    const pending = readStage3Action(f.activeUrl);
    try {
      expect(await held.admitted).toEqual({
        releaseVersion: original.releaseVersion, activationVersion: original.activationVersion,
      });
      await f.commit(id, 'stage3-approved');
      await f.commit(id, 'stage3-approved');
      expect(await readStage3Action(f.activeUrl)).toEqual(preview);
    } finally {
      held.release();
      expect(await pending).toEqual(baseline);
    }
    const installed = await f.state();
    expect(installed).toMatchObject({
      releaseVersion: next.host.releaseVersion,
      activationVersion: next.host.activationVersion,
      selectionCount: 2,
      selectionRevision: original.selectionRevision + 1,
      previewObservation: { releaseVersion: next.host.releaseVersion, summary: 'HELLO' },
      inspect: { ok: true, artifact: { snapshot: { releaseVersion: next.host.releaseVersion } } },
    });
  } finally {
    await f.close();
  }
}, 65_000);
