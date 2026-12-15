import { createVictReadOnlyFixtureServer } from './mcp-read-only-fixture-server.js';

// This file is a fixed child entry, never imported by the package public API.
// Refuse rather than advertise a marker if an SDK change restores inherited defaults.
for (const name of ['PATH', 'HOME', 'USERPROFILE', 'VICT_MCP_FIXTURE_PARENT_SENTINEL']) {
  if (process.env[name] !== undefined) throw new Error('VICT_MCP_READ_ONLY_FIXTURE_ENV_REFUSED');
}
await createVictReadOnlyFixtureServer().startStdio();
