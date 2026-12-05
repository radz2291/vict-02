// @vitest-environment node
import { expect, it } from 'vitest';
import { compileProofPlan, proofApplication } from '$lib/application/definition';
import { startOperatorServing } from './operator-serving';

it('renders the privately mounted declaration through actual SvelteKit SSR over loopback', async () => {
  const changed = compileProofPlan({
    ...proofApplication,
    screens: proofApplication.screens.map((screen) => ({
      ...screen,
      layout: screen.layout?.map((region) =>
        region.name === 'main' ? { ...region, surfaces: [...region.surfaces].reverse() } : region,
      ),
    })),
  });
  const base = compileProofPlan();
  let current = base;
  const host = await startOperatorServing(() => current);
  try {
    const before = await host.read();
    expect(before.applicationVersion).toBe(base.applicationVersion);
    expect(before.surfaceIds).toContain('sa.summarize');
    expect(before.surfaceIds).toContain('sa.clear');
    expect(before.surfaceIds.indexOf('sa.summarize')).toBeGreaterThan(before.surfaceIds.indexOf('sa.clear'));
    current = changed;
    const after = await host.read();
    expect(after.applicationVersion).toBe(changed.applicationVersion);
    expect(after.applicationVersion).not.toBe(before.applicationVersion);
    expect(after.surfaceIds).toEqual([...before.surfaceIds].reverse());
  } finally {
    await host.close();
  }
}, 45000);
