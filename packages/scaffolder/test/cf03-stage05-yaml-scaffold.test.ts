import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { APPLICATION_PLAYBOOK_REQUEST } from '@victframework/application';
import { checked } from '../src/composite.js';
import {
  REQUIRED_PLATFORM_PACKAGES,
  SVELTEKIT_SQLITE_HOST_LANE,
  scaffoldVictHost,
} from '../src/index.js';

it('validates the exact installed YAML compiler, emits modular runnable source, and refuses overwrite or malformed authority', () => {
  const work = mkdtempSync(join(tmpdir(), 'vict-yaml-test-'));
  try {
    const targetDir = join(work, 'product');
    const platformDependencies = Object.fromEntries(
      [...REQUIRED_PLATFORM_PACKAGES, '@victframework/scaffolder'].map((p) => [p, '0.4.0-rc.1']),
    );
    const playbook = {
      schema: APPLICATION_PLAYBOOK_REQUEST,
      playbookId: 'routed-workspace',
      playbookVersion: '1',
      parameters: {
        name: 'Crew notes',
        appId: 'app.crew',
        revision: '1',
        pages: [
          {
            id: 'welcome',
            path: '/',
            title: 'Welcome',
            regions: [{ name: 'main', blocks: [{ kind: 'text', id: 'info', content: 'Welcome' }] }],
          },
          {
            id: 'register',
            path: '/register',
            title: 'Safety register',
            regions: [
              {
                name: 'main',
                blocks: [
                  {
                    kind: 'register',
                    id: 'sign-offs',
                    titleLabel: 'Sign-off',
                    caption: 'Crew record',
                  },
                ],
              },
            ],
          },
        ],
      },
    };
    const options = {
      targetDir,
      appName: 'Crew notes',
      platformDependencies,
      playbook,
      hostLane: SVELTEKIT_SQLITE_HOST_LANE,
      declaration: 'yaml' as const,
    };
    const missingPin = { ...platformDependencies };
    delete missingPin['@victframework/scaffolder'];
    expect(scaffoldVictHost({ ...options, platformDependencies: missingPin })).toEqual({
      status: 'refused',
      reason: 'YAML_COMPILER_NOT_PINNED',
    });
    expect(
      scaffoldVictHost({ ...options, playbook: { ...playbook, grants: ['operator'] } }),
    ).toEqual({ status: 'refused', reason: 'INVALID_REQUEST' });
    expect(existsSync(targetDir)).toBe(false);
    const { declaration: _explicitYaml, ...automatic } = options;
    expect(scaffoldVictHost(automatic)).toMatchObject({
      status: 'created',
      files: expect.arrayContaining([
        'app.yaml',
        'declarations/register.yaml',
        'declarations/welcome.yaml',
        'src/routes/api/act/+server.ts',
      ]),
    });
    expect(scaffoldVictHost(automatic).status).toBe('unchanged');
    expect(scaffoldVictHost(options).status).toBe('unchanged');

    const legacy = { ...automatic, targetDir: join(work, 'legacy') };
    expect(scaffoldVictHost({ ...legacy, declaration: 'ts' }).status).toBe('created');
    const definitionPath = join(legacy.targetDir, 'src/lib/application/definition.ts');
    const before = readFileSync(definitionPath, 'utf8');
    expect(scaffoldVictHost(legacy).status).toBe('unchanged');
    expect(readFileSync(definitionPath, 'utf8')).toBe(before);
    const incidental = join(legacy.targetDir, 'app.yaml');
    expect(existsSync(incidental)).toBe(false);
    writeFileSync(incidental, '# Owned by a different tool.\n');
    expect(scaffoldVictHost(legacy).status).toBe('unchanged');
    expect(readFileSync(definitionPath, 'utf8')).toBe(before);
    expect(readFileSync(incidental, 'utf8')).toBe('# Owned by a different tool.\n');

    const unqualified = {
      ...automatic, targetDir: join(work, 'unqualified'), platformDependencies: missingPin,
    };
    expect(scaffoldVictHost(unqualified).status).toBe('created');
    expect(existsSync(join(unqualified.targetDir, 'app.yaml'))).toBe(false);
    const C = checked(targetDir, {});
    expect(C.candidate.declaration.actions).toEqual([
      expect.objectContaining({ kind: 'query', id: 'q.register.sign-offs' }),
    ]);
    expect(C.candidate.resourceDefinitions[0]?.mutations).toBeUndefined();
    expect(C.sourceEvidence.files.map(({ file }) => file)).toEqual([
      'app.yaml',
      'declarations/welcome.yaml',
      'declarations/register.yaml',
    ]);
    const module = join(targetDir, 'declarations/register.yaml');
    expect(readFileSync(join(targetDir, 'src/lib/application/definition.ts'), 'utf8')).toContain(
      'export const grants: readonly string[] = [];',
    );
    writeFileSync(module, '# written by the owner\n');
    expect(scaffoldVictHost(options)).toMatchObject({
      status: 'conflict',
      conflicts: ['declarations/register.yaml'],
    });
    expect(readFileSync(module, 'utf8')).toBe('# written by the owner\n');
    const empty = join(work, 'empty');
    mkdirSync(empty);
    expect(scaffoldVictHost({ ...options, targetDir: empty, playbook: undefined })).toMatchObject({
      status: 'refused',
    });
    expect(existsSync(join(empty, 'app.yaml'))).toBe(false);
    const blocked = join(work, 'blocked');
    mkdirSync(join(blocked, 'app.yaml'), { recursive: true });
    expect(scaffoldVictHost({ ...automatic, targetDir: blocked })).toEqual({
      status: 'conflict', conflicts: ['app.yaml'],
    });
    expect(readdirSync(blocked)).toEqual(['app.yaml']);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
