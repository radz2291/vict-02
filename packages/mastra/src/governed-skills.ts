import { SkillSearchProcessor, type Processor } from '@mastra/core/processors';
import { createSkill, InlineSkillSource } from '@mastra/core/skills';
import { createTool } from '@mastra/core/tools';
import { Workspace } from '@mastra/core/workspace';
import { z } from 'zod';

/** Server-derived identity. Nothing in a model's tool arguments selects this scope. */
export interface GovernedSkillScope {
  readonly actorId: string;
  readonly workspaceId: string;
  readonly threadId: string;
  readonly turnId: string;
  readonly agentProfileVersion: string;
  readonly activationVersion: string;
}

export interface GovernedSkill {
  readonly name: string;
  readonly extensionId: string;
  readonly revision: string;
  readonly description: string;
  readonly instructions: string;
  readonly references?: Readonly<Record<string, string>>;
}

export interface GovernedSkillAdmission {
  readonly scope: GovernedSkillScope;
  readonly skills: readonly GovernedSkill[];
  /** Recheck the admitted session and exact installed extension revisions. */
  stillCurrent(): boolean | Promise<boolean>;
}

/** Read-only host registration. The port cannot admit or run a VICT capability. */
export interface GovernedSkillPolicy {
  readonly workspaceId: string;
  admit(scope: GovernedSkillScope): GovernedSkillAdmission | undefined
    | Promise<GovernedSkillAdmission | undefined>;
}

export const governedSkillToolNames = ['list_skills', 'search_skills', 'load_skill', 'skill_read'] as const;
const names: ReadonlySet<string> = new Set(governedSkillToolNames);
const systemTag = 'vict-governed-skill-context';
const unavailable = Object.freeze({ error: true, code: 'VICT_SKILL_UNAVAILABLE' });

function nativeTool(value: unknown): { execute: (...args: unknown[]) => Promise<unknown> } {
  if (typeof value !== 'object' || value === null || !('execute' in value) ||
      typeof value.execute !== 'function') throw new Error('VICT_SKILL_NATIVE_TOOL_UNAVAILABLE');
  return value as ReturnType<typeof nativeTool>;
}

function hasOwnKey<T extends object>(obj: T, key: PropertyKey): key is keyof T {
  return Object.hasOwn(obj, key);
}

function checkedReference(path: string): boolean {
  return path.split('/').every(part => part !== '.' && part !== '..' &&
    part.length > 0 && !/[:\\\u0000-\u001f\u007f]/u.test(part));
}

/** One native processor per admitted turn. System context and reference contents
 * never enter the skill tool results that Mastra stores in conversation memory. */
export async function openGovernedSkills(
  policy: GovernedSkillPolicy,
  turn: Omit<GovernedSkillScope, 'workspaceId'>,
  signal?: AbortSignal,
  consumeToolCall: () => boolean = () => true,
) {
  const scope: GovernedSkillScope = Object.freeze({ ...turn, workspaceId: policy.workspaceId });
  if (signal?.aborted || Object.values(scope).some(value => typeof value !== 'string' || !value)) return;
  const admission = await policy.admit(scope);
  if (!admission || Object.keys(scope).some(key => hasOwnKey(scope, key) &&
      scope[key] !== admission.scope[key])) return;

  let closed = false;
  let revoked = false;
  const isCurrent = async () => {
    if (closed || revoked || signal?.aborted) return false;
    try {
      if (await admission.stillCurrent() && !closed && !revoked && !signal?.aborted) return true;
    } catch { /* Failed authorization also revokes the current turn. */ }
    revoked = true;
    return false;
  };
  if (!await isCurrent()) return;

  const admitted = new Map<string, { description: string; revision: string; references: ReadonlySet<string> }>();
  const inline = admission.skills.map(skill => {
    if (!skill.extensionId || !skill.revision || admitted.has(skill.name))
      throw new Error('VICT_SKILL_INVALID_REGISTRATION');
    const references = Object.entries(skill.references ?? {});
    if (references.some(([path, content]) => !checkedReference(path) || typeof content !== 'string'))
      throw new Error('VICT_SKILL_INVALID_REFERENCE');
    admitted.set(skill.name, {
      description: skill.description,
      revision: skill.revision,
      references: new Set(references.map(([path]) => path)),
    });
    return createSkill({
      name: skill.name, description: skill.description, instructions: skill.instructions,
      references: Object.fromEntries(references), 'user-invocable': false,
    });
  });
  const workspace = inline.length ? new Workspace({
    skills: inline.map(skill => 'inline/' + skill.name),
    skillSource: new InlineSkillSource(inline), bm25: true,
  }) : undefined;
  const native = workspace ? new SkillSearchProcessor({ workspace, ttl: 0, blockingRefresh: true }) : undefined;
  const loaded = new Set<string>();
  const references = new Map<string, string>();
  const list = createTool({
    id: 'list_skills',
    description: 'Return the total and all currently authorized skill names. Use search_skills for descriptions. Use this for inventory questions without a search query. Load a skill separately for instructions.',
    inputSchema: z.object({}).strict(),
    async execute() {
      if (!await isCurrent() || !consumeToolCall()) return unavailable;
      const skills = Array.from(admitted.keys());
      return await isCurrent() ? { total: skills.length, skills } : unavailable;
    },
  });
  const read = createTool({
    id: 'skill_read',
    description: 'Read a bundled reference for a loaded skill. Use the exact path relative to its references folder.',
    inputSchema: z.object({ skillName: z.string(), path: z.string() }).strict(),
    async execute({ skillName, path }) {
      if (!loaded.has(skillName) || !admitted.get(skillName)?.references.has(path) ||
          !await isCurrent() || !consumeToolCall()) return unavailable;
      const content = await workspace?.skills?.getReference(skillName, 'references/' + path);
      if (typeof content !== 'string' || !await isCurrent()) return unavailable;
      references.set(JSON.stringify([skillName, path]), content);
      return { read: true };
    },
  });

  const processor: Processor = {
    id: 'vict-governed-skills',
    providesSkillDiscovery: 'on-demand',
    async processInputStep(input) {
      const { messageList } = input;
      messageList.clearSystemMessages(systemTag);
      const existing = Object.fromEntries(Object.entries(input.tools ?? {}).filter(([key]) => !names.has(key)));
      if (!await isCurrent()) {
        native?.clearAllState();
        loaded.clear();
        references.clear();
        return { tools: existing };
      }
      const listEnabled = !input.activeTools || input.activeTools.includes('list_skills');
      if (!native) return { tools: listEnabled ? { ...existing, list_skills: list } : existing };
      // Let the native processor inject its own content, tagging it for exact
      // removal on the next step. Leave application/system messages alone.
      const messages = new Proxy(messageList, {
        get(target, name) {
          if (name === 'addSystem') return (content: Parameters<typeof target.addSystem>[0]) =>
            target.addSystem(content, systemTag);
          return Reflect.get(target, name, target);
        },
      });
      const { tools } = await native.processInputStep({ ...input, tools: existing, messageList: messages });
      if (!await isCurrent()) {
        messageList.clearSystemMessages(systemTag);
        native?.clearAllState();
        loaded.clear();
        references.clear();
        return { tools: existing };
      }
      for (const content of references.values()) messageList.addSystem(content, systemTag);
      const governedTools = { ...tools };
      if (listEnabled) governedTools.list_skills = list;
      if (tools?.search_skills) {
        const tool = nativeTool(tools.search_skills);
        const execute = tool.execute.bind(tool);
        tool.execute = async (...args) => {
          if (!await isCurrent() || !consumeToolCall()) return unavailable;
          const result = await execute(...args);
          if (!await isCurrent() || !result || typeof result !== 'object' ||
              !('results' in result) || !Array.isArray(result.results)) return unavailable;
          // Native search may echo the query in its message. Persist only
          // admitted metadata and scores, never arbitrary query/result text.
          const results = result.results.flatMap(entry => {
            const skill = typeof entry?.name === 'string' ? admitted.get(entry.name) : undefined;
            return skill && typeof entry.score === 'number' && Number.isFinite(entry.score)
              ? [{ name: entry.name, description: skill.description, score: entry.score }] : [];
          });
          return { results, message: results.length ? 'Load a matching skill by name.' : 'No eligible skill matched.' };
        };
      }
      if (tools?.load_skill) {
        const tool = nativeTool(tools.load_skill);
        const execute = tool.execute.bind(tool);
        tool.execute = async (...args) => {
          const input = args[0] as { skillName?: unknown } | null;
          const name = input?.skillName;
          const skill = typeof name === 'string' ? admitted.get(name) : undefined;
          if (typeof name !== 'string' || !skill || !await isCurrent() || !consumeToolCall()) return unavailable;
          const result = await execute(...args);
          if (!result || typeof result !== 'object' || !('success' in result) ||
              result.success !== true || !await isCurrent()) return unavailable;
          loaded.add(name);
          return { success: true, skillName: name, message: 'Loaded approved skill revision ' + skill.revision };
        };
      }
      if (loaded.size && (!input.activeTools || input.activeTools.includes('skill_read')))
        governedTools.skill_read = read;
      return { tools: governedTools };
    },
  };
  return {
    processor,
    async close() {
      closed = true;
      references.clear();
      loaded.clear();
      native?.dispose();
      await workspace?.destroy();
    },
  };
}
