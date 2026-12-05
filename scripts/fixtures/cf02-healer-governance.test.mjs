import assert from 'node:assert/strict';
import test from 'node:test';
import { passedHealerCandidate } from './cf02-healer-governance.ts';

test('the pre-approval gate refuses a rendered candidate if its actual learning check fails', () => {
  const candidate = {
    status: 'completed',
    graphId: 'g.cf02.healer.learning',
    activationVersion: 'candidate',
    trace: ['turn-completed', 'capture', 'observation', 'publication'].map((nodeId) => ({
      type: 'node.completed',
      nodeId,
    })),
    output: {
      turn: 'settled',
      learning: 'enabled',
      capture: 'queued',
      observation: 'settled',
      code: 'NONE',
      publications: 1,
    },
  };
  assert.equal(passedHealerCandidate(candidate, 'candidate'), true);
  assert.equal(passedHealerCandidate(candidate, 'different-activation'), false);
  assert.equal(
    passedHealerCandidate({ ...candidate, trace: candidate.trace.slice(0, 3) }, 'candidate'),
    false,
  );
  assert.equal(
    passedHealerCandidate(
      {
        ...candidate,
        output: {
          ...candidate.output,
          observation: 'blocked',
          code: 'MEMORY_MODEL_CONFIGURATION_INVALID',
          publications: 0,
        },
      },
      'candidate',
    ),
    false,
  );
  assert.equal(
    passedHealerCandidate(
      {
        ...candidate,
        output: { ...candidate.output, publications: 2 },
      },
      'candidate',
    ),
    false,
  );
});
