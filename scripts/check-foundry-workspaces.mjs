import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const workspaces = JSON.parse(readFileSync(0, 'utf8'));
assert.ok(workspaces && typeof workspaces === 'object' && !Array.isArray(workspaces),
  'Expected npm workspace membership JSON');
assert.equal(Object.keys(workspaces).length, 38, 'Expected all 38 canonical VICT workspaces');
for (const required of ['@victframework/hosted', '@victframework/cli']) {
  assert.equal(Object.hasOwn(workspaces, required) && workspaces[required], required,
    `Required Foundry CI workspace absent or mismatched: ${required}`);
}
console.log('Foundry CI workspace membership: Hosted and CLI present');
