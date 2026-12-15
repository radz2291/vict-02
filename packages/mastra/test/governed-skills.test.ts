import { MessageList } from '@mastra/core/agent/message-list';
import type { ProcessInputStepArgs } from '@mastra/core/processors';
import { describe, expect, it } from 'vitest';
import { openGovernedSkills, type GovernedSkillScope } from '../src/governed-skills.js';

const scope: GovernedSkillScope = {
  actorId: 'actor-a', workspaceId: 'workspace-a', threadId: 'thread-a',
  turnId: 'turn-a', agentProfileVersion: 'profile-a', activationVersion: 'activation-a',
};
const currentSkill = {
  name: 'fixture-rehearsal', extensionId: 'fixture.rehearsal', revision: 'revision-a',
  description: 'Build a fictional rehearsal log.',
  instructions: 'Build a fictional rehearsal log. FIXTURE_SKILL_REVISION_A',
  references: { 'workflow.md': 'FIXTURE_REFERENCE_A' },
};
const unavailable = { error: true, code: 'VICT_SKILL_UNAVAILABLE' };

describe('governed Mastra skills', () => {
  it.each(Object.keys(scope) as (keyof GovernedSkillScope)[])('refuses an admission for another %s', async key => {
    const runtime = await openGovernedSkills({
      workspaceId: scope.workspaceId,
      admit: () => ({ scope: { ...scope, [key]: 'unrelated' }, skills: [currentSkill], stillCurrent: () => true }),
    }, scope);
    expect(runtime).toBeUndefined();
  });

  it('uses native search and loading, scopes reference context, and revokes warm steps', async () => {
    let revision = currentSkill.revision;
    const policy = {
      workspaceId: scope.workspaceId,
      admit: (request: GovernedSkillScope) => {
        const selected = {
          ...currentSkill, revision,
          instructions: revision === currentSkill.revision ? currentSkill.instructions : 'FIXTURE_SKILL_REVISION_B',
        };
        return { scope: request, skills: [selected], stillCurrent: () => revision === selected.revision };
      },
    };
    const runtime = await openGovernedSkills(policy, scope);
    expect(runtime).toBeDefined();
    if (!runtime?.processor.processInputStep) throw new Error('Missing skill processor');
    const list = new MessageList();
    list.addSystem('existing application instructions');
    const process = async (stepNumber: number, tools: Record<string, unknown> = {}) => {
      const output = await runtime.processor.processInputStep?.({
        messageList: list, stepNumber, tools,
      } as ProcessInputStepArgs);
      return output?.tools as Record<string, { execute(arg: object, context?: object): Promise<unknown> }>;
    };
    try {
      const tools = await process(0);
      expect(Object.keys(tools).sort()).toEqual(['load_skill', 'search_skills']);
      expect(list.getAllSystemMessages()).not.toContainEqual(expect.objectContaining({
        content: expect.stringContaining(currentSkill.instructions),
      }));
      const result = await tools.search_skills!.execute({ query: 'rehearsal log' }, {});
      expect(result).toMatchObject({ results: [{ name: currentSkill.name }] });
      expect(await tools.search_skills!.execute({ query: 'qzxjvxywfictionalcanary' }, {}))
        .toEqual({ results: [], message: 'No eligible skill matched.' });
      expect(await tools.load_skill!.execute({ skillName: 'missing' }, {})).toEqual(unavailable);
      expect(await tools.load_skill!.execute({ skillName: currentSkill.name }, {}))
        .toMatchObject({ success: true, message: expect.stringContaining(currentSkill.revision) });
      const loaded = await process(1, tools);
      expect(JSON.stringify(list.getAllSystemMessages())).toContain(currentSkill.instructions);
      expect(await loaded.skill_read!.execute({ skillName: currentSkill.name, path: '../workflow.md' }, {}))
        .toEqual(unavailable);
      expect(await loaded.skill_read!.execute({ skillName: currentSkill.name, path: 'workflow.md' }, {}))
        .toEqual({ read: true });
      await process(2, loaded);
      expect(JSON.stringify(list.getAllSystemMessages())).toContain(currentSkill.references['workflow.md']);
      revision = 'revision-b';
      expect(await tools.search_skills!.execute({ query: 'rehearsal log' }, {})).toEqual(unavailable);
      expect(await tools.load_skill!.execute({ skillName: currentSkill.name }, {})).toEqual(unavailable);
      expect(await loaded.skill_read!.execute({ skillName: currentSkill.name, path: 'workflow.md' }, {}))
        .toEqual(unavailable);
      expect(await process(3, loaded)).toEqual({});
      expect(list.getAllSystemMessages()).toEqual([{ role: 'system', content: 'existing application instructions' }]);
      revision = currentSkill.revision;
      expect(await tools.load_skill!.execute({ skillName: currentSkill.name }, {})).toEqual(unavailable);
      revision = 'revision-b';
    } finally {
      await runtime.close();
    }

    const next = await openGovernedSkills(policy, { ...scope, turnId: 'turn-b' });
    try {
      await next?.processor.processInputStep?.({ messageList: list, stepNumber: 0 } as ProcessInputStepArgs);
      expect(JSON.stringify(list.getAllSystemMessages())).not.toContain('FIXTURE_SKILL_REVISION_');
    } finally {
      await next?.close();
    }
  });
});
