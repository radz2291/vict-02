// @vitest-environment node
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { proofDefinitionWithSummarizeBinding } from '$lib/application/definition';
import { startStage3Governance, readStage3Action, stage3Input } from './cf02-stage3-governance';
import { startSummarizeBrowser } from './cf02-stage3-browser.mjs';

const executable = process.env.CF02_BROWSER_EXECUTABLE;
const evidence = process.env.CF02_STAGE3_EVIDENCE;
const oldSummary = 'hello (5 chars)';
const newSummary = 'HELLO';

function identity(value: {releaseVersion:string;activationVersion:string}) {
  return {releaseVersion:value.releaseVersion,activationVersion:value.activationVersion};
}

it.skipIf(!executable)('CF02 S3: the normal Summarize button executes only the selected readable binding', async () => {
  const declarationA = proofDefinitionWithSummarizeBinding('1');
  const declarationB = proofDefinitionWithSummarizeBinding('2');
  const bindingA = declarationA.actions.find((action) => action.id === 'act.summarize');
  const bindingB = declarationB.actions.find((action) => action.id === 'act.summarize');
  assert.ok(bindingA?.kind === 'capability' && bindingB?.kind === 'capability');
  expect(bindingA.capabilityRevision).toBe('1');
  expect(bindingB.capabilityRevision).toBe('2');
  expect(declarationB).toEqual({
    ...declarationA,
    actions: declarationA.actions.map((action) => action.id === bindingA.id
      ? { ...action, capabilityRevision: '2' } : action),
  });
  const browser = await startSummarizeBrowser(executable);
  const observations: object[] = [];
  const f = await startStage3Governance().catch(async (error) => { await browser.close(); throw error; });
  const screenshot = (file?: string) => file && evidence ? join(evidence,file + '.png') : undefined;
  let originalUi: unknown;

  async function click(phase: string, url: string, expected: string, binding: ReturnType<typeof identity>, file?: string) {
    const seen = await browser.summarize({url, input:stage3Input, expected, screenshot:screenshot(file)});
    const header = (key: string) => Object.entries(seen.headers)
      .find(([name]) => name.toLowerCase() === 'x-fixture-' + key)?.[1];
    expect(header('release-version')).toBe(binding.releaseVersion);
    expect(header('activation-version')).toBe(binding.activationVersion);
    originalUi ??= seen.ui;
    expect(seen.ui).toEqual(originalUi);
    observations.push({phase,...binding,ui:seen.ui,posted:seen.posted,output:seen.output});
  }

  let gate: ReturnType<typeof f.holdNextActiveAction> | undefined;
  let inFlight: ReturnType<typeof readStage3Action> | undefined;
  try {
    const before = await f.state();
    const active = identity(before);
    await click('Active A', f.activeUrl, oldSummary, active, '01-active-before');
    await expect(f.prepareCandidate('uninstalled')).rejects.toThrow(/BINDING_UNAVAILABLE/);
    const invalid = await f.propose({targetRelease:'v1_' + 'f'.repeat(64)});
    const invalidValidation = await f.check(invalid,'validation');
    expect(invalidValidation.outcome).not.toBe('passed');
    await expect(f.commit(invalid)).rejects.toBeTruthy();
    const unchangedAfterInvalid = await f.state();
    expect(identity(unchangedAfterInvalid)).toEqual(active);
    expect(unchangedAfterInvalid.selectionRevision).toBe(before.selectionRevision);
    expect(unchangedAfterInvalid.selectionCount).toBe(before.selectionCount);
    await click('After bad binding refusal',f.activeUrl,oldSummary,active);

    const staged = await f.prepareCandidate('2');
    const next = identity(staged.host);
    expect(next.releaseVersion).not.toBe(active.releaseVersion);
    expect(next.activationVersion).not.toBe(active.activationVersion);
    expect(staged.plan.applicationVersion).not.toBe(before.planVersion);
    expect(staged.plan.routes).toEqual(f.initial.plan.routes);
    const change = await f.propose();
    const validation = await f.check(change,'validation');
    expect(validation.outcome).toBe('passed');
    await click('Exact private candidate B before approval',f.previewUrl,newSummary,next,'02-candidate-before-approval');
    const simulation = await f.check(change,'simulation');
    expect(simulation.outcome).toBe('passed');
    const afterSimulation = await f.state();
    expect(afterSimulation.previewObservation).toMatchObject({ ...next, summary:newSummary });
    expect(afterSimulation.selectionRevision).toBe(before.selectionRevision);
    await expect(f.approve(change,{asAuthor:true})).rejects.toMatchObject({code:'VICT_ACTOR_SCOPE_DENIED'});
    await expect(f.commit(change)).rejects.toMatchObject({code:'VICT_CONTROL_CHANGESET_NOT_APPROVED'});
    await click('A stays active while B awaits approval',f.activeUrl,oldSummary,active,'03-active-before-approval');
    await f.approve(change);
    await click('Approval alone still serves A',f.activeUrl,oldSummary,active);

    gate = f.holdNextActiveAction();
    inFlight = readStage3Action(f.activeUrl);
    void inFlight.catch(() => {});
    expect(identity(await gate.admitted)).toEqual(active);
    await f.commit(change);
    const after = await f.state();
    expect(identity(after)).toEqual(next);
    expect(after.selectionRevision).toBe(before.selectionRevision + 1);
    expect(after.selectionCount).toBe(before.selectionCount + 1);
    expect(after.activeGeneration).not.toBe(before.activeGeneration);
    await click('Same normal button after B selection',f.activeUrl,newSummary,next,'04-active-after');
    gate.release();
    const old = await inFlight;
    expect(old).toMatchObject({...active,result:{ok:true,value:{summary:oldSummary}}});

    if (evidence) {
      const record = {
        scope:'CF02 Stage 3, revision 13, disposable Summarize only',
        declarationOnlyChange:{before:bindingA,after:bindingB},
        before:{...active,applicationVersion:before.planVersion,selectionRevision:before.selectionRevision},
        after:{...next,applicationVersion:after.planVersion,selectionRevision:after.selectionRevision},
        rejected:{missingBinding:true,unpublishedReleaseValidation:invalidValidation.outcome,unapprovedSelection:true,selfApproval:true},
        candidate:{validation,simulation,observation:afterSimulation.previewObservation},
        admittedACompletedAfterSelectingB:old,
        browser:observations,
      };
      await writeFile(join(evidence,'browser-proof.json'),JSON.stringify(record,null,2)+'\n');
    }
  } finally {
    gate?.release();
    await inFlight?.catch(() => {});
    try { await browser.close(); } finally { await f.close(); }
  }
}, 180_000);
