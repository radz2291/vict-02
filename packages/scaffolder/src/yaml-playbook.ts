import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { compileApplicationPlaybook } from '@victframework/application';
import { scaffold } from './composite.js';

type Expanded = Extract<ReturnType<typeof compileApplicationPlaybook>, { ok: true }>;

export const YAML_COMPILER_PACKAGE = '@victframework/scaffolder';

export const YAML_PLAYBOOK_LOADER = `import { checked } from '@victframework/scaffolder/composite';
import type { ApplicationDataAdapter } from '@victframework/application';
import type { CapabilityDefinition, Contract } from '@victframework/sdk';

// The YAML is the application. These trusted runtime registries remain empty;
// this read-only playbook does not add mutation or capability authority.
const compiled = checked(process.cwd(), {});
export const application = compiled.candidate.declaration;
export const resources = compiled.candidate.resourceDefinitions;
export const contracts: readonly Contract<unknown>[] = [];
export const capabilities: readonly CapabilityDefinition<unknown, unknown>[] = [];
export const capabilityEffects: readonly {
  readonly actionId: string;
  run(value: unknown, data: ApplicationDataAdapter): Promise<void>;
}[] = [];
export const grants: readonly string[] = [];
export const compileAppPlan = () => compiled.plan;
`;

export function yamlPlaybookScaffold(expanded: Expanded) {
  const { application } = expanded;
  const fragments = application.routes.map((route) => {
    const screen = application.screens.find((entry) => entry.id === route.screenId);
    if (!screen) throw Error('PLAYBOOK_YAML_SCREEN_UNAVAILABLE');
    const actionIds = new Set<string>();
    const viewIds = new Set<string>();
    for (const { surfaces } of screen.layout) {
      for (const surface of surfaces) {
        if (surface.role === 'table') {
          viewIds.add(surface.viewId);
          if (surface.queryActionId !== undefined) actionIds.add(surface.queryActionId);
        }
      }
    }
    const actions = application.actions.filter(({ id }) => actionIds.has(id));
    const views = (application.views ?? []).filter(({ viewId }) => viewIds.has(viewId));
    const resources = expanded.resources.filter(({ id }) =>
      views.some((view) => view.resourceId === id),
    );
    return [
      `declarations/${route.id}.yaml`,
      {
        id: route.id,
        routes: [route],
        screens: [screen],
        ...(actions.length ? { actions, views, resources } : {}),
      },
    ] as const;
  });
  const app = {
    format: 'vict-composite@1',
    app: { id: application.id, name: application.name, revision: application.revision },
    modules: fragments.map(([file]) => file),
  };
  const stage = mkdtempSync(join(tmpdir(), 'vict-playbook-yaml-'));
  try {
    const { created } = scaffold(stage, { app, fragments }, {});
    return {
      definition: YAML_PLAYBOOK_LOADER,
      additional: created.map((file) => [file, readFileSync(join(stage, file), 'utf8')] as const),
    };
  } finally {
    rmSync(stage, { recursive: true });
  }
}
