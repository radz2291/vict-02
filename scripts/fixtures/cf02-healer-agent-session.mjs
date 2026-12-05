import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { runVictCli } from '@victframework/cli';
import { withFixtureDatabase } from './cf02-healer-worker.mjs';
import { withInstalledFixture } from './cf02-healer-integrated.mjs';

const [sourceArchive, dependencyHost, pgBin, scratchParent] = process.argv.slice(2);
if (!(sourceArchive && dependencyHost && pgBin && scratchParent))
  throw Error('FIXTURE_PATHS_REQUIRED');

/**
 * One fresh-agent audition. Only the short-lived exercise credential is
 * delivered to the agent; approval and installation remain in this owner
 * process and are fed over stdin, never through the fixture endpoints.
 */
await withFixtureDatabase({ sourceArchive, dependencyHost, pgBin, scratchParent }, (env) =>
  withInstalledFixture(env, async ({ service, serving, data }) => {
    const artifact = async (filename) => {
      const result = await service.inspect();
      assert(result.ok, 'INSTALLED_DESCRIPTION_UNAVAILABLE');
      const page = await serving.read();
      assert.equal(page.releaseVersion, result.artifact.snapshot.releaseVersion);
      const file = join(data, filename);
      await writeFile(file, JSON.stringify(result.artifact, null, 2) + '\n', { flag: 'wx' });
      return file;
    };
    const handoff = join(data, 'fresh-agent-session.json');
    const installed = await artifact('agent-before.json');
    await writeFile(
      handoff,
      JSON.stringify({
        endpoint: service.endpoint,
        token: service.exerciseToken,
        artifact: installed,
        repairedArtifact: join(data, 'agent-after.json'),
      }),
      { flag: 'wx' },
    );
    console.log(JSON.stringify({ ready: handoff }));

    const input = createInterface({ input: process.stdin });
    const timer = setTimeout(() => input.close(), 12 * 60_000);
    let staged = false;
    let admitted = false;
    async function privileged(args, identity) {
      const stdout = [];
      const stderr = [];
      const code = await runVictCli(
        [...args, '--json'],
        {
          stdout: (line) => stdout.push(line),
          stderr: (line) => stderr.push(line),
        },
        { endpoint: service.endpoint, token: identity },
      );
      assert.equal(code, 0, 'OWNER_FIXTURE_COMMAND_REFUSED: ' + stderr.join('\n').slice(0, 192));
      return JSON.parse(stdout.join('\n')).data;
    }
    try {
      // Test for an already closed pipe: fixture never stays up indefinitely.
      const ended = once(input, 'close').catch(() => {});
      for await (const line of input) {
        let command;
        try {
          command = JSON.parse(line);
        } catch {
          continue;
        }
        try {
          if (command.stage && !staged && /^[a-f0-9]{64}$/.test(command.stage)) {
            const version = await service.stageAppliedDraft(command.stage);
            staged = true;
            console.log(JSON.stringify({ staged: version }));
          } else if (
            command.approve &&
            staged &&
            !admitted &&
            /^[A-Za-z0-9._-]{1,80}$/.test(command.approve)
          ) {
            const id = command.approve;
            const { changeset } = await privileged(['changeset', 'get', id], service.exerciseToken);
            const proof = service.reviewedCandidate(changeset.contentHash);
            assert(
              changeset.validation &&
                changeset.simulation &&
                changeset.riskClass === 'medium' &&
                proof?.publications === 1,
            );
            console.log(JSON.stringify({ preapprovalWorkerEvidence: proof }));
            await privileged(
              ['changeset', 'decide', id, '--decision', 'approved'],
              service.reviewToken,
            );
            await privileged(['changeset', 'commit', id], service.installerToken);
            await service.adoptCommitted(id);
            admitted = true;
            console.log(JSON.stringify({ repairedArtifact: await artifact('agent-after.json') }));
          } else if (command.finished === true) {
            input.close();
            break;
          }
        } catch {
          console.log(JSON.stringify({ ownerCommandRefused: true }));
        }
      }
      await ended;
    } finally {
      clearTimeout(timer);
      input.close();
      await unlink(handoff);
    }
  }),
);
