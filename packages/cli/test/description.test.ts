import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { compileProofPlan } from '../../../examples/application-proof/src/lib/application/definition.js';
import { projectApplicationDescription } from '@victframework/application';
import { runVictCli } from '../src/cli.js';

describe('server-free description commands', () => {
  it('reads a real compiled artifact with no endpoint or credentials and rejects connection flags', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vict-read-'));
    const file = join(dir, 'proof.json');
    const artifact = projectApplicationDescription(compileProofPlan());
    const start = artifact.entities.find((x) => x.kind === 'action')!;
    const stdout = vi.fn(),
      stderr = vi.fn();
    const io = { stdout, stderr };
    try {
      writeFileSync(file, JSON.stringify(artifact));
      expect(await runVictCli(['briefing', file, '--json'], io)).toBe(0);
      expect(JSON.parse(stdout.mock.calls[0]![0])).toMatchObject({
        ok: true,
        command: 'briefing',
        data: { source: { origin: 'built', freshness: 'unknown' } },
      });
      expect(
        await runVictCli(['trace', file, start.key, 'upstream', '--depth', '1', '--json'], io),
      ).toBe(0);
      expect(JSON.parse(stdout.mock.calls[1]![0])).toMatchObject({
        ok: true,
        command: 'trace',
        data: { direction: 'upstream', limits: { depth: 1 } },
      });
      expect(
        await runVictCli(
          ['briefing', file, '--endpoint', 'https://invalid.example.test', '--json'],
          io,
        ),
      ).toBe(1);
      writeFileSync(file, '{"malformed":"SYNTHETIC_SECRET_CHECK"}');
      expect(await runVictCli(['briefing', file, '--json'], io)).toBe(4);
      expect(JSON.stringify(stdout.mock.calls)).not.toContain('SYNTHETIC_SECRET_CHECK');
      expect(stderr).not.toHaveBeenCalled();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it.each(['briefing', 'trace'])('does not echo malformed options for %s', async (command) => {
    const privateMarker = 'SYNTHETIC_PRIVATE_MARKER';
    for (const flags of [
      ['--' + privateMarker],
      ['--' + privateMarker, '--json'],
      ['--json', '--' + privateMarker],
      ['--depth', '--' + privateMarker, '--json'],
      ['--' + privateMarker, 'provided', '--file'],
    ]) {
      const stdout = vi.fn();
      const stderr = vi.fn();
      expect(await runVictCli([command, 'snapshot.json', ...flags], { stdout, stderr })).toBe(1);
      expect(JSON.stringify([stdout.mock.calls, stderr.mock.calls])).not.toContain(privateMarker);
      if (flags.includes('--json')) {
        expect(JSON.parse(stdout.mock.calls[0]![0])).toEqual({
          ok: false,
          command,
          error: 'INVALID_DESCRIPTION_ARGUMENTS',
        });
        expect(stderr).not.toHaveBeenCalled();
      } else {
        expect(stderr).toHaveBeenCalledWith('vict: INVALID_DESCRIPTION_ARGUMENTS');
      }
    }
  });
});
