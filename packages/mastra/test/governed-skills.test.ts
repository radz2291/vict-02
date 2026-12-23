import { MessageList } from '@mastra/core/agent/message-list';
import type { ProcessInputStepArgs } from '@mastra/core/processors';
import { describe, expect, it } from 'vitest';
import { openGovernedSkills, type GovernedSkillScope } from '../src/governed-skills.js';

const scope: GovernedSkillScope = {
  actorId: 'actor-a', workspaceId: 'workspace-a', threadId: 'thread-a',
  turnId: 'turn-a', agentProfileVersion: 'profile-a', activationVersion: 'activation-a',
};
const currentSkill = {
  name: 'fixture-builder', extensionId: 'fixture.builder', revision: 'revision-a',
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
      expect(Object.keys(tools).sort()).toEqual(['list_skills', 'load_skill', 'search_skills']);
      expect(list.getAllSystemMessages()).not.toContainEqual(expect.objectContaining({
        content: expect.stringContaining(currentSkill.instructions),
      }));
      const result = await tools.search_skills!.execute({ query: 'rehearsal log' }, {});
      expect(result).toMatchObject({ results: [{ name: currentSkill.name, description: currentSkill.description }] });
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
      expect(await tools.list_skills!.execute({})).toEqual(unavailable);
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

it.each([0, 1001])('lists all %i admitted entries without loading or exposing their contents', async count => {
  const skills = Array.from({ length: count }, (_, i) => ({
    ...currentSkill, name: 'fixture-' + i, description: 'Description ' + i,
  }));
  let budget = 1;
  const runtime = await openGovernedSkills({
    workspaceId: scope.workspaceId, admit: () => ({ scope, skills, stillCurrent: () => true }),
  }, scope, undefined, () => budget-- > 0);
  if (!runtime?.processor.processInputStep) throw new Error('Missing skill processor');
  const messageList = new MessageList();
  const step = (activeTools?: string[]) => runtime.processor.processInputStep!({
    messageList, stepNumber: 0, activeTools,
  } as ProcessInputStepArgs);
  const list = await (async () => {
    try {
      expect((await step(['search_skills']))?.tools).not.toHaveProperty('list_skills');
      const tools = (await step())?.tools;
      expect(tools).not.toHaveProperty('skill_read');
      const tool = tools?.list_skills as { execute(input: object): Promise<unknown> };
      expect(await tool.execute({})).toEqual({ total: count, skills: skills.map(skill => skill.name) });
      expect(await tool.execute({})).toEqual(unavailable);
      return tool;
    } finally {
      await runtime.close();
    }
  })();
  budget = 1;
  expect(await list.execute({})).toEqual(unavailable);
  expect(budget).toBe(1);
});

it('rejects ambiguous skill names', async () => {
  await expect(openGovernedSkills({
    workspaceId: scope.workspaceId,
    admit: () => ({ scope, skills: [currentSkill, currentSkill], stillCurrent: () => true }),
  }, scope)).rejects.toThrow('VICT_SKILL_INVALID_REGISTRATION');
});
